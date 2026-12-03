import { describe, expect, test } from "bun:test";
import { extractMermaidBlocks } from "../src/lib/mermaidExport";
import { markdownToTypst } from "../src/lib/markdownToTypst";
import { previewPublishUrl, slugifyNoteName, type PublishedNoteEntry } from "../src/lib/publish";
import { markdownToPublishedHtml, spreadsheetToPublishedHtml } from "../src/lib/publishHtml";
import { createEmptySheet, evaluateSheet, normalizeRange, sheetFromCsv } from "../src/lib/spreadsheet";
import {
  resolveSheetPrintSlice,
  resolveUsedSheetRange,
  spreadsheetToPrintHtml,
  spreadsheetToTypst,
} from "../src/lib/spreadsheetPrint";

describe("Markdown Export to Typst PDF", () => {
  test("converts frontmatter title, formatting, tables, checklists, math, local images, and Mermaid SVGs", () => {
    const md = [
      "---",
      "title: Ringkasan Proyek",
      "---",
      "",
      "Paragraf dengan **tebal**, *miring*, dan $a^2 + b^2 = c^2$.",
      "",
      "- [x] Selesai",
      "- [ ] Belum",
      "",
      "| Item | Nilai |",
      "| :--- | ---: |",
      "| Kas | 1000 |",
      "",
      "![Chart|240](attachments/chart.png)",
      "",
      "```mermaid",
      "graph TD;",
      "  A-->B;",
      "```",
    ].join("\n");

    const mermaidSvgs = new Map([["graph TD;\n  A-->B;", "<svg><text>Diagram</text></svg>"]]);
    const out = markdownToTypst(md, {
      notePath: "/vault/notes/ringkasan.md",
      rootPath: "/vault",
      vaultFiles: ["/vault/notes/ringkasan.md", "/vault/notes/attachments/chart.png"],
      vaultNotes: ["/vault/notes/ringkasan.md"],
      mermaidSvgs,
    });

    expect(out.typstSource).toContain("= Ringkasan Proyek");
    expect(out.typstSource).toContain("#strong[tebal]");
    expect(out.typstSource).toContain("#emph[miring]");
    expect(out.typstSource).toContain("$a^2 + b^2 = c^2$");
    expect(out.typstSource).toContain("- [x] Selesai");
    expect(out.typstSource).toContain("#table(");
    expect(out.typstSource).toContain('#image("/notes/attachments/chart.png", width: 240pt)');
    expect(out.typstSource).toContain('#image("/.kertas-export/mermaid-0.svg", width: 100%)');
    expect(out.virtualAssets[".kertas-export/mermaid-0.svg"]).toBe("<svg><text>Diagram</text></svg>");
  });

  test("extracts unique mermaid diagram blocks", () => {
    const md = "```mermaid\ngraph LR\nA-->B\n```\n\n```ts\nconst x = 1;\n```\n";
    expect(extractMermaidBlocks(md)).toEqual(["graph LR\nA-->B"]);
  });
});

describe("Spreadsheet Export PDF and Selection/Full-Sheet Print", () => {
  test("slices entire used range or active multi-cell selection cleanly", () => {
    const doc = sheetFromCsv("Nama,Q1,Q2\nAlpha,10,20\nBeta,30,40");
    doc.cells["D3"] = "=SUM(B3:C3)";
    const evaluated = evaluateSheet(doc);
    const sel = normalizeRange({ col: 1, row: 1 }, { col: 3, row: 2 });

    expect(resolveUsedSheetRange(doc)).toEqual({ startCol: 0, endCol: 3, startRow: 0, endRow: 2 });

    const selSlice = resolveSheetPrintSlice(doc, evaluated, sel, {
      scope: "selection",
      orientation: "auto",
      showGridlines: true,
      showHeaders: true,
    });
    expect(selSlice.colHeaders).toEqual(["B", "C", "D"]);
    expect(selSlice.rows.map((r) => r.rowLabel)).toEqual([2, 3]);
    expect(selSlice.rows[1].cells[2].display).toBe("70");
    expect(selSlice.resolvedOrientation).toBe("portrait");

    const sheetTypst = spreadsheetToTypst(doc, evaluated, "Laporan", sel, {
      scope: "sheet",
      orientation: "landscape",
      showGridlines: true,
      showHeaders: true,
    });
    expect(sheetTypst).toContain("flipped: true");
    expect(sheetTypst).toContain("table.header(");
    expect(sheetTypst).toContain("70");

    const printHtml = spreadsheetToPrintHtml(doc, evaluated, "Laporan <Q1>", sel, {
      scope: "selection",
      orientation: "portrait",
      showGridlines: false,
      showHeaders: false,
    });
    expect(printHtml.html).toContain("sheet-print-plain");
    expect(printHtml.html).toContain("Laporan &lt;Q1&gt;");
    expect(printHtml.html).not.toContain("<th>B</th>");
  });

  test("auto orientation switches empty/narrow vs wide (>=6 cols) sheets", () => {
    const doc = createEmptySheet();
    doc.cells["A1"] = "1";
    doc.cells["F1"] = "6";
    const evaluated = evaluateSheet(doc);
    const slice = resolveSheetPrintSlice(
      doc,
      evaluated,
      { startCol: 0, endCol: 0, startRow: 0, endRow: 0 },
      {
        scope: "sheet",
        orientation: "auto",
        showGridlines: true,
        showHeaders: true,
      }
    );
    expect(slice.resolvedOrientation).toBe("landscape");
  });
});

describe("Publish to Web HTML generation & slug helpers", () => {
  test("slugifies note names and builds clean preview URLs", () => {
    expect(slugifyNoteName("Catatan Rapat Q1.md")).toBe("catatan-rapat-q1");
    expect(slugifyNoteName("Keuangan 2026.sheet.json")).toBe("keuangan-2026");
    expect(
      previewPublishUrl(
        { publicBaseUrl: "https://pub.example.com/", prefix: "/notes/" },
        "Laporan.typ",
        "typst"
      )
    ).toBe("https://pub.example.com/notes/laporan.pdf");
  });

  test("renders Markdown to safe static HTML with active wikilinks, assets, and XSS protection", async () => {
    const publishedNotes: PublishedNoteEntry[] = [
      {
        path: "/vault/target.md",
        relPath: "target.md",
        noteKind: "markdown",
        slug: "target",
        remoteKey: "target.html",
        assetKeys: [],
        publicUrl: "https://pub.example.com/target.html",
        publishedAtMs: 1,
      },
    ];

    const md = [
      "# Judul <script>alert(1)</script>",
      "",
      "Lihat [[target|Catatan Target]] dan [[belum-publish]].",
      "Klik [unsafe](javascript:alert(1)) atau [aman](https://example.com).",
      "",
      "![Foto](attachments/foto.png)",
    ].join("\n");

    const result = await markdownToPublishedHtml({
      markdown: md,
      notePath: "/vault/index.md",
      noteTitle: "Index",
      slug: "index",
      rootPath: "/vault",
      vaultFiles: ["/vault/index.md", "/vault/attachments/foto.png"],
      vaultNotes: ["/vault/index.md", "/vault/target.md"],
      publishedNotes,
    });

    expect(result.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(result.html).not.toContain('href="javascript:');
    expect(result.html).toContain('href="https://pub.example.com/target.html"');
    expect(result.html).toContain('<span class="kertas-wikilink">belum-publish</span>');
    expect(result.html).toContain('src="_assets/index/foto.png"');
    expect(result.assets).toEqual([
      { vaultPath: "/vault/attachments/foto.png", remoteKey: "_assets/index/foto.png" },
    ]);
  });

  test("renders spreadsheet as responsive read-only HTML", () => {
    const doc = sheetFromCsv("Barang,Qty\nKertas,5");
    const evaluated = evaluateSheet(doc);
    const html = spreadsheetToPublishedHtml({ doc, evaluated, title: "Stok" });
    expect(html).toContain("kertas-sheet-table");
    expect(html).toContain("Stok — Kertas");
    expect(html).toContain(">5</td>");
  });

  test("renders IDR accounting format in Typst PDF, Print HTML, and Published HTML", () => {
    const doc = createEmptySheet();
    doc.cells["A1"] = "1500000";
    doc.cells["A2"] = "-250000";
    doc.cells["A3"] = "0";
    doc.formats = { A1: "idr", A2: "idr", A3: "idr" };
    const evaluated = evaluateSheet(doc);
    const sel = { startCol: 0, endCol: 0, startRow: 0, endRow: 2 };

    const typst = spreadsheetToTypst(doc, evaluated, "Keuangan", sel, {
      scope: "sheet",
      orientation: "portrait",
      showGridlines: true,
      showHeaders: false,
    });
    expect(typst).toContain("#box(width: 100%)[Rp #h(1fr) 1.500.000]");
    expect(typst).toContain("#box(width: 100%)[Rp #h(1fr) (250.000)]");
    expect(typst).toContain("#box(width: 100%)[Rp #h(1fr) -]");

    const printHtml = spreadsheetToPrintHtml(doc, evaluated, "Keuangan", sel, {
      scope: "sheet",
      orientation: "portrait",
      showGridlines: true,
      showHeaders: true,
    });
    expect(printHtml.html).toContain('class="sheet-acct"');
    expect(printHtml.html).toContain("<span>Rp</span><span>1.500.000</span>");
    expect(printHtml.html).toContain("<span>Rp</span><span>(250.000)</span>");
    expect(printHtml.html).toContain("<span>Rp</span><span>-</span>");

    const pubHtml = spreadsheetToPublishedHtml({ doc, evaluated, title: "Keuangan" });
    expect(pubHtml).toContain('class="kertas-sheet-acct"');
    expect(pubHtml).toContain("<span>Rp</span><span>1.500.000</span>");
  });
});
