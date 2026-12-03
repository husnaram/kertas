let mermaidModule: Promise<typeof import("mermaid").default> | null = null;
let renderCounter = 0;

async function getMermaid() {
  mermaidModule ??= import("mermaid").then((m) => m.default);
  return mermaidModule;
}

/** Extracts all unique ```` ```mermaid ```` block sources in a Markdown document. */
export function extractMermaidBlocks(markdown: string): string[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  const seen = new Set<string>();
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let isMermaid = false;
  let buf: string[] = [];

  for (const line of lines) {
    if (!inFence) {
      const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      if (m) {
        inFence = true;
        fenceChar = m[1][0];
        fenceLen = m[1].length;
        isMermaid = m[2].trim().toLowerCase() === "mermaid";
        buf = [];
      }
      continue;
    }

    const trimmed = line.trim();
    const closeMatch =
      trimmed.length >= fenceLen &&
      trimmed[0] === fenceChar &&
      new RegExp(`^${fenceChar}{${fenceLen},}$`).test(trimmed);
    if (closeMatch) {
      if (isMermaid) {
        const code = buf.join("\n").trim();
        if (code && !seen.has(code)) {
          seen.add(code);
          blocks.push(code);
        }
      }
      inFence = false;
      isMermaid = false;
      buf = [];
      continue;
    }

    if (isMermaid) buf.push(line);
  }
  return blocks;
}

/**
 * Renders Mermaid code blocks into standalone SVGs.
 * For Typst PDF export (`forPdf = true`), disables `htmlLabels` so Typst/usvg
 * keeps all node text instead of dropping `<foreignObject>` HTML fragments.
 */
export async function renderMermaidBlocks(
  markdown: string,
  options?: { forPdf?: boolean; dark?: boolean }
): Promise<Map<string, string>> {
  const sources = extractMermaidBlocks(markdown);
  const out = new Map<string, string>();
  if (sources.length === 0) return out;

  try {
    const renderer = await getMermaid();
    const dark = options?.dark ?? false;
    const forPdf = options?.forPdf ?? false;
    renderer.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: dark ? "dark" : "default",
      flowchart: { htmlLabels: !forPdf },
      sequence: { useMaxWidth: true },
    });

    for (const src of sources) {
      try {
        const id = `kertas-export-mermaid-${++renderCounter}`;
        const { svg } = await renderer.render(id, src);
        if (svg && svg.includes("<svg")) {
          out.set(src, svg);
        }
      } catch {
        // Leave failed diagrams as fallback code blocks in output.
      }
    }
  } catch {
    // Mermaid unavailable; fall back cleanly.
  }
  return out;
}
