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
      view="files"
      onViewChange={noop}
      tags={buildTagIndex([])}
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
  test("offers Open Folder when no folder is open", () => {
    const html = renderSidebar(null);
    expect(html).toContain("Open Folder");
    expect(html).not.toContain('title="New Note"');
  });

  test("keeps folder toolbar and library views in an opened empty folder", () => {
    const html = renderSidebar("/vault");
    for (const title of ["New Note", "New Folder", "Collapse Folders"]) {
      expect(html).toContain(`title="${title}"`);
    }
    expect(html).toContain("All Notes");
    expect(html).toContain("Pinned");
    expect(html).not.toContain("Open Folder");
  });

  test("shows directories (including attachments/) and leaves note rows to Column 2", () => {
    const emptyHtml = renderSidebar("/vault", false);
    expect(emptyHtml).toContain('title="New Note"');
    expect(emptyHtml).toContain('title="New Folder"');

    const populatedHtml = renderSidebar("/vault", true);
    expect(populatedHtml).toContain("attachments");
    expect(populatedHtml).not.toContain("note.md");
    expect(populatedHtml).toContain('aria-label="Settings"');
    expect(populatedHtml).toContain("Settings");
  });
});
