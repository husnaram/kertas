import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Compartment, EditorState, Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { StreamLanguage, syntaxHighlighting, HighlightStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { basicSetup } from "@uiw/codemirror-extensions-basic-setup";
import { AlertCircle, CheckCircle2, Columns2, Download, RefreshCw } from "lucide-react";
import PdfViewerPane from "./PdfViewerPane";
import { MEDIA_FOLDER, encodeLinkTarget, isImagePath, relativePath, writeMedia } from "@/lib/media";
import { directoryOf } from "@/lib/markdown/sources";
import { draggedEntry } from "@/lib/dragSource";
import { report } from "@/lib/notices";

interface TypstPaneProps {
  path: string;
  rootPath: string | null;
  content: string;
  preferences: Extension;
  vimOwnedKeys?: string;
  compact?: boolean;
  onChange: (path: string, nextContent: string) => void;
}

interface TypstPdfOutput {
  pdf: number[];
  warnings: string[];
}

type TypstViewMode = "split" | "code" | "preview";

const COMPILE_DEBOUNCE_MS = 350;

const typstLanguage = StreamLanguage.define({
  startState: () => ({ inBlockComment: 0, inMath: false }),
  token(stream, state) {
    if (state.inBlockComment > 0) {
      while (!stream.eol()) {
        if (stream.match("/*")) state.inBlockComment++;
        else if (stream.match("*/")) {
          state.inBlockComment--;
          if (state.inBlockComment === 0) break;
        } else {
          stream.next();
        }
      }
      return "comment";
    }
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match("/*")) {
      state.inBlockComment = 1;
      return "comment";
    }
    if (stream.sol() && stream.match(/^\s*=+[^\n]*/)) {
      return "heading";
    }
    if (stream.match('"')) {
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === "\\") stream.next();
        else if (ch === '"') break;
      }
      return "string";
    }
    if (stream.match("$")) {
      state.inMath = !state.inMath;
      return "atom";
    }
    if (state.inMath) {
      stream.next();
      return "atom";
    }
    if (stream.match(/#[A-Za-z_][A-Za-z0-9_-]*/)) {
      return "keyword";
    }
    if (stream.match(/@[A-Za-z_][A-Za-z0-9_:-]*/)) {
      return "link";
    }
    if (stream.match(/<[A-Za-z_][A-Za-z0-9_:-]*>/)) {
      return "labelName";
    }
    if (stream.match(/\b\d+(?:\.\d+)?(?:pt|mm|cm|in|em|fr|%|deg|rad)?\b/)) {
      return "number";
    }
    stream.next();
    return null;
  },
});

const typstHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "700", color: "#93c5fd" },
  { tag: tags.keyword, color: "#c084fc" },
  { tag: tags.comment, color: "#71717a", fontStyle: "italic" },
  { tag: tags.string, color: "#86efac" },
  { tag: tags.number, color: "#fbbf24" },
  { tag: tags.atom, color: "#67e8f9" },
  { tag: tags.link, color: "#60a5fa" },
  { tag: tags.labelName, color: "#f472b6" },
]);

const typstTheme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "transparent" },
  ".cm-scroller": { overflow: "auto", fontFamily: "var(--nuza-code-font, ui-monospace, monospace)" },
  ".cm-content": { padding: "12px 16px", minHeight: "100%" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    borderRight: "1px solid var(--sn-border)",
    color: "rgb(113 113 122)",
  },
});

export default function TypstPane({
  path,
  rootPath,
  content,
  preferences,
  vimOwnedKeys,
  compact = false,
  onChange,
}: TypstPaneProps) {
  const [viewMode, setViewMode] = useState<TypstViewMode>(() => (compact ? "code" : "split"));
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [compiling, setCompiling] = useState(true);

  const editorHostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const prefCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const pathRef = useRef(path);
  const rootRef = useRef(rootPath);
  const latestSourceRef = useRef(content);
  const compileSeqRef = useRef(0);
  const syncingFromPropRef = useRef(false);

  useEffect(() => {
    onChangeRef.current = onChange;
    pathRef.current = path;
    rootRef.current = rootPath;
  }, [onChange, path, rootPath]);

  const compileNow = useCallback(async (targetPath: string, source: string) => {
    const seq = ++compileSeqRef.current;
    setCompiling(true);
    try {
      const result = await invoke<TypstPdfOutput>("compile_typst_pdf", {
        path: targetPath,
        source,
      });
      if (seq !== compileSeqRef.current) return;
      setPdfBytes(new Uint8Array(result.pdf));
      setWarnings(result.warnings);
      setCompileError(null);
    } catch (err) {
      if (seq !== compileSeqRef.current) return;
      setCompileError(typeof err === "string" ? err : String(err));
    } finally {
      if (seq === compileSeqRef.current) setCompiling(false);
    }
  }, []);

  // Mount / rebuild CodeMirror editor when active `.typ` file path changes.
  useEffect(() => {
    const host = editorHostRef.current;
    if (!host) return;

    latestSourceRef.current = content;
    const state = EditorState.create({
      doc: content,
      extensions: [
        basicSetup({
          lineNumbers: true,
          foldGutter: true,
          highlightActiveLine: true,
          highlightActiveLineGutter: true,
        }),
        keymap.of([indentWithTab]),
        typstLanguage,
        syntaxHighlighting(typstHighlight),
        typstTheme,
        prefCompartmentRef.current.of(preferences),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || syncingFromPropRef.current) return;
          const next = update.state.doc.toString();
          latestSourceRef.current = next;
          onChangeRef.current(pathRef.current, next);
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    void compileNow(path, content);

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reconfigure preferences (e.g., Vim mode / font size) without remounting editor.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: prefCompartmentRef.current.reconfigure(preferences) });
  }, [preferences]);

  // Keep editor in sync if disk reload / recovery updates `content` externally.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (content === currentDoc) return;
    syncingFromPropRef.current = true;
    view.dispatch({ changes: { from: 0, to: currentDoc.length, insert: content } });
    syncingFromPropRef.current = false;
    latestSourceRef.current = content;
  }, [content]);

  // Debounced live Typst -> PDF recompile on edits.
  useEffect(() => {
    const timer = setTimeout(() => {
      void compileNow(path, content);
    }, COMPILE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [path, content, compileNow]);

  const handleExportPdf = useCallback(async () => {
    try {
      const saved = await invoke<string | null>("export_typst_pdf", {
        sourcePath: path,
        source: latestSourceRef.current,
      });
      if (saved) report(`Exported PDF to ${saved.split(/[/\\]/).pop() ?? saved}`);
    } catch (err) {
      report("Couldn't export PDF", err);
    }
  }, [path]);

  async function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    const view = viewRef.current;
    if (!view) return;
    const baseDir = directoryOf(pathRef.current) || rootRef.current || "";
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;

    const dragged = draggedEntry();
    if (dragged && !dragged.isDirectory && isImagePath(dragged.path)) {
      event.preventDefault();
      const target = encodeLinkTarget(baseDir ? relativePath(baseDir, dragged.path) : dragged.path);
      view.dispatch({ changes: { from: pos, to: pos, insert: `#image("${target}")\n` } });
      return;
    }

    const files = Array.from(event.dataTransfer.files).filter(
      (f) => isImagePath(f.name) || f.type.startsWith("image/")
    );
    if (files.length > 0 && rootRef.current) {
      event.preventDefault();
      const mediaDir = `${rootRef.current}/${MEDIA_FOLDER}`;
      for (const file of files) {
        try {
          const saved = await writeMedia(mediaDir, file.name, file);
          const target = encodeLinkTarget(baseDir ? relativePath(baseDir, saved) : saved);
          view.dispatch({ changes: { from: pos, to: pos, insert: `#image("${target}")\n` } });
        } catch (err) {
          report(`Couldn't attach "${file.name}"`, err);
        }
      }
    }
  }

  const effectiveMode: TypstViewMode = useMemo(() => viewMode, [viewMode]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Typst Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--sn-border)] bg-[var(--sn-contrast-bg)]/45 px-2.5 text-xs">
        <div className="flex items-center gap-1.5 min-w-0">
          {compiling ? (
            <span className="inline-flex items-center gap-1 text-[var(--nuza-accent)]">
              <RefreshCw size={12} className="animate-spin" />
              Compiling…
            </span>
          ) : compileError ? (
            <span className="inline-flex items-center gap-1 text-red-400">
              <AlertCircle size={12} />
              Error
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <CheckCircle2 size={12} />
              PDF Ready
            </span>
          )}
          {warnings.length > 0 && !compileError && (
            <span className="truncate text-[11px] text-amber-300" title={warnings.join("\n")}>
              ({warnings.length} warning{warnings.length > 1 ? "s" : ""})
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <div className="inline-flex rounded border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] p-0.5 text-[11px]">
            {(
              [
                { id: "split", label: "Split", icon: <Columns2 size={11} /> },
                { id: "code", label: "Code" },
                { id: "preview", label: "PDF" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setViewMode(opt.id)}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors ${
                  effectiveMode === opt.id
                    ? "bg-[var(--sn-contrast-bg)] font-medium text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {"icon" in opt ? opt.icon : null}
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void handleExportPdf()}
            title="Export compiled PDF"
            className="sn-icon-btn px-2 py-0.5 text-[11px]"
          >
            <Download size={12} />
            <span className="hidden sm:inline">Export PDF</span>
          </button>
        </div>
      </div>

      {/* Split Code + Live PDF Preview */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row overflow-hidden">
        <div
          ref={editorHostRef}
          data-own-keys={vimOwnedKeys}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => void handleDrop(e)}
          className={
            effectiveMode === "preview"
              ? "hidden"
              : effectiveMode === "split"
                ? "min-h-0 flex-1 overflow-hidden border-b border-[var(--sn-border)] md:border-b-0 md:border-r"
                : "min-h-0 flex-1 overflow-hidden"
          }
        />

        {effectiveMode !== "code" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--sn-nav-bg)]/35">
            <PdfViewerPane
              path={path}
              rootPath={rootPath}
              pdfBytes={pdfBytes}
              compiling={compiling}
              compileError={compileError}
              compact
            />
          </div>
        )}
      </div>
    </div>
  );
}
