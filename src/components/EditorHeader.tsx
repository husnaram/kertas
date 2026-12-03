import { memo, useState } from "react";
import { ChevronDown, PanelLeft, Save, Share2 } from "lucide-react";
import { NOTE_PATTERN, noteKindOf } from "@/lib/fileIndex";
import { stripNoteExt } from "@/lib/noteScope";
import { isMacPlatform } from "@/lib/platform";
import type { SyncStatusSummary } from "@/lib/sync";
import SyncStatusBadge from "./SyncStatusBadge";
import TabBar from "./TabBar";
import ContextMenu, { ContextMenuItem } from "./Sidebar/ContextMenu";

interface EditorHeaderProps {
  openPaths: string[];
  currentFile: string;
  dirtyPaths: ReadonlySet<string>;
  /** Open notes whose file has gone from disk. */
  missingPaths: ReadonlySet<string>;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onReorderTabs: (path: string, before: number) => void;
  onTabMenu: (path: string, x: number, y: number) => void;
  /** A tab let go of outside the window: it leaves for a window of its own. */
  onTearOffTab: (path: string, frame: { x: number; y: number; width: number; height: number }) => void;
  onSave: () => void;
  onToggleSidebar: () => void;
  /** Whether a note or file is currently active in Column 3. */
  hasActiveFile?: boolean;
  /** Whether edits automatically persist to disk. */
  autoSave?: boolean;
  /** A note on its own: the tabs give way to a picker of recent notes. */
  single?: boolean;
  /** Whether to leave space at the leading edge for macOS traffic lights. */
  showTrafficLightPadding?: boolean;
  /** Notes opened most recently, newest first, for that picker. */
  recentPaths?: readonly string[];
  /** Opens a note from the picker, in this window. */
  onOpenRecent?: (path: string) => void;
  /** Path of the tab currently in inline rename mode. */
  renamingPath?: string | null;
  /** Starts inline rename on a tab. */
  onStartRenameTab?: (path: string) => void;
  /** Commits an inline tab rename. */
  onRenameTab?: (path: string, newName: string) => Promise<void> | void;
  /** Cancels inline tab rename. */
  onCancelTabRename?: () => void;
  /** The file open in the right split pane, if any. */
  sideFile?: string | null;
  /** Closes the right split pane. */
  onCloseSide?: () => void;
  /** Live multi-device sync status badge for the open vault. */
  syncStatus?: SyncStatusSummary;
  onSyncNow?: () => void;
  onOpenSyncSettings?: () => void;
  /** Whether active note currently has an active Publish-to-Web link. */
  isCurrentPublished?: boolean;
  onExportPdf?: () => void;
  onPrint?: () => void;
  onPublishToWeb?: () => void;
}

/**
 * The note on its own, by name, opening a list of the notes opened most
 * recently - which open in its place - and a way into the note's folder.
 */
function NotePicker({
  currentFile,
  recentPaths,
  onOpen,
  onShowFolder,
}: {
  currentFile: string;
  recentPaths: readonly string[];
  onOpen: (path: string) => void;
  onShowFolder: () => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const name = (path: string) => stripNoteExt(path.split(/[/\\]/).pop() ?? path);
  const items: ContextMenuItem[] = [
    ...recentPaths
      // Files only: the scratch note has no path, and no file to open.
      .filter((path) => path !== currentFile && /[/\\]/.test(path) && NOTE_PATTERN.test(path))
      .slice(0, 10)
      .map((path) => ({ label: name(path), onClick: () => onOpen(path) })),
    { label: "Open Folder in Sidebar", onClick: onShowFolder, divided: recentPaths.length > 1 },
  ];

  return (
    <>
      <button
        data-tauri-drag-region="false"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setMenu({ x: box.left, y: box.bottom + 4 });
        }}
        className="sn-icon-btn sm:absolute sm:left-1/2 sm:-translate-x-1/2 flex max-w-[55%] sm:max-w-[40%] min-w-0 truncate px-2.5 sm:px-3 py-1 text-sm text-zinc-200"
      >
        <span className="truncate">{name(currentFile)}</span>
        <ChevronDown size={13} className="shrink-0 text-zinc-500" />
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}

/** The draggable title bar: app name on the left, action buttons on the right. */
function EditorHeader({
  openPaths,
  currentFile,
  dirtyPaths,
  missingPaths,
  onSelectTab,
  onCloseTab,
  onReorderTabs,
  onTabMenu,
  onTearOffTab,
  onSave,
  onToggleSidebar,
  hasActiveFile = true,
  autoSave = true,
  single = false,
  showTrafficLightPadding = true,
  recentPaths = [],
  onOpenRecent,
  renamingPath = null,
  onStartRenameTab,
  onRenameTab,
  onCancelTabRename,
  sideFile = null,
  onCloseSide,
  syncStatus,
  onSyncNow,
  onOpenSyncSettings,
  isCurrentPublished = false,
  onExportPdf,
  onPrint,
  onPublishToWeb,
}: EditorHeaderProps) {
  const [shareMenu, setShareMenu] = useState<{ x: number; y: number } | null>(null);
  // macOS traffic lights overlay the top-left corner of the window, so Column 3
  // only clears them when Columns 1 & 2 are collapsed, on the right, or in single-note mode.
  const leadingPadding = isMacPlatform() && showTrafficLightPadding ? "pl-24" : "pl-4";
  const isCurrentDirty =
    (hasActiveFile && dirtyPaths.has(currentFile)) || (!!sideFile && dirtyPaths.has(sideFile));
  const saveLabel = isCurrentDirty ? (autoSave ? "Saving…" : "Unsaved") : "Saved";
  const isCurrentNote = hasActiveFile && NOTE_PATTERN.test(currentFile);
  const currentKind = noteKindOf(currentFile);
  const canPrintCurrent = isCurrentNote && (currentKind === "markdown" || currentKind === "spreadsheet");

  const shareItems: ContextMenuItem[] = isCurrentNote
    ? [
        ...(onExportPdf ? [{ label: "Export to PDF...", onClick: onExportPdf }] : []),
        ...(canPrintCurrent && onPrint ? [{ label: "Print...", onClick: onPrint }] : []),
        ...(onPublishToWeb
          ? [
              {
                label: isCurrentPublished ? "Publish to Web (Live)..." : "Publish to Web...",
                onClick: onPublishToWeb,
                divided: true,
              },
            ]
          : []),
      ]
    : [];

  const actions = (
    <div className="ml-auto flex shrink-0 items-center gap-1.5">
      {syncStatus && onSyncNow && onOpenSyncSettings && (
        <SyncStatusBadge status={syncStatus} onSyncNow={onSyncNow} onOpenSyncSettings={onOpenSyncSettings} />
      )}
      {isCurrentNote && shareItems.length > 0 && (
        <>
          <button
            type="button"
            data-tauri-drag-region="false"
            title="Share & Export (PDF, Print, Publish to Web)"
            aria-label="Share and export options"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setShareMenu({ x: Math.max(8, box.right - 180), y: box.bottom + 4 });
            }}
            className="sn-icon-btn relative inline-flex items-center gap-1 px-2 py-1 text-xs"
          >
            <Share2 size={13} className={isCurrentPublished ? "text-emerald-400" : undefined} />
            <span className="hidden lg:inline">Share</span>
            {isCurrentPublished && (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="Published to web" />
            )}
          </button>
          {shareMenu && (
            <ContextMenu
              x={shareMenu.x}
              y={shareMenu.y}
              items={shareItems}
              onClose={() => setShareMenu(null)}
            />
          )}
        </>
      )}
      {(hasActiveFile || !!sideFile) && (
        <>
          <span className="mr-1 hidden sm:inline text-[11px] font-medium text-zinc-500">{saveLabel}</span>
          <button
            data-tauri-drag-region="false"
            title="Save now"
            aria-label="Save note"
            className="sn-icon-btn p-1.5 text-sm"
            onClick={onSave}
          >
            <Save size={14} />
          </button>
        </>
      )}

      <div
        className={
          hasActiveFile || !!sideFile
            ? "ml-1 border-l border-[var(--sn-border)] pl-2.5 flex items-center h-4"
            : "flex items-center h-4"
        }
      >
        <button
          title="Toggle navigation panes"
          aria-label="Toggle sidebar"
          onClick={onToggleSidebar}
          className="sn-icon-btn p-1"
        >
          <PanelLeft size={16} />
        </button>
      </div>
    </div>
  );

  if (sideFile && !single) {
    return (
      <header className="relative flex flex-col md:flex-row md:h-11 compact:md:h-9 shrink-0 border-b border-[var(--sn-border)]">
        <div
          data-tauri-drag-region
          className={`flex h-10 md:h-auto min-w-0 flex-1 items-center pr-3 ${leadingPadding}`}
        >
          <TabBar
            paths={openPaths}
            activePath={currentFile}
            dirtyPaths={dirtyPaths}
            missingPaths={missingPaths}
            onSelect={onSelectTab}
            onClose={onCloseTab}
            onReorder={onReorderTabs}
            onMenu={onTabMenu}
            onTearOff={onTearOffTab}
            renamingPath={renamingPath}
            onStartRename={onStartRenameTab}
            onRename={onRenameTab}
            onCancelRename={onCancelTabRename}
          />
        </div>
        <div
          data-tauri-drag-region
          className="flex h-10 md:h-auto min-w-0 flex-1 items-center gap-2 sm:gap-4 border-t md:border-t-0 md:border-l border-[var(--sn-border)] pl-3 pr-3 sm:pr-4"
        >
          <TabBar
            paths={[sideFile]}
            activePath={sideFile}
            dirtyPaths={dirtyPaths}
            missingPaths={missingPaths}
            onSelect={() => {}}
            onClose={() => onCloseSide?.()}
            onReorder={() => {}}
            onMenu={onTabMenu}
            renamingPath={renamingPath}
            onStartRename={onStartRenameTab}
            onRename={onRenameTab}
            onCancelRename={onCancelTabRename}
          />
          {actions}
        </div>
      </header>
    );
  }

  return (
    <header
      data-tauri-drag-region
      className={`relative h-11 compact:h-9 shrink-0 flex items-center gap-2 sm:gap-4 border-b border-[var(--sn-border)] pr-3 sm:pr-4 ${leadingPadding}`}
    >
      {single && hasActiveFile ? (
        <NotePicker
          currentFile={currentFile}
          recentPaths={recentPaths}
          onOpen={(path) => onOpenRecent?.(path)}
          onShowFolder={onToggleSidebar}
        />
      ) : (
        <TabBar
          paths={openPaths}
          activePath={currentFile}
          dirtyPaths={dirtyPaths}
          missingPaths={missingPaths}
          onSelect={onSelectTab}
          onClose={onCloseTab}
          onReorder={onReorderTabs}
          onMenu={onTabMenu}
          onTearOff={onTearOffTab}
          renamingPath={renamingPath}
          onStartRename={onStartRenameTab}
          onRename={onRenameTab}
          onCancelRename={onCancelTabRename}
        />
      )}

      {actions}
    </header>
  );
}

export default memo(EditorHeader);
