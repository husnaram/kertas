//! Remote storage abstraction (`StorageBackend`) with AWS S3/R2 (SigV4) and WebDAV drivers.

use crate::sync::crypto::sha256_hex;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hmac::{Hmac, Mac};
use percent_encoding::percent_decode_str;
use quick_xml::events::Event;
use quick_xml::Reader;
use reqwest::header::{
    HeaderMap, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, DATE, ETAG, LAST_MODIFIED,
};
use reqwest::{Client, Method, StatusCode};
use sha2::Sha256;
use std::collections::{HashSet, VecDeque};
use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Once};
use std::time::Duration;
use time::format_description::well_known::{Rfc2822, Rfc3339};
use time::{format_description, OffsetDateTime};
use tokio::sync::Mutex;
use url::Url;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

type HmacSha256 = Hmac<Sha256>;

#[derive(Clone, Debug)]
#[allow(dead_code)]
pub struct RemoteObjectInfo {
    pub key: String,
    pub size: u64,
    pub etag: Option<String>,
    pub last_modified_ms: Option<i64>,
}

#[derive(Clone, Debug)]
#[allow(dead_code)]
pub struct RemoteGetResult {
    pub bytes: Vec<u8>,
    pub etag: Option<String>,
    pub last_modified_ms: Option<i64>,
    pub server_date_ms: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SyncError {
    Network(String),
    Auth(String),
    Config(String),
    Crypto(String),
    Remote(String),
}

impl SyncError {
    pub fn is_offline(&self) -> bool {
        matches!(self, Self::Network(_))
    }
}

impl fmt::Display for SyncError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Network(msg) => write!(f, "Network/offline error: {msg}"),
            Self::Auth(msg) => write!(f, "Authentication error: {msg}"),
            Self::Config(msg) => write!(f, "Configuration error: {msg}"),
            Self::Crypto(msg) => write!(f, "Encryption error: {msg}"),
            Self::Remote(msg) => write!(f, "Remote storage error: {msg}"),
        }
    }
}

impl std::error::Error for SyncError {}

pub trait StorageBackend: Send + Sync {
    fn list<'a>(
        &'a self,
        prefix: &'a str,
    ) -> BoxFuture<'a, Result<Vec<RemoteObjectInfo>, SyncError>>;
    fn get<'a>(&'a self, key: &'a str)
        -> BoxFuture<'a, Result<Option<RemoteGetResult>, SyncError>>;
    fn put<'a>(
        &'a self,
        key: &'a str,
        data: Vec<u8>,
    ) -> BoxFuture<'a, Result<Option<String>, SyncError>>;
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<(), SyncError>>;
    fn server_time_ms<'a>(&'a self) -> BoxFuture<'a, Result<Option<i64>, SyncError>>;
}

static RUSTLS_INIT: Once = Once::new();

pub fn build_http_client() -> Result<Client, SyncError> {
    RUSTLS_INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
    Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|e| SyncError::Config(format!("Failed to initialize HTTP client: {e}")))
}

fn map_reqwest_error(err: reqwest::Error) -> SyncError {
    if err.is_connect() || err.is_timeout() || err.is_request() {
        SyncError::Network(err.to_string())
    } else {
        SyncError::Remote(err.to_string())
    }
}

fn map_status_error(status: StatusCode, body_preview: &str, context: &str) -> SyncError {
    let trimmed = body_preview.trim();
    let snippet: String = trimmed.chars().take(220).collect();
    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        SyncError::Auth(format!("{context}: HTTP {status} ({snippet})"))
    } else {
        SyncError::Remote(format!("{context}: HTTP {status} ({snippet})"))
    }
}

fn header_str(headers: &HeaderMap, name: reqwest::header::HeaderName) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().trim_matches('"').to_string())
        .filter(|s| !s.is_empty())
}

pub fn parse_http_time_ms(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if let Ok(dt) = OffsetDateTime::parse(trimmed, &Rfc3339) {
        return Some((dt.unix_timestamp_nanos() / 1_000_000) as i64);
    }
    if let Ok(dt) = OffsetDateTime::parse(trimmed, &Rfc2822) {
        return Some((dt.unix_timestamp_nanos() / 1_000_000) as i64);
    }
    None
}

fn date_header_ms(headers: &HeaderMap) -> Option<i64> {
    header_str(headers, DATE).and_then(|s| parse_http_time_ms(&s))
}

fn last_modified_header_ms(headers: &HeaderMap) -> Option<i64> {
    header_str(headers, LAST_MODIFIED).and_then(|s| parse_http_time_ms(&s))
}

fn join_prefix(prefix: &str, key: &str) -> String {
    let p = prefix.trim_matches('/');
    let k = key.trim_start_matches('/');
    if p.is_empty() {
        k.to_string()
    } else if k.is_empty() {
        p.to_string()
    } else {
        format!("{p}/{k}")
    }
}

fn strip_prefix(prefix: &str, full_key: &str) -> String {
    let p = prefix.trim_matches('/');
    if p.is_empty() {
        return full_key.trim_start_matches('/').to_string();
    }
    let with_slash = format!("{p}/");
    full_key
        .trim_start_matches('/')
        .strip_prefix(&with_slash)
        .unwrap_or(full_key)
        .trim_start_matches('/')
        .to_string()
}

// ---------------------------------------------------------------------------
// S3-Compatible Backend (AWS SigV4)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct S3Config {
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub prefix: String,
    pub path_style: bool,
}

#[derive(Clone)]
pub struct S3Backend {
    client: Client,
    endpoint_url: Url,
    cfg: S3Config,
}

impl S3Backend {
    pub fn new(client: Client, cfg: S3Config) -> Result<Self, SyncError> {
        let mut endpoint = cfg.endpoint.trim().trim_end_matches('/').to_string();
        if endpoint.is_empty() {
            return Err(SyncError::Config("S3 endpoint URL is required".to_string()));
        }
        if !endpoint.starts_with("http://") && !endpoint.starts_with("https://") {
            endpoint = format!("https://{endpoint}");
        }
        let endpoint_url = Url::parse(&endpoint)
            .map_err(|e| SyncError::Config(format!("Invalid S3 endpoint URL: {e}")))?;
        if cfg.bucket.trim().is_empty() {
            return Err(SyncError::Config("S3 bucket name is required".to_string()));
        }
        if cfg.access_key_id.trim().is_empty() || cfg.secret_access_key.is_empty() {
            return Err(SyncError::Config(
                "S3 Access Key ID and Secret Access Key are required".to_string(),
            ));
        }
        Ok(Self {
            client,
            endpoint_url,
            cfg: S3Config {
                endpoint,
                region: if cfg.region.trim().is_empty() {
                    "auto".to_string()
                } else {
                    cfg.region.trim().to_string()
                },
                bucket: cfg.bucket.trim().to_string(),
                access_key_id: cfg.access_key_id.trim().to_string(),
                secret_access_key: cfg.secret_access_key,
                prefix: cfg.prefix.trim_matches('/').to_string(),
                path_style: cfg.path_style,
            },
        })
    }

    fn build_request_target(
        &self,
        object_key: Option<&str>,
    ) -> Result<(String, String, String), SyncError> {
        let scheme = self.endpoint_url.scheme();
        let raw_host = self
            .endpoint_url
            .host_str()
            .ok_or_else(|| SyncError::Config("Missing host in S3 endpoint".to_string()))?;
        let port_suffix = self
            .endpoint_url
            .port()
            .map(|p| format!(":{p}"))
            .unwrap_or_default();
        let base_path = self.endpoint_url.path().trim_matches('/');

        let key_part = object_key
            .map(|k| k.trim_start_matches('/'))
            .filter(|k| !k.is_empty());

        let (host_header, raw_uri_path) = if self.cfg.path_style {
            let host = format!("{raw_host}{port_suffix}");
            let mut segs = Vec::new();
            if !base_path.is_empty() {
                segs.push(base_path.to_string());
            }
            segs.push(self.cfg.bucket.clone());
            if let Some(k) = key_part {
                segs.push(k.to_string());
            }
            (host, format!("/{}", segs.join("/")))
        } else {
            let host = format!("{}.{raw_host}{port_suffix}", self.cfg.bucket);
            let mut segs = Vec::new();
            if !base_path.is_empty() {
                segs.push(base_path.to_string());
            }
            if let Some(k) = key_part {
                segs.push(k.to_string());
            }
            let path = if segs.is_empty() {
                "/".to_string()
            } else {
                format!("/{}", segs.join("/"))
            };
            (host, path)
        };

        let encoded_uri = aws_percent_encode(&raw_uri_path, false);
        let full_base = format!("{scheme}://{host_header}{encoded_uri}");
        Ok((full_base, host_header, encoded_uri))
    }

    fn build_signed_request(
        &self,
        method: Method,
        object_key: Option<&str>,
        query: &[(&str, &str)],
        body: Vec<u8>,
        content_type: Option<&str>,
    ) -> Result<reqwest::Request, SyncError> {
        let (full_base, host, canonical_uri) = self.build_request_target(object_key)?;
        let now = OffsetDateTime::now_utc();
        let signed = sign_s3_request(
            method.as_str(),
            &host,
            &canonical_uri,
            query,
            &body,
            &self.cfg.access_key_id,
            &self.cfg.secret_access_key,
            &self.cfg.region,
            now,
        )?;

        let url = if signed.canonical_query.is_empty() {
            full_base
        } else {
            format!("{full_base}?{}", signed.canonical_query)
        };

        let body_len = body.len();
        let has_payload = method == Method::PUT || body_len > 0;
        let mut req = self
            .client
            .request(method, &url)
            .header("x-amz-date", signed.amz_date)
            .header("x-amz-content-sha256", signed.payload_hash)
            .header(AUTHORIZATION, signed.authorization);
        if let Some(ct) = content_type {
            req = req.header(CONTENT_TYPE, ct);
        }
        // S3 and Cloudflare R2 reject PUT without Content-Length (HTTP 411 Length Required),
        // including 0-byte objects such as newly created empty notes.
        if has_payload {
            req = req.header(CONTENT_LENGTH, body_len).body(body);
        }
        req.build().map_err(map_reqwest_error)
    }

    async fn send_signed(
        &self,
        method: Method,
        object_key: Option<&str>,
        query: &[(&str, &str)],
        body: Vec<u8>,
        content_type: Option<&str>,
    ) -> Result<reqwest::Response, SyncError> {
        let req = self.build_signed_request(method, object_key, query, body, content_type)?;
        self.client.execute(req).await.map_err(map_reqwest_error)
    }
}

impl StorageBackend for S3Backend {
    fn list<'a>(
        &'a self,
        prefix: &'a str,
    ) -> BoxFuture<'a, Result<Vec<RemoteObjectInfo>, SyncError>> {
        Box::pin(async move {
            let full_prefix = join_prefix(&self.cfg.prefix, prefix);
            let mut token: Option<String> = None;
            let mut items = Vec::new();

            loop {
                let mut query: Vec<(&str, &str)> = vec![("list-type", "2")];
                if !full_prefix.is_empty() {
                    query.push(("prefix", &full_prefix));
                }
                if let Some(ref cont) = token {
                    query.push(("continuation-token", cont.as_str()));
                }

                let resp = self
                    .send_signed(Method::GET, None, &query, Vec::new(), None)
                    .await?;
                let status = resp.status();
                let text = resp.text().await.map_err(map_reqwest_error)?;
                if !status.is_success() {
                    return Err(map_status_error(status, &text, "S3 ListObjectsV2"));
                }

                let page = parse_s3_list_xml(&text, &self.cfg.prefix)?;
                items.extend(page.items);
                if page.is_truncated && page.next_token.is_some() {
                    token = page.next_token;
                } else {
                    break;
                }
            }
            Ok(items)
        })
    }

    fn get<'a>(
        &'a self,
        key: &'a str,
    ) -> BoxFuture<'a, Result<Option<RemoteGetResult>, SyncError>> {
        Box::pin(async move {
            let full_key = join_prefix(&self.cfg.prefix, key);
            let resp = self
                .send_signed(Method::GET, Some(&full_key), &[], Vec::new(), None)
                .await?;
            let status = resp.status();
            if status == StatusCode::NOT_FOUND {
                return Ok(None);
            }
            let headers = resp.headers().clone();
            let bytes = resp.bytes().await.map_err(map_reqwest_error)?.to_vec();
            if !status.is_success() {
                let text = String::from_utf8_lossy(&bytes);
                return Err(map_status_error(status, &text, "S3 GetObject"));
            }
            Ok(Some(RemoteGetResult {
                bytes,
                etag: header_str(&headers, ETAG),
                last_modified_ms: last_modified_header_ms(&headers),
                server_date_ms: date_header_ms(&headers),
            }))
        })
    }

    fn put<'a>(
        &'a self,
        key: &'a str,
        data: Vec<u8>,
    ) -> BoxFuture<'a, Result<Option<String>, SyncError>> {
        Box::pin(async move {
            let full_key = join_prefix(&self.cfg.prefix, key);
            let ct = content_type_for_key(key);
            let resp = self
                .send_signed(Method::PUT, Some(&full_key), &[], data, Some(ct))
                .await?;
            let status = resp.status();
            let etag = header_str(resp.headers(), ETAG);
            if !status.is_success() {
                let text = resp.text().await.unwrap_or_default();
                return Err(map_status_error(status, &text, "S3 PutObject"));
            }
            Ok(etag)
        })
    }

    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<(), SyncError>> {
        Box::pin(async move {
            let full_key = join_prefix(&self.cfg.prefix, key);
            let resp = self
                .send_signed(Method::DELETE, Some(&full_key), &[], Vec::new(), None)
                .await?;
            let status = resp.status();
            if status == StatusCode::NOT_FOUND || status.is_success() {
                return Ok(());
            }
            let text = resp.text().await.unwrap_or_default();
            Err(map_status_error(status, &text, "S3 DeleteObject"))
        })
    }

    fn server_time_ms<'a>(&'a self) -> BoxFuture<'a, Result<Option<i64>, SyncError>> {
        Box::pin(async move {
            let query = [("list-type", "2"), ("max-keys", "1")];
            let resp = self
                .send_signed(Method::GET, None, &query, Vec::new(), None)
                .await?;
            let status = resp.status();
            let date_ms = date_header_ms(resp.headers());
            if !status.is_success() {
                let text = resp.text().await.unwrap_or_default();
                return Err(map_status_error(status, &text, "S3 connection check"));
            }
            Ok(date_ms)
        })
    }
}

pub struct SigV4Headers {
    pub amz_date: String,
    pub payload_hash: String,
    pub canonical_query: String,
    pub authorization: String,
}

pub fn aws_percent_encode(input: &str, encode_slash: bool) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        let unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if unreserved || (!encode_slash && byte == b'/') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> Result<Vec<u8>, SyncError> {
    let mut mac = HmacSha256::new_from_slice(key)
        .map_err(|e| SyncError::Crypto(format!("HMAC init: {e}")))?;
    mac.update(msg);
    Ok(mac.finalize().into_bytes().to_vec())
}

#[allow(clippy::too_many_arguments)]
pub fn sign_s3_request(
    method: &str,
    host: &str,
    canonical_uri: &str,
    query: &[(&str, &str)],
    payload: &[u8],
    access_key: &str,
    secret_key: &str,
    region: &str,
    now_utc: OffsetDateTime,
) -> Result<SigV4Headers, SyncError> {
    let amz_fmt =
        format_description::parse_borrowed::<2>("[year][month][day]T[hour][minute][second]Z")
            .map_err(|e| SyncError::Crypto(e.to_string()))?;
    let date_fmt = format_description::parse_borrowed::<2>("[year][month][day]")
        .map_err(|e| SyncError::Crypto(e.to_string()))?;
    let amz_date = now_utc
        .format(&amz_fmt)
        .map_err(|e| SyncError::Crypto(e.to_string()))?;
    let date_stamp = now_utc
        .format(&date_fmt)
        .map_err(|e| SyncError::Crypto(e.to_string()))?;

    let mut encoded_params: Vec<(String, String)> = query
        .iter()
        .map(|(k, v)| (aws_percent_encode(k, true), aws_percent_encode(v, true)))
        .collect();
    encoded_params.sort();
    let canonical_query = encoded_params
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&");

    let payload_hash = sha256_hex(payload);
    let canonical_headers =
        format!("host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n");
    let signed_headers = "host;x-amz-content-sha256;x-amz-date";

    let canonical_request = format!(
        "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
    );
    let scope = format!("{date_stamp}/{region}/s3/aws4_request");
    let canonical_request_hash = sha256_hex(canonical_request.as_bytes());
    let string_to_sign = format!("AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{canonical_request_hash}");

    let k_secret = format!("AWS4{secret_key}");
    let k_date = hmac_sha256(k_secret.as_bytes(), date_stamp.as_bytes())?;
    let k_region = hmac_sha256(&k_date, region.as_bytes())?;
    let k_service = hmac_sha256(&k_region, b"s3")?;
    let k_signing = hmac_sha256(&k_service, b"aws4_request")?;
    let sig_bytes = hmac_sha256(&k_signing, string_to_sign.as_bytes())?;
    let signature = hex::encode(sig_bytes);

    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={access_key}/{scope}, SignedHeaders={signed_headers}, Signature={signature}"
    );

    Ok(SigV4Headers {
        amz_date,
        payload_hash,
        canonical_query,
        authorization,
    })
}

struct S3ListPage {
    items: Vec<RemoteObjectInfo>,
    is_truncated: bool,
    next_token: Option<String>,
}

fn parse_s3_list_xml(xml: &str, vault_prefix: &str) -> Result<S3ListPage, SyncError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut items = Vec::new();
    let mut is_truncated = false;
    let mut next_token = None;

    let mut in_contents = false;
    let mut current_tag = String::new();
    let mut key = String::new();
    let mut size: u64 = 0;
    let mut etag: Option<String> = None;
    let mut last_modified_ms: Option<i64> = None;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = local_xml_name(e.name().as_ref());
                if name == "Contents" {
                    in_contents = true;
                    key.clear();
                    size = 0;
                    etag = None;
                    last_modified_ms = None;
                }
                current_tag = name;
            }
            Ok(Event::End(e)) => {
                let name = local_xml_name(e.name().as_ref());
                if name == "Contents" && in_contents {
                    if !key.is_empty() && !key.ends_with('/') {
                        items.push(RemoteObjectInfo {
                            key: strip_prefix(vault_prefix, &key),
                            size,
                            etag: etag.take(),
                            last_modified_ms,
                        });
                    }
                    in_contents = false;
                }
                current_tag.clear();
            }
            Ok(Event::Text(e)) => {
                let text = e
                    .decode()
                    .map_err(|err| SyncError::Remote(format!("Invalid S3 XML text: {err}")))?
                    .into_owned();
                if in_contents {
                    match current_tag.as_str() {
                        "Key" => key.push_str(&text),
                        "Size" => size = text.trim().parse::<u64>().unwrap_or(0),
                        "ETag" => etag = Some(text.trim().trim_matches('"').to_string()),
                        "LastModified" => last_modified_ms = parse_http_time_ms(&text),
                        _ => {}
                    }
                } else {
                    match current_tag.as_str() {
                        "IsTruncated" => is_truncated = text.trim().eq_ignore_ascii_case("true"),
                        "NextContinuationToken" => {
                            let tok = text.trim().to_string();
                            if !tok.is_empty() {
                                next_token = Some(tok);
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(SyncError::Remote(format!("Malformed S3 XML: {e}"))),
            _ => {}
        }
    }

    Ok(S3ListPage {
        items,
        is_truncated,
        next_token,
    })
}

// ---------------------------------------------------------------------------
// WebDAV Backend (Nextcloud, Synology, Apache/Nginx WebDAV)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct WebDavConfig {
    pub url: String,
    pub username: String,
    pub password: String,
    pub prefix: String,
}

#[derive(Clone)]
pub struct WebDavBackend {
    client: Client,
    base_url: Url,
    auth_header: Option<String>,
    prefix: String,
    created_dirs: Arc<Mutex<HashSet<String>>>,
}

impl WebDavBackend {
    pub fn new(client: Client, cfg: WebDavConfig) -> Result<Self, SyncError> {
        let raw = cfg.url.trim();
        if raw.is_empty() {
            return Err(SyncError::Config(
                "WebDAV server URL is required".to_string(),
            ));
        }
        let with_slash = if raw.ends_with('/') {
            raw.to_string()
        } else {
            format!("{raw}/")
        };
        let base_url = Url::parse(&with_slash)
            .map_err(|e| SyncError::Config(format!("Invalid WebDAV URL: {e}")))?;
        if !matches!(base_url.scheme(), "http" | "https") {
            return Err(SyncError::Config(
                "WebDAV URL must start with http:// or https://".to_string(),
            ));
        }

        let auth_header = if !cfg.username.trim().is_empty() || !cfg.password.is_empty() {
            let pair = format!("{}:{}", cfg.username.trim(), cfg.password);
            Some(format!("Basic {}", B64.encode(pair.as_bytes())))
        } else {
            None
        };

        Ok(Self {
            client,
            base_url,
            auth_header,
            prefix: cfg.prefix.trim_matches('/').to_string(),
            created_dirs: Arc::new(Mutex::new(HashSet::new())),
        })
    }

    fn url_for_rel(&self, rel: &str, as_dir: bool) -> Result<Url, SyncError> {
        let mut target = self.base_url.clone();
        {
            let mut segs = target
                .path_segments_mut()
                .map_err(|_| SyncError::Config("WebDAV URL cannot hold paths".to_string()))?;
            segs.pop_if_empty();
            for part in rel.split('/').filter(|s| !s.is_empty()) {
                segs.push(part);
            }
            if as_dir {
                segs.push("");
            }
        }
        Ok(target)
    }

    fn apply_auth(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match &self.auth_header {
            Some(auth) => req.header(AUTHORIZATION, auth),
            None => req,
        }
    }

    async fn mkcol_path(&self, dir_rel: &str) -> Result<(), SyncError> {
        let clean = dir_rel.trim_matches('/');
        if clean.is_empty() {
            // Also ensure prefix/base directories exist if prefix is set.
            let url = self.base_url.clone();
            let method = Method::from_bytes(b"MKCOL").unwrap();
            let resp = self
                .apply_auth(self.client.request(method, url))
                .send()
                .await;
            if let Ok(r) = resp {
                let st = r.status();
                if st == StatusCode::UNAUTHORIZED || st == StatusCode::FORBIDDEN {
                    return Err(SyncError::Auth(format!("WebDAV MKCOL: HTTP {st}")));
                }
            }
            return Ok(());
        }

        let parts: Vec<&str> = clean.split('/').filter(|s| !s.is_empty()).collect();
        let mut acc = String::new();
        for part in parts {
            if !acc.is_empty() {
                acc.push('/');
            }
            acc.push_str(part);
            {
                let guard = self.created_dirs.lock().await;
                if guard.contains(&acc) {
                    continue;
                }
            }
            let url = self.url_for_rel(&acc, true)?;
            let method = Method::from_bytes(b"MKCOL").unwrap();
            let resp = self
                .apply_auth(self.client.request(method, url))
                .send()
                .await
                .map_err(map_reqwest_error)?;
            let status = resp.status();
            if status.is_success()
                || status == StatusCode::METHOD_NOT_ALLOWED
                || status == StatusCode::CONFLICT
            {
                // 405 means collection already exists on WebDAV; allow parent traversal.
                if status != StatusCode::CONFLICT {
                    let mut guard = self.created_dirs.lock().await;
                    guard.insert(acc.clone());
                }
            } else {
                let text = resp.text().await.unwrap_or_default();
                return Err(map_status_error(status, &text, "WebDAV MKCOL"));
            }
        }
        Ok(())
    }

    async fn ensure_parent_dirs(&self, full_rel: &str) -> Result<(), SyncError> {
        if let Some((parent, _)) = full_rel.rsplit_once('/') {
            self.mkcol_path(parent).await?;
        }
        Ok(())
    }

    async fn propfind(
        &self,
        rel: &str,
        depth: &str,
    ) -> Result<Option<(Vec<u8>, Option<i64>)>, SyncError> {
        const BODY: &str = r#"<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:getcontentlength/>
    <D:getlastmodified/>
    <D:getetag/>
    <D:resourcetype/>
  </D:prop>
</D:propfind>"#;
        let url = self.url_for_rel(rel, true)?;
        let method = Method::from_bytes(b"PROPFIND").unwrap();
        let resp = self
            .apply_auth(self.client.request(method, url))
            .header("Depth", depth)
            .header(CONTENT_TYPE, "application/xml; charset=utf-8")
            .body(BODY)
            .send()
            .await
            .map_err(map_reqwest_error)?;
        let status = resp.status();
        if status == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let date_ms = date_header_ms(resp.headers());
        if status == StatusCode::FORBIDDEN && depth == "infinity" {
            // Server rejects Depth: infinity; signal caller with special empty fallback check.
            return Err(SyncError::Remote("PROPFIND_INFINITY_REJECTED".to_string()));
        }
        let bytes = resp.bytes().await.map_err(map_reqwest_error)?.to_vec();
        if !(status.is_success() || status.as_u16() == 207) {
            let text = String::from_utf8_lossy(&bytes);
            return Err(map_status_error(status, &text, "WebDAV PROPFIND"));
        }
        Ok(Some((bytes, date_ms)))
    }
}

impl StorageBackend for WebDavBackend {
    fn list<'a>(
        &'a self,
        prefix: &'a str,
    ) -> BoxFuture<'a, Result<Vec<RemoteObjectInfo>, SyncError>> {
        Box::pin(async move {
            let full_prefix = join_prefix(&self.prefix, prefix);
            let root_base_path = self.base_url.path().trim_matches('/');

            match self.propfind(&full_prefix, "infinity").await {
                Ok(Some((bytes, _))) => {
                    let xml = String::from_utf8_lossy(&bytes);
                    parse_propfind_xml(&xml, root_base_path, &self.prefix, false).map(|r| r.files)
                }
                Ok(None) => Ok(Vec::new()),
                Err(SyncError::Remote(msg)) if msg == "PROPFIND_INFINITY_REJECTED" => {
                    // Fallback: breadth-first Depth: 1 traversal.
                    let mut out = Vec::new();
                    let mut queue = VecDeque::new();
                    let mut seen_dirs = HashSet::new();
                    queue.push_back(full_prefix);

                    while let Some(dir) = queue.pop_front() {
                        if !seen_dirs.insert(dir.clone()) {
                            continue;
                        }
                        if let Some((bytes, _)) = self.propfind(&dir, "1").await? {
                            let xml = String::from_utf8_lossy(&bytes);
                            let page =
                                parse_propfind_xml(&xml, root_base_path, &self.prefix, true)?;
                            out.extend(page.files);
                            for sub in page.subdirs {
                                let next_full = join_prefix(&self.prefix, &sub);
                                if next_full != dir && !seen_dirs.contains(&next_full) {
                                    queue.push_back(next_full);
                                }
                            }
                        }
                    }
                    Ok(out)
                }
                Err(e) => Err(e),
            }
        })
    }

    fn get<'a>(
        &'a self,
        key: &'a str,
    ) -> BoxFuture<'a, Result<Option<RemoteGetResult>, SyncError>> {
        Box::pin(async move {
            let full_key = join_prefix(&self.prefix, key);
            let url = self.url_for_rel(&full_key, false)?;
            let resp = self
                .apply_auth(self.client.get(url))
                .send()
                .await
                .map_err(map_reqwest_error)?;
            let status = resp.status();
            if status == StatusCode::NOT_FOUND {
                return Ok(None);
            }
            let headers = resp.headers().clone();
            let bytes = resp.bytes().await.map_err(map_reqwest_error)?.to_vec();
            if !status.is_success() {
                let text = String::from_utf8_lossy(&bytes);
                return Err(map_status_error(status, &text, "WebDAV GET"));
            }
            Ok(Some(RemoteGetResult {
                bytes,
                etag: header_str(&headers, ETAG),
                last_modified_ms: last_modified_header_ms(&headers),
                server_date_ms: date_header_ms(&headers),
            }))
        })
    }

    fn put<'a>(
        &'a self,
        key: &'a str,
        data: Vec<u8>,
    ) -> BoxFuture<'a, Result<Option<String>, SyncError>> {
        Box::pin(async move {
            let full_key = join_prefix(&self.prefix, key);
            self.ensure_parent_dirs(&full_key).await?;
            let url = self.url_for_rel(&full_key, false)?;
            let ct = content_type_for_key(key);
            let resp = self
                .apply_auth(self.client.put(url))
                .header(CONTENT_TYPE, ct)
                .body(data)
                .send()
                .await
                .map_err(map_reqwest_error)?;
            let status = resp.status();
            let etag = header_str(resp.headers(), ETAG);
            if !status.is_success() {
                let text = resp.text().await.unwrap_or_default();
                return Err(map_status_error(status, &text, "WebDAV PUT"));
            }
            Ok(etag)
        })
    }

    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<(), SyncError>> {
        Box::pin(async move {
            let full_key = join_prefix(&self.prefix, key);
            let url = self.url_for_rel(&full_key, false)?;
            let resp = self
                .apply_auth(self.client.delete(url))
                .send()
                .await
                .map_err(map_reqwest_error)?;
            let status = resp.status();
            if status == StatusCode::NOT_FOUND || status.is_success() {
                return Ok(());
            }
            let text = resp.text().await.unwrap_or_default();
            Err(map_status_error(status, &text, "WebDAV DELETE"))
        })
    }

    fn server_time_ms<'a>(&'a self) -> BoxFuture<'a, Result<Option<i64>, SyncError>> {
        Box::pin(async move {
            if let Some((_, date_ms)) = self.propfind("", "0").await? {
                return Ok(date_ms);
            }
            // Root vault prefix didn't exist on WebDAV yet: create vault directory.
            self.mkcol_path(&self.prefix).await?;
            Ok(None)
        })
    }
}

struct PropfindPage {
    files: Vec<RemoteObjectInfo>,
    subdirs: Vec<String>,
}

fn parse_propfind_xml(
    xml: &str,
    root_base_path: &str,
    vault_prefix: &str,
    skip_first_self: bool,
) -> Result<PropfindPage, SyncError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut files = Vec::new();
    let mut subdirs = Vec::new();

    let mut in_response = false;
    let mut current_tag = String::new();
    let mut href = String::new();
    let mut size: u64 = 0;
    let mut etag: Option<String> = None;
    let mut last_modified_ms: Option<i64> = None;
    let mut is_collection = false;
    let mut seen_responses = 0usize;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = local_xml_name(e.name().as_ref());
                if name == "response" {
                    in_response = true;
                    href.clear();
                    size = 0;
                    etag = None;
                    last_modified_ms = None;
                    is_collection = false;
                } else if in_response && name == "collection" {
                    is_collection = true;
                }
                current_tag = name;
            }
            Ok(Event::Empty(e)) => {
                let name = local_xml_name(e.name().as_ref());
                if in_response && name == "collection" {
                    is_collection = true;
                }
            }
            Ok(Event::End(e)) => {
                let name = local_xml_name(e.name().as_ref());
                if name == "response" && in_response {
                    seen_responses += 1;
                    let is_dir_trailing = href.trim_end().ends_with('/');
                    if let Some(rel) = normalize_webdav_href(&href, root_base_path, vault_prefix) {
                        if !rel.is_empty() && !(skip_first_self && seen_responses == 1) {
                            if is_collection || is_dir_trailing {
                                subdirs.push(rel);
                            } else {
                                files.push(RemoteObjectInfo {
                                    key: rel,
                                    size,
                                    etag: etag.take(),
                                    last_modified_ms,
                                });
                            }
                        }
                    }
                    in_response = false;
                }
                current_tag.clear();
            }
            Ok(Event::Text(e)) => {
                if !in_response {
                    continue;
                }
                let text = e
                    .decode()
                    .map_err(|err| SyncError::Remote(format!("Invalid WebDAV XML text: {err}")))?
                    .into_owned();
                match current_tag.as_str() {
                    "href" => href.push_str(&text),
                    "getcontentlength" => size = text.trim().parse::<u64>().unwrap_or(0),
                    "getetag" => etag = Some(text.trim().trim_matches('"').to_string()),
                    "getlastmodified" => last_modified_ms = parse_http_time_ms(&text),
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(SyncError::Remote(format!("Malformed WebDAV XML: {e}"))),
            _ => {}
        }
    }

    Ok(PropfindPage { files, subdirs })
}

fn normalize_webdav_href(href: &str, root_base_path: &str, vault_prefix: &str) -> Option<String> {
    let raw_path = if let Ok(url) = Url::parse(href.trim()) {
        url.path().to_string()
    } else {
        href.trim().to_string()
    };
    let decoded = percent_decode_str(&raw_path)
        .decode_utf8_lossy()
        .into_owned();
    let trimmed = decoded.trim_matches('/');
    let after_base = if root_base_path.is_empty() {
        trimmed.to_string()
    } else if trimmed == root_base_path {
        String::new()
    } else {
        let rest = trimmed.strip_prefix(&format!("{root_base_path}/"))?;
        rest.to_string()
    };
    Some(strip_prefix(vault_prefix, &after_base))
}

fn local_xml_name(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    text.rsplit(':').next().unwrap_or(&text).to_string()
}

fn content_type_for_key(key: &str) -> &'static str {
    let lower = key.to_ascii_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".md") {
        "text/markdown; charset=utf-8"
    } else if lower.ends_with(".typ") || lower.ends_with(".txt") {
        "text/plain; charset=utf-8"
    } else if lower.ends_with(".csv") {
        "text/csv; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".avif") {
        "image/avif"
    } else if lower.ends_with(".bmp") {
        "image/bmp"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".pdf") {
        "application/pdf"
    } else {
        "application/octet-stream"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sigv4_signing_produces_canonical_authorization_header() {
        let dt = OffsetDateTime::parse("2026-11-30T05:00:00Z", &Rfc3339).unwrap();
        let headers = sign_s3_request(
            "GET",
            "example.r2.cloudflarestorage.com",
            "/kertas-bucket",
            &[("prefix", "notes/"), ("list-type", "2")],
            b"",
            "AKIAIOSFODNN7EXAMPLE",
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "auto",
            dt,
        )
        .unwrap();

        assert_eq!(headers.amz_date, "20261130T050000Z");
        assert_eq!(headers.canonical_query, "list-type=2&prefix=notes%2F");
        assert!(headers.authorization.starts_with(
            "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261130/auto/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature="
        ));
    }

    #[test]
    fn parses_s3_list_bucket_xml() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
          <IsTruncated>true</IsTruncated>
          <NextContinuationToken>tok-2</NextContinuationToken>
          <Contents>
            <Key>vault-1/mode-plaintext/Hello%20World.md</Key>
            <LastModified>2026-11-30T05:10:00.000Z</LastModified>
            <ETag>"abc123"</ETag>
            <Size>42</Size>
          </Contents>
          <Contents>
            <Key>vault-1/mode-plaintext/</Key>
            <Size>0</Size>
          </Contents>
        </ListBucketResult>"#;

        let page = parse_s3_list_xml(xml, "vault-1").unwrap();
        assert!(page.is_truncated);
        assert_eq!(page.next_token.as_deref(), Some("tok-2"));
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].key, "mode-plaintext/Hello%20World.md");
        assert_eq!(page.items[0].size, 42);
        assert_eq!(page.items[0].etag.as_deref(), Some("abc123"));
        assert!(page.items[0].last_modified_ms.is_some());
    }

    #[test]
    fn parses_webdav_propfind_xml_with_arbitrary_namespaces() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
        <d:multistatus xmlns:d="DAV:">
          <d:response>
            <d:href>/remote.php/dav/files/alice/Kertas/vault-1/</d:href>
            <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
          </d:response>
          <d:response>
            <d:href>/remote.php/dav/files/alice/Kertas/vault-1/mode-plaintext/My%20Note.md</d:href>
            <d:propstat>
              <d:prop>
                <d:getcontentlength>128</d:getcontentlength>
                <d:getlastmodified>Mon, 30 Nov 2026 05:15:00 GMT</d:getlastmodified>
                <d:getetag>"etag-9"</d:getetag>
              </d:prop>
            </d:propstat>
          </d:response>
        </d:multistatus>"#;

        let parsed =
            parse_propfind_xml(xml, "remote.php/dav/files/alice/Kertas", "vault-1", true).unwrap();
        assert_eq!(parsed.files.len(), 1);
        assert_eq!(parsed.files[0].key, "mode-plaintext/My Note.md");
        assert_eq!(parsed.files[0].size, 128);
        assert_eq!(parsed.files[0].etag.as_deref(), Some("etag-9"));
        assert!(parsed.files[0].last_modified_ms.is_some());
    }

    #[tokio::test]
    async fn put_sends_explicit_content_length_even_for_empty_body() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();

        let backend = S3Backend::new(
            build_http_client().unwrap(),
            S3Config {
                endpoint: format!("http://{addr}"),
                region: "auto".to_string(),
                bucket: "kertas-bucket".to_string(),
                access_key_id: "AKIAEXAMPLE".to_string(),
                secret_access_key: "secret".to_string(),
                prefix: "vault-1".to_string(),
                path_style: true,
            },
        )
        .unwrap();

        let built_empty = backend
            .build_signed_request(
                Method::PUT,
                Some("vault-1/empty.md"),
                &[],
                Vec::new(),
                Some("text/markdown; charset=utf-8"),
            )
            .unwrap();
        assert_eq!(
            built_empty
                .headers()
                .get(CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok()),
            Some("0")
        );

        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap();
            let req_text = String::from_utf8_lossy(&buf[..n]).to_string();
            let _ = stream
                .write_all(b"HTTP/1.1 200 OK\r\nETag: \"empty-etag\"\r\nContent-Length: 0\r\n\r\n");
            req_text
        });

        let etag = backend.put("empty.md", Vec::new()).await.unwrap();
        assert_eq!(etag.as_deref(), Some("empty-etag"));

        let wire = handle.join().unwrap().to_ascii_lowercase();
        assert!(wire.starts_with("put /kertas-bucket/vault-1/empty.md "));
        assert!(
            wire.contains("\r\ncontent-length: 0\r\n"),
            "expected Content-Length: 0 in request headers, got:\n{wire}"
        );
    }
}
