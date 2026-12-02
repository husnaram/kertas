import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  Maximize2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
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
  /** In-memory PDF bytes (used for live Typst preview without reading from disk). */
  pdfBytes?: Uint8Array | null;
  compiling?: boolean;
  compileError?: string | null;
  onExportPdf?: () => void;
}

const MIN_SCALE = 0.4;
const MAX_SCALE = 3;
const MAX_FIT_SCALE = 2;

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
  fitToWidth,
  onVisible,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  fitToWidth: boolean;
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
        canvas.style.maxWidth = fitToWidth ? "100%" : "none";
        canvas.style.height = "auto";
        canvas.style.aspectRatio = `${viewport.width} / ${viewport.height}`;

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
  }, [doc, pageNumber, scale, fitToWidth, shouldRender]);

  return (
    <div ref={hostRef} data-pdf-page={pageNumber} className="flex w-full justify-center">
      <canvas ref={canvasRef} className="rounded bg-white shadow-md" />
    </div>
  );
}

/**
 * Lazy-loaded PDF.js viewer pane inside Column 3, split view, or live Typst
 * preview. Reads bytes either from `pdfBytes` in memory or via the
 * vault-guarded `read_file_bytes` IPC command.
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
  pdfBytes,
  compiling = false,
  compileError = null,
  onExportPdf,
}: PdfViewerPaneProps) {
  const isLivePreview = pdfBytes !== undefined;
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [pageNaturalWidth, setPageNaturalWidth] = useState(0);
  const [availableWidth, setAvailableWidth] = useState(0);
  const [loading, setLoading] = useState(!isLivePreview);
  const [error, setError] = useState<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || typeof ResizeObserver === "undefined") return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const measure = () => {
      const style = getComputedStyle(scroller);
      const horizontalPad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const inner = Math.max(
        200,
        Math.floor(scroller.clientWidth - (Number.isFinite(horizontalPad) ? horizontalPad : 0))
      );
      setAvailableWidth((prev) => (prev === inner ? prev : inner));
    };

    measure();
    const observer = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(measure, 90);
    });
    observer.observe(scroller);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (isLivePreview && !pdfBytes) {
      return;
    }

    let active = true;
    let loadedDoc: PDFDocumentProxy | null = null;
    const prevScrollTop = scrollerRef.current?.scrollTop ?? 0;

    void (async () => {
      try {
        const [pdfjs, rawBytes] = isLivePreview
          ? [await loadPdfJs(), new Uint8Array(pdfBytes!)]
          : await Promise.all([
              loadPdfJs(),
              invoke<ArrayBuffer>("read_file_bytes", { path }).then((buf) => new Uint8Array(buf)),
            ]);
        if (!active) return;

        const loadingTask = pdfjs.getDocument({ data: rawBytes });
        const pdf = await loadingTask.promise;
        if (!active) {
          void pdf.destroy();
          return;
        }
        loadedDoc = pdf;
        const firstPage = await pdf.getPage(1);
        if (!active) {
          void pdf.destroy();
          return;
        }
        setPageNaturalWidth(firstPage.getViewport({ scale: 1 }).width);
        setDoc((prev) => {
          if (prev && prev !== pdf) void prev.destroy();
          return pdf;
        });
        setNumPages(pdf.numPages);
        setCurrentPage((prev) => Math.min(pdf.numPages, Math.max(1, prev)));
        setError(null);
        setLoading(false);
        if (isLivePreview && prevScrollTop > 0) {
          requestAnimationFrame(() => {
            if (scrollerRef.current) scrollerRef.current.scrollTop = prevScrollTop;
          });
        }
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    })();

    return () => {
      active = false;
      if (loadedDoc && isLivePreview === false) void loadedDoc.destroy();
    };
  }, [path, isLivePreview, pdfBytes]);

  useEffect(() => {
    return () => {
      setDoc((prev) => {
        if (prev) void prev.destroy();
        return null;
      });
    };
  }, []);

  const name = fileNameOf(path);
  const fitScale =
    availableWidth > 0 && pageNaturalWidth > 0
      ? Math.min(
          MAX_FIT_SCALE,
          Math.max(MIN_SCALE, Math.round((availableWidth / pageNaturalWidth) * 100) / 100)
        )
      : 1.15;
  const effectiveScale = zoom === "fit" ? fitScale : zoom;

  function scrollToPage(target: number) {
    if (!numPages) return;
    const clamped = Math.min(numPages, Math.max(1, target));
    setCurrentPage(clamped);
    const el = scrollerRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${clamped}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function stepZoom(delta: number) {
    setZoom((prev) => {
      const current = prev === "fit" ? fitScale : prev;
      return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round((current + delta) * 100) / 100));
    });
  }

  function copyMarkdownLink() {
    const baseDir = activeNoteDir || rootPath || "";
    const target = encodeLinkTarget(baseDir ? relativePath(baseDir, path) : name);
    void copyText(`[${name}](${target})`).catch((err) => report("Couldn't copy link", err));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--sn-border)] bg-[var(--sn-contrast-bg)]/40 px-2.5 sm:px-3 text-xs text-zinc-400">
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
              className="sn-icon-btn p-0.5"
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
              className="sn-icon-btn p-0.5"
            >
              <ChevronRight size={13} />
            </button>
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button type="button" onClick={() => stepZoom(-0.15)} title="Zoom out" className="sn-icon-btn p-1">
            <ZoomOut size={13} />
          </button>
          <button
            type="button"
            onClick={() => setZoom("fit")}
            title="Fit to pane width"
            className={`sn-icon-btn min-w-[3ch] px-1.5 py-0.5 text-[11px] tabular-nums ${
              zoom === "fit" ? "font-medium text-[var(--nuza-accent)]" : "text-zinc-300"
            }`}
          >
            {zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}
          </button>
          <button type="button" onClick={() => stepZoom(0.15)} title="Zoom in" className="sn-icon-btn p-1">
            <ZoomIn size={13} />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => (z === "fit" ? 1 : "fit"))}
            title={zoom === "fit" ? "Actual size (100%)" : "Fit to pane width"}
            className="sn-icon-btn p-1"
          >
            <Maximize2 size={13} />
          </button>

          {onExportPdf && (
            <>
              <span className="mx-0.5 h-3.5 w-px bg-[var(--sn-border)]" />
              <button
                type="button"
                onClick={onExportPdf}
                title="Export PDF"
                className="sn-icon-btn px-1.5 py-0.5 text-[11px]"
              >
                <Download size={12} />
                <span className="hidden sm:inline">Export PDF</span>
              </button>
            </>
          )}

          {!isLivePreview && (
            <>
              <span className="mx-0.5 h-3.5 w-px bg-[var(--sn-border)]" />
              <button
                type="button"
                onClick={copyMarkdownLink}
                title="Copy Markdown PDF link"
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
                onClick={() =>
                  void invoke("open_with_system", { path }).catch((err) =>
                    report("Couldn't open PDF in system app", err)
                  )
                }
                title="Open in OS PDF app"
                className="sn-icon-btn p-1"
              >
                <ExternalLink size={13} />
              </button>
            </>
          )}
        </div>
      </div>

      {compileError && (
        <div className="shrink-0 border-b border-red-500/35 bg-red-950/45 px-3 py-2 font-mono text-[11px] whitespace-pre-wrap text-red-200">
          {compileError}
        </div>
      )}

      <div
        ref={scrollerRef}
        onWheel={(event) => {
          if (!(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          stepZoom(event.deltaY < 0 ? 0.1 : -0.1);
        }}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-3 sm:p-6"
      >
        {(loading || (isLivePreview && compiling && !doc && !compileError)) && (
          <p className="m-auto text-sm text-zinc-500">{isLivePreview ? "Compiling PDF…" : "Loading PDF…"}</p>
        )}
        {error && <p className="m-auto text-sm text-red-400">Couldn't render PDF: {error}</p>}
        {doc &&
          Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNumber) => (
            <PdfPageCanvas
              key={`${path}:${pageNumber}`}
              doc={doc}
              pageNumber={pageNumber}
              scale={effectiveScale}
              fitToWidth={zoom === "fit"}
              onVisible={setCurrentPage}
            />
          ))}
      </div>
    </div>
  );
}
