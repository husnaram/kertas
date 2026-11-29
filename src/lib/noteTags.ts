import type { TagEntry, TagIndex } from "./tagIndex";

const SEARCH_LIMIT = 200;

const FRONTMATTER_TAG_TOKEN = /^[\p{L}\p{N}_-]+$/u;
const PROSE_TAG_CHAR = /[\p{L}\p{N}_-]/u;
const INLINE_BOUNDARY = /(^|\s)#([\p{L}\p{N}_-]+)/gu;

function detectEol(text: string): "\r\n" | "\n" {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function isAllDigits(value: string): boolean {
  return /^\d+$/.test(value);
}

/**
 * Normalizes user input into a valid tag identifier (without leading `#`),
 * returning `""` if empty or purely numeric.
 */
export function normalizeTagName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_-]/gu, "");
  if (!cleaned || isAllDigits(cleaned)) return "";
  return cleaned;
}

/** Parses `tags: a, b` or `tags: [a, b]` values into individual tag names. */
export function parseYamlTagValue(raw: string): string[] {
  const trimmed = raw.trim();
  const inner = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  const out: string[] = [];
  for (const part of inner.split(",")) {
    const token = part.trim().replace(/^['"]|['"]$/g, "");
    if (token && !token.startsWith("#") && FRONTMATTER_TAG_TOKEN.test(token) && !isAllDigits(token)) {
      out.push(token);
    }
  }
  return out;
}

function frontmatterBounds(lines: string[]): number | null {
  if (lines.length < 2 || lines[0].trim() !== "---") return null;
  const limit = Math.min(lines.length, SEARCH_LIMIT);
  for (let i = 1; i < limit; i++) {
    if (lines[i].trim() === "---") return i;
  }
  return null;
}

function stripInlineCode(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      let run = 0;
      while (i + run < line.length && line[i + run] === "`") run++;
      const close = line.indexOf("`".repeat(run), i + run);
      if (close >= 0) {
        // Check exact run length not exceeded by adjacent backticks
        out += " ".repeat(close + run - i);
        i = close + run;
        continue;
      }
      out += line.slice(i, i + run);
      i += run;
      continue;
    }
    out += line[i];
    i++;
  }
  return out;
}

function fenceMarker(line: string): { ch: string; len: number } | null {
  const trimmedStart = line.replace(/^ {0,3}/, "");
  if (line.length - trimmedStart.length > 3) return null;
  const ch = trimmedStart[0];
  if (ch !== "`" && ch !== "~") return null;
  let len = 0;
  while (len < trimmedStart.length && trimmedStart[len] === ch) len++;
  return len >= 3 ? { ch, len } : null;
}

/** Reads every unique tag declared in YAML frontmatter `tags:` or prose `#tag`s. */
export function readDocumentTags(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const tags: string[] = [];
  const seen = new Set<string>();
  const push = (tag: string) => {
    const key = tag.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    tags.push(tag);
  };

  const closing = frontmatterBounds(lines);
  if (closing !== null) {
    let inTagList = false;
    for (let i = 1; i < closing; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (inTagList && /^\s+-\s+/.test(line)) {
        for (const t of parseYamlTagValue(trimmed.slice(1))) push(t);
        continue;
      }
      inTagList = false;
      const colon = line.indexOf(":");
      if (colon >= 0 && line.slice(0, colon).trim().toLowerCase() === "tags") {
        const value = line.slice(colon + 1);
        if (!value.trim()) inTagList = true;
        else for (const t of parseYamlTagValue(value)) push(t);
      }
    }
  }

  let fence: { ch: string; len: number } | null = null;
  let afterGap = true;
  const start = closing !== null ? closing + 1 : 0;

  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      const marker = fenceMarker(line);
      if (marker && marker.ch === fence.ch && marker.len >= fence.len && line.trim().length === marker.len) {
        fence = null;
      }
      continue;
    }
    const opened = fenceMarker(line);
    if (opened) {
      fence = opened;
      continue;
    }
    if (!line.trim()) {
      afterGap = true;
      continue;
    }
    if (afterGap && (line.startsWith("\t") || line.startsWith("    "))) {
      continue;
    }
    afterGap = false;

    const clean = stripInlineCode(line);
    let idx = 0;
    while (idx < clean.length) {
      if (clean[idx] === "#") {
        const beforeOk = idx === 0 || /\s/.test(clean[idx - 1]);
        let end = idx + 1;
        while (end < clean.length && PROSE_TAG_CHAR.test(clean[end])) end++;
        const body = clean.slice(idx + 1, end);
        if (beforeOk && body && !isAllDigits(body)) {
          push(body);
        }
        idx = end;
      } else {
        idx++;
      }
    }
  }

  return tags;
}

/** Adds `rawTag` to the note's YAML frontmatter `tags:` property if not already present. */
export function addTagToMarkdown(text: string, rawTag: string): { next: string; added: string | null } {
  const tag = normalizeTagName(rawTag);
  if (!tag) return { next: text, added: null };

  const existing = readDocumentTags(text);
  if (existing.some((item) => item.toLowerCase() === tag.toLowerCase())) {
    return { next: text, added: null };
  }

  const eol = detectEol(text);
  const lines = text.split(/\r?\n/);
  const closing = frontmatterBounds(lines);

  if (closing === null) {
    const header = ["---", `tags: ${tag}`, "---"];
    const next = text.trim().length > 0 ? [...header, "", text].join(eol) : [...header, ""].join(eol);
    return { next, added: tag };
  }

  // Look for an existing `tags:` key inside frontmatter
  for (let i = 1; i < closing; i++) {
    const line = lines[i];
    const colon = line.indexOf(":");
    if (colon >= 0 && line.slice(0, colon).trim().toLowerCase() === "tags") {
      const value = line.slice(colon + 1).trim();
      if (!value) {
        // Multi-line YAML list `tags:\n  - ...`: append a bullet after the last item
        let insertAt = i + 1;
        let indent = "  ";
        while (insertAt < closing && /^\s+-\s*/.test(lines[insertAt])) {
          const match = lines[insertAt].match(/^(\s+)-\s*/);
          if (match) indent = match[1];
          insertAt++;
        }
        if (insertAt === i + 1) {
          lines[i] = `tags: ${tag}`;
        } else {
          lines.splice(insertAt, 0, `${indent}- ${tag}`);
        }
      } else {
        const current = parseYamlTagValue(value);
        lines[i] = `tags: ${[...current, tag].join(", ")}`;
      }
      return { next: lines.join(eol), added: tag };
    }
  }

  lines.splice(closing, 0, `tags: ${tag}`);
  return { next: lines.join(eol), added: tag };
}

/** Removes `targetTag` from frontmatter `tags:` and any inline `#targetTag` tokens in prose. */
export function removeTagFromMarkdown(text: string, targetTag: string): string {
  const needle = targetTag.trim().replace(/^#+/, "").toLowerCase();
  if (!needle) return text;

  const eol = detectEol(text);
  const lines = text.split(/\r?\n/);
  let closing = frontmatterBounds(lines);

  if (closing !== null) {
    let i = 1;
    while (i < closing) {
      const line = lines[i];
      const colon = line.indexOf(":");
      if (colon >= 0 && line.slice(0, colon).trim().toLowerCase() === "tags") {
        const value = line.slice(colon + 1).trim();
        if (!value) {
          // Handle indented YAML list items
          let j = i + 1;
          while (j < closing && /^\s+-\s*/.test(lines[j])) {
            const items = parseYamlTagValue(lines[j].trim().slice(1)).filter(
              (item) => item.toLowerCase() !== needle
            );
            if (items.length === 0) {
              lines.splice(j, 1);
              closing--;
            } else {
              j++;
            }
          }
          if (i + 1 >= closing || !/^\s+-\s*/.test(lines[i + 1])) {
            lines.splice(i, 1);
            closing--;
            continue;
          }
        } else {
          const kept = parseYamlTagValue(value).filter((item) => item.toLowerCase() !== needle);
          if (kept.length === 0) {
            lines.splice(i, 1);
            closing--;
            continue;
          }
          lines[i] = `tags: ${kept.join(", ")}`;
        }
      }
      i++;
    }

    // If frontmatter block is now completely empty, drop the fence and an adjacent blank line.
    const hasRemainingProps = lines.slice(1, closing).some((line) => line.trim().length > 0);
    if (!hasRemainingProps) {
      let removeCount = closing + 1;
      if (removeCount < lines.length && lines[removeCount].trim() === "") {
        removeCount++;
      }
      lines.splice(0, removeCount);
      closing = null;
    }
  }

  // Strip inline `#tag` tokens outside frontmatter/code fences cleanly
  const start = closing !== null ? closing + 1 : 0;
  let fence: { ch: string; len: number } | null = null;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      const marker = fenceMarker(line);
      if (marker && marker.ch === fence.ch && marker.len >= fence.len && line.trim().length === marker.len) {
        fence = null;
      }
      continue;
    }
    const opened = fenceMarker(line);
    if (opened) {
      fence = opened;
      continue;
    }
    INLINE_BOUNDARY.lastIndex = 0;
    lines[i] = line
      .replace(INLINE_BOUNDARY, (match, prefix: string, tag: string) =>
        tag.toLowerCase() === needle ? prefix : match
      )
      .replace(/ {2,}/g, " ")
      .replace(/^\s+$/, "");
  }

  return lines.join(eol);
}

/**
 * Extracts and strips a YAML `tags:` property from markdown frontmatter (if any)
 * so legacy frontmatter tags migrate cleanly into `.kertas/tags.json` and
 * leave pure note text inside CodeMirror.
 */
export function extractLegacyFrontmatterTags(text: string): { tags: string[]; stripped: string } | null {
  const eol = detectEol(text);
  const lines = text.split(/\r?\n/);
  let closing = frontmatterBounds(lines);
  if (closing === null) return null;

  const found: string[] = [];
  const seen = new Set<string>();
  const push = (tag: string) => {
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(tag);
    }
  };

  let i = 1;
  let removedTagsKey = false;
  while (i < closing) {
    const line = lines[i];
    const colon = line.indexOf(":");
    if (colon >= 0 && line.slice(0, colon).trim().toLowerCase() === "tags") {
      removedTagsKey = true;
      const value = line.slice(colon + 1).trim();
      lines.splice(i, 1);
      closing--;
      if (!value) {
        while (i < closing && /^\s+-\s*/.test(lines[i])) {
          for (const t of parseYamlTagValue(lines[i].trim().slice(1))) push(t);
          lines.splice(i, 1);
          closing--;
        }
      } else {
        for (const t of parseYamlTagValue(value)) push(t);
      }
      continue;
    }
    i++;
  }

  if (!removedTagsKey || found.length === 0) return null;

  const hasRemainingProps = lines.slice(1, closing).some((line) => line.trim().length > 0);
  if (!hasRemainingProps) {
    let removeCount = closing + 1;
    if (removeCount < lines.length && lines[removeCount].trim() === "") {
      removeCount++;
    }
    lines.splice(0, removeCount);
  }

  return { tags: found, stripped: lines.join(eol) };
}

/**
 * Merges live in-memory tags for one or more open/dirty notes into the scanned
 * `TagIndex`, keeping all other vault notes' tags intact.
 */
export function mergeNoteTagsMap(
  index: TagIndex,
  overrides: ReadonlyMap<string, readonly string[]>
): TagIndex {
  if (overrides.size === 0) return index;

  const byNote = new Map<string, string[]>(index.byNote);
  let changed = false;

  for (const [notePath, liveTags] of overrides) {
    const oldNoteTags = byNote.get(notePath) ?? [];
    const same =
      oldNoteTags.length === liveTags.length &&
      oldNoteTags.every((t, i) => t.toLowerCase() === liveTags[i].toLowerCase());
    if (!same) {
      changed = true;
      if (liveTags.length > 0) byNote.set(notePath, [...liveTags]);
      else byNote.delete(notePath);
    }
  }

  if (!changed) return index;

  const entries = new Map<string, TagEntry>();
  for (const entry of index.tags) {
    const keptUses = entry.uses.filter((u) => !overrides.has(u.from));
    if (keptUses.length > 0) {
      entries.set(entry.name.toLowerCase(), {
        name: entry.name,
        uses: keptUses,
        notes: new Set(keptUses.map((u) => u.from)).size,
      });
    }
  }

  for (const [notePath, liveTags] of overrides) {
    for (const tag of liveTags) {
      const key = tag.toLowerCase();
      let entry = entries.get(key);
      const liveRef = { from: notePath, tag, line: 1, preview: "" };
      if (!entry) {
        entry = { name: tag, uses: [liveRef], notes: 1 };
        entries.set(key, entry);
      } else {
        entry.uses.push(liveRef);
        entry.notes = new Set(entry.uses.map((u) => u.from)).size;
      }
    }
  }

  const tags = [...entries.values()].sort(
    (a, b) => b.notes - a.notes || a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
  return { tags, byNote };
}

/**
 * Merges the open active note's instantaneous in-memory tags into the scanned
 * `TagIndex`, so Column 1 (`Tags` / `Untagged`) updates immediately on edit.
 */
export function mergeActiveNoteTags(
  index: TagIndex,
  notePath: string,
  liveTags: readonly string[] | null
): TagIndex {
  if (!notePath || liveTags === null) return index;
  return mergeNoteTagsMap(index, new Map([[notePath, liveTags]]));
}
