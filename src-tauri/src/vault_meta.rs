//! Per-vault metadata stored alongside notes under `<vault>/.kertas/` so it
//! syncs cleanly across devices: pinned notes (`.kertas/pins.json`) and custom
//! spellcheck words (`.kertas/dictionary.json`).

use crate::state::{display_path, locked, vault_of, within_vault, Vault};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) const KERTAS_DIR: &str = ".kertas";
const PINS_FILE: &str = "pins.json";
const DICTIONARY_FILE: &str = "dictionary.json";

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct PinsDoc {
    #[serde(default)]
    pinned: Vec<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct DictionaryDoc {
    #[serde(default)]
    words: Vec<String>,
}

/// Converts an absolute vault path into a normalized forward-slash path
/// relative to `root`.
pub(crate) fn rel_key(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let parts: Vec<String> = rel
        .components()
        .filter_map(|c| match c {
            std::path::Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

pub(crate) fn key_matches_or_under(key: &str, prefix: &str) -> bool {
    if cfg!(windows) {
        let k = key.to_lowercase();
        let p = prefix.to_lowercase();
        k == p || k.starts_with(&format!("{}/", p))
    } else {
        key == prefix || key.starts_with(&format!("{}/", prefix))
    }
}

pub(crate) fn same_rel_key(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

pub(crate) fn rel_to_display_path(vault: &Vault, root: &Path, rel: &str) -> PathBuf {
    let mut resolved = root.to_path_buf();
    for part in rel.split('/') {
        if !part.is_empty() {
            resolved.push(part);
        }
    }
    display_path(vault, &resolved)
}

pub(crate) fn write_kertas_json<T: serde::Serialize>(
    root: &Path,
    file_name: &str,
    value: Option<&T>,
) -> Result<(), String> {
    let path = root.join(KERTAS_DIR).join(file_name);
    let Some(data) = value else {
        let _ = fs::remove_file(&path);
        return Ok(());
    };
    let dir = root.join(KERTAS_DIR);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut temp, json.as_bytes()).map_err(|e| e.to_string())?;
    temp.persist(&path).map_err(|e| e.error.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Pinned notes (.kertas/pins.json)
// ---------------------------------------------------------------------------

pub(crate) fn load_pins_unlocked(root: &Path) -> Vec<String> {
    let path = root.join(KERTAS_DIR).join(PINS_FILE);
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    let parsed: PinsDoc = serde_json::from_str(&raw).unwrap_or_default();
    dedup_pins(parsed.pinned)
}

pub(crate) fn save_pins_unlocked(root: &Path, keys: &[String]) -> Result<(), String> {
    let clean = dedup_pins(keys.to_vec());
    if clean.is_empty() {
        write_kertas_json::<PinsDoc>(root, PINS_FILE, None)
    } else {
        write_kertas_json(root, PINS_FILE, Some(&PinsDoc { pinned: clean }))
    }
}

fn dedup_pins(keys: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in keys {
        let trimmed = raw.trim().replace('\\', "/");
        if trimmed.is_empty() || trimmed == ".trash" || trimmed.starts_with(".trash/") {
            continue;
        }
        if !out.iter().any(|existing| same_rel_key(existing, &trimmed)) {
            out.push(trimmed);
        }
    }
    out
}

pub(crate) fn merge_pin_lists(existing: &[String], incoming: &[String]) -> Vec<String> {
    let mut merged = existing.to_vec();
    merged.extend(incoming.iter().cloned());
    dedup_pins(merged)
}

fn pins_to_display(vault: &Vault, root: &Path, keys: &[String]) -> Vec<String> {
    keys.iter()
        .map(|rel| {
            rel_to_display_path(vault, root, rel)
                .to_string_lossy()
                .into_owned()
        })
        .collect()
}

fn vault_rel_pins(vault: &Vault, root: &Path, paths: Vec<String>) -> Vec<String> {
    let mut keys = Vec::new();
    for path in paths {
        let resolved = within_vault(vault, Path::new(&path)).ok().or_else(|| {
            let candidate = Path::new(&path);
            candidate.is_absolute().then(|| candidate.to_path_buf())
        });
        if let Some(resolved_path) = resolved {
            if let Some(key) = rel_key(root, &resolved_path) {
                keys.push(key);
            }
        }
    }
    dedup_pins(keys)
}

/// Returns all pinned notes for the active vault as display paths.
#[tauri::command]
pub(crate) async fn get_vault_pins(window: tauri::WebviewWindow) -> Result<Vec<String>, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let Some(root) = locked(&vault.root).clone() else {
            return Ok(Vec::new());
        };
        let _guard = locked(&vault.meta_lock);
        let keys = load_pins_unlocked(&root);
        Ok(pins_to_display(&vault, &root, &keys))
    })
    .await
}

/// Replaces the pinned note list stored in `<vault>/.kertas/pins.json`.
#[tauri::command]
pub(crate) async fn set_vault_pins(
    window: tauri::WebviewWindow,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let root = locked(&vault.root)
            .clone()
            .ok_or_else(|| "No folder is open".to_string())?;
        let keys = vault_rel_pins(&vault, &root, paths);
        let _guard = locked(&vault.meta_lock);
        save_pins_unlocked(&root, &keys)?;
        Ok(pins_to_display(&vault, &root, &keys))
    })
    .await
}

/// Merges legacy localStorage pins into `<vault>/.kertas/pins.json` without
/// clobbering pins already present from another synced device.
#[tauri::command]
pub(crate) async fn merge_vault_pins(
    window: tauri::WebviewWindow,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let root = locked(&vault.root)
            .clone()
            .ok_or_else(|| "No folder is open".to_string())?;
        let incoming = vault_rel_pins(&vault, &root, paths);
        let _guard = locked(&vault.meta_lock);
        let existing = load_pins_unlocked(&root);
        let merged = merge_pin_lists(&existing, &incoming);
        if merged != existing {
            save_pins_unlocked(&root, &merged)?;
        }
        Ok(pins_to_display(&vault, &root, &merged))
    })
    .await
}

/// Keeps `.kertas/pins.json` in sync when a file or folder is renamed/moved/trashed.
pub(crate) fn follow_pin_move(vault: &Vault, from: &Path, to: &Path) {
    let Some(root) = locked(&vault.root).clone() else {
        return;
    };
    let (Some(from_key), Some(to_key)) = (rel_key(&root, from), rel_key(&root, to)) else {
        return;
    };
    let _guard = locked(&vault.meta_lock);
    let keys = load_pins_unlocked(&root);
    if keys.is_empty() {
        return;
    }
    let mut changed = false;
    let mut updated = Vec::with_capacity(keys.len());
    for key in keys {
        if key_matches_or_under(&key, &from_key) {
            let suffix = &key[from_key.len()..];
            let next = format!("{}{}", to_key, suffix);
            if !next.starts_with(".trash/") && next != ".trash" {
                updated.push(next);
            }
            changed = true;
        } else {
            updated.push(key);
        }
    }
    if changed {
        let _ = save_pins_unlocked(&root, &updated);
    }
}

/// Removes pinned paths under `path` when permanently deleted.
pub(crate) fn remove_pins_under(vault: &Vault, path: &Path) {
    let Some(root) = locked(&vault.root).clone() else {
        return;
    };
    let Some(prefix) = rel_key(&root, path) else {
        return;
    };
    let _guard = locked(&vault.meta_lock);
    let keys = load_pins_unlocked(&root);
    let kept: Vec<String> = keys
        .iter()
        .filter(|k| !key_matches_or_under(k, &prefix))
        .cloned()
        .collect();
    if kept.len() != keys.len() {
        let _ = save_pins_unlocked(&root, &kept);
    }
}

// ---------------------------------------------------------------------------
// Custom spellcheck dictionary (.kertas/dictionary.json)
// ---------------------------------------------------------------------------

pub(crate) fn merge_word_lists(existing: &[String], incoming: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for word in existing.iter().chain(incoming.iter()) {
        let trimmed = word.trim();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_lowercase()) {
            out.push(trimmed.to_string());
        }
    }
    out
}

pub(crate) fn load_dictionary_unlocked(root: &Path) -> Vec<String> {
    let path = root.join(KERTAS_DIR).join(DICTIONARY_FILE);
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    let parsed: DictionaryDoc = serde_json::from_str(&raw).unwrap_or_default();
    merge_word_lists(&parsed.words, &[])
}

pub(crate) fn save_dictionary_unlocked(root: &Path, words: &[String]) -> Result<(), String> {
    let clean = merge_word_lists(words, &[]);
    if clean.is_empty() {
        write_kertas_json::<DictionaryDoc>(root, DICTIONARY_FILE, None)
    } else {
        write_kertas_json(root, DICTIONARY_FILE, Some(&DictionaryDoc { words: clean }))
    }
}

/// Reads custom spellcheck dictionary words stored inside `<vault>/.kertas/dictionary.json`.
#[tauri::command]
pub(crate) async fn get_vault_dictionary(
    window: tauri::WebviewWindow,
) -> Result<Vec<String>, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let Some(root) = locked(&vault.root).clone() else {
            return Ok(Vec::new());
        };
        let _guard = locked(&vault.meta_lock);
        Ok(load_dictionary_unlocked(&root))
    })
    .await
}

/// Adds a single custom word to `<vault>/.kertas/dictionary.json` (if not already present).
#[tauri::command]
pub(crate) async fn add_vault_dictionary_word(
    window: tauri::WebviewWindow,
    word: String,
) -> Result<Vec<String>, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let root = locked(&vault.root)
            .clone()
            .ok_or_else(|| "No folder is open".to_string())?;
        let _guard = locked(&vault.meta_lock);
        let existing = load_dictionary_unlocked(&root);
        let merged = merge_word_lists(&existing, &[word]);
        if merged != existing {
            save_dictionary_unlocked(&root, &merged)?;
        }
        Ok(merged)
    })
    .await
}

/// Merges local spellcheck words into `<vault>/.kertas/dictionary.json` on vault load.
#[tauri::command]
pub(crate) async fn merge_vault_dictionary(
    window: tauri::WebviewWindow,
    words: Vec<String>,
) -> Result<Vec<String>, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let root = locked(&vault.root)
            .clone()
            .ok_or_else(|| "No folder is open".to_string())?;
        let _guard = locked(&vault.meta_lock);
        let existing = load_dictionary_unlocked(&root);
        let merged = merge_word_lists(&existing, &words);
        if merged != existing {
            save_dictionary_unlocked(&root, &merged)?;
        }
        Ok(merged)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_roundtrip_follow_move_and_remove() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("notes")).unwrap();
        fs::write(root.join("notes/a.md"), "a").unwrap();
        fs::write(root.join("notes/b.md"), "b").unwrap();

        let vault = Vault::default();
        *locked(&vault.root) = Some(root.clone());

        save_pins_unlocked(&root, &["notes/a.md".into(), "notes/b.md".into()]).unwrap();
        assert_eq!(load_pins_unlocked(&root), vec!["notes/a.md", "notes/b.md"]);

        follow_pin_move(&vault, &root.join("notes/a.md"), &root.join("archive/a.md"));
        assert_eq!(
            load_pins_unlocked(&root),
            vec!["archive/a.md", "notes/b.md"]
        );

        follow_pin_move(
            &vault,
            &root.join("archive/a.md"),
            &root.join(".trash/archive/a.md"),
        );
        assert_eq!(load_pins_unlocked(&root), vec!["notes/b.md"]);

        remove_pins_under(&vault, &root.join("notes"));
        assert!(load_pins_unlocked(&root).is_empty());
        assert!(!root.join(".kertas/pins.json").exists());
    }

    #[test]
    fn dictionary_merge_deduplicates_case_insensitively() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let merged = merge_word_lists(
            &["Kertas".into(), "  nuza ".into()],
            &["kertas".into(), "Syncing".into(), "".into()],
        );
        assert_eq!(merged, vec!["Kertas", "nuza", "Syncing"]);

        save_dictionary_unlocked(&root, &merged).unwrap();
        assert_eq!(
            load_dictionary_unlocked(&root),
            vec!["Kertas", "nuza", "Syncing"]
        );
    }
}
