import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listenHere } from "@/lib/windowEvents";
import { onUserWordsChanged } from "@/lib/userDictionary";
import {
  EMPTY_SYNC_STATUS,
  getSyncConfig,
  getSyncStatus,
  syncNow,
  type SyncConfigView,
  type SyncReport,
  type SyncStatusSummary,
} from "@/lib/sync";

const AUTO_SYNC_DEBOUNCE_MS = 5_000;
const AUTO_SYNC_FOCUS_COOLDOWN_MS = 15_000;
const AUTO_SYNC_INTERVAL_MS = 3 * 60_000;

interface UseVaultSyncOptions {
  rootPath: string | null | undefined;
  dirtyCount: number;
  /** String encoding saves/tags/pins/tree structural changes to trigger debounced auto-sync. */
  activitySignature: string;
  onSyncApplied?: (report: SyncReport) => void;
}

export function useVaultSync({
  rootPath,
  dirtyCount,
  activitySignature,
  onSyncApplied,
}: UseVaultSyncOptions) {
  const [configState, setConfigState] = useState<{
    root: string | null;
    value: SyncConfigView | null;
  }>({ root: null, value: null });
  const [statusState, setStatusState] = useState<{
    root: string | null;
    value: SyncStatusSummary;
  }>({ root: null, value: EMPTY_SYNC_STATUS });

  const syncConfig = rootPath && configState.root === rootPath ? configState.value : null;
  const syncStatus = rootPath && statusState.root === rootPath ? statusState.value : EMPTY_SYNC_STATUS;

  const setSyncConfig = useCallback(
    (next: SyncConfigView | null) => {
      setConfigState({ root: rootPath ?? null, value: next });
    },
    [rootPath]
  );

  const setSyncStatus = useCallback(
    (next: SyncStatusSummary) => {
      setStatusState({ root: rootPath ?? null, value: next });
    },
    [rootPath]
  );

  const rootRef = useRef(rootPath);
  const configRef = useRef(syncConfig);
  const dirtyRef = useRef(dirtyCount);
  const inFlightRef = useRef(false);
  const queuedRef = useRef(false);
  const lastSyncRunAtRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onAppliedRef = useRef(onSyncApplied);
  const triggerSyncRef = useRef<(() => Promise<SyncReport | null>) | null>(null);

  useEffect(() => {
    rootRef.current = rootPath;
  }, [rootPath]);

  useEffect(() => {
    configRef.current = syncConfig;
  }, [syncConfig]);

  useEffect(() => {
    dirtyRef.current = dirtyCount;
  }, [dirtyCount]);

  useEffect(() => {
    onAppliedRef.current = onSyncApplied;
  }, [onSyncApplied]);

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const triggerSync = useCallback(async () => {
    const targetRoot = rootRef.current;
    if (!isTauri() || !targetRoot || !configRef.current?.configured) return null;
    clearDebounce();
    if (inFlightRef.current) {
      queuedRef.current = true;
      return null;
    }

    inFlightRef.current = true;
    lastSyncRunAtRef.current = Date.now();
    try {
      const report = await syncNow();
      if (rootRef.current !== targetRoot) return null;
      setStatusState({ root: targetRoot, value: report.status });
      onAppliedRef.current?.(report);
      return report;
    } catch {
      if (rootRef.current === targetRoot) {
        const latest = await getSyncStatus().catch(() => null);
        if (latest && rootRef.current === targetRoot) {
          setStatusState({ root: targetRoot, value: latest });
        }
      }
      return null;
    } finally {
      inFlightRef.current = false;
      if (
        queuedRef.current &&
        rootRef.current &&
        configRef.current?.configured &&
        configRef.current.autoSync
      ) {
        queuedRef.current = false;
        debounceTimerRef.current = setTimeout(() => {
          void triggerSyncRef.current?.();
        }, 1_000);
      }
    }
  }, [clearDebounce]);

  useEffect(() => {
    triggerSyncRef.current = triggerSync;
  }, [triggerSync]);

  const scheduleDebouncedSync = useCallback(() => {
    if (!configRef.current?.configured || !configRef.current.autoSync || !rootRef.current) return;
    clearDebounce();
    debounceTimerRef.current = setTimeout(() => {
      if (dirtyRef.current === 0) {
        void triggerSyncRef.current?.();
      }
    }, AUTO_SYNC_DEBOUNCE_MS);
  }, [clearDebounce]);

  const reloadSyncState = useCallback(async () => {
    const targetRoot = rootRef.current;
    if (!isTauri() || !targetRoot) return null;
    try {
      const [nextConfig, nextStatus] = await Promise.all([getSyncConfig(), getSyncStatus()]);
      if (rootRef.current !== targetRoot) return null;
      setConfigState({ root: targetRoot, value: nextConfig });
      setStatusState({ root: targetRoot, value: nextStatus });
      return nextConfig;
    } catch {
      return null;
    }
  }, []);

  // Load config & status when vault changes, and run initial sync on vault open.
  useEffect(() => {
    clearDebounce();
    queuedRef.current = false;
    lastSyncRunAtRef.current = 0;

    if (!isTauri() || !rootPath) return;

    let cancelled = false;
    let openTimer: ReturnType<typeof setTimeout> | null = null;
    void Promise.all([getSyncConfig(), getSyncStatus()]).then(([nextConfig, nextStatus]) => {
      if (cancelled || rootRef.current !== rootPath) return;
      setConfigState({ root: rootPath, value: nextConfig });
      setStatusState({ root: rootPath, value: nextStatus });
      if (nextConfig?.configured && nextConfig.autoSync) {
        openTimer = setTimeout(() => {
          if (!cancelled) void triggerSyncRef.current?.();
        }, 250);
      }
    });

    return () => {
      cancelled = true;
      if (openTimer) clearTimeout(openTimer);
      clearDebounce();
    };
  }, [rootPath, clearDebounce]);

  // Listen to backend sync-status updates on this window.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    void listenHere<SyncStatusSummary>("sync-status", (event) => {
      if (active) setStatusState({ root: rootRef.current ?? null, value: event.payload });
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  // Trigger ~5s debounced sync after saves or metadata edits settle.
  const prevDirtyRef = useRef(dirtyCount);
  const prevActivityRef = useRef(activitySignature);
  useEffect(() => {
    const savedNote = prevDirtyRef.current > dirtyCount && dirtyCount === 0;
    const activityChanged = prevActivityRef.current !== activitySignature;
    prevDirtyRef.current = dirtyCount;
    prevActivityRef.current = activitySignature;
    if ((savedNote || activityChanged) && dirtyCount === 0) {
      scheduleDebouncedSync();
    }
  }, [dirtyCount, activitySignature, scheduleDebouncedSync]);

  // Trigger debounced sync when user dictionary gains a word.
  useEffect(() => onUserWordsChanged(scheduleDebouncedSync), [scheduleDebouncedSync]);

  // Sync on window focus / becoming visible (with cooldown) and light 3-min periodic tick.
  useEffect(() => {
    if (!isTauri() || !rootPath) return;

    const onActive = () => {
      if (!configRef.current?.configured || !configRef.current.autoSync) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (Date.now() - lastSyncRunAtRef.current >= AUTO_SYNC_FOCUS_COOLDOWN_MS && dirtyRef.current === 0) {
        void triggerSyncRef.current?.();
      }
    };

    window.addEventListener("focus", onActive);
    document.addEventListener("visibilitychange", onActive);
    const interval = setInterval(() => {
      if (
        configRef.current?.configured &&
        configRef.current.autoSync &&
        dirtyRef.current === 0 &&
        (typeof document === "undefined" || document.visibilityState === "visible")
      ) {
        void triggerSyncRef.current?.();
      }
    }, AUTO_SYNC_INTERVAL_MS);

    return () => {
      window.removeEventListener("focus", onActive);
      document.removeEventListener("visibilitychange", onActive);
      clearInterval(interval);
    };
  }, [rootPath]);

  return {
    syncConfig,
    setSyncConfig,
    syncStatus,
    setSyncStatus,
    triggerSync,
    reloadSyncState,
  };
}
