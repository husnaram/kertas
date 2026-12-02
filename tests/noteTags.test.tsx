import { describe, expect, test } from "bun:test";
import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import NoteHeaderBar from "../src/components/NoteHeaderBar";
import SidePane from "../src/components/SidePane";
import {
  addTagToMarkdown,
  extractLegacyFrontmatterTags,
  mergeActiveNoteTags,
  mergeNoteTagsMap,
  normalizeTagName,
  readDocumentTags,
  removeTagFromMarkdown,
} from "../src/lib/noteTags";
import { buildTagIndex } from "../src/lib/tagIndex";
import { isImagePath } from "../src/lib/media";
import { resolveLocalImagePath } from "../src/lib/markdown/sources";
import { SPELL_LANGUAGES } from "../src/lib/spellDictionaries";

const noop = () => {};

describe("noteTags markdown helpers", () => {
  test("normalizes tags by stripping #, spaces, and ignoring numeric-only values", () => {
    expect(normalizeTagName("#darling")).toBe("darling");
    expect(normalizeTagName("  my tag ")).toBe("my-tag");
    expect(normalizeTagName("2026")).toBe("");
    expect(normalizeTagName("#123")).toBe("");
  });

  test("reads frontmatter tags and prose #tags without duplicates", () => {
    const md = "---\ntags: darling, gatot\n---\n\nhello #Gatot and #extra\n```sh\n#ignored\n```";
    expect(readDocumentTags(md)).toEqual(["darling", "gatot", "extra"]);
  });

  test("adds tags cleanly to YAML frontmatter", () => {
    const first = addTagToMarkdown("root - sas9090", "#darling");
    expect(first.added).toBe("darling");
    expect(first.next).toBe("---\ntags: darling\n---\n\nroot - sas9090");

    const second = addTagToMarkdown(first.next, "gatot");
    expect(second.added).toBe("gatot");
    expect(second.next).toBe("---\ntags: darling, gatot\n---\n\nroot - sas9090");

    const dup = addTagToMarkdown(second.next, "Darling");
    expect(dup.added).toBeNull();
  });

  test("removes frontmatter and inline tags cleanly and cleans empty fence", () => {
    const start = "---\ntags: darling, gatot\n---\n\nroot - sas9090";
    const mid = removeTagFromMarkdown(start, "darling");
    expect(mid).toBe("---\ntags: gatot\n---\n\nroot - sas9090");

    const end = removeTagFromMarkdown(mid, "gatot");
    expect(end).toBe("root - sas9090");

    expect(removeTagFromMarkdown("hello #gatot world", "gatot")).toBe("hello world");
  });

  test("merges active note live tags into TagIndex without dropping other vault notes", () => {
    const base = buildTagIndex([
      { from: "/vault/b.md", tag: "work", line: 1, preview: "" },
      { from: "/vault/c.md", tag: "finance", line: 1, preview: "" },
    ]);
    const merged = mergeActiveNoteTags(base, "/vault/a.md", ["darling", "gatot"]);
    expect(merged.byNote.get("/vault/a.md")).toEqual(["darling", "gatot"]);
    expect(merged.tags.map((t) => t.name)).toEqual(["darling", "finance", "gatot", "work"]);

    const whenSwitchingToUntagged = mergeNoteTagsMap(merged, new Map([["/vault/d.md", []]]));
    expect(whenSwitchingToUntagged.tags.map((t) => t.name)).toEqual(["darling", "finance", "gatot", "work"]);
  });

  test("extracts legacy YAML tags and leaves pure markdown body for the editor", () => {
    const legacy = extractLegacyFrontmatterTags("---\ntags: darling, gatot\n---\n\nroot - sas9090");
    expect(legacy).toEqual({
      tags: ["darling", "gatot"],
      stripped: "root - sas9090",
    });

    const withOtherProp = extractLegacyFrontmatterTags("---\nauthor: Alba\ntags: darling\n---\n\nbody");
    expect(withOtherProp).toEqual({
      tags: ["darling"],
      stripped: "---\nauthor: Alba\n---\n\nbody",
    });

    expect(extractLegacyFrontmatterTags("pure body text")).toBeNull();
  });

  test("resolves local image paths and includes Bahasa Indonesia spell language", () => {
    expect(isImagePath("/vault/attachments/pic.jfif")).toBe(true);
    expect(resolveLocalImagePath("attachments/foto%201.png", "C:\\vault")).toBe(
      "C:\\vault\\attachments\\foto 1.png"
    );
    expect(SPELL_LANGUAGES.some((lang) => lang.id === "id-ID" && lang.label === "Bahasa Indonesia")).toBe(
      true
    );
  });
});

describe("NoteHeaderBar", () => {
  test("renders Standard Notes title, tag chips, and Link tags, notes, files input", () => {
    const html = renderToStaticMarkup(
      <NoteHeaderBar
        currentFile="/vault/Accounts.md"
        rootPath="/vault"
        tags={["darling", "gatot"]}
        allTags={[]}
        notes={["/vault/Accounts.md", "/vault/Projects.md"]}
        files={[]}
        editorFontSize={15}
        onAddTag={noop}
        onRemoveTag={noop}
        onSelectTag={noop}
        onLinkNote={noop}
        onLinkFile={noop}
      />
    );

    expect(html).toContain("Accounts");
    expect(html).not.toContain("Accounts.md");
    expect(html).not.toContain("mx-auto");
    expect(html).toContain("#darling");
    expect(html).toContain("#gatot");
    expect(html).toContain('aria-label="Remove tag darling"');
    expect(html).toContain('placeholder="Link tags, notes, files..."');
  });

  test("SidePane renders note title and tags header for side-opened notes", () => {
    const html = renderToStaticMarkup(
      <SidePane
        path="/vault/SideNote.md"
        rootPath="/vault"
        hasConflict={false}
        isMissing={false}
        hasRecovered={false}
        containerRef={createRef<HTMLDivElement>()}
        tags={["urgent", "reading"]}
        allTags={[]}
        notes={["/vault/SideNote.md"]}
        files={[]}
        editorFontSize={15}
        onAddTag={noop}
        onRemoveTag={noop}
        onSelectTag={noop}
        onLinkNote={noop}
        onLinkFile={noop}
        onRenameNote={noop}
        onContextMenu={noop}
        onReload={noop}
        onKeepMine={noop}
        onDiscardMissing={noop}
        onRestore={noop}
        onDiscard={noop}
      />
    );

    expect(html).toContain("SideNote");
    expect(html).toContain("#urgent");
    expect(html).toContain("#reading");
    expect(html).toContain('placeholder="Link tags, notes, files..."');
  });

  test("NoteHeaderBar hides .typ and .sheet.json extensions from the note title", () => {
    const typstHtml = renderToStaticMarkup(
      <NoteHeaderBar
        currentFile="/vault/Laporan.typ"
        rootPath="/vault"
        tags={[]}
        allTags={[]}
        notes={["/vault/Laporan.typ"]}
        files={[]}
        editorFontSize={15}
        onAddTag={noop}
        onRemoveTag={noop}
        onSelectTag={noop}
        onLinkNote={noop}
        onLinkFile={noop}
        onRenameNote={noop}
      />
    );
    expect(typstHtml).toContain("Laporan");
    expect(typstHtml).not.toContain("Laporan.typ");

    const sheetHtml = renderToStaticMarkup(
      <NoteHeaderBar
        currentFile="/vault/Anggaran.sheet.json"
        rootPath="/vault"
        tags={[]}
        allTags={[]}
        notes={["/vault/Anggaran.sheet.json"]}
        files={[]}
        editorFontSize={15}
        onAddTag={noop}
        onRemoveTag={noop}
        onSelectTag={noop}
        onLinkNote={noop}
        onLinkFile={noop}
        onRenameNote={noop}
      />
    );
    expect(sheetHtml).toContain("Anggaran");
    expect(sheetHtml).not.toContain("Anggaran.sheet.json");
  });
});
