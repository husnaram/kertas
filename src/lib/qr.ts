/**
 * Pure TypeScript QR Code (ISO/IEC 18004 Model 2, Error Correction L, Versions 1..22)
 * matrix & SVG generator for Device Pairing QR codes without external runtime deps.
 */

type EcBlockSpec = readonly [
  ecPerBlock: number,
  g1Blocks: number,
  g1Data: number,
  g2Blocks: number,
  g2Data: number,
];

// ISO/IEC 18004 Level L table for Versions 1..22 (byte capacity up to 1,003 bytes).
const LEVEL_L_SPECS: readonly EcBlockSpec[] = [
  [7, 1, 19, 0, 0], // V1
  [10, 1, 34, 0, 0], // V2
  [15, 1, 55, 0, 0], // V3
  [20, 1, 80, 0, 0], // V4
  [26, 1, 108, 0, 0], // V5
  [18, 2, 68, 0, 0], // V6
  [20, 2, 78, 0, 0], // V7
  [24, 2, 97, 0, 0], // V8
  [30, 2, 116, 0, 0], // V9
  [18, 2, 68, 2, 69], // V10
  [20, 4, 81, 0, 0], // V11
  [24, 2, 92, 2, 93], // V12
  [26, 4, 107, 0, 0], // V13
  [30, 3, 115, 1, 116], // V14
  [22, 5, 87, 1, 88], // V15
  [24, 5, 98, 1, 99], // V16
  [28, 1, 107, 5, 108], // V17
  [30, 5, 120, 1, 121], // V18
  [28, 3, 113, 4, 114], // V19
  [28, 3, 107, 5, 108], // V20
  [28, 4, 116, 4, 117], // V21
  [28, 2, 111, 7, 112], // V22
];

const ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
  [], // V1
  [6, 18], // V2
  [6, 22], // V3
  [6, 26], // V4
  [6, 30], // V5
  [6, 34], // V6
  [6, 22, 38], // V7
  [6, 24, 42], // V8
  [6, 26, 46], // V9
  [6, 28, 50], // V10
  [6, 30, 54], // V11
  [6, 32, 58], // V12
  [6, 34, 62], // V13
  [6, 26, 46, 66], // V14
  [6, 26, 48, 70], // V15
  [6, 26, 50, 74], // V16
  [6, 30, 54, 78], // V17
  [6, 30, 56, 82], // V18
  [6, 30, 58, 86], // V19
  [6, 34, 62, 90], // V20
  [6, 28, 50, 72, 94], // V21
  [6, 26, 50, 74, 98], // V22
];

// GF(256) with primitive polynomial 0x11D.
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

function pickVersion(byteLen: number): number {
  for (let v = 1; v <= LEVEL_L_SPECS.length; v++) {
    const [, g1, d1, g2, d2] = LEVEL_L_SPECS[v - 1];
    const totalData = g1 * d1 + g2 * d2;
    const countBits = v >= 10 ? 16 : 8;
    const capacityBits = totalData * 8;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= capacityBits) return v;
  }
  throw new Error(`QR payload (${byteLen} bytes) exceeds supported pairing QR capacity`);
}

function encodeCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const [ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = LEVEL_L_SPECS[version - 1];
  const totalData = g1Blocks * g1Data + g2Blocks * g2Data;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  // Byte mode indicator (0100) + character count.
  pushBits(0b0100, 4);
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = totalData * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bits.length < maxBits) {
    pushBits(padBytes[padIdx % 2], 8);
    padIdx++;
  }

  const dataBytes = new Uint8Array(totalData);
  for (let i = 0; i < totalData; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
    dataBytes[i] = v;
  }

  // Split into blocks + compute Reed-Solomon EC codewords.
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < g1Blocks; b++) {
    const slice = dataBytes.slice(offset, offset + g1Data);
    offset += g1Data;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEcc(slice, ecPerBlock));
  }
  for (let b = 0; b < g2Blocks; b++) {
    const slice = dataBytes.slice(offset, offset + g2Data);
    offset += g2Data;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEcc(slice, ecPerBlock));
  }

  // Interleave data codewords, then EC codewords.
  const totalOut = totalData + (g1Blocks + g2Blocks) * ecPerBlock;
  const out = new Uint8Array(totalOut);
  let idx = 0;
  const maxDataLen = Math.max(g1Data, g2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out[idx++] = blk[i];
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) out[idx++] = blk[i];
  }
  return out;
}

function bchFormat(mask: number): number {
  // Error correction Level L indicator = 0b01.
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >> bit) & 1) rem ^= 0x537 << (bit - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersion(version: number): number {
  let rem = version << 12;
  for (let bit = 17; bit >= 12; bit--) {
    if ((rem >> bit) & 1) rem ^= 0x1f25 << (bit - 12);
  }
  return (version << 12) | rem;
}

function createFunctionGrid(version: number): { size: number; grid: Int8Array; isFunc: Uint8Array } {
  const size = 17 + 4 * version;
  const grid = new Int8Array(size * size);
  const isFunc = new Uint8Array(size * size);
  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r * size + c] = dark ? 1 : 0;
    isFunc[r * size + c] = 1;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const dist = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
        const dark = dist !== 2 && dist <= 3;
        setFn(top + dy, left + dx, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns.
  const centers = ALIGNMENT_CENTERS[version - 1];
  for (const cy of centers) {
    for (const cx of centers) {
      if ((cy <= 8 && cx <= 8) || (cy <= 8 && cx >= size - 8) || (cy >= size - 8 && cx <= 8)) {
        continue;
      }
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFn(cy + dy, cx + dx, dist === 2 || dist === 0);
        }
      }
    }
  }

  // Timing patterns.
  for (let i = 8; i < size - 8; i++) {
    if (!isFunc[6 * size + i]) setFn(6, i, i % 2 === 0);
    if (!isFunc[i * size + 6]) setFn(i, 6, i % 2 === 0);
  }

  // Dark module + format reservation.
  setFn(4 * version + 9, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (!isFunc[8 * size + i]) setFn(8, i, false);
    if (!isFunc[i * size + 8]) setFn(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, size - 1 - i, false);
    if (i < 7) setFn(size - 1 - i, 8, false);
  }

  // Version bits (Versions >= 7).
  if (version >= 7) {
    const bits = bchVersion(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  return { size, grid, isFunc };
}

function drawFormat(grid: Int8Array, size: number, mask: number) {
  const fmt = bchFormat(mask);
  for (let i = 0; i < 15; i++) {
    const dark = ((fmt >> i) & 1) === 1 ? 1 : 0;
    // Copy 1: top-left around finder.
    if (i < 6) grid[8 * size + i] = dark;
    else if (i < 8) grid[8 * size + (i + 1)] = dark;
    else grid[8 * size + (size - 15 + i)] = dark;

    // Copy 2: vertical around top-left / bottom-left.
    if (i < 7) grid[(size - 1 - i) * size + 8] = dark;
    else if (i === 7) grid[8 * size + 8] = dark;
    else if (i === 8) grid[7 * size + 8] = dark;
    else grid[(14 - i) * size + 8] = dark;
  }
}

function applyMaskRule(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function penaltyScore(grid: Int8Array, size: number): number {
  let score = 0;
  const runPenalty = (get: (a: number, b: number) => number) => {
    for (let i = 0; i < size; i++) {
      let runColor = -1;
      let runLen = 0;
      for (let j = 0; j < size; j++) {
        const val = get(i, j);
        if (val === runColor) {
          runLen++;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runColor = val;
          runLen = 1;
        }
      }
    }
  };
  runPenalty((r, c) => grid[r * size + c]);
  runPenalty((c, r) => grid[r * size + c]);

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r * size + c];
      if (
        v === grid[r * size + c + 1] &&
        v === grid[(r + 1) * size + c] &&
        v === grid[(r + 1) * size + c + 1]
      ) {
        score += 3;
      }
    }
  }
  return score;
}

/** Encodes UTF-8 `text` as a boolean QR code matrix (`true` = dark module). */
export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = pickVersion(bytes.length);
  const codewords = encodeCodewords(bytes, version);
  const { size, grid: baseGrid, isFunc } = createFunctionGrid(version);

  // Place data bits in zig-zag columns.
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  const placed = new Int8Array(baseGrid);
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunc[y * size + x] && bitIdx < totalBits) {
          const byte = codewords[bitIdx >> 3];
          placed[y * size + x] = (byte >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
      }
    }
  }

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestGrid = placed;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = new Int8Array(placed);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r * size + c] && applyMaskRule(mask, r, c)) {
          candidate[r * size + c] ^= 1;
        }
      }
    }
    drawFormat(candidate, size, mask);
    const s = penaltyScore(candidate, size);
    if (s < bestScore) {
      bestScore = s;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  void bestMask;
  const rows: boolean[][] = [];
  for (let r = 0; r < size; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < size; c++) {
      row.push(bestGrid[r * size + c] === 1);
    }
    rows.push(row);
  }
  return rows;
}

/** Renders a clean scannable SVG string for `text` with a 4-module quiet zone. */
export function renderQrSvg(text: string): string {
  const matrix = encodeQrMatrix(text);
  const quiet = 4;
  const dim = matrix.length + quiet * 2;
  const parts: string[] = [];
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (matrix[r][c]) {
        parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="#ffffff"/><path d="${parts.join("")}" fill="#09090b"/></svg>`;
}

export const QR_TABLE_INTERNAL = { LEVEL_L_SPECS, ALIGNMENT_CENTERS, bchFormat, bchVersion };
