import { describe, expect, test } from "bun:test";
import {
  MAX_COL_WIDTH,
  MIN_COL_WIDTH,
  SPREADSHEET_FORMULAS,
  applyFormulaAutocomplete,
  applyFormulaReference,
  autoFitColumns,
  buildSelectionCopyPayload,
  clearCellRange,
  colIndexToLabel,
  colLabelToIndex,
  computeAutoFitColumnWidth,
  createEmptySheet,
  evaluateSheet,
  formatIdrAccounting,
  formatRangeRef,
  formulaAutocompleteContext,
  isCellInRange,
  isFormulaDraft,
  isRangeFormattedIdr,
  normalizeFormulaOnCommit,
  normalizeRange,
  parseCsv,
  parseSheet,
  pasteMatrixIntoRange,
  serializeCsv,
  serializeSelectionTsv,
  serializeSheet,
  sheetFromCsv,
  shiftSheetAxis,
  toggleCellRangeIdrFormat,
} from "../src/lib/spreadsheet";

describe("spreadsheet coordinates and CSV", () => {
  test("converts column indices and labels symmetrically", () => {
    expect(colIndexToLabel(0)).toBe("A");
    expect(colIndexToLabel(25)).toBe("Z");
    expect(colIndexToLabel(26)).toBe("AA");
    expect(colLabelToIndex("A")).toBe(0);
    expect(colLabelToIndex("AA")).toBe(26);
  });

  test("parses and serializes RFC-4180 CSV with quotes and commas", () => {
    const raw = 'Item,Note,Price\n"Apple, Red","He said ""hi""",12.5\nBanana,Fresh,3';
    const rows = parseCsv(raw);
    expect(rows).toEqual([
      ["Item", "Note", "Price"],
      ["Apple, Red", 'He said "hi"', "12.5"],
      ["Banana", "Fresh", "3"],
    ]);
    expect(serializeCsv(rows)).toBe(raw);
  });

  test("round-trips .sheet.json cleanly", () => {
    const doc = createEmptySheet();
    doc.columns[0] = 180;
    doc.cells["A1"] = "10";
    doc.cells["A2"] = "20";
    doc.cells["A3"] = "=SUM(A1:A2)";
    const serialized = serializeSheet(doc);
    const reparsed = parseSheet(serialized);
    expect(reparsed.error).toBeUndefined();
    expect(reparsed.doc.columns[0]).toBe(180);
    expect(reparsed.doc.cells["A3"]).toBe("=SUM(A1:A2)");
  });
});

describe("spreadsheet formula evaluation", () => {
  test("evaluates arithmetic, cell refs, ranges, and functions", () => {
    const doc = sheetFromCsv("10\n20\n30\n");
    doc.cells["B1"] = "=SUM(A1:A3)";
    doc.cells["B2"] = "=AVERAGE(A1:A3)";
    doc.cells["B3"] = "=MAX(A1:A3) - MIN(A1:A3)";
    doc.cells["B4"] = "=COUNT(A1:A3, B1)";
    doc.cells["B5"] = '=IF(B1 > 50, "High", "Low")';
    doc.cells["B6"] = "=ROUND(10 / 3, 2)";

    const evalMap = evaluateSheet(doc);
    expect(evalMap.get("B1")?.display).toBe("60");
    expect(evalMap.get("B2")?.display).toBe("20");
    expect(evalMap.get("B3")?.display).toBe("20");
    expect(evalMap.get("B4")?.display).toBe("4");
    expect(evalMap.get("B5")?.display).toBe("High");
    expect(evalMap.get("B6")?.display).toBe("3.33");
  });

  test("detects circular references and division by zero", () => {
    const doc = createEmptySheet();
    doc.cells["A1"] = "=B1 + 1";
    doc.cells["B1"] = "=A1 + 1";
    doc.cells["C1"] = "=10 / 0";

    const evalMap = evaluateSheet(doc);
    expect(evalMap.get("A1")?.error).toBe("#CYCLE!");
    expect(evalMap.get("C1")?.error).toBe("#DIV/0!");
  });

  test("shifts cell coordinates and formula refs on row/column insert", () => {
    const doc = createEmptySheet();
    doc.cells["A1"] = "5";
    doc.cells["A2"] = "=A1 * 2";
    const shifted = shiftSheetAxis(doc, "row", 0, 1);
    expect(shifted.cells["A2"]).toBe("5");
    expect(shifted.cells["A3"]).toBe("=A2 * 2");
  });
});

describe("spreadsheet multi-select range operations", () => {
  test("normalizes drag selection in any direction and formats range refs", () => {
    const range = normalizeRange({ col: 3, row: 4 }, { col: 1, row: 1 });
    expect(range).toEqual({ startCol: 1, endCol: 3, startRow: 1, endRow: 4 });
    expect(formatRangeRef(range)).toBe("B2:D5");
    expect(isCellInRange(2, 3, range)).toBe(true);
    expect(isCellInRange(0, 1, range)).toBe(false);

    const single = normalizeRange({ col: 0, row: 0 }, { col: 0, row: 0 });
    expect(formatRangeRef(single)).toBe("A1");
  });

  test("serializes multi-cell selection as TSV and clears a whole range", () => {
    const doc = sheetFromCsv("10,20,30\n40,50,60");
    doc.cells["B3"] = "=SUM(B1:B2)";
    const evaluated = evaluateSheet(doc);
    const range = normalizeRange({ col: 0, row: 0 }, { col: 2, row: 2 });

    expect(serializeSelectionTsv(doc, evaluated, range)).toBe("10\t20\t30\n40\t50\t60\n\t70\t");

    const cleared = clearCellRange(doc, normalizeRange({ col: 1, row: 0 }, { col: 2, row: 1 }));
    expect(cleared.changed).toBe(true);
    expect(cleared.doc.cells).toEqual({ A1: "10", A2: "40", B3: "=SUM(B1:B2)" });

    const noopClear = clearCellRange(cleared.doc, normalizeRange({ col: 1, row: 0 }, { col: 2, row: 1 }));
    expect(noopClear.changed).toBe(false);
  });

  test("pastes single values across a selected range and expands matrix pastes", () => {
    const doc = createEmptySheet();
    const fillRange = normalizeRange({ col: 0, row: 0 }, { col: 1, row: 1 });
    const filled = pasteMatrixIntoRange(doc, fillRange, [["42"]]);
    expect(filled.doc.cells).toEqual({ A1: "42", B1: "42", A2: "42", B2: "42" });
    expect(filled.nextAnchor).toEqual({ col: 0, row: 0 });
    expect(filled.nextFocus).toEqual({ col: 1, row: 1 });

    const matrixPasted = pasteMatrixIntoRange(doc, normalizeRange({ col: 1, row: 1 }, { col: 1, row: 1 }), [
      ["x", "y"],
      ["1", "2"],
    ]);
    expect(matrixPasted.doc.cells).toEqual({ B2: "x", C2: "y", B3: "1", C3: "2" });
    expect(matrixPasted.nextAnchor).toEqual({ col: 1, row: 1 });
    expect(matrixPasted.nextFocus).toEqual({ col: 2, row: 2 });
  });
});

describe("spreadsheet formula autocomplete and cursor reference picking", () => {
  test("lists all formulas right after '=' and filters by prefix while typing", () => {
    expect(isFormulaDraft("=SUM(A1)")).toBe(true);
    expect(isFormulaDraft("123")).toBe(false);

    const all = formulaAutocompleteContext("=", 1);
    expect(all?.items.length).toBe(SPREADSHEET_FORMULAS.length);
    expect(all?.query).toBe("");

    const filtered = formulaAutocompleteContext("=av", 3);
    expect(filtered?.items.map((f) => f.name)).toEqual(["AVERAGE", "AVG"]);
    expect(filtered?.replaceStart).toBe(1);

    const nested = formulaAutocompleteContext("=SUM(A1:A3)+ro", 14);
    expect(nested?.items.map((f) => f.name)).toEqual(["ROUND"]);
    expect(nested?.replaceStart).toBe(12);

    // Cell references and strings do not trigger function autocomplete.
    expect(formulaAutocompleteContext("=A1", 3)).toBeNull();
    expect(formulaAutocompleteContext('=IF(A1>0,"SUM', 13)).toBeNull();
  });

  test("inserts chosen formula with opening parenthesis and splices picked cell ranges", () => {
    const ctx = formulaAutocompleteContext("=su", 3)!;
    const inserted = applyFormulaAutocomplete("=su", ctx.replaceStart, ctx.replaceEnd, "SUM");
    expect(inserted).toEqual({ nextDraft: "=SUM(", nextCaret: 5 });

    // Single cell pick then extended by drag to a multi-cell range.
    const single = applyFormulaReference(inserted.nextDraft, inserted.nextCaret, inserted.nextCaret, "B2");
    expect(single).toEqual({ nextDraft: "=SUM(B2", nextStart: 5, nextEnd: 7 });

    const dragged = applyFormulaReference(single.nextDraft, single.nextStart, single.nextEnd, "B2:D5");
    expect(dragged).toEqual({ nextDraft: "=SUM(B2:D5", nextStart: 5, nextEnd: 10 });

    // Chaining a second range after an operator or comma preserves existing references.
    const withComma = dragged.nextDraft + ",";
    const second = applyFormulaReference(withComma, withComma.length, withComma.length, "E1:E3");
    expect(second).toEqual({ nextDraft: "=SUM(B2:D5,E1:E3", nextStart: 11, nextEnd: 16 });
  });

  test("auto-closes missing parentheses when committing a formula on Enter", () => {
    expect(normalizeFormulaOnCommit("=SUM(A1:A5")).toBe("=SUM(A1:A5)");
    expect(normalizeFormulaOnCommit("=ROUND(AVERAGE(A1:A3")).toBe("=ROUND(AVERAGE(A1:A3))");
    expect(normalizeFormulaOnCommit("=SUM(A1:A5)")).toBe("=SUM(A1:A5)");
    expect(normalizeFormulaOnCommit('=IF(A1>0,"(ok","no")')).toBe('=IF(A1>0,"(ok","no")');
    expect(normalizeFormulaOnCommit("Plain (text")).toBe("Plain (text");
  });
});

describe("spreadsheet Indonesian Rupiah (Accounting) format", () => {
  test("formats integers without ,00, fractional decimals with comma, zero as '-', and negatives in parentheses", () => {
    expect(formatIdrAccounting(1500000)).toEqual({
      display: "Rp 1.500.000",
      accounting: { prefix: "Rp", value: "1.500.000" },
    });
    expect(formatIdrAccounting(1500000.5)).toEqual({
      display: "Rp 1.500.000,5",
      accounting: { prefix: "Rp", value: "1.500.000,5" },
    });
    expect(formatIdrAccounting(1250.75)).toEqual({
      display: "Rp 1.250,75",
      accounting: { prefix: "Rp", value: "1.250,75" },
    });
    expect(formatIdrAccounting(0)).toEqual({
      display: "Rp -",
      accounting: { prefix: "Rp", value: "-" },
    });
    expect(formatIdrAccounting(-250000)).toEqual({
      display: "Rp (250.000)",
      accounting: { prefix: "Rp", value: "(250.000)" },
    });
  });

  test("keeps formulas unformatted unless explicitly toggled and keeps math evaluation numeric", () => {
    const doc = createEmptySheet();
    doc.cells["A1"] = "1000000";
    doc.cells["A2"] = "500000";
    doc.cells["A3"] = "Judul";
    doc.cells["A4"] = "=SUM(A1:A2)";
    doc.cells["A5"] = "=A1 * 2";
    doc.formats = { A1: "idr", A2: "idr", A3: "idr", A5: "idr" };

    const evalMap = evaluateSheet(doc);
    expect(evalMap.get("A1")?.accounting).toEqual({ prefix: "Rp", value: "1.000.000" });
    expect(evalMap.get("A2")?.accounting).toEqual({ prefix: "Rp", value: "500.000" });
    // Text header stays plain even if column was formatted IDR.
    expect(evalMap.get("A3")?.display).toBe("Judul");
    expect(evalMap.get("A3")?.accounting).toBeUndefined();
    // Unformatted formula stays plain even when summing IDR cells.
    expect(evalMap.get("A4")?.display).toBe("1500000");
    expect(evalMap.get("A4")?.accounting).toBeUndefined();
    // Explicitly formatted formula displays Accounting IDR.
    expect(evalMap.get("A5")?.accounting).toEqual({ prefix: "Rp", value: "2.000.000" });
  });

  test("toggles IDR across ranges, clears both content and format on Delete, shifts with rows/cols, and round-trips JSON", () => {
    let doc = createEmptySheet();
    doc.cells["A1"] = "25000";
    doc.cells["A2"] = "75000";
    const colRange = normalizeRange({ col: 0, row: 0 }, { col: 0, row: 1 });

    expect(isRangeFormattedIdr(doc, colRange)).toBe(false);
    doc = toggleCellRangeIdrFormat(doc, colRange);
    expect(doc.formats).toEqual({ A1: "idr", A2: "idr" });
    expect(isRangeFormattedIdr(doc, colRange)).toBe(true);

    // Round-trip serialization preserves formats.
    const reparsed = parseSheet(serializeSheet(doc));
    expect(reparsed.doc.formats).toEqual({ A1: "idr", A2: "idr" });

    // Inserting row above shifts formats together with cell values.
    const shifted = shiftSheetAxis(doc, "row", 0, 1);
    expect(shifted.formats).toEqual({ A2: "idr", A3: "idr" });

    // Delete resets cell content AND strips IDR format back to plain.
    const cleared = clearCellRange(doc, normalizeRange({ col: 0, row: 0 }, { col: 0, row: 0 }));
    expect(cleared.changed).toBe(true);
    expect(cleared.doc.cells).toEqual({ A2: "75000" });
    expect(cleared.doc.formats).toEqual({ A2: "idr" });

    // Toggling IDR off clears the remaining cell format.
    const toggledOff = toggleCellRangeIdrFormat(cleared.doc, colRange);
    expect(toggledOff.formats).toBeUndefined();
  });

  test("preserves raw values and IDR format on internal copy/paste payload", () => {
    const doc = createEmptySheet();
    doc.cells["A1"] = "50000";
    doc.formats = { A1: "idr" };
    const evalMap = evaluateSheet(doc);

    const payload = buildSelectionCopyPayload(
      doc,
      evalMap,
      normalizeRange({ col: 0, row: 0 }, { col: 0, row: 0 })
    );
    expect(payload.tsv).toBe("Rp 50.000");

    const pasted = pasteMatrixIntoRange(
      doc,
      normalizeRange({ col: 1, row: 0 }, { col: 1, row: 0 }),
      payload.rawRows,
      payload.formatRows
    );
    expect(pasted.doc.cells["B1"]).toBe("50000");
    expect(pasted.doc.formats?.["B1"]).toBe("idr");
  });
});

describe("spreadsheet column auto-fit width", () => {
  test("clamps empty columns to MIN_COL_WIDTH and widens up to MAX_COL_WIDTH for wide text and IDR values", () => {
    const doc = createEmptySheet();
    doc.cells["B1"] = "1500000000";
    doc.formats = { B1: "idr" };
    doc.cells["C1"] = "Keterangan transaksi pengeluaran operasional kantor bulanan yang cukup panjang sekali";
    doc.cells["D1"] = "X".repeat(200);
    const evalMap = evaluateSheet(doc);

    const emptyWidth = computeAutoFitColumnWidth(doc, evalMap, 0);
    expect(emptyWidth).toBe(MIN_COL_WIDTH);

    const idrWidth = computeAutoFitColumnWidth(doc, evalMap, 1);
    expect(idrWidth).toBeGreaterThan(128);

    const wideWidth = computeAutoFitColumnWidth(doc, evalMap, 2);
    expect(wideWidth).toBeGreaterThan(420);
    expect(wideWidth).toBeLessThanOrEqual(MAX_COL_WIDTH);

    const cappedWidth = computeAutoFitColumnWidth(doc, evalMap, 3);
    expect(cappedWidth).toBe(MAX_COL_WIDTH);

    const multi = autoFitColumns(doc, evalMap, [0, 1, 2]);
    expect(multi.changed).toBe(true);
    expect(multi.doc.columns[0]).toBe(emptyWidth);
    expect(multi.doc.columns[1]).toBe(idrWidth);
    expect(multi.doc.columns[2]).toBe(wideWidth);
  });
});
