/**
 * Simple Spreadsheet data model, CSV parser/serializer, and recursive-descent
 * formula evaluator for `.sheet.json` and `.csv` notes.
 */

export const DEFAULT_COL_WIDTH = 128;
export const MIN_COL_WIDTH = 56;
export const MAX_COL_WIDTH = 600;
export const MIN_GRID_ROWS = 25;
export const MIN_GRID_COLS = 10;

export type CellFormatKind = "idr";

export interface AccountingParts {
  prefix: "Rp";
  value: string;
}

export interface SheetDocument {
  version: 1;
  columns: Record<number, number>;
  cells: Record<string, string>;
  formats?: Record<string, CellFormatKind>;
  rowCount?: number;
  colCount?: number;
}

export type CellValue = number | string | boolean | null;

export interface EvaluatedCell {
  raw: string;
  value: CellValue;
  display: string;
  error?: string;
  isFormula: boolean;
  isNumeric: boolean;
  format?: CellFormatKind;
  accounting?: AccountingParts;
}

export function createEmptySheet(): SheetDocument {
  return { version: 1, columns: {}, cells: {} };
}

export function isCsvPath(pathOrName: string): boolean {
  return /\.csv$/i.test(pathOrName);
}

export function colIndexToLabel(index: number): string {
  let n = index;
  let out = "";
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

export function colLabelToIndex(label: string): number {
  const upper = label.toUpperCase();
  let acc = 0;
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    acc = acc * 26 + (code - 64);
  }
  return acc - 1;
}

export function formatCellRef(col: number, row: number): string {
  return `${colIndexToLabel(col)}${row + 1}`;
}

export function parseCellRef(ref: string): { col: number; row: number } | null {
  const match = /^([A-Za-z]{1,3})([1-9][0-9]*)$/.exec(ref.trim());
  if (!match) return null;
  const col = colLabelToIndex(match[1]);
  const row = Number.parseInt(match[2], 10) - 1;
  if (col < 0 || row < 0 || col > 701 || row > 9999) return null;
  return { col, row };
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function serializeCsv(rows: string[][]): string {
  return rows.map((row) => row.map(csvEscape).join(",")).join("\n");
}

export function sheetFromCsv(text: string): SheetDocument {
  const rows = parseCsv(text);
  const cells: Record<string, string> = {};
  let maxCols = 0;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (row.length > maxCols) maxCols = row.length;
    for (let c = 0; c < row.length; c++) {
      if (row[c] !== "") {
        cells[formatCellRef(c, r)] = row[c];
      }
    }
  }
  return {
    version: 1,
    columns: {},
    cells,
    rowCount: Math.max(MIN_GRID_ROWS, rows.length + 5),
    colCount: Math.max(MIN_GRID_COLS, maxCols + 2),
  };
}

export function sheetToGridStrings(doc: SheetDocument, evaluated?: Map<string, EvaluatedCell>): string[][] {
  let maxR = -1;
  let maxC = -1;
  for (const key of Object.keys(doc.cells)) {
    const pos = parseCellRef(key);
    if (!pos) continue;
    if (pos.row > maxR) maxR = pos.row;
    if (pos.col > maxC) maxC = pos.col;
  }
  if (maxR < 0 || maxC < 0) return [];
  const rows: string[][] = [];
  for (let r = 0; r <= maxR; r++) {
    const line: string[] = [];
    for (let c = 0; c <= maxC; c++) {
      const ref = formatCellRef(c, r);
      const val = evaluated ? (evaluated.get(ref)?.display ?? "") : (doc.cells[ref] ?? "");
      line.push(val);
    }
    rows.push(line);
  }
  return rows;
}

export function parseSheet(raw: string, csv = false): { doc: SheetDocument; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { doc: createEmptySheet() };
  if (csv) {
    return { doc: sheetFromCsv(raw) };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { doc: createEmptySheet(), error: "Invalid spreadsheet JSON" };
    }
    const obj = parsed as Record<string, unknown>;
    const cells: Record<string, string> = {};
    if (obj.cells && typeof obj.cells === "object") {
      for (const [k, v] of Object.entries(obj.cells as Record<string, unknown>)) {
        const pos = parseCellRef(k);
        if (!pos) continue;
        const normKey = formatCellRef(pos.col, pos.row);
        if (typeof v === "string") {
          if (v !== "") cells[normKey] = v;
        } else if (
          v &&
          typeof v === "object" &&
          "raw" in v &&
          typeof (v as { raw?: unknown }).raw === "string"
        ) {
          const val = (v as { raw: string }).raw;
          if (val !== "") cells[normKey] = val;
        }
      }
    }
    const columns: Record<number, number> = {};
    if (obj.columns && typeof obj.columns === "object") {
      for (const [k, v] of Object.entries(obj.columns as Record<string, unknown>)) {
        const colIdx = Number.parseInt(k, 10);
        if (Number.isInteger(colIdx) && colIdx >= 0 && typeof v === "number" && Number.isFinite(v)) {
          columns[colIdx] = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.round(v)));
        }
      }
    }
    const formats: Record<string, CellFormatKind> = {};
    if (obj.formats && typeof obj.formats === "object") {
      for (const [k, v] of Object.entries(obj.formats as Record<string, unknown>)) {
        const pos = parseCellRef(k);
        if (!pos) continue;
        if (v === "idr") {
          formats[formatCellRef(pos.col, pos.row)] = "idr";
        }
      }
    }
    return {
      doc: {
        version: 1,
        columns,
        cells,
        ...(Object.keys(formats).length > 0 ? { formats } : {}),
        rowCount:
          typeof obj.rowCount === "number" && obj.rowCount >= MIN_GRID_ROWS
            ? Math.min(2000, Math.round(obj.rowCount))
            : undefined,
        colCount:
          typeof obj.colCount === "number" && obj.colCount >= MIN_GRID_COLS
            ? Math.min(100, Math.round(obj.colCount))
            : undefined,
      },
    };
  } catch (err) {
    return {
      doc: createEmptySheet(),
      error: err instanceof Error ? err.message : "Failed to parse spreadsheet",
    };
  }
}

export function serializeSheet(doc: SheetDocument, csv = false): string {
  if (csv) {
    const evalMap = evaluateSheet(doc);
    return serializeCsv(sheetToGridStrings(doc, evalMap));
  }
  const cleanCells: Record<string, string> = {};
  for (const [k, v] of Object.entries(doc.cells)) {
    if (v !== "") cleanCells[k] = v;
  }
  const cleanFormats: Record<string, CellFormatKind> = {};
  if (doc.formats) {
    for (const [k, v] of Object.entries(doc.formats)) {
      if (v === "idr") cleanFormats[k] = "idr";
    }
  }
  const payload: SheetDocument = {
    version: 1,
    columns: doc.columns,
    cells: cleanCells,
    ...(Object.keys(cleanFormats).length > 0 ? { formats: cleanFormats } : {}),
    ...(doc.rowCount && doc.rowCount > MIN_GRID_ROWS ? { rowCount: doc.rowCount } : {}),
    ...(doc.colCount && doc.colCount > MIN_GRID_COLS ? { colCount: doc.colCount } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

// ---------------------------------------------------------------------------
// Formula tokenizer & recursive-descent evaluator
// ---------------------------------------------------------------------------

type Token =
  | { type: "number"; value: number }
  | { type: "string"; value: string }
  | { type: "ident"; value: string }
  | { type: "op"; value: string }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" }
  | { type: "colon" };

class FormulaError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function tokenizeFormula(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (ch === "," || ch === ";") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    if (ch === ":") {
      tokens.push({ type: "colon" });
      i++;
      continue;
    }
    if (ch === '"') {
      let str = "";
      i++;
      while (i < expr.length && expr[i] !== '"') {
        if (expr[i] === "\\" && i + 1 < expr.length) {
          str += expr[i + 1];
          i += 2;
        } else {
          str += expr[i];
          i++;
        }
      }
      if (expr[i] !== '"') throw new FormulaError("#ERR!");
      i++;
      tokens.push({ type: "string", value: str });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(expr[i + 1] ?? ""))) {
      let numStr = "";
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        numStr += expr[i++];
      }
      const num = Number(numStr);
      if (!Number.isFinite(num)) throw new FormulaError("#NUM!");
      tokens.push({ type: "number", value: num });
      continue;
    }
    if (ch === "<" || ch === ">" || ch === "=") {
      const two = expr.slice(i, i + 2);
      if (two === "<=" || two === ">=" || two === "<>") {
        tokens.push({ type: "op", value: two });
        i += 2;
      } else {
        tokens.push({ type: "op", value: ch });
        i++;
      }
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let ident = "";
      while (i < expr.length && /[A-Za-z0-9_$]/.test(expr[i])) {
        ident += expr[i++];
      }
      // Strip optional `$` anchors like `$A$1`
      tokens.push({ type: "ident", value: ident.replace(/\$/g, "") });
      continue;
    }
    throw new FormulaError("#ERR!");
  }
  return tokens;
}

function asNumber(val: CellValue): number {
  if (typeof val === "number") return val;
  if (typeof val === "boolean") return val ? 1 : 0;
  if (val === null || val === "") return 0;
  const parsed = Number(val);
  if (Number.isFinite(parsed)) return parsed;
  throw new FormulaError("#VALUE!");
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  const rounded = Math.round(n * 1e10) / 1e10;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/**
 * Formats a finite numeric value in Indonesian Rupiah Accounting style:
 * thousands separated by `.`, decimal comma `,` only for fractional values
 * (omits `,00` on integers), parentheses for negatives `(1.500.000)`,
 * and `-` for zero.
 */
export function formatIdrAccounting(n: number): { display: string; accounting: AccountingParts } {
  if (!Number.isFinite(n)) {
    return { display: "#NUM!", accounting: { prefix: "Rp", value: "#NUM!" } };
  }
  const rounded = Math.round(n * 100) / 100;
  if (rounded === 0 || Object.is(rounded, -0)) {
    return { display: "Rp -", accounting: { prefix: "Rp", value: "-" } };
  }
  const abs = Math.abs(rounded);
  const fixed = abs < 1e20 ? abs.toFixed(2) : String(Math.round(abs));
  const [intStr, decStr] = fixed.split(".");
  const groupedInt = intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const trimmedDec = decStr ? decStr.replace(/0+$/, "") : "";
  const formattedAbs = trimmedDec ? `${groupedInt},${trimmedDec}` : groupedInt;
  const value = rounded < 0 ? `(${formattedAbs})` : formattedAbs;
  return {
    display: `Rp ${value}`,
    accounting: { prefix: "Rp", value },
  };
}

function parseNumericLiteral(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export function evaluateSheet(doc: SheetDocument): Map<string, EvaluatedCell> {
  const cache = new Map<string, EvaluatedCell>();
  const visiting = new Set<string>();

  const getCell = (ref: string): EvaluatedCell => {
    const existing = cache.get(ref);
    if (existing) return existing;

    const raw = doc.cells[ref] ?? "";
    const cellFormat = doc.formats?.[ref];
    if (!raw.startsWith("=")) {
      const num = parseNumericLiteral(raw);
      let display = num !== null ? formatNumber(num) : raw;
      let accounting: AccountingParts | undefined;
      if (num !== null && cellFormat === "idr") {
        const idr = formatIdrAccounting(num);
        display = idr.display;
        accounting = idr.accounting;
      }
      const result: EvaluatedCell = {
        raw,
        value: num !== null ? num : raw === "" ? null : raw,
        display,
        isFormula: false,
        isNumeric: num !== null,
        ...(cellFormat ? { format: cellFormat } : {}),
        ...(accounting ? { accounting } : {}),
      };
      cache.set(ref, result);
      return result;
    }

    if (visiting.has(ref)) {
      return { raw, value: null, display: "#CYCLE!", error: "#CYCLE!", isFormula: true, isNumeric: false };
    }

    visiting.add(ref);
    try {
      const tokens = tokenizeFormula(raw.slice(1));
      const val = evalTokens(tokens);
      let display: string;
      let accounting: AccountingParts | undefined;
      if (val === null) {
        display = "";
      } else if (typeof val === "number") {
        if (cellFormat === "idr") {
          const idr = formatIdrAccounting(val);
          display = idr.display;
          accounting = idr.accounting;
        } else {
          display = formatNumber(val);
        }
      } else if (typeof val === "boolean") {
        display = val ? "TRUE" : "FALSE";
      } else {
        display = val;
      }
      const result: EvaluatedCell = {
        raw,
        value: val,
        display,
        isFormula: true,
        isNumeric: typeof val === "number",
        ...(cellFormat ? { format: cellFormat } : {}),
        ...(accounting ? { accounting } : {}),
      };
      cache.set(ref, result);
      return result;
    } catch (err) {
      const code = err instanceof FormulaError ? err.code : "#ERR!";
      const result: EvaluatedCell = {
        raw,
        value: null,
        display: code,
        error: code,
        isFormula: true,
        isNumeric: false,
        ...(cellFormat ? { format: cellFormat } : {}),
      };
      cache.set(ref, result);
      return result;
    } finally {
      visiting.delete(ref);
    }
  };

  function expandRange(startRef: string, endRef: string): CellValue[] {
    const start = parseCellRef(startRef);
    const end = parseCellRef(endRef);
    if (!start || !end) throw new FormulaError("#REF!");
    const minC = Math.min(start.col, end.col);
    const maxC = Math.max(start.col, end.col);
    const minR = Math.min(start.row, end.row);
    const maxR = Math.max(start.row, end.row);
    if ((maxC - minC + 1) * (maxR - minR + 1) > 10_000) throw new FormulaError("#RANGE!");
    const vals: CellValue[] = [];
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        const evaluated = getCell(formatCellRef(c, r));
        if (evaluated.error) throw new FormulaError(evaluated.error);
        vals.push(evaluated.value);
      }
    }
    return vals;
  }

  function evalTokens(tokens: Token[]): CellValue {
    if (tokens.length === 0) return "";
    let pos = 0;

    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];

    function parseComparison(): CellValue {
      let left = parseAddSub();
      while (
        peek()?.type === "op" &&
        ["=", "<>", "<", "<=", ">", ">="].includes((peek() as { value: string }).value)
      ) {
        const op = (consume() as { value: string }).value;
        const right = parseAddSub();
        if (op === "=") left = left === right;
        else if (op === "<>") left = left !== right;
        else {
          const l = asNumber(left);
          const r = asNumber(right);
          if (op === "<") left = l < r;
          else if (op === "<=") left = l <= r;
          else if (op === ">") left = l > r;
          else left = l >= r;
        }
      }
      return left;
    }

    function parseAddSub(): CellValue {
      let left = parseMulDiv();
      while (
        peek()?.type === "op" &&
        ((peek() as { value: string }).value === "+" || (peek() as { value: string }).value === "-")
      ) {
        const op = (consume() as { value: string }).value;
        const right = parseMulDiv();
        const l = asNumber(left);
        const r = asNumber(right);
        left = op === "+" ? l + r : l - r;
      }
      return left;
    }

    function parseMulDiv(): CellValue {
      let left = parsePower();
      while (
        peek()?.type === "op" &&
        ((peek() as { value: string }).value === "*" || (peek() as { value: string }).value === "/")
      ) {
        const op = (consume() as { value: string }).value;
        const right = parsePower();
        const l = asNumber(left);
        const r = asNumber(right);
        if (op === "/") {
          if (r === 0) throw new FormulaError("#DIV/0!");
          left = l / r;
        } else {
          left = l * r;
        }
      }
      return left;
    }

    function parsePower(): CellValue {
      const base = parseUnary();
      if (peek()?.type === "op" && (peek() as { value: string }).value === "^") {
        consume();
        const exp = parsePower();
        return Math.pow(asNumber(base), asNumber(exp));
      }
      return base;
    }

    function parseUnary(): CellValue {
      if (
        peek()?.type === "op" &&
        ((peek() as { value: string }).value === "+" || (peek() as { value: string }).value === "-")
      ) {
        const op = (consume() as { value: string }).value;
        const val = asNumber(parseUnary());
        return op === "-" ? -val : val;
      }
      return parsePrimary();
    }

    function parsePrimary(): CellValue {
      const tok = peek();
      if (!tok) throw new FormulaError("#ERR!");
      if (tok.type === "number") {
        consume();
        return tok.value;
      }
      if (tok.type === "string") {
        consume();
        return tok.value;
      }
      if (tok.type === "lparen") {
        consume();
        const val = parseComparison();
        if (peek()?.type !== "rparen") throw new FormulaError("#ERR!");
        consume();
        return val;
      }
      if (tok.type === "ident") {
        consume();
        const upper = tok.value.toUpperCase();
        if (peek()?.type === "lparen") {
          consume();
          const args = parseFnArgs();
          return evalFunction(upper, args);
        }
        if (upper === "TRUE") return true;
        if (upper === "FALSE") return false;
        const ref = parseCellRef(tok.value);
        if (!ref) throw new FormulaError("#NAME?");
        const evaluated = getCell(formatCellRef(ref.col, ref.row));
        if (evaluated.error) throw new FormulaError(evaluated.error);
        return evaluated.value;
      }
      throw new FormulaError("#ERR!");
    }

    function parseFnArgs(): CellValue[][] {
      const groups: CellValue[][] = [];
      if (peek()?.type === "rparen") {
        consume();
        return groups;
      }
      while (true) {
        if (
          peek()?.type === "ident" &&
          tokens[pos + 1]?.type === "colon" &&
          tokens[pos + 2]?.type === "ident"
        ) {
          const start = (consume() as { value: string }).value;
          consume(); // colon
          const end = (consume() as { value: string }).value;
          groups.push(expandRange(start, end));
        } else {
          groups.push([parseComparison()]);
        }
        if (peek()?.type === "comma") {
          consume();
          continue;
        }
        if (peek()?.type === "rparen") {
          consume();
          break;
        }
        throw new FormulaError("#ERR!");
      }
      return groups;
    }

    function evalFunction(name: string, argGroups: CellValue[][]): CellValue {
      const flat = argGroups.flat();
      const nums = flat.filter((v): v is number => typeof v === "number");
      switch (name) {
        case "SUM":
          return nums.reduce((a, b) => a + b, 0);
        case "AVERAGE":
        case "AVG":
          if (nums.length === 0) throw new FormulaError("#DIV/0!");
          return nums.reduce((a, b) => a + b, 0) / nums.length;
        case "COUNT":
          return nums.length;
        case "COUNTA":
          return flat.filter((v) => v !== null && v !== "").length;
        case "MIN":
          return nums.length === 0 ? 0 : Math.min(...nums);
        case "MAX":
          return nums.length === 0 ? 0 : Math.max(...nums);
        case "ABS":
          if (flat.length !== 1) throw new FormulaError("#ERR!");
          return Math.abs(asNumber(flat[0]));
        case "ROUND": {
          if (flat.length < 1 || flat.length > 2) throw new FormulaError("#ERR!");
          const val = asNumber(flat[0]);
          const digits = flat.length === 2 ? Math.trunc(asNumber(flat[1])) : 0;
          const factor = Math.pow(10, digits);
          return Math.round(val * factor) / factor;
        }
        case "IF": {
          if (argGroups.length < 2 || argGroups.length > 3) throw new FormulaError("#ERR!");
          const condVal = argGroups[0][0];
          const truthy = typeof condVal === "boolean" ? condVal : asNumber(condVal) !== 0;
          return truthy ? (argGroups[1][0] ?? null) : (argGroups[2]?.[0] ?? false);
        }
        default:
          throw new FormulaError("#NAME?");
      }
    }

    const result = parseComparison();
    if (pos < tokens.length) throw new FormulaError("#ERR!");
    return result;
  }

  for (const key of Object.keys(doc.cells)) {
    getCell(key);
  }
  return cache;
}

function withCleanFormats(doc: SheetDocument, nextFormats: Record<string, CellFormatKind>): SheetDocument {
  if (Object.keys(nextFormats).length === 0) {
    const rest = { ...doc };
    delete rest.formats;
    return rest;
  }
  return { ...doc, formats: nextFormats };
}

/** Shifts cell coordinates, formats, & basic A1 references when inserting or deleting a row/column. */
export function shiftSheetAxis(
  doc: SheetDocument,
  axis: "row" | "col",
  at: number,
  delta: 1 | -1
): SheetDocument {
  const nextCells: Record<string, string> = {};
  const shiftFormula = (raw: string) => {
    if (!raw.startsWith("=")) return raw;
    return raw.replace(/\b([A-Za-z]{1,3})([1-9][0-9]*)\b/g, (full, colStr: string, rowStr: string) => {
      const col = colLabelToIndex(colStr);
      const row = Number.parseInt(rowStr, 10) - 1;
      if (col < 0 || row < 0) return full;
      if (axis === "row") {
        if (delta === -1 && row === at) return "#REF!";
        const nr = row >= at ? row + delta : row;
        return formatCellRef(col, Math.max(0, nr));
      }
      if (delta === -1 && col === at) return "#REF!";
      const nc = col >= at ? col + delta : col;
      return formatCellRef(Math.max(0, nc), row);
    });
  };

  const shiftKey = (pos: CellCoord): string | null => {
    if (axis === "row") {
      if (delta === -1 && pos.row === at) return null;
      return formatCellRef(pos.col, pos.row >= at ? pos.row + delta : pos.row);
    }
    if (delta === -1 && pos.col === at) return null;
    return formatCellRef(pos.col >= at ? pos.col + delta : pos.col, pos.row);
  };

  for (const [key, raw] of Object.entries(doc.cells)) {
    const pos = parseCellRef(key);
    if (!pos) continue;
    const target = shiftKey(pos);
    if (target) nextCells[target] = shiftFormula(raw);
  }

  const nextFormats: Record<string, CellFormatKind> = {};
  if (doc.formats) {
    for (const [key, fmt] of Object.entries(doc.formats)) {
      const pos = parseCellRef(key);
      if (!pos) continue;
      const target = shiftKey(pos);
      if (target) nextFormats[target] = fmt;
    }
  }

  const nextCols: Record<number, number> = {};
  for (const [colKey, width] of Object.entries(doc.columns)) {
    const col = Number.parseInt(colKey, 10);
    if (axis === "col") {
      if (delta === -1 && col === at) continue;
      nextCols[col >= at ? col + delta : col] = width;
    } else {
      nextCols[col] = width;
    }
  }

  return withCleanFormats(
    {
      ...doc,
      columns: nextCols,
      cells: nextCells,
      rowCount:
        axis === "row" ? Math.max(MIN_GRID_ROWS, (doc.rowCount ?? MIN_GRID_ROWS) + delta) : doc.rowCount,
      colCount:
        axis === "col" ? Math.max(MIN_GRID_COLS, (doc.colCount ?? MIN_GRID_COLS) + delta) : doc.colCount,
    },
    nextFormats
  );
}

export interface CellCoord {
  col: number;
  row: number;
}

export interface CellRange {
  startCol: number;
  endCol: number;
  startRow: number;
  endRow: number;
}

export function normalizeRange(anchor: CellCoord, focus: CellCoord): CellRange {
  return {
    startCol: Math.min(anchor.col, focus.col),
    endCol: Math.max(anchor.col, focus.col),
    startRow: Math.min(anchor.row, focus.row),
    endRow: Math.max(anchor.row, focus.row),
  };
}

export function isSingleCellRange(range: CellRange): boolean {
  return range.startCol === range.endCol && range.startRow === range.endRow;
}

export function isCellInRange(col: number, row: number, range: CellRange): boolean {
  return col >= range.startCol && col <= range.endCol && row >= range.startRow && row <= range.endRow;
}

export function formatRangeRef(range: CellRange): string {
  const from = formatCellRef(range.startCol, range.startRow);
  if (isSingleCellRange(range)) return from;
  return `${from}:${formatCellRef(range.endCol, range.endRow)}`;
}

export function serializeSelectionTsv(
  doc: SheetDocument,
  evaluated: ReadonlyMap<string, EvaluatedCell>,
  range: CellRange
): string {
  const lines: string[] = [];
  for (let r = range.startRow; r <= range.endRow; r++) {
    const cols: string[] = [];
    for (let c = range.startCol; c <= range.endCol; c++) {
      const ref = formatCellRef(c, r);
      cols.push(evaluated.get(ref)?.display ?? doc.cells[ref] ?? "");
    }
    lines.push(cols.join("\t"));
  }
  return lines.join("\n");
}

export interface SelectionCopyPayload {
  tsv: string;
  rawRows: string[][];
  formatRows: (CellFormatKind | undefined)[][];
}

/** Captures display TSV for external apps plus raw strings and formats for internal paste. */
export function buildSelectionCopyPayload(
  doc: SheetDocument,
  evaluated: ReadonlyMap<string, EvaluatedCell>,
  range: CellRange
): SelectionCopyPayload {
  const rawRows: string[][] = [];
  const formatRows: (CellFormatKind | undefined)[][] = [];
  for (let r = range.startRow; r <= range.endRow; r++) {
    const rawLine: string[] = [];
    const fmtLine: (CellFormatKind | undefined)[] = [];
    for (let c = range.startCol; c <= range.endCol; c++) {
      const ref = formatCellRef(c, r);
      rawLine.push(doc.cells[ref] ?? "");
      fmtLine.push(doc.formats?.[ref]);
    }
    rawRows.push(rawLine);
    formatRows.push(fmtLine);
  }
  return {
    tsv: serializeSelectionTsv(doc, evaluated, range),
    rawRows,
    formatRows,
  };
}

/** Returns true if every non-empty cell in `range` (or every cell if all empty) uses IDR format. */
export function isRangeFormattedIdr(doc: SheetDocument, range: CellRange): boolean {
  const formats = doc.formats;
  if (!formats) return false;
  let hasNonEmpty = false;
  let allNonEmptyIdr = true;
  let allCellsIdr = true;

  for (let r = range.startRow; r <= range.endRow; r++) {
    for (let c = range.startCol; c <= range.endCol; c++) {
      const ref = formatCellRef(c, r);
      const isIdr = formats[ref] === "idr";
      if (!isIdr) allCellsIdr = false;
      if ((doc.cells[ref] ?? "") !== "") {
        hasNonEmpty = true;
        if (!isIdr) allNonEmptyIdr = false;
      }
    }
  }
  return hasNonEmpty ? allNonEmptyIdr : allCellsIdr;
}

/** Toggles IDR Accounting format across every cell in `range`. */
export function toggleCellRangeIdrFormat(doc: SheetDocument, range: CellRange): SheetDocument {
  const turnOff = isRangeFormattedIdr(doc, range);
  const nextFormats: Record<string, CellFormatKind> = { ...(doc.formats ?? {}) };
  for (let r = range.startRow; r <= range.endRow; r++) {
    for (let c = range.startCol; c <= range.endCol; c++) {
      const ref = formatCellRef(c, r);
      if (turnOff) {
        delete nextFormats[ref];
      } else {
        nextFormats[ref] = "idr";
      }
    }
  }
  return withCleanFormats(doc, nextFormats);
}

/** Clears cell contents AND resets any IDR formatting inside `range` back to plain. */
export function clearCellRange(
  doc: SheetDocument,
  range: CellRange
): { doc: SheetDocument; changed: boolean } {
  let changed = false;
  const nextCells = { ...doc.cells };
  const nextFormats: Record<string, CellFormatKind> = { ...(doc.formats ?? {}) };
  for (let r = range.startRow; r <= range.endRow; r++) {
    for (let c = range.startCol; c <= range.endCol; c++) {
      const ref = formatCellRef(c, r);
      if (ref in nextCells) {
        delete nextCells[ref];
        changed = true;
      }
      if (ref in nextFormats) {
        delete nextFormats[ref];
        changed = true;
      }
    }
  }
  if (!changed) return { doc, changed: false };
  return { doc: withCleanFormats({ ...doc, cells: nextCells }, nextFormats), changed: true };
}

export function pasteMatrixIntoRange(
  doc: SheetDocument,
  range: CellRange,
  rows: readonly (readonly string[])[],
  sourceFormats?: readonly (readonly (CellFormatKind | undefined)[])[]
): { doc: SheetDocument; nextAnchor: CellCoord; nextFocus: CellCoord } {
  const nextCells = { ...doc.cells };
  const nextFormats: Record<string, CellFormatKind> = { ...(doc.formats ?? {}) };
  const applyFormatAt = (ref: string, val: string, srcFmt: CellFormatKind | undefined) => {
    if (val === "") {
      if (!srcFmt) delete nextFormats[ref];
      else nextFormats[ref] = srcFmt;
    } else if (sourceFormats) {
      if (srcFmt) nextFormats[ref] = srcFmt;
      else delete nextFormats[ref];
    }
  };

  const isSingleSource = rows.length === 1 && rows[0].length === 1;
  if (isSingleSource && !isSingleCellRange(range)) {
    const val = rows[0][0];
    const fmt = sourceFormats?.[0]?.[0];
    for (let r = range.startRow; r <= range.endRow; r++) {
      for (let c = range.startCol; c <= range.endCol; c++) {
        const ref = formatCellRef(c, r);
        if (val === "") delete nextCells[ref];
        else nextCells[ref] = val;
        applyFormatAt(ref, val, fmt);
      }
    }
    return {
      doc: withCleanFormats({ ...doc, cells: nextCells }, nextFormats),
      nextAnchor: { col: range.startCol, row: range.startRow },
      nextFocus: { col: range.endCol, row: range.endRow },
    };
  }

  let maxCols = 1;
  for (let r = 0; r < rows.length; r++) {
    if (rows[r].length > maxCols) maxCols = rows[r].length;
    for (let c = 0; c < rows[r].length; c++) {
      const ref = formatCellRef(range.startCol + c, range.startRow + r);
      const val = rows[r][c];
      if (val === "") delete nextCells[ref];
      else nextCells[ref] = val;
      applyFormatAt(ref, val, sourceFormats?.[r]?.[c]);
    }
  }
  return {
    doc: withCleanFormats({ ...doc, cells: nextCells }, nextFormats),
    nextAnchor: { col: range.startCol, row: range.startRow },
    nextFocus: {
      col: range.startCol + Math.max(0, maxCols - 1),
      row: range.startRow + Math.max(0, rows.length - 1),
    },
  };
}

export type CellTextWidthMeasurer = (text: string, style: { isMono: boolean; isHeader: boolean }) => number;

function defaultMeasureTextWidth(text: string, style: { isMono: boolean; isHeader: boolean }): number {
  const perChar = style.isHeader ? 7.2 : style.isMono ? 7.6 : 7.1;
  return text.length * perChar;
}

/** Computes the clamped pixel width (`MIN_COL_WIDTH..MAX_COL_WIDTH`) needed to fit a column's header and contents. */
export function computeAutoFitColumnWidth(
  doc: SheetDocument,
  evaluated: ReadonlyMap<string, EvaluatedCell>,
  colIdx: number,
  measureTextWidth: CellTextWidthMeasurer = defaultMeasureTextWidth
): number {
  const headerLabel = colIndexToLabel(colIdx);
  let widest = measureTextWidth(headerLabel, { isMono: false, isHeader: true }) + 24;

  for (const [key, raw] of Object.entries(doc.cells)) {
    if (raw === "") continue;
    const pos = parseCellRef(key);
    if (!pos || pos.col !== colIdx) continue;
    const normKey = formatCellRef(pos.col, pos.row);
    const cell = evaluated.get(normKey);
    let contentWidth: number;
    if (cell?.accounting) {
      const prefixW = measureTextWidth(cell.accounting.prefix, { isMono: true, isHeader: false });
      const valueW = measureTextWidth(cell.accounting.value, { isMono: true, isHeader: false });
      contentWidth = prefixW + 12 + valueW + 24;
    } else {
      const text = cell?.display ?? raw;
      const isMono = Boolean(cell?.isNumeric || cell?.error);
      contentWidth = measureTextWidth(text, { isMono, isHeader: false }) + 24;
    }
    if (contentWidth > widest) widest = contentWidth;
  }

  return Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.ceil(widest)));
}

/** Auto-fits one or more columns based on their evaluated content widths. */
export function autoFitColumns(
  doc: SheetDocument,
  evaluated: ReadonlyMap<string, EvaluatedCell>,
  colIndices: readonly number[],
  measureTextWidth: CellTextWidthMeasurer = defaultMeasureTextWidth
): { doc: SheetDocument; changed: boolean } {
  let changed = false;
  const nextCols: Record<number, number> = { ...doc.columns };
  for (const colIdx of colIndices) {
    if (colIdx < 0) continue;
    const nextWidth = computeAutoFitColumnWidth(doc, evaluated, colIdx, measureTextWidth);
    if (nextCols[colIdx] !== nextWidth) {
      nextCols[colIdx] = nextWidth;
      changed = true;
    }
  }
  if (!changed) return { doc, changed: false };
  return { doc: { ...doc, columns: nextCols }, changed: true };
}

export interface FormulaDefinition {
  name: string;
  signature: string;
  description: string;
}

/** Built-in formula functions evaluated by `evaluateSheet`. */
export const SPREADSHEET_FORMULAS: readonly FormulaDefinition[] = [
  { name: "SUM", signature: "SUM(value1, ...)", description: "Sum of numeric cells or ranges" },
  { name: "AVERAGE", signature: "AVERAGE(value1, ...)", description: "Arithmetic mean of numeric cells" },
  { name: "AVG", signature: "AVG(value1, ...)", description: "Alias for AVERAGE" },
  { name: "COUNT", signature: "COUNT(value1, ...)", description: "Count numeric values in range" },
  { name: "COUNTA", signature: "COUNTA(value1, ...)", description: "Count non-empty cells in range" },
  { name: "MIN", signature: "MIN(value1, ...)", description: "Smallest numeric value in range" },
  { name: "MAX", signature: "MAX(value1, ...)", description: "Largest numeric value in range" },
  { name: "ABS", signature: "ABS(number)", description: "Absolute value of a number" },
  { name: "ROUND", signature: "ROUND(number, digits)", description: "Round to decimal digits" },
  { name: "IF", signature: "IF(cond, then_val, else_val)", description: "Conditional branch" },
];

export function isFormulaDraft(draft: string): boolean {
  return draft.startsWith("=");
}

function isInsideFormulaString(draft: string, upto: number): boolean {
  let inString = false;
  for (let i = 1; i < upto && i < draft.length; i++) {
    if (draft[i] === '"') inString = !inString;
  }
  return inString;
}

export interface FormulaAutocompleteContext {
  replaceStart: number;
  replaceEnd: number;
  query: string;
  items: FormulaDefinition[];
}

/**
 * Resolves whether formula autocomplete suggestions should appear at `caret`.
 * Immediately after `=`, all available formulas are offered; inside expressions
 * (`=su`, `=A1+av`, `=SUM(ro`), matching formula names are offered as the user types.
 */
export function formulaAutocompleteContext(draft: string, caret: number): FormulaAutocompleteContext | null {
  if (!isFormulaDraft(draft) || caret < 1) return null;
  const clampedCaret = Math.min(caret, draft.length);
  if (isInsideFormulaString(draft, clampedCaret)) return null;

  let start = clampedCaret;
  while (start > 1 && /[A-Za-z]/.test(draft[start - 1])) {
    start--;
  }

  // Digits immediately before letters (e.g. `1e` or `B1x`) are not function names.
  if (start > 1 && /[0-9]/.test(draft[start - 1])) return null;

  const query = draft.slice(start, clampedCaret);
  const before = draft.slice(0, start);
  const trimmedBefore = before.replace(/\s+$/, "");
  const lastNonSpace = trimmedBefore[trimmedBefore.length - 1] ?? "";
  if (!["=", "(", ",", "+", "-", "*", "/", "^", "<", ">"].includes(lastNonSpace)) {
    return null;
  }

  const isFormulaStart = trimmedBefore === "=";
  if (query.length === 0 && !isFormulaStart) {
    return null;
  }

  const upper = query.toUpperCase();
  const items =
    query.length === 0
      ? [...SPREADSHEET_FORMULAS]
      : SPREADSHEET_FORMULAS.filter((f) => f.name.startsWith(upper));

  if (items.length === 0) return null;

  return {
    replaceStart: start,
    replaceEnd: clampedCaret,
    query,
    items,
  };
}

/** Inserts `NAME(` over `[replaceStart, replaceEnd]` and places caret inside `(`. */
export function applyFormulaAutocomplete(
  draft: string,
  replaceStart: number,
  replaceEnd: number,
  formulaName: string
): { nextDraft: string; nextCaret: number } {
  const inserted = `${formulaName}(`;
  const nextDraft = draft.slice(0, replaceStart) + inserted + draft.slice(replaceEnd);
  return {
    nextDraft,
    nextCaret: replaceStart + inserted.length,
  };
}

/** Splices a cell or range reference (e.g. `A1` or `A1:C3`) into a formula draft. */
export function applyFormulaReference(
  draft: string,
  replaceStart: number,
  replaceEnd: number,
  refText: string
): { nextDraft: string; nextStart: number; nextEnd: number } {
  const safeStart = Math.max(1, Math.min(replaceStart, draft.length));
  const safeEnd = Math.max(safeStart, Math.min(replaceEnd, draft.length));
  const nextDraft = draft.slice(0, safeStart) + refText + draft.slice(safeEnd);
  return {
    nextDraft,
    nextStart: safeStart,
    nextEnd: safeStart + refText.length,
  };
}

/**
 * Balances unclosed opening parentheses at the end of a formula when committing
 * (e.g. `=SUM(A1:A5` -> `=SUM(A1:A5)`), ignoring parentheses inside strings.
 */
export function normalizeFormulaOnCommit(draft: string): string {
  if (!isFormulaDraft(draft)) return draft;
  let inString = false;
  let depth = 0;
  for (let i = 1; i < draft.length; i++) {
    const ch = draft[i];
    if (ch === '"') {
      inString = !inString;
    } else if (!inString) {
      if (ch === "(") depth++;
      else if (ch === ")" && depth > 0) depth--;
    }
  }
  if (inString || depth <= 0) return draft;
  return `${draft}${")".repeat(depth)}`;
}
