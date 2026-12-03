import { stripNoteExt } from "./noteScope";
import { fileNameOf, relativePath } from "./media";
import { directoryOf, isLocalImageTarget, resolveLocalImagePath } from "./markdown/sources";
import { readEmbed, readWikiLink, resolveEmbed, resolveWikiLink } from "./markdown/wikiLinks";

export interface MarkdownToTypstOptions {
  notePath: string;
  rootPath: string | null;
  vaultFiles: readonly string[];
  vaultNotes: readonly string[];
  /** Pre-rendered Mermaid SVG map (`diagram source -> svg markup`). */
  mermaidSvgs?: ReadonlyMap<string, string>;
}

export interface MarkdownTypstDocument {
  typstSource: string;
  /** In-memory virtual files mapped cleanly to `.kertas-export/...` inside Rust Typst world. */
  virtualAssets: Record<string, string>;
}

function escapeTypstText(text: string): string {
  return text.replace(/([\\#*_$[\]<>@`"~])/g, "\\$1");
}

function escapeTypstString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function rawBacktickFence(code: string): string {
  let maxRun = 2;
  const matches = code.match(/`+/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > maxRun) maxRun = m.length;
    }
  }
  return "`".repeat(maxRun + 1);
}

interface ParsedFrontmatter {
  title: string | null;
  bodyStartLine: number;
}

function extractFrontmatter(lines: string[]): ParsedFrontmatter {
  if (lines.length < 2 || lines[0].trim() !== "---") {
    return { title: null, bodyStartLine: 0 };
  }
  const limit = Math.min(lines.length, 200);
  for (let i = 1; i < limit; i++) {
    if (lines[i].trim() === "---") {
      let title: string | null = null;
      for (let j = 1; j < i; j++) {
        const m = /^title\s*:\s*(.+)$/i.exec(lines[j]);
        if (m) {
          title = m[1].trim().replace(/^["']|["']$/g, "") || null;
          break;
        }
      }
      return { title, bodyStartLine: i + 1 };
    }
  }
  return { title: null, bodyStartLine: 0 };
}

function toTypstMathExpr(tex: string): string {
  const clean = tex.trim();
  return clean ? `$${clean}$` : "";
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  const stripped = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < stripped.length; i++) {
    if (stripped[i] === "\\" && stripped[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (stripped[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += stripped[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparator(line: string): ("left" | "center" | "right")[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const aligns: ("left" | "center" | "right")[] = [];
  for (const cell of cells) {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    if (cell.startsWith(":") && cell.endsWith(":")) aligns.push("center");
    else if (cell.endsWith(":")) aligns.push("right");
    else aligns.push("left");
  }
  return aligns;
}

function formatInlineTypst(
  text: string,
  ctx: {
    noteDir: string;
    rootPath: string | null;
    vaultFiles: readonly string[];
    vaultNotes: readonly string[];
  }
): string {
  let out = "";
  let i = 0;

  while (i < text.length) {
    // Escaped character
    if (text[i] === "\\" && i + 1 < text.length) {
      out += escapeTypstText(text[i + 1]);
      i += 2;
      continue;
    }

    // Inline code (`...`)
    if (text[i] === "`") {
      const tickMatch = /^(`+)/.exec(text.slice(i));
      const len = tickMatch ? tickMatch[1].length : 1;
      const closeIdx = text.indexOf("`".repeat(len), i + len);
      if (closeIdx !== -1) {
        const inner = text.slice(i + len, closeIdx);
        const fence = rawBacktickFence(inner);
        out += `${fence}${inner}${fence}`;
        i = closeIdx + len;
        continue;
      }
    }

    // Inline math ($...$)
    if (text[i] === "$" && text[i + 1] !== "$") {
      const closeIdx = text.indexOf("$", i + 1);
      if (closeIdx > i + 1 && !text.slice(i + 1, closeIdx).includes("\n")) {
        const expr = text.slice(i + 1, closeIdx);
        out += toTypstMathExpr(expr);
        i = closeIdx + 1;
        continue;
      }
    }

    // Wiki embed ![[target|width]] inline or block
    if (text.startsWith("![[", i)) {
      const closeIdx = text.indexOf("]]", i + 3);
      if (closeIdx !== -1) {
        const parsed = readEmbed(text.slice(i + 3, closeIdx));
        const resolved =
          ctx.rootPath && parsed.target
            ? resolveEmbed(parsed.target, ctx.vaultFiles, ctx.rootPath, ctx.noteDir)
            : null;
        if (resolved && ctx.rootPath && isLocalImageTarget(resolved)) {
          const rel = relativePath(ctx.rootPath, resolved).replace(/^\/+/, "");
          const widthArg = parsed.width ? `, width: ${parsed.width}pt` : "";
          out += `#image("/${escapeTypstString(rel)}"${widthArg})`;
        } else {
          out += escapeTypstText(`[${parsed.alt ?? parsed.target}]`);
        }
        i = closeIdx + 2;
        continue;
      }
    }

    // Markdown image ![alt](url)
    if (text.startsWith("![", i)) {
      const m = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(text.slice(i));
      if (m) {
        const altRaw = m[1];
        const url = m[2];
        const local = resolveLocalImagePath(url, ctx.noteDir);
        if (local && ctx.rootPath && isLocalImageTarget(local)) {
          const rel = relativePath(ctx.rootPath, local).replace(/^\/+/, "");
          const sizeMatch = /\|(\d+)\s*$/.exec(altRaw);
          const widthArg = sizeMatch ? `, width: ${sizeMatch[1]}pt` : "";
          out += `#image("/${escapeTypstString(rel)}"${widthArg})`;
        } else {
          const cleanAlt = altRaw.replace(/\|\d+\s*$/, "").trim() || url;
          out += escapeTypstText(`[Image: ${cleanAlt}]`);
        }
        i += m[0].length;
        continue;
      }
    }

    // WikiLink [[note#heading|label]]
    if (text.startsWith("[[", i)) {
      const closeIdx = text.indexOf("]]", i + 2);
      if (closeIdx !== -1) {
        const wiki = readWikiLink(text.slice(i + 2, closeIdx));
        const targetNote =
          ctx.rootPath && wiki.target
            ? resolveWikiLink(wiki.target, [...ctx.vaultNotes], ctx.rootPath, ctx.noteDir)
            : null;
        const label =
          wiki.label ??
          (targetNote ? stripNoteExt(fileNameOf(targetNote)) : wiki.target || wiki.heading || "");
        out += `#text(fill: rgb("#2563eb"))[${escapeTypstText(label)}]`;
        i = closeIdx + 2;
        continue;
      }
    }

    // Markdown link [label](url)
    if (text[i] === "[") {
      const m = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+)(?:\s+"[^"]*")?\)/.exec(text.slice(i));
      if (m) {
        const inner = formatInlineTypst(m[1], ctx);
        out += `#link("${escapeTypstString(m[2])}")[${inner}]`;
        i += m[0].length;
        continue;
      }
    }

    // Bold (**...** or __...__)
    const boldMatch = /^(\*\*|__)([\s\S]+?)\1/.exec(text.slice(i));
    if (boldMatch) {
      out += `#strong[${formatInlineTypst(boldMatch[2], ctx)}]`;
      i += boldMatch[0].length;
      continue;
    }

    // Italic (*...* or _..._)
    const italicMatch = /^(\*|_)([^*_\n]+?)\1/.exec(text.slice(i));
    if (italicMatch) {
      out += `#emph[${formatInlineTypst(italicMatch[2], ctx)}]`;
      i += italicMatch[0].length;
      continue;
    }

    // Strikethrough (~~...~~)
    const strikeMatch = /^~~([\s\S]+?)~~/.exec(text.slice(i));
    if (strikeMatch) {
      out += `#strike[${formatInlineTypst(strikeMatch[1], ctx)}]`;
      i += strikeMatch[0].length;
      continue;
    }

    out += escapeTypstText(text[i]);
    i++;
  }

  return out;
}

/**
 * Converts a Markdown note into a self-contained Typst document ready for PDF compilation.
 */
export function markdownToTypst(markdown: string, options: MarkdownToTypstOptions): MarkdownTypstDocument {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const { title: frontmatterTitle, bodyStartLine } = extractFrontmatter(lines);
  const noteDir = directoryOf(options.notePath);
  const ctx = {
    noteDir,
    rootPath: options.rootPath,
    vaultFiles: options.vaultFiles,
    vaultNotes: options.vaultNotes,
  };

  const virtualAssets: Record<string, string> = {};
  const bodyBlocks: string[] = [];
  let mermaidCount = 0;

  if (frontmatterTitle) {
    bodyBlocks.push(`= ${escapeTypstText(frontmatterTitle)}`);
  }

  let idx = bodyStartLine;
  while (idx < lines.length) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (!trimmed) {
      idx++;
      continue;
    }

    // Fenced code blocks & Mermaid diagrams
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const lang = fenceMatch[2].trim();
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      const codeLines: string[] = [];
      idx++;
      while (idx < lines.length && !closeRe.test(lines[idx])) {
        codeLines.push(lines[idx]);
        idx++;
      }
      if (idx < lines.length) idx++;

      const codeText = codeLines.join("\n");
      if (lang.toLowerCase() === "mermaid") {
        const svg = options.mermaidSvgs?.get(codeText.trim());
        if (svg) {
          const assetKey = `.kertas-export/mermaid-${mermaidCount++}.svg`;
          virtualAssets[assetKey] = svg;
          bodyBlocks.push(`#align(center)[#image("/${assetKey}", width: 100%)]`);
          continue;
        }
      }
      const fence = rawBacktickFence(codeText);
      const langTag = lang && /^[A-Za-z0-9_-]+$/.test(lang) ? lang : "";
      bodyBlocks.push(`${fence}${langTag}\n${codeText}\n${fence}`);
      continue;
    }

    // Block math ($$ ... $$)
    if (trimmed.startsWith("$$")) {
      if (trimmed.endsWith("$$") && trimmed.length > 4) {
        const expr = trimmed.slice(2, -2).trim();
        bodyBlocks.push(`$ ${expr} $`);
        idx++;
        continue;
      }
      const mathLines: string[] = [trimmed.slice(2)];
      idx++;
      while (idx < lines.length) {
        const nextLine = lines[idx];
        const endPos = nextLine.indexOf("$$");
        if (endPos !== -1) {
          mathLines.push(nextLine.slice(0, endPos));
          idx++;
          break;
        }
        mathLines.push(nextLine);
        idx++;
      }
      const expr = mathLines.join("\n").trim();
      bodyBlocks.push(`$ ${expr} $`);
      continue;
    }

    // Headings (# .. ######)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = "=".repeat(headingMatch[1].length);
      bodyBlocks.push(`${level} ${formatInlineTypst(headingMatch[2], ctx)}`);
      idx++;
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)\s*$/.test(trimmed)) {
      bodyBlocks.push(`#line(length: 100%, stroke: 0.5pt + rgb("#d4d4d8"))`);
      idx++;
      continue;
    }

    // Markdown table
    if (trimmed.includes("|") && idx + 1 < lines.length) {
      const aligns = isTableSeparator(lines[idx + 1]);
      if (aligns) {
        const headerCells = splitTableRow(line);
        const colCount = Math.max(headerCells.length, aligns.length);
        const bodyRows: string[][] = [];
        idx += 2;
        while (idx < lines.length && lines[idx].trim().includes("|") && lines[idx].trim() !== "") {
          bodyRows.push(splitTableRow(lines[idx]));
          idx++;
        }

        const alignExpr = aligns
          .slice(0, colCount)
          .map((a) => a)
          .join(", ");
        const cellsTypst: string[] = [];
        for (let c = 0; c < colCount; c++) {
          cellsTypst.push(`[#strong[${formatInlineTypst(headerCells[c] ?? "", ctx)}]]`);
        }
        for (const row of bodyRows) {
          for (let c = 0; c < colCount; c++) {
            cellsTypst.push(`[${formatInlineTypst(row[c] ?? "", ctx)}]`);
          }
        }
        bodyBlocks.push(
          `#table(\n  columns: ${colCount},\n  align: (${alignExpr}${aligns.length < colCount ? ", left".repeat(colCount - aligns.length) : ""}),\n  stroke: 0.5pt + rgb("#d4d4d8"),\n  fill: (_, y) => if y == 0 { rgb("#f4f4f5") } else { white },\n  inset: 6pt,\n  ${cellsTypst.join(",\n  ")}\n)`
        );
        continue;
      }
    }

    // Blockquote
    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = [];
      while (idx < lines.length && /^\s*>/.test(lines[idx])) {
        quoteLines.push(lines[idx].replace(/^\s*>\s?/, ""));
        idx++;
      }
      const rendered = quoteLines.map((q) => formatInlineTypst(q, ctx)).join(" \\\n");
      bodyBlocks.push(
        `#block(stroke: (left: 2.5pt + rgb("#94a3b8")), inset: (left: 10pt, y: 4pt))[#text(fill: rgb("#475569"))[${rendered}]]`
      );
      continue;
    }

    // Lists & checklists
    const listMatch = /^(\s*)(?:([-*+])|(\d+[.)]))\s+(.*)$/.exec(line);
    if (listMatch) {
      const listOutput: string[] = [];
      while (idx < lines.length) {
        const cur = lines[idx];
        const m = /^(\s*)(?:([-*+])|(\d+[.)]))\s+(.*)$/.exec(cur);
        if (!m) break;
        const indentSpaces = m[1].replace(/\t/g, "  ").length;
        const indent = "  ".repeat(Math.floor(indentSpaces / 2));
        const marker = m[3] ? "+" : "-";
        let itemText = m[4];
        const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(itemText);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x";
          itemText = taskMatch[2];
          listOutput.push(
            `${indent}${marker} ${checked ? "[x]" : "[ ]"} ${formatInlineTypst(itemText, ctx)}`
          );
        } else {
          listOutput.push(`${indent}${marker} ${formatInlineTypst(itemText, ctx)}`);
        }
        idx++;
      }
      bodyBlocks.push(listOutput.join("\n"));
      continue;
    }

    // Standalone image line
    if (/^!\[[^\]]*\]\([^)]+\)\s*$/.test(trimmed) || /^!\[\[[^\]]+\]\]\s*$/.test(trimmed)) {
      bodyBlocks.push(formatInlineTypst(trimmed, ctx));
      idx++;
      continue;
    }

    // Regular paragraph (consume consecutive non-special lines)
    const paraLines: string[] = [];
    while (idx < lines.length) {
      const pLine = lines[idx];
      const pTrim = pLine.trim();
      if (
        !pTrim ||
        /^\s*(?:`{3,}|~{3,})/.test(pLine) ||
        pTrim.startsWith("$$") ||
        /^#{1,6}\s+/.test(pTrim) ||
        /^(?:---+|\*\*\*+|___+)\s*$/.test(pTrim) ||
        /^\s*>/.test(pLine) ||
        /^(\s*)(?:[-*+]|\d+[.)])\s+/.test(pLine)
      ) {
        break;
      }
      paraLines.push(formatInlineTypst(pLine, ctx));
      idx++;
    }
    if (paraLines.length > 0) {
      bodyBlocks.push(paraLines.join(" \\\n"));
    }
  }

  const preamble = `#set page(
  paper: "a4",
  margin: (x: 18mm, y: 18mm),
  footer: context [
    #set text(size: 8pt, fill: rgb("#71717a"))
    #h(1fr)
    #counter(page).display("1 / 1", both: true)
  ]
)
#set text(font: ("Inter", "Libertinus Serif", "New Computer Modern"), size: 10.5pt, fill: rgb("#18181b"))
#set par(leading: 0.72em, spacing: 1.05em)
#show heading: it => {
  set text(fill: rgb("#09090b"))
  v(0.55em)
  it
  v(0.2em)
}
#show raw.where(block: true): block.with(
  fill: rgb("#f4f4f5"),
  stroke: 0.5pt + rgb("#e4e4e7"),
  inset: 8pt,
  radius: 4pt,
  width: 100%,
)`;

  const content = bodyBlocks.join("\n\n");
  return {
    typstSource: `${preamble}\n\n${content}\n`,
    virtualAssets,
  };
}
