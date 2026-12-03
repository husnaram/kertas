//! Multi-device cloud sync state, configuration store, pairing & Tauri commands.

pub mod backend;
pub mod crypto;
pub mod engine;
pub mod merge;

use crate::folder::safe_vault_folder_name;
use crate::index::INDEX_CHANGED_EVENT;
use crate::launch::FILE_CHANGED_EVENT;
use crate::state::{display_path, locked, vault_of};
use backend::{
    build_http_client, S3Backend, S3Config, StorageBackend, SyncError, WebDavBackend, WebDavConfig,
};
use crypto::{open_pairing_token, seal_pairing_token, sha256_hex};
use engine::{now_utc_ms, run_sync, BaselineSnapshot, SyncStats};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};
use tauri::{Emitter, Manager};
use tokio::sync::Mutex as AsyncMutex;
use uuid::Uuid;

pub(crate) const SYNC_STATUS_EVENT: &str = "sync-status";

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum SyncProtocol {
    #[default]
    S3,
    Webdav,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum SyncPhaseState {
    #[default]
    Idle,
    Syncing,
    Synced,
    Offline,
    Error,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatusSummary {
    pub state: SyncPhaseState,
    pub last_synced_at_ms: Option<i64>,
    pub message: Option<String>,
    pub last_stats: Option<SyncStats>,
    pub configured: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSyncProfile {
    remote_vault_id: String,
    #[serde(default)]
    protocol: SyncProtocol,
    #[serde(default = "default_true")]
    auto_sync: bool,
    #[serde(default)]
    e2ee_enabled: bool,
    #[serde(default)]
    e2ee_passphrase: String,
    #[serde(default)]
    s3_endpoint: String,
    #[serde(default)]
    s3_region: String,
    #[serde(default)]
    s3_bucket: String,
    #[serde(default = "default_true")]
    s3_path_style: bool,
    #[serde(default)]
    s3_access_key_id: String,
    #[serde(default)]
    s3_secret_access_key: String,
    #[serde(default)]
    webdav_url: String,
    #[serde(default)]
    webdav_username: String,
    #[serde(default)]
    webdav_password: String,
    #[serde(default)]
    baseline: BaselineSnapshot,
    #[serde(default)]
    status: SyncStatusSummary,
}

fn default_true() -> bool {
    true
}

impl Default for StoredSyncProfile {
    fn default() -> Self {
        Self {
            remote_vault_id: format!("vault-{}", &Uuid::new_v4().to_string()[..12]),
            protocol: SyncProtocol::S3,
            auto_sync: true,
            e2ee_enabled: false,
            e2ee_passphrase: String::new(),
            s3_endpoint: String::new(),
            s3_region: "auto".to_string(),
            s3_bucket: String::new(),
            s3_path_style: true,
            s3_access_key_id: String::new(),
            s3_secret_access_key: String::new(),
            webdav_url: String::new(),
            webdav_username: String::new(),
            webdav_password: String::new(),
            baseline: BaselineSnapshot::default(),
            status: SyncStatusSummary::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConfigView {
    pub configured: bool,
    pub remote_vault_id: String,
    pub protocol: SyncProtocol,
    pub auto_sync: bool,
    pub e2ee_enabled: bool,
    pub has_e2ee_passphrase: bool,
    pub s3_endpoint: String,
    pub s3_region: String,
    pub s3_bucket: String,
    pub s3_path_style: bool,
    pub s3_access_key_id: String,
    pub has_s3_secret_access_key: bool,
    pub webdav_url: String,
    pub webdav_username: String,
    pub has_webdav_password: bool,
}

impl StoredSyncProfile {
    fn to_view(&self) -> SyncConfigView {
        SyncConfigView {
            configured: true,
            remote_vault_id: self.remote_vault_id.clone(),
            protocol: self.protocol,
            auto_sync: self.auto_sync,
            e2ee_enabled: self.e2ee_enabled,
            has_e2ee_passphrase: !self.e2ee_passphrase.is_empty(),
            s3_endpoint: self.s3_endpoint.clone(),
            s3_region: self.s3_region.clone(),
            s3_bucket: self.s3_bucket.clone(),
            s3_path_style: self.s3_path_style,
            s3_access_key_id: self.s3_access_key_id.clone(),
            has_s3_secret_access_key: !self.s3_secret_access_key.is_empty(),
            webdav_url: self.webdav_url.clone(),
            webdav_username: self.webdav_username.clone(),
            has_webdav_password: !self.webdav_password.is_empty(),
        }
    }

    fn apply_input(&mut self, input: &SyncConfigInput) -> Result<(), String> {
        let vault_id = sanitize_vault_id(&input.remote_vault_id)?;
        self.remote_vault_id = vault_id;
        self.protocol = input.protocol;
        self.auto_sync = input.auto_sync;
        self.e2ee_enabled = input.e2ee_enabled;

        if let Some(ref pass) = input.e2ee_passphrase {
            if !pass.is_empty() {
                self.e2ee_passphrase = pass.clone();
            }
        }
        if !self.e2ee_enabled && input.clear_e2ee_passphrase {
            self.e2ee_passphrase.clear();
        }
        if self.e2ee_enabled && self.e2ee_passphrase.trim().is_empty() {
            return Err(
                "Please enter an E2EE passphrase before enabling zero-knowledge encryption"
                    .to_string(),
            );
        }

        self.s3_endpoint = input.s3_endpoint.trim().trim_end_matches('/').to_string();
        self.s3_region = if input.s3_region.trim().is_empty() {
            "auto".to_string()
        } else {
            input.s3_region.trim().to_string()
        };
        self.s3_bucket = input.s3_bucket.trim().to_string();
        self.s3_path_style = input.s3_path_style;
        self.s3_access_key_id = input.s3_access_key_id.trim().to_string();
        if let Some(ref secret) = input.s3_secret_access_key {
            if !secret.is_empty() {
                self.s3_secret_access_key = secret.clone();
            }
        }

        self.webdav_url = input.webdav_url.trim().to_string();
        self.webdav_username = input.webdav_username.trim().to_string();
        if let Some(ref pw) = input.webdav_password {
            if !pw.is_empty() {
                self.webdav_password = pw.clone();
            }
        }

        validate_protocol_fields(self)?;
        self.status.configured = true;
        Ok(())
    }

    fn build_backend(&self) -> Result<Box<dyn StorageBackend>, SyncError> {
        let client = build_http_client()?;
        match self.protocol {
            SyncProtocol::S3 => Ok(Box::new(S3Backend::new(
                client,
                S3Config {
                    endpoint: self.s3_endpoint.clone(),
                    region: self.s3_region.clone(),
                    bucket: self.s3_bucket.clone(),
                    access_key_id: self.s3_access_key_id.clone(),
                    secret_access_key: self.s3_secret_access_key.clone(),
                    prefix: self.remote_vault_id.clone(),
                    path_style: self.s3_path_style,
                },
            )?)),
            SyncProtocol::Webdav => Ok(Box::new(WebDavBackend::new(
                client,
                WebDavConfig {
                    url: self.webdav_url.clone(),
                    username: self.webdav_username.clone(),
                    password: self.webdav_password.clone(),
                    prefix: self.remote_vault_id.clone(),
                },
            )?)),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConfigInput {
    pub remote_vault_id: String,
    pub protocol: SyncProtocol,
    pub auto_sync: bool,
    pub e2ee_enabled: bool,
    #[serde(default)]
    pub e2ee_passphrase: Option<String>,
    #[serde(default)]
    pub clear_e2ee_passphrase: bool,
    #[serde(default)]
    pub s3_endpoint: String,
    #[serde(default)]
    pub s3_region: String,
    #[serde(default)]
    pub s3_bucket: String,
    #[serde(default = "default_true")]
    pub s3_path_style: bool,
    #[serde(default)]
    pub s3_access_key_id: String,
    #[serde(default)]
    pub s3_secret_access_key: Option<String>,
    #[serde(default)]
    pub webdav_url: String,
    #[serde(default)]
    pub webdav_username: String,
    #[serde(default)]
    pub webdav_password: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairingPayload {
    vault_name: String,
    remote_vault_id: String,
    protocol: SyncProtocol,
    auto_sync: bool,
    e2ee_enabled: bool,
    e2ee_passphrase: String,
    s3_endpoint: String,
    s3_region: String,
    s3_bucket: String,
    s3_path_style: bool,
    s3_access_key_id: String,
    s3_secret_access_key: String,
    webdav_url: String,
    webdav_username: String,
    webdav_password: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub status: SyncStatusSummary,
    pub stats: SyncStats,
    pub tree_changed: bool,
    pub meta_changed: bool,
    pub updated_paths: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedVaultInfo {
    pub vault_path: String,
    pub vault_name: String,
    pub config: SyncConfigView,
}

#[derive(Default)]
pub struct SyncManager {
    vault_locks: StdMutex<HashMap<PathBuf, Arc<AsyncMutex<()>>>>,
}

impl SyncManager {
    fn lock_for(&self, root: &Path) -> Arc<AsyncMutex<()>> {
        let mut map = self.vault_locks.lock().unwrap_or_else(|p| p.into_inner());
        map.entry(root.to_path_buf())
            .or_insert_with(|| Arc::new(AsyncMutex::new(())))
            .clone()
    }
}

fn sanitize_vault_id(raw: &str) -> Result<String, String> {
    let clean: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = clean.trim_matches('-').to_string();
    if trimmed.is_empty() {
        return Err("Remote Vault ID cannot be empty".to_string());
    }
    Ok(trimmed)
}

fn validate_protocol_fields(profile: &StoredSyncProfile) -> Result<(), String> {
    match profile.protocol {
        SyncProtocol::S3 => {
            if profile.s3_endpoint.is_empty()
                || profile.s3_bucket.is_empty()
                || profile.s3_access_key_id.is_empty()
                || profile.s3_secret_access_key.is_empty()
            {
                return Err(
                    "S3 requires Endpoint URL, Bucket, Access Key ID, and Secret Access Key"
                        .to_string(),
                );
            }
        }
        SyncProtocol::Webdav => {
            if profile.webdav_url.is_empty() {
                return Err("WebDAV requires a server URL".to_string());
            }
        }
    }
    Ok(())
}

fn profile_path(app: &tauri::AppHandle, root: &Path) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("sync_profiles");
    let raw_key = root.to_string_lossy();
    let key = if cfg!(windows) {
        raw_key.to_lowercase()
    } else {
        raw_key.into_owned()
    };
    let digest = sha256_hex(key.as_bytes());
    Ok(dir.join(format!("{}.json", &digest[..24])))
}

fn load_profile(app: &tauri::AppHandle, root: &Path) -> Result<Option<StoredSyncProfile>, String> {
    let path = profile_path(app, root)?;
    if !path.is_file() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let parsed: StoredSyncProfile =
        serde_json::from_str(&raw).map_err(|e| format!("Corrupted local sync profile: {e}"))?;
    Ok(Some(parsed))
}

fn save_profile(
    app: &tauri::AppHandle,
    root: &Path,
    profile: &StoredSyncProfile,
) -> Result<(), String> {
    let path = profile_path(app, root)?;
    let dir = path.parent().ok_or("Invalid sync profile directory")?;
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

fn remove_profile(app: &tauri::AppHandle, root: &Path) -> Result<(), String> {
    let path = profile_path(app, root)?;
    if path.exists() {
        fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Returns stored S3 credentials for the vault at `root` when S3 sync is configured.
pub(crate) fn load_s3_sync_credentials(
    app: &tauri::AppHandle,
    root: &Path,
) -> Result<Option<S3Config>, String> {
    let Some(profile) = load_profile(app, root)? else {
        return Ok(None);
    };
    if profile.protocol != SyncProtocol::S3
        || profile.s3_endpoint.trim().is_empty()
        || profile.s3_bucket.trim().is_empty()
    {
        return Ok(None);
    }
    Ok(Some(S3Config {
        endpoint: profile.s3_endpoint,
        region: profile.s3_region,
        bucket: profile.s3_bucket,
        access_key_id: profile.s3_access_key_id,
        secret_access_key: profile.s3_secret_access_key,
        prefix: profile.remote_vault_id,
        path_style: profile.s3_path_style,
    }))
}

fn emit_status(window: &tauri::WebviewWindow, status: &SyncStatusSummary) {
    let _ = window.emit_to(window.label(), SYNC_STATUS_EVENT, status);
}

#[tauri::command]
pub(crate) async fn sync_get_config(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<SyncConfigView>, String> {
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
pub(crate) async fn sync_save_config(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    config: SyncConfigInput,
) -> Result<SyncConfigView, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let root = locked(&vault.root)
            .clone()
            .ok_or_else(|| "No folder is open".to_string())?;
        let mut profile = load_profile(&app, &root)?.unwrap_or_default();
        profile.apply_input(&config)?;
        save_profile(&app, &root, &profile)?;
        emit_status(&window, &profile.status);
        Ok(profile.to_view())
    })
    .await
}

#[tauri::command]
pub(crate) async fn sync_disconnect(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<SyncStatusSummary, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let root = locked(&vault.root)
            .clone()
            .ok_or_else(|| "No folder is open".to_string())?;
        remove_profile(&app, &root)?;
        let empty = SyncStatusSummary::default();
        emit_status(&window, &empty);
        Ok(empty)
    })
    .await
}

#[tauri::command]
pub(crate) async fn sync_get_status(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<SyncStatusSummary, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let Some(root) = locked(&vault.root).clone() else {
            return Ok(SyncStatusSummary::default());
        };
        Ok(load_profile(&app, &root)?
            .map(|p| p.status)
            .unwrap_or_default())
    })
    .await
}

#[tauri::command]
pub(crate) async fn sync_test_connection(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    config: SyncConfigInput,
) -> Result<String, String> {
    let existing = {
        let app = app.clone();
        let window = window.clone();
        crate::tasks::off_thread(move || {
            let vault = vault_of(&window);
            let root = locked(&vault.root).clone();
            match root {
                Some(root) => load_profile(&app, &root),
                None => Ok(None),
            }
        })
        .await?
    };

    let mut candidate = existing.unwrap_or_default();
    candidate.apply_input(&config)?;
    let backend = candidate.build_backend().map_err(|e| e.to_string())?;

    let server_ms = backend.server_time_ms().await.map_err(|e| e.to_string())?;
    if candidate.e2ee_enabled {
        // Verify passphrase against existing remote encrypted manifest if one is already stored.
        if let Some(salt_res) = backend
            .get("mode-e2ee/salt.json")
            .await
            .map_err(|e| e.to_string())?
        {
            let kdf: crypto::KdfParams = serde_json::from_slice(&salt_res.bytes)
                .map_err(|e| format!("Corrupted remote salt.json: {e}"))?;
            let key = crypto::derive_key(candidate.e2ee_passphrase.trim(), &kdf)?;
            if let Some(manifest_res) = backend
                .get("mode-e2ee/manifest.enc")
                .await
                .map_err(|e| e.to_string())?
            {
                crypto::decrypt_bytes(&key, &manifest_res.bytes, crypto::AAD_MANIFEST)?;
            }
        }
    }

    let clock_note = match server_ms {
        Some(ms) if (ms - now_utc_ms()).abs() > 30_000 => " (notice: device clock offset detected)",
        _ => "",
    };
    Ok(format!("Connection & credentials verified{clock_note}"))
}

#[tauri::command]
pub(crate) async fn sync_now(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<SyncReport, String> {
    let vault = vault_of(&window);
    let root = locked(&vault.root)
        .clone()
        .ok_or_else(|| "No vault is open".to_string())?;

    let vault_lock = app.state::<SyncManager>().lock_for(&root);
    let _sync_guard = vault_lock.lock().await;

    let mut profile = {
        let app_c = app.clone();
        let root_c = root.clone();
        crate::tasks::off_thread(move || load_profile(&app_c, &root_c)).await?
    }
    .ok_or_else(|| "Sync is not configured for this vault".to_string())?;

    let backend = profile.build_backend().map_err(|e| e.to_string())?;
    let syncing_status = SyncStatusSummary {
        state: SyncPhaseState::Syncing,
        last_synced_at_ms: profile.status.last_synced_at_ms,
        message: None,
        last_stats: profile.status.last_stats.clone(),
        configured: true,
    };
    emit_status(&window, &syncing_status);

    let outcome = run_sync(
        &root,
        backend.as_ref(),
        profile.e2ee_enabled,
        (!profile.e2ee_passphrase.is_empty()).then_some(profile.e2ee_passphrase.as_str()),
        &profile.baseline,
        Some(&vault.meta_lock),
    )
    .await;

    match outcome {
        Ok(res) => {
            let now = now_utc_ms();
            let status = SyncStatusSummary {
                state: SyncPhaseState::Synced,
                last_synced_at_ms: Some(now),
                message: None,
                last_stats: Some(res.stats.clone()),
                configured: true,
            };
            profile.baseline = res.next_baseline;
            profile.status = status.clone();
            {
                let app_c = app.clone();
                let root_c = root.clone();
                let prof_c = profile.clone();
                crate::tasks::off_thread(move || save_profile(&app_c, &root_c, &prof_c)).await?;
            }

            let updated_display: Vec<String> = res
                .changed_paths
                .iter()
                .map(|p| display_path(&vault, p).to_string_lossy().into_owned())
                .collect();

            // Refresh vault index & notify editor tabs if window still points to this vault.
            if locked(&vault.root).as_ref() == Some(&root) {
                for p in &res.changed_paths {
                    vault.index.refresh(p);
                }
                for disp in &updated_display {
                    let _ = window.emit_to(window.label(), FILE_CHANGED_EVENT, disp);
                }
                if res.tree_changed {
                    let _ = window.emit_to(window.label(), INDEX_CHANGED_EVENT, ());
                }
            }
            emit_status(&window, &status);

            Ok(SyncReport {
                status,
                stats: res.stats,
                tree_changed: res.tree_changed,
                meta_changed: res.meta_changed,
                updated_paths: updated_display,
            })
        }
        Err(err) => {
            let status = SyncStatusSummary {
                state: if err.is_offline() {
                    SyncPhaseState::Offline
                } else {
                    SyncPhaseState::Error
                },
                last_synced_at_ms: profile.status.last_synced_at_ms,
                message: Some(err.to_string()),
                last_stats: profile.status.last_stats.clone(),
                configured: true,
            };
            profile.status = status.clone();
            let app_c = app.clone();
            let root_c = root.clone();
            let prof_c = profile.clone();
            let _ = crate::tasks::off_thread(move || save_profile(&app_c, &root_c, &prof_c)).await;
            emit_status(&window, &status);
            Err(err.to_string())
        }
    }
}

#[tauri::command]
pub(crate) async fn sync_export_pairing(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    pairing_pin: String,
) -> Result<String, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let root = locked(&vault.root)
            .clone()
            .ok_or_else(|| "No folder is open".to_string())?;
        let profile = load_profile(&app, &root)?
            .ok_or_else(|| "Configure sync before exporting a pairing config".to_string())?;
        let vault_name = root
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| profile.remote_vault_id.clone());

        let payload = PairingPayload {
            vault_name,
            remote_vault_id: profile.remote_vault_id,
            protocol: profile.protocol,
            auto_sync: profile.auto_sync,
            e2ee_enabled: profile.e2ee_enabled,
            e2ee_passphrase: profile.e2ee_passphrase,
            s3_endpoint: profile.s3_endpoint,
            s3_region: profile.s3_region,
            s3_bucket: profile.s3_bucket,
            s3_path_style: profile.s3_path_style,
            s3_access_key_id: profile.s3_access_key_id,
            s3_secret_access_key: profile.s3_secret_access_key,
            webdav_url: profile.webdav_url,
            webdav_username: profile.webdav_username,
            webdav_password: profile.webdav_password,
        };
        seal_pairing_token(&payload, &pairing_pin)
    })
    .await
}

fn prepare_vault_folder(
    app: &tauri::AppHandle,
    vault_name: &str,
    target_folder: Option<&str>,
) -> Result<(PathBuf, String), String> {
    if let Some(custom) = target_folder.map(str::trim).filter(|s| !s.is_empty()) {
        let dir = PathBuf::from(custom);
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let resolved = dir.canonicalize().map_err(|e| e.to_string())?;
        let display_name = resolved
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| vault_name.to_string());
        return Ok((resolved, display_name));
    }

    let safe = safe_vault_folder_name(vault_name)?;
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("vaults");
    let target = base.join(&safe);
    fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    let resolved = target.canonicalize().map_err(|e| e.to_string())?;
    Ok((resolved, safe))
}

#[tauri::command]
pub(crate) async fn sync_import_pairing(
    app: tauri::AppHandle,
    payload: String,
    pairing_pin: String,
    vault_name: Option<String>,
    target_folder: Option<String>,
) -> Result<ConnectedVaultInfo, String> {
    crate::tasks::off_thread(move || {
        let decoded: PairingPayload = open_pairing_token(&payload, &pairing_pin)?;
        let wanted_name = vault_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&decoded.vault_name)
            .to_string();

        let (resolved_dir, final_name) =
            prepare_vault_folder(&app, &wanted_name, target_folder.as_deref())?;

        let mut profile = StoredSyncProfile {
            remote_vault_id: decoded.remote_vault_id,
            protocol: decoded.protocol,
            auto_sync: decoded.auto_sync,
            e2ee_enabled: decoded.e2ee_enabled,
            e2ee_passphrase: decoded.e2ee_passphrase,
            s3_endpoint: decoded.s3_endpoint,
            s3_region: decoded.s3_region,
            s3_bucket: decoded.s3_bucket,
            s3_path_style: decoded.s3_path_style,
            s3_access_key_id: decoded.s3_access_key_id,
            s3_secret_access_key: decoded.s3_secret_access_key,
            webdav_url: decoded.webdav_url,
            webdav_username: decoded.webdav_username,
            webdav_password: decoded.webdav_password,
            baseline: BaselineSnapshot::default(),
            status: SyncStatusSummary {
                configured: true,
                ..Default::default()
            },
        };
        validate_protocol_fields(&profile)?;
        if profile.e2ee_enabled && profile.e2ee_passphrase.trim().is_empty() {
            return Err("Paired vault requires an E2EE passphrase".to_string());
        }
        profile.status.configured = true;
        save_profile(&app, &resolved_dir, &profile)?;

        Ok(ConnectedVaultInfo {
            vault_path: crate::cli::plain(resolved_dir),
            vault_name: final_name,
            config: profile.to_view(),
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn sync_connect_remote_vault(
    app: tauri::AppHandle,
    vault_name: String,
    target_folder: Option<String>,
    config: SyncConfigInput,
) -> Result<ConnectedVaultInfo, String> {
    crate::tasks::off_thread(move || {
        let mut profile = StoredSyncProfile::default();
        profile.apply_input(&config)?;
        let (resolved_dir, final_name) =
            prepare_vault_folder(&app, &vault_name, target_folder.as_deref())?;
        save_profile(&app, &resolved_dir, &profile)?;
        Ok(ConnectedVaultInfo {
            vault_path: crate::cli::plain(resolved_dir),
            vault_name: final_name,
            config: profile.to_view(),
        })
    })
    .await
}
