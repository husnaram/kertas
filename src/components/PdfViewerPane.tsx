import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronLeft, ChevronRight, Columns2, Copy, ExternalLink, ZoomIn, ZoomOut } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { encodeLinkTarget, fileNameOf, relativePath } from "@/lib/media";
import { copyText } from "@/lib/clipboard";
import { report } from "@/lib/notices";

interface PdfViewerPaneProps {
  path: string;
  rootPath: string | null;
  activeNoteDir?: string;
  compact?: boolean;
  onOpenToSide?: (path: string) => void;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 3;

let pdfRuntimePromise: Promise<typeof import("pdfjs-dist")> | null = null;

async function loadPdfJs() {
  if (!pdfRuntimePromise) {
    pdfRuntimePromise = Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ]).then(([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    });
  }
  return pdfRuntimePromise;
}

function PdfPageCanvas({
  doc,
  pageNumber,
  scale,
  onVisible,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  onVisible: (pageNumber: number) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [shouldRender, setShouldRender] = useState(pageNumber <= 2);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setShouldRender(true);
            if (entry.intersectionRatio >= 0.4) onVisible(pageNumber);
          }
        }
      },
      { rootMargin: "320px 0px", threshold: [0, 0.4] }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageNumber, onVisible]);

  useEffect(() => {
    if (!shouldRender) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    void doc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const viewport = page.getViewport({ scale });
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = page.render({ canvasContext: ctx, viewport });
        return renderTask.promise;
      })
      .catch(() => {
        // Cancelled or closed during unmount/zoom change.
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNumber, scale, shouldRender]);

  return (
    <div ref={hostRef} data-pdf-page={pageNumber} className="flex justify-center">
      <canvas ref={canvasRef} className="rounded bg-white shadow-md" />
    </div>
  );
}

/**
 * Lazy-loaded PDF.js viewer pane inside Column 3 or the split view. Reads
 * bytes through the vault-guarded `read_file_bytes` IPC command so strict CSP
 * (`script-src 'self'`, zero remote workers) holds across all platforms.
 */
export default function PdfViewerPane(props: PdfViewerPaneProps) {
  return <PdfViewerBody key={props.path} {...props} />;
}

function PdfViewerBody({
  path,
  rootPath,
  activeNoteDir,
  compact = false,
  onOpenToSide,
}: PdfViewerPaneProps) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1.15);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    let loadedDoc: PDFDocumentProxy | null = null;

    void (async () => {
      try {
        const [pdfjs, buffer] = await Promise.all([
          loadPdfJs(),
          invoke<ArrayBuffer>("read_file_bytes", { path }),
        ]);
        if (!active) return;

        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
        const pdf = await loadingTask.promise;
        if (!active) {
          void pdf.destroy();
          return;
        }
        loadedDoc = pdf;
        setDoc(pdf);
        setNumPages(pdf.numPages);
        setLoading(false);
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    })();

    return () => {
      active = false;
      if (loadedDoc) void loadedDoc.destroy();
    };
  }, [path]);

  const name = fileNameOf(path);

  function scrollToPage(target: number) {
    if (!numPages) return;
    const clamped = Math.min(numPages, Math.max(1, target));
    setCurrentPage(clamped);
    const el = scrollerRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${clamped}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function stepZoom(delta: number) {
    setScale((prev) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round((prev + delta) * 100) / 100)));
  }

  function copyMarkdownLink() {
    const baseDir = activeNoteDir || rootPath || "";
    const target = encodeLinkTarget(baseDir ? relativePath(baseDir, path) : name);
    void copyText(`[${name}](${target})`).catch((err) => report("Couldn't copy link", err));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--nuza-hairline)] px-3 text-xs text-zinc-400">
        {!compact && (
          <span className="truncate font-medium text-zinc-200" title={path}>
            {name}
          </span>
        )}
        {numPages > 0 && (
          <div className="flex shrink-0 items-center gap-1 pl-1">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => scrollToPage(currentPage - 1)}
              title="Previous page"
              className="cursor-pointer rounded p-0.5 text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100 disabled:cursor-default disabled:opacity-35"
            >
              <ChevronLeft size={13} />
            </button>
            <span className="tabular-nums text-[11px] text-zinc-300">
              {currentPage} / {numPages}
            </span>
            <button
              type="button"
              disabled={currentPage >= numPages}
              onClick={() => scrollToPage(currentPage + 1)}
              title="Next page"
              className="cursor-pointer rounded p-0.5 text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100 disabled:cursor-default disabled:opacity-35"
            >
              <ChevronRight size={13} />
            </button>
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => stepZoom(-0.15)}
            title="Zoom out"
            className="cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
          >
            <ZoomOut size={13} />
          </button>
          <span className="min-w-[3ch] text-center text-[11px] tabular-nums text-zinc-300">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => stepZoom(0.15)}
            title="Zoom in"
            className="cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
          >
            <ZoomIn size={13} />
          </button>
          <span className="mx-0.5 h-3.5 w-px bg-[var(--nuza-hairline)]" />
          <button
            type="button"
            onClick={copyMarkdownLink}
            title="Copy Markdown PDF link"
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
              void invoke("open_with_system", { path }).catch((err) =>
                report("Couldn't open PDF in system app", err)
              )
            }
            title="Open in OS PDF app"
            className="cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
          >
            <ExternalLink size={13} />
          </button>
        </div>
      </div>

      <div
        ref={scrollerRef}
        onWheel={(event) => {
          if (!(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          stepZoom(event.deltaY < 0 ? 0.1 : -0.1);
        }}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-6"
      >
        {loading && <p className="m-auto text-sm text-zinc-500">Loading PDF…</p>}
        {error && <p className="m-auto text-sm text-red-400">Couldn't render PDF: {error}</p>}
        {doc &&
          Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNumber) => (
            <PdfPageCanvas
              key={`${path}:${pageNumber}`}
              doc={doc}
              pageNumber={pageNumber}
              scale={scale}
              onVisible={setCurrentPage}
            />
          ))}
      </div>
    </div>
  );
}
