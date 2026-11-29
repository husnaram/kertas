import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import AppearanceSettings from "../src/components/settings/AppearanceSettings";
import { DEFAULT_APPEARANCE, THEME_PRESETS } from "../src/lib/appearance";

const noop = () => {};

function renderAppearanceSettings(accent = DEFAULT_APPEARANCE.accent) {
  return renderToStaticMarkup(
    <AppearanceSettings
      appearance={{ ...DEFAULT_APPEARANCE, accent }}
      windowTheme="dark"
      setAppearance={noop}
      resetAppearance={noop}
      compactMode={false}
      setCompactMode={noop}
      sidebarSide="left"
      setSidebarSide={noop}
      editorFont="Inter"
      setEditorFont={noop}
      uiFont="Inter"
      setUiFont={noop}
      codeFont="JetBrains Mono"
      setCodeFont={noop}
      editorFontSize={15}
      setEditorFontSize={noop}
      contentWidth={960}
      setContentWidth={noop}
      lineHeight={1.6}
      setLineHeight={noop}
    />
  );
}

describe("AppearanceSettings Style Preset dropdown", () => {
  test("renders a select dropdown listing all style presets", () => {
    const html = renderAppearanceSettings();
    expect(html).toContain('<select aria-label="Style Preset"');
    for (const preset of THEME_PRESETS) {
      expect(html).toContain(`value="${preset.id}"`);
      expect(html).toContain(preset.label);
    }
    expect(html).not.toContain(">Custom<");
  });

  test("shows Custom option when active colours do not match any preset", () => {
    const html = renderAppearanceSettings("#123456");
    expect(html).toContain('value="custom"');
    expect(html).toContain("Custom");
  });
});
