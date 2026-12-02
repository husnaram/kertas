import { describe, expect, test } from "bun:test";
import { NOTE_PATTERN, isMarkdownNote, noteKindOf, notePaths } from "../src/lib/fileIndex";
import { preserveNoteExtension, renameInputValue, withNoteExtension } from "../src/lib/entryName";
import { initialContentForKind, untitledName } from "../src/lib/noteName";
import { buildListItems, isVaultAttachment, stripNoteExt } from "../src/lib/noteScope";
import { FileEntry } from "../src/lib/types";

describe("note types classification and naming", () => {
  test("distinguishes markdown, spreadsheet, and typst notes", () => {
    expect(noteKindOf("notes/readme.md")).toBe("markdown");
    expect(noteKindOf("budget.sheet.json")).toBe("spreadsheet");
    expect(noteKindOf("data.csv")).toBe("spreadsheet");
    expect(noteKindOf("paper.typ")).toBe("typst");

    expect(isMarkdownNote("notes/readme.md")).toBe(true);
    expect(isMarkdownNote("paper.typ")).toBe(false);
    expect(NOTE_PATTERN.test("budget.sheet.json")).toBe(true);
    expect(NOTE_PATTERN.test("paper.typ")).toBe(true);
    expect(NOTE_PATTERN.test("data.csv")).toBe(true);
  });

  test("generates unique untitled names and extensions per note kind", () => {
    const taken = ["Untitled.md", "Untitled.sheet.json", "Untitled.typ"];
    expect(untitledName(taken, 0, "markdown")).toBe("Untitled 1.md");
    expect(untitledName(taken, 0, "spreadsheet")).toBe("Untitled 1.sheet.json");
    expect(untitledName(taken, 0, "typst")).toBe("Untitled 1.typ");

    expect(withNoteExtension("Report", "typst")).toBe("Report.typ");
    expect(withNoteExtension("Finances", "spreadsheet")).toBe("Finances.sheet.json");
    expect(withNoteExtension("export.csv", "spreadsheet")).toBe("export.csv");
    expect(JSON.parse(initialContentForKind("spreadsheet")).version).toBe(1);
    expect(initialContentForKind("typst")).toContain("= Untitled Document");
  });

  test("includes spreadsheets and typst in All Notes and excludes them from Attachments", () => {
    const files: FileEntry[] = [
      { name: "note.md", path: "/vault/note.md", isDirectory: false },
      { name: "budget.sheet.json", path: "/vault/budget.sheet.json", isDirectory: false },
      { name: "thesis.typ", path: "/vault/thesis.typ", isDirectory: false },
      { name: "photo.png", path: "/vault/attachments/photo.png", isDirectory: false },
    ];

    expect(notePaths(files)).toEqual(["/vault/note.md", "/vault/budget.sheet.json", "/vault/thesis.typ"]);
    expect(isVaultAttachment("budget.sheet.json")).toBe(false);
    expect(isVaultAttachment("thesis.typ")).toBe(false);
    expect(stripNoteExt("budget.sheet.json")).toBe("budget");
    expect(stripNoteExt("thesis.typ")).toBe("thesis");

    const items = buildListItems({
      scope: { kind: "all" },
      rootPath: "/vault",
      files,
      previews: new Map(),
      pinned: [],
      query: "",
      sort: "name",
      reversed: false,
    });
    expect(items.map((i) => [i.title, i.noteKind])).toEqual([
      ["budget", "spreadsheet"],
      ["note", "markdown"],
      ["thesis", "typst"],
    ]);
  });

  test("hides note extensions in rename inputs and prevents extension changes", () => {
    expect(renameInputValue("notes.md")).toBe("notes");
    expect(renameInputValue("paper.typ")).toBe("paper");
    expect(renameInputValue("budget.sheet.json")).toBe("budget");
    expect(renameInputValue("table.csv")).toBe("table");
    expect(renameInputValue("photo.png")).toBe("photo.png");

    expect(preserveNoteExtension("Draft v1.2", "notes.md")).toBe("Draft v1.2.md");
    expect(preserveNoteExtension("Laporan Akhir", "paper.typ")).toBe("Laporan Akhir.typ");
    expect(preserveNoteExtension("Q1 2026", "budget.sheet.json")).toBe("Q1 2026.sheet.json");
    expect(preserveNoteExtension("Export", "table.csv")).toBe("Export.csv");
    expect(preserveNoteExtension("trick.md", "paper.typ")).toBe("trick.md.typ");
    expect(preserveNoteExtension("trick.txt", "notes.md")).toBe("trick.txt.md");
    expect(preserveNoteExtension("paper.typ", "paper.typ")).toBe("paper.typ");
    expect(preserveNoteExtension("avatar.webp", "photo.png")).toBe("avatar.webp");
  });
});
