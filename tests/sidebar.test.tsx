import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import Sidebar from "../src/components/Sidebar";
import { buildTagIndex } from "../src/lib/tagIndex";

function renderSidebar(rootPath: string | null, populated = false) {
  const noop = () => {};
  const data = populated
    ? [
        { name: "attachments", path: "/vault/attachments", isDirectory: true },
        { name: "note.md", path: "/vault/note.md", isDirectory: false },
      ]
    : [];
  return renderToStaticMarkup(
    <Sidebar
      data={data}
      notes={populated ? ["/vault/note.md"] : []}
      rootPath={rootPath}
      scope={{ kind: "all" }}
      onScopeChange={noop}
      tags={buildTagIndex([])}
      untaggedCount={populated ? 1 : 0}
      attachmentsCount={2}
      trashCount={3}
      vaults={[]}
      onOpenFolder={noop}
      onLoadFolder={async () => {}}
      onCreateFile={noop}
      onCreateFolder={noop}
      onRename={noop}
      onDuplicate={noop}
      onCopy={noop}
      onDelete={noop}
      onMove={noop}
      onAttachFiles={noop}
      onSelectVault={() => true}
      onRenameVault={noop}
      onForgetVault={noop}
      onResizeStart={noop}
      onResizeReset={noop}
      isResizing={false}
      onOpenSettings={noop}
    />
  );
}

describe("sidebar navigation rail", () => {
  test("offers Open Folder when no folder is open and omits header New Note/New Folder icons", () => {
    const html = renderSidebar(null);
    expect(html).toContain("Open Folder");
    expect(html).not.toContain('title="New Note"');
    expect(html).not.toContain('title="New Folder"');
  });

  test("renders Standard Notes views, Tags section, and separated Folders section with New Folder icon", () => {
    const html = renderSidebar("/vault");
    expect(html).not.toContain('title="New Note"');
    for (const title of ["New Folder", "Collapse Folders"]) {
      expect(html).toContain(`title="${title}"`);
    }
    for (const label of ["All Notes", "Pinned", "Untagged", "Attachments", "Trash", "Tags", "Folders"]) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain("Open Folder");
  });

  test("shows directories in Folders section and preserves Settings trigger", () => {
    const populatedHtml = renderSidebar("/vault", true);
    expect(populatedHtml).toContain("attachments");
    expect(populatedHtml).not.toContain("note.md");
    expect(populatedHtml).toContain('aria-label="Settings"');
    expect(populatedHtml).toContain("Settings");
  });
});
