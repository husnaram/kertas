import { memo, Ref, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  ChevronDown,
  CircleSlash,
  FileCode2,
  FileText,
  Folder,
  Hash,
  ImagePlus,
  Layers,
  Paperclip,
  Pin,
  Plus,
  Regex,
  RotateCcw,
  Search,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "cn";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { useContentSearch } from "@/hooks/useContentSearch";
import { endDrag, setDraggedEntry } from "@/lib/dragSource";
import { copyText } from "@/lib/clipboard";
import { nameProblem, preserveNoteExtension, renameInputValue } from "@/lib/entryName";
import { NOTE_PATTERN, NoteKind } from "@/lib/fileIndex";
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
  trashFiles?: FileEntry[];
  previews: ReadonlyMap<string, NotePreview>;
  pinned: readonly string[];
  tagsIndex: TagIndex;
  currentFile: string;
  dirtyPaths: ReadonlySet<string>;
  useNoteTitles?: boolean;
  searchShortcut?: string;
  onSelectFile: (path: string) => void;
  onOpenToSide: (path: string) => void;
  onOpenInWindow: (path: string) => void;
  onTogglePin: (path: string) => void;
  onCreateNote: (folder?: string | null, kind?: NoteKind) => void;
  onAttachImages?: () => void;
  onAttachFiles: (directory: string, files: File[]) => Promise<void> | void;
  onInsertAttachment?: (path: string) => void;
  onRename: (path: string, newName: string) => Promise<void> | void;
  onDuplicate: (path: string) => Promise<void> | void;
  onDelete: (path: string) => Promise<void> | void;
  onRestore?: (path: string) => Promise<string | void> | void;
  onEmptyTrash?: () => Promise<void> | void;
  onExportNotePdf?: (path: string) => void;
  onPrintNote?: (path: string) => void;
  onPublishNote?: (path: string) => void;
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
  trashFiles = [],
  previews,
  pinned,
  tagsIndex,
  currentFile,
  dirtyPaths,
  useNoteTitles = false,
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
  onRestore,
  onEmptyTrash,
  onExportNotePdf,
  onPrintNote,
  onPublishNote,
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
  const [newMenu, setNewMenu] = useState<{ x: number; y: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; item: ListEntryItem } | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ListEntryItem | "empty-trash" | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    focusSearch: () => {
      searchRef.current?.focus();
      searchRef.current?.select();
    },
  }));

  const sort: NoteListSort = SORT_OPTIONS.some((o) => o.id === storedSort) ? storedSort : "modified";
  const inAttachments =
    scope.kind === "attachments" || (scope.kind === "folder" && isAttachmentsFolder(scope.path, rootPath));
  const inTrash = scope.kind === "trash";

  const { hits: contentHits, error: searchError } = useContentSearch(query, !!rootPath, regex);

  const matchedContentPaths = useMemo(() => {
    if (!query.trim()) return null;
    const paths = new Set(contentHits.map((hit) => hit.path));
    if (regex) return paths;
    return paths.size > 0 ? paths : null;
  }, [query, regex, contentHits]);

  const taggedPaths = useMemo(() => new Set(tagsIndex.byNote.keys()), [tagsIndex]);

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
        trashFiles,
        previews,
        pinned,
        tagPaths,
        taggedPaths,
        query,
        matchedContentPaths,
        sort,
        reversed: sortReversed === true,
        useNoteTitles,
      }),
    [
      scope,
      rootPath,
      files,
      trashFiles,
      previews,
      pinned,
      tagPaths,
      taggedPaths,
      query,
      matchedContentPaths,
      sort,
      sortReversed,
      useNoteTitles,
    ]
  );

  const scopeTitle = useMemo(() => {
    if (scope.kind === "all") return "All Notes";
    if (scope.kind === "pinned") return "Pinned";
    if (scope.kind === "untagged") return "Untagged";
    if (scope.kind === "attachments") return "Attachments";
    if (scope.kind === "trash") return "Trash";
    if (scope.kind === "tag") return `#${scope.tag}`;
    if (rootPath && scope.path === rootPath) return fileNameOf(rootPath) || "Root";
    return fileNameOf(scope.path) || "Folder";
  }, [scope, rootPath]);

  const scopeIcon = useMemo(() => {
    if (scope.kind === "pinned") return <Pin size={13} className="shrink-0 text-[var(--nuza-accent)]" />;
    if (scope.kind === "untagged")
      return <CircleSlash size={13} className="shrink-0 text-[var(--nuza-accent)]" />;
    if (scope.kind === "attachments")
      return <Paperclip size={13} className="shrink-0 text-[var(--nuza-accent)]" />;
    if (scope.kind === "trash") return <Trash2 size={13} className="shrink-0 text-[var(--nuza-accent)]" />;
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
    if (target === "empty-trash") {
      try {
        await onEmptyTrash?.();
      } catch (error) {
        report("Couldn't empty Trash", error);
      }
      return;
    }
    try {
      await onDelete(target.path);
    } catch (error) {
      report(`Couldn't delete "${target.name}"`, error);
    }
  }

  async function restoreItem(item: ListEntryItem) {
    try {
      await onRestore?.(item.path);
    } catch (error) {
      report(`Couldn't restore "${item.name}"`, error);
    }
  }

  const contextItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextMenu) return [];
    const { item } = contextMenu;
    if (inTrash) {
      return [
        ...(onRestore ? [{ label: "Restore", onClick: () => void restoreItem(item) }] : []),
        {
          label: "Delete Permanently",
          danger: true,
          divided: !!onRestore,
          onClick: () => setDeleteTarget(item),
        },
      ];
    }
    const opener = openerFor(item.path);
    const isNote = NOTE_PATTERN.test(item.name);

    return [
      { label: "Open", onClick: () => onSelectFile(item.path) },
      ...(opener !== "system" ? [{ label: "Open to the Side", onClick: () => onOpenToSide(item.path) }] : []),
      ...(isNote
        ? [
            { label: "Open in New Window", onClick: () => onOpenInWindow(item.path) },
            {
              label: item.pinned ? "Unpin Note" : "Pin Note",
              onClick: () => onTogglePin(item.path),
              divided: true,
            },
            ...(onExportNotePdf
              ? [{ label: "Export to PDF...", onClick: () => onExportNotePdf(item.path), divided: true }]
              : []),
            ...(onPrintNote && (item.noteKind === "markdown" || item.noteKind === "spreadsheet")
              ? [{ label: "Print...", onClick: () => onPrintNote(item.path) }]
              : []),
            ...(onPublishNote
              ? [{ label: "Publish to Web...", onClick: () => onPublishNote(item.path) }]
              : []),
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
          void revealItemInDir(item.path).catch((err) => report(`Couldn't show "${item.name}"`, err)),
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
    onExportNotePdf,
    onPrintNote,
    onPublishNote,
  ]);

  const hasFolder = !!rootPath;

  return (
    <section
      aria-label="Notes list"
      style={{ width }}
      className="relative flex h-full shrink-0 select-none flex-col border-r border-[var(--sn-border)] bg-[var(--nuza-bg)] text-zinc-200"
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
        className="flex h-11 compact:h-9 shrink-0 items-center gap-2 border-b border-[var(--sn-border)] px-3"
      >
        <div className="flex min-w-0 items-center gap-2">
          {scopeIcon}
          <h2 className="truncate text-[14px] font-semibold tracking-tight text-white" title={scopeTitle}>
            {scopeTitle}
          </h2>
          {hasFolder && (
            <span className="shrink-0 rounded-full bg-[var(--sn-pill-bg)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-zinc-400">
              {items.length}
            </span>
          )}
        </div>

        {hasFolder && (
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {inAttachments && onAttachImages && (
              <button
                type="button"
                data-tauri-drag-region="false"
                onClick={onAttachImages}
                title="Attach images into attachments/"
                className="sn-icon-btn p-1.5"
              >
                <ImagePlus size={14} />
              </button>
            )}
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
                "sn-icon-btn p-1.5",
                sort === "modified" && !sortReversed ? "" : "text-[var(--nuza-accent)]"
              )}
            >
              <ArrowUpDown size={14} />
            </button>
            {inTrash && items.length > 0 && onEmptyTrash && (
              <button
                type="button"
                data-tauri-drag-region="false"
                onClick={() => setDeleteTarget("empty-trash")}
                title="Empty Trash"
                className="sn-btn-danger px-2 py-1 text-[11px]"
              >
                Empty
              </button>
            )}
            {!inTrash && (
              <div className="flex items-center">
                <button
                  type="button"
                  data-tauri-drag-region="false"
                  onClick={() =>
                    onCreateNote(
                      scope.kind === "folder" && !inAttachments ? scope.path : undefined,
                      "markdown"
                    )
                  }
                  title="New Note"
                  aria-label="New Note"
                  className="flex h-7 w-7 compact:h-6 compact:w-6 cursor-pointer items-center justify-center rounded-l-full shadow-2xs transition hover:brightness-110"
                  style={{
                    backgroundColor: "var(--nuza-accent)",
                    color: "var(--sn-accent-contrast)",
                  }}
                >
                  <Plus size={15} strokeWidth={2.4} />
                </button>
                <button
                  type="button"
                  data-tauri-drag-region="false"
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setNewMenu({ x: rect.left, y: rect.bottom + 4 });
                  }}
                  title="Choose note type"
                  aria-label="Choose note type"
                  className="flex h-7 w-4 compact:h-6 cursor-pointer items-center justify-center rounded-r-full border-l border-black/20 shadow-2xs transition hover:brightness-110"
                  style={{
                    backgroundColor: "var(--nuza-accent)",
                    color: "var(--sn-accent-contrast)",
                  }}
                >
                  <ChevronDown size={11} strokeWidth={2.4} />
                </button>
              </div>
            )}
          </div>
        )}
      </header>

      {hasFolder && (
        <div className="shrink-0 border-b border-[var(--sn-border)] px-3 py-2">
          <div className="group/search flex h-8 items-center gap-2 rounded-md border border-[var(--sn-border)] bg-[var(--sn-contrast-bg)] px-2.5 transition-colors focus-within:border-[var(--nuza-accent)]">
            <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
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
              className="min-w-0 flex-1 bg-transparent text-[13px] text-white outline-none placeholder:text-zinc-500"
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
                regex ? "text-[var(--nuza-accent)]" : "text-zinc-500"
              )}
            >
              <Regex className="h-3.5 w-3.5" />
            </button>
            {searchShortcut && !query && (
              <kbd className="shrink-0 font-sans text-[10px] text-zinc-500 group-focus-within/search:hidden">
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
                <X className="h-3.5 w-3.5" />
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
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      >
        {!hasFolder ? (
          <p className="px-4 py-8 text-center text-xs text-zinc-500">
            Open a folder from the left rail to browse notes and attachments.
          </p>
        ) : items.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-zinc-500">
            {query
              ? "No matching notes or files."
              : inTrash
                ? "Trash is empty."
                : inAttachments
                  ? "No attachments yet. Images, photos, and other files (excluding .md and .pdf) appear here."
                  : scope.kind === "untagged"
                    ? "All notes have at least one tag."
                    : scope.kind === "pinned"
                      ? "No pinned notes yet."
                      : "No notes in this view yet."}
          </div>
        ) : (
          items.map((item) => {
            const active = item.path === currentFile;
            const dirty = dirtyPaths.has(item.path);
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
                  "group relative flex cursor-pointer items-center border-b border-l-[3px] border-b-[var(--sn-border)] px-3 py-2.5 transition-colors compact:py-2",
                  active
                    ? "border-l-[var(--nuza-accent)] bg-[var(--sn-contrast-bg)] text-white"
                    : "border-l-transparent text-zinc-200 hover:bg-[var(--sn-contrast-bg)]/55"
                )}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {item.kind === "attachment" && <FileIcon name={item.name} />}
                  {item.kind === "note" && item.noteKind === "markdown" && (
                    <FileText size={14} className="shrink-0 text-zinc-400" aria-label="Markdown note" />
                  )}
                  {item.kind === "note" && item.noteKind === "spreadsheet" && (
                    <Table2 size={14} className="shrink-0 text-emerald-400/90" aria-label="Spreadsheet" />
                  )}
                  {item.kind === "note" && item.noteKind === "typst" && (
                    <FileCode2 size={14} className="shrink-0 text-sky-400/90" aria-label="Typst document" />
                  )}
                  {item.kind === "note" && item.pinned && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onTogglePin(item.path);
                      }}
                      title="Unpin note"
                      className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full transition hover:brightness-110"
                      style={{
                        backgroundColor: "var(--nuza-accent)",
                        color: "var(--sn-accent-contrast)",
                      }}
                    >
                      <Pin size={9} />
                    </button>
                  )}
                  {isRenaming ? (
                    <div className="min-w-0 flex-1" onClick={(e) => e.stopPropagation()}>
                      <InlineInput
                        initialValue={renameInputValue(item.name)}
                        selectAll={item.kind === "note"}
                        validate={(name) => nameProblem(preserveNoteExtension(name, item.name))}
                        onSubmit={(name) =>
                          void submitRename(item.path, preserveNoteExtension(name, item.name))
                        }
                        onCancel={() => setRenamingPath(null)}
                        className="sn-input w-full px-1.5 py-0.5 text-xs"
                      />
                    </div>
                  ) : (
                    <span
                      title={item.title}
                      className="min-w-0 flex-1 truncate text-[13.5px] font-semibold leading-snug"
                    >
                      {item.title}
                    </span>
                  )}
                  {dirty && (
                    <span
                      title="Unsaved changes"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--nuza-accent)]"
                    />
                  )}
                  {inTrash && onRestore && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void restoreItem(item);
                      }}
                      title="Restore"
                      aria-label={`Restore ${item.name}`}
                      className="sn-icon-btn shrink-0 p-1 opacity-0 transition-opacity group-hover:opacity-100"
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}
                  {!inTrash && item.kind === "note" && !item.pinned && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onTogglePin(item.path);
                      }}
                      title="Pin note"
                      className="shrink-0 cursor-pointer rounded p-0.5 text-zinc-500 opacity-0 transition-opacity hover:text-white group-hover:opacity-100"
                    >
                      <Pin size={11} />
                    </button>
                  )}
                </div>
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

      {newMenu && (
        <ContextMenu
          x={newMenu.x}
          y={newMenu.y}
          items={[
            {
              label: "Markdown Note (.md)",
              onClick: () =>
                onCreateNote(scope.kind === "folder" && !inAttachments ? scope.path : undefined, "markdown"),
            },
            {
              label: "Simple Spreadsheet (.sheet.json)",
              onClick: () =>
                onCreateNote(
                  scope.kind === "folder" && !inAttachments ? scope.path : undefined,
                  "spreadsheet"
                ),
            },
            {
              label: "Typst Document (.typ)",
              onClick: () =>
                onCreateNote(scope.kind === "folder" && !inAttachments ? scope.path : undefined, "typst"),
            },
          ]}
          onClose={() => setNewMenu(null)}
        />
      )}

      <ConfirmDeleteModal
        target={
          deleteTarget === "empty-trash"
            ? { name: "Trash", isDirectory: true, count: items.length }
            : deleteTarget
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
