import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Minus, Plus, Redo2, Table2, Undo2, Upload } from "lucide-react";
import {
  CellCoord,
  CellRange,
  DEFAULT_COL_WIDTH,
  MAX_COL_WIDTH,
  MIN_COL_WIDTH,
  MIN_GRID_COLS,
  MIN_GRID_ROWS,
  SelectionCopyPayload,
  SheetDocument,
  applyFormulaAutocomplete,
  applyFormulaReference,
  autoFitColumns,
  buildSelectionCopyPayload,
  clearCellRange,
  colIndexToLabel,
  evaluateSheet,
  formatCellRef,
  formatRangeRef,
  formulaAutocompleteContext,
  isCellInRange,
  isCsvPath,
  isFormulaDraft,
  isRangeFormattedIdr,
  isSingleCellRange,
  normalizeRange,
  normalizeFormulaOnCommit,
  parseCellRef,
  parseCsv,
  parseSheet,
  pasteMatrixIntoRange,
  serializeCsv,
  serializeSheet,
  sheetToGridStrings,
  shiftSheetAxis,
  toggleCellRangeIdrFormat,
} from "@/lib/spreadsheet";
import { fileNameOf } from "@/lib/media";
import { report } from "@/lib/notices";

interface SpreadsheetPaneProps {
  path: string;
  content: string;
  onChange: (path: string, nextContent: string) => void;
  onSelectionChange?: (range: CellRange) => void;
  compact?: boolean;
}

const MAX_UNDO = 40;

export default function SpreadsheetPane(props: SpreadsheetPaneProps) {
  return <SpreadsheetBody key={props.path} {...props} />;
}

function SpreadsheetBody({
  path,
  content,
  onChange,
  onSelectionChange,
  compact = false,
}: SpreadsheetPaneProps) {
  const csvMode = isCsvPath(path);
  const parsed = useMemo(() => parseSheet(content, csvMode), [content, csvMode]);
  const doc = parsed.doc;

  const [anchor, setAnchor] = useState<CellCoord>({ col: 0, row: 0 });
  const [focus, setFocus] = useState<CellCoord>({ col: 0, row: 0 });
  const [editing, setEditing] = useState<{ col: number; row: number; draft: string } | null>(null);
  const [caretPos, setCaretPos] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const [acIndex, setAcIndex] = useState(0);
  const [acDismissed, setAcDismissed] = useState(false);
  const [formulaPickRange, setFormulaPickRange] = useState<CellRange | null>(null);
  const [undoStack, setUndoStack] = useState<SheetDocument[]>([]);
  const [redoStack, setRedoStack] = useState<SheetDocument[]>([]);
  const [csvColumns, setCsvColumns] = useState<Record<number, number>>({});

  const gridRef = useRef<HTMLDivElement>(null);
  const cellInputRef = useRef<HTMLInputElement>(null);
  const formulaInputRef = useRef<HTMLInputElement>(null);
  const csvFileInputRef = useRef<HTMLInputElement>(null);
  const measureCanvasRef = useRef<CanvasRenderingContext2D | null>(null);
  const lastCopiedRef = useRef<SelectionCopyPayload | null>(null);
  const activeInputTargetRef = useRef<"cell" | "formula">("cell");
  const formulaPickRef = useRef<{
    anchor: CellCoord;
    replaceStart: number;
    replaceEnd: number;
    draftAfterPick: string;
  } | null>(null);
  const dragModeRef = useRef<
    "none" | "cells" | "cols" | "rows" | "formula-cells" | "formula-cols" | "formula-rows"
  >("none");

  useEffect(() => {
    const endDrag = () => {
      dragModeRef.current = "none";
    };
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("mouseup", endDrag);
    return () => {
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("mouseup", endDrag);
    };
  }, []);

  useEffect(() => {
    if (editing) {
      cellInputRef.current?.focus();
    }
  }, [editing?.col, editing?.row]); // eslint-disable-line react-hooks/exhaustive-deps

  const evaluated = useMemo(() => evaluateSheet(doc), [doc]);

  const { rowsCount, colsCount } = useMemo(() => {
    let maxR = doc.rowCount ?? MIN_GRID_ROWS;
    let maxC = doc.colCount ?? MIN_GRID_COLS;
    for (const key of Object.keys(doc.cells)) {
      const pos = parseCellRef(key);
      if (!pos) continue;
      if (pos.row + 3 > maxR) maxR = pos.row + 3;
      if (pos.col + 2 > maxC) maxC = pos.col + 2;
    }
    return { rowsCount: Math.max(MIN_GRID_ROWS, maxR), colsCount: Math.max(MIN_GRID_COLS, maxC) };
  }, [doc]);

  const commitDoc = useCallback(
    (next: SheetDocument, recordUndo = true) => {
      if (recordUndo) {
        setUndoStack((prev) => [...prev.slice(-(MAX_UNDO - 1)), doc]);
        setRedoStack([]);
      }
      onChange(path, serializeSheet(next, csvMode));
    },
    [doc, path, csvMode, onChange]
  );

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s, doc]);
    onChange(path, serializeSheet(prev, csvMode));
  }, [undoStack, doc, path, csvMode, onChange]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, doc]);
    onChange(path, serializeSheet(next, csvMode));
  }, [redoStack, doc, path, csvMode, onChange]);

  const setCellRaw = useCallback(
    (col: number, row: number, raw: string) => {
      const ref = formatCellRef(col, row);
      if ((doc.cells[ref] ?? "") === raw) return;
      const nextCells = { ...doc.cells };
      let nextFormats = doc.formats;
      if (raw === "") {
        delete nextCells[ref];
        if (nextFormats && ref in nextFormats) {
          nextFormats = { ...nextFormats };
          delete nextFormats[ref];
          if (Object.keys(nextFormats).length === 0) nextFormats = undefined;
        }
      } else {
        nextCells[ref] = raw;
      }
      commitDoc({
        ...doc,
        cells: nextCells,
        ...(nextFormats ? { formats: nextFormats } : { formats: undefined }),
      });
    },
    [doc, commitDoc]
  );

  const selectSingle = useCallback(
    (col: number, row: number) => {
      const clamped = {
        col: Math.min(colsCount - 1, Math.max(0, col)),
        row: Math.min(rowsCount - 1, Math.max(0, row)),
      };
      setAnchor(clamped);
      setFocus(clamped);
    },
    [colsCount, rowsCount]
  );

  const moveSelection = useCallback(
    (dCol: number, dRow: number, extend = false) => {
      if (extend) {
        setFocus((prev) => ({
          col: Math.min(colsCount - 1, Math.max(0, prev.col + dCol)),
          row: Math.min(rowsCount - 1, Math.max(0, prev.row + dRow)),
        }));
      } else {
        const next = {
          col: Math.min(colsCount - 1, Math.max(0, anchor.col + dCol)),
          row: Math.min(rowsCount - 1, Math.max(0, anchor.row + dRow)),
        };
        setAnchor(next);
        setFocus(next);
      }
    },
    [anchor.col, anchor.row, colsCount, rowsCount]
  );

  const startEditing = useCallback(
    (col: number, row: number, initialDraft?: string, target: "cell" | "formula" = "cell") => {
      const ref = formatCellRef(col, row);
      const draft = initialDraft ?? doc.cells[ref] ?? "";
      setAnchor({ col, row });
      setFocus({ col, row });
      setEditing({ col, row, draft });
      activeInputTargetRef.current = target;
      setCaretPos({ start: draft.length, end: draft.length });
      setAcIndex(0);
      setAcDismissed(false);
      formulaPickRef.current = null;
      setFormulaPickRange(null);
    },
    [doc.cells]
  );

  const finishEditing = useCallback(
    (dCol = 0, dRow = 0, save = true) => {
      if (!editing) return;
      if (save) {
        setCellRaw(editing.col, editing.row, normalizeFormulaOnCommit(editing.draft));
      }
      setEditing(null);
      setAcDismissed(false);
      formulaPickRef.current = null;
      setFormulaPickRange(null);
      if (dCol !== 0 || dRow !== 0) {
        selectSingle(editing.col + dCol, editing.row + dRow);
      }
      requestAnimationFrame(() => gridRef.current?.focus());
    },
    [editing, setCellRaw, selectSingle]
  );

  const isFormulaEditing = !!editing && isFormulaDraft(editing.draft);
  const rawAutocomplete =
    editing && !acDismissed ? formulaAutocompleteContext(editing.draft, caretPos.start) : null;
  const activeAcIndex =
    rawAutocomplete && rawAutocomplete.items.length > 0
      ? Math.min(acIndex, rawAutocomplete.items.length - 1)
      : 0;

  const getActiveInput = useCallback(
    () =>
      activeInputTargetRef.current === "formula"
        ? (formulaInputRef.current ?? cellInputRef.current)
        : (cellInputRef.current ?? formulaInputRef.current),
    []
  );

  const updateDraft = useCallback(
    (col: number, row: number, val: string, start: number, end: number, target: "cell" | "formula") => {
      activeInputTargetRef.current = target;
      setEditing({ col, row, draft: val });
      setCaretPos({ start, end });
      setAcIndex(0);
      setAcDismissed(false);
    },
    []
  );

  const acceptFormulaSuggestion = useCallback(
    (formulaName: string) => {
      if (!editing || !rawAutocomplete) return;
      const { nextDraft, nextCaret } = applyFormulaAutocomplete(
        editing.draft,
        rawAutocomplete.replaceStart,
        rawAutocomplete.replaceEnd,
        formulaName
      );
      setEditing({ ...editing, draft: nextDraft });
      setCaretPos({ start: nextCaret, end: nextCaret });
      setAcIndex(0);
      setAcDismissed(false);
      formulaPickRef.current = null;
      const input = getActiveInput();
      requestAnimationFrame(() => {
        input?.focus();
        input?.setSelectionRange(nextCaret, nextCaret);
      });
    },
    [editing, rawAutocomplete, getActiveInput]
  );

  const pickFormulaCells = useCallback(
    (anchorCoord: CellCoord, focusCoord: CellCoord, extendExisting: boolean) => {
      if (!editing || !isFormulaDraft(editing.draft)) return;
      const range = normalizeRange(anchorCoord, focusCoord);
      const refText = formatRangeRef(range);
      const input = getActiveInput();
      const prevPick = formulaPickRef.current;
      const canReplacePrevPick =
        !!prevPick &&
        editing.draft === prevPick.draftAfterPick &&
        caretPos.start === prevPick.replaceEnd &&
        caretPos.end === prevPick.replaceEnd;

      let start: number;
      let end: number;
      if ((extendExisting && prevPick) || canReplacePrevPick) {
        start = prevPick!.replaceStart;
        end = prevPick!.replaceEnd;
      } else {
        start = input?.selectionStart ?? caretPos.start ?? editing.draft.length;
        end = input?.selectionEnd ?? caretPos.end ?? start;
      }

      const { nextDraft, nextStart, nextEnd } = applyFormulaReference(editing.draft, start, end, refText);
      formulaPickRef.current = {
        anchor: anchorCoord,
        replaceStart: nextStart,
        replaceEnd: nextEnd,
        draftAfterPick: nextDraft,
      };
      setFormulaPickRange(range);
      setEditing({ ...editing, draft: nextDraft });
      setCaretPos({ start: nextEnd, end: nextEnd });
      setAcDismissed(false);
      requestAnimationFrame(() => {
        input?.focus();
        input?.setSelectionRange(nextEnd, nextEnd);
      });
    },
    [editing, caretPos.start, caretPos.end, getActiveInput]
  );

  const handleEditKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>, source: "cell" | "formula") => {
      if (rawAutocomplete && rawAutocomplete.items.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setAcIndex((prev) => (prev + 1) % rawAutocomplete.items.length);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setAcIndex((prev) => (prev - 1 + rawAutocomplete.items.length) % rawAutocomplete.items.length);
          return;
        }
        if (e.key === "Tab" || e.key === "Enter") {
          e.preventDefault();
          acceptFormulaSuggestion(rawAutocomplete.items[activeAcIndex].name);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setAcDismissed(true);
          return;
        }
      }

      if (e.key === "Enter") {
        e.preventDefault();
        finishEditing(0, source === "cell" && e.shiftKey ? -1 : 1, true);
      } else if (e.key === "Tab" && source === "cell") {
        e.preventDefault();
        finishEditing(e.shiftKey ? -1 : 1, 0, true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finishEditing(0, 0, false);
      }
    },
    [rawAutocomplete, activeAcIndex, acceptFormulaSuggestion, finishEditing]
  );

  const selectionRange = useMemo(() => normalizeRange(anchor, focus), [anchor, focus]);

  useEffect(() => {
    onSelectionChange?.(selectionRange);
  }, [selectionRange, onSelectionChange]);

  const selectionRefLabel = useMemo(() => formatRangeRef(selectionRange), [selectionRange]);
  const activeRef = formatCellRef(anchor.col, anchor.row);
  const activeRaw = doc.cells[activeRef] ?? "";
  const selectionIsIdr = useMemo(
    () => !csvMode && isRangeFormattedIdr(doc, selectionRange),
    [csvMode, doc, selectionRange]
  );

  const measureCellTextWidth = useCallback((text: string, style: { isMono: boolean; isHeader: boolean }) => {
    const fallback = text.length * (style.isHeader ? 7.2 : style.isMono ? 7.6 : 7.1);
    if (typeof document === "undefined") return fallback;
    if (!measureCanvasRef.current) {
      const canvas = document.createElement("canvas");
      measureCanvasRef.current = canvas.getContext("2d");
    }
    const ctx = measureCanvasRef.current;
    if (!ctx) return fallback;
    const rootStyle = gridRef.current ? getComputedStyle(gridRef.current) : null;
    const uiFont = rootStyle?.fontFamily || "Inter, system-ui, sans-serif";
    const monoFont = rootStyle
      ? rootStyle.getPropertyValue("--nuza-code-font").trim() || "ui-monospace, monospace"
      : "ui-monospace, monospace";
    ctx.font = style.isHeader
      ? `500 11px ${uiFont}`
      : style.isMono
        ? `400 12px ${monoFont}`
        : `400 12px ${uiFont}`;
    const width = ctx.measureText(text).width;
    return width > 0 ? width : fallback;
  }, []);

  function startResizeColumn(colIdx: number, startX: number) {
    const startWidth = csvMode
      ? (csvColumns[colIdx] ?? doc.columns[colIdx] ?? DEFAULT_COL_WIDTH)
      : (doc.columns[colIdx] ?? DEFAULT_COL_WIDTH);
    const startDoc = doc;
    let didDrag = false;
    let latestWidth = startWidth;

    const onMove = (ev: PointerEvent) => {
      if (!didDrag && Math.abs(ev.clientX - startX) < 2) return;
      didDrag = true;
      latestWidth = Math.min(
        MAX_COL_WIDTH,
        Math.max(MIN_COL_WIDTH, Math.round(startWidth + ev.clientX - startX))
      );
      if (csvMode) {
        setCsvColumns((prev) => ({ ...prev, [colIdx]: latestWidth }));
      } else {
        const nextDoc: SheetDocument = {
          ...startDoc,
          columns: { ...startDoc.columns, [colIdx]: latestWidth },
        };
        onChange(path, serializeSheet(nextDoc, csvMode));
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (didDrag && !csvMode && latestWidth !== startWidth) {
        setUndoStack((prev) => [...prev.slice(-(MAX_UNDO - 1)), startDoc]);
        setRedoStack([]);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function autoFitColumn(colIdx: number) {
    const isMultiColSelected =
      selectionRange.startRow === 0 &&
      selectionRange.endRow >= rowsCount - 1 &&
      selectionRange.endCol > selectionRange.startCol &&
      colIdx >= selectionRange.startCol &&
      colIdx <= selectionRange.endCol;
    const targetCols = isMultiColSelected
      ? Array.from(
          { length: selectionRange.endCol - selectionRange.startCol + 1 },
          (_, idx) => selectionRange.startCol + idx
        )
      : [colIdx];

    if (csvMode) {
      const baseDoc: SheetDocument = { ...doc, columns: { ...doc.columns, ...csvColumns } };
      const fitted = autoFitColumns(baseDoc, evaluated, targetCols, measureCellTextWidth);
      if (fitted.changed) setCsvColumns(fitted.doc.columns);
      return;
    }

    const fitted = autoFitColumns(doc, evaluated, targetCols, measureCellTextWidth);
    if (fitted.changed) commitDoc(fitted.doc);
  }

  function handleToggleIdrFormat() {
    if (csvMode) return;
    let baseDoc = doc;
    if (editing) {
      const normalizedDraft = normalizeFormulaOnCommit(editing.draft);
      const editRef = formatCellRef(editing.col, editing.row);
      if ((doc.cells[editRef] ?? "") !== normalizedDraft) {
        const nextCells = { ...doc.cells };
        if (normalizedDraft === "") delete nextCells[editRef];
        else nextCells[editRef] = normalizedDraft;
        baseDoc = { ...doc, cells: nextCells };
      }
      setEditing(null);
      setAcDismissed(false);
      formulaPickRef.current = null;
      setFormulaPickRange(null);
    }
    const targetRange =
      editing && isSingleCellRange(selectionRange)
        ? normalizeRange({ col: editing.col, row: editing.row }, { col: editing.col, row: editing.row })
        : selectionRange;
    commitDoc(toggleCellRangeIdrFormat(baseDoc, targetRange));
    requestAnimationFrame(() => gridRef.current?.focus());
  }

  function exportCsvDownload() {
    const csvText = serializeCsv(sheetToGridStrings(doc, evaluated));
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileNameOf(path).replace(/\.(?:sheet\.json|csv)$/i, "")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleImportCsv(file: File) {
    void file
      .text()
      .then((text) => {
        const imported = parseSheet(text, true).doc;
        commitDoc({ ...imported, columns: doc.columns });
      })
      .catch((err) => report("Couldn't import CSV", err));
  }

  function handleGridKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (editing) return;
    if (event.target === formulaInputRef.current) return;

    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === "a") {
      event.preventDefault();
      setAnchor({ col: 0, row: 0 });
      setFocus({ col: colsCount - 1, row: rowsCount - 1 });
      return;
    }
    if (mod && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) handleRedo();
      else handleUndo();
      return;
    }
    if (mod && event.key.toLowerCase() === "y") {
      event.preventDefault();
      handleRedo();
      return;
    }
    if (mod && event.key.toLowerCase() === "c") {
      event.preventDefault();
      const payload = buildSelectionCopyPayload(doc, evaluated, selectionRange);
      lastCopiedRef.current = payload;
      void navigator.clipboard?.writeText(payload.tsv).catch(() => {});
      return;
    }
    if (mod && event.key.toLowerCase() === "x") {
      event.preventDefault();
      const payload = buildSelectionCopyPayload(doc, evaluated, selectionRange);
      lastCopiedRef.current = payload;
      void navigator.clipboard?.writeText(payload.tsv).catch(() => {});
      const cleared = clearCellRange(doc, selectionRange);
      if (cleared.changed) commitDoc(cleared.doc);
      return;
    }
    if (mod && event.key.toLowerCase() === "v") {
      event.preventDefault();
      void navigator.clipboard
        ?.readText()
        .then((text) => {
          if (!text) return;
          const normalized = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
          const internal =
            lastCopiedRef.current && lastCopiedRef.current.tsv === normalized ? lastCopiedRef.current : null;
          const rows = internal
            ? internal.rawRows
            : normalized.includes("\t")
              ? normalized.split("\n").map((r) => r.split("\t"))
              : parseCsv(normalized);
          if (rows.length === 0) return;
          const pasted = pasteMatrixIntoRange(
            doc,
            selectionRange,
            rows,
            internal ? internal.formatRows : undefined
          );
          commitDoc(pasted.doc);
          setAnchor(pasted.nextAnchor);
          setFocus(pasted.nextFocus);
        })
        .catch(() => {});
      return;
    }

    switch (event.key) {
      case "ArrowUp":
        event.preventDefault();
        moveSelection(0, -1, event.shiftKey);
        return;
      case "ArrowDown":
        event.preventDefault();
        moveSelection(0, 1, event.shiftKey);
        return;
      case "ArrowLeft":
        event.preventDefault();
        moveSelection(-1, 0, event.shiftKey);
        return;
      case "ArrowRight":
        event.preventDefault();
        moveSelection(1, 0, event.shiftKey);
        return;
      case "Tab":
        event.preventDefault();
        moveSelection(event.shiftKey ? -1 : 1, 0, false);
        return;
      case "Enter":
      case "F2":
        event.preventDefault();
        startEditing(anchor.col, anchor.row);
        return;
      case "Delete":
      case "Backspace": {
        event.preventDefault();
        const cleared = clearCellRange(doc, selectionRange);
        if (cleared.changed) commitDoc(cleared.doc);
        return;
      }
      default:
        if (!mod && !event.altKey && event.key.length === 1) {
          event.preventDefault();
          startEditing(anchor.col, anchor.row, event.key);
        }
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--nuza-bg)]">
      {/* Formula bar + quick spreadsheet actions */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--sn-border)] bg-[var(--sn-contrast-bg)]/45 px-2.5 py-1.5 text-xs">
        <span
          title={selectionRefLabel}
          className="inline-flex h-6 min-w-[42px] items-center justify-center rounded border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] px-1.5 font-mono text-[11px] font-medium text-[var(--nuza-accent)] tabular-nums"
        >
          {selectionRefLabel}
        </span>

        <div className="relative flex min-w-[160px] flex-1 items-center gap-1.5 rounded border border-[var(--sn-border)] bg-[var(--sn-bg,var(--nuza-bg))] px-2 py-0.5 focus-within:border-[var(--nuza-accent)]">
          <span className="select-none font-mono text-[11px] italic text-zinc-500">fx</span>
          <input
            ref={formulaInputRef}
            type="text"
            aria-label="Cell formula or value"
            value={
              editing && editing.col === anchor.col && editing.row === anchor.row ? editing.draft : activeRaw
            }
            placeholder="Value or type = for formulas"
            onFocus={(e) => {
              activeInputTargetRef.current = "formula";
              if (!editing || editing.col !== anchor.col || editing.row !== anchor.row) {
                startEditing(anchor.col, anchor.row, undefined, "formula");
              } else {
                setCaretPos({
                  start: e.currentTarget.selectionStart ?? editing.draft.length,
                  end: e.currentTarget.selectionEnd ?? editing.draft.length,
                });
              }
            }}
            onChange={(e) => {
              const val = e.target.value;
              updateDraft(
                anchor.col,
                anchor.row,
                val,
                e.currentTarget.selectionStart ?? val.length,
                e.currentTarget.selectionEnd ?? val.length,
                "formula"
              );
            }}
            onSelect={(e) => {
              if (!editing) return;
              setCaretPos({
                start: e.currentTarget.selectionStart ?? editing.draft.length,
                end: e.currentTarget.selectionEnd ?? editing.draft.length,
              });
            }}
            onKeyDown={(e) => handleEditKeyDown(e, "formula")}
            onBlur={(e) => {
              if (e.relatedTarget === cellInputRef.current) return;
              if (editing && editing.col === anchor.col && editing.row === anchor.row) {
                finishEditing(0, 0, true);
              }
            }}
            className="w-full bg-transparent font-mono text-xs text-zinc-100 outline-none placeholder:text-zinc-600"
          />

          {rawAutocomplete && rawAutocomplete.items.length > 0 && (
            <div
              role="listbox"
              aria-label="Available spreadsheet formulas"
              className="absolute top-full left-0 z-40 mt-1 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-md border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] shadow-xl"
            >
              <div className="flex items-center justify-between border-b border-[var(--sn-border)] px-2.5 py-1 text-[10px] text-zinc-400">
                <span>Formulas ({rawAutocomplete.items.length})</span>
                <span className="font-mono">Tab / Enter · Click cells</span>
              </div>
              <div className="max-h-56 overflow-y-auto py-1">
                {rawAutocomplete.items.map((fn, idx) => {
                  const selected = idx === activeAcIndex;
                  return (
                    <button
                      key={fn.name}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setAcIndex(idx)}
                      onClick={() => acceptFormulaSuggestion(fn.name)}
                      className={`flex w-full items-baseline justify-between gap-2 px-2.5 py-1.5 text-left transition-colors ${
                        selected
                          ? "bg-[var(--nuza-accent)]/20 text-white"
                          : "text-zinc-200 hover:bg-[var(--sn-contrast-bg)]/60"
                      }`}
                    >
                      <span className="shrink-0 font-mono text-xs font-semibold text-[var(--nuza-accent)]">
                        {fn.signature}
                      </span>
                      <span className="truncate text-[11px] text-zinc-400">{fn.description}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            title="Undo (Ctrl+Z)"
            className="sn-icon-btn p-1 disabled:opacity-35"
          >
            <Undo2 size={13} />
          </button>
          <button
            type="button"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            title="Redo (Ctrl+Shift+Z)"
            className="sn-icon-btn p-1 disabled:opacity-35"
          >
            <Redo2 size={13} />
          </button>
          <span className="mx-0.5 h-3.5 w-px bg-[var(--sn-border)]" />
          <button
            type="button"
            disabled={csvMode}
            aria-pressed={selectionIsIdr}
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleToggleIdrFormat}
            title={
              csvMode ? "Format Rupiah hanya tersimpan di file .sheet.json" : "Format Accounting Rupiah (Rp)"
            }
            className={`sn-icon-btn px-1.5 py-0.5 font-mono text-[11px] font-medium disabled:opacity-35 ${
              selectionIsIdr
                ? "border-[var(--nuza-accent)]/60 bg-[var(--nuza-accent)]/20 text-[var(--nuza-accent)]"
                : ""
            }`}
          >
            Rp
          </button>
          <span className="mx-0.5 h-3.5 w-px bg-[var(--sn-border)]" />
          <button
            type="button"
            onClick={() => commitDoc(shiftSheetAxis(doc, "row", anchor.row + 1, 1))}
            title="Insert row below"
            className="sn-icon-btn px-1.5 py-0.5 text-[11px]"
          >
            <Plus size={11} /> Row
          </button>
          <button
            type="button"
            onClick={() => commitDoc(shiftSheetAxis(doc, "col", anchor.col + 1, 1))}
            title="Insert column right"
            className="sn-icon-btn px-1.5 py-0.5 text-[11px]"
          >
            <Plus size={11} /> Col
          </button>
          {!compact && (
            <>
              <button
                type="button"
                onClick={() => commitDoc(shiftSheetAxis(doc, "row", anchor.row, -1))}
                title="Delete current row"
                className="sn-icon-btn px-1.5 py-0.5 text-[11px]"
              >
                <Minus size={11} /> Row
              </button>
              <button
                type="button"
                onClick={() => commitDoc(shiftSheetAxis(doc, "col", anchor.col, -1))}
                title="Delete current column"
                className="sn-icon-btn px-1.5 py-0.5 text-[11px]"
              >
                <Minus size={11} /> Col
              </button>
              <span className="mx-0.5 h-3.5 w-px bg-[var(--sn-border)]" />
              <input
                ref={csvFileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleImportCsv(file);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => csvFileInputRef.current?.click()}
                title="Import CSV into sheet"
                className="sn-icon-btn px-1.5 py-0.5 text-[11px]"
              >
                <Upload size={11} /> CSV
              </button>
              <button
                type="button"
                onClick={exportCsvDownload}
                title="Export CSV"
                className="sn-icon-btn px-1.5 py-0.5 text-[11px]"
              >
                <Download size={11} /> CSV
              </button>
            </>
          )}
          <span className="ml-1 hidden items-center gap-1 rounded bg-[var(--sn-nav-bg)] px-1.5 py-0.5 text-[10px] font-medium text-zinc-400 sm:inline-flex">
            <Table2 size={10} />
            {csvMode ? "CSV" : "SHEET"}
          </span>
        </div>
      </div>

      {parsed.error && (
        <div className="border-b border-amber-500/35 bg-amber-950/35 px-3 py-1.5 text-xs text-amber-200">
          Spreadsheet parse notice: {parsed.error}
        </div>
      )}

      {/* Grid Canvas */}
      <div
        ref={gridRef}
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        className="min-h-0 flex-1 overflow-auto outline-none select-none"
      >
        <table className="border-collapse text-xs">
          <thead className="sticky top-0 z-20">
            <tr>
              <th
                title="Select all cells"
                onMouseDown={(e) => {
                  if (e.button !== 0) return;
                  if (editing) finishEditing(0, 0, true);
                  setAnchor({ col: 0, row: 0 });
                  setFocus({ col: colsCount - 1, row: rowsCount - 1 });
                }}
                className="sticky left-0 z-30 h-7 w-11 min-w-[44px] cursor-pointer border-b border-r border-[var(--sn-border)] bg-[var(--sn-nav-bg)] text-[10px] font-medium text-zinc-500 hover:bg-[var(--sn-contrast-bg)]"
              />
              {Array.from({ length: colsCount }, (_, c) => {
                const width = csvMode
                  ? (csvColumns[c] ?? doc.columns[c] ?? DEFAULT_COL_WIDTH)
                  : (doc.columns[c] ?? DEFAULT_COL_WIDTH);
                const isActiveCol = c >= selectionRange.startCol && c <= selectionRange.endCol;
                return (
                  <th
                    key={c}
                    style={{ width, minWidth: width, maxWidth: width }}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      if (isFormulaEditing) {
                        e.preventDefault();
                        const nextAnchor =
                          e.shiftKey && formulaPickRef.current
                            ? { col: formulaPickRef.current.anchor.col, row: 0 }
                            : { col: c, row: 0 };
                        pickFormulaCells(
                          nextAnchor,
                          { col: c, row: rowsCount - 1 },
                          e.shiftKey && !!formulaPickRef.current
                        );
                        dragModeRef.current = "formula-cols";
                        return;
                      }
                      if (editing) finishEditing(0, 0, true);
                      if (e.shiftKey) {
                        setAnchor((prev) => ({ col: prev.col, row: 0 }));
                        setFocus({ col: c, row: rowsCount - 1 });
                      } else {
                        setAnchor({ col: c, row: 0 });
                        setFocus({ col: c, row: rowsCount - 1 });
                      }
                      dragModeRef.current = "cols";
                    }}
                    onMouseEnter={() => {
                      if (dragModeRef.current === "formula-cols" && formulaPickRef.current) {
                        pickFormulaCells(
                          { col: formulaPickRef.current.anchor.col, row: 0 },
                          { col: c, row: rowsCount - 1 },
                          true
                        );
                      } else if (dragModeRef.current === "cols") {
                        setFocus({ col: c, row: rowsCount - 1 });
                      }
                    }}
                    className={`relative h-7 cursor-pointer border-b border-r border-[var(--sn-border)] px-2 text-center text-[11px] font-medium select-none ${
                      isActiveCol
                        ? "bg-[var(--sn-contrast-bg)] text-[var(--nuza-accent)]"
                        : "bg-[var(--sn-nav-bg)] text-zinc-400"
                    }`}
                  >
                    {colIndexToLabel(c)}
                    <span
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Resize column ${colIndexToLabel(c)}`}
                      title={`Drag to resize or double-click to auto-fit column ${colIndexToLabel(c)}`}
                      onMouseDown={(e) => e.stopPropagation()}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        startResizeColumn(c, e.clientX);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        autoFitColumn(c);
                      }}
                      className="absolute top-0 -right-[3px] bottom-0 z-10 w-[7px] cursor-col-resize hover:bg-[var(--nuza-accent)]/60"
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rowsCount }, (_, r) => {
              const isActiveRow = r >= selectionRange.startRow && r <= selectionRange.endRow;
              return (
                <tr key={r}>
                  <th
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      if (isFormulaEditing) {
                        e.preventDefault();
                        const nextAnchor =
                          e.shiftKey && formulaPickRef.current
                            ? { col: 0, row: formulaPickRef.current.anchor.row }
                            : { col: 0, row: r };
                        pickFormulaCells(
                          nextAnchor,
                          { col: colsCount - 1, row: r },
                          e.shiftKey && !!formulaPickRef.current
                        );
                        dragModeRef.current = "formula-rows";
                        return;
                      }
                      if (editing) finishEditing(0, 0, true);
                      if (e.shiftKey) {
                        setAnchor((prev) => ({ col: 0, row: prev.row }));
                        setFocus({ col: colsCount - 1, row: r });
                      } else {
                        setAnchor({ col: 0, row: r });
                        setFocus({ col: colsCount - 1, row: r });
                      }
                      dragModeRef.current = "rows";
                    }}
                    onMouseEnter={() => {
                      if (dragModeRef.current === "formula-rows" && formulaPickRef.current) {
                        pickFormulaCells(
                          { col: 0, row: formulaPickRef.current.anchor.row },
                          { col: colsCount - 1, row: r },
                          true
                        );
                      } else if (dragModeRef.current === "rows") {
                        setFocus({ col: colsCount - 1, row: r });
                      }
                    }}
                    className={`sticky left-0 z-10 h-7 cursor-pointer border-b border-r border-[var(--sn-border)] px-1.5 text-center text-[11px] font-normal tabular-nums ${
                      isActiveRow
                        ? "bg-[var(--sn-contrast-bg)] font-medium text-[var(--nuza-accent)]"
                        : "bg-[var(--sn-nav-bg)] text-zinc-500"
                    }`}
                  >
                    {r + 1}
                  </th>
                  {Array.from({ length: colsCount }, (_, c) => {
                    const ref = formatCellRef(c, r);
                    const cell = evaluated.get(ref);
                    const isAnchorCell = anchor.col === c && anchor.row === r;
                    const inSelection = isCellInRange(c, r, selectionRange);
                    const inFormulaPick = formulaPickRange ? isCellInRange(c, r, formulaPickRange) : false;
                    const isMultiRange = !isSingleCellRange(selectionRange);
                    const isEditingHere = editing?.col === c && editing?.row === r;
                    const width = csvMode
                      ? (csvColumns[c] ?? doc.columns[c] ?? DEFAULT_COL_WIDTH)
                      : (doc.columns[c] ?? DEFAULT_COL_WIDTH);

                    const edgeShadows: string[] = [];
                    if (inFormulaPick) {
                      if (r === formulaPickRange!.startRow) edgeShadows.push("inset 0 2px 0 0 #34d399");
                      if (r === formulaPickRange!.endRow) edgeShadows.push("inset 0 -2px 0 0 #34d399");
                      if (c === formulaPickRange!.startCol) edgeShadows.push("inset 2px 0 0 0 #34d399");
                      if (c === formulaPickRange!.endCol) edgeShadows.push("inset -2px 0 0 0 #34d399");
                    } else if (inSelection && isMultiRange) {
                      if (r === selectionRange.startRow)
                        edgeShadows.push("inset 0 1px 0 0 var(--nuza-accent)");
                      if (r === selectionRange.endRow)
                        edgeShadows.push("inset 0 -1px 0 0 var(--nuza-accent)");
                      if (c === selectionRange.startCol)
                        edgeShadows.push("inset 1px 0 0 0 var(--nuza-accent)");
                      if (c === selectionRange.endCol)
                        edgeShadows.push("inset -1px 0 0 0 var(--nuza-accent)");
                    }

                    return (
                      <td
                        key={ref}
                        style={{
                          width,
                          minWidth: width,
                          maxWidth: width,
                          boxShadow: edgeShadows.length > 0 ? edgeShadows.join(", ") : undefined,
                        }}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          if (isEditingHere) return;
                          if (isFormulaEditing) {
                            e.preventDefault();
                            const extendWithShift = e.shiftKey && !!formulaPickRef.current;
                            const pickAnchor = extendWithShift
                              ? formulaPickRef.current!.anchor
                              : { col: c, row: r };
                            pickFormulaCells(pickAnchor, { col: c, row: r }, extendWithShift);
                            dragModeRef.current = "formula-cells";
                            return;
                          }
                          if (editing) finishEditing(0, 0, true);
                          if (e.shiftKey) {
                            setFocus({ col: c, row: r });
                          } else {
                            setAnchor({ col: c, row: r });
                            setFocus({ col: c, row: r });
                          }
                          dragModeRef.current = "cells";
                        }}
                        onMouseEnter={() => {
                          if (dragModeRef.current === "formula-cells" && formulaPickRef.current) {
                            pickFormulaCells(formulaPickRef.current.anchor, { col: c, row: r }, true);
                          } else if (dragModeRef.current === "cells") {
                            setFocus({ col: c, row: r });
                          }
                        }}
                        onDoubleClick={() => startEditing(c, r)}
                        className={`relative h-7 border-b border-r border-[var(--sn-border)]/80 px-2 py-0 text-xs transition-colors ${
                          inFormulaPick
                            ? "bg-emerald-500/12"
                            : isAnchorCell
                              ? "bg-[var(--nuza-accent)]/15 ring-1 ring-inset ring-[var(--nuza-accent)]"
                              : inSelection
                                ? "bg-[var(--nuza-accent)]/10"
                                : "hover:bg-[var(--sn-contrast-bg)]/35"
                        }`}
                      >
                        {isEditingHere ? (
                          <input
                            ref={cellInputRef}
                            type="text"
                            value={editing.draft}
                            onFocus={(e) => {
                              activeInputTargetRef.current = "cell";
                              setCaretPos({
                                start: e.currentTarget.selectionStart ?? editing.draft.length,
                                end: e.currentTarget.selectionEnd ?? editing.draft.length,
                              });
                            }}
                            onChange={(e) => {
                              const val = e.target.value;
                              updateDraft(
                                c,
                                r,
                                val,
                                e.currentTarget.selectionStart ?? val.length,
                                e.currentTarget.selectionEnd ?? val.length,
                                "cell"
                              );
                            }}
                            onSelect={(e) => {
                              setCaretPos({
                                start: e.currentTarget.selectionStart ?? editing.draft.length,
                                end: e.currentTarget.selectionEnd ?? editing.draft.length,
                              });
                            }}
                            onKeyDown={(e) => handleEditKeyDown(e, "cell")}
                            onBlur={(e) => {
                              if (e.relatedTarget === formulaInputRef.current) return;
                              finishEditing(0, 0, true);
                            }}
                            className="h-full w-full bg-transparent font-mono text-xs text-white outline-none"
                          />
                        ) : cell?.accounting ? (
                          <div
                            title={cell.raw || undefined}
                            className="flex h-full items-center justify-between gap-2 font-mono tabular-nums text-zinc-100"
                          >
                            <span className="shrink-0 text-zinc-400">{cell.accounting.prefix}</span>
                            <span className="min-w-0 truncate text-right">{cell.accounting.value}</span>
                          </div>
                        ) : (
                          <div
                            title={cell?.raw || undefined}
                            className={`flex h-full items-center truncate ${
                              cell?.error
                                ? "font-mono text-red-400"
                                : cell?.isNumeric
                                  ? "justify-end font-mono tabular-nums text-zinc-100"
                                  : "text-zinc-200"
                            }`}
                          >
                            {cell?.display ?? ""}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
