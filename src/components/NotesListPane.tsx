import { memo, Ref, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { ArrowUpDown, FilePlus, Folder, Hash, ImagePlus, Layers, Pin, Regex, Search, X } from "lucide-react";
import { cn } from "cn";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { ContentHit, previewHighlight } from "@/lib/contentSearch";
import MatchedText from "./MatchedText";
import { useContentSearch } from "@/hooks/useContentSearch";
import { endDrag, setDraggedEntry } from "@/lib/dragSource";
import { copyText } from "@/lib/clipboard";
import { nameProblem } from "@/lib/entryName";
import { NOTE_PATTERN } from "@/lib/fileIndex";
import { fileNameOf, relativePath } from "@/lib/media";
import {
  ListEntryItem,
  NavScope,
  NoteListSort,
  NotePreview,
  buildListItems,
  isAttachmentsFolder,
} from "@/lib/noteScope";
import { openerFor } from "@/lib/openers";
import { revealLabel } from "@/lib/platform";
import { fullDate, timeAgo } from "@/lib/relativeTime";
import { report } from "@/lib/notices";
import { TagIndex } from "@/lib/tagIndex";
import { FileEntry } from "@/lib/types";
import { FileIcon } from "@/lib/utils";
import { usePersistedState } from "@/hooks/usePersistedState";
import type { PanelSide } from "@/hooks/useResizableSidebar";
import ConfirmDeleteModal from "./Sidebar/ConfirmDeleteModal";
import ContextMenu, { ContextMenuItem } from "./Sidebar/ContextMenu";
import InlineInput from "./Sidebar/InlineInput";

export interface NotesListHandle {
  focusSearch: () => void;
}

interface NotesListPaneProps {
  scope: NavScope;
  rootPath: string | null;
  files: FileEntry[];
  previews: ReadonlyMap<string, NotePreview>;
  pinned: readonly string[];
  tagsIndex: TagIndex;
  currentFile: string;
  dirtyPaths: ReadonlySet<string>;
  searchShortcut?: string;
  onSelectFile: (path: string) => void;
  onOpenToSide: (path: string) => void;
  onOpenInWindow: (path: string) => void;
  onTogglePin: (path: string) => void;
  onCreateNote: (folder?: string | null) => void;
  onAttachImages?: () => void;
  onAttachFiles: (directory: string, files: File[]) => Promise<void> | void;
  onInsertAttachment?: (path: string) => void;
  onRename: (path: string, newName: string) => Promise<void> | void;
  onDuplicate: (path: string) => Promise<void> | void;
  onDelete: (path: string) => Promise<void> | void;
  width: number;
  side: PanelSide;
  isResizing: boolean;
  onResizeStart: (event: React.PointerEvent) => void;
  onResizeReset: () => void;
  onReturnFocus?: () => void;
  ref?: Ref<NotesListHandle>;
}

const SORT_OPTIONS: { id: NoteListSort; label: string }[] = [
  { id: "modified", label: "Date Modified" },
  { id: "created", label: "Date Created" },
  { id: "title", label: "Note Title" },
  { id: "name", label: "File Name" },
];

/**
 * Column 2 (Middle Notes List Pane): filters notes and attachments by active
 * Column 1 scope (`All Notes`, `Pinned`, `Folders`, `#tag`), supports instant
 * + regex search, sort modes, pin toggling, snippet previews, and split view.
 */
function NotesListPane({
  scope,
  rootPath,
  files,
  previews,
  pinned,
  tagsIndex,
  currentFile,
  dirtyPaths,
  searchShortcut,
  onSelectFile,
  onOpenToSide,
  onOpenInWindow,
  onTogglePin,
  onCreateNote,
  onAttachImages,
  onAttachFiles,
  onInsertAttachment,
  onRename,
  onDuplicate,
  onDelete,
  width,
  side,
  isResizing,
  onResizeStart,
  onResizeReset,
  onReturnFocus,
  ref,
}: NotesListPaneProps) {
  const [query, setQuery] = useState("");
  const [regex, setRegex] = useState(false);
  const [storedSort, setSort] = usePersistedState<NoteListSort>("notesListSort", "modified");
  const [sortReversed, setSortReversed] = usePersistedState("notesListSortReversed", false);
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; item: ListEntryItem } | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ListEntryItem | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useImperativeHandle(ref, () => ({
    focusSearch: () => {
      searchRef.current?.focus();
      searchRef.current?.select();
    },
  }));

  const sort: NoteListSort = SORT_OPTIONS.some((o) => o.id === storedSort) ? storedSort : "modified";
  const inAttachments = scope.kind === "folder" && isAttachmentsFolder(scope.path, rootPath);

  const { hits: contentHits, error: searchError } = useContentSearch(query, !!rootPath, regex);

  const hitsByPath = useMemo(() => {
    const map = new Map<string, ContentHit>();
    for (const hit of contentHits) {
      if (!map.has(hit.path)) map.set(hit.path, hit);
    }
    return map;
  }, [contentHits]);

  const matchedContentPaths = useMemo(() => {
    if (!query.trim()) return null;
    if (regex) return new Set(hitsByPath.keys());
    return hitsByPath.size > 0 ? new Set(hitsByPath.keys()) : null;
  }, [query, regex, hitsByPath]);

  const tagPaths = useMemo(() => {
    if (scope.kind !== "tag") return undefined;
    const entry = tagsIndex.tags.find((t) => t.name === scope.tag);
    return new Set(entry?.uses.map((u) => u.from) ?? []);
  }, [scope, tagsIndex]);

  const items = useMemo(
    () =>
      buildListItems({
        scope,
        rootPath,
        files,
        previews,
        pinned,
        tagPaths,
        query,
        matchedContentPaths,
        sort,
        reversed: sortReversed === true,
      }),
    [scope, rootPath, files, previews, pinned, tagPaths, query, matchedContentPaths, sort, sortReversed]
  );

  const scopeTitle = useMemo(() => {
    if (scope.kind === "all") return "All Notes";
    if (scope.kind === "pinned") return "Pinned";
    if (scope.kind === "tag") return `#${scope.tag}`;
    if (rootPath && scope.path === rootPath) return fileNameOf(rootPath) || "Root";
    return fileNameOf(scope.path) || "Folder";
  }, [scope, rootPath]);

  const scopeIcon = useMemo(() => {
    if (scope.kind === "pinned") return <Pin size={13} className="shrink-0 text-[var(--nuza-accent)]" />;
    if (scope.kind === "tag") return <Hash size={13} className="shrink-0 text-[var(--nuza-accent)]" />;
    if (scope.kind === "folder") return <Folder size={13} className="shrink-0 text-[var(--nuza-accent)]" />;
    return <Layers size={13} className="shrink-0 text-zinc-400" />;
  }, [scope.kind]);

  async function submitRename(path: string, newName: string) {
    setRenamingPath(null);
    try {
      await onRename(path, newName);
    } catch (error) {
      report(`Couldn't rename "${fileNameOf(path)}"`, error);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await onDelete(target.path);
    } catch (error) {
      report(`Couldn't delete "${target.name}"`, error);
    }
  }

  const contextItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextMenu) return [];
    const { item } = contextMenu;
    const opener = openerFor(item.path);
    const isNote = NOTE_PATTERN.test(item.name);

    return [
      { label: "Open", onClick: () => onSelectFile(item.path) },
      ...(opener !== "system"
        ? [{ label: "Open to the Side", onClick: () => onOpenToSide(item.path) }]
        : []),
      ...(isNote
        ? [
            { label: "Open in New Window", onClick: () => onOpenInWindow(item.path) },
            {
              label: item.pinned ? "Unpin Note" : "Pin Note",
              onClick: () => onTogglePin(item.path),
              divided: true,
            },
          ]
        : [
            ...(onInsertAttachment
              ? [
                  {
                    label: "Insert into Active Note",
                    onClick: () => onInsertAttachment(item.path),
                    divided: true,
                  },
                ]
              : []),
            ...(opener === "pdf"
              ? [
                  {
                    label: "Open in OS App",
                    onClick: () =>
                      void invoke("open_with_system", { path: item.path }).catch((err) =>
                        report("Couldn't open file in OS app", err)
                      ),
                  },
                ]
              : []),
          ]),
      { label: "Rename", onClick: () => setRenamingPath(item.path), divided: true },
      {
        label: "Duplicate",
        onClick: () =>
          void Promise.resolve(onDuplicate(item.path)).catch((err) =>
            report(`Couldn't duplicate "${item.name}"`, err)
          ),
      },
      {
        label: "Copy Path",
        onClick: () => void copyText(item.path).catch((err) => report("Couldn't copy path", err)),
        divided: true,
      },
      ...(rootPath
        ? [
            {
              label: "Copy Relative Path",
              onClick: () =>
                void copyText(relativePath(rootPath, item.path)).catch((err) =>
                  report("Couldn't copy relative path", err)
                ),
            },
          ]
        : []),
      {
        label: revealLabel(),
        onClick: () =>
          void revealItemInDir(item.path).catch((err) =>
            report(`Couldn't show "${item.name}"`, err)
          ),
      },
      {
        label: "Delete",
        danger: true,
        divided: true,
        onClick: () => setDeleteTarget(item),
      },
    ];
  }, [
    contextMenu,
    rootPath,
    onSelectFile,
    onOpenToSide,
    onOpenInWindow,
    onTogglePin,
    onInsertAttachment,
    onDuplicate,
  ]);

  const hasFolder = !!rootPath;

  return (
    <section
      aria-label="Notes list"
      style={{ width }}
      className="relative flex h-full shrink-0 select-none flex-col border-r border-[var(--nuza-hairline)] bg-[var(--nuza-bg)] text-zinc-200"
    >
      {/* Drag handle between Column 2 and Column 3 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize notes list"
        onPointerDown={onResizeStart}
        onDoubleClick={onResizeReset}
        className={`group absolute top-0 bottom-0 z-30 w-2 cursor-col-resize after:absolute after:top-0 after:bottom-0 after:w-px after:transition-colors ${
          side === "right" ? "-left-1 after:left-1" : "-right-1 after:right-1"
        } ${isResizing ? "after:bg-[var(--nuza-accent)]" : "after:bg-transparent hover:after:bg-zinc-500"}`}
      />

      <header
        data-tauri-drag-region
        className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--nuza-hairline)] px-3"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {scopeIcon}
          <h2 className="truncate text-xs font-semibold tracking-tight text-zinc-200" title={scopeTitle}>
            {scopeTitle}
          </h2>
          {hasFolder && (
            <span className="shrink-0 rounded bg-zinc-800/70 px-1.5 py-0.5 text-[10px] tabular-nums text-zinc-400">
              {items.length}
            </span>
          )}
        </div>

        {hasFolder && (
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            {inAttachments && onAttachImages && (
              <button
                type="button"
                data-tauri-drag-region="false"
                onClick={onAttachImages}
                title="Attach images into attachments/"
                className="cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-white"
              >
                <ImagePlus size={14} />
              </button>
            )}
            <button
              type="button"
              data-tauri-drag-region="false"
              onClick={() => onCreateNote(scope.kind === "folder" && !inAttachments ? scope.path : undefined)}
              title="New Note"
              className="cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-white"
            >
              <FilePlus size={14} />
            </button>
            <button
              type="button"
              data-tauri-drag-region="false"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setSortMenu({ x: rect.left, y: rect.bottom + 4 });
              }}
              title="Sort Notes"
              aria-label="Sort notes"
              className={cn(
                "cursor-pointer rounded p-1 transition-colors hover:bg-zinc-800 hover:text-white",
                sort === "modified" && !sortReversed ? "text-zinc-400" : "text-[var(--nuza-accent)]"
              )}
            >
              <ArrowUpDown size={14} />
            </button>
          </div>
        )}
      </header>

      {hasFolder && (
        <div className="shrink-0 border-b border-[var(--nuza-hairline)] px-2.5 py-2">
          <div className="group/search flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/50 px-2 py-1 transition-colors focus-within:border-zinc-600 focus-within:bg-zinc-900/80">
            <Search className="h-3 w-3 shrink-0 text-zinc-500" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  if (query) setQuery("");
                  else {
                    searchRef.current?.blur();
                    onReturnFocus?.();
                  }
                } else if (e.key === "Enter" && items.length > 0) {
                  e.preventDefault();
                  onSelectFile(items[0].path);
                }
              }}
              placeholder={regex ? "Regex filter…" : "Search notes…"}
              aria-label="Filter notes"
              className="min-w-0 flex-1 bg-transparent text-xs text-white outline-none placeholder:text-zinc-600"
            />
            <button
              type="button"
              onClick={() => {
                setRegex((on) => !on);
                searchRef.current?.focus();
              }}
              title={regex ? "Regular Expression: On" : "Regular Expression: Off"}
              aria-pressed={regex}
              className={cn(
                "shrink-0 cursor-pointer rounded p-0.5 transition-colors hover:text-white",
                regex ? "text-[var(--nuza-accent)]" : "text-zinc-600"
              )}
            >
              <Regex className="h-3 w-3" />
            </button>
            {searchShortcut && !query && (
              <kbd className="shrink-0 font-sans text-[10px] text-zinc-600 group-focus-within/search:hidden">
                {searchShortcut}
              </kbd>
            )}
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
                title="Clear search"
                className="shrink-0 cursor-pointer rounded text-zinc-500 transition-colors hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          {searchError && <p className="mt-1 px-0.5 text-[11px] text-red-400">{searchError}</p>}
        </div>
      )}

      <div
        onDragOver={(e) => {
          if (scope.kind === "folder" && e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
          }
        }}
        onDrop={(e) => {
          if (scope.kind !== "folder") return;
          const dropped = Array.from(e.dataTransfer.files);
          if (!dropped.length) return;
          e.preventDefault();
          void onAttachFiles(scope.path, dropped);
        }}
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-2 compact:py-1"
      >
        {!hasFolder ? (
          <p className="px-2 py-6 text-center text-xs text-zinc-600">
            Open a folder from the left rail to browse notes and attachments.
          </p>
        ) : items.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-zinc-600">
            {query
              ? "No matching notes or files."
              : inAttachments
                ? "No files in attachments/ yet. Paste or drop images into any note, or click + Image."
                : scope.kind === "pinned"
                  ? "No pinned notes yet."
                  : "No notes in this view yet."}
          </div>
        ) : (
          items.map((item) => {
            const active = item.path === currentFile;
            const dirty = dirtyPaths.has(item.path);
            const hit = query.trim() ? hitsByPath.get(item.path) : undefined;
            const isRenaming = renamingPath === item.path;

            return (
              <div
                key={item.path}
                draggable={!isRenaming}
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", item.path);
                  e.dataTransfer.effectAllowed = "all";
                  setDraggedEntry({ path: item.path, isDirectory: false });
                }}
                onDragEnd={() => endDrag()}
                onClick={(e) => {
                  if (isRenaming) return;
                  if (e.metaKey || e.ctrlKey) onOpenToSide(item.path);
                  else onSelectFile(item.path);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setContextMenu({ x: e.clientX, y: e.clientY, item });
                }}
                className={cn(
                  "group relative flex cursor-pointer flex-col gap-0.5 rounded-md border-l-2 px-2.5 py-2 transition-colors compact:py-1.5",
                  active
                    ? "border-[var(--nuza-accent)] bg-white/10 text-zinc-100"
                    : "border-transparent text-zinc-300 hover:bg-zinc-800/45 hover:text-white"
                )}
              >
                <div className="flex items-center gap-1.5">
                  {item.kind === "attachment" && <FileIcon name={item.name} />}
                  {isRenaming ? (
                    <div className="min-w-0 flex-1" onClick={(e) => e.stopPropagation()}>
                      <InlineInput
                        initialValue={item.name}
                        validate={nameProblem}
                        onSubmit={(name) => void submitRename(item.path, name)}
                        onCancel={() => setRenamingPath(null)}
                        className="w-full rounded bg-zinc-950 px-1.5 py-0.5 text-xs text-white outline outline-1 outline-[var(--nuza-accent)]"
                      />
                    </div>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium leading-snug">
                      {item.title}
                    </span>
                  )}
                  {dirty && (
                    <span
                      title="Unsaved changes"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--nuza-accent)]"
                    />
                  )}
                  {item.kind === "note" && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onTogglePin(item.path);
                      }}
                      title={item.pinned ? "Unpin note" : "Pin note"}
                      className={cn(
                        "shrink-0 cursor-pointer rounded p-0.5 transition-opacity",
                        item.pinned
                          ? "text-[var(--nuza-accent)] opacity-100"
                          : "text-zinc-600 opacity-0 hover:text-zinc-200 group-hover:opacity-100"
                      )}
                    >
                      <Pin size={11} />
                    </button>
                  )}
                  {item.modified && (
                    <span
                      title={fullDate(item.modified)}
                      className="shrink-0 text-[10px] tabular-nums text-zinc-500"
                    >
                      {timeAgo(item.modified, now)}
                    </span>
                  )}
                </div>

                {(hit?.preview || item.snippet) && (
                  <p className="line-clamp-2 text-[11px] leading-relaxed text-zinc-500">
                    {hit ? (
                      <MatchedText name={hit.preview} highlight={previewHighlight(hit)} />
                    ) : (
                      item.snippet
                    )}
                  </p>
                )}

                {scope.kind !== "folder" && item.folderLabel && (
                  <span className="truncate text-[10px] text-zinc-600">{item.folderLabel}</span>
                )}
              </div>
            );
          })
        )}
      </div>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextItems}
          onClose={() => setContextMenu(null)}
        />
      )}

      {sortMenu && (
        <ContextMenu
          x={sortMenu.x}
          y={sortMenu.y}
          items={[
            ...SORT_OPTIONS.map((option) => ({
              label: option.label,
              checked: option.id === sort,
              onClick: () => setSort(option.id),
            })),
            ...(sort === "name" || sort === "title"
              ? ["A to Z", "Z to A"]
              : ["Newest First", "Oldest First"]
            ).map((label, idx) => ({
              label,
              checked: (sortReversed === true) === (idx === 1),
              divided: idx === 0,
              onClick: () => setSortReversed(idx === 1),
            })),
          ]}
          onClose={() => setSortMenu(null)}
        />
      )}

      <ConfirmDeleteModal
        target={
          deleteTarget
            ? { name: deleteTarget.name, isDirectory: false, count: 1 }
            : null
        }
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </section>
  );
}

export default memo(NotesListPane);
