import {
  memo,
  Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronsDownUp, FilePlus, Folder, FolderPlus, Layers, Pin, Settings } from "lucide-react";
import { cn } from "cn";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { draggedPaths, endDrag } from "@/lib/dragSource";
import { fileNameOf, relativePath } from "@/lib/media";
import { copyText } from "@/lib/clipboard";
import { folderOf, parentRow, rowAfter, visibleRows } from "@/lib/treeNavigation";
import { report } from "@/lib/notices";
import { isMacPlatform, revealLabel } from "@/lib/platform";
import { FileEntry } from "@/lib/types";
import { TreeSelection, createTarget, findEntry, joinPath, nameOf, parentOf } from "@/lib/fileTree";
import { withNoteExtension } from "@/lib/entryName";
import { movableInto, outermost, rowsBetween } from "@/lib/treeSelection";
import { isWithin, samePath } from "@/lib/path";
import { TreeContext, TreeActions, ContextMenuState, PendingCreate, createTreeMarks } from "./TreeContext";
import FileTreeNode, { NewEntryRow } from "./FileTreeNode";
import ContextMenu, { ContextMenuItem } from "./ContextMenu";
import ConfirmDeleteModal from "./ConfirmDeleteModal";
import VaultSwitcher from "./VaultSwitcher";
import Backlinks from "./Backlinks";
import Tags from "./Tags";
import { useBacklinks } from "@/hooks/useBacklinks";
import { EMPTY_OUTLINE, Outline as OutlineData } from "@/lib/markdown/headings";
import Outline from "./Outline";
import ViewSwitcher, { SidebarView } from "./ViewSwitcher";
import type { PanelSide } from "@/hooks/useResizableSidebar";
import { NavScope } from "@/lib/noteScope";
import { TagIndex } from "@/lib/tagIndex";
import { Vault } from "@/lib/vaults";

/** Nothing picked: one set for it, so the rows can tell at a glance that nothing changed. */
const NONE_PICKED: ReadonlySet<string> = new Set();

/** The paths of `rows`, in the order they are shown. */
function pathsOf(rows: HTMLElement[]) {
  return rows.flatMap((row) => (row.dataset.path ? [row.dataset.path] : []));
}

function rowSelection(row: HTMLElement | null): TreeSelection | null {
  const path = row?.dataset.path;
  return path ? { path, isDirectory: row.tagName === "SUMMARY" } : null;
}

export interface SidebarHandle {
  focusSearch: () => void;
  /** Puts the keyboard in the tree, on the open note if it is showing. */
  focusTree: () => void;
  /** The folder selected in the tree - or the selected note's - for a new note to go in. */
  newNoteFolder: () => string | null;
  /** Unfolds the tree down to a note's folder, selects it in Column 2, and focuses it. */
  revealPath: (path: string) => void;
}

const EMPTY_TITLES: ReadonlyMap<string, string> = new Map();
const NO_PINS: readonly string[] = [];

interface SidebarProps {
  /** The tree as far as it has been opened. */
  data: FileEntry[];
  /** Every note in the vault, for counts and backlink checks. */
  notes: string[];
  /** Reads what is inside a folder that has just been opened. */
  onLoadFolder: (path: string) => Promise<void>;
  rootPath?: string | null;
  scope: NavScope;
  onScopeChange: (scope: NavScope) => void;
  view: SidebarView;
  onViewChange: (view: SidebarView) => void;
  tags: TagIndex;
  onFocusSearch?: () => void;
  onOpenFolder?: () => void;
  onFileSelect?: (path: string) => void;
  /** Opens a note with the caret on a line of it, for a hit in its text. */
  onOpenAt?: (path: string, line: number, column: number) => void;
  /** Opens a note in the split beside the main pane. */
  onOpenToSide?: (path: string) => void;
  /** Opens a note in a window of its own. */
  onOpenInWindow?: (path: string) => void;
  currentFile?: string;
  onCreateFile: (parentPath: string, name: string) => Promise<void> | void;
  onCreateFolder: (parentPath: string, name: string) => Promise<void> | void;
  onRename: (path: string, newName: string) => Promise<void> | void;
  onDuplicate: (path: string) => Promise<void> | void;
  /** Copies a file into a folder, for one copied in the tree and pasted elsewhere. */
  onCopy: (path: string, targetDir: string) => Promise<void> | void;
  /** The open vault's pinned notes, in the order they were pinned. */
  pinned?: readonly string[];
  /** Pins a note to the top of the sidebar, or unpins it. */
  onTogglePin?: (path: string) => void;
  onDelete: (path: string) => Promise<void> | void;
  onMove: (path: string, targetDir: string) => Promise<void> | void;
  onAttachFiles: (directory: string, files: File[]) => Promise<void> | void;
  vaults: Vault[];
  onSelectVault: (path: string) => Promise<boolean> | boolean;
  onRenameVault: (path: string, name: string) => void;
  onForgetVault: (path: string) => void;
  onResizeStart: (event: React.PointerEvent) => void;
  onResizeReset: () => void;
  isResizing: boolean;
  /** The edge of the window the sidebar is docked against; its handle is on the other, against the note list. */
  side?: PanelSide;
  /** The open note's headings, and which section the editor is showing. */
  outline?: OutlineData;
  /** Goes to the heading whose line starts at `from` in the open note. */
  onJumpToHeading?: (from: number) => void;
  /** Whether hjkl should move around the tree as well as the arrow keys. */
  vimEnabled?: boolean;
  /** Hands the keyboard back to the editor, for Escape. */
  onReturnFocus?: () => void;
  /** Opens application Settings from Column 1's footer rail. */
  onOpenSettings?: () => void;
  ref?: Ref<SidebarHandle>;
}

function Sidebar({
  data,
  notes,
  onLoadFolder,
  rootPath,
  scope,
  onScopeChange,
  view,
  onViewChange,
  tags,
  onFocusSearch,
  onOpenFolder,
  onFileSelect,
  onOpenAt,
  onOpenToSide,
  onOpenInWindow,
  currentFile = "",
  onCreateFile,
  onCreateFolder,
  onRename,
  onDuplicate,
  onCopy,
  pinned = NO_PINS,
  onTogglePin,
  onDelete,
  onMove,
  onAttachFiles,
  vaults,
  onSelectVault,
  onRenameVault,
  onForgetVault,
  onResizeStart,
  onResizeReset,
  isResizing,
  side = "left",
  outline = EMPTY_OUTLINE,
  onJumpToHeading,
  vimEnabled = false,
  onReturnFocus,
  onOpenSettings,
  ref,
}: SidebarProps) {
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [pendingCreate, setPendingCreate] = useState<PendingCreate>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);
  // Only for a note in the vault: the scratch note has no name to link to.
  const inVault = !!rootPath && isWithin(currentFile, rootPath);
  const [selected, setSelected] = useState<TreeSelection | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(NONE_PICKED);
  const pickAnchor = useRef<string | null>(null);
  const [held, setHeld] = useState<{ paths: string[]; cut: boolean } | null>(null);
  const [followed, setFollowed] = useState({ currentFile, rootPath });
  if (followed.currentFile !== currentFile || followed.rootPath !== rootPath) {
    setFollowed({ currentFile, rootPath });
    if (followed.rootPath !== rootPath) {
      setSelected(null);
      setPicked(NONE_PICKED);
      setHeld(null);
    }
    if (inVault) setSelected({ path: currentFile, isDirectory: false });
  }
  const headerTarget = rootPath ? createTarget(data, rootPath, selected) : null;
  const headerTargetName =
    headerTarget && rootPath && headerTarget !== rootPath ? nameOf(headerTarget) : null;
  const backlinks = useBacklinks(currentFile, rootPath ?? null, notes, inVault);
  const shownPins = useMemo(() => {
    const here = new Set(notes);
    return pinned.filter((path) => here.has(path));
  }, [pinned, notes]);
  const [deleteTarget, setDeleteTarget] = useState<FileEntry[] | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  const hasFolder = !!rootPath;

  /** Moves the keyboard to `row`, bringing it into view if it is off screen. */
  function focusRow(row: HTMLElement | null | undefined) {
    if (!row) return;
    row.focus();
    row.scrollIntoView({ block: "nearest" });
  }

  /** The open note's row, or the first one when it is not in the tree. */
  function focusOpenRow() {
    const tree = treeRef.current;
    if (!tree) return;

    const rows = visibleRows(tree);
    focusRow(rows.find((row) => row.dataset.path === currentFile) ?? rows[0]);
  }

  /**
   * Opens the folders down to `path` from the top, one level at a time as each
   * draws its contents, until its row is there to scroll to - and to focus,
   * when `focus` asks. Hands back what cancels it.
   */
  function revealRow(path: string, focus: boolean) {
    const tree = treeRef.current;
    if (!tree || !rootPath) return;

    const folders: string[] = [];
    for (let folder = parentOf(path); folder.length > rootPath.length; folder = parentOf(folder)) {
      folders.unshift(folder);
    }

    let frame = 0;
    let tries = folders.length + 4;
    function reveal() {
      const find = (at: string) => tree!.querySelector<HTMLElement>(`[data-path="${CSS.escape(at)}"]`);

      for (const folder of folders) {
        const details = find(folder)?.parentElement;
        if (!(details instanceof HTMLDetailsElement)) break;
        if (!details.open) details.open = true;
      }

      const row = find(path);
      // `nearest` so a row that is already visible is left where it is, rather
      // than the panel jumping to centre it on every tab change.
      if (row) {
        row.scrollIntoView({ block: "nearest" });
        if (focus) row.focus();
      } else if (tries-- > 0) frame = requestAnimationFrame(reveal);
    }

    reveal();
    return () => cancelAnimationFrame(frame);
  }

  useImperativeHandle(ref, () => ({
    focusSearch: () => {
      onFocusSearch?.();
    },
    // The panel is `inert` until it is open, and inert elements refuse focus,
    // so this waits for the frame the attribute comes off in.
    focusTree: () => requestAnimationFrame(focusOpenRow),
    newNoteFolder: () => headerTarget,
    revealPath: (path: string) => {
      onViewChange("files");
      const folder = parentOf(path) || rootPath || "";
      if (folder) {
        onScopeChange({ kind: "folder", path: folder });
        setSelected({ path: folder, isDirectory: true });
        requestAnimationFrame(() => revealRow(folder, true));
      }
    },
  }));

  const folderLabel = useMemo(() => {
    if (!rootPath) return "Kertas";
    const parts = rootPath.split(/[/\\]/).filter(Boolean);
    return parts[parts.length - 1] ?? "Kertas";
  }, [rootPath]);

  /**
   * Moving around the tree from the keyboard.
   *
   * Which row the keyboard is on is not state of ours: it is whichever row
   * holds focus, read back off the document. That is what makes the panel
   * active when it is focused and inactive when the editor takes focus back,
   * with no flag anywhere to be kept in step with either - and why the row
   * only lights up while the panel actually has the keyboard.
   */
  function onTreeKeyDown(event: React.KeyboardEvent) {
    const tree = treeRef.current;
    // A row being named or renamed owns every key while it is open.
    if (!tree || event.target instanceof HTMLInputElement) return;

    const { key } = event;
    const focused = document.activeElement;
    const row =
      focused instanceof HTMLElement && tree.contains(focused)
        ? focused.closest<HTMLElement>("[data-path]")
        : null;

    if (key === "Escape") {
      event.preventDefault();
      // Two stages, as in search: let go of the picked rows, then of the panel.
      if (picked.size) setPicked(NONE_PICKED);
      else onReturnFocus?.();
      return;
    }

    if (key === "ArrowDown" || key === "ArrowUp" || (vimEnabled && (key === "j" || key === "k"))) {
      event.preventDefault();
      const forwards = key === "ArrowDown" || key === "j";
      const rows = visibleRows(tree);
      const next = rowAfter(rows, row, forwards ? 1 : -1);
      focusRow(next);
      // Shift takes the rows stepped over along; a plain step lets them go.
      if (event.shiftKey && next?.dataset.path && row?.dataset.path) {
        pickAnchor.current ??= row.dataset.path;
        setPicked(new Set(rowsBetween(pathsOf(rows), pickAnchor.current, next.dataset.path)));
      } else {
        setPicked(NONE_PICKED);
        pickAnchor.current = next?.dataset.path ?? null;
      }
      return;
    }

    if (key === "Home" || key === "End") {
      event.preventDefault();
      const rows = visibleRows(tree);
      focusRow(key === "Home" ? rows[0] : rows[rows.length - 1]);
      return;
    }

    if (!row) return;
    const folder = folderOf(row);

    // As in VS Code's explorer: F2 renames the row, and Delete - or
    // mod+Backspace, which is the Mac's - asks to delete it.
    const entry = row.dataset.path ? findEntry(data, row.dataset.path) : null;
    if (key === "F2" && entry) {
      event.preventDefault();
      setPendingCreate(null);
      setRenamingPath(entry.path);
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if ((key === "Delete" || (key === "Backspace" && mod)) && entry) {
      event.preventDefault();
      setDeleteTarget(picked.has(entry.path) ? entriesOf(picked) : [entry]);
      return;
    }

    // Cut, copy and paste of files, between folders of the tree.
    if (mod && !event.altKey && (key === "x" || key === "c") && entry) {
      event.preventDefault();
      hold(picked.has(entry.path) ? Array.from(picked) : [entry.path], key === "x");
      return;
    }
    if (mod && !event.altKey && key === "v" && held && entry) {
      event.preventDefault();
      pasteInto(entry.isDirectory ? entry.path : parentOf(entry.path));
      return;
    }

    // Rightwards goes inwards: a shut folder opens, an open one steps into.
    if (key === "ArrowRight" || (vimEnabled && key === "l")) {
      if (!folder) return;
      event.preventDefault();
      if (folder.open) focusRow(rowAfter(visibleRows(tree), row, 1));
      else folder.open = true;
      return;
    }

    // Leftwards goes outwards: an open folder shuts, anything else goes up to
    // the folder it is in.
    if (key === "ArrowLeft" || (vimEnabled && key === "h")) {
      event.preventDefault();
      if (folder?.open) folder.open = false;
      else focusRow(parentRow(row, tree));
      return;
    }

    if (key === "Enter" || (vimEnabled && key === "o")) {
      event.preventDefault();
      if (folder) folder.open = !folder.open;
      else if (row.dataset.path) onFileSelect?.(row.dataset.path);
    }
  }

  // Everything handed to the tree context is a stable reference, so that the
  // context value can be memoised and a re-render of the panel - a keystroke
  // in the search box, a rename opening - stops re-rendering every row in the
  // vault along with it.
  const openContextMenu = useCallback((e: React.MouseEvent, entry: FileEntry | null) => {
    setContextMenu({ x: e.clientX, y: e.clientY, entry });
  }, []);

  function beginCreate(type: "file" | "folder", parentPath?: string) {
    const target = parentPath ?? headerTarget;
    if (!target) return;
    setRenamingPath(null);
    setPendingCreate({ parentPath: target, type });
  }

  const submitCreate = useCallback(
    async (name: string) => {
      if (!pendingCreate) return;
      const { parentPath, type } = pendingCreate;
      setPendingCreate(null);

      // `journal/2026/today` makes the folders on the way, as VS Code does,
      // leaving any that are already there as they are.
      const parts = name.split("/").map((part) => part.trim());
      // A file named without an extension is a note: `ideas` is `ideas.md`,
      // not a file the vault cannot open as one.
      const leaf = type === "file" ? withNoteExtension(parts.pop()!) : parts.pop()!;
      let parent = parentPath;
      try {
        for (const folder of parts) {
          const path = joinPath(parent, folder);
          if (!findEntry(data, path)?.isDirectory) {
            try {
              await onCreateFolder(parent, folder);
            } catch (error) {
              // In the vault but not yet read into the tree.
              if (!String(error).includes("already exists")) throw error;
            }
          }
          parent = path;
        }
        if (type === "file") await onCreateFile(parent, leaf);
        else await onCreateFolder(parent, leaf);
        setSelected({ path: joinPath(parent, leaf), isDirectory: type === "folder" });
      } catch (error) {
        report(`Couldn't create "${name}"`, error);
      }
    },
    [pendingCreate, data, onCreateFile, onCreateFolder]
  );

  const submitRename = useCallback(
    async (path: string, newName: string) => {
      setRenamingPath(null);
      try {
        await onRename(path, newName);
      } catch (error) {
        report(`Couldn't rename "${fileNameOf(path)}"`, error);
      }
    },
    [onRename]
  );

  const attachFiles = useCallback(
    (directory: string, files: File[]) => {
      void onAttachFiles(directory, files);
    },
    [onAttachFiles]
  );

  const moveEntry = useCallback(
    async (path: string, targetDir: string) => {
      // Already where it is being put: the row let go of on itself, or a note
      // let go of over the folder it is in - including the root row, for one
      // that is already at the top of the vault. Neither is a mistake, and
      // the second was being reported as one: the backend resolves the
      // destination to the file's own path, finds it occupied and refuses with
      // "already exists in destination", which is the right answer to a
      // question nobody meant to ask.
      if (samePath(path, targetDir) || samePath(parentOf(path), targetDir)) return;
      try {
        await onMove(path, targetDir);
      } catch (error) {
        report(`Couldn't move "${fileNameOf(path)}"`, error);
      }
    },
    [onMove]
  );

  const cancelRename = useCallback(() => setRenamingPath(null), []);
  const cancelCreate = useCallback(() => setPendingCreate(null), []);

  async function confirmDelete() {
    if (!deleteTarget) return;
    const targets = deleteTarget;
    setDeleteTarget(null);
    setPicked(NONE_PICKED);
    for (const target of targets) {
      try {
        await onDelete(target.path);
      } catch (error) {
        report(`Couldn't delete "${target.name}"`, error);
      }
    }
  }

  /** The tree's entries for `paths`, leaving out any inside another of them. */
  function entriesOf(paths: Iterable<string>) {
    return outermost(paths).flatMap((path) => findEntry(data, path) ?? []);
  }

  /** Holds rows for pasting: cut ones are moved when pasted, copied ones copied. */
  function hold(paths: string[], cut: boolean) {
    setHeld({ paths: outermost(paths), cut });
  }

  /**
   * Puts the held rows in `folder`. Cut rows move, and are let go of once
   * moved; copied ones stay held, so the same note can be pasted in several
   * places. A copy into its own folder is a duplicate, numbered.
   */
  async function pasteInto(folder: string) {
    if (!held) return;
    if (held.cut) {
      setHeld(null);
      setPicked(NONE_PICKED);
      for (const path of movableInto(held.paths, folder)) await moveEntry(path, folder);
      return;
    }
    for (const path of held.paths) {
      try {
        await onCopy(path, folder);
      } catch (error) {
        report(`Couldn't copy "${fileNameOf(path)}"`, error);
      }
    }
  }

  function collapseAll() {
    treeRef.current?.querySelectorAll("details").forEach((el) => {
      (el as HTMLDetailsElement).open = false;
    });
  }

  /**
   * Brings the open note into view: every folder on the way down to it is
   * unfolded, and the row scrolled to if it is off screen.
   *
   * A file opened from the quick-open palette or a search hit is otherwise
   * highlighted somewhere nobody can see, several collapsed folders deep -
   * which leaves no clue where in the vault the thing you are now editing
   * actually lives.
   *
   * The folds are read and written straight on the DOM rather than mirrored
   * into state: `<details>` owns whether it is open, which is also what lets
   * the whole tree stay uncontrolled and cheap. A folder only draws its rows
   * once it has been opened, so the note's row may not exist yet: the folders
   * on the way down are opened from the top, one level at a time as each one
   * draws its contents, until the row is there to scroll to.
   */
  useEffect(() => {
    if (!currentFile || !rootPath || !isWithin(currentFile, rootPath)) return;
    return revealRow(currentFile, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentFile, data, rootPath]);

  /** Opens the folder holding `path` in the system's file manager, with it selected. */
  function revealEntry(path: string) {
    revealItemInDir(path).catch((error) => report(`Couldn't show "${fileNameOf(path)}"`, error));
  }

  /**
   * Copies a path. The relative one is written the way a link in a note is,
   * from the vault's root with forward slashes, so it pastes straight into one.
   */
  function copyPath(path: string) {
    copyText(path).catch((error) => report("Couldn't copy the path", error));
  }

  function duplicateEntry(path: string) {
    Promise.resolve(onDuplicate(path)).catch((error) =>
      report(`Couldn't duplicate "${fileNameOf(path)}"`, error)
    );
  }

  const contextItems: ContextMenuItem[] = useMemo(() => {
    if (!contextMenu) return [];
    const { entry } = contextMenu;

    const paste: ContextMenuItem[] = held
      ? [
          {
            label: "Paste",
            onClick: () => void pasteInto(entry?.isDirectory ? entry.path : (rootPath ?? "")),
          },
        ]
      : [];

    if (!entry) {
      return [
        { label: "New File", onClick: () => beginCreate("file") },
        { label: "New Folder", onClick: () => beginCreate("folder") },
        ...paste,
      ];
    }

    // Right-clicked on one of several picked rows: what can be done to all of them.
    if (picked.size > 1 && picked.has(entry.path)) {
      const paths = Array.from(picked);
      return [
        { label: "Cut", onClick: () => hold(paths, true) },
        { label: "Copy", onClick: () => hold(paths, false) },
        {
          label: "Copy Paths",
          onClick: () => copyPath(paths.join("\n")),
        },
        {
          label: `Delete ${outermost(paths).length} Items`,
          onClick: () => setDeleteTarget(entriesOf(paths)),
          danger: true,
        },
      ];
    }

    const items: ContextMenuItem[] = [];
    if (entry.isDirectory) {
      items.push(
        { label: "New File", onClick: () => beginCreate("file", entry.path) },
        { label: "New Folder", onClick: () => beginCreate("folder", entry.path) }
      );
    }
    // The note in front cannot also be beside itself.
    if (onOpenToSide && !entry.isDirectory && entry.path !== currentFile) {
      items.push({ label: "Open to the Side", onClick: () => onOpenToSide(entry.path) });
    }
    // A note only: a picture or a PDF has nothing to show in an editor's window.
    if (!entry.isDirectory && onOpenInWindow && /\.md$/i.test(entry.name)) {
      items.push({ label: "Open in New Window", onClick: () => onOpenInWindow(entry.path) });
    }
    if (!entry.isDirectory && onTogglePin) {
      const isPinned = pinned.includes(entry.path);
      items.push({ label: isPinned ? "Unpin" : "Pin", onClick: () => onTogglePin(entry.path) });
    }
    items.push({ label: "Rename", onClick: () => setRenamingPath(entry.path) });
    if (!entry.isDirectory) items.push({ label: "Duplicate", onClick: () => duplicateEntry(entry.path) });
    items.push(
      { label: "Cut", onClick: () => hold([entry.path], true) },
      ...(entry.isDirectory ? [] : [{ label: "Copy", onClick: () => hold([entry.path], false) }]),
      ...(entry.isDirectory ? paste : [])
    );
    items.push(
      { label: revealLabel(), onClick: () => revealEntry(entry.path) },
      { label: "Copy Path", onClick: () => copyPath(entry.path) },
      { label: "Copy Relative Path", onClick: () => copyPath(relativePath(rootPath ?? "", entry.path)) },
      { label: "Delete", onClick: () => setDeleteTarget([entry]), danger: true }
    );
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextMenu]);

  // Handed to the rows apart from the context, so a change reaches only the
  // rows it is about. Set before the browser paints, so the tree is never a
  // frame behind the editor.
  const markValues = {
    currentFile,
    selectedPath: selected?.path ?? null,
    renamingPath,
    pendingCreate,
    picked,
    titles: EMPTY_TITLES,
    activeFolderPath: scope.kind === "folder" ? scope.path : null,
  };
  const [marks] = useState(() => createTreeMarks(markValues));
  useLayoutEffect(() => marks.set(markValues));

  const treeActions: TreeActions = useMemo(
    () => ({
      onFileSelect,
      marks,
      submitRename,
      cancelRename,
      submitCreate,
      cancelCreate,
      openContextMenu,
      moveEntry,
      attachFiles,
      loadFolder: onLoadFolder,
      directoriesOnly: true,
      onSelectFolder: (folderPath) => {
        onViewChange("files");
        onScopeChange({ kind: "folder", path: folderPath });
      },
    }),
    [
      onFileSelect,
      marks,
      submitRename,
      cancelRename,
      submitCreate,
      cancelCreate,
      openContextMenu,
      moveEntry,
      attachFiles,
      onLoadFolder,
      onViewChange,
      onScopeChange,
    ]
  );

  const directoryEntries = useMemo(() => data.filter((entry) => entry.isDirectory), [data]);

  return (
    <aside className="relative flex h-full w-full shrink-0 flex-col border-r border-[var(--sn-border)] bg-[var(--sn-nav-bg)] text-zinc-200">
      <div
        onPointerDown={onResizeStart}
        onDoubleClick={onResizeReset}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize navigation rail"
        title="Drag to resize, double-click to reset"
        className={`absolute top-0 z-10 h-full w-2 cursor-col-resize after:absolute after:inset-y-0 after:w-px after:transition-colors ${
          side === "right" ? "-left-1 after:left-1" : "-right-1 after:right-1"
        } ${isResizing ? "after:bg-[var(--nuza-accent)]" : "after:bg-transparent hover:after:bg-zinc-500"}`}
      />

      <div
        data-tauri-drag-region
        className={cn(
          "flex h-11 compact:h-9 shrink-0 items-center justify-between gap-1.5 border-b border-[var(--sn-border)] px-3",
          isMacPlatform() && side === "left" ? "pl-20" : ""
        )}
      >
        <h2
          className="truncate text-[13px] font-semibold tracking-tight text-white"
          title={rootPath ?? undefined}
        >
          {folderLabel}
        </h2>

        {hasFolder && (
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <button
              onClick={() => beginCreate("file")}
              title={headerTargetName ? `New Note in ${headerTargetName}` : "New Note"}
              className="cursor-pointer rounded-md p-1 text-zinc-400 transition-colors hover:bg-[var(--sn-nav-selected)] hover:text-white"
            >
              <FilePlus className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => beginCreate("folder")}
              title={headerTargetName ? `New Folder in ${headerTargetName}` : "New Folder"}
              className="cursor-pointer rounded-md p-1 text-zinc-400 transition-colors hover:bg-[var(--sn-nav-selected)] hover:text-white"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
            {view === "files" && (
              <button
                onClick={collapseAll}
                title="Collapse Folders"
                className="cursor-pointer rounded-md p-1 text-zinc-400 transition-colors hover:bg-[var(--sn-nav-selected)] hover:text-white"
              >
                <ChevronsDownUp className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {hasFolder && (
        <nav aria-label="Library views" className="shrink-0 space-y-0.5 px-2 pt-2.5">
          <div className="px-2 pb-1 text-[11px] font-semibold tracking-wide text-zinc-500">Views</div>
          <button
            type="button"
            onClick={() => onScopeChange({ kind: "all" })}
            className={cn(
              "flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors compact:py-1",
              scope.kind === "all"
                ? "bg-[var(--sn-nav-selected)] text-white shadow-2xs"
                : "text-zinc-300 hover:bg-[var(--sn-nav-selected)]/60 hover:text-white"
            )}
          >
            <Layers size={14} className="shrink-0 text-[var(--nuza-accent)]" />
            <span className="truncate">All Notes</span>
            <span className="ml-auto shrink-0 text-[11px] font-medium tabular-nums text-zinc-500">
              {notes.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onScopeChange({ kind: "pinned" })}
            className={cn(
              "flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors compact:py-1",
              scope.kind === "pinned"
                ? "bg-[var(--sn-nav-selected)] text-white shadow-2xs"
                : "text-zinc-300 hover:bg-[var(--sn-nav-selected)]/60 hover:text-white"
            )}
          >
            <Pin size={14} className="shrink-0 text-[var(--nuza-accent)]" />
            <span className="truncate">Pinned</span>
            <span className="ml-auto shrink-0 text-[11px] font-medium tabular-nums text-zinc-500">
              {shownPins.length}
            </span>
          </button>
        </nav>
      )}

      {hasFolder && <ViewSwitcher view={view} onChange={onViewChange} />}

      <div
        ref={treeRef}
        tabIndex={hasFolder ? 0 : -1}
        role="tree"
        onKeyDown={onTreeKeyDown}
        onFocus={(e) => {
          if (e.target === e.currentTarget) focusOpenRow();
          else if (e.target instanceof HTMLElement) setSelected(rowSelection(e.target));
        }}
        onClick={(e) => {
          const target = e.target as Element;
          if (target.closest("input")) return;
          const row = target.closest<HTMLElement>("[data-path]");
          const path = row?.dataset.path;
          if (path && (e.metaKey || e.ctrlKey)) {
            const next = new Set(picked.size ? picked : pickAnchor.current ? [pickAnchor.current] : []);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            setPicked(next);
            pickAnchor.current = path;
            setSelected(rowSelection(row));
            return;
          }
          if (path && e.shiftKey && treeRef.current) {
            pickAnchor.current ??= path;
            setPicked(new Set(rowsBetween(pathsOf(visibleRows(treeRef.current)), pickAnchor.current, path)));
            setSelected(rowSelection(row));
            return;
          }
          setPicked(NONE_PICKED);
          pickAnchor.current = path ?? null;
          setSelected(rowSelection(row));
        }}
        onContextMenu={(e) => {
          if (!hasFolder) return;
          e.preventDefault();
          openContextMenu(e, null);
        }}
        onDragOver={(e) => {
          if (!rootPath) return;
          if (!draggedPaths().length && !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
        }}
        onDrop={(e) => {
          if (!rootPath) return;
          const files = Array.from(e.dataTransfer.files);
          const dragging = draggedPaths();
          if (!files.length && !dragging.length) return;

          e.preventDefault();
          endDrag();
          if (files.length) attachFiles(rootPath, files);
          else for (const path of movableInto(dragging, rootPath)) moveEntry(path, rootPath);
        }}
        className={cn(
          "group/tree flex-1 flex-col overflow-y-auto px-2 py-2 outline-none compact:py-1.5",
          view === "files" || !hasFolder ? "flex" : "hidden"
        )}
      >
        {!hasFolder ? (
          <div className="mt-2 flex flex-1 flex-col items-center justify-start gap-3 text-center">
            {onOpenFolder && (
              <button
                onClick={onOpenFolder}
                className="cursor-pointer rounded-md px-3.5 py-1.5 text-xs font-medium transition hover:brightness-110"
                style={{
                  backgroundColor: "var(--nuza-accent)",
                  color: "var(--sn-accent-contrast)",
                }}
              >
                Open Folder
              </button>
            )}
          </div>
        ) : (
          <TreeContext.Provider value={treeActions}>
            <button
              type="button"
              onClick={() => onScopeChange({ kind: "folder", path: rootPath })}
              className={cn(
                "mb-1 flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-left text-[13px] transition-colors compact:py-0.5",
                scope.kind === "folder" && samePath(scope.path, rootPath)
                  ? "bg-[var(--sn-nav-selected)] font-medium text-white shadow-2xs"
                  : "text-zinc-300 hover:bg-[var(--sn-nav-selected)]/60 hover:text-white"
              )}
            >
              <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--nuza-accent)]" />
              <span className="truncate">/ (Root Folder)</span>
            </button>
            <ul className="space-y-0.5">
              {pendingCreate?.parentPath === rootPath && (
                <NewEntryRow type={pendingCreate.type} onSubmit={submitCreate} onCancel={cancelCreate} />
              )}
              {directoryEntries.map((entry) => (
                <FileTreeNode key={entry.path} entry={entry} />
              ))}
            </ul>
          </TreeContext.Provider>
        )}
      </div>

      {hasFolder && view !== "files" && (
        <div className="animate-fade-in min-h-0 flex-1 overflow-y-auto px-2 py-2 compact:py-1.5">
          {view === "outline" && (
            <Outline
              headings={outline.headings}
              active={outline.active}
              onJump={(from) => onJumpToHeading?.(from)}
            />
          )}
          {view === "tags" && (
            <Tags
              index={tags}
              selectedTag={scope.kind === "tag" ? scope.tag : null}
              onSelectTag={(tag) => onScopeChange({ kind: "tag", tag })}
              onOpen={(path, line) => (onOpenAt ? onOpenAt(path, line, 0) : onFileSelect?.(path))}
            />
          )}
          {view === "links" &&
            (inVault ? (
              <Backlinks
                links={backlinks}
                onOpen={(path, line) => (onOpenAt ? onOpenAt(path, line, 0) : onFileSelect?.(path))}
              />
            ) : (
              <p className="px-2 py-1 text-xs text-zinc-600">
                Open a note in this vault to see what links to it.
              </p>
            ))}
        </div>
      )}

      <VaultSwitcher
        vaults={vaults}
        currentPath={rootPath ?? null}
        onSelect={onSelectVault}
        onOpenFolder={onOpenFolder}
        onRename={onRenameVault}
        onForget={onForgetVault}
      />

      {onOpenSettings && (
        <div className="shrink-0 border-t border-[var(--sn-border)] px-2 py-1.5">
          <button
            type="button"
            onClick={onOpenSettings}
            title="Settings"
            aria-label="Settings"
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium text-zinc-300 transition-colors hover:bg-[var(--sn-nav-selected)] hover:text-white compact:py-1"
          >
            <Settings size={14} className="shrink-0 text-zinc-400" />
            <span>Settings</span>
          </button>
        </div>
      )}

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextItems}
          onClose={() => setContextMenu(null)}
        />
      )}

      <ConfirmDeleteModal
        target={
          deleteTarget && {
            name: deleteTarget[0]?.name ?? "",
            isDirectory: deleteTarget.some((entry) => entry.isDirectory),
            count: deleteTarget.length,
          }
        }
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </aside>
  );
}

export default memo(Sidebar);
