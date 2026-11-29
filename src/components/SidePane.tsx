import { Ref } from "react";
import { fileNameOf } from "@/lib/media";
import { openerFor } from "@/lib/openers";
import ChangedOnDisk from "./ChangedOnDisk";
import RecoveredEdits from "./RecoveredEdits";
import ImageViewerPane from "./ImageViewerPane";
import PdfViewerPane from "./PdfViewerPane";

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

  return (
    <section
      aria-label={`${name}, in the split`}
      className="animate-fade-in flex min-w-0 flex-1 flex-col border-l border-[var(--sn-border)] print:hidden"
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
      <div
        ref={containerRef}
        onContextMenu={onContextMenu}
        className={isEditor ? "min-h-0 flex-1" : "hidden"}
      />
    </section>
  );
}
