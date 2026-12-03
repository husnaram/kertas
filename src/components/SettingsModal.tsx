import { useEffect, useState } from "react";
import type { PanelSide } from "@/hooks/useResizableSidebar";
import type { TabSize } from "@/lib/tabSize";
import { X, SlidersHorizontal, Palette, Keyboard, Cloud, Globe, Info, LucideIcon } from "lucide-react";
import { cn } from "cn";
import { useExitAnimation } from "@/hooks/useExitAnimation";
import { KeymapAction } from "@/lib/keymaps";
import GeneralSettings from "./settings/GeneralSettings";
import { Appearance, Theme, paletteFor } from "@/lib/appearance";
import type { VimBarStyle } from "@/lib/vimBar";
import type { VimEscapeMode } from "@/hooks/useVimMode";
import AppearanceSettings from "./settings/AppearanceSettings";
import KeymapSettings from "./settings/KeymapSettings";
import SyncSettings from "./settings/SyncSettings";
import PublishSettings from "./settings/PublishSettings";
import InfoSettings from "./settings/InfoSettings";
import type { SpellLanguage } from "@/lib/spellDictionaries";
import type { PublishConfigView } from "@/lib/publish";
import type { SyncConfigView, SyncStatusSummary } from "@/lib/sync";

export type SettingsSection = "general" | "appearance" | "keymaps" | "sync" | "publish" | "info";

const SECTIONS: { id: SettingsSection; label: string; icon: LucideIcon }[] = [
  { id: "general", label: "General", icon: SlidersHorizontal },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "keymaps", label: "Keymaps", icon: Keyboard },
  { id: "sync", label: "Sync", icon: Cloud },
  { id: "publish", label: "Publish", icon: Globe },
  { id: "info", label: "Info", icon: Info },
];

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  autoSave: boolean;
  setAutoSave: (enabled: boolean) => void;
  vimEnabled: boolean;
  setVimEnabled: (enabled: boolean) => void;
  vimEscape: VimEscapeMode;
  setVimEscape: (mode: VimEscapeMode) => void;
  vimBar: VimBarStyle;
  setVimBar: (style: VimBarStyle) => void;
  showLineNumbers: boolean;
  setShowLineNumbers: (enabled: boolean) => void;
  tabSize: TabSize;
  setTabSize: (size: TabSize) => void;
  typewriterScrolling: boolean;
  setTypewriterScrolling: (enabled: boolean) => void;
  spellCheck: boolean;
  setSpellCheck: (enabled: boolean) => void;
  spellLanguage: SpellLanguage;
  setSpellLanguage: (language: SpellLanguage) => void;
  sectionGuides: boolean;
  noteTitles: boolean;
  setNoteTitles: (enabled: boolean) => void;
  setSectionGuides: (enabled: boolean) => void;
  zenDimming: boolean;
  setZenDimming: (enabled: boolean) => void;
  appearance: Appearance;
  /** The theme the window is in now, light or dark. */
  windowTheme: Theme;
  setAppearance: (change: Partial<Appearance>) => void;
  resetAppearance: () => void;
  compactMode: boolean;
  setCompactMode: (enabled: boolean) => void;
  sidebarSide: PanelSide;
  setSidebarSide: (side: PanelSide) => void;
  editorFont: string;
  setEditorFont: (font: string) => void;
  uiFont: string;
  setUiFont: (font: string) => void;
  codeFont: string;
  setCodeFont: (font: string) => void;
  editorFontSize: number;
  setEditorFontSize: (size: number) => void;
  contentWidth: number;
  setContentWidth: (width: number) => void;
  lineHeight: number;
  setLineHeight: (height: number) => void;
  keymapBindings: Record<KeymapAction, string>;
  setKeymapBinding: (action: KeymapAction, binding: string) => void;
  resetKeymapBinding: (action: KeymapAction) => void;
  resetAllKeymaps: () => void;
  appVersion: string | null;
  activeSection?: SettingsSection;
  onSectionChange?: (section: SettingsSection) => void;
  rootPath: string | null | undefined;
  syncConfig: SyncConfigView | null;
  syncStatus: SyncStatusSummary;
  onSyncConfigChange: (next: SyncConfigView | null) => void;
  onTriggerSync: () => Promise<unknown>;
  onOpenConnectRemote: () => void;
  publishConfig: PublishConfigView | null;
  onPublishConfigChange: (next: PublishConfigView) => void;
}

export default function SettingsModal({
  isOpen,
  onClose,
  autoSave,
  setAutoSave,
  vimEnabled,
  setVimEnabled,
  vimEscape,
  setVimEscape,
  vimBar,
  setVimBar,
  showLineNumbers,
  tabSize,
  setTabSize,
  setShowLineNumbers,
  typewriterScrolling,
  setTypewriterScrolling,
  spellCheck,
  setSpellCheck,
  spellLanguage,
  setSpellLanguage,
  sectionGuides,
  setSectionGuides,
  noteTitles,
  setNoteTitles,
  zenDimming,
  setZenDimming,
  appearance,
  windowTheme,
  setAppearance,
  resetAppearance,
  compactMode,
  setCompactMode,
  sidebarSide,
  setSidebarSide,
  editorFont,
  setEditorFont,
  uiFont,
  setUiFont,
  codeFont,
  setCodeFont,
  editorFontSize,
  setEditorFontSize,
  contentWidth,
  setContentWidth,
  lineHeight,
  setLineHeight,
  keymapBindings,
  setKeymapBinding,
  resetKeymapBinding,
  resetAllKeymaps,
  appVersion,
  activeSection: controlledSection,
  onSectionChange,
  rootPath,
  syncConfig,
  syncStatus,
  onSyncConfigChange,
  onTriggerSync,
  onOpenConnectRemote,
  publishConfig,
  onPublishConfigChange,
}: SettingsModalProps) {
  const [internalSection, setInternalSection] = useState<SettingsSection>("general");
  const activeSection = controlledSection ?? internalSection;
  const setActiveSection = onSectionChange ?? setInternalSection;
  const { isMounted, isClosing } = useExitAnimation(isOpen);

  useEffect(() => {
    if (!isOpen) return;

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isMounted) return null;

  return (
    <div
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-2 sm:p-4",
        isClosing ? "animate-fade-out" : "animate-fade-in"
      )}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "sn-panel w-[660px] h-[min(540px,90dvh)] max-w-full max-h-full overflow-hidden flex flex-col",
          isClosing ? "animate-panel-out" : "animate-panel-in"
        )}
      >
        <div className="flex items-center justify-between border-b border-[var(--sn-border)] bg-[var(--sn-contrast-bg)] px-4 sm:px-5 py-3.5 shrink-0">
          <h2 className="text-[15px] font-semibold text-white">Settings</h2>
          <button onClick={onClose} aria-label="Close settings" className="sn-icon-btn p-1">
            <X size={18} />
          </button>
        </div>

        <div className="flex flex-col sm:flex-row flex-1 min-h-0">
          <nav className="flex sm:flex-col gap-1 p-2 sm:w-44 sm:shrink-0 border-b sm:border-b-0 sm:border-r border-[var(--sn-border)] bg-[var(--sn-nav-bg)] overflow-x-auto sm:overflow-x-visible">
            {SECTIONS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => setActiveSection(id)}
                className={cn(
                  "flex items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-[13px] transition-colors cursor-pointer whitespace-nowrap shrink-0",
                  activeSection === id
                    ? "bg-[var(--sn-nav-selected)] font-medium text-white shadow-2xs"
                    : "text-zinc-400 hover:bg-[var(--sn-nav-selected)]/60 hover:text-white"
                )}
              >
                <Icon size={14} className={activeSection === id ? "text-[var(--nuza-accent)]" : undefined} />
                {label}
              </button>
            ))}
          </nav>

          <div className="flex-1 min-w-0 overflow-y-auto px-4 sm:px-5 py-3">
            {activeSection === "general" && (
              <GeneralSettings
                autoSave={autoSave}
                setAutoSave={setAutoSave}
                vimEnabled={vimEnabled}
                setVimEnabled={setVimEnabled}
                vimEscape={vimEscape}
                setVimEscape={setVimEscape}
                vimBar={vimBar}
                setVimBar={setVimBar}
                windowColors={{
                  accent: appearance.accent,
                  ink: paletteFor(appearance, windowTheme).foreground,
                }}
                showLineNumbers={showLineNumbers}
                tabSize={tabSize}
                setTabSize={setTabSize}
                setShowLineNumbers={setShowLineNumbers}
                typewriterScrolling={typewriterScrolling}
                setTypewriterScrolling={setTypewriterScrolling}
                spellCheck={spellCheck}
                setSpellCheck={setSpellCheck}
                spellLanguage={spellLanguage}
                setSpellLanguage={setSpellLanguage}
                sectionGuides={sectionGuides}
                setSectionGuides={setSectionGuides}
                noteTitles={noteTitles}
                setNoteTitles={setNoteTitles}
                zenDimming={zenDimming}
                setZenDimming={setZenDimming}
              />
            )}

            {activeSection === "appearance" && (
              <AppearanceSettings
                appearance={appearance}
                windowTheme={windowTheme}
                setAppearance={setAppearance}
                resetAppearance={resetAppearance}
                compactMode={compactMode}
                setCompactMode={setCompactMode}
                sidebarSide={sidebarSide}
                setSidebarSide={setSidebarSide}
                editorFont={editorFont}
                setEditorFont={setEditorFont}
                uiFont={uiFont}
                setUiFont={setUiFont}
                codeFont={codeFont}
                setCodeFont={setCodeFont}
                editorFontSize={editorFontSize}
                setEditorFontSize={setEditorFontSize}
                contentWidth={contentWidth}
                setContentWidth={setContentWidth}
                lineHeight={lineHeight}
                setLineHeight={setLineHeight}
              />
            )}

            {activeSection === "keymaps" && (
              <KeymapSettings
                bindings={keymapBindings}
                setBinding={setKeymapBinding}
                resetBinding={resetKeymapBinding}
                resetAll={resetAllKeymaps}
              />
            )}

            {activeSection === "sync" && (
              <SyncSettings
                rootPath={rootPath}
                syncConfig={syncConfig}
                syncStatus={syncStatus}
                onConfigChange={onSyncConfigChange}
                onTriggerSync={onTriggerSync}
                onOpenConnectRemote={() => {
                  onClose();
                  onOpenConnectRemote();
                }}
              />
            )}

            {activeSection === "publish" && (
              <PublishSettings
                rootPath={rootPath}
                publishConfig={publishConfig}
                onConfigChange={onPublishConfigChange}
              />
            )}

            {activeSection === "info" && <InfoSettings appVersion={appVersion} />}
          </div>
        </div>
      </div>
    </div>
  );
}
