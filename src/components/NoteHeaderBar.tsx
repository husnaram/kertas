import { useEffect, useMemo, useRef, useState } from "react";
import { FileText, Hash, Paperclip, Plus, X } from "lucide-react";
import { fileNameOf, relativePath } from "@/lib/media";
import { isVaultAttachment, stripNoteExt } from "@/lib/noteScope";
import { normalizeTagName } from "@/lib/noteTags";
import { nameProblem, preserveNoteExtension } from "@/lib/entryName";
import { report } from "@/lib/notices";
import type { TagEntry } from "@/lib/tagIndex";
import type { FileEntry } from "@/lib/types";
import { UNTITLED_FILE } from "@/hooks/useFileOperations";

type Suggestion =
  | { id: string; kind: "create-tag"; tag: string }
  | { id: string; kind: "tag"; tag: string; notes: number }
  | { id: string; kind: "note"; path: string; label: string; sub: string }
  | { id: string; kind: "file"; path: string; label: string; sub: string };

interface NoteHeaderBarProps {
  currentFile: string;
  rootPath: string | null;
  tags: readonly string[];
  allTags: readonly TagEntry[];
  notes: readonly string[];
  files: readonly FileEntry[];
  editorFontSize: number;
  onAddTag: (tag: string) => void;
  onRemoveTag: (tag: string) => void;
  onSelectTag: (tag: string) => void;
  onLinkNote: (path: string) => void;
  onLinkFile: (path: string) => void;
  onRenameNote?: (newName: string) => Promise<void> | void;
}

/**
 * Standard Notes-style document header perched above the editor:
 * clean note title, clickable `#tag` chips, and a `"Link tags, notes, files..."`
 * autocomplete bar with a bottom focus line.
 */
export default function NoteHeaderBar({
  currentFile,
  rootPath,
  tags,
  allTags,
  notes,
  files,
  editorFontSize,
  onAddTag,
  onRemoveTag,
  onSelectTag,
  onLinkNote,
  onLinkFile,
  onRenameNote,
}: NoteHeaderBarProps) {
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleCommitDoneRef = useRef(false);
  const tagInputRef = useRef<HTMLInputElement>(null);

  const isVaultFile = !!rootPath && currentFile !== UNTITLED_FILE;
  const rawName = currentFile === UNTITLED_FILE ? "Untitled" : fileNameOf(currentFile);
  const displayTitle = stripNoteExt(rawName);

  useEffect(() => {
    setEditingTitle(false);
    setQuery("");
    setActiveIndex(0);
  }, [currentFile]);

  useEffect(() => {
    if (!editingTitle) return;
    titleCommitDoneRef.current = false;
    setDraftTitle(displayTitle);
    const frame = requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [editingTitle, displayTitle]);

  const attachedSet = useMemo(() => new Set(tags.map((t) => t.toLowerCase())), [tags]);

  const suggestions = useMemo<Suggestion[]>(() => {
    const trimmed = query.trim();
    const qLower = trimmed.replace(/^#+/, "").toLowerCase();
    const list: Suggestion[] = [];

    const matchingTags = allTags
      .filter((entry) => !attachedSet.has(entry.name.toLowerCase()))
      .filter((entry) => !qLower || entry.name.toLowerCase().includes(qLower))
      .slice(0, 6);

    const normalized = normalizeTagName(trimmed);
    const exactMatchInExisting = matchingTags.some(
      (entry) => entry.name.toLowerCase() === normalized.toLowerCase()
    );
    if (normalized && !attachedSet.has(normalized.toLowerCase()) && !exactMatchInExisting) {
      list.push({ id: `create:${normalized}`, kind: "create-tag", tag: normalized });
    }

    for (const entry of matchingTags) {
      list.push({ id: `tag:${entry.name}`, kind: "tag", tag: entry.name, notes: entry.notes });
    }

    if (trimmed && !trimmed.startsWith("#")) {
      const matchingNotes = notes
        .filter((path) => path !== currentFile)
        .filter((path) => fileNameOf(path).toLowerCase().includes(qLower))
        .slice(0, 5);
      for (const path of matchingNotes) {
        const rel = rootPath ? relativePath(rootPath, path) : fileNameOf(path);
        const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
        list.push({
          id: `note:${path}`,
          kind: "note",
          path,
          label: stripNoteExt(fileNameOf(path)),
          sub: dir,
        });
      }

      const matchingFiles = files
        .filter((entry) => !entry.isDirectory && isVaultAttachment(entry.name))
        .filter((entry) => entry.name.toLowerCase().includes(qLower))
        .slice(0, 4);
      for (const entry of matchingFiles) {
        const rel = rootPath ? relativePath(rootPath, entry.path) : entry.name;
        const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
        list.push({
          id: `file:${entry.path}`,
          kind: "file",
          path: entry.path,
          label: entry.name,
          sub: dir,
        });
      }
    }

    return list;
  }, [query, allTags, attachedSet, notes, files, currentFile, rootPath]);

  useEffect(() => {
    setActiveIndex(0);
  }, [suggestions.length, query]);

  const applySuggestion = (item: Suggestion) => {
    if (item.kind === "create-tag" || item.kind === "tag") {
      onAddTag(item.tag);
    } else if (item.kind === "note") {
      onLinkNote(item.path);
    } else if (item.kind === "file") {
      onLinkFile(item.path);
    }
    setQuery("");
    setActiveIndex(0);
    requestAnimationFrame(() => tagInputRef.current?.focus());
  };

  const commitTitle = async () => {
    if (titleCommitDoneRef.current) return;
    titleCommitDoneRef.current = true;
    const trimmed = draftTitle.trim();
    setEditingTitle(false);
    if (!trimmed || !isVaultFile || !onRenameNote) return;
    const targetName = preserveNoteExtension(trimmed, rawName);
    if (targetName === rawName) return;
    const problem = nameProblem(targetName);
    if (problem) {
      report(`Couldn't rename "${rawName}"`, problem);
      return;
    }
    try {
      await onRenameNote(targetName);
    } catch (error) {
      report(`Couldn't rename "${rawName}"`, error);
    }
  };

  const showDropdown = focused && suggestions.length > 0 && (query.trim().length > 0 || allTags.length > 0);

  return (
    <div className="shrink-0 select-none border-b border-[var(--sn-border)] px-[clamp(0.75rem,2.5vw,2rem)] pt-3 sm:pt-3.5 pb-2.5 print:hidden">
      <div
        className="w-full"
        style={{
          maxWidth: "var(--nuza-measure, 64em)",
          fontSize: `${editorFontSize}px`,
        }}
      >
        {/* Note Title */}
        <div className="flex items-center gap-2">
          {editingTitle ? (
            <input
              ref={titleInputRef}
              value={draftTitle}
              aria-label="Rename note title"
              onChange={(event) => setDraftTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commitTitle();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  titleCommitDoneRef.current = true;
                  setEditingTitle(false);
                }
              }}
              onBlur={() => void commitTitle()}
              className="sn-input select-text w-full max-w-md px-2 py-0.5 text-[18px] font-bold tracking-tight"
            />
          ) : (
            <h1
              onDoubleClick={() => {
                if (isVaultFile && onRenameNote) setEditingTitle(true);
              }}
              title={isVaultFile && onRenameNote ? "Double-click to rename note" : displayTitle}
              className={`truncate text-[18px] font-bold leading-snug tracking-tight text-[var(--nuza-heading)] ${
                isVaultFile && onRenameNote ? "cursor-text" : ""
              }`}
            >
              {displayTitle}
            </h1>
          )}
        </div>

        {/* Standard Notes Tag & Link Bar */}
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
          {tags.map((tag) => (
            <span
              key={tag}
              className="group inline-flex items-center gap-1 rounded-[4px] border border-[var(--sn-border)] bg-[var(--sn-contrast-bg)] px-2 py-0.5 text-[12px] font-medium text-[var(--nuza-fg)] transition-colors hover:border-[var(--nuza-accent)]/60"
            >
              <button
                type="button"
                onClick={() => onSelectTag(tag)}
                title={`Show notes tagged #${tag}`}
                className="inline-flex cursor-pointer items-center gap-1 text-left transition-colors hover:text-[var(--nuza-heading)]"
              >
                <Hash size={11} className="shrink-0 text-[var(--nuza-accent)]" />
                <span>#{tag}</span>
              </button>
              <button
                type="button"
                onClick={() => onRemoveTag(tag)}
                aria-label={`Remove tag ${tag}`}
                title={`Remove #${tag}`}
                className="ml-0.5 inline-flex h-3.5 w-3.5 cursor-pointer items-center justify-center rounded-xs text-zinc-500 transition-colors hover:bg-white/10 hover:text-[var(--nuza-heading)]"
              >
                <X size={10} />
              </button>
            </span>
          ))}

          <div className="relative min-w-[min(180px,100%)] flex-1">
            <input
              ref={tagInputRef}
              type="text"
              value={query}
              placeholder="Link tags, notes, files..."
              aria-label="Link tags, notes, files"
              onFocus={() => setFocused(true)}
              onBlur={() => setTimeout(() => setFocused(false), 140)}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  if (suggestions.length > 0) {
                    event.preventDefault();
                    setActiveIndex((idx) => (idx + 1) % suggestions.length);
                  }
                } else if (event.key === "ArrowUp") {
                  if (suggestions.length > 0) {
                    event.preventDefault();
                    setActiveIndex((idx) => (idx - 1 + suggestions.length) % suggestions.length);
                  }
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const chosen = suggestions[activeIndex];
                  if (chosen) {
                    applySuggestion(chosen);
                  } else {
                    const normalized = normalizeTagName(query);
                    if (normalized) {
                      onAddTag(normalized);
                      setQuery("");
                    }
                  }
                } else if (event.key === "Escape") {
                  setQuery("");
                  setFocused(false);
                  tagInputRef.current?.blur();
                } else if (event.key === "Backspace" && query === "" && tags.length > 0) {
                  event.preventDefault();
                  onRemoveTag(tags[tags.length - 1]);
                }
              }}
              className="select-text w-full border-b border-transparent bg-transparent py-0.5 text-[12px] text-[var(--nuza-fg)] placeholder:text-zinc-500 transition-colors focus:border-[var(--nuza-accent)] focus:outline-none"
            />

            {showDropdown && (
              <div
                role="listbox"
                aria-label="Tag and link suggestions"
                className="sn-panel absolute left-0 top-full z-30 mt-1 max-h-56 w-[min(18rem,calc(100vw-2rem))] overflow-y-auto py-1 shadow-xl"
              >
                {suggestions.map((item, idx) => {
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        applySuggestion(item);
                      }}
                      className={`flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-xs transition-colors ${
                        selected
                          ? "bg-[var(--sn-nav-selected)] text-white"
                          : "text-[var(--nuza-fg)] hover:bg-[var(--sn-nav-selected)]/60"
                      }`}
                    >
                      {item.kind === "create-tag" && (
                        <>
                          <Plus size={12} className="shrink-0 text-[var(--nuza-accent)]" />
                          <span className="truncate">
                            Add tag <span className="font-medium text-white">#{item.tag}</span>
                          </span>
                        </>
                      )}
                      {item.kind === "tag" && (
                        <>
                          <Hash size={12} className="shrink-0 text-[var(--nuza-accent)]" />
                          <span className="truncate font-medium">#{item.tag}</span>
                          <span className="ml-auto shrink-0 text-[10px] tabular-nums text-zinc-500">
                            {item.notes}
                          </span>
                        </>
                      )}
                      {item.kind === "note" && (
                        <>
                          <FileText size={12} className="shrink-0 text-zinc-400" />
                          <span className="truncate">{item.label}</span>
                          {item.sub && (
                            <span className="ml-auto truncate text-[10px] text-zinc-500">{item.sub}</span>
                          )}
                        </>
                      )}
                      {item.kind === "file" && (
                        <>
                          <Paperclip size={12} className="shrink-0 text-zinc-400" />
                          <span className="truncate">{item.label}</span>
                          {item.sub && (
                            <span className="ml-auto truncate text-[10px] text-zinc-500">{item.sub}</span>
                          )}
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
