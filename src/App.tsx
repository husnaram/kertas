import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StateCommand } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { getVersion } from "@tauri-apps/api/app";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { X } from "lucide-react";
import EditorHeader from "./components/EditorHeader";
import StatusBar from "./components/StatusBar";
import WritingStats from "./components/WritingStats";
import Sidebar, { SidebarHandle } from "./components/Sidebar";
import NotesListPane, { type NotesListHandle } from "./components/NotesListPane";
import ImageViewerPane from "./components/ImageViewerPane";
import PdfViewerPane from "./components/PdfViewerPane";
import SpreadsheetPane from "./components/SpreadsheetPane";
import SpreadsheetPrintModal, {
  SheetPrintView,
  type SheetPrintIntent,
} from "./components/SpreadsheetPrintModal";
import PublishModal from "./components/PublishModal";
import TypstPane from "./components/TypstPane";
import SettingsModal, { type SettingsSection } from "./components/SettingsModal";
import SyncConnectModal from "./components/SyncConnectModal";
import FileSearchPalette from "./components/FileSearchPalette";
import SettingsPalette, { type PaletteCommand } from "./components/SettingsPalette";
import NameNoteDialog from "./components/NameNoteDialog";
import NoteHeaderBar from "./components/NoteHeaderBar";
import ChangedOnDisk from "./components/ChangedOnDisk";
import RecoveredEdits from "./components/RecoveredEdits";
import SidePane from "./components/SidePane";
import SplitDropZone from "./components/SplitDropZone";
import Notices from "./components/Notices";
import ContextMenu, { ContextMenuItem } from "./components/Sidebar/ContextMenu";
import { useKeymaps, useKeymapListener, VIM_OWNED_KEYS } from "./hooks/useKeymaps";
import { useCloseTabMenu } from "./hooks/useCloseTabMenu";
import { useSaveOnExit } from "./hooks/useSaveOnExit";
import { useNotices } from "./hooks/useNotices";
import { UNTITLED_FILE, useFileOperations } from "./hooks/useFileOperations";
import GettingStarted from "./components/GettingStarted";
import SectionGuides from "./components/SectionGuides";
import ZenBar from "./components/ZenBar";
import { zenFocus } from "./lib/markdown/zen";
import { formatBinding } from "./lib/keybinding";
import { KEYMAP_ACTIONS, type KeymapAction } from "./lib/keymaps";
import type { ToggleSetting } from "./lib/settingsSearch";
import { type VimEscapeMode, isVimEscapeMode, useVimMode } from "./hooks/useVimMode";
import { useVaults } from "./hooks/useVaults";
import { useAppearance } from "./hooks/useAppearance";
import { usePersistedState } from "./hooks/usePersistedState";
import { useRecentFiles } from "./hooks/useRecentFiles";
import {
  PinStore,
  forgetPins,
  hydrateVaultPins,
  movePins,
  persistVaultPins,
  readPins,
  readVaultPinsFromDisk,
  setVaultPinsInStore,
  togglePin,
} from "./lib/pins";
import { hydrateVaultDictionary } from "./lib/userDictionary";
import { useVaultSync } from "./hooks/useVaultSync";
import type { ConnectedVaultInfo, SyncReport } from "./lib/sync";
import { useOutline } from "./hooks/useOutline";
import { hasEmbeds, refreshEmbeds, setVaultFiles } from "./lib/markdown/embedIndex";
import {
  type PanelSide,
  isPanelSide,
  useResizableNotesList,
  useResizableSidebar,
} from "./hooks/useResizableSidebar";
import { useNotePreviews } from "./hooks/useNotePreviews";
import { useTags } from "./hooks/useTags";
import { isVaultAttachment, stripNoteExt, type NavScope } from "./lib/noteScope";
import { extractLegacyFrontmatterTags, mergeNoteTagsMap, normalizeTagName } from "./lib/noteTags";
import { isMarkdownNote, NOTE_PATTERN, NoteKind, noteKindOf } from "./lib/fileIndex";
import { openerFor } from "./lib/openers";
import { joinPath } from "./lib/fileTree";
import { DEFAULT_VIM_BAR, type VimBarStyle, vimBarColors } from "./lib/vimBar";
import { DEFAULT_TAB_SIZE, type TabSize, isTabSize, tabSizeExtension } from "./lib/tabSize";
import { useSteadyColumn } from "./hooks/useSteadyColumn";
import { useViewport } from "./hooks/useViewport";
import { DRAWER_BREAKPOINT, resolveResponsivePanels } from "./lib/responsive";
import { report } from "./lib/notices";
import { isMainWindow } from "./lib/windowLabel";
import { addFrontmatter, addProperty, canAddFrontmatter } from "./lib/markdown/addFrontmatter";
import { OpenTarget } from "./lib/launchTarget";
import { wikiLinkText, wikiTargetFor } from "./lib/markdown/wikiLinks";
import { copyText } from "./lib/clipboard";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  MEDIA_FOLDER,
  announceAttachment,
  encodeLinkTarget,
  fileNameOf,
  isImagePath,
  pickAndAttachImages,
  relativePath,
} from "./lib/media";
import { isWithin, rewritePath } from "./lib/path";
import { type CellRange, evaluateSheet, isCsvPath, normalizeRange, parseSheet } from "./lib/spreadsheet";
import {
  resolveSheetPrintSlice,
  spreadsheetToTypst,
  type SheetPrintOptions,
  type SheetPrintSlice,
} from "./lib/spreadsheetPrint";
import { renderMermaidBlocks } from "./lib/mermaidExport";
import { markdownToTypst } from "./lib/markdownToTypst";
import {
  getPublishConfig,
  listPublishedNotes,
  publishNote,
  slugifyNoteName,
  unpublishNote,
  type PublishConfigView,
  type PublishedNoteEntry,
} from "./lib/publish";
import { markdownToPublishedHtml, spreadsheetToPublishedHtml } from "./lib/publishHtml";
import { revealLabel } from "./lib/platform";
import { tabsToClose } from "./lib/tabLabels";
import { directoryOf } from "./lib/markdown";
import { noteLineNumbers } from "./lib/markdown/lineGutter";
import { typewriterScrolling } from "./lib/markdown/scrolling";
import { SpellingFix, spellcheck, spellingAt } from "./lib/markdown/spellcheck";
import { DEFAULT_SPELL_LANGUAGE, SpellLanguage } from "./lib/spellDictionaries";
import {
  insertLink,
  setHeading,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleInlineCode,
  toggleItalic,
  toggleNumberedList,
  toggleStrikethrough,
  toggleTaskList,
} from "./lib/markdown/formatting";
import { jumpToHeadingAt, nextHeading, previousHeading } from "./lib/markdown/headings";
import { isMacPlatform } from "./lib/platform";
import {
  DEFAULT_EDITOR_FONT,
  DEFAULT_CONTENT_WIDTH,
  DEFAULT_EDITOR_FONT_SIZE,
  DEFAULT_LINE_HEIGHT,
  EDITOR_FONT_SIZE_STEP,
  applyTypography,
  clampEditorFontSize,
  editorFontFamily,
  uiFontFamily,
  codeFontFamily,
} from "./lib/fonts";

/** No notes pinned: one list for it, so the sidebar can tell nothing changed. */
const NO_PINS: string[] = [];
const NO_PUBLISHED_NOTES: PublishedNoteEntry[] = [];

function App() {
  const [mode, setMode] = useState<string>("normal");
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(
    () => typeof window === "undefined" || window.innerWidth >= DRAWER_BREAKPOINT
  );
  const [drawerPane, setDrawerPane] = useState<"nav" | "notes">("notes");
  const [scope, setScope] = useState<NavScope>({ kind: "all" });
  const [renamingTabPath, setRenamingTabPath] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const [isConnectRemoteOpen, setIsConnectRemoteOpen] = useState(false);
  const [isQuickOpenOpen, setIsQuickOpenOpen] = useState(false);
  const [isQuickSettingsOpen, setIsQuickSettingsOpen] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  useEffect(() => {
    getVersion()
      .then(setAppVersion)
      .catch(() => setAppVersion(null));
  }, []);
  // Off by default: Vim is something you go and turn on, not something a note
  // taking app should assume about whoever just opened it.
  const [autoSave, setAutoSave] = usePersistedState("autoSave", true);
  const [vimEnabled, setVimEnabled] = usePersistedState("vimEnabled", false);
  const [storedVimEscape, setVimEscape] = usePersistedState<VimEscapeMode>("vimEscape", "none");
  const vimEscape: VimEscapeMode = isVimEscapeMode(storedVimEscape) ? storedVimEscape : "none";
  const [vimBar, setVimBar] = usePersistedState<VimBarStyle>("vimBar", DEFAULT_VIM_BAR);
  const vimBarPalette = useMemo(() => vimBarColors(vimBar), [vimBar]);
  const [showLineNumbers, setShowLineNumbers] = usePersistedState("showLineNumbers", false);
  const [storedTabSize, setTabSize] = usePersistedState<TabSize>("tabSize", DEFAULT_TAB_SIZE);
  const tabSize: TabSize = isTabSize(storedTabSize) ? storedTabSize : DEFAULT_TAB_SIZE;
  const [typewriter, setTypewriter] = usePersistedState("typewriterScrolling", false);
  // On unless turned off: a misspelling is the one mark nobody minds being told about.
  const [spellCheck, setSpellCheck] = usePersistedState("spellCheck", true);
  const [spellLanguage, setSpellLanguage] = usePersistedState<SpellLanguage>(
    "spellLanguage",
    DEFAULT_SPELL_LANGUAGE
  );
  // Off unless asked for: marks on the writing surface are not something to
  // put in front of everyone.
  const [sectionGuides, setSectionGuides] = usePersistedState("sectionGuides", false);
  const [noteTitles, setNoteTitles] = usePersistedState("sidebarNoteTitles", false);
  // Zen mode: the note and nothing else. Not kept between launches - it is a
  // way of working for a while, and an app that came back with no chrome and
  // no hint of how to get it would be a worse surprise than one that did not.
  const [zen, setZen] = useState(false);
  const [zenDimming, setZenDimming] = usePersistedState("zenDimming", true);

  // Read by the stylesheet, which turns the page black and folds the bars
  // away - see `[data-zen]` and `.zen-fold` in App.css.
  useEffect(() => {
    if (zen) document.documentElement.dataset.zen = "";
    else delete document.documentElement.dataset.zen;
  }, [zen]);
  const [compactMode, setCompactMode] = usePersistedState("compactMode", false);
  // The navigation rail and notes list sit on the left unless moved.
  const [storedSidebarSide, setSidebarSide] = usePersistedState<PanelSide>("sidebarSide", "left");
  const sidebarSide: PanelSide = isPanelSide(storedSidebarSide) ? storedSidebarSide : "left";
  const [editorFont, setEditorFont] = usePersistedState("editorFont", DEFAULT_EDITOR_FONT);
  const [uiFont, setUiFont] = usePersistedState("uiFont", "");
  const [codeFont, setCodeFont] = usePersistedState("codeFont", "");
  // The interface and code fonts reach the whole page through two properties
  // on the root, which App.css and the editor's theme read.
  useEffect(() => {
    const root = document.documentElement.style;
    if (uiFont) root.setProperty("--nuza-ui-font", uiFontFamily(uiFont));
    else root.removeProperty("--nuza-ui-font");
    if (codeFont) root.setProperty("--nuza-code-font", codeFontFamily(codeFont));
    else root.removeProperty("--nuza-code-font");
  }, [uiFont, codeFont]);
  const [editorFontSize, setEditorFontSize] = usePersistedState("editorFontSize", DEFAULT_EDITOR_FONT_SIZE);
  const [contentWidth, setContentWidth] = usePersistedState("editorContentWidth", DEFAULT_CONTENT_WIDTH);
  const [lineHeight, setLineHeight] = usePersistedState("editorLineHeight", DEFAULT_LINE_HEIGHT);

  // Read by the editor's theme through the stylesheet, so a slider being
  // dragged restyles the note without the editor being reconfigured.
  useEffect(() => {
    applyTypography(document.documentElement, { contentWidth, lineHeight });
  }, [contentWidth, lineHeight]);

  const { module: vimModule, extension: vimExtension } = useVimMode(vimEnabled, vimEscape);
  const { vaults, remember: rememberVault, rename: renameVault, forget: forgetVault } = useVaults();
  // The Dock icon's menu lists these on macOS; elsewhere the call does nothing.
  useEffect(() => {
    invoke("set_dock_vaults", { vaults: vaults.map(({ path, name }) => ({ path, name })) }).catch(() => {});
  }, [vaults]);
  // Assumed until the window has answered, so the app does not flash opaque on
  // the way up on the platforms that do have a backdrop.
  const [hasBackdrop, setHasBackdrop] = useState(true);
  const {
    appearance,
    theme: windowTheme,
    update: setAppearance,
    reset: resetAppearance,
  } = useAppearance(hasBackdrop);

  // Read by the `compact:` variant in App.css, so flipping it retightens the
  // sidebar and chrome without a single component re-rendering.
  useEffect(() => {
    if (compactMode) document.documentElement.dataset.compact = "";
    else delete document.documentElement.dataset.compact;
  }, [compactMode]);

  const sidebarRef = useRef<SidebarHandle>(null);
  const notesListRef = useRef<NotesListHandle>(null);

  const {
    recent: recentFiles,
    record: recordRecentFile,
    move: moveRecentFile,
    forget: forgetRecentFile,
  } = useRecentFiles();
  /** Notes pinned to the top of the sidebar, per vault. */
  const [storedPins, setStoredPins] = usePersistedState<PinStore>("pinnedNotes", {});
  const pins = useMemo(() => readPins(storedPins), [storedPins]);
  const [noteTagsOverrides, setNoteTagsOverrides] = useState<ReadonlyMap<string, string[]>>(() => new Map());
  // Both lists and active folder scope follow a note or folder that is renamed, moved or deleted.
  const onPathMoved = useCallback(
    (from: string, to: string) => {
      moveRecentFile(from, to);
      setStoredPins((stored) => movePins(readPins(stored), from, to));
      setScope((prev) =>
        prev.kind === "folder" && isWithin(prev.path, from)
          ? { kind: "folder", path: rewritePath(prev.path, from, to) }
          : prev
      );
      setNoteTagsOverrides((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Map<string, string[]>();
        for (const [k, v] of prev) {
          if (isWithin(k, from)) {
            const moved = rewritePath(k, from, to);
            next.set(moved, v);
            if (moved !== k) changed = true;
          } else {
            next.set(k, v);
          }
        }
        return changed ? next : prev;
      });
    },
    [moveRecentFile, setStoredPins]
  );
  const onPathDeleted = useCallback(
    (path: string) => {
      forgetRecentFile(path);
      setStoredPins((stored) => forgetPins(readPins(stored), path));
      setScope((prev) => (prev.kind === "folder" && isWithin(prev.path, path) ? { kind: "all" } : prev));
      setNoteTagsOverrides((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Map<string, string[]>();
        for (const [k, v] of prev) {
          if (isWithin(k, path)) changed = true;
          else next.set(k, v);
        }
        return changed ? next : prev;
      });
    },
    [forgetRecentFile, setStoredPins]
  );

  const onFolderOpened = useCallback(
    (path: string) => {
      rememberVault(path);
      setScope({ kind: "all" });
      if (typeof window === "undefined" || window.innerWidth >= DRAWER_BREAKPOINT) {
        setIsSidebarOpen(true);
      }
    },
    [rememberVault]
  );

  const editorFontTheme = useMemo(
    () =>
      EditorView.theme({
        ".cm-scroller": { fontFamily: editorFontFamily(editorFont), fontSize: `${editorFontSize}px` },
      }),
    [editorFont, editorFontSize]
  );

  // Memoised because the editor reconfigures itself whenever this array's
  // identity changes - rebuilding it every render would put the documents
  // through a reconfiguration on every keystroke.
  const editorPreferences = useMemo(
    () => [
      ...(vimExtension ? [vimExtension] : []),
      editorFontTheme,
      tabSizeExtension(tabSize),
      ...(showLineNumbers ? [noteLineNumbers] : []),
      ...(typewriter ? [typewriterScrolling] : []),
      ...(spellCheck ? [spellcheck(spellLanguage)] : []),
      ...(zen && zenDimming ? [zenFocus] : []),
    ],
    [
      vimExtension,
      editorFontTheme,
      tabSize,
      showLineNumbers,
      typewriter,
      spellCheck,
      spellLanguage,
      zen,
      zenDimming,
    ]
  );

  const typstPreferences = useMemo(
    () => [...(vimExtension ? [vimExtension] : []), editorFontTheme, tabSizeExtension(tabSize)],
    [vimExtension, editorFontTheme, tabSize]
  );

  const {
    editorContainer,
    editorView,
    sideContainer,
    sideView,
    sideFile,
    openToSide,
    closeSide,
    viewGeneration,
    subscribeToStats,
    currentFile,
    openPaths,
    draftPaths,
    dirtyPaths,
    conflicts,
    missing,
    discardMissing,
    recovered,
    restoreRecovered,
    discardRecovered,
    folderData,
    fileIndex,
    loadFolder,
    rootPath,
    openFolder,
    openVault,
    openTarget,
    singleNote,
    setSingleNote,
    naming,
    saveDraftAs,
    cancelNaming,
    save,
    saveDirty,
    flush,
    selectFile,
    openAt,
    retrace,
    closeFile,
    closeFiles,
    openInNewWindow,
    reopenClosedTab,
    reorderTabs,
    cycleFile,
    switchToRecent,
    jumpToFile,
    reloadFromDisk,
    keepMine,
    createFile,
    createNote,
    createFolder,
    textContents,
    updateTextDocument,
    renameEntry,
    duplicateEntry,
    copyEntry,
    moveEntry,
    deleteEntry,
    attachFiles,
    trashFiles,
    restoreEntry,
    emptyTrash,
  } = useFileOperations({
    preferences: editorPreferences,
    autoSave,
    onFolderOpened,
    onPathMoved,
    onPathDeleted,
  });
  const {
    bindings: keymapBindings,
    setBinding: setKeymapBinding,
    resetBinding: resetKeymapBinding,
    resetAll: resetAllKeymaps,
  } = useKeymaps();
  const viewport = useViewport();
  const { width: sidebarWidth, isResizing, startResize, resetWidth } = useResizableSidebar(sidebarSide);
  const {
    width: notesListWidth,
    isResizing: isResizingNotes,
    startResize: startNotesResize,
    resetWidth: resetNotesWidth,
  } = useResizableNotesList(sidebarSide);
  const responsive = useMemo(
    () => resolveResponsivePanels(viewport.width, sidebarWidth, notesListWidth),
    [viewport.width, sidebarWidth, notesListWidth]
  );
  const lastOverlayMode = useRef(responsive.overlayDrawer);
  useEffect(() => {
    if (lastOverlayMode.current === responsive.overlayDrawer) return;
    lastOverlayMode.current = responsive.overlayDrawer;
    setIsSidebarOpen(!responsive.overlayDrawer);
  }, [responsive.overlayDrawer]);

  // The width the left navigation rail and middle notes list take up, for
  // holding the note's column still while they slide in or out.
  const editorArea = useRef<HTMLDivElement>(null);
  const panelSpace =
    isSidebarOpen && !zen && !singleNote && !responsive.overlayDrawer ? responsive.drawerWidth : 0;
  useSteadyColumn(editorArea, panelSpace, !isResizing && !isResizingNotes);

  const hasActiveFile = currentFile !== "";
  const currentOpener = openerFor(currentFile);
  const currentNoteKind = noteKindOf(currentFile);
  const isEditorMain = hasActiveFile && currentOpener !== "image" && currentOpener !== "pdf";
  const isMarkdownMain = isEditorMain && currentNoteKind === "markdown";
  const isSpreadsheetMain = isEditorMain && currentNoteKind === "spreadsheet";
  const isTypstMain = isEditorMain && currentNoteKind === "typst";

  const [tagScanRevision, setTagScanRevision] = useState(0);

  const scannedTagsIndex = useTags(
    currentFile,
    rootPath ?? null,
    fileIndex.notes,
    !!rootPath,
    tagScanRevision
  );
  const tagsIndex = useMemo(
    () => mergeNoteTagsMap(scannedTagsIndex, noteTagsOverrides),
    [scannedTagsIndex, noteTagsOverrides]
  );
  const tagsFor = useCallback(
    (path: string) => (path ? (noteTagsOverrides.get(path) ?? tagsIndex.byNote.get(path) ?? []) : []),
    [noteTagsOverrides, tagsIndex]
  );

  // Migrate any legacy `tags:` YAML frontmatter cleanly into `.kertas/tags.json`
  // so editor content stays 100% separate from note tags.
  useEffect(() => {
    const migrateViewTags = (file: string, view: EditorView | null) => {
      if (!view || !rootPath || !file || !isWithin(file, rootPath) || !isMarkdownNote(file)) return;
      const opener = openerFor(file);
      if (opener === "image" || opener === "pdf") return;
      const text = view.state.doc.toString();
      const legacy = extractLegacyFrontmatterTags(text);
      if (!legacy) return;

      const existing = tagsIndex.byNote.get(file) ?? [];
      const seen = new Set(existing.map((t) => t.toLowerCase()));
      const merged = [...existing];
      for (const tag of legacy.tags) {
        if (!seen.has(tag.toLowerCase())) {
          seen.add(tag.toLowerCase());
          merged.push(tag);
        }
      }

      const anchor = view.state.selection.main.anchor;
      const delta = legacy.stripped.length - text.length;
      const nextAnchor = Math.max(0, Math.min(legacy.stripped.length, anchor + delta));
      view.dispatch({
        changes: { from: 0, to: text.length, insert: legacy.stripped },
        selection: { anchor: nextAnchor },
      });

      setNoteTagsOverrides((prev) => new Map(prev).set(file, merged));
      void invoke<string[]>("set_note_tags", { path: file, tags: merged })
        .then(() => setTagScanRevision((rev) => rev + 1))
        .catch((error) => report("Couldn't migrate note tags", error));
    };

    if (isEditorMain) migrateViewTags(currentFile, editorView);
    if (sideFile) migrateViewTags(sideFile, sideView);
  }, [isEditorMain, editorView, sideView, rootPath, currentFile, sideFile, viewGeneration, tagsIndex]);
  const untaggedCount = useMemo(
    () => fileIndex.notes.filter((path) => !tagsIndex.byNote.has(path)).length,
    [fileIndex.notes, tagsIndex]
  );
  const attachmentsCount = useMemo(
    () => fileIndex.files.filter((entry) => !entry.isDirectory && isVaultAttachment(entry.name)).length,
    [fileIndex.files]
  );
  const notePreviews = useNotePreviews(rootPath ?? null, fileIndex.notes, currentFile, dirtyPaths.size);

  // The open vault's pins, as one list per vault so the sidebar is only
  // handed a new one when they change.
  const pinsRef = useRef(pins);
  useEffect(() => {
    pinsRef.current = pins;
  }, [pins]);
  const vaultPins = useMemo(() => (rootPath ? (pins[rootPath] ?? NO_PINS) : NO_PINS), [pins, rootPath]);
  const refreshVaultMetadata = useCallback(
    async (vaultRoot: string) => {
      if (!isTauri()) return;
      try {
        const legacy = pinsRef.current[vaultRoot] ?? [];
        const syncedPins = await hydrateVaultPins(vaultRoot, legacy);
        setStoredPins((stored) => setVaultPinsInStore(readPins(stored), vaultRoot, syncedPins));
      } catch {
        // Leave existing state intact if the vault was closed mid-flight.
      }
      await hydrateVaultDictionary();
    },
    [setStoredPins]
  );

  useEffect(() => {
    if (!rootPath) return;
    void refreshVaultMetadata(rootPath);
  }, [rootPath, refreshVaultMetadata]);

  const togglePinned = useCallback(
    (path: string) => {
      if (!rootPath) return;
      const nextStore = togglePin(pinsRef.current, rootPath, path);
      setStoredPins(nextStore);
      const nextPaths = nextStore[rootPath] ?? [];
      void persistVaultPins(nextPaths)
        .then((canonical) => {
          setStoredPins((stored) => setVaultPinsInStore(readPins(stored), rootPath, canonical));
        })
        .catch(() => {});
    },
    [rootPath, setStoredPins]
  );
  const { notices, dismiss: dismissNotice, hold: noticeHold } = useNotices();

  const [publishConfigState, setPublishConfigState] = useState<{
    root: string;
    value: PublishConfigView | null;
  } | null>(null);
  const [publishedNotesState, setPublishedNotesState] = useState<{
    root: string;
    value: PublishedNoteEntry[];
  } | null>(null);
  const publishConfig = rootPath && publishConfigState?.root === rootPath ? publishConfigState.value : null;
  const publishedNotes = useMemo(
    () =>
      rootPath && publishedNotesState?.root === rootPath ? publishedNotesState.value : NO_PUBLISHED_NOTES,
    [rootPath, publishedNotesState]
  );
  const [publishTargetPath, setPublishTargetPath] = useState<string | null>(null);
  const [sheetPrintModal, setSheetPrintModal] = useState<{
    path: string;
    intent: SheetPrintIntent;
    selectionRange: CellRange;
  } | null>(null);
  const [sheetPrintBusy, setSheetPrintBusy] = useState(false);
  const [sheetPrintPayload, setSheetPrintPayload] = useState<{
    title: string;
    slice: SheetPrintSlice;
    showGridlines: boolean;
    showHeaders: boolean;
  } | null>(null);
  const sheetSelectionRef = useRef<{ path: string; range: CellRange } | null>(null);

  const openSheetPrintModal = useCallback((path: string, intent: SheetPrintIntent) => {
    const selectionRange =
      sheetSelectionRef.current?.path === path
        ? sheetSelectionRef.current.range
        : normalizeRange({ col: 0, row: 0 }, { col: 0, row: 0 });
    setSheetPrintModal({ path, intent, selectionRange });
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!rootPath || !isTauri()) return;
    const targetRoot = rootPath;
    void Promise.all([getPublishConfig(), listPublishedNotes()])
      .then(([cfg, entries]) => {
        if (cancelled) return;
        setPublishConfigState({ root: targetRoot, value: cfg });
        setPublishedNotesState({ root: targetRoot, value: entries });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [rootPath]);

  const publishedByPath = useMemo(
    () => new Map(publishedNotes.map((entry) => [entry.path, entry])),
    [publishedNotes]
  );
  const currentPublished = !!currentFile && publishedByPath.has(currentFile);

  const handleSyncApplied = useCallback(
    (report: SyncReport) => {
      if (!rootPath) return;
      if (report.metaChanged || report.updatedPaths.length > 0) {
        const targetRoot = rootPath;
        setNoteTagsOverrides(new Map());
        setTagScanRevision((rev) => rev + 1);
        void readVaultPinsFromDisk()
          .then((syncedPins) => {
            setStoredPins((stored) => setVaultPinsInStore(readPins(stored), targetRoot, syncedPins));
          })
          .catch(() => {});
        void hydrateVaultDictionary();
        void listPublishedNotes()
          .then((entries) => setPublishedNotesState({ root: targetRoot, value: entries }))
          .catch(() => {});
      }
    },
    [rootPath, setStoredPins]
  );

  const syncActivitySignature = useMemo(
    () =>
      `${tagScanRevision}:${vaultPins.join("|")}:${fileIndex.notes.length}:${fileIndex.files.length}:${trashFiles.length}`,
    [tagScanRevision, vaultPins, fileIndex.notes.length, fileIndex.files.length, trashFiles.length]
  );

  const { syncConfig, setSyncConfig, syncStatus, triggerSync, reloadSyncState } = useVaultSync({
    rootPath,
    dirtyCount: dirtyPaths.size,
    activitySignature: syncActivitySignature,
    onSyncApplied: handleSyncApplied,
  });

  const handleRemoteVaultConnected = useCallback(
    async (info: ConnectedVaultInfo) => {
      await openVault(info.vaultPath);
      await reloadSyncState();
      await triggerSync();
    },
    [openVault, reloadSyncState, triggerSync]
  );

  const handleOpenManagedVault = useCallback(
    async (path: string) => {
      await openVault(path);
    },
    [openVault]
  );

  // Whatever comes to the front is what was most recently worked in. The
  // scratch note has no path, and is not a file to come back to.
  useEffect(() => {
    if (currentFile) recordRecentFile(currentFile);
  }, [currentFile, recordRecentFile]);

  // What `nuza <path>` started the app on: undefined until the backend has
  // said, then the target or null. It has to be known before the last vault is
  // reopened, or the vault would open first and the command's note after it.
  const [launchTarget, setLaunchTarget] = useState<OpenTarget | null | undefined>(undefined);
  useEffect(() => {
    // The target is handed over once, so when this runs twice - as it does in
    // development, under StrictMode - the second answer is "nothing", and must
    // not take the place of the first.
    invoke<OpenTarget | null>("take_launch_target")
      .then((target) => setLaunchTarget((current) => current ?? target))
      .catch(() => setLaunchTarget((current) => current ?? null));
  }, []);

  // Picking up where you left off: the vault most recently opened is reopened
  // on launch, so the app starts in a folder rather than on an empty picker.
  // A path given on the command line is where it starts instead.
  const reopened = useRef(false);
  useEffect(() => {
    if (reopened.current || launchTarget === undefined) return;

    if (launchTarget) {
      reopened.current = true;
      void openTarget(launchTarget);
      return;
    }

    // A window opened with File > New Window is for a vault of its own choosing:
    // reopening the last one there would put two windows on one vault.
    if (!isMainWindow()) {
      reopened.current = true;
      return;
    }

    // Marked as done only once there was something to do. Setting it on the
    // first run regardless means an empty list - which is what a vault store
    // that answers asynchronously would hand over first - spends the one
    // chance this has to reopen anything.
    const [lastUsed] = vaults;
    if (!lastUsed) return;

    reopened.current = true;
    void openVault(lastUsed.path);
  }, [vaults, openVault, openTarget, launchTarget]);

  // The native effect only has to be on while something is meant to show
  // through; the amount itself is painted by the window's own background.
  //
  // Deliberately keyed on the switch rather than on the amount: applying it
  // hangs a fresh NSVisualEffectView off the window, so depending on the number
  // would rebuild the window's backing layer on every frame of a slider drag.
  //
  // Zen mode is a solid black page whatever the setting says: nothing of the
  // desktop behind the note, so the effect is taken off for as long as it is on.
  const wantsTransparency = appearance.transparency > 0 && !zen;
  useEffect(() => {
    invoke<boolean>("set_transparency", { enabled: wantsTransparency })
      .then(setHasBackdrop)
      .catch((error) => {
        report("Couldn't change the window transparency", error);
        setHasBackdrop(false);
      });
  }, [wantsTransparency]);

  // An embed names a file, and which file that is depends on what the vault
  // holds. The editors are told when that changes, and when a note comes to
  // the front that may have been drawn before the list was known - but only
  // a note with an embed in it is put through being drawn again.
  const vaultFileList = fileIndex.files;
  useEffect(() => {
    setVaultFiles(
      rootPath ?? "",
      vaultFileList.map((file) => file.path)
    );
    for (const view of [editorView, sideView]) {
      if (view && hasEmbeds(view.state.doc)) view.dispatch({ effects: refreshEmbeds.of(null) });
    }
  }, [rootPath, vaultFileList, editorView, sideView, sideFile, viewGeneration]);

  // The open note's file, for the footer's "edited a while ago". The scratch
  // note has none.
  const notePath = rootPath && isWithin(currentFile, rootPath) ? currentFile : null;

  const outline = useOutline(editorView);
  const onJumpToHeading = useCallback(
    (from: number) => {
      if (editorView) jumpToHeadingAt(editorView, from);
    },
    [editorView]
  );

  /**
   * Moves by heading in whichever pane has the keyboard - the main one when
   * neither does, since the chord works from the sidebar too.
   */
  const moveByHeading = useCallback(
    (move: (view: EditorView) => boolean) => {
      const view = sideView?.hasFocus ? sideView : editorView;
      if (view) move(view);
    },
    [editorView, sideView]
  );

  // Stable identities, so the memoised chrome around the editor is not
  // re-rendered by a handler that was rebuilt for no reason.
  const returnFocusToEditor = useCallback(() => editorView?.focus(), [editorView]);

  useEffect(() => {
    if (renamingTabPath && !openPaths.includes(renamingTabPath) && renamingTabPath !== sideFile) {
      setRenamingTabPath(null);
    }
  }, [openPaths, renamingTabPath, sideFile]);

  const handleCreateNote = useCallback(
    async (folder?: string | null, kind: NoteKind = "markdown") => {
      const created = await createNote(folder, kind);
      if (created && created !== UNTITLED_FILE) {
        setRenamingTabPath(created);
      }
    },
    [createNote]
  );

  const startTabRename = useCallback(
    (path: string) => {
      if (!rootPath || !isWithin(path, rootPath)) return;
      setRenamingTabPath(path);
    },
    [rootPath]
  );

  const handleRenameTab = useCallback(
    async (path: string, newName: string) => {
      setRenamingTabPath(null);
      if (rootPath && isWithin(path, rootPath)) {
        await renameEntry(path, newName);
      }
      requestAnimationFrame(() => editorView?.focus());
    },
    [rootPath, renameEntry, editorView]
  );

  const handleCancelTabRename = useCallback(() => {
    setRenamingTabPath(null);
    requestAnimationFrame(() => editorView?.focus());
  }, [editorView]);

  const addNoteTag = useCallback(
    (path: string, rawTag: string) => {
      if (!path) return;
      const opener = openerFor(path);
      if (opener === "image" || opener === "pdf") return;
      const tag = normalizeTagName(rawTag);
      if (!tag) return;
      const existing = tagsFor(path);
      if (existing.some((t) => t.toLowerCase() === tag.toLowerCase())) return;

      const nextTags = [...existing, tag];
      setNoteTagsOverrides((prev) => new Map(prev).set(path, nextTags));
      if (rootPath && isWithin(path, rootPath)) {
        void invoke<string[]>("set_note_tags", { path, tags: nextTags })
          .then((saved) => {
            setNoteTagsOverrides((prev) => new Map(prev).set(path, saved));
            setTagScanRevision((rev) => rev + 1);
          })
          .catch((error) => report("Couldn't save tag", error));
      }
    },
    [tagsFor, rootPath]
  );

  const removeNoteTag = useCallback(
    (path: string, tag: string) => {
      if (!path) return;
      const opener = openerFor(path);
      if (opener === "image" || opener === "pdf") return;
      const existing = tagsFor(path);
      const needle = tag.trim().replace(/^#+/, "").toLowerCase();
      const nextTags = existing.filter((t) => t.toLowerCase() !== needle);
      if (nextTags.length === existing.length) return;

      setNoteTagsOverrides((prev) => new Map(prev).set(path, nextTags));
      if (rootPath && isWithin(path, rootPath)) {
        void invoke<string[]>("set_note_tags", { path, tags: nextTags })
          .then((saved) => {
            setNoteTagsOverrides((prev) => new Map(prev).set(path, saved));
            setTagScanRevision((rev) => rev + 1);
          })
          .catch((error) => report("Couldn't remove tag", error));
      }
    },
    [tagsFor, rootPath]
  );

  const selectTagFilter = useCallback((tag: string) => {
    setScope({ kind: "tag", tag });
    setIsSidebarOpen(true);
  }, []);

  /**
   * Where the editor's own menu is open, if it is. It stands in for the
   * webview's, so it carries cut, copy and paste as that one did, alongside
   * what is nuza's own. A right-click inside a property's field still gets
   * the webview's - that is a text box, with a text box's menu.
   */
  const [editorMenu, setEditorMenu] = useState<{
    x: number;
    y: number;
    view: EditorView;
    /** The misspelled word that was right-clicked, if it was one. */
    spelling: SpellingFix | null;
  } | null>(null);
  /** The editor the link picker was opened from, for the link to be written into. */
  const [linkView, setLinkView] = useState<EditorView | null>(null);
  const closeEditorMenu = useCallback(() => setEditorMenu(null), []);
  /** Whether the note picker for a new wiki-link is open. */
  const [isLinkPickerOpen, setIsLinkPickerOpen] = useState(false);

  const openEditorMenu = useCallback((event: React.MouseEvent, view: EditorView | null) => {
    if (!view) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    event.preventDefault();
    const spelling = spellingAt(view, event.clientX, event.clientY);
    spelling?.select();
    setEditorMenu({ x: event.clientX, y: event.clientY, view, spelling });
  }, []);

  const selectedText = useCallback(
    (view: EditorView) =>
      view.state.selection.ranges.map((range) => view.state.sliceDoc(range.from, range.to)).join("\n"),
    []
  );

  const copySelection = useCallback(
    async (view: EditorView, cut: boolean) => {
      try {
        await copyText(selectedText(view));
        if (cut) view.dispatch(view.state.replaceSelection(""), { userEvent: "delete.cut" });
      } catch (error) {
        report(cut ? "Couldn't cut that" : "Couldn't copy that", error);
      }
      view.focus();
    },
    [selectedText]
  );

  // Pasted through the editor's own paste handling, as a keyboard paste is,
  // so lists continue and nothing arrives as anything but text.
  const pasteClipboard = useCallback(async (view: EditorView) => {
    view.focus();
    try {
      const text = await navigator.clipboard.readText();
      view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste" });
    } catch (error) {
      report(`Couldn't paste from here - ${isMacPlatform() ? "⌘" : "Ctrl+"}V still works`, error);
    }
  }, []);

  /**
   * Writes a link to the chosen note where the caret is - by name, or by path
   * where another note of that name would be found first - with any selected
   * text as the link's label.
   */
  const linkToNote = useCallback(
    (path: string, targetView?: EditorView | null) => {
      const view = targetView ?? linkView ?? editorView;
      if (!view || !rootPath) return;
      const notes = fileIndex.notes;

      // Resolved from the folder of the note the link is going into, which in
      // the split is not the one in the main pane.
      const writingIn = view === sideView && sideFile ? sideFile : currentFile;
      const target = wikiTargetFor(path, notes, rootPath, directoryOf(writingIn) || rootPath);
      const { from, to } = view.state.selection.main;
      const insert = wikiLinkText(target, view.state.sliceDoc(from, to));
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        userEvent: "input",
      });
      view.focus();
    },
    [linkView, editorView, sideView, sideFile, rootPath, fileIndex.notes, currentFile]
  );

  const insertAttachmentIntoView = useCallback(
    (attachmentPath: string, targetView?: EditorView | null) => {
      const view = targetView ?? (sideView?.hasFocus ? sideView : editorView);
      if (!view || !rootPath) return;
      const writingIn = view === sideView && sideFile ? sideFile : currentFile;
      const baseDir = writingIn && isWithin(writingIn, rootPath) ? directoryOf(writingIn) : rootPath;
      const target = encodeLinkTarget(relativePath(baseDir || rootPath, attachmentPath));
      const name = fileNameOf(attachmentPath);
      const markdown = isImagePath(attachmentPath) ? `![${name}](${target})` : `[${name}](${target})`;
      const { from } = view.state.selection.main;
      const onOwnLine = from === 0 || view.state.doc.sliceString(from - 1, from) === "\n";
      const insert = `${onOwnLine ? "" : "\n"}${markdown}\n`;
      view.dispatch({
        changes: { from, insert },
        selection: { anchor: from + insert.length },
        scrollIntoView: true,
        userEvent: "input",
      });
      view.focus();
    },
    [editorView, sideView, sideFile, rootPath, currentFile]
  );

  const insertImagesFromPicker = useCallback(
    async (targetView?: EditorView | null) => {
      if (!rootPath) {
        report("Open a folder first to insert images");
        return;
      }
      try {
        const attached = await pickAndAttachImages(joinPath(rootPath, MEDIA_FOLDER));
        for (const path of attached) {
          announceAttachment(path);
          if (isEditorMain || targetView) insertAttachmentIntoView(path, targetView);
        }
      } catch (error) {
        report("Couldn't insert image", error);
      }
    },
    [rootPath, isEditorMain, insertAttachmentIntoView]
  );

  /**
   * A tab let go of outside the window: that note leaves this window for one
   * of its own, on the same vault, where it was dropped. The same thing "Move
   * to New Window" in the tab's menu does, by the gesture people reach for.
   */
  const tearOffTab = useCallback(
    (path: string, frame: { x: number; y: number; width: number; height: number }) => {
      void openInNewWindow(path, true, frame);
    },
    [openInNewWindow]
  );

  /**
   * Prints the open note. CodeMirror only draws the lines near the screen, and
   * draws the whole note while printing - which it learns from `beforeprint`,
   * an event the native print panel does not always send. So it is sent here
   * first, and the note is laid out in full before the panel reads it.
   */
  const printNote = useCallback(() => {
    window.dispatchEvent(new Event("beforeprint"));
    invoke("print_page").catch((error) => report("Couldn't open the print dialog", error));
  }, []);

  useEffect(() => {
    if (!sheetPrintPayload) return;
    const style = document.createElement("style");
    style.textContent = `@media print { @page { size: ${sheetPrintPayload.slice.resolvedOrientation}; margin: 12mm; } }`;
    document.head.appendChild(style);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      style.remove();
      setSheetPrintPayload(null);
    };
    window.addEventListener("afterprint", cleanup, { once: true });

    const frame = requestAnimationFrame(() => {
      invoke("print_page").catch((error) => {
        report("Couldn't open the print dialog", error);
        cleanup();
      });
    });
    const fallback = window.setTimeout(cleanup, 60_000);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(fallback);
      window.removeEventListener("afterprint", cleanup);
      style.remove();
    };
  }, [sheetPrintPayload]);

  const readNoteContent = useCallback(
    async (path: string) => {
      if (path === currentFile) {
        if (noteKindOf(path) === "markdown") {
          return editorView?.state.doc.toString() ?? "";
        }
        return textContents.get(currentFile) ?? "";
      }
      if (path === sideFile && noteKindOf(path) === "markdown" && sideView) {
        return sideView.state.doc.toString();
      }
      return invoke<string>("read_file", { path });
    },
    [currentFile, sideFile, editorView, sideView, textContents]
  );

  const handleExportNotePdf = useCallback(
    async (targetPath?: string) => {
      const path = targetPath ?? currentFile;
      if (!path || !NOTE_PATTERN.test(path)) return;
      const kind = noteKindOf(path);

      if (kind === "spreadsheet") {
        openSheetPrintModal(path, "pdf");
        return;
      }

      try {
        const content = await readNoteContent(path);
        if (kind === "typst") {
          const saved = await invoke<string | null>("export_typst_pdf", {
            sourcePath: path,
            source: content,
          });
          if (saved) report(`Exported PDF to ${fileNameOf(saved)}`);
          return;
        }

        const mermaidSvgs = await renderMermaidBlocks(content, { forPdf: true });
        const { typstSource, virtualAssets } = markdownToTypst(content, {
          notePath: path,
          rootPath,
          vaultFiles: fileIndex.files.map((f) => f.path),
          vaultNotes: fileIndex.notes,
          mermaidSvgs,
        });
        const saved = await invoke<string | null>("export_generated_pdf", {
          sourcePath: path,
          typstSource,
          virtualAssets,
        });
        if (saved) report(`Exported PDF to ${fileNameOf(saved)}`);
      } catch (error) {
        report("Couldn't export PDF", error);
      }
    },
    [currentFile, openSheetPrintModal, readNoteContent, rootPath, fileIndex]
  );

  const handlePrintNoteAction = useCallback(
    async (targetPath?: string) => {
      const path = targetPath ?? currentFile;
      if (!path || !NOTE_PATTERN.test(path)) return;
      const kind = noteKindOf(path);

      if (kind === "spreadsheet") {
        openSheetPrintModal(path, "print");
        return;
      }
      if (kind === "typst") {
        void handleExportNotePdf(path);
        return;
      }

      if (path !== currentFile) {
        await selectFile(path);
        requestAnimationFrame(() => printNote());
      } else {
        printNote();
      }
    },
    [currentFile, openSheetPrintModal, handleExportNotePdf, selectFile, printNote]
  );

  const handleConfirmSheetPrint = useCallback(
    async (intent: SheetPrintIntent, options: SheetPrintOptions) => {
      if (!sheetPrintModal) return;
      const { path, selectionRange } = sheetPrintModal;
      setSheetPrintBusy(true);
      try {
        const raw = await readNoteContent(path);
        const doc = parseSheet(raw, isCsvPath(path)).doc;
        const evaluated = evaluateSheet(doc);
        const title = path === UNTITLED_FILE ? "Untitled" : stripNoteExt(fileNameOf(path));

        if (intent === "pdf") {
          const typstSource = spreadsheetToTypst(doc, evaluated, title, selectionRange, options);
          const saved = await invoke<string | null>("export_generated_pdf", {
            sourcePath: path,
            typstSource,
            virtualAssets: {},
          });
          setSheetPrintModal(null);
          if (saved) report(`Exported PDF to ${fileNameOf(saved)}`);
          return;
        }

        const slice = resolveSheetPrintSlice(doc, evaluated, selectionRange, options);
        setSheetPrintModal(null);
        setSheetPrintPayload({
          title,
          slice,
          showGridlines: options.showGridlines,
          showHeaders: options.showHeaders,
        });
      } catch (error) {
        report(intent === "pdf" ? "Couldn't export PDF" : "Couldn't prepare spreadsheet print", error);
      } finally {
        setSheetPrintBusy(false);
      }
    },
    [sheetPrintModal, readNoteContent]
  );

  const handlePublishNoteSubmit = useCallback(
    async (slug: string): Promise<PublishedNoteEntry> => {
      if (!publishTargetPath) throw new Error("No note selected");
      const path = publishTargetPath;
      const targetRoot = rootPath;
      const kind = noteKindOf(path);
      const raw = await readNoteContent(path);
      const noteTitle = path === UNTITLED_FILE ? "Untitled" : stripNoteExt(fileNameOf(path));

      let result: PublishedNoteEntry;
      if (kind === "typst") {
        result = await publishNote({
          notePath: path,
          noteKind: "typst",
          slug,
          typstSource: raw,
          assets: [],
        });
      } else if (kind === "spreadsheet") {
        const doc = parseSheet(raw, isCsvPath(path)).doc;
        const evaluated = evaluateSheet(doc);
        const htmlContent = spreadsheetToPublishedHtml({ doc, evaluated, title: noteTitle });
        result = await publishNote({
          notePath: path,
          noteKind: "spreadsheet",
          slug,
          htmlContent,
          assets: [],
        });
      } else {
        const cleanSlug = slugifyNoteName(slug);
        const mermaidSvgs = await renderMermaidBlocks(raw, { forPdf: false, dark: false });
        const { html, assets } = await markdownToPublishedHtml({
          markdown: raw,
          notePath: path,
          noteTitle,
          slug: cleanSlug,
          rootPath,
          vaultFiles: fileIndex.files.map((f) => f.path),
          vaultNotes: fileIndex.notes,
          publishedNotes,
          mermaidSvgs,
          renderMathSvg: async (source, block) => {
            try {
              return await invoke<string>("render_typst_math", { source, block });
            } catch {
              return null;
            }
          },
        });
        result = await publishNote({
          notePath: path,
          noteKind: "markdown",
          slug: cleanSlug,
          htmlContent: html,
          assets,
        });
      }

      const nextList = await listPublishedNotes().catch(() => null);
      if (nextList && targetRoot) setPublishedNotesState({ root: targetRoot, value: nextList });
      return result;
    },
    [publishTargetPath, readNoteContent, rootPath, fileIndex, publishedNotes]
  );

  const handleUnpublishNote = useCallback(
    async (notePath: string) => {
      const targetRoot = rootPath;
      await unpublishNote(notePath);
      const nextList = await listPublishedNotes().catch(() => null);
      if (nextList && targetRoot) setPublishedNotesState({ root: targetRoot, value: nextList });
    },
    [rootPath]
  );

  /** Where a tab's own menu is open, and for which tab. */
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const openTabMenu = useCallback((path: string, x: number, y: number) => setTabMenu({ x, y, path }), []);
  const closeTabMenu = useCallback(() => setTabMenu(null), []);

  const tabMenuItems = useCallback(
    (path: string) => {
      // The scratch note has no file: nothing to show in a folder, no path to copy.
      const isSide = path === sideFile;
      const isFile = !!rootPath && isWithin(path, rootPath);
      const copy = (text: string) =>
        void copyText(text).catch((error) => report("Couldn't copy that", error));
      const others = isSide ? [] : tabsToClose(openPaths, path, "others");
      const toTheRight = isSide ? [] : tabsToClose(openPaths, path, "right");

      return [
        { label: "Close", onClick: () => (isSide ? closeSide() : closeFile(path)) },
        ...(others.length ? [{ label: "Close Others", onClick: () => closeFiles(others) }] : []),
        ...(toTheRight.length
          ? [{ label: "Close to the Right", onClick: () => closeFiles(toTheRight) }]
          : []),
        ...(isFile
          ? [
              ...(path !== currentFile && !isSide
                ? [{ label: "Open to the Side", onClick: () => void openToSide(path) }]
                : []),
              ...(NOTE_PATTERN.test(path)
                ? [
                    { label: "Move to New Window", onClick: () => void openInNewWindow(path, true) },
                    {
                      label: "Export to PDF...",
                      onClick: () => void handleExportNotePdf(path),
                      divided: true,
                    },
                    ...(noteKindOf(path) === "markdown" || noteKindOf(path) === "spreadsheet"
                      ? [{ label: "Print...", onClick: () => void handlePrintNoteAction(path) }]
                      : []),
                    { label: "Publish to Web...", onClick: () => setPublishTargetPath(path) },
                  ]
                : []),
              { label: "Rename", onClick: () => startTabRename(path) },
              {
                label: "Reveal in Sidebar",
                onClick: () => {
                  setZen(false);
                  setIsSidebarOpen(true);
                  sidebarRef.current?.revealPath(path);
                },
              },
              {
                label: revealLabel(),
                onClick: () =>
                  void revealItemInDir(path).catch((error) => report("Couldn't show that file", error)),
              },
              { label: "Copy Path", onClick: () => copy(path) },
              { label: "Copy Relative Path", onClick: () => copy(relativePath(rootPath ?? "", path)) },
            ]
          : []),
      ];
    },
    [
      rootPath,
      openPaths,
      currentFile,
      sideFile,
      closeFile,
      closeFiles,
      closeSide,
      openToSide,
      openInNewWindow,
      handleExportNotePdf,
      handlePrintNoteAction,
      startTabRename,
    ]
  );

  const editorMenuItems = useCallback(
    (view: EditorView, spelling: SpellingFix | null): ContextMenuItem[] => {
      const hasSelection = view.state.selection.ranges.some((range) => !range.empty);
      // Spelling fixes lead, as they do in a native text field, with a line
      // between them and the usual cut, copy and paste.
      const fixes: ContextMenuItem[] = spelling
        ? [
            ...spelling.suggestions.map((suggestion) => ({
              label: suggestion,
              onClick: () => spelling.replaceWith(suggestion),
            })),
            { label: "Add to Dictionary", onClick: spelling.addToDictionary },
            { label: "Ignore Spelling", onClick: spelling.ignore },
          ]
        : [];
      const items: ContextMenuItem[] = [
        ...(hasSelection
          ? [
              { label: "Cut", onClick: () => void copySelection(view, true) },
              { label: "Copy", onClick: () => void copySelection(view, false) },
            ]
          : []),
        { label: "Paste", onClick: () => void pasteClipboard(view) },
        ...(rootPath
          ? [
              {
                label: "Link to Note…",
                onClick: () => {
                  setLinkView(view);
                  setIsLinkPickerOpen(true);
                },
              },
              {
                label: "Insert Image…",
                onClick: () => void insertImagesFromPicker(view),
              },
            ]
          : []),
        canAddFrontmatter(view)
          ? { label: "Add Frontmatter", onClick: () => addFrontmatter(view) }
          : { label: "Add Property", onClick: () => addProperty(view) },
      ];
      if (fixes.length > 0) items[0] = { ...items[0], divided: true };
      return [...fixes, ...items];
    },
    [rootPath, copySelection, pasteClipboard, insertImagesFromPicker]
  );

  /**
   * Opening the panel puts the keyboard in it, and closing it gives the
   * keyboard back - a collapsed sidebar is `inert`, so focus left inside one
   * would be focus nowhere at all, and the next keystroke would go to the
   * window rather than to the note.
   */
  const toggleSidebar = useCallback(() => {
    // A note on its own has no sidebar; asking for one opens its folder up.
    if (singleNote) {
      setSingleNote(false);
      setIsSidebarOpen(true);
      sidebarRef.current?.focusTree();
      return;
    }
    setIsSidebarOpen((open) => {
      if (open) returnFocusToEditor();
      else sidebarRef.current?.focusTree();
      return !open;
    });
  }, [returnFocusToEditor, singleNote, setSingleNote]);
  const openSettings = useCallback(() => {
    setSettingsSection("general");
    setIsSettingsOpen(true);
  }, []);
  const openSyncSettings = useCallback(() => {
    setSettingsSection("sync");
    setIsSettingsOpen(true);
  }, []);
  /** A note chosen from the single-note window's picker: opened there, in place. */
  const openNoteHere = useCallback(
    (path: string) => void openTarget({ kind: "file", path, single: true }),
    [openTarget]
  );
  const closeQuickOpen = useCallback(() => setIsQuickOpenOpen(false), []);
  const closeQuickSettings = useCallback(() => {
    setIsQuickSettingsOpen(false);
    returnFocusToEditor();
  }, [returnFocusToEditor]);

  /** Everything in settings that is a switch, for the palette that flips them. */
  const toggleSettings = useMemo<ToggleSetting[]>(
    () => [
      {
        id: "auto-save",
        title: "Auto Save",
        description: "Automatically save notes to disk shortly after editing",
        enabled: autoSave,
        onToggle: setAutoSave,
      },
      {
        id: "vim-mode",
        title: "Vim Mode",
        description: "Enable Vim keybindings for the editor",
        enabled: vimEnabled,
        onToggle: setVimEnabled,
      },
      {
        id: "line-numbers",
        title: "Line Numbers",
        description: "Show line numbers in the editor gutter",
        enabled: showLineNumbers,
        onToggle: setShowLineNumbers,
      },
      {
        id: "typewriter-scrolling",
        title: "Typewriter Scrolling",
        description: "Keep the line you are writing in the middle of the window",
        enabled: typewriter,
        onToggle: setTypewriter,
      },
      {
        id: "spell-check",
        title: "Spell Check",
        description: "Underline misspelled words as you write",
        enabled: spellCheck,
        onToggle: setSpellCheck,
      },
      {
        id: "section-guides",
        title: "Section Guides",
        description: "Marks for a note's headings down the edge",
        enabled: sectionGuides,
        onToggle: setSectionGuides,
      },
      {
        id: "note-titles",
        title: "Note Titles in Sidebar",
        description: "Show notes by their title instead of their file name",
        enabled: noteTitles,
        onToggle: setNoteTitles,
      },
      {
        id: "zen-mode",
        title: "Zen Mode",
        description: "Hide everything but the note",
        enabled: zen,
        onToggle: setZen,
      },
      {
        id: "zen-dimming",
        title: "Dim in Zen Mode",
        description: "In zen mode, fade everything but the paragraph you are writing",
        enabled: zenDimming,
        onToggle: setZenDimming,
      },
      {
        id: "compact-mode",
        title: "Compact Mode",
        description: "Tighter rows in the sidebar, tabs and status bars",
        enabled: compactMode,
        onToggle: setCompactMode,
      },
      {
        id: "sidebar-left",
        title: "Sidebar on the Left",
        description: "Dock the file tree on the left of the window",
        enabled: sidebarSide === "left",
        onToggle: (on: boolean) => setSidebarSide(on ? "left" : "right"),
      },
    ],
    [
      autoSave,
      setAutoSave,
      vimEnabled,
      setVimEnabled,
      showLineNumbers,
      setShowLineNumbers,
      typewriter,
      setTypewriter,
      spellCheck,
      setSpellCheck,
      sectionGuides,
      setSectionGuides,
      noteTitles,
      setNoteTitles,
      zen,
      zenDimming,
      setZenDimming,
      compactMode,
      setCompactMode,
      sidebarSide,
      setSidebarSide,
    ]
  );

  // Named rather than inlined into the handler table: the macOS menu bar needs
  // the same action, since ⌘W is a key equivalent there and never reaches the
  // keymap listener.
  /**
   * mod+W. With nothing open but the scratch note there is no tab left to
   * close, and the window goes instead: hidden, for the main window on macOS,
   * where the Dock brings it back as it was; closed, for any other.
   */
  const closeCurrentTab = useCallback(() => {
    const nothingOpen = !currentFile || (openPaths.length <= 1 && currentFile === UNTITLED_FILE);
    if (nothingOpen) {
      invoke("close_or_hide_window").catch((error) => report("Couldn't close the window", error));
      return;
    }
    closeFile(currentFile);
  }, [closeFile, currentFile, openPaths]);

  /**
   * Runs a formatting command on the note, when the note is what has the
   * keyboard. The chords fire everywhere else too - they carry a modifier -
   * and bolding the note from the sidebar's rename box would be a surprise.
   */
  const format = useCallback(
    (command: StateCommand) => {
      const focused = editorView?.hasFocus ? editorView : sideView?.hasFocus ? sideView : null;
      if (focused) command(focused);
    },
    [editorView, sideView]
  );

  const keymapHandlers = useMemo(
    () => ({
      "toggle-sidebar": () => {
        // Asking for the sidebar is asking to leave zen mode, which has none.
        if (zen) {
          setZen(false);
          setIsSidebarOpen(true);
          sidebarRef.current?.focusTree();
        } else toggleSidebar();
      },
      "toggle-zen-mode": () => setZen((on) => !on),
      "save-file": save,
      "open-folder": openFolder,
      "quick-open": () => setIsQuickOpenOpen((open) => !open),
      "search-files": () => {
        // The columns have to be open - and un-`inert` - before the search input
        // can take focus.
        setDrawerPane("notes");
        setIsSidebarOpen(true);
        requestAnimationFrame(() => notesListRef.current?.focusSearch());
      },
      "insert-image": () => void insertImagesFromPicker(),
      "new-window": () =>
        void invoke("open_new_window").catch((error) => report("Couldn't open a window", error)),
      "open-settings": () => setIsSettingsOpen((open) => !open),
      "quick-settings": () => (isQuickSettingsOpen ? closeQuickSettings() : setIsQuickSettingsOpen(true)),
      "toggle-vim-mode": () => setVimEnabled((enabled) => !enabled),
      "increase-font-size": () =>
        setEditorFontSize((size) => clampEditorFontSize(size + EDITOR_FONT_SIZE_STEP)),
      "decrease-font-size": () =>
        setEditorFontSize((size) => clampEditorFontSize(size - EDITOR_FONT_SIZE_STEP)),
      "next-tab": () => cycleFile(1),
      "previous-tab": () => cycleFile(-1),
      "recent-tab": switchToRecent,
      "close-tab": closeCurrentTab,
      "reopen-closed-tab": () => void reopenClosedTab(),
      "go-back": () => void retrace("back"),
      "go-forward": () => void retrace("forward"),
      "new-note": () => void handleCreateNote(sidebarRef.current?.newNoteFolder()),
      "reset-font-size": () => setEditorFontSize(DEFAULT_EDITOR_FONT_SIZE),
      "toggle-inline-code": () => format(toggleInlineCode),
      "toggle-strikethrough": () => format(toggleStrikethrough),
      "toggle-bullet-list": () => format(toggleBulletList),
      "toggle-numbered-list": () => format(toggleNumberedList),
      "toggle-task-list": () => format(toggleTaskList),
      "toggle-blockquote": () => format(toggleBlockquote),
      "heading-1": () => format(setHeading(1)),
      "heading-2": () => format(setHeading(2)),
      "heading-3": () => format(setHeading(3)),
      "heading-4": () => format(setHeading(4)),
      "heading-5": () => format(setHeading(5)),
      "heading-6": () => format(setHeading(6)),
      "heading-none": () => format(setHeading(0)),
      "toggle-bold": () => format(toggleBold),
      "toggle-italic": () => format(toggleItalic),
      "insert-link": () => format(insertLink),
      "print-note": () => void handlePrintNoteAction(),
      "next-heading": () => moveByHeading(nextHeading),
      "previous-heading": () => moveByHeading(previousHeading),
    }),
    [
      save,
      openFolder,
      setVimEnabled,
      setEditorFontSize,
      cycleFile,
      switchToRecent,
      closeCurrentTab,
      reopenClosedTab,
      toggleSidebar,
      format,
      handlePrintNoteAction,
      moveByHeading,
      handleCreateNote,
      retrace,
      zen,
      isQuickSettingsOpen,
      closeQuickSettings,
      insertImagesFromPicker,
    ]
  );

  useKeymapListener(keymapBindings, keymapHandlers);

  // Every action with a handler, for the palette: by its name, with its
  // shortcut. Not the palette itself, which is already open.
  const paletteCommands = useMemo<PaletteCommand[]>(
    () => [
      ...KEYMAP_ACTIONS.flatMap((action) => {
        const run = (keymapHandlers as Partial<Record<KeymapAction, () => void>>)[action.id];
        if (!run || action.id === "quick-settings") return [];
        const binding = keymapBindings[action.id];
        return [
          {
            id: action.id,
            title: action.label,
            description: action.description,
            shortcut: binding ? formatBinding(binding) : "",
            run,
          },
        ];
      }),
      {
        id: "new-spreadsheet",
        title: "New Spreadsheet",
        description: "Create a simple spreadsheet (.sheet.json) in the active folder",
        shortcut: "",
        run: () => void handleCreateNote(sidebarRef.current?.newNoteFolder(), "spreadsheet"),
      },
      {
        id: "new-typst",
        title: "New Typst Document",
        description: "Create a Typst code document (.typ) with live PDF preview",
        shortcut: "",
        run: () => void handleCreateNote(sidebarRef.current?.newNoteFolder(), "typst"),
      },
      ...(hasActiveFile && NOTE_PATTERN.test(currentFile)
        ? [
            {
              id: "export-pdf",
              title: "Export Note to PDF...",
              description: "Export the open note (Markdown, Typst, or Spreadsheet) to PDF",
              shortcut: "",
              run: () => void handleExportNotePdf(),
            },
            {
              id: "publish-web",
              title: "Publish Note to Web...",
              description: "Share the open note as a public web page or PDF via S3 / Cloudflare R2",
              shortcut: "",
              run: () => setPublishTargetPath(currentFile),
            },
          ]
        : []),
    ],
    [keymapHandlers, keymapBindings, handleCreateNote, hasActiveFile, currentFile, handleExportNotePdf]
  );

  /** Does what an action's keys would, for something on screen that offers it. */
  const runAction = useCallback(
    (action: KeymapAction) => (keymapHandlers as Partial<Record<KeymapAction, () => void>>)[action]?.(),
    [keymapHandlers]
  );

  // The two extra buttons on the side of a mouse, which go back and forward
  // everywhere else they are found.
  useEffect(() => {
    function onMouseUp(event: MouseEvent) {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      void retrace(event.button === 3 ? "back" : "forward");
    }

    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, [retrace]);
  useCloseTabMenu(keymapBindings["close-tab"], closeCurrentTab);
  useSaveOnExit(flush);

  // mod+1..8 jump to that tab and mod+9 to the last, matching what browsers and
  // editors do. These stay fixed rather than joining the rebindable keymap list,
  // which would mean nine near-identical rows in Settings for a convention
  // nobody reassigns.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const usesMod = isMacPlatform() ? event.metaKey : event.ctrlKey;
      if (!usesMod || event.altKey || event.shiftKey) return;
      if (event.key < "1" || event.key > "9") return;

      event.preventDefault();
      jumpToFile(event.key === "9" ? -1 : Number(event.key) - 1);
    }

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [jumpToFile]);

  // The Vim adapter only exists on the editor while the extension is part of
  // its configuration, so the mode indicator is wired up after the editor has
  // been reconfigured rather than when it was first created. Opening a document
  // builds a new adapter, which is what viewGeneration follows: without it the
  // listener stays on the adapter the old document left behind and the
  // indicator sits on whichever mode it was last told about.
  useEffect(() => {
    if (!vimModule || !vimEnabled || !editorView) return;

    const cm = vimModule.getCM(editorView);
    if (!cm) return;

    // A new adapter starts in normal mode, whatever the last one was showing.
    setMode("normal");

    const onModeChange = (event: { mode: string }) => setMode(event.mode);
    cm.on("vim-mode-change", onModeChange);
    return () => cm.off("vim-mode-change", onModeChange);
  }, [vimModule, vimEnabled, editorView, viewGeneration]);

  useEffect(() => {
    if (!vimModule) return;
    vimModule.Vim.defineEx("write", "w", async () => {
      await save();
    });
    // `:wa` means every buffer, not just the one in front of you.
    vimModule.Vim.defineEx("wall", "wa", async () => {
      await saveDirty();
    });
    // `]]` and `[[`: by section, as they move in Vim through a file of them.
    vimModule.Vim.defineAction("nuzaNextHeading", (cm: { cm6: EditorView }) => void nextHeading(cm.cm6));
    vimModule.Vim.defineAction(
      "nuzaPreviousHeading",
      (cm: { cm6: EditorView }) => void previousHeading(cm.cm6)
    );
    vimModule.Vim.mapCommand("]]", "action", "nuzaNextHeading", {}, { context: "normal" });
    vimModule.Vim.mapCommand("[[", "action", "nuzaPreviousHeading", {}, { context: "normal" });
  }, [vimModule, save, saveDirty]);

  const dismissDrawerIfOverlay = useCallback(() => {
    if (responsive.overlayDrawer) setIsSidebarOpen(false);
  }, [responsive.overlayDrawer]);

  const drawerOpen = isSidebarOpen && !zen && !singleNote;
  const drawerVisibleOnPhone = responsive.mode !== "phone";

  return (
    <main
      className="relative h-dvh min-h-0 flex flex-col text-white overflow-hidden transition-[background-color] duration-300 motion-reduce:transition-none print:block print:h-auto print:overflow-visible"
      style={{ backgroundColor: "var(--nuza-bg-alpha)" }}
    >
      {zen && <ZenBar keys={formatBinding(keymapBindings["toggle-zen-mode"])} onExit={() => setZen(false)} />}

      <div
        className={`flex-1 min-h-0 flex w-full relative z-20 ${
          sheetPrintPayload ? "print:hidden" : "print:block print:p-0"
        } ${sidebarSide === "right" ? "flex-row-reverse" : ""}`}
      >
        {/* Backdrop when Columns 1 & 2 act as a slide-over drawer on compact screens. */}
        {responsive.overlayDrawer && drawerOpen && (
          <button
            type="button"
            aria-label="Close navigation drawer"
            onClick={() => setIsSidebarOpen(false)}
            className="animate-fade-in fixed inset-0 z-30 bg-black/50 backdrop-blur-[1px] print:hidden"
          />
        )}

        {/* Columns 1 & 2: Left Navigation Rail + Middle Notes List Pane (docked wide, drawer narrow). */}
        <div
          onKeyDown={(event) => {
            if (responsive.overlayDrawer && event.key === "Escape") {
              event.stopPropagation();
              setIsSidebarOpen(false);
              returnFocusToEditor();
            }
          }}
          className={
            responsive.overlayDrawer
              ? `absolute top-0 bottom-0 z-40 max-w-full overflow-hidden shadow-2xl transition-transform duration-200 ease-out print:hidden ${
                  sidebarSide === "right" ? "right-0" : "left-0"
                } ${
                  drawerOpen
                    ? "translate-x-0"
                    : sidebarSide === "right"
                      ? "translate-x-full pointer-events-none"
                      : "-translate-x-full pointer-events-none"
                }`
              : `h-full shrink-0 overflow-hidden print:hidden ${
                  isResizing || isResizingNotes ? "" : "sidebar-transition"
                }`
          }
          style={{
            width: responsive.overlayDrawer
              ? responsive.drawerWidth
              : drawerOpen
                ? responsive.drawerWidth
                : 0,
          }}
          inert={!drawerOpen}
        >
          <div
            className="flex h-full flex-col"
            style={{ width: responsive.drawerWidth, backgroundColor: "var(--sn-nav-bg)" }}
          >
            {responsive.mode === "phone" && (
              <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--sn-border)] px-2.5 py-2">
                <div className="flex min-w-0 flex-1 rounded-md bg-[var(--sn-contrast-bg)] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setDrawerPane("nav")}
                    className={`flex-1 cursor-pointer rounded-[4px] px-2 py-1 font-medium transition-colors ${
                      drawerPane === "nav"
                        ? "bg-[var(--sn-nav-selected)] text-white shadow-2xs"
                        : "text-zinc-400"
                    }`}
                  >
                    Folders &amp; Tags
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerPane("notes")}
                    className={`flex-1 cursor-pointer rounded-[4px] px-2 py-1 font-medium transition-colors ${
                      drawerPane === "notes"
                        ? "bg-[var(--sn-nav-selected)] text-white shadow-2xs"
                        : "text-zinc-400"
                    }`}
                  >
                    Notes
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setIsSidebarOpen(false)}
                  aria-label="Close drawer"
                  className="sn-icon-btn shrink-0 p-1.5"
                >
                  <X size={15} />
                </button>
              </div>
            )}

            <div
              className={`flex min-h-0 flex-1 shrink-0 ${sidebarSide === "right" ? "flex-row-reverse" : ""}`}
              style={{ width: responsive.drawerWidth }}
            >
              {(drawerVisibleOnPhone || drawerPane === "nav") && (
                <div className="h-full shrink-0" style={{ width: responsive.sidebarWidth }}>
                  <Sidebar
                    ref={sidebarRef}
                    data={folderData}
                    notes={fileIndex.notes}
                    onLoadFolder={loadFolder}
                    rootPath={rootPath}
                    scope={scope}
                    onScopeChange={(next) => {
                      setScope(next);
                      if (responsive.mode === "phone") setDrawerPane("notes");
                    }}
                    tags={tagsIndex}
                    untaggedCount={untaggedCount}
                    attachmentsCount={attachmentsCount}
                    trashCount={trashFiles.length}
                    onFocusSearch={() => {
                      if (responsive.mode === "phone") setDrawerPane("notes");
                      requestAnimationFrame(() => notesListRef.current?.focusSearch());
                    }}
                    onOpenFolder={openFolder}
                    onFileSelect={(path) => {
                      void selectFile(path);
                      dismissDrawerIfOverlay();
                    }}
                    onOpenToSide={(path) => {
                      void openToSide(path);
                      dismissDrawerIfOverlay();
                    }}
                    onOpenInWindow={(path) => void openInNewWindow(path)}
                    onOpenAt={(path, line, column) => {
                      void openAt(path, line, column);
                      dismissDrawerIfOverlay();
                    }}
                    currentFile={currentFile}
                    onCreateFile={createFile}
                    onCreateFolder={createFolder}
                    onRename={renameEntry}
                    onDuplicate={duplicateEntry}
                    onCopy={copyEntry}
                    pinned={vaultPins}
                    onTogglePin={togglePinned}
                    onDelete={deleteEntry}
                    onMove={moveEntry}
                    onAttachFiles={attachFiles}
                    vaults={vaults}
                    onSelectVault={openVault}
                    onRenameVault={renameVault}
                    onForgetVault={forgetVault}
                    onResizeStart={responsive.overlayDrawer ? () => {} : startResize}
                    onResizeReset={resetWidth}
                    isResizing={isResizing}
                    side={sidebarSide}
                    vimEnabled={vimEnabled}
                    onReturnFocus={returnFocusToEditor}
                    onOpenSettings={openSettings}
                    onConnectRemote={() => setIsConnectRemoteOpen(true)}
                  />
                </div>
              )}

              {(drawerVisibleOnPhone || drawerPane === "notes") && (
                <NotesListPane
                  ref={notesListRef}
                  scope={scope}
                  rootPath={rootPath}
                  files={fileIndex.files}
                  trashFiles={trashFiles}
                  previews={notePreviews}
                  pinned={vaultPins}
                  tagsIndex={tagsIndex}
                  currentFile={currentFile}
                  dirtyPaths={dirtyPaths}
                  useNoteTitles={noteTitles}
                  searchShortcut={formatBinding(keymapBindings["search-files"])}
                  onSelectFile={(path) => {
                    void selectFile(path);
                    dismissDrawerIfOverlay();
                  }}
                  onOpenToSide={(path) => {
                    void openToSide(path);
                    dismissDrawerIfOverlay();
                  }}
                  onOpenInWindow={(path) => void openInNewWindow(path)}
                  onTogglePin={togglePinned}
                  onCreateNote={(dir, kind) => {
                    void handleCreateNote(dir, kind);
                    dismissDrawerIfOverlay();
                  }}
                  onAttachImages={() => void insertImagesFromPicker()}
                  onAttachFiles={attachFiles}
                  onInsertAttachment={isMarkdownMain ? (path) => insertAttachmentIntoView(path) : undefined}
                  onRename={renameEntry}
                  onDuplicate={duplicateEntry}
                  onDelete={deleteEntry}
                  onRestore={restoreEntry}
                  onEmptyTrash={emptyTrash}
                  onExportNotePdf={(path) => void handleExportNotePdf(path)}
                  onPrintNote={(path) => void handlePrintNoteAction(path)}
                  onPublishNote={(path) => setPublishTargetPath(path)}
                  width={responsive.notesListWidth}
                  side={sidebarSide}
                  isResizing={isResizingNotes}
                  onResizeStart={responsive.overlayDrawer ? () => {} : startNotesResize}
                  onResizeReset={resetNotesWidth}
                  onReturnFocus={returnFocusToEditor}
                />
              )}
            </div>
          </div>
        </div>

        {/* Column 3: Self-contained Workspace (TabBar inside Column 3, Editor/Viewers, Split, Footer). */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col print:block">
          <div className="zen-fold print:hidden" data-folded={zen} inert={zen}>
            <div className="min-h-0 overflow-hidden">
              <EditorHeader
                openPaths={openPaths}
                currentFile={currentFile}
                dirtyPaths={dirtyPaths}
                missingPaths={missing}
                onSelectTab={selectFile}
                onCloseTab={closeFile}
                onReorderTabs={reorderTabs}
                onTabMenu={openTabMenu}
                onTearOffTab={tearOffTab}
                onSave={save}
                onToggleSidebar={toggleSidebar}
                hasActiveFile={hasActiveFile}
                autoSave={autoSave}
                single={singleNote}
                showTrafficLightPadding={
                  !isSidebarOpen || singleNote || sidebarSide === "right" || responsive.overlayDrawer
                }
                recentPaths={recentFiles}
                onOpenRecent={openNoteHere}
                renamingPath={renamingTabPath}
                onStartRenameTab={startTabRename}
                onRenameTab={handleRenameTab}
                onCancelTabRename={handleCancelTabRename}
                sideFile={sideFile}
                onCloseSide={closeSide}
                syncStatus={syncStatus}
                onSyncNow={() => void triggerSync()}
                onOpenSyncSettings={openSyncSettings}
                isCurrentPublished={currentPublished}
                onExportPdf={() => void handleExportNotePdf()}
                onPrint={() => void handlePrintNoteAction()}
                onPublishToWeb={() => currentFile && setPublishTargetPath(currentFile)}
              />
            </div>
          </div>

          <div
            ref={editorArea}
            className="flex-1 min-h-0 relative flex flex-col md:flex-row overflow-hidden bg-[var(--nuza-editor-tint)] transition-[background-color] duration-300 motion-reduce:transition-none print:block print:h-auto print:overflow-visible print:rounded-none print:bg-transparent"
          >
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col print:block">
              {isEditorMain && (
                <div className="contents print:hidden">
                  <ChangedOnDisk
                    path={conflicts.has(currentFile) || missing.has(currentFile) ? currentFile : null}
                    missing={missing.has(currentFile)}
                    onReload={() => void reloadFromDisk(currentFile)}
                    onKeepMine={() => void keepMine(currentFile)}
                    onDiscard={() => void discardMissing(currentFile)}
                  />
                  <RecoveredEdits
                    path={recovered.has(currentFile) ? currentFile : null}
                    onRestore={() => void restoreRecovered(currentFile)}
                    onDiscard={() => discardRecovered(currentFile)}
                  />
                </div>
              )}

              {hasActiveFile && currentOpener === "image" && (
                <ImageViewerPane
                  path={currentFile}
                  rootPath={rootPath}
                  activeNoteDir={directoryOf(currentFile)}
                  onOpenToSide={(path) => void openToSide(path)}
                />
              )}
              {hasActiveFile && currentOpener === "pdf" && (
                <PdfViewerPane
                  path={currentFile}
                  rootPath={rootPath}
                  activeNoteDir={directoryOf(currentFile)}
                  onOpenToSide={(path) => void openToSide(path)}
                />
              )}
              {!hasActiveFile && (
                <div className="animate-fade-in flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center print:hidden">
                  <div className="space-y-1.5">
                    <p className="text-sm font-semibold text-white">No note open</p>
                    <p className="max-w-xs text-xs leading-relaxed text-zinc-500">
                      {rootPath
                        ? "Select a note from the list or create a new one to start writing."
                        : "Open a folder from the left sidebar or start a new scratch note."}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCreateNote(sidebarRef.current?.newNoteFolder())}
                      className="sn-btn-primary"
                    >
                      New Note
                    </button>
                    {!rootPath ? (
                      <>
                        <button type="button" onClick={() => void openFolder()} className="sn-btn-secondary">
                          Open Folder
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsConnectRemoteOpen(true)}
                          className="sn-btn-secondary"
                        >
                          Connect Remote Vault
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setIsQuickOpenOpen(true)}
                        className="sn-btn-secondary"
                      >
                        Quick Open ({formatBinding(keymapBindings["quick-open"])})
                      </button>
                    )}
                  </div>
                </div>
              )}

              {isEditorMain && !zen && (
                <NoteHeaderBar
                  currentFile={currentFile}
                  rootPath={rootPath}
                  tags={tagsFor(currentFile)}
                  allTags={tagsIndex.tags}
                  notes={fileIndex.notes}
                  files={fileIndex.files}
                  editorFontSize={editorFontSize}
                  onAddTag={(tag) => addNoteTag(currentFile, tag)}
                  onRemoveTag={(tag) => removeNoteTag(currentFile, tag)}
                  onSelectTag={selectTagFilter}
                  onLinkNote={(path) => linkToNote(path, editorView)}
                  onLinkFile={(path) => insertAttachmentIntoView(path, editorView)}
                  onRenameNote={
                    rootPath && isWithin(currentFile, rootPath)
                      ? (newName) => renameEntry(currentFile, newName)
                      : undefined
                  }
                />
              )}

              {isSpreadsheetMain && (
                <SpreadsheetPane
                  path={currentFile}
                  content={textContents.get(currentFile) ?? ""}
                  onChange={updateTextDocument}
                  onSelectionChange={(range) => {
                    sheetSelectionRef.current = { path: currentFile, range };
                  }}
                />
              )}
              {isTypstMain && (
                <TypstPane
                  path={currentFile}
                  rootPath={rootPath}
                  content={textContents.get(currentFile) ?? ""}
                  preferences={typstPreferences}
                  vimOwnedKeys={vimEnabled ? VIM_OWNED_KEYS : undefined}
                  onChange={updateTextDocument}
                />
              )}

              <div
                ref={editorContainer}
                data-own-keys={vimEnabled ? VIM_OWNED_KEYS : undefined}
                onContextMenu={(event) => openEditorMenu(event, editorView)}
                className={isMarkdownMain ? "flex-1 min-h-0 print:h-auto" : "hidden"}
              />

              {hasActiveFile && (
                <SplitDropZone
                  activePath={currentFile}
                  hasSplit={!!sideFile}
                  onDrop={(path) => void openToSide(path)}
                />
              )}
              {isMarkdownMain && sectionGuides && !zen && (
                <SectionGuides outline={outline} onJump={onJumpToHeading} />
              )}
              {isMarkdownMain && (
                <GettingStarted
                  onScratch={draftPaths.has(currentFile)}
                  hasVault={!!rootPath}
                  subscribeToStats={subscribeToStats}
                  bindings={keymapBindings}
                  onRun={runAction}
                />
              )}
            </div>

            {sideFile && (
              <SidePane
                path={sideFile}
                rootPath={rootPath}
                activeNoteDir={
                  isMarkdownMain && rootPath && isWithin(currentFile, rootPath)
                    ? directoryOf(currentFile)
                    : undefined
                }
                hasConflict={conflicts.has(sideFile)}
                isMissing={missing.has(sideFile)}
                onDiscardMissing={() => void discardMissing(sideFile)}
                hasRecovered={recovered.has(sideFile)}
                containerRef={sideContainer}
                textContents={textContents}
                typstPreferences={typstPreferences}
                vimOwnedKeys={vimEnabled ? VIM_OWNED_KEYS : undefined}
                onChangeTextDoc={updateTextDocument}
                tags={tagsFor(sideFile)}
                allTags={tagsIndex.tags}
                notes={fileIndex.notes}
                files={fileIndex.files}
                editorFontSize={editorFontSize}
                zen={zen}
                onAddTag={(tag) => addNoteTag(sideFile, tag)}
                onRemoveTag={(tag) => removeNoteTag(sideFile, tag)}
                onSelectTag={selectTagFilter}
                onLinkNote={(path) => linkToNote(path, sideView)}
                onLinkFile={(path) => insertAttachmentIntoView(path, sideView)}
                onRenameNote={
                  rootPath && isWithin(sideFile, rootPath)
                    ? (newName) => renameEntry(sideFile, newName)
                    : undefined
                }
                onContextMenu={(event) => openEditorMenu(event, sideView)}
                onReload={() => void reloadFromDisk(sideFile)}
                onKeepMine={() => void keepMine(sideFile)}
                onRestore={() => void restoreRecovered(sideFile)}
                onDiscard={() => discardRecovered(sideFile)}
              />
            )}

            {tabMenu && (
              <ContextMenu
                x={tabMenu.x}
                y={tabMenu.y}
                items={tabMenuItems(tabMenu.path)}
                onClose={closeTabMenu}
              />
            )}

            {editorMenu && (
              <ContextMenu
                x={editorMenu.x}
                y={editorMenu.y}
                items={editorMenuItems(editorMenu.view, editorMenu.spelling)}
                onClose={closeEditorMenu}
              />
            )}
          </div>

          <div className="zen-fold print:hidden" data-folded={zen} inert={zen}>
            <div className="min-h-0 overflow-hidden">
              {vimEnabled ? (
                <StatusBar
                  mode={mode}
                  currentFile={currentFile}
                  subscribeToStats={subscribeToStats}
                  notePath={notePath}
                  saved={!dirtyPaths.has(currentFile)}
                  colors={vimBarPalette}
                  viewerKind={
                    !hasActiveFile
                      ? null
                      : isSpreadsheetMain
                        ? "spreadsheet"
                        : !isEditorMain
                          ? currentOpener === "pdf"
                            ? "pdf"
                            : "image"
                          : null
                  }
                  noNote={!hasActiveFile}
                />
              ) : (
                <WritingStats
                  subscribeToStats={subscribeToStats}
                  notePath={notePath}
                  saved={!dirtyPaths.has(currentFile)}
                  viewerKind={
                    !hasActiveFile
                      ? null
                      : isSpreadsheetMain
                        ? "spreadsheet"
                        : !isEditorMain
                          ? currentOpener === "pdf"
                            ? "pdf"
                            : "image"
                          : null
                  }
                  noNote={!hasActiveFile}
                />
              )}
            </div>
          </div>
        </div>
      </div>

      <FileSearchPalette
        isOpen={isQuickOpenOpen}
        onClose={closeQuickOpen}
        data={fileIndex.tree}
        openPaths={openPaths}
        recentPaths={recentFiles}
        currentFile={currentFile}
        onSelect={(path, beside) => void (beside ? openToSide(path) : selectFile(path))}
      />

      <FileSearchPalette
        isOpen={isLinkPickerOpen}
        onClose={() => {
          setIsLinkPickerOpen(false);
          (linkView ?? editorView)?.focus();
        }}
        data={fileIndex.tree}
        openPaths={openPaths}
        recentPaths={recentFiles}
        currentFile={currentFile}
        onSelect={(path) => linkToNote(path)}
        placeholder="Link to a note"
        notesOnly
      />

      <NameNoteDialog
        naming={naming}
        onSave={(path, name) => void saveDraftAs(path, name)}
        onCancel={() => {
          cancelNaming();
          returnFocusToEditor();
        }}
      />

      <SettingsPalette
        isOpen={isQuickSettingsOpen}
        onClose={closeQuickSettings}
        settings={toggleSettings}
        commands={paletteCommands}
      />

      <div className="contents print:hidden">
        <Notices notices={notices} onDismiss={dismissNotice} hold={noticeHold} />
      </div>

      <SyncConnectModal
        isOpen={isConnectRemoteOpen}
        onClose={() => setIsConnectRemoteOpen(false)}
        onVaultConnected={handleRemoteVaultConnected}
        onOpenVaultPath={handleOpenManagedVault}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        activeSection={settingsSection}
        onSectionChange={setSettingsSection}
        rootPath={rootPath}
        syncConfig={syncConfig}
        syncStatus={syncStatus}
        onSyncConfigChange={(next) => {
          setSyncConfig(next);
          if (next?.configured && next.autoSync) void triggerSync();
        }}
        onTriggerSync={triggerSync}
        onOpenConnectRemote={() => setIsConnectRemoteOpen(true)}
        publishConfig={publishConfig}
        onPublishConfigChange={(next) => {
          if (rootPath) setPublishConfigState({ root: rootPath, value: next });
        }}
        autoSave={autoSave}
        setAutoSave={setAutoSave}
        vimEnabled={vimEnabled}
        setVimEnabled={setVimEnabled}
        vimEscape={vimEscape}
        setVimEscape={setVimEscape}
        vimBar={vimBar}
        setVimBar={setVimBar}
        showLineNumbers={showLineNumbers}
        tabSize={tabSize}
        setTabSize={setTabSize}
        setShowLineNumbers={setShowLineNumbers}
        typewriterScrolling={typewriter}
        setTypewriterScrolling={setTypewriter}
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
        setEditorFontSize={(size) => setEditorFontSize(clampEditorFontSize(size))}
        contentWidth={contentWidth}
        setContentWidth={setContentWidth}
        lineHeight={lineHeight}
        setLineHeight={setLineHeight}
        keymapBindings={keymapBindings}
        setKeymapBinding={setKeymapBinding}
        resetKeymapBinding={resetKeymapBinding}
        resetAllKeymaps={resetAllKeymaps}
        appVersion={appVersion}
      />

      {sheetPrintPayload && (
        <SheetPrintView
          title={sheetPrintPayload.title}
          slice={sheetPrintPayload.slice}
          showGridlines={sheetPrintPayload.showGridlines}
          showHeaders={sheetPrintPayload.showHeaders}
        />
      )}

      {sheetPrintModal && (
        <SpreadsheetPrintModal
          isOpen
          intent={sheetPrintModal.intent}
          title={
            sheetPrintModal.path === UNTITLED_FILE
              ? "Untitled"
              : stripNoteExt(fileNameOf(sheetPrintModal.path))
          }
          selectionRange={sheetPrintModal.selectionRange}
          busy={sheetPrintBusy}
          onClose={() => setSheetPrintModal(null)}
          onConfirm={(intent, options) => void handleConfirmSheetPrint(intent, options)}
        />
      )}

      {publishTargetPath && (
        <PublishModal
          isOpen
          notePath={publishTargetPath}
          noteTitle={
            publishTargetPath === UNTITLED_FILE ? "Untitled" : stripNoteExt(fileNameOf(publishTargetPath))
          }
          noteKind={noteKindOf(publishTargetPath)}
          publishConfig={publishConfig}
          existingRecord={publishedByPath.get(publishTargetPath) ?? null}
          onClose={() => setPublishTargetPath(null)}
          onOpenSettings={() => {
            setSettingsSection("publish");
            setIsSettingsOpen(true);
          }}
          onPublish={handlePublishNoteSubmit}
          onUnpublish={handleUnpublishNote}
        />
      )}
    </main>
  );
}

export default App;
