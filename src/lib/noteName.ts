import { NoteKind } from "./fileIndex";

const EXTENSION_BY_KIND: Record<NoteKind, string> = {
  markdown: ".md",
  spreadsheet: ".sheet.json",
  typst: ".typ",
};

/**
 * The name for a new note in a folder that already has the `taken` names in
 * it: "Untitled.md", then "Untitled 1.md" and so on (or `.sheet.json` / `.typ`
 * depending on the chosen note kind).
 */
export function untitledName(taken: Iterable<string>, skip = 0, kind: NoteKind = "markdown"): string {
  const ext = EXTENSION_BY_KIND[kind];
  const used = new Set(Array.from(taken, (name) => name.toLowerCase()));
  let free = 0;
  for (let n = 0; ; n++) {
    const name = n === 0 ? `Untitled${ext}` : `Untitled ${n}${ext}`;
    if (used.has(name.toLowerCase())) continue;
    if (free++ === skip) return name;
  }
}

export function initialContentForKind(kind: NoteKind): string {
  if (kind === "spreadsheet") {
    return JSON.stringify({ version: 1, columns: {}, cells: {} }, null, 2);
  }
  if (kind === "typst") {
    return '#set page(paper: "a4", margin: 2cm)\n#set text(size: 11pt)\n\n= Untitled Document\n\n';
  }
  return "";
}
