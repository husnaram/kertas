//! The title a note gives itself, for the sidebar to show in place of its
//! file name when asked to: the frontmatter's `title:`, or else its first
//! top-level `# ` heading.

/// How far down a note its title is looked for.
const TITLE_SEARCH_LINES: usize = 200;

/// A note's own title, by path.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct NoteTitle {
    pub path: String,
    pub title: String,
}

/// Summary metadata shown in the middle notes list column.
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
pub struct NotePreview {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub snippet: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created: Option<u64>,
}

/// The title in `text`, the note at `path`, if it has one.
pub fn title_in(path: &str, text: &str) -> Vec<NoteTitle> {
    let found = if crate::index::is_typst_note(path) {
        typst_title_of(text)
    } else if crate::index::is_spreadsheet_note(path) {
        None
    } else {
        title_of(text)
    };
    found
        .map(|title| NoteTitle {
            path: path.to_string(),
            title,
        })
        .into_iter()
        .collect()
}

pub(crate) fn preview_for(
    path: &str,
    text: &str,
    modified: Option<u64>,
    created: Option<u64>,
) -> NotePreview {
    if crate::index::is_typst_note(path) {
        return NotePreview {
            path: path.to_string(),
            title: typst_title_of(text),
            snippet: typst_preview_of(text),
            modified,
            created,
        };
    }
    if crate::index::is_spreadsheet_note(path) {
        return NotePreview {
            path: path.to_string(),
            title: None,
            snippet: String::new(),
            modified,
            created,
        };
    }
    NotePreview {
        path: path.to_string(),
        title: title_of(text),
        snippet: preview_of(text),
        modified,
        created,
    }
}

fn typst_title_of(text: &str) -> Option<String> {
    for line in text.lines().take(TITLE_SEARCH_LINES) {
        let trimmed = line.trim_start();
        if let Some(heading) = trimmed.strip_prefix("= ") {
            let clean = heading.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn typst_preview_of(text: &str) -> String {
    let mut out = String::new();
    for line in text.lines().take(60) {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with('#')
            || trimmed.starts_with("//")
            || trimmed.starts_with("= ")
        {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(trimmed);
        if out.chars().count() >= 140 {
            break;
        }
    }
    out.chars().take(140).collect()
}

fn strip_inline_markdown(line: &str) -> String {
    let trimmed = line.trim();
    let without_quote = trimmed.trim_start_matches('>').trim();
    let without_list = without_quote
        .strip_prefix("- [ ] ")
        .or_else(|| without_quote.strip_prefix("- [x] "))
        .or_else(|| without_quote.strip_prefix("- [X] "))
        .or_else(|| without_quote.strip_prefix("- "))
        .or_else(|| without_quote.strip_prefix("* "))
        .unwrap_or(without_quote);
    let without_heading = without_list.trim_start_matches('#').trim();

    let mut out = String::with_capacity(without_heading.len());
    let mut chars = without_heading.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' | '_' | '`' | '~' => {}
            '!' if chars.peek() == Some(&'[') => {
                // Skip `![alt](url)` image tokens in snippet previews.
                chars.next();
                for inner in chars.by_ref() {
                    if inner == ']' {
                        break;
                    }
                }
                if chars.peek() == Some(&'(') {
                    chars.next();
                    for inner in chars.by_ref() {
                        if inner == ')' {
                            break;
                        }
                    }
                }
            }
            '[' => {
                let mut label = String::new();
                for inner in chars.by_ref() {
                    if inner == ']' {
                        break;
                    }
                    label.push(inner);
                }
                if chars.peek() == Some(&'(') {
                    chars.next();
                    for inner in chars.by_ref() {
                        if inner == ')' {
                            break;
                        }
                    }
                } else if chars.peek() == Some(&'[') {
                    // `[[wikilink]]`
                    chars.next();
                }
                out.push_str(&label);
            }
            ']' => {}
            _ => out.push(c),
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Extracts a concise plain-text snippet from a note body, skipping frontmatter
/// and the note's top-level `# Title` heading.
pub(crate) fn preview_of(text: &str) -> String {
    const MAX_SNIPPET_CHARS: usize = 140;
    let mut lines = text.lines().peekable();

    if lines.peek().is_some_and(|first| first.trim_end() == "---") {
        lines.next();
        for line in lines.by_ref() {
            if line.trim_end() == "---" || line.trim_end() == "..." {
                break;
            }
        }
    }

    let mut in_code = false;
    let mut skipped_title_heading = false;
    let mut collected = String::new();

    for line in lines.take(80) {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_code = !in_code;
            continue;
        }
        if in_code || trimmed.is_empty() || trimmed == "---" {
            continue;
        }
        if !skipped_title_heading && collected.is_empty() && trimmed.starts_with("# ") {
            skipped_title_heading = true;
            continue;
        }
        let cleaned = strip_inline_markdown(trimmed);
        if cleaned.is_empty() {
            continue;
        }
        if !collected.is_empty() {
            collected.push(' ');
        }
        collected.push_str(&cleaned);
        if collected.chars().count() >= MAX_SNIPPET_CHARS {
            break;
        }
    }

    if collected.chars().count() <= MAX_SNIPPET_CHARS {
        collected
    } else {
        let truncated: String = collected.chars().take(MAX_SNIPPET_CHARS - 1).collect();
        format!("{}…", truncated.trim_end())
    }
}

fn title_of(text: &str) -> Option<String> {
    let mut lines = text.lines().take(TITLE_SEARCH_LINES).peekable();

    // Frontmatter: a `---` on the first line, closed by another.
    if lines.peek().is_some_and(|first| first.trim_end() == "---") {
        lines.next();
        let mut from_frontmatter = None;
        for line in lines.by_ref() {
            if line.trim_end() == "---" || line.trim_end() == "..." {
                break;
            }
            if let Some(value) = line.strip_prefix("title:") {
                let value = value.trim().trim_matches(|c| c == '"' || c == '\'').trim();
                if !value.is_empty() {
                    from_frontmatter = Some(value.to_string());
                }
            }
        }
        if from_frontmatter.is_some() {
            return from_frontmatter;
        }
    }

    let mut in_code = false;
    for line in lines {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_code = !in_code;
            continue;
        }
        if in_code {
            continue;
        }
        if let Some(heading) = trimmed.strip_prefix("# ") {
            // A closing run of #s is not part of the title.
            let heading = heading.trim().trim_end_matches('#').trim();
            if !heading.is_empty() {
                return Some(heading.to_string());
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::{preview_of, title_of};

    #[test]
    fn the_frontmatter_title_comes_first() {
        let note = "---\ntags: [a]\ntitle: \"Groceries\"\n---\n# Something else\n";
        assert_eq!(title_of(note).as_deref(), Some("Groceries"));
    }

    #[test]
    fn else_the_first_top_level_heading() {
        assert_eq!(
            title_of("intro\n\n## Not this\n# Plans ##\n").as_deref(),
            Some("Plans")
        );
        assert_eq!(
            title_of("---\nother: x\n---\n# From the heading\n").as_deref(),
            Some("From the heading")
        );
    }

    #[test]
    fn not_a_heading_in_code_and_not_an_empty_one() {
        assert_eq!(
            title_of("```sh\n# comment\n```\n# Real\n").as_deref(),
            Some("Real")
        );
        assert_eq!(title_of("# \nplain\n"), None);
        assert_eq!(title_of("just text"), None);
    }

    #[test]
    fn preview_skips_frontmatter_and_top_heading() {
        let note = "---\ntitle: \"Project Plan\"\n---\n# Project Plan\n\nFirst **bold** line with [a link](note.md).\nSecond line.";
        assert_eq!(
            preview_of(note),
            "First bold line with a link. Second line."
        );
    }

    #[test]
    fn preview_skips_leading_heading_without_frontmatter() {
        let note = "# Weekly Notes\n\n- [x] Ship Kertas\n- Verify PDF viewer";
        assert_eq!(preview_of(note), "Ship Kertas Verify PDF viewer");
    }
}
