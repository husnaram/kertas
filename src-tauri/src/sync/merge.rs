//! Three-way auto-merge for synced `.kertas/*.json` metadata files.

use std::collections::{BTreeMap, HashMap, HashSet};

pub type TagsMap = BTreeMap<String, Vec<String>>;

/// Three-way set merge preserving stable order (`local` additions kept in
/// `local` order, then new `remote` additions appended). Deletions from either
/// side (items present in `base` and missing in `local` OR missing in `remote`)
/// stay deleted unless re-added.
pub fn merge_three_way_list<F>(
    base: &[String],
    local: &[String],
    remote: &[String],
    key_of: F,
) -> Vec<String>
where
    F: Fn(&str) -> String,
{
    let base_keys: HashSet<String> = base.iter().map(|s| key_of(s)).collect();
    let local_keys: HashMap<String, String> = local
        .iter()
        .filter_map(|s| {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| (key_of(trimmed), trimmed.to_string()))
        })
        .collect();
    let remote_keys: HashMap<String, String> = remote
        .iter()
        .filter_map(|s| {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| (key_of(trimmed), trimmed.to_string()))
        })
        .collect();

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for raw in local {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let k = key_of(trimmed);
        if !seen.insert(k.clone()) {
            continue;
        }
        // Keep if present in both OR newly added locally (wasn't in base).
        if remote_keys.contains_key(&k) || !base_keys.contains(&k) {
            out.push(trimmed.to_string());
        }
    }

    for raw in remote {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let k = key_of(trimmed);
        if !seen.insert(k.clone()) {
            continue;
        }
        // Keep if newly added remotely (wasn't in base) or present in both.
        if local_keys.contains_key(&k) || !base_keys.contains(&k) {
            out.push(trimmed.to_string());
        }
    }

    out
}

fn exact_key(value: &str) -> String {
    value.trim().replace('\\', "/")
}

fn lower_key(value: &str) -> String {
    value.trim().to_lowercase()
}

pub fn merge_pins_three_way(base: &[String], local: &[String], remote: &[String]) -> Vec<String> {
    if cfg!(windows) {
        merge_three_way_list(base, local, remote, |v| exact_key(v).to_lowercase())
    } else {
        merge_three_way_list(base, local, remote, exact_key)
    }
}

pub fn merge_dictionary_three_way(
    base: &[String],
    local: &[String],
    remote: &[String],
) -> Vec<String> {
    merge_three_way_list(base, local, remote, lower_key)
}

/// Three-way merge of `<rel_path> -> Vec<tag>` for `.kertas/tags.json`.
pub fn merge_tags_three_way(base: &TagsMap, local: &TagsMap, remote: &TagsMap) -> TagsMap {
    let mut keys: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for k in base.keys().chain(local.keys()).chain(remote.keys()) {
        if seen.insert(k.clone()) {
            keys.push(k.clone());
        }
    }

    let empty = Vec::new();
    let mut merged = BTreeMap::new();
    for key in keys {
        let b = base.get(&key).unwrap_or(&empty);
        let l = local.get(&key).unwrap_or(&empty);
        let r = remote.get(&key).unwrap_or(&empty);
        let next = merge_three_way_list(b, l, r, |s| s.trim().to_string());
        if !next.is_empty() {
            merged.insert(key, next);
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_merge_honors_additions_and_deletions_without_clobbering() {
        let base = vec!["a.md".into(), "b.md".into()];
        // Local unpinned b.md and pinned c.md; remote pinned d.md.
        let local = vec!["a.md".into(), "c.md".into()];
        let remote = vec!["a.md".into(), "b.md".into(), "d.md".into()];

        assert_eq!(
            merge_pins_three_way(&base, &local, &remote),
            vec!["a.md", "c.md", "d.md"]
        );
    }

    #[test]
    fn dictionary_merge_is_case_insensitive_and_keeps_both_offline_words() {
        let base = vec!["Kertas".into()];
        let local = vec!["Kertas".into(), "Nuza".into()];
        let remote = vec!["kertas".into(), "Rustaceans".into()];

        assert_eq!(
            merge_dictionary_three_way(&base, &local, &remote),
            vec!["Kertas", "Nuza", "Rustaceans"]
        );
    }

    #[test]
    fn tags_merge_combines_per_note_edits_and_deletions() {
        let mut base = TagsMap::new();
        base.insert("note.md".into(), vec!["work".into(), "draft".into()]);

        let mut local = TagsMap::new();
        // Local dropped "draft" and added "urgent".
        local.insert("note.md".into(), vec!["work".into(), "urgent".into()]);
        local.insert("only-local.md".into(), vec!["idea".into()]);

        let mut remote = TagsMap::new();
        // Remote kept both and added "review".
        remote.insert(
            "note.md".into(),
            vec!["work".into(), "draft".into(), "review".into()],
        );
        remote.insert("only-remote.md".into(), vec!["journal".into()]);

        let out = merge_tags_three_way(&base, &local, &remote);
        assert_eq!(
            out.get("note.md").unwrap(),
            &vec!["work", "urgent", "review"]
        );
        assert_eq!(out.get("only-local.md").unwrap(), &vec!["idea"]);
        assert_eq!(out.get("only-remote.md").unwrap(), &vec!["journal"]);
    }
}
