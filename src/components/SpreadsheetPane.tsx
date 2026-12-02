import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Minus, Plus, Redo2, Table2, Undo2, Upload } from "lucide-react";
import {
  CellCoord,
  DEFAULT_COL_WIDTH,
  MAX_COL_WIDTH,
  MIN_COL_WIDTH,
  MIN_GRID_COLS,
  MIN_GRID_ROWS,
  SheetDocument,
  clearCellRange,
  colIndexToLabel,
  evaluateSheet,
  formatCellRef,
  formatRangeRef,
  isCellInRange,
  isCsvPath,
  isSingleCellRange,
  normalizeRange,
  parseCellRef,
  parseCsv,
  parseSheet,
  pasteMatrixIntoRange,
  serializeCsv,
  serializeSelectionTsv,
  serializeSheet,
  sheetToGridStrings,
  shiftSheetAxis,
} from "@/lib/spreadsheet";
import { fileNameOf } from "@/lib/media";
import { report } from "@/lib/notices";

interface SpreadsheetPaneProps {
  path: string;
  content: string;
  onChange: (path: string, nextContent: string) => void;
  compact?: boolean;
}

const MAX_UNDO = 40;

export default function SpreadsheetPane(props: SpreadsheetPaneProps) {
  return <SpreadsheetBody key={props.path} {...props} />;
}

function SpreadsheetBody({ path, content, onChange, compact = false }: SpreadsheetPaneProps) {
  const csvMode = isCsvPath(path);
  const parsed = useMemo(() => parseSheet(content, csvMode), [content, csvMode]);
  const doc = parsed.doc;

  const [anchor, setAnchor] = useState<CellCoord>({ col: 0, row: 0 });
  const [focus, setFocus] = useState<CellCoord>({ col: 0, row: 0 });
  const [editing, setEditing] = useState<{ col: number; row: number; draft: string } | null>(null);
  const [undoStack, setUndoStack] = useState<SheetDocument[]>([]);
  const [redoStack, setRedoStack] = useState<SheetDocument[]>([]);

  const gridRef = useRef<HTMLDivElement>(null);
  const cellInputRef = useRef<HTMLInputElement>(null);
  const formulaInputRef = useRef<HTMLInputElement>(null);
  const csvFileInputRef = useRef<HTMLInputElement>(null);
  const dragModeRef = useRef<"none" | "cells" | "cols" | "rows">("none");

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
      if (raw === "") delete nextCells[ref];
      else nextCells[ref] = raw;
      commitDoc({ ...doc, cells: nextCells });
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
    (col: number, row: number, initialDraft?: string) => {
      const ref = formatCellRef(col, row);
      setAnchor({ col, row });
      setFocus({ col, row });
      setEditing({ col, row, draft: initialDraft ?? doc.cells[ref] ?? "" });
    },
    [doc.cells]
  );

  const finishEditing = useCallback(
    (dCol = 0, dRow = 0, save = true) => {
      if (!editing) return;
      if (save) {
        setCellRaw(editing.col, editing.row, editing.draft);
      }
      setEditing(null);
      if (dCol !== 0 || dRow !== 0) {
        selectSingle(editing.col + dCol, editing.row + dRow);
      }
      requestAnimationFrame(() => gridRef.current?.focus());
    },
    [editing, setCellRaw, selectSingle]
  );

  const selectionRange = useMemo(() => normalizeRange(anchor, focus), [anchor, focus]);
  const selectionRefLabel = useMemo(() => formatRangeRef(selectionRange), [selectionRange]);
  const activeRef = formatCellRef(anchor.col, anchor.row);
  const activeRaw = doc.cells[activeRef] ?? "";

  function startResizeColumn(colIdx: number, startX: number) {
    const startWidth = doc.columns[colIdx] ?? DEFAULT_COL_WIDTH;
    const onMove = (ev: PointerEvent) => {
      const nextWidth = Math.min(
        MAX_COL_WIDTH,
        Math.max(MIN_COL_WIDTH, Math.round(startWidth + ev.clientX - startX))
      );
      const nextDoc: SheetDocument = { ...doc, columns: { ...doc.columns, [colIdx]: nextWidth } };
      onChange(path, serializeSheet(nextDoc, csvMode));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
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
      const text = serializeSelectionTsv(doc, evaluated, selectionRange);
      void navigator.clipboard?.writeText(text).catch(() => {});
      return;
    }
    if (mod && event.key.toLowerCase() === "x") {
      event.preventDefault();
      const text = serializeSelectionTsv(doc, evaluated, selectionRange);
      void navigator.clipboard?.writeText(text).catch(() => {});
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
          const rows = normalized.includes("\t")
            ? normalized.split("\n").map((r) => r.split("\t"))
            : parseCsv(normalized);
          if (rows.length === 0) return;
          const pasted = pasteMatrixIntoRange(doc, selectionRange, rows);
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

        <div className="flex min-w-[160px] flex-1 items-center gap-1.5 rounded border border-[var(--sn-border)] bg-[var(--sn-bg,var(--nuza-bg))] px-2 py-0.5 focus-within:border-[var(--nuza-accent)]">
          <span className="select-none font-mono text-[11px] italic text-zinc-500">fx</span>
          <input
            ref={formulaInputRef}
            type="text"
            aria-label="Cell formula or value"
            value={
              editing && editing.col === anchor.col && editing.row === anchor.row ? editing.draft : activeRaw
            }
            placeholder="Value or =SUM(A1:A5)"
            onFocus={() => {
              if (!editing || editing.col !== anchor.col || editing.row !== anchor.row) {
                startEditing(anchor.col, anchor.row);
              }
            }}
            onChange={(e) => {
              const val = e.target.value;
              setEditing({ col: anchor.col, row: anchor.row, draft: val });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                finishEditing(0, 1, true);
              } else if (e.key === "Escape") {
                e.preventDefault();
                finishEditing(0, 0, false);
              }
            }}
            onBlur={() => {
              if (editing && editing.col === anchor.col && editing.row === anchor.row) {
                finishEditing(0, 0, true);
              }
            }}
            className="w-full bg-transparent font-mono text-xs text-zinc-100 outline-none placeholder:text-zinc-600"
          />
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
                const width = doc.columns[c] ?? DEFAULT_COL_WIDTH;
                const isActiveCol = c >= selectionRange.startCol && c <= selectionRange.endCol;
                return (
                  <th
                    key={c}
                    style={{ width, minWidth: width, maxWidth: width }}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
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
                      if (dragModeRef.current === "cols") {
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
                      onMouseDown={(e) => e.stopPropagation()}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        startResizeColumn(c, e.clientX);
                      }}
                      className="absolute top-0 right-0 bottom-0 w-1.5 cursor-col-resize hover:bg-[var(--nuza-accent)]/60"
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
                      if (dragModeRef.current === "rows") {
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
                    const isMultiRange = !isSingleCellRange(selectionRange);
                    const isEditingHere = editing?.col === c && editing?.row === r;
                    const width = doc.columns[c] ?? DEFAULT_COL_WIDTH;

                    const edgeShadows: string[] = [];
                    if (inSelection && isMultiRange) {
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
                          if (dragModeRef.current === "cells") {
                            setFocus({ col: c, row: r });
                          }
                        }}
                        onDoubleClick={() => startEditing(c, r)}
                        className={`relative h-7 border-b border-r border-[var(--sn-border)]/80 px-2 py-0 text-xs transition-colors ${
                          isAnchorCell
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
                            onChange={(e) => setEditing({ col: c, row: r, draft: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                finishEditing(0, e.shiftKey ? -1 : 1, true);
                              } else if (e.key === "Tab") {
                                e.preventDefault();
                                finishEditing(e.shiftKey ? -1 : 1, 0, true);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                finishEditing(0, 0, false);
                              }
                            }}
                            onBlur={() => finishEditing(0, 0, true)}
                            className="h-full w-full bg-transparent font-mono text-xs text-white outline-none"
                          />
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
