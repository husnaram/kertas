import { describe, expect, test } from "bun:test";
import {
  clearCellRange,
  colIndexToLabel,
  colLabelToIndex,
  createEmptySheet,
  evaluateSheet,
  formatRangeRef,
  isCellInRange,
  normalizeRange,
  parseCsv,
  parseSheet,
  pasteMatrixIntoRange,
  serializeCsv,
  serializeSelectionTsv,
  serializeSheet,
  sheetFromCsv,
  shiftSheetAxis,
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
