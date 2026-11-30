export const PHONE_BREAKPOINT = 560;
export const SPLIT_STACK_BREAKPOINT = 768;
export const DRAWER_BREAKPOINT = 900;

export const MIN_EDITOR_SPACE = 360;

export type LayoutMode = "phone" | "narrow" | "wide";

export interface ResponsivePanels {
  mode: LayoutMode;
  overlayDrawer: boolean;
  stackSplit: boolean;
  drawerWidth: number;
  sidebarWidth: number;
  notesListWidth: number;
}

/** Classifies the viewport width into phone, narrow (drawer), or wide desktop modes. */
export function layoutModeFor(width: number): LayoutMode {
  if (!Number.isFinite(width) || width <= 0) return "wide";
  if (width < PHONE_BREAKPOINT) return "phone";
  if (width < DRAWER_BREAKPOINT) return "narrow";
  return "wide";
}

function fitPair(sidebarWidth: number, notesListWidth: number, maxTotal: number) {
  const total = sidebarWidth + notesListWidth;
  if (total <= 0 || total <= maxTotal) {
    return { sidebarWidth, notesListWidth };
  }
  const ratio = maxTotal / total;
  const fittedSidebar = Math.max(160, Math.round(sidebarWidth * ratio));
  const fittedNotes = Math.max(160, maxTotal - fittedSidebar);
  return { sidebarWidth: fittedSidebar, notesListWidth: fittedNotes };
}

/**
 * Computes effective panel geometry so navigation columns never starve the
 * editor on compact laptops, and smoothly transition into an overlay drawer on
 * tablets and phones.
 */
export function resolveResponsivePanels(
  viewportWidth: number,
  storedSidebarWidth: number,
  storedNotesWidth: number
): ResponsivePanels {
  const mode = layoutModeFor(viewportWidth);
  const stackSplit =
    Number.isFinite(viewportWidth) && viewportWidth > 0 && viewportWidth < SPLIT_STACK_BREAKPOINT;

  if (mode === "phone") {
    const drawerWidth = Math.min(380, Math.max(240, viewportWidth - 28));
    return {
      mode,
      overlayDrawer: true,
      stackSplit: true,
      drawerWidth,
      sidebarWidth: drawerWidth,
      notesListWidth: drawerWidth,
    };
  }

  if (mode === "narrow") {
    const maxDrawer = Math.max(320, viewportWidth - 40);
    const { sidebarWidth, notesListWidth } = fitPair(storedSidebarWidth, storedNotesWidth, maxDrawer);
    return {
      mode,
      overlayDrawer: true,
      stackSplit,
      drawerWidth: sidebarWidth + notesListWidth,
      sidebarWidth,
      notesListWidth,
    };
  }

  const maxDock = Math.max(320, viewportWidth - MIN_EDITOR_SPACE);
  const { sidebarWidth, notesListWidth } = fitPair(storedSidebarWidth, storedNotesWidth, maxDock);
  return {
    mode,
    overlayDrawer: false,
    stackSplit,
    drawerWidth: sidebarWidth + notesListWidth,
    sidebarWidth,
    notesListWidth,
  };
}
