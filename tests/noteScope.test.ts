import { describe, expect, test } from "bun:test";
import { buildListItems, isAttachmentsFolder } from "../src/lib/noteScope";
import { FileEntry } from "../src/lib/types";

const FILES: FileEntry[] = [
  { name: "alpha.md", path: "/vault/alpha.md", isDirectory: false },
  { name: "beta.md", path: "/vault/work/beta.md", isDirectory: false },
  { name: "diagram.png", path: "/vault/attachments/diagram.png", isDirectory: false },
  { name: "manual.pdf", path: "/vault/attachments/manual.pdf", isDirectory: false },
  { name: "spec.pdf", path: "/vault/work/spec.pdf", isDirectory: false },
];

const PREVIEWS = new Map([
  ["/vault/alpha.md", { path: "/vault/alpha.md", title: "Alpha Note", snippet: "First line", modified: 100 }],
  [
    "/vault/work/beta.md",
    { path: "/vault/work/beta.md", title: "Beta Plan", snippet: "Roadmap", modified: 300 },
  ],
]);

describe("noteScope", () => {
  test("recognizes the root attachments directory across separators", () => {
    expect(isAttachmentsFolder("/vault/attachments", "/vault")).toBe(true);
    expect(isAttachmentsFolder("C:\\vault\\attachments", "C:\\vault")).toBe(true);
    expect(isAttachmentsFolder("/vault/work", "/vault")).toBe(false);
  });

  test("All Notes lists every markdown note sorted newest first", () => {
    const items = buildListItems({
      scope: { kind: "all" },
      rootPath: "/vault",
      files: FILES,
      previews: PREVIEWS,
      pinned: ["/vault/alpha.md"],
      query: "",
      sort: "modified",
      reversed: false,
    });
    expect(items.map((item) => item.path)).toEqual(["/vault/work/beta.md", "/vault/alpha.md"]);
    expect(items[1].pinned).toBe(true);
    expect(items[0].title).toBe("Beta Plan");
  });

  test("Pinned scope keeps only pinned notes", () => {
    const items = buildListItems({
      scope: { kind: "pinned" },
      rootPath: "/vault",
      files: FILES,
      previews: PREVIEWS,
      pinned: ["/vault/alpha.md"],
      query: "",
      sort: "title",
      reversed: false,
    });
    expect(items.map((item) => item.path)).toEqual(["/vault/alpha.md"]);
  });

  test("Selecting attachments/ shows attachments in Column 2", () => {
    const items = buildListItems({
      scope: { kind: "folder", path: "/vault/attachments" },
      rootPath: "/vault",
      files: FILES,
      previews: PREVIEWS,
      pinned: [],
      query: "",
      sort: "name",
      reversed: false,
    });
    expect(items.map((item) => item.name)).toEqual(["diagram.png", "manual.pdf"]);
    expect(items.every((item) => item.kind === "attachment")).toBe(true);
  });

  test("Tag scope filters by matching tag paths and search query", () => {
    const items = buildListItems({
      scope: { kind: "tag", tag: "ship" },
      rootPath: "/vault",
      files: FILES,
      previews: PREVIEWS,
      pinned: [],
      tagPaths: new Set(["/vault/work/beta.md"]),
      query: "road",
      sort: "modified",
      reversed: false,
    });
    expect(items.map((item) => item.path)).toEqual(["/vault/work/beta.md"]);
  });
});
