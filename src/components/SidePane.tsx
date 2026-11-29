import { Ref } from "react";
import { X } from "lucide-react";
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
  isDirty: boolean;
  hasConflict: boolean;
  /** The note's file has gone from disk. */
  isMissing: boolean;
  hasRecovered: boolean;
  /** CodeMirror mounts itself in here, as in the main pane. */
  containerRef: Ref<HTMLDivElement>;
  onContextMenu: (event: React.MouseEvent) => void;
  onClose: () => void;
  onReload: () => void;
  onKeepMine: () => void;
  /** Close a note whose file has gone, without writing it anywhere. */
  onDiscardMissing: () => void;
  onRestore: () => void;
  onDiscard: () => void;
}

/**
 * The second pane, beside the first: a note, image, or PDF named across the
 * top. Closing it returns full width to the main Column 3 pane.
 */
export default function SidePane({
  path,
  rootPath,
  activeNoteDir,
  isDirty,
  hasConflict,
  isMissing,
  hasRecovered,
  containerRef,
  onContextMenu,
  onClose,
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
      className="animate-fade-in flex min-w-0 flex-1 flex-col border-l border-[var(--nuza-hairline)] print:hidden"
    >
      <header className="flex h-8 shrink-0 items-center gap-2 px-4 text-xs text-zinc-500">
        <span className="truncate text-zinc-300" title={path}>
          {name}
        </span>
        {isEditor && isDirty && (
          <span
            aria-label="Unsaved changes"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--nuza-accent)]"
          />
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close ${name}`}
          title="Close the split"
          className="ml-auto flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </header>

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
