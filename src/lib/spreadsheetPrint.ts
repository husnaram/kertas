import {
  AccountingParts,
  CellRange,
  EvaluatedCell,
  SheetDocument,
  colIndexToLabel,
  formatCellRef,
  parseCellRef,
} from "./spreadsheet";

export type SheetPrintScope = "sheet" | "selection";
export type SheetPrintOrientation = "auto" | "portrait" | "landscape";

export interface SheetPrintOptions {
  scope: SheetPrintScope;
  orientation: SheetPrintOrientation;
  showGridlines: boolean;
  showHeaders: boolean;
}

export interface SheetPrintSlice {
  range: CellRange;
  resolvedOrientation: "portrait" | "landscape";
  colHeaders: string[];
  rows: {
    rowLabel: number;
    cells: {
      display: string;
      isNumeric: boolean;
      hasError: boolean;
      accounting?: AccountingParts;
    }[];
  }[];
}

/** Computes the minimal non-empty bounding box (`startCol..endCol`, `startRow..endRow`) of a sheet. */
export function resolveUsedSheetRange(doc: SheetDocument): CellRange {
  let minCol = Number.POSITIVE_INFINITY;
  let minRow = Number.POSITIVE_INFINITY;
  let maxCol = -1;
  let maxRow = -1;

  for (const [key, raw] of Object.entries(doc.cells)) {
    if (raw === "") continue;
    const pos = parseCellRef(key);
    if (!pos) continue;
    if (pos.col < minCol) minCol = pos.col;
    if (pos.row < minRow) minRow = pos.row;
    if (pos.col > maxCol) maxCol = pos.col;
    if (pos.row > maxRow) maxRow = pos.row;
  }

  if (maxCol < 0 || maxRow < 0) {
    return { startCol: 0, endCol: 0, startRow: 0, endRow: 0 };
  }
  return { startCol: minCol, endCol: maxCol, startRow: minRow, endRow: maxRow };
}

/** Extracts display cells & orientation for the chosen scope (`selection` vs `sheet`). */
export function resolveSheetPrintSlice(
  doc: SheetDocument,
  evaluated: ReadonlyMap<string, EvaluatedCell>,
  selectionRange: CellRange,
  options: SheetPrintOptions
): SheetPrintSlice {
  const range = options.scope === "selection" ? selectionRange : resolveUsedSheetRange(doc);
  const colCount = Math.max(1, range.endCol - range.startCol + 1);
  const effectiveColCount = colCount + (options.showHeaders ? 1 : 0);
  const resolvedOrientation: "portrait" | "landscape" =
    options.orientation === "auto"
      ? effectiveColCount >= 6
        ? "landscape"
        : "portrait"
      : options.orientation;

  const colHeaders: string[] = [];
  for (let c = range.startCol; c <= range.endCol; c++) {
    colHeaders.push(colIndexToLabel(c));
  }

  const rows: SheetPrintSlice["rows"] = [];
  for (let r = range.startRow; r <= range.endRow; r++) {
    const rowCells: SheetPrintSlice["rows"][number]["cells"] = [];
    for (let c = range.startCol; c <= range.endCol; c++) {
      const cell = evaluated.get(formatCellRef(c, r));
      rowCells.push({
        display: cell?.display ?? "",
        isNumeric: cell?.isNumeric ?? false,
        hasError: Boolean(cell?.error),
        ...(cell?.accounting ? { accounting: cell.accounting } : {}),
      });
    }
    rows.push({ rowLabel: r + 1, cells: rowCells });
  }

  return { range, resolvedOrientation, colHeaders, rows };
}

function escapeTypst(text: string): string {
  return text.replace(/([\\#*_$[\]<>@`"~])/g, "\\$1");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Builds a Typst document string for compiling a spreadsheet selection or full sheet to PDF. */
export function spreadsheetToTypst(
  doc: SheetDocument,
  evaluated: ReadonlyMap<string, EvaluatedCell>,
  title: string,
  selectionRange: CellRange,
  options: SheetPrintOptions
): string {
  const slice = resolveSheetPrintSlice(doc, evaluated, selectionRange, options);
  const flipped = slice.resolvedOrientation === "landscape";
  const hasAccounting = slice.rows.some((r) => r.cells.some((c) => Boolean(c.accounting)));
  const totalCols = slice.colHeaders.length + (options.showHeaders ? 1 : 0);
  const columnsExpr = options.showHeaders
    ? `(28pt, ${Array(slice.colHeaders.length).fill("1fr").join(", ")})`
    : hasAccounting
      ? `(${Array(totalCols).fill("1fr").join(", ")})`
      : `${totalCols}`;
  const strokeExpr = options.showGridlines ? `0.5pt + rgb("#cbd5e1")` : `(bottom: 0.4pt + rgb("#e2e8f0"))`;

  const entries: string[] = [];
  if (options.showHeaders) {
    const headerCells = [
      `[]`,
      ...slice.colHeaders.map(
        (label) => `[#align(center)[#text(weight: "bold", size: 8.5pt)[${escapeTypst(label)}]]]`
      ),
    ];
    entries.push(`table.header(${headerCells.join(", ")})`);
  }

  for (const row of slice.rows) {
    const rowEntries: string[] = [];
    if (options.showHeaders) {
      rowEntries.push(
        `[#align(center)[#text(weight: "semibold", size: 8.5pt, fill: rgb("#64748b"))[${row.rowLabel}]]]`
      );
    }
    for (const cell of row.cells) {
      const escaped = escapeTypst(cell.display);
      if (cell.hasError) {
        rowEntries.push(`[#text(fill: rgb("#dc2626"), size: 8.5pt)[${escaped}]]`);
      } else if (cell.accounting) {
        rowEntries.push(
          `[#box(width: 100%)[${escapeTypst(cell.accounting.prefix)} #h(1fr) ${escapeTypst(cell.accounting.value)}]]`
        );
      } else if (cell.isNumeric) {
        rowEntries.push(`[#align(right)[${escaped}]]`);
      } else {
        rowEntries.push(`[${escaped}]`);
      }
    }
    entries.push(rowEntries.join(", "));
  }

  const fillRule = options.showHeaders
    ? `fill: (x, y) => if y == 0 or x == 0 { rgb("#f1f5f9") } else { white },`
    : `fill: white,`;

  return `#set page(
  paper: "a4",
  flipped: ${flipped ? "true" : "false"},
  margin: (x: 12mm, y: 14mm),
  footer: context [
    #set text(size: 8pt, fill: rgb("#71717a"))
    #text[${escapeTypst(title)}]
    #h(1fr)
    #counter(page).display("1 / 1", both: true)
  ]
)
#set text(font: ("Inter", "Libertinus Serif", "New Computer Modern"), size: 9pt, fill: rgb("#18181b"))

#text(size: 13pt, weight: "bold")[${escapeTypst(title)}]
#v(6pt)

#table(
  columns: ${columnsExpr},
  stroke: ${strokeExpr},
  ${fillRule}
  inset: (x: 5pt, y: 4pt),
  ${entries.join(",\n  ")}
)
`;
}

/** Builds clean printable HTML table markup for OS print (`window::print_page`). */
export function spreadsheetToPrintHtml(
  doc: SheetDocument,
  evaluated: ReadonlyMap<string, EvaluatedCell>,
  title: string,
  selectionRange: CellRange,
  options: SheetPrintOptions
): { html: string; orientation: "portrait" | "landscape" } {
  const slice = resolveSheetPrintSlice(doc, evaluated, selectionRange, options);
  const gridClass = options.showGridlines ? "sheet-print-grid" : "sheet-print-plain";

  const headRow = options.showHeaders
    ? `<thead><tr><th class="sheet-corner"></th>${slice.colHeaders
        .map((label) => `<th>${escapeHtml(label)}</th>`)
        .join("")}</tr></thead>`
    : "";

  const bodyRows = slice.rows
    .map((row) => {
      const rowHead = options.showHeaders ? `<th class="sheet-rowhead">${row.rowLabel}</th>` : "";
      const tds = row.cells
        .map((cell) => {
          if (cell.accounting) {
            return `<td class="sheet-acct"><span class="sheet-acct-wrap"><span>${escapeHtml(cell.accounting.prefix)}</span><span>${escapeHtml(cell.accounting.value)}</span></span></td>`;
          }
          const cls = cell.hasError ? "sheet-err" : cell.isNumeric ? "sheet-num" : "";
          return `<td${cls ? ` class="${cls}"` : ""}>${escapeHtml(cell.display)}</td>`;
        })
        .join("");
      return `<tr>${rowHead}${tds}</tr>`;
    })
    .join("");

  const html = `<div class="kertas-sheet-print ${gridClass}">
    <h1 class="sheet-print-title">${escapeHtml(title)}</h1>
    <table>${headRow}<tbody>${bodyRows}</tbody></table>
  </div>`;

  return { html, orientation: slice.resolvedOrientation };
}
