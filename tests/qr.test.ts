import { describe, expect, test } from "bun:test";
import { encodeQrMatrix, QR_TABLE_INTERNAL, renderQrSvg } from "../src/lib/qr";

function countNonFunctionModules(version: number): number {
  const size = 17 + 4 * version;
  const total = size * size;
  const findersAndSeparators = 3 * 64;
  const timing = 2 * (size - 16);
  const darkPlusFormat = 31;
  const versionBits = version >= 7 ? 36 : 0;
  const k = QR_TABLE_INTERNAL.ALIGNMENT_CENTERS[version - 1].length;
  const align = k === 0 ? 0 : 25 * (k * k - 3) - 10 * (k - 2);
  return total - findersAndSeparators - timing - darkPlusFormat - versionBits - align;
}

describe("QR code generator", () => {
  test("Level L block tables match exact free module count across Versions 1..22", () => {
    for (let v = 1; v <= QR_TABLE_INTERNAL.LEVEL_L_SPECS.length; v++) {
      const [ec, g1, d1, g2, d2] = QR_TABLE_INTERNAL.LEVEL_L_SPECS[v - 1];
      const tableTotalCodewords = g1 * (d1 + ec) + g2 * (d2 + ec);
      const geometryCodewords = Math.floor(countNonFunctionModules(v) / 8);
      expect(tableTotalCodewords).toBe(geometryCodewords);
    }
  });

  test("BCH format matches known ISO vector", () => {
    // Level L (01), mask 0 (000) -> 0x77C4 in ISO 18004 Annex C.
    expect(QR_TABLE_INTERNAL.bchFormat(0)).toBe(0x77c4);
  });

  test("renders valid square matrix and SVG for long pairing payload", () => {
    const token = "kertas-pair:v1:" + "A".repeat(480);
    const matrix = encodeQrMatrix(token);
    expect(matrix.length).toBe(matrix[0].length);
    // Top-left 7x7 finder outer border must be dark.
    expect(matrix[0][0]).toBe(true);
    expect(matrix[0][6]).toBe(true);
    expect(matrix[6][0]).toBe(true);
    expect(matrix[1][1]).toBe(false);

    const svg = renderQrSvg(token);
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain('fill="#09090b"');
  });
});
