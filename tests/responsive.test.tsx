import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import EditorHeader from "../src/components/EditorHeader";
import SettingRow from "../src/components/settings/SettingRow";
import { MIN_EDITOR_SPACE, layoutModeFor, resolveResponsivePanels } from "../src/lib/responsive";

describe("responsive layout", () => {
  test("classifies phone, narrow, and wide viewports", () => {
    expect(layoutModeFor(375)).toBe("phone");
    expect(layoutModeFor(559)).toBe("phone");
    expect(layoutModeFor(560)).toBe("narrow");
    expect(layoutModeFor(899)).toBe("narrow");
    expect(layoutModeFor(900)).toBe("wide");
    expect(layoutModeFor(1440)).toBe("wide");
  });

  test("keeps desktop docked panels at full requested width when editor space fits", () => {
    const panels = resolveResponsivePanels(1440, 240, 272);
    expect(panels).toEqual({
      mode: "wide",
      overlayDrawer: false,
      stackSplit: false,
      drawerWidth: 512,
      sidebarWidth: 240,
      notesListWidth: 272,
    });
  });

  test("scales wide docked panels down rather than starving the editor", () => {
    const panels = resolveResponsivePanels(920, 480, 440);
    expect(panels.mode).toBe("wide");
    expect(panels.overlayDrawer).toBe(false);
    expect(panels.sidebarWidth + panels.notesListWidth).toBeLessThanOrEqual(920 - MIN_EDITOR_SPACE);
  });

  test("switches below 900px to overlay drawer and stacks split below 768px", () => {
    const tablet = resolveResponsivePanels(820, 240, 272);
    expect(tablet.mode).toBe("narrow");
    expect(tablet.overlayDrawer).toBe(true);
    expect(tablet.stackSplit).toBe(false);

    const compactTablet = resolveResponsivePanels(700, 240, 272);
    expect(compactTablet.overlayDrawer).toBe(true);
    expect(compactTablet.stackSplit).toBe(true);
  });

  test("uses full-width single-pane drawer measurements on phone viewports", () => {
    const phone = resolveResponsivePanels(390, 240, 272);
    expect(phone.mode).toBe("phone");
    expect(phone.overlayDrawer).toBe(true);
    expect(phone.stackSplit).toBe(true);
    expect(phone.drawerWidth).toBeLessThanOrEqual(390 - 28);
    expect(phone.sidebarWidth).toBe(phone.drawerWidth);
    expect(phone.notesListWidth).toBe(phone.drawerWidth);
  });

  test("stacks split EditorHeader and SettingRow cleanly on small viewports", () => {
    const noop = () => {};
    const headerHtml = renderToStaticMarkup(
      <EditorHeader
        openPaths={["/v/a.md"]}
        currentFile="/v/a.md"
        dirtyPaths={new Set()}
        missingPaths={new Set()}
        onSelectTab={noop}
        onCloseTab={noop}
        onReorderTabs={noop}
        onTabMenu={noop}
        onTearOffTab={noop}
        onSave={noop}
        onToggleSidebar={noop}
        sideFile="/v/b.md"
        onCloseSide={noop}
      />
    );
    expect(headerHtml).toContain("flex-col md:flex-row");

    const settingHtml = renderToStaticMarkup(
      <SettingRow title="Layout" description="Desc">
        <span>Control</span>
      </SettingRow>
    );
    expect(settingHtml).toContain("flex-col gap-2 py-3 sm:flex-row");
  });
});
