import { useState } from "react";
import { Copy, ExternalLink, Columns2, Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { encodeLinkTarget, fileNameOf, relativePath } from "@/lib/media";
import { mediaSource } from "@/lib/markdown/sources";
import { copyText } from "@/lib/clipboard";
import { report } from "@/lib/notices";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { revealLabel } from "@/lib/platform";

interface ImageViewerPaneProps {
  path: string;
  rootPath: string | null;
  activeNoteDir?: string;
  compact?: boolean;
  onOpenToSide?: (path: string) => void;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;

/**
 * Displays an image file inside Column 3 or the split pane with zoom controls,
 * Fit-to-pane mode, markdown link copy, and reveal in OS file manager.
 */
export default function ImageViewerPane(props: ImageViewerPaneProps) {
  return <ImageViewerBody key={props.path} {...props} />;
}

function ImageViewerBody({
  path,
  rootPath,
  activeNoteDir,
  compact = false,
  onOpenToSide,
}: ImageViewerPaneProps) {
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);

  const name = fileNameOf(path);
  const src = mediaSource(path);

  function stepZoom(delta: number) {
    setZoom((prev) => {
      const current = prev === "fit" ? 1 : prev;
      return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round((current + delta) * 100) / 100));
    });
  }

  function copyMarkdownLink() {
    const baseDir = activeNoteDir || rootPath || "";
    const target = encodeLinkTarget(baseDir ? relativePath(baseDir, path) : name);
    void copyText(`![${name}](${target})`).catch((error) => report("Couldn't copy link", error));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--nuza-hairline)] px-3 text-xs text-zinc-400">
        {!compact && (
          <span className="truncate font-medium text-zinc-200" title={path}>
            {name}
          </span>
        )}
        {naturalSize && (
          <span className="shrink-0 tabular-nums text-[11px] text-zinc-500">
            {naturalSize.w} × {naturalSize.h}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => stepZoom(-0.25)}
            title="Zoom out"
            className="cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
          >
            <ZoomOut size={13} />
          </button>
          <button
            type="button"
            onClick={() => setZoom("fit")}
            title="Fit to pane"
            className={`cursor-pointer rounded px-1.5 py-0.5 text-[11px] tabular-nums transition-colors hover:bg-zinc-800/70 ${
              zoom === "fit" ? "text-[var(--nuza-accent)]" : "text-zinc-300"
            }`}
          >
            {zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}
          </button>
          <button
            type="button"
            onClick={() => stepZoom(0.25)}
            title="Zoom in"
            className="cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
          >
            <ZoomIn size={13} />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => (z === "fit" ? 1 : "fit"))}
            title={zoom === "fit" ? "Actual size (100%)" : "Fit to pane"}
            className="cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
          >
            <Maximize2 size={13} />
          </button>
          <span className="mx-0.5 h-3.5 w-px bg-[var(--nuza-hairline)]" />
          <button
            type="button"
            onClick={copyMarkdownLink}
            title="Copy Markdown image link"
            className="flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
          >
            <Copy size={12} />
            <span className="hidden sm:inline">Copy Link</span>
          </button>
          {onOpenToSide && (
            <button
              type="button"
              onClick={() => onOpenToSide(path)}
              title="Open to the side"
              className="cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
            >
              <Columns2 size={13} />
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              void revealItemInDir(path).catch((error) => report("Couldn't show file", error))
            }
            title={revealLabel()}
            className="cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
          >
            <ExternalLink size={13} />
          </button>
        </div>
      </div>

      <div
        onWheel={(event) => {
          if (!(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          stepZoom(event.deltaY < 0 ? 0.15 : -0.15);
        }}
        className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6"
      >
        {failed ? (
          <p className="text-sm text-zinc-500">Could not load "{name}".</p>
        ) : (
          <img
            src={src}
            alt={name}
            onLoad={(event) =>
              setNaturalSize({
                w: event.currentTarget.naturalWidth,
                h: event.currentTarget.naturalHeight,
              })
            }
            onError={() => setFailed(true)}
            style={
              zoom === "fit"
                ? undefined
                : naturalSize
                  ? { width: naturalSize.w * zoom, height: naturalSize.h * zoom }
                  : { transform: `scale(${zoom})` }
            }
            className={
              zoom === "fit"
                ? "max-h-full max-w-full rounded object-contain shadow-sm"
                : "max-w-none rounded shadow-sm"
            }
          />
        )}
      </div>
    </div>
  );
}
