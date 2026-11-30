import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Cloud, FolderOpen, KeyRound, Lock, X } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import Segmented from "./settings/Segmented";
import {
  connectRemoteVault,
  createDefaultSyncInput,
  importPairingToken,
  listManagedVaults,
  openNamedVault,
  testSyncConnection,
  type ConnectedVaultInfo,
  type ManagedVault,
  type SyncConfigInput,
} from "@/lib/sync";
import { isMobilePlatform } from "@/lib/platform";

interface SyncConnectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onVaultConnected: (info: ConnectedVaultInfo) => Promise<void> | void;
  onOpenVaultPath: (path: string) => Promise<void> | void;
}

type ConnectMode = "pair" | "manual" | "managed";

export default function SyncConnectModal({
  isOpen,
  onClose,
  onVaultConnected,
  onOpenVaultPath,
}: SyncConnectModalProps) {
  if (!isOpen) return null;
  return (
    <SyncConnectDialog
      onClose={onClose}
      onVaultConnected={onVaultConnected}
      onOpenVaultPath={onOpenVaultPath}
    />
  );
}

function SyncConnectDialog({
  onClose,
  onVaultConnected,
  onOpenVaultPath,
}: Omit<SyncConnectModalProps, "isOpen">) {
  const [mode, setMode] = useState<ConnectMode>("pair");
  const [pairingToken, setPairingToken] = useState("");
  const [pairingPin, setPairingPin] = useState("");
  const [vaultName, setVaultName] = useState("Personal Vault");
  const [targetFolder, setTargetFolder] = useState("");
  const [manualInput, setManualInput] = useState<SyncConfigInput>(() => createDefaultSyncInput("personal"));
  const [newPassphrase, setNewPassphrase] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [webdavPassword, setWebdavPassword] = useState("");
  const [managedVaults, setManagedVaults] = useState<ManagedVault[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void listManagedVaults()
      .then((list) => {
        if (active) setManagedVaults(list);
      })
      .catch(() => {
        if (active) setManagedVaults([]);
      });
    return () => {
      active = false;
    };
  }, []);

  async function pickTargetFolder() {
    try {
      const picked = await invoke<string | null>("load_folder_picker");
      if (picked) setTargetFolder(picked);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleImportPairing() {
    setError(null);
    setStatusMessage(null);
    if (!pairingToken.trim() || !pairingPin.trim()) {
      setError("Paste the pairing token and enter the temporary pairing PIN.");
      return;
    }
    setBusy(true);
    try {
      const info = await importPairingToken(
        pairingToken.trim(),
        pairingPin.trim(),
        vaultName.trim() || undefined,
        targetFolder.trim() || undefined
      );
      await onVaultConnected(info);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  function buildFullManualInput(): SyncConfigInput {
    return {
      ...manualInput,
      s3SecretAccessKey: secretKey || undefined,
      webdavPassword: webdavPassword || undefined,
      e2eePassphrase: newPassphrase || undefined,
    };
  }

  async function handleTestManual() {
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const msg = await testSyncConnection(buildFullManualInput());
      setStatusMessage(msg);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectManual() {
    setError(null);
    setStatusMessage(null);
    if (!vaultName.trim()) {
      setError("Please enter a local vault name.");
      return;
    }
    setBusy(true);
    try {
      const info = await connectRemoteVault(
        vaultName.trim(),
        buildFullManualInput(),
        targetFolder.trim() || undefined
      );
      await onVaultConnected(info);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateOrOpenManaged(name: string) {
    setError(null);
    setBusy(true);
    try {
      const path = await openNamedVault(name);
      await onOpenVaultPath(path);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  const showFolderPicker = isTauri() && !isMobilePlatform();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sn-panel flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--sn-border)] bg-[var(--sn-contrast-bg)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Cloud size={16} className="text-[var(--nuza-accent)]" />
            <h2 className="text-sm font-semibold text-white">Connect Remote or Mobile Vault</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="sn-icon-btn p-1">
            <X size={16} />
          </button>
        </div>

        <div className="border-b border-[var(--sn-border)] px-4 py-2.5">
          <Segmented
            label="Connection mode"
            value={mode}
            onChange={(v) => {
              setMode(v as ConnectMode);
              setError(null);
              setStatusMessage(null);
            }}
            choices={[
              { id: "pair", label: "Pair Token / QR" },
              { id: "manual", label: "Manual S3 / WebDAV" },
              { id: "managed", label: "App Vaults" },
            ]}
          />
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 text-xs text-zinc-300">
          {error && (
            <div className="rounded border border-red-500/40 bg-red-950/35 px-3 py-2 text-xs text-red-200">
              {error}
            </div>
          )}
          {statusMessage && (
            <div className="rounded border border-emerald-500/40 bg-emerald-950/35 px-3 py-2 text-xs text-emerald-200">
              {statusMessage}
            </div>
          )}

          {mode === "pair" && (
            <div className="space-y-3">
              <p className="text-zinc-400">
                Paste the encrypted pairing string generated in Desktop <strong>Settings &gt; Sync</strong>{" "}
                and enter the temporary pairing PIN.
              </p>
              <label className="block space-y-1">
                <span className="font-medium text-zinc-200">Pairing Token (`kertas-pair:v1:...`)</span>
                <textarea
                  rows={3}
                  className="sn-input w-full px-2.5 py-2 font-mono text-[11px]"
                  placeholder="kertas-pair:v1:..."
                  value={pairingToken}
                  onChange={(e) => setPairingToken(e.target.value)}
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="font-medium text-zinc-200">Pairing PIN / Passphrase</span>
                  <input
                    type="password"
                    className="sn-input w-full px-2.5 py-1.5"
                    placeholder="Enter PIN used when generating"
                    value={pairingPin}
                    onChange={(e) => setPairingPin(e.target.value)}
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium text-zinc-200">Local Vault Name (optional)</span>
                  <input
                    type="text"
                    className="sn-input w-full px-2.5 py-1.5"
                    placeholder="Personal"
                    value={vaultName}
                    onChange={(e) => setVaultName(e.target.value)}
                  />
                </label>
              </div>

              {showFolderPicker && (
                <div className="space-y-1">
                  <span className="block font-medium text-zinc-200">Local Folder (optional)</span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      className="sn-input min-w-0 flex-1 px-2.5 py-1.5"
                      placeholder="Default: app storage vaults folder"
                      value={targetFolder}
                      onChange={(e) => setTargetFolder(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => void pickTargetFolder()}
                      className="sn-btn-secondary"
                    >
                      Choose…
                    </button>
                  </div>
                </div>
              )}

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleImportPairing()}
                  className="sn-btn-primary inline-flex items-center gap-1.5"
                >
                  <KeyRound size={13} />
                  {busy ? "Pairing & Syncing…" : "Pair & Connect Vault"}
                </button>
              </div>
            </div>
          )}

          {mode === "manual" && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="font-medium text-zinc-200">Local Vault Name</span>
                  <input
                    type="text"
                    className="sn-input w-full px-2.5 py-1.5"
                    value={vaultName}
                    onChange={(e) => setVaultName(e.target.value)}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-zinc-200">Remote Vault ID (shared across devices)</span>
                  <input
                    type="text"
                    className="sn-input w-full px-2.5 py-1.5 font-mono"
                    value={manualInput.remoteVaultId}
                    onChange={(e) => setManualInput((prev) => ({ ...prev, remoteVaultId: e.target.value }))}
                  />
                </label>
              </div>

              <div>
                <span className="mb-1 block font-medium text-zinc-200">Storage Protocol</span>
                <Segmented
                  label="Storage Protocol"
                  value={manualInput.protocol}
                  onChange={(protocol) =>
                    setManualInput((prev) => ({
                      ...prev,
                      protocol: protocol as SyncConfigInput["protocol"],
                    }))
                  }
                  choices={[
                    { id: "s3", label: "S3 / R2 / B2 / MinIO" },
                    { id: "webdav", label: "WebDAV" },
                  ]}
                />
              </div>

              {manualInput.protocol === "s3" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 sm:col-span-2">
                    <span className="font-medium text-zinc-200">Endpoint URL</span>
                    <input
                      type="url"
                      className="sn-input w-full px-2.5 py-1.5"
                      placeholder="https://<account>.r2.cloudflarestorage.com"
                      value={manualInput.s3Endpoint}
                      onChange={(e) => setManualInput((prev) => ({ ...prev, s3Endpoint: e.target.value }))}
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-zinc-200">Bucket</span>
                    <input
                      type="text"
                      className="sn-input w-full px-2.5 py-1.5"
                      value={manualInput.s3Bucket}
                      onChange={(e) => setManualInput((prev) => ({ ...prev, s3Bucket: e.target.value }))}
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-zinc-200">Region</span>
                    <input
                      type="text"
                      className="sn-input w-full px-2.5 py-1.5"
                      placeholder="auto"
                      value={manualInput.s3Region}
                      onChange={(e) => setManualInput((prev) => ({ ...prev, s3Region: e.target.value }))}
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-zinc-200">Access Key ID</span>
                    <input
                      type="text"
                      className="sn-input w-full px-2.5 py-1.5"
                      value={manualInput.s3AccessKeyId}
                      onChange={(e) => setManualInput((prev) => ({ ...prev, s3AccessKeyId: e.target.value }))}
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-zinc-200">Secret Access Key</span>
                    <input
                      type="password"
                      className="sn-input w-full px-2.5 py-1.5"
                      value={secretKey}
                      onChange={(e) => setSecretKey(e.target.value)}
                    />
                  </label>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 sm:col-span-2">
                    <span className="font-medium text-zinc-200">WebDAV Folder URL</span>
                    <input
                      type="url"
                      className="sn-input w-full px-2.5 py-1.5"
                      placeholder="https://cloud.example.com/remote.php/dav/files/user/Kertas"
                      value={manualInput.webdavUrl}
                      onChange={(e) => setManualInput((prev) => ({ ...prev, webdavUrl: e.target.value }))}
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-zinc-200">Username</span>
                    <input
                      type="text"
                      className="sn-input w-full px-2.5 py-1.5"
                      value={manualInput.webdavUsername}
                      onChange={(e) =>
                        setManualInput((prev) => ({ ...prev, webdavUsername: e.target.value }))
                      }
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-zinc-200">Password / App Token</span>
                    <input
                      type="password"
                      className="sn-input w-full px-2.5 py-1.5"
                      value={webdavPassword}
                      onChange={(e) => setWebdavPassword(e.target.value)}
                    />
                  </label>
                </div>
              )}

              <div className="flex items-center justify-between rounded border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] px-3 py-2">
                <div className="flex items-center gap-2">
                  <Lock size={13} className="text-[var(--nuza-accent)]" />
                  <span>Full Zero-Knowledge E2EE (encrypt contents + filenames)</span>
                </div>
                <Switch
                  checked={manualInput.e2eeEnabled}
                  onCheckedChange={(e2eeEnabled) => setManualInput((prev) => ({ ...prev, e2eeEnabled }))}
                />
              </div>

              {manualInput.e2eeEnabled && (
                <label className="block space-y-1">
                  <span className="font-medium text-zinc-200">Encryption Passphrase</span>
                  <input
                    type="password"
                    className="sn-input w-full px-2.5 py-1.5"
                    placeholder="Must match other paired devices"
                    value={newPassphrase}
                    onChange={(e) => setNewPassphrase(e.target.value)}
                  />
                </label>
              )}

              {showFolderPicker && (
                <div className="space-y-1">
                  <span className="block font-medium text-zinc-200">Local Folder (optional)</span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      className="sn-input min-w-0 flex-1 px-2.5 py-1.5"
                      placeholder="Default: app storage vaults folder"
                      value={targetFolder}
                      onChange={(e) => setTargetFolder(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => void pickTargetFolder()}
                      className="sn-btn-secondary"
                    >
                      Choose…
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTestManual()}
                  className="sn-btn-secondary"
                >
                  Test Connection
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConnectManual()}
                  className="sn-btn-primary"
                >
                  {busy ? "Connecting…" : "Connect & Sync"}
                </button>
              </div>
            </div>
          )}

          {mode === "managed" && (
            <div className="space-y-3">
              <p className="text-zinc-400">
                Create or open a vault stored directly in Kertas app storage (ideal for Android / mobile
                without manual folder pickers).
              </p>

              <div className="flex gap-2">
                <input
                  type="text"
                  className="sn-input min-w-0 flex-1 px-2.5 py-1.5"
                  placeholder="New vault name…"
                  value={vaultName}
                  onChange={(e) => setVaultName(e.target.value)}
                />
                <button
                  type="button"
                  disabled={busy || !vaultName.trim()}
                  onClick={() => void handleCreateOrOpenManaged(vaultName.trim())}
                  className="sn-btn-primary"
                >
                  Create / Open
                </button>
              </div>

              {managedVaults.length > 0 && (
                <div className="divide-y divide-[var(--sn-border)] rounded border border-[var(--sn-border)]">
                  {managedVaults.map((mv) => (
                    <button
                      key={mv.path}
                      type="button"
                      onClick={() => void handleCreateOrOpenManaged(mv.name)}
                      className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left transition-colors hover:bg-[var(--sn-contrast-bg)]"
                    >
                      <span className="flex items-center gap-2 font-medium text-white">
                        <FolderOpen size={14} className="text-[var(--nuza-accent)]" />
                        {mv.name}
                      </span>
                      <span className="max-w-[55%] truncate text-[11px] text-zinc-500">{mv.path}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
