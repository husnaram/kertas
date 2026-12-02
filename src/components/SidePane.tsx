import { Ref } from "react";
import { Extension } from "@codemirror/state";
import { noteKindOf } from "@/lib/fileIndex";
import { fileNameOf } from "@/lib/media";
import { openerFor } from "@/lib/openers";
import type { TagEntry } from "@/lib/tagIndex";
import type { FileEntry } from "@/lib/types";
import ChangedOnDisk from "./ChangedOnDisk";
import RecoveredEdits from "./RecoveredEdits";
import ImageViewerPane from "./ImageViewerPane";
import NoteHeaderBar from "./NoteHeaderBar";
import PdfViewerPane from "./PdfViewerPane";
import SpreadsheetPane from "./SpreadsheetPane";
import TypstPane from "./TypstPane";

interface SidePaneProps {
  /** The note or attachment in the split. */
  path: string;
  rootPath: string | null;
  activeNoteDir?: string;
  hasConflict: boolean;
  /** The note's file has gone from disk. */
  isMissing: boolean;
  hasRecovered: boolean;
  /** CodeMirror mounts itself in here, as in the main pane. */
  containerRef: Ref<HTMLDivElement>;
  textContents: ReadonlyMap<string, string>;
  typstPreferences: Extension;
  vimOwnedKeys?: string;
  tags: readonly string[];
  allTags: readonly TagEntry[];
  notes: readonly string[];
  files: readonly FileEntry[];
  editorFontSize: number;
  zen?: boolean;
  onChangeTextDoc: (path: string, nextContent: string) => void;
  onAddTag: (tag: string) => void;
  onRemoveTag: (tag: string) => void;
  onSelectTag: (tag: string) => void;
  onLinkNote: (path: string) => void;
  onLinkFile: (path: string) => void;
  onRenameNote?: (newName: string) => Promise<void> | void;
  onContextMenu: (event: React.MouseEvent) => void;
  onReload: () => void;
  onKeepMine: () => void;
  /** Close a note whose file has gone, without writing it anywhere. */
  onDiscardMissing: () => void;
  onRestore: () => void;
  onDiscard: () => void;
}

/**
 * The second pane, beside the first: its tab sits in EditorHeader above it.
 * Closing it returns full width to the main Column 3 pane.
 */
export default function SidePane({
  path,
  rootPath,
  activeNoteDir,
  hasConflict,
  isMissing,
  hasRecovered,
  containerRef,
  textContents,
  typstPreferences,
  vimOwnedKeys,
  tags,
  allTags,
  notes,
  files,
  editorFontSize,
  zen = false,
  onChangeTextDoc,
  onAddTag,
  onRemoveTag,
  onSelectTag,
  onLinkNote,
  onLinkFile,
  onRenameNote,
  onContextMenu,
  onReload,
  onKeepMine,
  onDiscardMissing,
  onRestore,
  onDiscard,
}: SidePaneProps) {
  const name = fileNameOf(path);
  const opener = openerFor(path);
  const isEditor = opener !== "image" && opener !== "pdf";
  const noteKind = noteKindOf(path);
  const isMarkdown = isEditor && noteKind === "markdown";

  return (
    <section
      aria-label={`${name}, in the split`}
      className="animate-fade-in flex min-h-0 min-w-0 flex-1 flex-col border-t border-[var(--sn-border)] md:border-t-0 md:border-l print:hidden"
    >
      {isEditor && (
        <>
          <ChangedOnDisk
            path={hasConflict || isMissing ? path : null}
            missing={isMissing}
            onReload={onReload}
            onKeepMine={onKeepMine}
            onDiscard={onDiscardMissing}
          />
          <RecoveredEdits path={hasRecovered ? path : null} onRestore={onRestore} onDiscard={onDiscard} />
        </>
      )}

      {opener === "image" && (
        <ImageViewerPane path={path} rootPath={rootPath} activeNoteDir={activeNoteDir} compact />
      )}
      {opener === "pdf" && (
        <PdfViewerPane path={path} rootPath={rootPath} activeNoteDir={activeNoteDir} compact />
      )}
      {isEditor && !zen && (
        <NoteHeaderBar
          currentFile={path}
          rootPath={rootPath}
          tags={tags}
          allTags={allTags}
          notes={notes}
          files={files}
          editorFontSize={editorFontSize}
          onAddTag={onAddTag}
          onRemoveTag={onRemoveTag}
          onSelectTag={onSelectTag}
          onLinkNote={onLinkNote}
          onLinkFile={onLinkFile}
          onRenameNote={onRenameNote}
        />
      )}
      {isEditor && noteKind === "spreadsheet" && (
        <SpreadsheetPane
          path={path}
          content={textContents.get(path) ?? ""}
          onChange={onChangeTextDoc}
          compact
        />
      )}
      {isEditor && noteKind === "typst" && (
        <TypstPane
          path={path}
          rootPath={rootPath}
          content={textContents.get(path) ?? ""}
          preferences={typstPreferences}
          vimOwnedKeys={vimOwnedKeys}
          compact
          onChange={onChangeTextDoc}
        />
      )}
      <div
        ref={containerRef}
        onContextMenu={onContextMenu}
        className={isMarkdown ? "min-h-0 flex-1" : "hidden"}
      />
    </section>
  );
}
