import { useState } from "react";
import { Copy, ExternalLink, Columns2, Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { encodeLinkTarget, fileNameOf, relativePath } from "@/lib/media";
import { mediaSource, vaultImageBlobUrl } from "@/lib/markdown/sources";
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
  const [src, setSrc] = useState<string>(() => mediaSource(path));
  const [blobTried, setBlobTried] = useState(false);
  const [failed, setFailed] = useState(false);

  const name = fileNameOf(path);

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
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--sn-border)] bg-[var(--sn-contrast-bg)]/40 px-2.5 sm:px-3 text-xs text-zinc-400">
        {!compact && (
          <span className="truncate font-medium text-zinc-200" title={path}>
            {name}
          </span>
        )}
        {naturalSize && (
          <span className="hidden sm:inline shrink-0 tabular-nums text-[11px] text-zinc-500">
            {naturalSize.w} × {naturalSize.h}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button type="button" onClick={() => stepZoom(-0.25)} title="Zoom out" className="sn-icon-btn p-1">
            <ZoomOut size={13} />
          </button>
          <button
            type="button"
            onClick={() => setZoom("fit")}
            title="Fit to pane"
            className={`sn-icon-btn px-1.5 py-0.5 text-[11px] tabular-nums ${
              zoom === "fit" ? "font-medium text-[var(--nuza-accent)]" : ""
            }`}
          >
            {zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}
          </button>
          <button type="button" onClick={() => stepZoom(0.25)} title="Zoom in" className="sn-icon-btn p-1">
            <ZoomIn size={13} />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => (z === "fit" ? 1 : "fit"))}
            title={zoom === "fit" ? "Actual size (100%)" : "Fit to pane"}
            className="sn-icon-btn p-1"
          >
            <Maximize2 size={13} />
          </button>
          <span className="mx-0.5 h-3.5 w-px bg-[var(--sn-border)]" />
          <button
            type="button"
            onClick={copyMarkdownLink}
            title="Copy Markdown image link"
            className="sn-icon-btn px-1.5 py-0.5 text-[11px]"
          >
            <Copy size={12} />
            <span className="hidden sm:inline">Copy Link</span>
          </button>
          {onOpenToSide && (
            <button
              type="button"
              onClick={() => onOpenToSide(path)}
              title="Open to the side"
              className="sn-icon-btn p-1"
            >
              <Columns2 size={13} />
            </button>
          )}
          <button
            type="button"
            onClick={() => void revealItemInDir(path).catch((error) => report("Couldn't show file", error))}
            title={revealLabel()}
            className="sn-icon-btn p-1"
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
        className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-3 sm:p-6"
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
            onError={() => {
              if (!blobTried) {
                setBlobTried(true);
                void vaultImageBlobUrl(path).then((blobUrl) => {
                  if (blobUrl) setSrc(blobUrl);
                  else setFailed(true);
                });
              } else {
                setFailed(true);
              }
            }}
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
