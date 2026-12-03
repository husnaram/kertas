//! Publish-to-Web settings, S3/R2 asset upload, and per-vault `.kertas/published.json` tracking.

use crate::state::{locked, vault_of, within_vault, Vault};
use crate::sync::backend::{build_http_client, S3Backend, S3Config, StorageBackend};
use crate::sync::crypto::sha256_hex;
use crate::sync::engine::now_utc_ms;
use crate::sync::load_s3_sync_credentials;
use crate::typst_doc::compile_pdf_in_vault;
use crate::vault_meta::{
    key_matches_or_under, rel_key, rel_to_display_path, same_rel_key, write_kertas_json, KERTAS_DIR,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::Manager;
use url::Url;

const PUBLISHED_FILE: &str = "published.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredPublishProfile {
    public_base_url: String,
    s3_endpoint: String,
    s3_region: String,
    s3_bucket: String,
    #[serde(default = "default_true")]
    s3_path_style: bool,
    s3_access_key_id: String,
    s3_secret_access_key: String,
    #[serde(default)]
    prefix: String,
}

fn default_true() -> bool {
    true
}

impl Default for StoredPublishProfile {
    fn default() -> Self {
        Self {
            public_base_url: String::new(),
            s3_endpoint: String::new(),
            s3_region: "auto".to_string(),
            s3_bucket: String::new(),
            s3_path_style: true,
            s3_access_key_id: String::new(),
            s3_secret_access_key: String::new(),
            prefix: "public".to_string(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishConfigView {
    pub configured: bool,
    pub public_base_url: String,
    pub s3_endpoint: String,
    pub s3_region: String,
    pub s3_bucket: String,
    pub s3_path_style: bool,
    pub s3_access_key_id: String,
    pub has_s3_secret_access_key: bool,
    pub prefix: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishConfigInput {
    pub public_base_url: String,
    pub s3_endpoint: String,
    pub s3_region: String,
    pub s3_bucket: String,
    pub s3_path_style: bool,
    pub s3_access_key_id: String,
    #[serde(default)]
    pub s3_secret_access_key: Option<String>,
    #[serde(default)]
    pub copy_secret_from_sync: bool,
    #[serde(default)]
    pub prefix: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncS3PresetView {
    pub s3_endpoint: String,
    pub s3_region: String,
    pub s3_bucket: String,
    pub s3_path_style: bool,
    pub s3_access_key_id: String,
    pub has_secret_key: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublishedRecord {
    pub rel_path: String,
    pub note_kind: String,
    pub slug: String,
    pub remote_key: String,
    #[serde(default)]
    pub asset_keys: Vec<String>,
    pub public_url: String,
    pub published_at_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishedNoteEntry {
    pub path: String,
    pub rel_path: String,
    pub note_kind: String,
    pub slug: String,
    pub remote_key: String,
    pub asset_keys: Vec<String>,
    pub public_url: String,
    pub published_at_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PublishedDoc {
    #[serde(default)]
    records: Vec<PublishedRecord>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishAssetInput {
    pub vault_path: String,
    pub remote_key: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishNoteInput {
    pub note_path: String,
    pub note_kind: String,
    pub slug: String,
    #[serde(default)]
    pub html_content: Option<String>,
    #[serde(default)]
    pub typst_source: Option<String>,
    #[serde(default)]
    pub assets: Vec<PublishAssetInput>,
}

impl StoredPublishProfile {
    fn to_view(&self) -> PublishConfigView {
        PublishConfigView {
            configured: true,
            public_base_url: self.public_base_url.clone(),
            s3_endpoint: self.s3_endpoint.clone(),
            s3_region: self.s3_region.clone(),
            s3_bucket: self.s3_bucket.clone(),
            s3_path_style: self.s3_path_style,
            s3_access_key_id: self.s3_access_key_id.clone(),
            has_s3_secret_access_key: !self.s3_secret_access_key.is_empty(),
            prefix: self.prefix.clone(),
        }
    }

    fn apply_input(
        &mut self,
        input: &PublishConfigInput,
        sync_s3: Option<&S3Config>,
    ) -> Result<(), String> {
        self.public_base_url = normalize_public_base_url(&input.public_base_url)?;
        self.s3_endpoint = input.s3_endpoint.trim().trim_end_matches('/').to_string();
        self.s3_region = if input.s3_region.trim().is_empty() {
            "auto".to_string()
        } else {
            input.s3_region.trim().to_string()
        };
        self.s3_bucket = input.s3_bucket.trim().to_string();
        self.s3_path_style = input.s3_path_style;
        self.s3_access_key_id = input.s3_access_key_id.trim().to_string();
        self.prefix = sanitize_prefix(&input.prefix);

        if let Some(ref secret) = input.s3_secret_access_key {
            if !secret.is_empty() {
                self.s3_secret_access_key = secret.clone();
            }
        }
        if self.s3_secret_access_key.is_empty() && input.copy_secret_from_sync {
            if let Some(sync_cfg) = sync_s3 {
                if !sync_cfg.secret_access_key.is_empty() {
                    self.s3_secret_access_key = sync_cfg.secret_access_key.clone();
                }
            }
        }

        if self.s3_endpoint.is_empty()
            || self.s3_bucket.is_empty()
            || self.s3_access_key_id.is_empty()
            || self.s3_secret_access_key.is_empty()
        {
            return Err(
                "Publish requires Public Base URL, S3 Endpoint URL, Bucket, Access Key ID, and Secret Access Key"
                    .to_string(),
            );
        }
        Ok(())
    }

    fn build_backend(&self) -> Result<S3Backend, String> {
        let client = build_http_client().map_err(|e| e.to_string())?;
        S3Backend::new(
            client,
            S3Config {
                endpoint: self.s3_endpoint.clone(),
                region: self.s3_region.clone(),
                bucket: self.s3_bucket.clone(),
                access_key_id: self.s3_access_key_id.clone(),
                secret_access_key: self.s3_secret_access_key.clone(),
                prefix: self.prefix.clone(),
                path_style: self.s3_path_style,
            },
        )
        .map_err(|e| e.to_string())
    }
}

pub(crate) fn normalize_public_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Public Base URL is required (e.g. https://pub-xxx.r2.dev)".to_string());
    }
    let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = Url::parse(&with_scheme).map_err(|e| format!("Invalid Public Base URL: {e}"))?;
    if parsed.host_str().is_none() {
        return Err("Public Base URL must include a valid host".to_string());
    }
    Ok(with_scheme.trim_end_matches('/').to_string())
}

pub(crate) fn sanitize_prefix(raw: &str) -> String {
    raw.trim()
        .replace('\\', "/")
        .split('/')
        .filter(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
        .collect::<Vec<_>>()
        .join("/")
}

pub(crate) fn sanitize_slug(raw: &str) -> Result<String, String> {
    let mut base = raw.trim().to_ascii_lowercase();
    for suffix in [
        ".html",
        ".htm",
        ".pdf",
        ".sheet.json",
        ".md",
        ".typ",
        ".csv",
    ] {
        if let Some(stripped) = base.strip_suffix(suffix) {
            base = stripped.to_string();
            break;
        }
    }
    let mut slug = String::with_capacity(base.len());
    let mut prev_dash = false;
    for ch in base.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    let clean = slug.trim_matches('-').to_string();
    if clean.is_empty() {
        return Err("Slug must contain at least one letter or number".to_string());
    }
    Ok(clean)
}

pub(crate) fn build_public_url(base_url: &str, prefix: &str, remote_key: &str) -> String {
    let base = base_url.trim_end_matches('/');
    let p = sanitize_prefix(prefix);
    let key = remote_key.trim_start_matches('/');
    if p.is_empty() {
        format!("{base}/{key}")
    } else {
        format!("{base}/{p}/{key}")
    }
}

fn validate_asset_remote_key(key: &str) -> Result<String, String> {
    let normalized = key.trim().replace('\\', "/");
    if normalized.is_empty()
        || !normalized.starts_with("_assets/")
        || normalized.contains("..")
        || normalized.contains("//")
    {
        return Err(format!("Invalid asset upload key: {key}"));
    }
    Ok(normalized)
}

fn profile_path(app: &tauri::AppHandle, root: &Path) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("publish_profiles");
    let raw_key = root.to_string_lossy();
    let key = if cfg!(windows) {
        raw_key.to_lowercase()
    } else {
        raw_key.into_owned()
    };
    let digest = sha256_hex(key.as_bytes());
    Ok(dir.join(format!("{}.json", &digest[..24])))
}

fn load_profile(
    app: &tauri::AppHandle,
    root: &Path,
) -> Result<Option<StoredPublishProfile>, String> {
    let path = profile_path(app, root)?;
    if !path.is_file() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let parsed: StoredPublishProfile =
        serde_json::from_str(&raw).map_err(|e| format!("Corrupted publish profile: {e}"))?;
    Ok(Some(parsed))
}

fn save_profile(
    app: &tauri::AppHandle,
    root: &Path,
    profile: &StoredPublishProfile,
) -> Result<(), String> {
    let path = profile_path(app, root)?;
    let dir = path.parent().ok_or("Invalid publish profile directory")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_vec_pretty(profile).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    temp.write_all(&json)
        .and_then(|_| temp.flush())
        .map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(temp.path(), fs::Permissions::from_mode(0o600));
    }
    temp.persist(&path).map_err(|e| e.error.to_string())?;
    Ok(())
}

fn load_published_unlocked(root: &Path) -> Vec<PublishedRecord> {
    let path = root.join(KERTAS_DIR).join(PUBLISHED_FILE);
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    let parsed: PublishedDoc = serde_json::from_str(&raw).unwrap_or_default();
    parsed.records
}

fn save_published_unlocked(root: &Path, records: &[PublishedRecord]) -> Result<(), String> {
    if records.is_empty() {
        write_kertas_json::<PublishedDoc>(root, PUBLISHED_FILE, None)
    } else {
        write_kertas_json(
            root,
            PUBLISHED_FILE,
            Some(&PublishedDoc {
                records: records.to_vec(),
            }),
        )
    }
}

fn to_entry(vault: &Vault, root: &Path, rec: &PublishedRecord) -> PublishedNoteEntry {
    PublishedNoteEntry {
        path: rel_to_display_path(vault, root, &rec.rel_path)
            .to_string_lossy()
            .into_owned(),
        rel_path: rec.rel_path.clone(),
        note_kind: rec.note_kind.clone(),
        slug: rec.slug.clone(),
        remote_key: rec.remote_key.clone(),
        asset_keys: rec.asset_keys.clone(),
        public_url: rec.public_url.clone(),
        published_at_ms: rec.published_at_ms,
    }
}

/// Keeps `.kertas/published.json` relPaths updated when a note or folder moves.
pub(crate) fn follow_published_move(vault: &Vault, from: &Path, to: &Path) {
    let Some(root) = locked(&vault.root).clone() else {
        return;
    };
    let (Some(from_key), Some(to_key)) = (rel_key(&root, from), rel_key(&root, to)) else {
        return;
    };
    let _guard = locked(&vault.meta_lock);
    let mut records = load_published_unlocked(&root);
    if records.is_empty() {
        return;
    }
    let mut changed = false;
    for rec in &mut records {
        if key_matches_or_under(&rec.rel_path, &from_key) {
            let suffix = &rec.rel_path[from_key.len()..];
            let next = format!("{}{}", to_key, suffix);
            if !next.starts_with(".trash/") && next != ".trash" {
                rec.rel_path = next;
                changed = true;
            }
        }
    }
    if changed {
        let _ = save_published_unlocked(&root, &records);
    }
}

/// Drops published tracking records under `path` when permanently deleted from Trash.
pub(crate) fn remove_published_under(vault: &Vault, path: &Path) {
    let Some(root) = locked(&vault.root).clone() else {
        return;
    };
    let Some(prefix) = rel_key(&root, path) else {
        return;
    };
    let _guard = locked(&vault.meta_lock);
    let records = load_published_unlocked(&root);
    let kept: Vec<PublishedRecord> = records
        .iter()
        .filter(|rec| !key_matches_or_under(&rec.rel_path, &prefix))
        .cloned()
        .collect();
    if kept.len() != records.len() {
        let _ = save_published_unlocked(&root, &kept);
    }
}

#[tauri::command]
pub(crate) async fn publish_get_config(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<PublishConfigView>, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let Some(root) = locked(&vault.root).clone() else {
            return Ok(None);
        };
        Ok(load_profile(&app, &root)?.map(|p| p.to_view()))
    })
    .await
}

#[tauri::command]
pub(crate) async fn publish_save_config(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    config: PublishConfigInput,
) -> Result<PublishConfigView, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let root = locked(&vault.root)
            .clone()
            .ok_or_else(|| "No folder is open".to_string())?;
        let sync_s3 = load_s3_sync_credentials(&app, &root)?;
        let mut profile = load_profile(&app, &root)?.unwrap_or_default();
        profile.apply_input(&config, sync_s3.as_ref())?;
        save_profile(&app, &root, &profile)?;
        Ok(profile.to_view())
    })
    .await
}

#[tauri::command]
pub(crate) async fn publish_copy_from_sync(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<SyncS3PresetView, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let root = locked(&vault.root)
            .clone()
            .ok_or_else(|| "No folder is open".to_string())?;
        let sync_s3 = load_s3_sync_credentials(&app, &root)?.ok_or_else(|| {
            "S3 / Cloudflare R2 Sync is not configured for this vault yet".to_string()
        })?;
        Ok(SyncS3PresetView {
            s3_endpoint: sync_s3.endpoint,
            s3_region: sync_s3.region,
            s3_bucket: sync_s3.bucket,
            s3_path_style: sync_s3.path_style,
            s3_access_key_id: sync_s3.access_key_id,
            has_secret_key: !sync_s3.secret_access_key.is_empty(),
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn publish_test_connection(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    config: PublishConfigInput,
) -> Result<String, String> {
    let (existing, sync_s3) = {
        let app = app.clone();
        let window = window.clone();
        crate::tasks::off_thread(move || {
            let vault = vault_of(&window);
            let root = locked(&vault.root).clone();
            match root {
                Some(root) => Ok((
                    load_profile(&app, &root)?,
                    load_s3_sync_credentials(&app, &root)?,
                )),
                None => Ok((None, None)),
            }
        })
        .await?
    };

    let mut candidate = existing.unwrap_or_default();
    candidate.apply_input(&config, sync_s3.as_ref())?;
    let backend = candidate.build_backend()?;
    backend.server_time_ms().await.map_err(|e| e.to_string())?;
    Ok("Publish bucket connection verified".to_string())
}

#[tauri::command]
pub(crate) async fn publish_list_notes(
    window: tauri::WebviewWindow,
) -> Result<Vec<PublishedNoteEntry>, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let Some(root) = locked(&vault.root).clone() else {
            return Ok(Vec::new());
        };
        let _guard = locked(&vault.meta_lock);
        let records = load_published_unlocked(&root);
        Ok(records.iter().map(|r| to_entry(&vault, &root, r)).collect())
    })
    .await
}

#[tauri::command]
pub(crate) async fn publish_note(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    input: PublishNoteInput,
) -> Result<PublishedNoteEntry, String> {
    let vault = vault_of(&window);
    let slug = sanitize_slug(&input.slug)?;
    let ext = if input.note_kind == "typst" {
        "pdf"
    } else {
        "html"
    };
    let remote_key = format!("{slug}.{ext}");

    let (root, rel_path, profile, existing_record, loaded_assets) = {
        let app = app.clone();
        let vault_cl = vault.clone();
        let note_path_str = input.note_path.clone();
        let slug_cl = slug.clone();
        let remote_key_cl = remote_key.clone();
        let assets_req = input.assets.clone();
        crate::tasks::off_thread(move || {
            let root = locked(&vault_cl.root)
                .clone()
                .ok_or_else(|| "No folder is open".to_string())?;
            let resolved_note = within_vault(&vault_cl, Path::new(&note_path_str))?;
            let rel = rel_key(&root, &resolved_note)
                .ok_or_else(|| "Note is outside the active vault".to_string())?;

            let profile = load_profile(&app, &root)?.ok_or_else(|| {
                "Publish storage is not configured yet. Open Settings -> Publish first.".to_string()
            })?;

            let existing_records = {
                let _guard = locked(&vault_cl.meta_lock);
                load_published_unlocked(&root)
            };

            if let Some(conflict) = existing_records
                .iter()
                .find(|r| r.remote_key == remote_key_cl && !same_rel_key(&r.rel_path, &rel))
            {
                return Err(format!(
                    "Slug \"{slug_cl}\" is already in use by published note \"{}\"",
                    conflict.rel_path
                ));
            }
            let prev = existing_records
                .into_iter()
                .find(|r| same_rel_key(&r.rel_path, &rel));

            let mut loaded_assets: Vec<(String, Vec<u8>)> = Vec::with_capacity(assets_req.len());
            for asset in assets_req {
                let valid_key = validate_asset_remote_key(&asset.remote_key)?;
                let resolved_asset = within_vault(&vault_cl, Path::new(&asset.vault_path))?;
                let bytes = fs::read(&resolved_asset)
                    .map_err(|e| format!("Couldn't read asset {}: {e}", asset.vault_path))?;
                loaded_assets.push((valid_key, bytes));
            }

            Ok((root, rel, profile, prev, loaded_assets))
        })
        .await?
    };

    let main_bytes = if input.note_kind == "typst" {
        let source = input
            .typst_source
            .ok_or_else(|| "Missing Typst source to compile PDF".to_string())?;
        let vault_cl = vault.clone();
        let note_pb = PathBuf::from(&input.note_path);
        let compiled = crate::tasks::off_thread(move || {
            compile_pdf_in_vault(Some(vault_cl), Some(&note_pb), source)
        })
        .await?;
        compiled.pdf
    } else {
        let html = input
            .html_content
            .ok_or_else(|| "Missing HTML content to publish".to_string())?;
        html.into_bytes()
    };

    let backend = profile.build_backend()?;
    backend
        .put(&remote_key, main_bytes)
        .await
        .map_err(|e| e.to_string())?;

    let mut new_asset_keys = Vec::with_capacity(loaded_assets.len());
    for (asset_key, asset_bytes) in loaded_assets {
        backend
            .put(&asset_key, asset_bytes)
            .await
            .map_err(|e| e.to_string())?;
        new_asset_keys.push(asset_key);
    }

    // Remove stale objects from S3/R2 when slug or referenced assets changed.
    if let Some(prev) = existing_record {
        if prev.remote_key != remote_key {
            let _ = backend.delete(&prev.remote_key).await;
        }
        let next_set: HashSet<&str> = new_asset_keys.iter().map(String::as_str).collect();
        for old_asset in &prev.asset_keys {
            if !next_set.contains(old_asset.as_str()) {
                let _ = backend.delete(old_asset).await;
            }
        }
    }

    let public_url = build_public_url(&profile.public_base_url, &profile.prefix, &remote_key);
    let record = PublishedRecord {
        rel_path: rel_path.clone(),
        note_kind: input.note_kind,
        slug,
        remote_key,
        asset_keys: new_asset_keys,
        public_url,
        published_at_ms: now_utc_ms(),
    };

    let vault_save = vault.clone();
    let root_save = root.clone();
    let rec_save = record.clone();
    crate::tasks::off_thread(move || {
        let _guard = locked(&vault_save.meta_lock);
        let mut records = load_published_unlocked(&root_save);
        records.retain(|r| !same_rel_key(&r.rel_path, &rec_save.rel_path));
        records.push(rec_save.clone());
        save_published_unlocked(&root_save, &records)?;
        Ok(to_entry(&vault_save, &root_save, &rec_save))
    })
    .await
}

#[tauri::command]
pub(crate) async fn publish_unpublish_note(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    note_path: String,
) -> Result<(), String> {
    let vault = vault_of(&window);
    let (root, rel_path, profile, removed) = {
        let app = app.clone();
        let vault_cl = vault.clone();
        let note_path_str = note_path.clone();
        crate::tasks::off_thread(move || {
            let root = locked(&vault_cl.root)
                .clone()
                .ok_or_else(|| "No folder is open".to_string())?;
            let resolved_note = within_vault(&vault_cl, Path::new(&note_path_str))
                .unwrap_or_else(|_| PathBuf::from(&note_path_str));
            let rel = rel_key(&root, &resolved_note)
                .ok_or_else(|| "Could not determine relative path in active vault".to_string())?;
            let profile = load_profile(&app, &root)?.ok_or_else(|| {
                "Publish storage is not configured yet. Open Settings -> Publish first.".to_string()
            })?;
            let existing = {
                let _guard = locked(&vault_cl.meta_lock);
                load_published_unlocked(&root)
                    .into_iter()
                    .find(|r| same_rel_key(&r.rel_path, &rel))
            };
            Ok((root, rel, profile, existing))
        })
        .await?
    };

    if let Some(rec) = removed {
        let backend = profile.build_backend()?;
        backend
            .delete(&rec.remote_key)
            .await
            .map_err(|e| e.to_string())?;
        for asset_key in &rec.asset_keys {
            let _ = backend.delete(asset_key).await;
        }
    }

    crate::tasks::off_thread(move || {
        let _guard = locked(&vault.meta_lock);
        let mut records = load_published_unlocked(&root);
        let before = records.len();
        records.retain(|r| !same_rel_key(&r.rel_path, &rel_path));
        if records.len() != before {
            save_published_unlocked(&root, &records)?;
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_slugs_and_strips_note_extensions() {
        assert_eq!(
            sanitize_slug("Catatan Rapat Q1.md").unwrap(),
            "catatan-rapat-q1"
        );
        assert_eq!(
            sanitize_slug("  Keuangan / 2026.sheet.json  ").unwrap(),
            "keuangan-2026"
        );
        assert_eq!(sanitize_slug("Laporan.typ").unwrap(), "laporan");
        assert!(sanitize_slug("...").is_err());
    }

    #[test]
    fn builds_clean_public_urls_with_or_without_prefix() {
        assert_eq!(
            build_public_url("https://pub-123.r2.dev/", "/public/", "catatan.html"),
            "https://pub-123.r2.dev/public/catatan.html"
        );
        assert_eq!(
            build_public_url("https://notes.example.com", "", "laporan.pdf"),
            "https://notes.example.com/laporan.pdf"
        );
    }

    #[test]
    fn validates_asset_keys_against_traversal() {
        assert_eq!(
            validate_asset_remote_key("_assets/catatan/img.png").unwrap(),
            "_assets/catatan/img.png"
        );
        assert!(validate_asset_remote_key("../secret.png").is_err());
        assert!(validate_asset_remote_key("public/img.png").is_err());
        assert!(validate_asset_remote_key("_assets/../secret.png").is_err());
    }
}
