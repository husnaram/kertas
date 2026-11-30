/**
 * Multi-device cloud sync API types & IPC helpers backed by `src-tauri/src/sync`.
 */

import { invoke, isTauri } from "@tauri-apps/api/core";

export type SyncProtocol = "s3" | "webdav";
export type SyncPhaseState = "idle" | "syncing" | "synced" | "offline" | "error";

export interface SyncStats {
  uploaded: number;
  downloaded: number;
  deletedLocal: number;
  deletedRemote: number;
  mergedMeta: number;
}

export interface SyncStatusSummary {
  state: SyncPhaseState;
  lastSyncedAtMs: number | null;
  message: string | null;
  lastStats: SyncStats | null;
  configured: boolean;
}

export interface SyncConfigView {
  configured: boolean;
  remoteVaultId: string;
  protocol: SyncProtocol;
  autoSync: boolean;
  e2eeEnabled: boolean;
  hasE2eePassphrase: boolean;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3PathStyle: boolean;
  s3AccessKeyId: string;
  hasS3SecretAccessKey: boolean;
  webdavUrl: string;
  webdavUsername: string;
  hasWebdavPassword: boolean;
}

export interface SyncConfigInput {
  remoteVaultId: string;
  protocol: SyncProtocol;
  autoSync: boolean;
  e2eeEnabled: boolean;
  e2eePassphrase?: string;
  clearE2eePassphrase?: boolean;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3PathStyle: boolean;
  s3AccessKeyId: string;
  s3SecretAccessKey?: string;
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword?: string;
}

export interface SyncReport {
  status: SyncStatusSummary;
  stats: SyncStats;
  treeChanged: boolean;
  metaChanged: boolean;
  updatedPaths: string[];
}

export interface ConnectedVaultInfo {
  vaultPath: string;
  vaultName: string;
  config: SyncConfigView;
}

export interface ManagedVault {
  name: string;
  path: string;
}

export const EMPTY_SYNC_STATUS: SyncStatusSummary = {
  state: "idle",
  lastSyncedAtMs: null,
  message: null,
  lastStats: null,
  configured: false,
};

export function createDefaultSyncInput(vaultPathOrName?: string | null): SyncConfigInput {
  const leaf = (vaultPathOrName ?? "notes").split(/[/\\]/).filter(Boolean).pop() ?? "notes";
  const slug =
    leaf
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "notes";
  const suffix = Math.random().toString(36).slice(2, 8);
  return {
    remoteVaultId: `${slug}-${suffix}`,
    protocol: "s3",
    autoSync: true,
    e2eeEnabled: true,
    s3Endpoint: "",
    s3Region: "auto",
    s3Bucket: "",
    s3PathStyle: true,
    s3AccessKeyId: "",
    webdavUrl: "",
    webdavUsername: "",
  };
}

export function formatSyncRelativeTime(timestampMs: number | null, nowMs = Date.now()): string {
  if (!timestampMs) return "Never";
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 15) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(timestampMs).toLocaleDateString();
}

export function describeSyncStatus(
  status: SyncStatusSummary,
  nowMs = Date.now()
): {
  label: string;
  detail: string;
} {
  if (!status.configured) {
    return { label: "Local only", detail: "Cloud sync is not configured for this vault" };
  }
  switch (status.state) {
    case "syncing":
      return { label: "Syncing…", detail: "Synchronizing vault with remote storage" };
    case "synced": {
      const ago = formatSyncRelativeTime(status.lastSyncedAtMs, nowMs);
      const stats = status.lastStats;
      const summary = stats
        ? `Up ${stats.uploaded}, Down ${stats.downloaded}, Merged ${stats.mergedMeta}`
        : "Up to date";
      return { label: "Synced", detail: `Last synced ${ago} · ${summary}` };
    }
    case "offline":
      return {
        label: "Offline",
        detail: status.message || "Remote storage unreachable right now; changes saved locally",
      };
    case "error":
      return { label: "Sync Error", detail: status.message || "Sync failed" };
    case "idle":
    default:
      return {
        label: status.lastSyncedAtMs ? "Ready" : "Pending",
        detail: status.lastSyncedAtMs
          ? `Last synced ${formatSyncRelativeTime(status.lastSyncedAtMs, nowMs)}`
          : "Waiting for initial sync",
      };
  }
}

export async function getSyncConfig(): Promise<SyncConfigView | null> {
  if (!isTauri()) return null;
  return invoke<SyncConfigView | null>("sync_get_config");
}

export async function saveSyncConfig(config: SyncConfigInput): Promise<SyncConfigView> {
  return invoke<SyncConfigView>("sync_save_config", { config });
}

export async function disconnectSync(): Promise<SyncStatusSummary> {
  return invoke<SyncStatusSummary>("sync_disconnect");
}

export async function getSyncStatus(): Promise<SyncStatusSummary> {
  if (!isTauri()) return EMPTY_SYNC_STATUS;
  return invoke<SyncStatusSummary>("sync_get_status");
}

export async function testSyncConnection(config: SyncConfigInput): Promise<string> {
  return invoke<string>("sync_test_connection", { config });
}

export async function syncNow(): Promise<SyncReport> {
  return invoke<SyncReport>("sync_now");
}

export async function exportPairingToken(pairingPin: string): Promise<string> {
  return invoke<string>("sync_export_pairing", { pairingPin });
}

export async function importPairingToken(
  payload: string,
  pairingPin: string,
  vaultName?: string,
  targetFolder?: string
): Promise<ConnectedVaultInfo> {
  return invoke<ConnectedVaultInfo>("sync_import_pairing", {
    payload,
    pairingPin,
    vaultName: vaultName || null,
    targetFolder: targetFolder || null,
  });
}

export async function connectRemoteVault(
  vaultName: string,
  config: SyncConfigInput,
  targetFolder?: string
): Promise<ConnectedVaultInfo> {
  return invoke<ConnectedVaultInfo>("sync_connect_remote_vault", {
    vaultName,
    targetFolder: targetFolder || null,
    config,
  });
}

export async function listManagedVaults(): Promise<ManagedVault[]> {
  if (!isTauri()) return [];
  return invoke<ManagedVault[]>("list_managed_vaults");
}

export async function openNamedVault(name: string): Promise<string> {
  return invoke<string>("open_named_vault", { name });
}
