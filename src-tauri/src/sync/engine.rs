//! Three-way manifest sync engine with Last-Write-Wins & JSON metadata auto-merge.

use crate::sync::backend::{RemoteObjectInfo, StorageBackend, SyncError};
use crate::sync::crypto::{
    decrypt_bytes, derive_key, encrypt_bytes, sha256_hex, KdfParams, AAD_MANIFEST,
};
use crate::sync::merge::{
    merge_dictionary_three_way, merge_pins_three_way, merge_tags_three_way, TagsMap,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const MANIFEST_VERSION: u32 = 1;
const E2EE_PREFIX: &str = "mode-e2ee";
const PLAINTEXT_PREFIX: &str = "mode-plaintext";
const SALT_KEY: &str = "mode-e2ee/salt.json";
const MANIFEST_ENC_KEY: &str = "mode-e2ee/manifest.enc";
const REMOTE_MANIFEST_PLAIN_KEY: &str = "mode-plaintext/.kertas-sync/remote-manifest.json";

const META_TAGS_REL: &str = ".kertas/tags.json";
const META_PINS_REL: &str = ".kertas/pins.json";
const META_DICT_REL: &str = ".kertas/dictionary.json";

const ATTACHMENT_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif", "pdf", "mp4", "webm", "mov",
    "m4v", "mp3", "wav", "ogg", "m4a", "flac",
];

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncStats {
    pub uploaded: usize,
    pub downloaded: usize,
    pub deleted_local: usize,
    pub deleted_remote: usize,
    pub merged_meta: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ManifestEntry {
    pub sha256: String,
    pub size: u64,
    pub modified_at_ms: i64,
    #[serde(default)]
    pub deleted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncManifest {
    pub version: u32,
    pub updated_at_ms: i64,
    #[serde(default)]
    pub entries: BTreeMap<String, ManifestEntry>,
}

impl Default for SyncManifest {
    fn default() -> Self {
        Self {
            version: MANIFEST_VERSION,
            updated_at_ms: now_utc_ms(),
            entries: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BaselineSnapshot {
    pub version: u32,
    pub e2ee: bool,
    pub last_sync_ms: i64,
    #[serde(default)]
    pub entries: BTreeMap<String, ManifestEntry>,
    #[serde(default)]
    pub meta_snapshots: BTreeMap<String, String>,
}

#[derive(Clone, Debug)]
struct LocalFile {
    bytes: Vec<u8>,
    sha256: String,
    size: u64,
    modified_at_ms: i64,
}

pub struct SyncOutcome {
    pub stats: SyncStats,
    pub changed_paths: Vec<PathBuf>,
    pub tree_changed: bool,
    pub meta_changed: bool,
    pub next_baseline: BaselineSnapshot,
}

pub fn now_utc_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn is_meta_rel(rel: &str) -> bool {
    matches!(rel, META_TAGS_REL | META_PINS_REL | META_DICT_REL)
}

pub fn is_syncable_rel_path(rel: &str) -> bool {
    if is_meta_rel(rel) {
        return true;
    }
    if rel.is_empty() {
        return false;
    }
    let parts: Vec<&str> = rel.split('/').collect();
    if parts.iter().any(|p| p.is_empty() || p.starts_with('.')) {
        return false;
    }
    if matches!(
        parts[0],
        ".trash" | ".git" | "node_modules" | ".kertas-sync"
    ) {
        return false;
    }
    if parts[0] == "attachments" {
        return true;
    }
    let lower = rel.to_ascii_lowercase();
    if lower.ends_with(".sheet.json") {
        return true;
    }
    let ext = rel
        .rsplit('.')
        .next()
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(ext.as_str(), "md" | "typ" | "csv") || ATTACHMENT_EXTS.contains(&ext.as_str())
}

pub fn sanitize_rel_path(raw: &str) -> Option<String> {
    let normalized = raw.trim().replace('\\', "/");
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.contains(':')
        || normalized.contains('\0')
    {
        return None;
    }
    let path = Path::new(&normalized);
    let mut parts = Vec::new();
    for comp in path.components() {
        match comp {
            Component::Normal(s) => {
                let text = s.to_str()?;
                if text.is_empty() {
                    return None;
                }
                parts.push(text.to_string());
            }
            _ => return None,
        }
    }
    let rel = parts.join("/");
    is_syncable_rel_path(&rel).then_some(rel)
}

fn rel_to_local_path(root: &Path, rel: &str) -> PathBuf {
    let mut path = root.to_path_buf();
    for seg in rel.split('/') {
        path.push(seg);
    }
    path
}

fn modified_ms_from_meta(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or_else(now_utc_ms)
}

fn scan_local_dir_recursive(
    root: &Path,
    dir: &Path,
    prefix: &str,
    out: &mut BTreeMap<String, LocalFile>,
) -> Result<(), SyncError> {
    let entries = fs::read_dir(dir).map_err(|e| {
        SyncError::Remote(format!(
            "Failed reading vault directory {}: {e}",
            dir.display()
        ))
    })?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        let rel = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            let allowed_hidden_dir = rel == ".kertas";
            if name.starts_with('.') && !allowed_hidden_dir {
                continue;
            }
            if matches!(
                name.as_str(),
                "node_modules" | ".trash" | ".git" | ".kertas-sync"
            ) {
                continue;
            }
            scan_local_dir_recursive(root, &path, &rel, out)?;
        } else if file_type.is_file() && is_syncable_rel_path(&rel) {
            let Ok(meta) = fs::metadata(&path) else {
                continue;
            };
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            let sha256 = sha256_hex(&bytes);
            out.insert(
                rel,
                LocalFile {
                    size: bytes.len() as u64,
                    bytes,
                    sha256,
                    modified_at_ms: modified_ms_from_meta(&meta),
                },
            );
        }
    }
    let _ = root;
    Ok(())
}

fn scan_local_vault(root: &Path) -> Result<BTreeMap<String, LocalFile>, SyncError> {
    let mut files = BTreeMap::new();
    if root.is_dir() {
        scan_local_dir_recursive(root, root, "", &mut files)?;
    }
    Ok(files)
}

fn write_local_atomic(path: &Path, bytes: &[u8], modified_at_ms: i64) -> Result<i64, SyncError> {
    let parent = path
        .parent()
        .ok_or_else(|| SyncError::Remote("Invalid destination file path".to_string()))?;
    fs::create_dir_all(parent).map_err(|e| {
        SyncError::Remote(format!("Failed creating folder {}: {e}", parent.display()))
    })?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| SyncError::Remote(format!("Failed creating temp file: {e}")))?;
    temp.write_all(bytes)
        .and_then(|_| temp.flush())
        .map_err(|e| SyncError::Remote(format!("Failed writing temp file: {e}")))?;
    if modified_at_ms > 0 {
        let st = UNIX_EPOCH + Duration::from_millis(modified_at_ms as u64);
        let _ = temp.as_file().set_modified(st);
    }
    temp.persist(path)
        .map_err(|e| SyncError::Remote(format!("Failed saving {}: {}", path.display(), e.error)))?;
    let actual_mtime = fs::metadata(path)
        .map(|m| modified_ms_from_meta(&m))
        .unwrap_or(modified_at_ms);
    Ok(actual_mtime)
}

fn remove_local_file_and_empty_parents(root: &Path, rel: &str) {
    let path = rel_to_local_path(root, rel);
    let _ = fs::remove_file(&path);
    let mut cur = path.parent();
    while let Some(dir) = cur {
        if dir == root || dir.file_name().is_some_and(|n| n == ".kertas") {
            break;
        }
        if fs::read_dir(dir).is_ok_and(|mut it| it.next().is_none()) {
            let _ = fs::remove_dir(dir);
            cur = dir.parent();
        } else {
            break;
        }
    }
}

enum CodecSession {
    Plaintext,
    E2ee {
        key: [u8; 32],
        kdf: KdfParams,
        salt_needs_upload: bool,
    },
}

struct RemoteState {
    codec: CodecSession,
    manifest: SyncManifest,
    /// Keys from `mode-plaintext/` discovered remotely that weren't in remote manifest yet.
    untracked_plain: HashMap<String, RemoteObjectInfo>,
}

async fn load_remote_state(
    backend: &dyn StorageBackend,
    e2ee: bool,
    passphrase: Option<&str>,
) -> Result<RemoteState, SyncError> {
    if e2ee {
        let pass = passphrase
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                SyncError::Crypto(
                    "E2EE is enabled, please enter the vault encryption passphrase".to_string(),
                )
            })?;

        let salt_res = backend.get(SALT_KEY).await?;
        let manifest_res = backend.get(MANIFEST_ENC_KEY).await?;

        let (kdf, salt_needs_upload) = match salt_res {
            Some(res) => {
                let parsed: KdfParams = serde_json::from_slice(&res.bytes)
                    .map_err(|e| SyncError::Crypto(format!("Corrupted remote salt.json: {e}")))?;
                (parsed, false)
            }
            None => {
                if manifest_res.is_some() {
                    return Err(SyncError::Remote(
                        "Remote E2EE manifest exists without salt.json".to_string(),
                    ));
                }
                (KdfParams::generate_default(), true)
            }
        };

        let key = derive_key(pass, &kdf).map_err(SyncError::Crypto)?;
        let manifest = match manifest_res {
            Some(res) => {
                let plain =
                    decrypt_bytes(&key, &res.bytes, AAD_MANIFEST).map_err(SyncError::Crypto)?;
                serde_json::from_slice::<SyncManifest>(&plain).map_err(|e| {
                    SyncError::Remote(format!("Corrupted remote encrypted manifest: {e}"))
                })?
            }
            None => SyncManifest::default(),
        };

        Ok(RemoteState {
            codec: CodecSession::E2ee {
                key,
                kdf,
                salt_needs_upload,
            },
            manifest,
            untracked_plain: HashMap::new(),
        })
    } else {
        let manifest = match backend.get(REMOTE_MANIFEST_PLAIN_KEY).await? {
            Some(res) => serde_json::from_slice::<SyncManifest>(&res.bytes)
                .map_err(|e| SyncError::Remote(format!("Corrupted remote-manifest.json: {e}")))?,
            None => SyncManifest::default(),
        };

        let mut untracked_plain = HashMap::new();
        let objects = backend.list(PLAINTEXT_PREFIX).await?;
        for obj in objects {
            let trimmed = obj
                .key
                .strip_prefix(&format!("{PLAINTEXT_PREFIX}/"))
                .unwrap_or(&obj.key);
            if let Some(rel) = sanitize_rel_path(trimmed) {
                let known_active = manifest.entries.get(&rel).is_some_and(|e| !e.deleted);
                let deleted_recently = manifest.entries.get(&rel).is_some_and(|e| {
                    e.deleted
                        && obj
                            .last_modified_ms
                            .is_none_or(|m| m <= e.modified_at_ms + 2_000)
                });
                if !known_active && !deleted_recently {
                    untracked_plain.insert(rel, obj);
                }
            }
        }

        Ok(RemoteState {
            codec: CodecSession::Plaintext,
            manifest,
            untracked_plain,
        })
    }
}

async fn download_remote_bytes(
    backend: &dyn StorageBackend,
    codec: &CodecSession,
    rel: &str,
    entry: &ManifestEntry,
) -> Result<Option<Vec<u8>>, SyncError> {
    match codec {
        CodecSession::Plaintext => {
            let key = format!("{PLAINTEXT_PREFIX}/{rel}");
            Ok(backend.get(&key).await?.map(|r| r.bytes))
        }
        CodecSession::E2ee { key, .. } => {
            let Some(ref oid) = entry.object_id else {
                return Ok(None);
            };
            let obj_key = format!("{E2EE_PREFIX}/objects/{oid}.bin");
            let Some(res) = backend.get(&obj_key).await? else {
                return Ok(None);
            };
            let plain =
                decrypt_bytes(key, &res.bytes, oid.as_bytes()).map_err(SyncError::Crypto)?;
            Ok(Some(plain))
        }
    }
}

async fn upload_remote_bytes(
    backend: &dyn StorageBackend,
    codec: &CodecSession,
    rel: &str,
    bytes: &[u8],
    sha256: &str,
    reusable_sha_to_oid: &mut HashMap<String, String>,
) -> Result<Option<String>, SyncError> {
    match codec {
        CodecSession::Plaintext => {
            let key = format!("{PLAINTEXT_PREFIX}/{rel}");
            backend.put(&key, bytes.to_vec()).await?;
            Ok(None)
        }
        CodecSession::E2ee { key, .. } => {
            if let Some(existing_oid) = reusable_sha_to_oid.get(sha256) {
                return Ok(Some(existing_oid.clone()));
            }
            let oid = Uuid::new_v4().to_string();
            let obj_key = format!("{E2EE_PREFIX}/objects/{oid}.bin");
            let encrypted = encrypt_bytes(key, bytes, oid.as_bytes()).map_err(SyncError::Crypto)?;
            backend.put(&obj_key, encrypted).await?;
            reusable_sha_to_oid.insert(sha256.to_string(), oid.clone());
            Ok(Some(oid))
        }
    }
}

#[derive(Serialize, Deserialize, Default)]
struct TagsDocWire {
    #[serde(default)]
    notes: TagsMap,
}

#[derive(Serialize, Deserialize, Default)]
struct PinsDocWire {
    #[serde(default)]
    pinned: Vec<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct DictDocWire {
    #[serde(default)]
    words: Vec<String>,
}

fn three_way_merge_meta_bytes(
    rel: &str,
    base_bytes: &[u8],
    local_bytes: &[u8],
    remote_bytes: &[u8],
) -> Result<Vec<u8>, SyncError> {
    match rel {
        META_TAGS_REL => {
            let b: TagsDocWire = if base_bytes.is_empty() {
                Default::default()
            } else {
                serde_json::from_slice(base_bytes).unwrap_or_default()
            };
            let l: TagsDocWire = if local_bytes.is_empty() {
                Default::default()
            } else {
                serde_json::from_slice(local_bytes).unwrap_or_default()
            };
            let r: TagsDocWire = if remote_bytes.is_empty() {
                Default::default()
            } else {
                serde_json::from_slice(remote_bytes).unwrap_or_default()
            };
            let merged = merge_tags_three_way(&b.notes, &l.notes, &r.notes);
            if merged.is_empty() {
                Ok(Vec::new())
            } else {
                serde_json::to_vec_pretty(&TagsDocWire { notes: merged })
                    .map_err(|e| SyncError::Remote(e.to_string()))
            }
        }
        META_PINS_REL => {
            let b: PinsDocWire = if base_bytes.is_empty() {
                Default::default()
            } else {
                serde_json::from_slice(base_bytes).unwrap_or_default()
            };
            let l: PinsDocWire = if local_bytes.is_empty() {
                Default::default()
            } else {
                serde_json::from_slice(local_bytes).unwrap_or_default()
            };
            let r: PinsDocWire = if remote_bytes.is_empty() {
                Default::default()
            } else {
                serde_json::from_slice(remote_bytes).unwrap_or_default()
            };
            let merged = merge_pins_three_way(&b.pinned, &l.pinned, &r.pinned);
            if merged.is_empty() {
                Ok(Vec::new())
            } else {
                serde_json::to_vec_pretty(&PinsDocWire { pinned: merged })
                    .map_err(|e| SyncError::Remote(e.to_string()))
            }
        }
        META_DICT_REL => {
            let b: DictDocWire = if base_bytes.is_empty() {
                Default::default()
            } else {
                serde_json::from_slice(base_bytes).unwrap_or_default()
            };
            let l: DictDocWire = if local_bytes.is_empty() {
                Default::default()
            } else {
                serde_json::from_slice(local_bytes).unwrap_or_default()
            };
            let r: DictDocWire = if remote_bytes.is_empty() {
                Default::default()
            } else {
                serde_json::from_slice(remote_bytes).unwrap_or_default()
            };
            let merged = merge_dictionary_three_way(&b.words, &l.words, &r.words);
            if merged.is_empty() {
                Ok(Vec::new())
            } else {
                serde_json::to_vec_pretty(&DictDocWire { words: merged })
                    .map_err(|e| SyncError::Remote(e.to_string()))
            }
        }
        _ => Ok(local_bytes.to_vec()),
    }
}

fn local_matches_base(local: &LocalFile, base: &ManifestEntry) -> bool {
    !base.deleted && local.sha256 == base.sha256
}

fn remote_matches_base(remote: Option<&ManifestEntry>, base: Option<&ManifestEntry>) -> bool {
    match (remote, base) {
        (Some(r), Some(b)) => r.deleted == b.deleted && (r.deleted || r.sha256 == b.sha256),
        (None, None) => true,
        _ => false,
    }
}

/// Runs a complete three-way sync pass between local `vault_root` and `backend`.
/// Locks `meta_lock` whenever updating `.kertas/*.json` metadata on disk.
pub async fn run_sync(
    vault_root: &Path,
    backend: &dyn StorageBackend,
    e2ee: bool,
    passphrase: Option<&str>,
    baseline: &BaselineSnapshot,
    meta_lock: Option<&Mutex<()>>,
) -> Result<SyncOutcome, SyncError> {
    let local_now = now_utc_ms();
    let server_ms = backend.server_time_ms().await?;
    let clock_offset_ms = server_ms
        .map(|srv| srv - local_now)
        .filter(|delta| delta.abs() > 5_000)
        .unwrap_or(0);
    let adjusted_now = local_now + clock_offset_ms;

    let mut remote_state = load_remote_state(backend, e2ee, passphrase).await?;

    // Hydrate externally added plaintext objects into effective remote view.
    for (rel, obj) in &remote_state.untracked_plain {
        let full_key = format!("{PLAINTEXT_PREFIX}/{rel}");
        if let Some(fetched) = backend.get(&full_key).await? {
            let sha = sha256_hex(&fetched.bytes);
            let mtime = obj
                .last_modified_ms
                .or(fetched.last_modified_ms)
                .unwrap_or(adjusted_now);
            remote_state.manifest.entries.insert(
                rel.clone(),
                ManifestEntry {
                    sha256: sha,
                    size: fetched.bytes.len() as u64,
                    modified_at_ms: mtime,
                    deleted: false,
                    object_id: None,
                },
            );
        }
    }

    let local_files = scan_local_vault(vault_root)?;
    let empty_base = BTreeMap::new();
    let effective_base_entries = if baseline.e2ee == e2ee {
        &baseline.entries
    } else {
        // Switched plaintext <-> E2EE mode cleanly treats previous mode baseline as absent.
        &empty_base
    };

    // Index existing remote sha256 -> object_id for zero-knowledge dedup.
    let mut sha_to_oid: HashMap<String, String> = HashMap::new();
    for entry in remote_state.manifest.entries.values() {
        if !entry.deleted {
            if let Some(ref oid) = entry.object_id {
                sha_to_oid
                    .entry(entry.sha256.clone())
                    .or_insert_with(|| oid.clone());
            }
        }
    }

    let prev_referenced_oids: HashSet<String> = remote_state
        .manifest
        .entries
        .values()
        .filter(|e| !e.deleted)
        .filter_map(|e| e.object_id.clone())
        .collect();

    let mut all_paths: HashSet<String> = HashSet::new();
    all_paths.extend(effective_base_entries.keys().cloned());
    all_paths.extend(local_files.keys().cloned());
    all_paths.extend(remote_state.manifest.entries.keys().cloned());

    let mut sorted_paths: Vec<String> = all_paths
        .into_iter()
        .filter_map(|p| sanitize_rel_path(&p))
        .collect();
    sorted_paths.sort();

    let mut next_manifest = remote_state.manifest.clone();
    let mut next_baseline_entries = BTreeMap::new();
    let mut next_meta_snapshots = baseline.meta_snapshots.clone();
    let mut stats = SyncStats::default();
    let mut changed_paths = Vec::new();
    let mut tree_changed = false;
    let mut meta_changed = false;
    let mut manifest_dirty = !remote_state.untracked_plain.is_empty();

    for rel in sorted_paths {
        let base_entry = effective_base_entries.get(&rel);
        let local_entry = local_files.get(&rel);
        let remote_entry = remote_state.manifest.entries.get(&rel);

        if is_meta_rel(&rel) {
            let merged_outcome = sync_meta_file(
                vault_root,
                backend,
                &remote_state.codec,
                &rel,
                base_entry,
                local_entry,
                remote_entry,
                baseline
                    .meta_snapshots
                    .get(&rel)
                    .map(String::as_bytes)
                    .unwrap_or(&[]),
                adjusted_now,
                meta_lock,
                &mut sha_to_oid,
            )
            .await?;

            if let Some(merged) = merged_outcome {
                if merged.local_written {
                    changed_paths.push(rel_to_local_path(vault_root, &rel));
                    meta_changed = true;
                }
                if merged.remote_written {
                    manifest_dirty = true;
                }
                if merged.was_merged {
                    stats.merged_meta += 1;
                } else if merged.remote_written {
                    stats.uploaded += 1;
                } else if merged.local_written {
                    stats.downloaded += 1;
                }
                if let Some(snapshot_text) = merged.snapshot_text {
                    next_meta_snapshots.insert(rel.clone(), snapshot_text);
                } else {
                    next_meta_snapshots.remove(&rel);
                }
                if let Some(m_entry) = merged.manifest_entry {
                    next_manifest.entries.insert(rel.clone(), m_entry.clone());
                    next_baseline_entries.insert(rel.clone(), m_entry);
                }
            } else if let Some(existing) = remote_entry {
                next_baseline_entries.insert(rel.clone(), existing.clone());
            }
            continue;
        }

        let local_unchanged = match (local_entry, base_entry) {
            (Some(l), Some(b)) => local_matches_base(l, b),
            (None, None) => true,
            (None, Some(b)) => b.deleted,
            _ => false,
        };
        let remote_unchanged = remote_matches_base(remote_entry, base_entry);

        match (local_entry, remote_entry) {
            // Identical active content on both sides.
            (Some(l), Some(r)) if !r.deleted && l.sha256 == r.sha256 => {
                next_baseline_entries.insert(
                    rel.clone(),
                    ManifestEntry {
                        sha256: l.sha256.clone(),
                        size: l.size,
                        modified_at_ms: l.modified_at_ms,
                        deleted: false,
                        object_id: r.object_id.clone(),
                    },
                );
            }

            // Already deleted remotely (or absent on both).
            (None, Some(r)) if r.deleted => {
                next_baseline_entries.insert(rel.clone(), r.clone());
            }
            (None, None) => {}

            // Only local exists -> upload local.
            (Some(l), None) => {
                push_local_entry(
                    backend,
                    &remote_state.codec,
                    &rel,
                    l,
                    clock_offset_ms,
                    &mut sha_to_oid,
                    &mut next_manifest,
                    &mut next_baseline_entries,
                    &mut stats,
                    &mut manifest_dirty,
                )
                .await?;
            }

            // Local changed while remote remained untouched -> upload local.
            (Some(l), Some(_)) if remote_unchanged && !local_unchanged => {
                push_local_entry(
                    backend,
                    &remote_state.codec,
                    &rel,
                    l,
                    clock_offset_ms,
                    &mut sha_to_oid,
                    &mut next_manifest,
                    &mut next_baseline_entries,
                    &mut stats,
                    &mut manifest_dirty,
                )
                .await?;
            }

            // Remote added or untouched locally -> download remote active object.
            (None, Some(r)) if base_entry.is_none() || local_unchanged => {
                if pull_remote_entry(
                    vault_root,
                    backend,
                    &remote_state.codec,
                    &rel,
                    r,
                    &mut next_baseline_entries,
                    &mut stats,
                    &mut changed_paths,
                )
                .await?
                {
                    tree_changed = true;
                }
            }

            // Local untouched and remote updated -> download remote.
            (Some(_), Some(r)) if !r.deleted && local_unchanged && !remote_unchanged => {
                pull_remote_entry(
                    vault_root,
                    backend,
                    &remote_state.codec,
                    &rel,
                    r,
                    &mut next_baseline_entries,
                    &mut stats,
                    &mut changed_paths,
                )
                .await?;
            }

            // Remote deleted while local untouched -> delete local.
            (Some(_), Some(r)) if r.deleted && local_unchanged => {
                let path = rel_to_local_path(vault_root, &rel);
                remove_local_file_and_empty_parents(vault_root, &rel);
                next_baseline_entries.insert(rel.clone(), r.clone());
                stats.deleted_local += 1;
                tree_changed = true;
                changed_paths.push(path);
            }

            // Local deleted after last sync while remote still active -> LWW vs tombstone.
            (None, Some(r)) => {
                let remote_wins = !remote_unchanged && r.modified_at_ms > adjusted_now;
                if remote_wins {
                    if pull_remote_entry(
                        vault_root,
                        backend,
                        &remote_state.codec,
                        &rel,
                        r,
                        &mut next_baseline_entries,
                        &mut stats,
                        &mut changed_paths,
                    )
                    .await?
                    {
                        tree_changed = true;
                    }
                } else {
                    if matches!(remote_state.codec, CodecSession::Plaintext) {
                        backend.delete(&format!("{PLAINTEXT_PREFIX}/{rel}")).await?;
                    }
                    let tomb = ManifestEntry {
                        sha256: String::new(),
                        size: 0,
                        modified_at_ms: adjusted_now,
                        deleted: true,
                        object_id: None,
                    };
                    next_manifest.entries.insert(rel.clone(), tomb.clone());
                    next_baseline_entries.insert(rel.clone(), tomb);
                    stats.deleted_remote += 1;
                    manifest_dirty = true;
                }
            }

            // Both modified -> Last-Write-Wins without conflict file duplicates.
            (Some(l), Some(r)) => {
                let local_ts = l.modified_at_ms + clock_offset_ms;
                let remote_wins = if r.deleted {
                    r.modified_at_ms > local_ts
                } else {
                    r.modified_at_ms > local_ts
                        || (r.modified_at_ms == local_ts && r.sha256 > l.sha256)
                };

                if remote_wins && !r.deleted {
                    pull_remote_entry(
                        vault_root,
                        backend,
                        &remote_state.codec,
                        &rel,
                        r,
                        &mut next_baseline_entries,
                        &mut stats,
                        &mut changed_paths,
                    )
                    .await?;
                } else if remote_wins && r.deleted {
                    let path = rel_to_local_path(vault_root, &rel);
                    remove_local_file_and_empty_parents(vault_root, &rel);
                    next_baseline_entries.insert(rel.clone(), r.clone());
                    stats.deleted_local += 1;
                    tree_changed = true;
                    changed_paths.push(path);
                } else {
                    push_local_entry(
                        backend,
                        &remote_state.codec,
                        &rel,
                        l,
                        clock_offset_ms,
                        &mut sha_to_oid,
                        &mut next_manifest,
                        &mut next_baseline_entries,
                        &mut stats,
                        &mut manifest_dirty,
                    )
                    .await?;
                }
            }
        }
    }

    if manifest_dirty {
        next_manifest.updated_at_ms = adjusted_now;
        let json = serde_json::to_vec_pretty(&next_manifest)
            .map_err(|e| SyncError::Remote(e.to_string()))?;
        match &remote_state.codec {
            CodecSession::Plaintext => {
                backend.put(REMOTE_MANIFEST_PLAIN_KEY, json).await?;
            }
            CodecSession::E2ee {
                key,
                kdf,
                salt_needs_upload,
            } => {
                if *salt_needs_upload {
                    let salt_json = serde_json::to_vec_pretty(kdf)
                        .map_err(|e| SyncError::Remote(e.to_string()))?;
                    backend.put(SALT_KEY, salt_json).await?;
                }
                let enc_manifest =
                    encrypt_bytes(key, &json, AAD_MANIFEST).map_err(SyncError::Crypto)?;
                backend.put(MANIFEST_ENC_KEY, enc_manifest).await?;

                // Safe GC of unreferenced ciphertext blobs after manifest.enc commits.
                let next_referenced: HashSet<String> = next_manifest
                    .entries
                    .values()
                    .filter(|e| !e.deleted)
                    .filter_map(|e| e.object_id.clone())
                    .collect();
                for old_oid in prev_referenced_oids {
                    if !next_referenced.contains(&old_oid) {
                        let _ = backend
                            .delete(&format!("{E2EE_PREFIX}/objects/{old_oid}.bin"))
                            .await;
                    }
                }
            }
        }
    }

    Ok(SyncOutcome {
        stats,
        changed_paths,
        tree_changed,
        meta_changed,
        next_baseline: BaselineSnapshot {
            version: MANIFEST_VERSION,
            e2ee,
            last_sync_ms: adjusted_now,
            entries: next_baseline_entries,
            meta_snapshots: next_meta_snapshots,
        },
    })
}

struct MetaSyncResult {
    local_written: bool,
    remote_written: bool,
    was_merged: bool,
    manifest_entry: Option<ManifestEntry>,
    snapshot_text: Option<String>,
}

#[allow(clippy::too_many_arguments)]
async fn push_local_entry(
    backend: &dyn StorageBackend,
    codec: &CodecSession,
    rel: &str,
    local: &LocalFile,
    clock_offset_ms: i64,
    sha_to_oid: &mut HashMap<String, String>,
    next_manifest: &mut SyncManifest,
    next_baseline_entries: &mut BTreeMap<String, ManifestEntry>,
    stats: &mut SyncStats,
    manifest_dirty: &mut bool,
) -> Result<(), SyncError> {
    let ts = (local.modified_at_ms + clock_offset_ms).max(1);
    let oid =
        upload_remote_bytes(backend, codec, rel, &local.bytes, &local.sha256, sha_to_oid).await?;
    let entry = ManifestEntry {
        sha256: local.sha256.clone(),
        size: local.size,
        modified_at_ms: ts,
        deleted: false,
        object_id: oid,
    };
    next_manifest.entries.insert(rel.to_string(), entry.clone());
    next_baseline_entries.insert(
        rel.to_string(),
        ManifestEntry {
            modified_at_ms: local.modified_at_ms,
            ..entry
        },
    );
    stats.uploaded += 1;
    *manifest_dirty = true;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn pull_remote_entry(
    vault_root: &Path,
    backend: &dyn StorageBackend,
    codec: &CodecSession,
    rel: &str,
    remote: &ManifestEntry,
    next_baseline_entries: &mut BTreeMap<String, ManifestEntry>,
    stats: &mut SyncStats,
    changed_paths: &mut Vec<PathBuf>,
) -> Result<bool, SyncError> {
    let Some(bytes) = download_remote_bytes(backend, codec, rel, remote).await? else {
        return Ok(false);
    };
    let path = rel_to_local_path(vault_root, rel);
    let disk_mtime = write_local_atomic(&path, &bytes, remote.modified_at_ms)?;
    next_baseline_entries.insert(
        rel.to_string(),
        ManifestEntry {
            sha256: sha256_hex(&bytes),
            size: bytes.len() as u64,
            modified_at_ms: disk_mtime,
            deleted: false,
            object_id: remote.object_id.clone(),
        },
    );
    stats.downloaded += 1;
    changed_paths.push(path);
    Ok(true)
}

#[allow(clippy::too_many_arguments)]
async fn sync_meta_file(
    vault_root: &Path,
    backend: &dyn StorageBackend,
    codec: &CodecSession,
    rel: &str,
    base_entry: Option<&ManifestEntry>,
    local_entry: Option<&LocalFile>,
    remote_entry: Option<&ManifestEntry>,
    base_bytes: &[u8],
    adjusted_now: i64,
    meta_lock: Option<&Mutex<()>>,
    sha_to_oid: &mut HashMap<String, String>,
) -> Result<Option<MetaSyncResult>, SyncError> {
    let local_unchanged = match (local_entry, base_entry) {
        (Some(l), Some(b)) => !b.deleted && l.sha256 == b.sha256,
        (None, None) => true,
        (None, Some(b)) => b.deleted,
        _ => false,
    };
    let remote_unchanged = remote_matches_base(remote_entry, base_entry);

    if local_unchanged && remote_unchanged {
        return Ok(None);
    }

    let remote_bytes = match remote_entry {
        Some(r) if !r.deleted => download_remote_bytes(backend, codec, rel, r)
            .await?
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let local_bytes = local_entry.map(|l| l.bytes.clone()).unwrap_or_default();

    let (target_bytes, was_merged) = if !local_unchanged && !remote_unchanged {
        (
            three_way_merge_meta_bytes(rel, base_bytes, &local_bytes, &remote_bytes)?,
            true,
        )
    } else if !local_unchanged {
        (local_bytes.clone(), false)
    } else {
        (remote_bytes.clone(), false)
    };

    let target_sha = if target_bytes.is_empty() {
        String::new()
    } else {
        sha256_hex(&target_bytes)
    };

    let mut local_written = false;
    if target_bytes != local_bytes {
        let _guard = meta_lock.map(|m| m.lock().unwrap_or_else(|p| p.into_inner()));
        let path = rel_to_local_path(vault_root, rel);
        if target_bytes.is_empty() {
            let _ = fs::remove_file(&path);
        } else {
            write_local_atomic(&path, &target_bytes, adjusted_now)?;
        }
        local_written = true;
    }

    let mut remote_written = false;
    let manifest_entry = if target_bytes != remote_bytes
        || (target_bytes.is_empty() && remote_entry.is_some_and(|r| !r.deleted))
    {
        remote_written = true;
        if target_bytes.is_empty() {
            if matches!(codec, CodecSession::Plaintext) {
                backend.delete(&format!("{PLAINTEXT_PREFIX}/{rel}")).await?;
            }
            Some(ManifestEntry {
                sha256: String::new(),
                size: 0,
                modified_at_ms: adjusted_now,
                deleted: true,
                object_id: None,
            })
        } else {
            let oid =
                upload_remote_bytes(backend, codec, rel, &target_bytes, &target_sha, sha_to_oid)
                    .await?;
            Some(ManifestEntry {
                sha256: target_sha,
                size: target_bytes.len() as u64,
                modified_at_ms: adjusted_now,
                deleted: false,
                object_id: oid,
            })
        }
    } else {
        remote_entry.cloned()
    };

    let snapshot_text =
        (!target_bytes.is_empty()).then(|| String::from_utf8_lossy(&target_bytes).into_owned());

    Ok(Some(MetaSyncResult {
        local_written,
        remote_written,
        was_merged,
        manifest_entry,
        snapshot_text,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::backend::{BoxFuture, RemoteGetResult};
    use std::sync::Arc;
    use tokio::sync::Mutex as AsyncMutex;

    type MemObjectMap = BTreeMap<String, (Vec<u8>, i64)>;

    #[derive(Default)]
    struct InMemoryBackend {
        objects: Arc<AsyncMutex<MemObjectMap>>,
        clock_ms: Arc<AsyncMutex<i64>>,
    }

    impl InMemoryBackend {
        async fn set_clock(&self, ms: i64) {
            *self.clock_ms.lock().await = ms;
        }
    }

    impl StorageBackend for InMemoryBackend {
        fn list<'a>(
            &'a self,
            prefix: &'a str,
        ) -> BoxFuture<'a, Result<Vec<RemoteObjectInfo>, SyncError>> {
            Box::pin(async move {
                let guard = self.objects.lock().await;
                Ok(guard
                    .iter()
                    .filter(|(k, _)| k.starts_with(prefix))
                    .map(|(k, (bytes, mtime))| RemoteObjectInfo {
                        key: k.clone(),
                        size: bytes.len() as u64,
                        etag: None,
                        last_modified_ms: Some(*mtime),
                    })
                    .collect())
            })
        }

        fn get<'a>(
            &'a self,
            key: &'a str,
        ) -> BoxFuture<'a, Result<Option<RemoteGetResult>, SyncError>> {
            Box::pin(async move {
                let guard = self.objects.lock().await;
                let srv = *self.clock_ms.lock().await;
                Ok(guard.get(key).map(|(bytes, mtime)| RemoteGetResult {
                    bytes: bytes.clone(),
                    etag: None,
                    last_modified_ms: Some(*mtime),
                    server_date_ms: (srv > 0).then_some(srv),
                }))
            })
        }

        fn put<'a>(
            &'a self,
            key: &'a str,
            data: Vec<u8>,
        ) -> BoxFuture<'a, Result<Option<String>, SyncError>> {
            Box::pin(async move {
                let mut guard = self.objects.lock().await;
                let now = (*self.clock_ms.lock().await).max(now_utc_ms());
                guard.insert(key.to_string(), (data, now));
                Ok(None)
            })
        }

        fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<(), SyncError>> {
            Box::pin(async move {
                self.objects.lock().await.remove(key);
                Ok(())
            })
        }

        fn server_time_ms<'a>(&'a self) -> BoxFuture<'a, Result<Option<i64>, SyncError>> {
            Box::pin(async move {
                let ms = *self.clock_ms.lock().await;
                Ok((ms > 0).then_some(ms))
            })
        }
    }

    #[test]
    fn sanitize_rel_path_blocks_traversal_and_junk() {
        assert_eq!(
            sanitize_rel_path("notes\\hello.md"),
            Some("notes/hello.md".into())
        );
        assert_eq!(
            sanitize_rel_path(".kertas/tags.json"),
            Some(".kertas/tags.json".into())
        );
        assert_eq!(
            sanitize_rel_path("attachments/pic.png"),
            Some("attachments/pic.png".into())
        );
        assert_eq!(sanitize_rel_path("../secret.md"), None);
        assert_eq!(sanitize_rel_path("/etc/passwd.md"), None);
        assert_eq!(sanitize_rel_path(".trash/gone.md"), None);
        assert_eq!(sanitize_rel_path("C:\\evil.md"), None);
    }

    #[tokio::test]
    async fn e2ee_full_zero_knowledge_syncs_and_merges_two_devices_without_leaking_names() {
        let dev_a = tempfile::tempdir().unwrap();
        let dev_b = tempfile::tempdir().unwrap();
        let remote = InMemoryBackend::default();
        remote.set_clock(1_700_000_100_000).await;

        fs::write(dev_a.path().join("Secret Note.md"), "From Desktop").unwrap();
        fs::create_dir_all(dev_a.path().join(".kertas")).unwrap();
        fs::write(
            dev_a.path().join(".kertas/pins.json"),
            r#"{"pinned":["Secret Note.md"]}"#,
        )
        .unwrap();

        let base_a = BaselineSnapshot::default();
        let out_a = run_sync(
            dev_a.path(),
            &remote,
            true,
            Some("kunci-rahasia"),
            &base_a,
            None,
        )
        .await
        .unwrap();
        assert_eq!(out_a.stats.uploaded, 2);

        // Remote storage must not expose plaintext filenames or paths anywhere.
        {
            let objs = remote.objects.lock().await;
            assert!(objs.keys().all(|k| {
                k == SALT_KEY || k == MANIFEST_ENC_KEY || k.starts_with("mode-e2ee/objects/")
            }));
            for (key, (bytes, _)) in objs.iter() {
                if key != SALT_KEY {
                    let s = String::from_utf8_lossy(bytes);
                    assert!(!s.contains("Secret Note.md"));
                    assert!(!s.contains("From Desktop"));
                }
            }
        }

        // Wrong passphrase must fail before touching local files on device B.
        let base_b = BaselineSnapshot::default();
        assert!(
            run_sync(dev_b.path(), &remote, true, Some("salah"), &base_b, None)
                .await
                .is_err()
        );
        assert!(!dev_b.path().join("Secret Note.md").exists());

        // Right passphrase downloads notes & pins cleanly onto device B.
        let out_b = run_sync(
            dev_b.path(),
            &remote,
            true,
            Some("kunci-rahasia"),
            &base_b,
            None,
        )
        .await
        .unwrap();
        assert_eq!(out_b.stats.downloaded, 2);
        assert_eq!(
            fs::read_to_string(dev_b.path().join("Secret Note.md")).unwrap(),
            "From Desktop"
        );

        // Concurrent offline edits: LWW keeps newest note timestamp & auto-merges pins!
        write_local_atomic(
            &dev_a.path().join("Secret Note.md"),
            b"Older desktop edit",
            1_700_000_110_000,
        )
        .unwrap();
        fs::write(
            dev_a.path().join(".kertas/pins.json"),
            r#"{"pinned":["Secret Note.md","A.md"]}"#,
        )
        .unwrap();

        write_local_atomic(
            &dev_b.path().join("Secret Note.md"),
            b"Newer mobile edit",
            1_700_000_120_000,
        )
        .unwrap();
        fs::write(
            dev_b.path().join(".kertas/pins.json"),
            r#"{"pinned":["Secret Note.md","B.md"]}"#,
        )
        .unwrap();

        let base_a2 = run_sync(
            dev_a.path(),
            &remote,
            true,
            Some("kunci-rahasia"),
            &out_a.next_baseline,
            None,
        )
        .await
        .unwrap()
        .next_baseline;

        let out_b2 = run_sync(
            dev_b.path(),
            &remote,
            true,
            Some("kunci-rahasia"),
            &out_b.next_baseline,
            None,
        )
        .await
        .unwrap();
        assert_eq!(
            fs::read_to_string(dev_b.path().join("Secret Note.md")).unwrap(),
            "Newer mobile edit"
        );

        let _out_a3 = run_sync(
            dev_a.path(),
            &remote,
            true,
            Some("kunci-rahasia"),
            &base_a2,
            None,
        )
        .await
        .unwrap();

        assert_eq!(
            fs::read_to_string(dev_a.path().join("Secret Note.md")).unwrap(),
            "Newer mobile edit"
        );
        let merged_pins = fs::read_to_string(dev_a.path().join(".kertas/pins.json")).unwrap();
        assert!(merged_pins.contains("A.md") && merged_pins.contains("B.md"));
        assert_eq!(out_b2.stats.merged_meta, 1);
    }

    #[tokio::test]
    async fn plaintext_mode_syncs_readable_files_and_deletions() {
        let dev_a = tempfile::tempdir().unwrap();
        let dev_b = tempfile::tempdir().unwrap();
        let remote = InMemoryBackend::default();

        fs::write(dev_a.path().join("Plain.md"), "# Plaintext").unwrap();
        let out_a = run_sync(
            dev_a.path(),
            &remote,
            false,
            None,
            &BaselineSnapshot::default(),
            None,
        )
        .await
        .unwrap();
        {
            let objs = remote.objects.lock().await;
            assert_eq!(
                objs.get("mode-plaintext/Plain.md").unwrap().0,
                b"# Plaintext"
            );
        }

        let out_b = run_sync(
            dev_b.path(),
            &remote,
            false,
            None,
            &BaselineSnapshot::default(),
            None,
        )
        .await
        .unwrap();
        assert!(dev_b.path().join("Plain.md").exists());

        // Delete on A -> propagates to B cleanly.
        fs::remove_file(dev_a.path().join("Plain.md")).unwrap();
        run_sync(
            dev_a.path(),
            &remote,
            false,
            None,
            &out_a.next_baseline,
            None,
        )
        .await
        .unwrap();
        run_sync(
            dev_b.path(),
            &remote,
            false,
            None,
            &out_b.next_baseline,
            None,
        )
        .await
        .unwrap();
        assert!(!dev_b.path().join("Plain.md").exists());
    }
}
