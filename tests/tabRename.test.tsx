import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import EditorHeader from "../src/components/EditorHeader";
import TabBar from "../src/components/TabBar";

const noop = () => {};

describe("inline tab rename", () => {
  test("renders an inline rename input when renamingPath matches a tab", () => {
    const html = renderToStaticMarkup(
      <TabBar
        paths={["/vault/alpha.md", "/vault/Untitled-1.md"]}
        activePath="/vault/Untitled-1.md"
        dirtyPaths={new Set()}
        missingPaths={new Set()}
        renamingPath="/vault/Untitled-1.md"
        onSelect={noop}
        onClose={noop}
        onReorder={noop}
        onMenu={noop}
        onTearOff={noop}
        onRename={noop}
        onCancelRename={noop}
      />
    );

    expect(html).toContain('aria-label="Rename note tab"');
    expect(html).toContain("sn-input");
    expect(html).toContain("alpha");
  });

  test("renders regular tab labels when renamingPath is null", () => {
    const html = renderToStaticMarkup(
      <TabBar
        paths={["/vault/alpha.md"]}
        activePath="/vault/alpha.md"
        dirtyPaths={new Set()}
        missingPaths={new Set()}
        renamingPath={null}
        onSelect={noop}
        onClose={noop}
        onReorder={noop}
        onMenu={noop}
        onTearOff={noop}
      />
    );

    expect(html).not.toContain('aria-label="Rename note tab"');
    expect(html).toContain("alpha");
  });
});

describe("split EditorHeader tabs", () => {
  test("renders the side note in its own top tab strip matching normal tabs", () => {
    const html = renderToStaticMarkup(
      <EditorHeader
        openPaths={["/vault/Dikirim Kapan.md"]}
        currentFile="/vault/Dikirim Kapan.md"
        dirtyPaths={new Set()}
        missingPaths={new Set()}
        sideFile="/vault/Untitled 2.md"
        onSelectTab={noop}
        onCloseTab={noop}
        onCloseSide={noop}
        onReorderTabs={noop}
        onTabMenu={noop}
        onTearOffTab={noop}
        onSave={noop}
        onToggleSidebar={noop}
      />
    );

    expect(html).toContain("Dikirim Kapan");
    expect(html).toContain("Untitled 2");
    expect(html).toContain('aria-label="Close Untitled 2.md"');
    expect(html.match(/role="tablist"/g)?.length).toBe(2);
  });
});
