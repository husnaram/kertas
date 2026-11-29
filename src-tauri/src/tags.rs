//! `#tag`s written in notes, for the sidebar's list of them.
//!
//! The editor's parser decides what is a tag on screen; this reads the same
//! rules out of raw text, so the vault can be searched without opening every
//! note in a webview. The two are kept to the same few rules on purpose:
//!
//! - a tag is a `#` followed by letters, digits, `_` or `-`, in any script,
//!   with at least one character that is not a digit - `#2024` and `#1` are
//!   numbers, not tags;
//! - the `#` has to start the line or follow whitespace, which is what keeps
//!   `example.com#section`, `[x](#heading)`, `[[note#heading]]` and `&#39;`
//!   from being read as tags;
//! - nothing inside a fenced code block, an indented code block, an inline
//!   code span, or a note's frontmatter counts.
//!
//! One difference is left: an indented block is taken to be code when it
//! follows a blank line, which is the rule for one outside a list. Inside a
//! list the editor knows better and this does not.

use crate::search::PREVIEW_LENGTH;
use crate::state::{locked, vault_of, within_vault, Vault};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

const TAG_STORE_DIR: &str = ".kertas";
const TAG_STORE_FILE: &str = "tags.json";

fn store_path(root: &Path) -> PathBuf {
    root.join(TAG_STORE_DIR).join(TAG_STORE_FILE)
}

fn rel_key(root: &Path, path: &Path) -> Option<String> {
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

fn find_key(map: &BTreeMap<String, Vec<String>>, target: &str) -> Option<String> {
    if map.contains_key(target) {
        return Some(target.to_string());
    }
    #[cfg(windows)]
    {
        let lower = target.to_lowercase();
        for key in map.keys() {
            if key.to_lowercase() == lower {
                return Some(key.clone());
            }
        }
    }
    None
}

fn key_matches_or_under(key: &str, prefix: &str) -> bool {
    if cfg!(windows) {
        let k = key.to_lowercase();
        let p = prefix.to_lowercase();
        k == p || k.starts_with(&format!("{}/", p))
    } else {
        key == prefix || key.starts_with(&format!("{}/", prefix))
    }
}

fn normalize_tags(tags: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in tags {
        let trimmed = raw.trim().trim_start_matches('#').trim();
        if trimmed.is_empty() || trimmed.chars().all(|c| c.is_numeric()) {
            continue;
        }
        if !trimmed.chars().all(is_tag_char) {
            continue;
        }
        let lower = trimmed.to_lowercase();
        if seen.insert(lower) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn load_map_unlocked(root: &Path) -> BTreeMap<String, Vec<String>> {
    let path = store_path(root);
    let Ok(raw) = fs::read_to_string(&path) else {
        return BTreeMap::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_map_unlocked(root: &Path, map: &BTreeMap<String, Vec<String>>) -> Result<(), String> {
    let path = store_path(root);
    if map.is_empty() {
        let _ = fs::remove_file(&path);
        return Ok(());
    }
    let dir = root.join(TAG_STORE_DIR);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut temp, json.as_bytes()).map_err(|e| e.to_string())?;
    temp.persist(&path).map_err(|e| e.error.to_string())?;
    Ok(())
}

/// Persists independent metadata tags for a single file inside `<vault>/.kertas/tags.json`,
/// completely separate from the Markdown editor buffer.
#[tauri::command]
pub(crate) async fn set_note_tags(
    window: tauri::WebviewWindow,
    path: String,
    tags: Vec<String>,
) -> Result<Vec<String>, String> {
    crate::tasks::off_thread(move || {
        let vault = vault_of(&window);
        let resolved = within_vault(&vault, Path::new(&path))?;
        let root = locked(&vault.root)
            .clone()
            .ok_or_else(|| "No folder is open".to_string())?;
        let key = rel_key(&root, &resolved)
            .ok_or_else(|| "Cannot tag this item outside the vault".to_string())?;

        let clean = normalize_tags(tags);
        let _guard = locked(&vault.tags_lock);
        let mut map = load_map_unlocked(&root);
        if let Some(existing) = find_key(&map, &key) {
            if existing != key {
                map.remove(&existing);
            }
        }
        if clean.is_empty() {
            map.remove(&key);
        } else {
            map.insert(key, clean.clone());
        }
        save_map_unlocked(&root, &map)?;
        Ok(clean)
    })
    .await
}

/// Reads stored tags for all active (non-trashed) vault items as `TagRef` entries.
pub(crate) fn stored_tag_refs(vault: &Vault, root: &Path, display_root: &Path) -> Vec<TagRef> {
    let _guard = locked(&vault.tags_lock);
    let map = load_map_unlocked(root);
    let mut refs = Vec::new();
    for (rel, tags) in map {
        if rel == ".trash" || rel.starts_with(".trash/") {
            continue;
        }
        let mut full = display_root.to_path_buf();
        for part in rel.split('/') {
            full.push(part);
        }
        let from = full.to_string_lossy().into_owned();
        for tag in tags {
            refs.push(TagRef {
                from: from.clone(),
                tag,
                line: 0,
                preview: String::new(),
            });
        }
    }
    refs
}

/// Moves stored tag keys when a file or folder is renamed, moved, trashed, or restored.
pub(crate) fn follow_tag_move(vault: &Vault, from: &Path, to: &Path) {
    let Some(root) = locked(&vault.root).clone() else {
        return;
    };
    let (Some(from_key), Some(to_key)) = (rel_key(&root, from), rel_key(&root, to)) else {
        return;
    };
    let _guard = locked(&vault.tags_lock);
    let mut map = load_map_unlocked(&root);
    if map.is_empty() {
        return;
    }

    let moved_keys: Vec<String> = map
        .keys()
        .filter(|k| key_matches_or_under(k, &from_key))
        .cloned()
        .collect();
    if moved_keys.is_empty() {
        return;
    }

    for old_key in moved_keys {
        if let Some(tags) = map.remove(&old_key) {
            let suffix = &old_key[from_key.len()..];
            map.insert(format!("{}{}", to_key, suffix), tags);
        }
    }
    let _ = save_map_unlocked(&root, &map);
}

/// Removes stored tags for `path` and any descendants when permanently deleted.
pub(crate) fn remove_tags_under(vault: &Vault, path: &Path) {
    let Some(root) = locked(&vault.root).clone() else {
        return;
    };
    let Some(prefix) = rel_key(&root, path) else {
        return;
    };
    let _guard = locked(&vault.tags_lock);
    let mut map = load_map_unlocked(&root);
    let before = map.len();
    map.retain(|k, _| !key_matches_or_under(k, &prefix));
    if map.len() != before {
        let _ = save_map_unlocked(&root, &map);
    }
}

/// Copies stored tags when a note is duplicated or copied inside the vault.
pub(crate) fn copy_note_tags(vault: &Vault, from: &Path, to: &Path) {
    let Some(root) = locked(&vault.root).clone() else {
        return;
    };
    let (Some(from_key), Some(to_key)) = (rel_key(&root, from), rel_key(&root, to)) else {
        return;
    };
    let _guard = locked(&vault.tags_lock);
    let mut map = load_map_unlocked(&root);
    let Some(existing_key) = find_key(&map, &from_key) else {
        return;
    };
    if let Some(tags) = map.get(&existing_key).cloned() {
        map.insert(to_key, tags);
        let _ = save_map_unlocked(&root, &map);
    }
}

/// How far down a note its frontmatter's closing fence is looked for, the
/// same limit the editor uses.
const FRONTMATTER_SEARCH_LIMIT: usize = 200;

/// A `#tag` written in a note: which note, which line, and what the line says.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct TagRef {
    pub from: String,
    /// The tag without its `#`, as written.
    pub tag: String,
    /// 1-based.
    pub line: usize,
    /// The line, cut down when it is long.
    pub preview: String,
}

fn is_tag_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '-'
}

/// The tags in one line of prose, without their `#`.
fn tags_in_line(line: &str) -> Vec<&str> {
    let bytes = line.as_bytes();
    let mut tags = Vec::new();
    // Always on a character boundary: it only moves by whole characters, or
    // by backticks and a `#`, which are one byte each.
    let mut at = 0;

    while let Some(c) = line[at..].chars().next() {
        match c {
            '`' => {
                let run = bytes[at..].iter().take_while(|&&b| b == b'`').count();
                // A span runs to the next run of the same length; with none,
                // the backticks are just backticks.
                at = closing_run(bytes, at + run, run).unwrap_or(at + run);
            }
            '#' => {
                let start = at + 1;
                let length: usize = line[start..]
                    .chars()
                    .take_while(|&c| is_tag_char(c))
                    .map(char::len_utf8)
                    .sum();
                let body = &line[start..start + length];
                let after_boundary = line[..at]
                    .chars()
                    .next_back()
                    .is_none_or(char::is_whitespace);
                if after_boundary && body.chars().any(|c| !c.is_numeric()) {
                    tags.push(body);
                }
                // The rest of the word is not looked at again, so `#a#b` is
                // one thing that is not a tag, rather than a tag after it.
                at = start + length;
            }
            _ => at += c.len_utf8(),
        }
    }

    tags
}

/// Where the run of exactly `length` backticks at or after `from` ends.
fn closing_run(bytes: &[u8], from: usize, length: usize) -> Option<usize> {
    let mut at = from;
    while at < bytes.len() {
        if bytes[at] == b'`' {
            let run = bytes[at..].iter().take_while(|&&b| b == b'`').count();
            if run == length {
                return Some(at + run);
            }
            at += run;
        } else {
            at += 1;
        }
    }
    None
}

/// The closing fence index (`---`) of the frontmatter block at line 0, if valid.
fn frontmatter_close(lines: &[&str]) -> Option<usize> {
    if lines.first().map(|line| line.trim()) != Some("---") {
        return None;
    }
    let furthest = lines.len().min(FRONTMATTER_SEARCH_LIMIT);
    (1..furthest).find(|&index| lines[index].trim() == "---")
}

/// The first line after the frontmatter block at the top of `lines`, or 0 if
/// there is none. It needs `---` to open it and `---` to close it, both
/// alone on their line.
fn body_start(lines: &[&str]) -> usize {
    frontmatter_close(lines).map_or(0, |closing| closing + 1)
}

fn is_valid_yaml_tag(token: &str) -> bool {
    !token.is_empty()
        && !token.starts_with('#')
        && token.chars().all(is_tag_char)
        && token.chars().any(|c| !c.is_numeric())
}

fn push_yaml_tags<'a>(raw: &'a str, out: &mut Vec<&'a str>) {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    for part in inner.split(',') {
        let token = part.trim().trim_matches(|c| c == '"' || c == '\'');
        if is_valid_yaml_tag(token) {
            out.push(token);
        }
    }
}

/// Tags declared under the YAML `tags:` key inside frontmatter (`tags: a, b`,
/// `tags: [a, b]`, or `tags:\n  - a`). Plain `#word` tokens stay ignored.
fn frontmatter_tags(from: &str, lines: &[&str], closing: usize) -> Vec<TagRef> {
    let mut found = Vec::new();
    let mut in_tag_list = false;

    for (offset, &line) in lines[1..closing].iter().enumerate() {
        let line_number = offset + 2;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let is_indented_item =
            (line.starts_with(' ') || line.starts_with('\t')) && trimmed.starts_with("- ");
        if in_tag_list && is_indented_item {
            let mut tags = Vec::new();
            push_yaml_tags(trimmed.trim_start_matches('-').trim(), &mut tags);
            for tag in tags {
                found.push(TagRef {
                    from: from.to_string(),
                    tag: tag.to_string(),
                    line: line_number,
                    preview: trimmed.chars().take(PREVIEW_LENGTH).collect(),
                });
            }
            continue;
        }

        in_tag_list = false;
        if let Some((key, value)) = line.split_once(':') {
            if key.trim().eq_ignore_ascii_case("tags") {
                if value.trim().is_empty() {
                    in_tag_list = true;
                } else {
                    let mut tags = Vec::new();
                    push_yaml_tags(value, &mut tags);
                    for tag in tags {
                        found.push(TagRef {
                            from: from.to_string(),
                            tag: tag.to_string(),
                            line: line_number,
                            preview: trimmed.chars().take(PREVIEW_LENGTH).collect(),
                        });
                    }
                }
            }
        }
    }

    found
}

/// The fence a line opens, as its character and how many of them: three or
/// more backticks or tildes, up to three spaces in.
fn fence_of(line: &str) -> Option<(u8, usize)> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    if indent > 3 {
        return None;
    }
    let rest = &line.as_bytes()[indent..];
    let character = *rest.first().filter(|&&b| b == b'`' || b == b'~')?;
    let length = rest.iter().take_while(|&&b| b == character).count();
    (length >= 3).then_some((character, length))
}

/// Whether a line is indented far enough to be part of a code block.
fn is_indented(line: &str) -> bool {
    line.starts_with('\t') || line.starts_with("    ")
}

/// Every `#tag` in `text`, in the order written.
pub fn tags_in(from: &str, text: &str) -> Vec<TagRef> {
    let lines: Vec<&str> = text.lines().collect();
    let mut found = match frontmatter_close(&lines) {
        Some(closing) => frontmatter_tags(from, &lines, closing),
        None => Vec::new(),
    };
    let mut fence: Option<(u8, usize)> = None;
    // Whether the line above was blank or code, which is what makes an
    // indented line code rather than a continuation of a paragraph.
    let mut after_gap = true;

    for (index, line) in lines.iter().enumerate().skip(body_start(&lines)) {
        if let Some((character, length)) = fence {
            // Closed by a fence of the same kind, at least as long, and
            // carrying nothing else.
            if let Some((closing, run)) = fence_of(line) {
                if closing == character && run >= length && line.trim().len() == run {
                    fence = None;
                }
            }
            continue;
        }
        if let Some(opened) = fence_of(line) {
            fence = Some(opened);
            continue;
        }

        if line.trim().is_empty() {
            after_gap = true;
            continue;
        }
        if after_gap && is_indented(line) {
            continue;
        }
        after_gap = false;

        for tag in tags_in_line(line) {
            found.push(TagRef {
                from: from.to_string(),
                tag: tag.to_string(),
                line: index + 1,
                preview: line.trim().chars().take(PREVIEW_LENGTH).collect(),
            });
        }
    }

    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tags(text: &str) -> Vec<String> {
        tags_in("n.md", text).into_iter().map(|t| t.tag).collect()
    }

    #[test]
    fn finds_tags_in_prose() {
        assert_eq!(
            tags("a #one and #two_2 and #three-3"),
            ["one", "two_2", "three-3"]
        );
    }

    #[test]
    fn finds_a_tag_that_starts_the_line_or_a_list_item() {
        assert_eq!(tags("#first\n- #second"), ["first", "second"]);
    }

    #[test]
    fn a_heading_is_not_a_tag() {
        assert!(tags("# Heading\n## Another\n###### Deep").is_empty());
    }

    #[test]
    fn a_number_is_not_a_tag() {
        assert_eq!(tags("see #123 and #2024-05 and #1a"), ["2024-05", "1a"]);
    }

    #[test]
    fn needs_a_boundary_before_the_hash() {
        assert!(tags("https://example.com#section and a#b and &#39; and ##x").is_empty());
    }

    #[test]
    fn heading_links_are_not_tags() {
        assert!(tags("[text](#heading) and [[note#heading]] and [[#heading]]").is_empty());
    }

    #[test]
    fn a_hash_with_nothing_after_it_is_nothing() {
        assert!(tags("# \n#\n a # b #").is_empty());
    }

    #[test]
    fn stops_at_the_end_of_the_word() {
        assert_eq!(
            tags("#tag, #tag. #tag) #tag!"),
            ["tag", "tag", "tag", "tag"]
        );
    }

    #[test]
    fn leaves_out_inline_code() {
        assert_eq!(tags("`#no` #yes ``a ` #no`` #yes2"), ["yes", "yes2"]);
        // An unclosed backtick is only a backtick.
        assert_eq!(tags("a ` #yes"), ["yes"]);
    }

    #[test]
    fn leaves_out_fenced_code() {
        let text = "#before\n```sh\n#!/bin/sh\n#include\n```\n#after\n~~~\n#no\n~~~\n#end";
        assert_eq!(tags(text), ["before", "after", "end"]);
    }

    #[test]
    fn a_fence_is_closed_by_one_as_long() {
        let text = "````\n```\n#no\n```\n````\n#yes";
        assert_eq!(tags(text), ["yes"]);
    }

    #[test]
    fn leaves_out_indented_code_after_a_gap_only() {
        let text =
            "para\n\n    #no\n\tnor #this\n\n    #no\n\ntext\n    #yes continues the paragraph";
        assert_eq!(tags(text), ["yes"]);
    }

    #[test]
    fn leaves_out_frontmatter() {
        let text = "---\ntitle: x\ntags: #no\n---\n#yes";
        assert_eq!(tags(text), ["yes"]);
    }

    #[test]
    fn reads_yaml_tags_in_frontmatter() {
        assert_eq!(
            tags("---\ntags: darling, gatot\n---\nbody"),
            ["darling", "gatot"]
        );
        assert_eq!(
            tags("---\ntags: [work, urgent]\n---\nbody"),
            ["work", "urgent"]
        );
        assert_eq!(
            tags("---\ntags:\n  - alpha\n  - beta\n---\nbody #gamma"),
            ["alpha", "beta", "gamma"]
        );
    }

    #[test]
    fn frontmatter_only_counts_at_the_top_and_when_closed() {
        assert_eq!(tags("#a\n---\n#b\n---\n#c"), ["a", "b", "c"]);
        assert_eq!(tags("---\n#unclosed"), ["unclosed"]);
    }

    #[test]
    fn reads_tags_in_any_script() {
        assert_eq!(
            tags("日本語 #tag café #café #日本語"),
            ["tag", "café", "日本語"]
        );
    }

    #[test]
    fn says_where_and_what_around_it() {
        let found = tags_in("n.md", "one\ntwo #tag here\n");
        assert_eq!(
            found,
            [TagRef {
                from: "n.md".to_string(),
                tag: "tag".to_string(),
                line: 2,
                preview: "two #tag here".to_string(),
            }]
        );
    }

    #[test]
    fn stores_moves_trashes_and_restores_tags_separately_from_markdown() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let vault = Vault::default();
        *locked(&vault.root) = Some(root.clone());

        let note = root.join("Accounts.md");
        let trashed = root.join(".trash").join("Accounts.md");
        fs::write(&note, "hello").unwrap();

        let mut map = BTreeMap::new();
        map.insert(
            "Accounts.md".to_string(),
            normalize_tags(vec![
                "#darling".to_string(),
                "gatot".to_string(),
                "Darling".to_string(),
            ]),
        );
        save_map_unlocked(&root, &map).unwrap();

        let active = stored_tag_refs(&vault, &root, &root);
        assert_eq!(
            active.iter().map(|t| t.tag.as_str()).collect::<Vec<_>>(),
            ["darling", "gatot"]
        );

        follow_tag_move(&vault, &note, &trashed);
        assert!(stored_tag_refs(&vault, &root, &root).is_empty());

        follow_tag_move(&vault, &trashed, &note);
        assert_eq!(stored_tag_refs(&vault, &root, &root).len(), 2);

        remove_tags_under(&vault, &note);
        assert!(load_map_unlocked(&root).is_empty());
    }
}
