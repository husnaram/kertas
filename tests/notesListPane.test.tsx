import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import NotesListPane from "../src/components/NotesListPane";
import type { NotePreview } from "../src/lib/noteScope";
import type { TagIndex } from "../src/lib/tagIndex";

const noop = () => {};

describe("NotesListPane note rows", () => {
  test("displays only the title for notes without snippet, timestamp, or folder badge", () => {
    const notePath = "/vault/projects/alpha.md";
    const previews = new Map<string, NotePreview>([
      [
        notePath,
        {
          path: notePath,
          title: "Alpha Plan",
          snippet: "Body preview line should stay hidden",
          modified: Date.now() - 3_600_000,
        },
      ],
    ]);
    const tagsIndex: TagIndex = { tags: [], byNote: new Map() };

    const html = renderToStaticMarkup(
      <NotesListPane
        scope={{ kind: "all" }}
        rootPath="/vault"
        files={[{ name: "alpha.md", path: notePath, isDirectory: false }]}
        previews={previews}
        pinned={[]}
        tagsIndex={tagsIndex}
        currentFile={notePath}
        dirtyPaths={new Set()}
        useNoteTitles
        onSelectFile={noop}
        onOpenToSide={noop}
        onOpenInWindow={noop}
        onTogglePin={noop}
        onCreateNote={noop}
        onAttachFiles={noop}
        onRename={noop}
        onDuplicate={noop}
        onDelete={noop}
        width={260}
        side="left"
        isResizing={false}
        onResizeStart={noop}
        onResizeReset={noop}
      />
    );

    expect(html).toContain("Alpha Plan");
    expect(html).toContain('aria-label="Markdown note"');
    expect(html).not.toContain("Body preview line should stay hidden");
    expect(html).not.toContain("hour ago");
    expect(html).not.toContain("projects");
  });

  test("renders distinct icons for markdown, spreadsheet, and typst notes", () => {
    const html = renderToStaticMarkup(
      <NotesListPane
        scope={{ kind: "all" }}
        rootPath="/vault"
        files={[
          { name: "alpha.md", path: "/vault/alpha.md", isDirectory: false },
          { name: "budget.sheet.json", path: "/vault/budget.sheet.json", isDirectory: false },
          { name: "paper.typ", path: "/vault/paper.typ", isDirectory: false },
        ]}
        previews={new Map()}
        pinned={[]}
        tagsIndex={{ tags: [], byNote: new Map() }}
        currentFile="/vault/alpha.md"
        dirtyPaths={new Set()}
        onSelectFile={noop}
        onOpenToSide={noop}
        onOpenInWindow={noop}
        onTogglePin={noop}
        onCreateNote={noop}
        onAttachFiles={noop}
        onRename={noop}
        onDuplicate={noop}
        onDelete={noop}
        width={260}
        side="left"
        isResizing={false}
        onResizeStart={noop}
        onResizeReset={noop}
      />
    );

    expect(html).toContain('aria-label="Markdown note"');
    expect(html).toContain('aria-label="Spreadsheet"');
    expect(html).toContain('aria-label="Typst document"');
  });
});
