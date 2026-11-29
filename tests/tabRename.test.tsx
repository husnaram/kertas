import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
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
