import { useEffect, useState } from "react";
import { FileDown, Printer, Table2, X } from "lucide-react";
import { cn } from "cn";
import { Switch } from "@/components/ui/switch";
import { useExitAnimation } from "@/hooks/useExitAnimation";
import { CellRange, formatRangeRef, isSingleCellRange } from "@/lib/spreadsheet";
import type {
  SheetPrintOptions,
  SheetPrintOrientation,
  SheetPrintScope,
  SheetPrintSlice,
} from "@/lib/spreadsheetPrint";
import Segmented from "./settings/Segmented";

export type SheetPrintIntent = "pdf" | "print";

export function SheetPrintView({
  title,
  slice,
  showGridlines,
  showHeaders,
}: {
  title: string;
  slice: SheetPrintSlice;
  showGridlines: boolean;
  showHeaders: boolean;
}) {
  return (
    <div
      className={cn(
        "hidden print:block kertas-sheet-print",
        showGridlines ? "sheet-print-grid" : "sheet-print-plain"
      )}
    >
      <h1 className="sheet-print-title">{title}</h1>
      <table>
        {showHeaders && (
          <thead>
            <tr>
              <th className="sheet-corner" />
              {slice.colHeaders.map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {slice.rows.map((row) => (
            <tr key={row.rowLabel}>
              {showHeaders && <th className="sheet-rowhead">{row.rowLabel}</th>}
              {row.cells.map((cell, idx) =>
                cell.accounting ? (
                  <td key={idx} className="sheet-acct">
                    <span className="sheet-acct-wrap">
                      <span>{cell.accounting.prefix}</span>
                      <span>{cell.accounting.value}</span>
                    </span>
                  </td>
                ) : (
                  <td
                    key={idx}
                    className={cell.hasError ? "sheet-err" : cell.isNumeric ? "sheet-num" : undefined}
                  >
                    {cell.display}
                  </td>
                )
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface SpreadsheetPrintModalProps {
  isOpen: boolean;
  intent: SheetPrintIntent;
  title: string;
  selectionRange: CellRange;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (intent: SheetPrintIntent, options: SheetPrintOptions) => void;
}

export default function SpreadsheetPrintModal({
  isOpen,
  intent,
  title,
  selectionRange,
  busy = false,
  onClose,
  onConfirm,
}: SpreadsheetPrintModalProps) {
  if (!isOpen) return null;
  return (
    <SpreadsheetPrintDialog
      key={`${intent}:${formatRangeRef(selectionRange)}`}
      intent={intent}
      title={title}
      selectionRange={selectionRange}
      busy={busy}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}

function SpreadsheetPrintDialog({
  intent: initialIntent,
  title,
  selectionRange,
  busy,
  onClose,
  onConfirm,
}: Omit<SpreadsheetPrintModalProps, "isOpen">) {
  const { isMounted, isClosing } = useExitAnimation(true);
  const hasMultiSelection = !isSingleCellRange(selectionRange);
  const [intent, setIntent] = useState<SheetPrintIntent>(initialIntent);
  const [scope, setScope] = useState<SheetPrintScope>(hasMultiSelection ? "selection" : "sheet");
  const [orientation, setOrientation] = useState<SheetPrintOrientation>("auto");
  const [showGridlines, setShowGridlines] = useState(true);
  const [showHeaders, setShowHeaders] = useState(true);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  if (!isMounted) return null;

  const rangeLabel = formatRangeRef(selectionRange);

  return (
    <div
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-3",
        isClosing ? "animate-fade-out" : "animate-fade-in"
      )}
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "sn-panel w-[460px] max-w-full overflow-hidden flex flex-col",
          isClosing ? "animate-panel-out" : "animate-panel-in"
        )}
      >
        <div className="flex items-center justify-between border-b border-[var(--sn-border)] bg-[var(--sn-contrast-bg)] px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <Table2 size={16} className="shrink-0 text-[var(--nuza-accent)]" />
            <h2 className="truncate text-sm font-semibold text-white">
              {intent === "pdf" ? "Export Spreadsheet to PDF" : "Print Spreadsheet"} — {title}
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close spreadsheet print options"
            className="sn-icon-btn p-1"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4 p-4 text-xs text-zinc-200">
          <div className="space-y-1.5">
            <div className="font-medium text-zinc-300">Output Mode</div>
            <Segmented
              label="Output Mode"
              value={intent}
              onChange={(val) => setIntent(val as SheetPrintIntent)}
              choices={[
                { id: "pdf", label: "Save as PDF" },
                { id: "print", label: "OS Print Dialog" },
              ]}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-medium text-zinc-300">Print Area</span>
              <span className="font-mono text-[11px] text-[var(--nuza-accent)]">
                Current selection: {rangeLabel}
              </span>
            </div>
            <Segmented
              label="Print Area"
              value={scope}
              onChange={(val) => setScope(val as SheetPrintScope)}
              choices={[
                { id: "sheet", label: "Entire Sheet" },
                { id: "selection", label: `Selection (${rangeLabel})` },
              ]}
            />
          </div>

          <div className="space-y-1.5">
            <div className="font-medium text-zinc-300">Page Orientation</div>
            <Segmented
              label="Page Orientation"
              value={orientation}
              onChange={(val) => setOrientation(val as SheetPrintOrientation)}
              choices={[
                { id: "auto", label: "Auto" },
                { id: "portrait", label: "Portrait" },
                { id: "landscape", label: "Landscape" },
              ]}
            />
          </div>

          <div className="space-y-2.5 rounded-md border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] px-3 py-2.5">
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span>Show gridlines</span>
              <Switch checked={showGridlines} onCheckedChange={setShowGridlines} />
            </label>
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span>Show column &amp; row headers (A, B, C / 1, 2, 3)</span>
              <Switch checked={showHeaders} onCheckedChange={setShowHeaders} />
            </label>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--sn-border)] bg-[var(--sn-contrast-bg)]/60 px-4 py-3 text-xs">
          <button type="button" disabled={busy} onClick={onClose} className="sn-btn-secondary">
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              onConfirm(intent, {
                scope,
                orientation,
                showGridlines,
                showHeaders,
              })
            }
            className="sn-btn-primary inline-flex items-center gap-1.5"
          >
            {intent === "pdf" ? <FileDown size={13} /> : <Printer size={13} />}
            {busy ? "Preparing..." : intent === "pdf" ? "Export PDF..." : "Print..."}
          </button>
        </div>
      </div>
    </div>
  );
}
