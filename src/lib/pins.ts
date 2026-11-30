import { invoke, isTauri } from "@tauri-apps/api/core";
import { isWithin, rewritePath, samePath } from "./path";

/**
 * Notes pinned to the top of the sidebar, kept per vault as lists of paths,
 * in the order they were pinned. Stored where anyone can edit it, so what
 * comes back is checked.
 */
export type PinStore = Record<string, string[]>;

export function readPins(stored: unknown): PinStore {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const pins: PinStore = {};
  for (const [vault, paths] of Object.entries(stored)) {
    if (!Array.isArray(paths)) continue;
    const kept = paths.filter((path): path is string => typeof path === "string" && !!path);
    if (kept.length) pins[vault] = [...new Set(kept)];
  }
  return pins;
}

/** `path` pinned in `vault` if it was not, and unpinned if it was. */
export function togglePin(pins: PinStore, vault: string, path: string): PinStore {
  const list = pins[vault] ?? [];
  const next = list.some((pinned) => samePath(pinned, path))
    ? list.filter((pinned) => !samePath(pinned, path))
    : [...list, path];
  const { [vault]: _, ...rest } = pins;
  return next.length ? { ...rest, [vault]: next } : rest;
}

/** Pins follow a file or folder that moved from `from` to `to`. */
export function movePins(pins: PinStore, from: string, to: string): PinStore {
  let changed = false;
  const next: PinStore = {};
  for (const [vault, paths] of Object.entries(pins)) {
    next[vault] = paths.map((path) => {
      const moved = rewritePath(path, from, to);
      if (moved !== path) changed = true;
      return moved;
    });
  }
  return changed ? next : pins;
}

/** Pins dropped for `gone` and anything inside it. */
export function forgetPins(pins: PinStore, gone: string): PinStore {
  let changed = false;
  const next: PinStore = {};
  for (const [vault, paths] of Object.entries(pins)) {
    const kept = paths.filter((path) => !isWithin(path, gone));
    if (kept.length !== paths.length) changed = true;
    if (kept.length) next[vault] = kept;
  }
  return changed ? next : pins;
}

/** Replaces the pinned note paths recorded for a single `vault`. */
export function setVaultPinsInStore(pins: PinStore, vault: string, paths: string[]): PinStore {
  const deduped = Array.from(new Set(paths));
  const current = pins[vault] ?? [];
  if (deduped.length === current.length && deduped.every((p, i) => p === current[i])) {
    return pins;
  }
  const next: PinStore = { ...pins };
  if (deduped.length) {
    next[vault] = deduped;
  } else {
    delete next[vault];
  }
  return next;
}

const PIN_MIGRATION_KEY = "pinnedNotesMigrated";

function readMigratedVaults(): string[] {
  try {
    const saved = localStorage.getItem(PIN_MIGRATION_KEY);
    const parsed: unknown = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function isVaultPinsMigrated(vault: string): boolean {
  return readMigratedVaults().includes(vault);
}

export function markVaultPinsMigrated(vault: string): void {
  try {
    const existing = readMigratedVaults();
    if (!existing.includes(vault)) {
      localStorage.setItem(PIN_MIGRATION_KEY, JSON.stringify([...existing, vault]));
    }
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

/**
 * Loads `<vault>/.kertas/pins.json` from Rust backend, performing a one-time
 * migration of legacy `localStorage` pins on first open so un-pinning later on
 * any device is never overwritten by stale local data.
 */
export async function hydrateVaultPins(vault: string, legacyPaths: string[]): Promise<string[]> {
  if (!isTauri()) return legacyPaths;
  if (!isVaultPinsMigrated(vault)) {
    const merged = await invoke<string[]>("merge_vault_pins", { paths: legacyPaths });
    markVaultPinsMigrated(vault);
    return merged;
  }
  return invoke<string[]>("get_vault_pins");
}

/** Reads `<vault>/.kertas/pins.json` directly without merging localStorage. */
export async function readVaultPinsFromDisk(): Promise<string[]> {
  if (!isTauri()) return [];
  return invoke<string[]>("get_vault_pins");
}

/** Persists the active vault's pinned note list into `<vault>/.kertas/pins.json`. */
export async function persistVaultPins(paths: string[]): Promise<string[]> {
  if (!isTauri()) return paths;
  return invoke<string[]>("set_vault_pins", { paths });
}
