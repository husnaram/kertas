import { fileNameOf } from "./media";
import { stripNoteExt } from "./noteScope";
import { directoryOf, isLocalImageTarget, resolveLocalImagePath, safeExternalHref } from "./markdown/sources";
import { readEmbed, readWikiLink, resolveEmbed, resolveWikiLink } from "./markdown/wikiLinks";
import { parseSafeSvg } from "./markdown/sanitize";
import type { PublishAssetInput, PublishedNoteEntry } from "./publish";
import { EvaluatedCell, SheetDocument, colIndexToLabel, formatCellRef } from "./spreadsheet";
import { resolveUsedSheetRange } from "./spreadsheetPrint";

export interface PublishedMarkdownResult {
  html: string;
  assets: PublishAssetInput[];
}

export type MathSvgRenderer = (source: string, block: boolean) => Promise<string | null>;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeInlineSvgMarkup(rawSvg: string): string | null {
  if (typeof DOMParser === "undefined") {
    return rawSvg.includes("<svg") ? rawSvg : null;
  }
  const el = parseSafeSvg(rawSvg);
  return el ? el.outerHTML : null;
}

function stripFrontmatter(lines: string[]): { title: string | null; startLine: number } {
  if (lines.length < 2 || lines[0].trim() !== "---") {
    return { title: null, startLine: 0 };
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
      return { title, startLine: i + 1 };
    }
  }
  return { title: null, startLine: 0 };
}

function splitTableRow(line: string): string[] {
  const stripped = line.trim().replace(/^\|/, "").replace(/\|$/, "");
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

function parseTableAligns(line: string): ("left" | "center" | "right")[] | null {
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

interface InlineRenderContext {
  slug: string;
  noteDir: string;
  rootPath: string | null;
  vaultFiles: readonly string[];
  vaultNotes: readonly string[];
  publishedByPath: ReadonlyMap<string, PublishedNoteEntry>;
  assetMap: Map<string, string>;
  mathHtmlByKey: ReadonlyMap<string, string>;
}

function registerLocalAsset(vaultPath: string, ctx: InlineRenderContext): string {
  const existing = ctx.assetMap.get(vaultPath);
  if (existing) return existing;
  const baseName = fileNameOf(vaultPath)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const cleanName = baseName || `asset-${ctx.assetMap.size + 1}`;
  const used = new Set(ctx.assetMap.values());
  let candidate = `_assets/${ctx.slug}/${cleanName}`;
  let idx = 2;
  while (used.has(candidate)) {
    candidate = `_assets/${ctx.slug}/${idx++}-${cleanName}`;
  }
  ctx.assetMap.set(vaultPath, candidate);
  return candidate;
}

function renderInlineHtml(text: string, ctx: InlineRenderContext): string {
  let out = "";
  let i = 0;

  while (i < text.length) {
    if (text[i] === "\\" && i + 1 < text.length) {
      out += escapeHtml(text[i + 1]);
      i += 2;
      continue;
    }

    if (text[i] === "`") {
      const tickMatch = /^(`+)/.exec(text.slice(i));
      const len = tickMatch ? tickMatch[1].length : 1;
      const closeIdx = text.indexOf("`".repeat(len), i + len);
      if (closeIdx !== -1) {
        out += `<code>${escapeHtml(text.slice(i + len, closeIdx))}</code>`;
        i = closeIdx + len;
        continue;
      }
    }

    if (text[i] === "$" && text[i + 1] !== "$") {
      const closeIdx = text.indexOf("$", i + 1);
      if (closeIdx > i + 1 && !text.slice(i + 1, closeIdx).includes("\n")) {
        const expr = text.slice(i + 1, closeIdx).trim();
        const svg = ctx.mathHtmlByKey.get(`inline:${expr}`);
        out += svg ? `<span class="kertas-math-inline">${svg}</span>` : `<code>${escapeHtml(expr)}</code>`;
        i = closeIdx + 1;
        continue;
      }
    }

    if (text.startsWith("![[", i)) {
      const closeIdx = text.indexOf("]]", i + 3);
      if (closeIdx !== -1) {
        const parsed = readEmbed(text.slice(i + 3, closeIdx));
        const resolved =
          ctx.rootPath && parsed.target
            ? resolveEmbed(parsed.target, ctx.vaultFiles, ctx.rootPath, ctx.noteDir)
            : null;
        if (resolved && isLocalImageTarget(resolved)) {
          const remoteKey = registerLocalAsset(resolved, ctx);
          const styleAttr = parsed.width ? ` style="max-width: ${parsed.width}px"` : "";
          const alt = escapeHtml(parsed.alt ?? parsed.target);
          out += `<img src="${escapeHtml(remoteKey)}" alt="${alt}" loading="lazy"${styleAttr} />`;
        } else {
          out += `<span class="kertas-missing">[${escapeHtml(parsed.alt ?? parsed.target)}]</span>`;
        }
        i = closeIdx + 2;
        continue;
      }
    }

    if (text.startsWith("![", i)) {
      const m = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/.exec(text.slice(i));
      if (m) {
        const altRaw = m[1];
        const target = m[2];
        const sizeMatch = /\|(\d+)\s*$/.exec(altRaw);
        const cleanAlt = escapeHtml(altRaw.replace(/\|\d+\s*$/, "").trim());
        const styleAttr = sizeMatch ? ` style="max-width: ${sizeMatch[1]}px"` : "";
        const extHref = safeExternalHref(target);
        if (extHref) {
          out += `<img src="${escapeHtml(extHref)}" alt="${cleanAlt}" loading="lazy"${styleAttr} />`;
        } else {
          const local = resolveLocalImagePath(target, ctx.noteDir);
          if (local && isLocalImageTarget(local)) {
            const remoteKey = registerLocalAsset(local, ctx);
            out += `<img src="${escapeHtml(remoteKey)}" alt="${cleanAlt}" loading="lazy"${styleAttr} />`;
          } else {
            out += `<span class="kertas-missing">[Image: ${cleanAlt || escapeHtml(target)}]</span>`;
          }
        }
        i += m[0].length;
        continue;
      }
    }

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
        const publishedTarget = targetNote ? ctx.publishedByPath.get(targetNote) : undefined;
        if (publishedTarget) {
          const safeHref = safeExternalHref(publishedTarget.publicUrl);
          if (safeHref) {
            out += `<a href="${escapeHtml(safeHref)}" class="kertas-wikilink kertas-wikilink-active">${escapeHtml(label)}</a>`;
            i = closeIdx + 2;
            continue;
          }
        }
        out += `<span class="kertas-wikilink">${escapeHtml(label)}</span>`;
        i = closeIdx + 2;
        continue;
      }
    }

    if (text[i] === "[") {
      const m = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(text.slice(i));
      if (m) {
        const inner = renderInlineHtml(m[1], ctx);
        const safeHref = safeExternalHref(m[2]);
        out += safeHref
          ? `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${inner}</a>`
          : inner;
        i += m[0].length;
        continue;
      }
    }

    const boldMatch = /^(\*\*|__)([\s\S]+?)\1/.exec(text.slice(i));
    if (boldMatch) {
      out += `<strong>${renderInlineHtml(boldMatch[2], ctx)}</strong>`;
      i += boldMatch[0].length;
      continue;
    }

    const italicMatch = /^(\*|_)([^*_\n]+?)\1/.exec(text.slice(i));
    if (italicMatch) {
      out += `<em>${renderInlineHtml(italicMatch[2], ctx)}</em>`;
      i += italicMatch[0].length;
      continue;
    }

    const strikeMatch = /^~~([\s\S]+?)~~/.exec(text.slice(i));
    if (strikeMatch) {
      out += `<del>${renderInlineHtml(strikeMatch[1], ctx)}</del>`;
      i += strikeMatch[0].length;
      continue;
    }

    out += escapeHtml(text[i]);
    i++;
  }

  return out;
}

async function preRenderMathExpressions(
  markdown: string,
  renderer?: MathSvgRenderer
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!renderer) return out;

  const jobs: { key: string; source: string; block: boolean }[] = [];
  const seen = new Set<string>();

  const blockRe = /\$\$([\s\S]+?)\$\$/g;
  let bm: RegExpExecArray | null;
  while ((bm = blockRe.exec(markdown)) !== null) {
    const src = bm[1].trim();
    const key = `block:${src}`;
    if (src && !seen.has(key)) {
      seen.add(key);
      jobs.push({ key, source: src, block: true });
    }
  }

  const inlineRe = /(?<!\$)\$(?!\$)([^\n$]+?)\$(?!\$)/g;
  let im: RegExpExecArray | null;
  while ((im = inlineRe.exec(markdown)) !== null) {
    const src = im[1].trim();
    const key = `inline:${src}`;
    if (src && !seen.has(key)) {
      seen.add(key);
      jobs.push({ key, source: src, block: false });
    }
  }

  for (const job of jobs) {
    try {
      const svg = await renderer(job.source, job.block);
      if (svg) {
        const clean = sanitizeInlineSvgMarkup(svg);
        if (clean) out.set(job.key, clean);
      }
    } catch {
      // Fall back to plain formula source on render failure.
    }
  }
  return out;
}

function wrapStandalonePage(params: {
  title: string;
  subtitle: string;
  bodyHtml: string;
  wide?: boolean;
}): string {
  const publishedDate = new Date().toLocaleDateString("id-ID", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  return `<!DOCTYPE html>
<html lang="id" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.title)} — Kertas</title>
  <style>
    :root {
      --bg: #ffffff;
      --surface: #f8fafc;
      --border: #e2e8f0;
      --fg: #1e293b;
      --heading: #0f172a;
      --muted: #64748b;
      --accent: #2563eb;
      --code-bg: #f1f5f9;
    }
    html[data-theme="dark"] {
      --bg: #181820;
      --surface: #22222e;
      --border: rgba(255,255,255,0.1);
      --fg: #d8d8df;
      --heading: #f8fafc;
      --muted: #94a3b8;
      --accent: #60a5fa;
      --code-bg: #262635;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--fg);
      line-height: 1.7;
      transition: background 0.15s, color 0.15s;
    }
    .kertas-shell {
      max-width: ${params.wide ? "1120px" : "760px"};
      margin: 0 auto;
      padding: 2rem 1.25rem 4rem;
    }
    .kertas-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      padding-bottom: 1rem;
      margin-bottom: 2rem;
      border-bottom: 1px solid var(--border);
      font-size: 0.85rem;
      color: var(--muted);
    }
    .kertas-brand { font-weight: 600; color: var(--heading); }
    .kertas-theme-btn {
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--fg);
      border-radius: 6px;
      padding: 0.3rem 0.65rem;
      font-size: 0.8rem;
    }
    h1, h2, h3, h4, h5, h6 { color: var(--heading); line-height: 1.3; margin-top: 1.6em; }
    h1.kertas-doc-title { margin-top: 0; font-size: 2rem; margin-bottom: 0.25rem; }
    .kertas-meta { color: var(--muted); font-size: 0.85rem; margin-bottom: 2rem; }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .kertas-wikilink { border-bottom: 1px dashed var(--muted); }
    .kertas-wikilink-active { border-bottom: none; font-weight: 500; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.88em;
      background: var(--code-bg);
      padding: 0.15em 0.35em;
      border-radius: 4px;
    }
    pre {
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.9rem 1rem;
      overflow-x: auto;
    }
    pre code { background: transparent; padding: 0; }
    blockquote {
      margin: 1.25rem 0;
      padding: 0.35rem 1rem;
      border-left: 3px solid var(--accent);
      color: var(--muted);
      background: var(--surface);
      border-radius: 0 6px 6px 0;
    }
    img { max-width: 100%; height: auto; border-radius: 8px; display: block; margin: 1rem 0; }
    hr { border: none; border-top: 1px solid var(--border); margin: 2rem 0; }
    table { width: 100%; border-collapse: collapse; margin: 1.25rem 0; font-size: 0.92rem; }
    th, td { border: 1px solid var(--border); padding: 0.5rem 0.75rem; }
    th { background: var(--surface); color: var(--heading); font-weight: 600; }
    .kertas-sheet-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; }
    .kertas-sheet-table { margin: 0; width: 100%; font-size: 0.86rem; }
    .kertas-sheet-num { text-align: right; font-family: ui-monospace, monospace; }
    .kertas-sheet-acct { font-family: ui-monospace, monospace; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .kertas-sheet-acct-wrap { display: flex; align-items: baseline; justify-content: space-between; gap: 0.75rem; }
    .kertas-sheet-err { color: #ef4444; font-family: ui-monospace, monospace; }
    .kertas-sheet-corner { width: 2.5rem; text-align: center; color: var(--muted); }
    .kertas-math-block, .kertas-mermaid { margin: 1.25rem 0; overflow-x: auto; text-align: center; }
    .kertas-math-inline svg { vertical-align: middle; height: 1.15em; width: auto; }
    .kertas-task { list-style: none; margin-left: -1.2rem; }
    .kertas-task input { margin-right: 0.5rem; }
    @media (prefers-color-scheme: dark) {
      html[data-theme="auto"] {
        --bg: #181820; --surface: #22222e; --border: rgba(255,255,255,0.1);
        --fg: #d8d8df; --heading: #f8fafc; --muted: #94a3b8; --accent: #60a5fa; --code-bg: #262635;
      }
    }
  </style>
</head>
<body>
  <main class="kertas-shell">
    <div class="kertas-topbar">
      <div><span class="kertas-brand">Kertas</span> · ${escapeHtml(params.subtitle)} · ${escapeHtml(publishedDate)}</div>
      <button type="button" class="kertas-theme-btn" id="kertas-theme-toggle">Dark / Light</button>
    </div>
    ${params.bodyHtml}
  </main>
  <script>
    (function () {
      var root = document.documentElement;
      var saved = localStorage.getItem("kertas-pub-theme");
      if (saved === "dark" || saved === "light") root.setAttribute("data-theme", saved);
      else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) root.setAttribute("data-theme", "dark");
      var btn = document.getElementById("kertas-theme-toggle");
      if (btn) btn.addEventListener("click", function () {
        var next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
        root.setAttribute("data-theme", next);
        try { localStorage.setItem("kertas-pub-theme", next); } catch (e) {}
      });
    })();
  </script>
</body>
</html>`;
}

/** Converts a Markdown note into a standalone HTML page plus local asset upload descriptors. */
export async function markdownToPublishedHtml(params: {
  markdown: string;
  notePath: string;
  noteTitle: string;
  slug: string;
  rootPath: string | null;
  vaultFiles: readonly string[];
  vaultNotes: readonly string[];
  publishedNotes: readonly PublishedNoteEntry[];
  mermaidSvgs?: ReadonlyMap<string, string>;
  renderMathSvg?: MathSvgRenderer;
}): Promise<PublishedMarkdownResult> {
  const normalized = params.markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const { title: fmTitle, startLine } = stripFrontmatter(lines);
  const mathHtmlByKey = await preRenderMathExpressions(normalized, params.renderMathSvg);

  const publishedByPath = new Map<string, PublishedNoteEntry>();
  for (const entry of params.publishedNotes) {
    publishedByPath.set(entry.path, entry);
  }

  const assetMap = new Map<string, string>();
  const ctx: InlineRenderContext = {
    slug: params.slug,
    noteDir: directoryOf(params.notePath),
    rootPath: params.rootPath,
    vaultFiles: params.vaultFiles,
    vaultNotes: params.vaultNotes,
    publishedByPath,
    assetMap,
    mathHtmlByKey,
  };

  const parts: string[] = [];
  const docTitle = fmTitle ?? params.noteTitle;
  parts.push(`<h1 class="kertas-doc-title">${escapeHtml(docTitle)}</h1>`);

  let idx = startLine;
  while (idx < lines.length) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (!trimmed) {
      idx++;
      continue;
    }

    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      const lang = fenceMatch[2].trim();
      const closeRe = new RegExp(`^\\s*${ch}{${len},}\\s*$`);
      const buf: string[] = [];
      idx++;
      while (idx < lines.length && !closeRe.test(lines[idx])) {
        buf.push(lines[idx]);
        idx++;
      }
      if (idx < lines.length) idx++;
      const code = buf.join("\n");
      if (lang.toLowerCase() === "mermaid") {
        const rawSvg = params.mermaidSvgs?.get(code.trim());
        const cleanSvg = rawSvg ? sanitizeInlineSvgMarkup(rawSvg) : null;
        if (cleanSvg) {
          parts.push(`<div class="kertas-mermaid">${cleanSvg}</div>`);
          continue;
        }
      }
      parts.push(`<pre><code>${escapeHtml(code)}</code></pre>`);
      continue;
    }

    if (trimmed.startsWith("$$")) {
      let expr: string;
      if (trimmed.endsWith("$$") && trimmed.length > 4) {
        expr = trimmed.slice(2, -2).trim();
        idx++;
      } else {
        const mathLines = [trimmed.slice(2)];
        idx++;
        while (idx < lines.length) {
          const endPos = lines[idx].indexOf("$$");
          if (endPos !== -1) {
            mathLines.push(lines[idx].slice(0, endPos));
            idx++;
            break;
          }
          mathLines.push(lines[idx]);
          idx++;
        }
        expr = mathLines.join("\n").trim();
      }
      const svg = mathHtmlByKey.get(`block:${expr}`);
      parts.push(
        svg ? `<div class="kertas-math-block">${svg}</div>` : `<pre><code>${escapeHtml(expr)}</code></pre>`
      );
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      parts.push(`<h${level}>${renderInlineHtml(headingMatch[2], ctx)}</h${level}>`);
      idx++;
      continue;
    }

    if (/^(?:---+|\*\*\*+|___+)\s*$/.test(trimmed)) {
      parts.push("<hr />");
      idx++;
      continue;
    }

    if (trimmed.includes("|") && idx + 1 < lines.length) {
      const aligns = parseTableAligns(lines[idx + 1]);
      if (aligns) {
        const headers = splitTableRow(line);
        const colCount = Math.max(headers.length, aligns.length);
        const rows: string[][] = [];
        idx += 2;
        while (idx < lines.length && lines[idx].trim().includes("|") && lines[idx].trim() !== "") {
          rows.push(splitTableRow(lines[idx]));
          idx++;
        }
        const ths = Array.from({ length: colCount }, (_, c) => {
          const a = aligns[c] ?? "left";
          return `<th style="text-align:${a}">${renderInlineHtml(headers[c] ?? "", ctx)}</th>`;
        }).join("");
        const trs = rows
          .map(
            (r) =>
              `<tr>${Array.from({ length: colCount }, (_, c) => {
                const a = aligns[c] ?? "left";
                return `<td style="text-align:${a}">${renderInlineHtml(r[c] ?? "", ctx)}</td>`;
              }).join("")}</tr>`
          )
          .join("");
        parts.push(`<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
        continue;
      }
    }

    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = [];
      while (idx < lines.length && /^\s*>/.test(lines[idx])) {
        quoteLines.push(lines[idx].replace(/^\s*>\s?/, ""));
        idx++;
      }
      parts.push(
        `<blockquote>${quoteLines.map((q) => renderInlineHtml(q, ctx)).join("<br />")}</blockquote>`
      );
      continue;
    }

    const listMatch = /^(\s*)(?:([-*+])|(\d+[.)]))\s+(.*)$/.exec(line);
    if (listMatch) {
      const ordered = Boolean(listMatch[3]);
      const tag = ordered ? "ol" : "ul";
      const itemsHtml: string[] = [];
      while (idx < lines.length) {
        const m = /^(\s*)(?:([-*+])|(\d+[.)]))\s+(.*)$/.exec(lines[idx]);
        if (!m) break;
        const rawItem = m[4];
        const task = /^\[([ xX])\]\s+(.*)$/.exec(rawItem);
        if (task) {
          const checked = task[1].toLowerCase() === "x";
          itemsHtml.push(
            `<li class="kertas-task"><input type="checkbox" disabled ${checked ? "checked" : ""} />${renderInlineHtml(task[2], ctx)}</li>`
          );
        } else {
          itemsHtml.push(`<li>${renderInlineHtml(rawItem, ctx)}</li>`);
        }
        idx++;
      }
      parts.push(`<${tag}>${itemsHtml.join("")}</${tag}>`);
      continue;
    }

    const para: string[] = [];
    while (idx < lines.length) {
      const cur = lines[idx];
      const t = cur.trim();
      if (
        !t ||
        /^\s*(?:`{3,}|~{3,})/.test(cur) ||
        t.startsWith("$$") ||
        /^#{1,6}\s+/.test(t) ||
        /^(?:---+|\*\*\*+|___+)\s*$/.test(t) ||
        /^\s*>/.test(cur) ||
        /^(\s*)(?:[-*+]|\d+[.)])\s+/.test(cur)
      ) {
        break;
      }
      para.push(renderInlineHtml(cur, ctx));
      idx++;
    }
    if (para.length > 0) {
      parts.push(`<p>${para.join("<br />")}</p>`);
    }
  }

  const assets: PublishAssetInput[] = Array.from(assetMap.entries()).map(([vaultPath, remoteKey]) => ({
    vaultPath,
    remoteKey,
  }));

  return {
    html: wrapStandalonePage({
      title: docTitle,
      subtitle: "Published Note",
      bodyHtml: parts.join("\n"),
    }),
    assets,
  };
}

/** Converts an evaluated spreadsheet into a responsive read-only published HTML table. */
export function spreadsheetToPublishedHtml(params: {
  doc: SheetDocument;
  evaluated: ReadonlyMap<string, EvaluatedCell>;
  title: string;
}): string {
  const used = resolveUsedSheetRange(params.doc);
  const colHeaders: string[] = [];
  for (let c = used.startCol; c <= used.endCol; c++) {
    colHeaders.push(colIndexToLabel(c));
  }

  const head = `<thead><tr><th class="kertas-sheet-corner"></th>${colHeaders
    .map((h) => `<th>${escapeHtml(h)}</th>`)
    .join("")}</tr></thead>`;

  const rows: string[] = [];
  for (let r = used.startRow; r <= used.endRow; r++) {
    const tds: string[] = [`<th class="kertas-sheet-corner">${r + 1}</th>`];
    for (let c = used.startCol; c <= used.endCol; c++) {
      const cell = params.evaluated.get(formatCellRef(c, r));
      if (cell?.accounting) {
        tds.push(
          `<td class="kertas-sheet-acct"><span class="kertas-sheet-acct-wrap"><span>${escapeHtml(cell.accounting.prefix)}</span><span>${escapeHtml(cell.accounting.value)}</span></span></td>`
        );
      } else {
        const cls = cell?.error ? "kertas-sheet-err" : cell?.isNumeric ? "kertas-sheet-num" : "";
        tds.push(`<td${cls ? ` class="${cls}"` : ""}>${escapeHtml(cell?.display ?? "")}</td>`);
      }
    }
    rows.push(`<tr>${tds.join("")}</tr>`);
  }

  const body = `<h1 class="kertas-doc-title">${escapeHtml(params.title)}</h1>
  <p class="kertas-meta">Spreadsheet (${used.endRow - used.startRow + 1} rows × ${colHeaders.length} columns)</p>
  <div class="kertas-sheet-wrap">
    <table class="kertas-sheet-table">${head}<tbody>${rows.join("")}</tbody></table>
  </div>`;

  return wrapStandalonePage({
    title: params.title,
    subtitle: "Published Spreadsheet",
    bodyHtml: body,
    wide: true,
  });
}
