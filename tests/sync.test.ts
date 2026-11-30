import { describe, expect, test } from "bun:test";
import {
  createDefaultSyncInput,
  describeSyncStatus,
  EMPTY_SYNC_STATUS,
  formatSyncRelativeTime,
} from "../src/lib/sync";

describe("sync helpers", () => {
  test("createDefaultSyncInput normalizes vault slug cleanly", () => {
    const cfg = createDefaultSyncInput("C:\\Users\\Alice\\My Kertas Vault");
    expect(cfg.remoteVaultId).toMatch(/^my-kertas-vault-[a-z0-9]+$/);
    expect(cfg.e2eeEnabled).toBe(true);
    expect(cfg.autoSync).toBe(true);
  });

  test("describeSyncStatus formats configured, synced, offline, and error states", () => {
    expect(describeSyncStatus(EMPTY_SYNC_STATUS).label).toBe("Local only");

    const now = 1_700_000_200_000;
    const synced = describeSyncStatus(
      {
        configured: true,
        state: "synced",
        lastSyncedAtMs: now - 120_000,
        message: null,
        lastStats: { uploaded: 2, downloaded: 1, deletedLocal: 0, deletedRemote: 0, mergedMeta: 1 },
      },
      now
    );
    expect(synced.label).toBe("Synced");
    expect(synced.detail).toContain("2m ago");
    expect(synced.detail).toContain("Up 2, Down 1, Merged 1");

    expect(
      describeSyncStatus({ ...EMPTY_SYNC_STATUS, configured: true, state: "offline", message: "No DNS" })
        .label
    ).toBe("Offline");
    expect(
      describeSyncStatus({ ...EMPTY_SYNC_STATUS, configured: true, state: "error", message: "Bad key" })
        .detail
    ).toBe("Bad key");
  });

  test("formatSyncRelativeTime covers edge ranges", () => {
    const now = 1_700_000_000_000;
    expect(formatSyncRelativeTime(null, now)).toBe("Never");
    expect(formatSyncRelativeTime(now - 5_000, now)).toBe("Just now");
    expect(formatSyncRelativeTime(now - 45_000, now)).toBe("45s ago");
    expect(formatSyncRelativeTime(now - 7_200_000, now)).toBe("2h ago");
  });
});
