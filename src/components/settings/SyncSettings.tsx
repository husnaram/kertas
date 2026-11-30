import { useMemo, useState } from "react";
import { Check, Cloud, Copy, Lock, QrCode, RefreshCw, Unlink } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { copyText } from "@/lib/clipboard";
import { encodeQrMatrix } from "@/lib/qr";
import {
  createDefaultSyncInput,
  describeSyncStatus,
  disconnectSync,
  exportPairingToken,
  saveSyncConfig,
  testSyncConnection,
  type SyncConfigInput,
  type SyncConfigView,
  type SyncStatusSummary,
} from "@/lib/sync";
import Segmented from "./Segmented";
import SettingRow from "./SettingRow";

interface SyncSettingsProps {
  rootPath: string | null | undefined;
  syncConfig: SyncConfigView | null;
  syncStatus: SyncStatusSummary;
  onConfigChange: (next: SyncConfigView | null) => void;
  onTriggerSync: () => Promise<unknown>;
  onOpenConnectRemote: () => void;
}

function toInput(view: SyncConfigView | null, rootPath: string | null | undefined): SyncConfigInput {
  if (!view) return createDefaultSyncInput(rootPath);
  return {
    remoteVaultId: view.remoteVaultId,
    protocol: view.protocol,
    autoSync: view.autoSync,
    e2eeEnabled: view.e2eeEnabled,
    s3Endpoint: view.s3Endpoint,
    s3Region: view.s3Region || "auto",
    s3Bucket: view.s3Bucket,
    s3PathStyle: view.s3PathStyle,
    s3AccessKeyId: view.s3AccessKeyId,
    webdavUrl: view.webdavUrl,
    webdavUsername: view.webdavUsername,
  };
}

export default function SyncSettings(props: SyncSettingsProps) {
  if (!props.rootPath) {
    return (
      <div className="space-y-4 py-4">
        <div className="rounded-lg border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] p-4 text-xs text-zinc-300">
          <div className="flex items-start gap-3">
            <Cloud size={18} className="mt-0.5 shrink-0 text-[var(--nuza-accent)]" />
            <div className="space-y-2">
              <p className="text-sm font-medium text-white">No vault is open yet</p>
              <p className="text-zinc-400">
                Open a local vault to configure sync for it, or connect directly to an existing remote S3/R2
                or WebDAV vault using a pairing QR/token.
              </p>
              <button type="button" onClick={props.onOpenConnectRemote} className="sn-btn-primary mt-1">
                Connect Remote / Paired Vault…
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const formKey = `${props.rootPath}:${props.syncConfig?.remoteVaultId ?? ""}:${props.syncConfig?.configured ?? false}`;
  return <SyncSettingsForm key={formKey} {...props} />;
}

function SyncSettingsForm({
  rootPath,
  syncConfig,
  syncStatus,
  onConfigChange,
  onTriggerSync,
  onOpenConnectRemote,
}: SyncSettingsProps) {
  const [form, setForm] = useState<SyncConfigInput>(() => toInput(syncConfig, rootPath));
  const [s3Secret, setS3Secret] = useState("");
  const [webdavPassword, setWebdavPassword] = useState("");
  const [e2eePassphrase, setE2eePassphrase] = useState("");
  const [e2eeConfirm, setE2eeConfirm] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | "sync" | "disconnect" | "pair" | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Device pairing export state.
  const [pairingPin, setPairingPin] = useState("");
  const [pairingToken, setPairingToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  const qrSvgPaths = useMemo(() => {
    if (!pairingToken) return null;
    try {
      const matrix = encodeQrMatrix(pairingToken);
      const quiet = 4;
      const dim = matrix.length + quiet * 2;
      const parts: string[] = [];
      for (let r = 0; r < matrix.length; r++) {
        for (let c = 0; c < matrix.length; c++) {
          if (matrix[r][c]) parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
        }
      }
      return { dim, d: parts.join("") };
    } catch {
      return null;
    }
  }, [pairingToken]);

  function buildPayload(): SyncConfigInput {
    return {
      ...form,
      s3SecretAccessKey: s3Secret || undefined,
      webdavPassword: webdavPassword || undefined,
      e2eePassphrase: e2eePassphrase || undefined,
      clearE2eePassphrase: !form.e2eeEnabled && !e2eePassphrase,
    };
  }

  async function handleSave() {
    setNotice(null);
    if (form.e2eeEnabled && e2eePassphrase && e2eePassphrase !== e2eeConfirm) {
      setNotice({ kind: "err", text: "E2EE passphrase and confirmation do not match." });
      return;
    }
    setBusy("save");
    try {
      const saved = await saveSyncConfig(buildPayload());
      onConfigChange(saved);
      setS3Secret("");
      setWebdavPassword("");
      setE2eePassphrase("");
      setE2eeConfirm("");
      setNotice({ kind: "ok", text: "Sync configuration saved securely on this device." });
    } catch (err) {
      setNotice({ kind: "err", text: String(err) });
    } finally {
      setBusy(null);
    }
  }

  async function handleTest() {
    setNotice(null);
    setBusy("test");
    try {
      const msg = await testSyncConnection(buildPayload());
      setNotice({ kind: "ok", text: msg });
    } catch (err) {
      setNotice({ kind: "err", text: String(err) });
    } finally {
      setBusy(null);
    }
  }

  async function handleSyncNow() {
    setNotice(null);
    setBusy("sync");
    try {
      await onTriggerSync();
    } catch (err) {
      setNotice({ kind: "err", text: String(err) });
    } finally {
      setBusy(null);
    }
  }

  async function handleDisconnect() {
    setNotice(null);
    setBusy("disconnect");
    try {
      await disconnectSync();
      onConfigChange(null);
      setPairingToken(null);
      setNotice({ kind: "ok", text: "Disconnected remote sync for this vault." });
    } catch (err) {
      setNotice({ kind: "err", text: String(err) });
    } finally {
      setBusy(null);
    }
  }

  async function handleGeneratePairing() {
    setNotice(null);
    setBusy("pair");
    try {
      const token = await exportPairingToken(pairingPin);
      setPairingToken(token);
      setCopiedToken(false);
    } catch (err) {
      setNotice({ kind: "err", text: String(err) });
    } finally {
      setBusy(null);
    }
  }

  const statusMeta = describeSyncStatus(syncStatus);

  return (
    <div className="divide-y divide-zinc-800 text-xs">
      <div className="space-y-3 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] px-3.5 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-white">{statusMeta.label}</span>
              {syncConfig?.configured && (
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                  {syncConfig.e2eeEnabled ? "Zero-Knowledge E2EE" : "Plaintext Mirror"}
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-[11px] text-zinc-400">{statusMeta.detail}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {syncConfig?.configured && (
              <>
                <button
                  type="button"
                  disabled={busy !== null || syncStatus.state === "syncing"}
                  onClick={() => void handleSyncNow()}
                  className="sn-btn-primary inline-flex items-center gap-1.5"
                >
                  <RefreshCw
                    size={13}
                    className={syncStatus.state === "syncing" ? "animate-spin" : undefined}
                  />
                  Sync Now
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleDisconnect()}
                  className="sn-btn-secondary inline-flex items-center gap-1 text-red-300"
                >
                  <Unlink size={12} />
                  Disconnect
                </button>
              </>
            )}
            <button type="button" onClick={onOpenConnectRemote} className="sn-btn-secondary">
              Pair / Connect Another Vault…
            </button>
          </div>
        </div>

        {notice && (
          <div
            className={`rounded border px-3 py-2 text-xs ${
              notice.kind === "ok"
                ? "border-emerald-500/40 bg-emerald-950/35 text-emerald-200"
                : "border-red-500/40 bg-red-950/35 text-red-200"
            }`}
          >
            {notice.text}
          </div>
        )}
      </div>

      <SettingRow
        title="Storage Backend"
        description="Sync directly to S3-compatible object storage (R2, S3, B2, MinIO) or WebDAV (Nextcloud, Synology)"
      >
        <div className="w-60">
          <Segmented
            label="Storage Backend"
            value={form.protocol}
            onChange={(protocol) =>
              setForm((prev) => ({ ...prev, protocol: protocol as SyncConfigInput["protocol"] }))
            }
            choices={[
              { id: "s3", label: "S3 / R2 / B2" },
              { id: "webdav", label: "WebDAV" },
            ]}
          />
        </div>
      </SettingRow>

      <div className="space-y-3 py-3">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-white">Remote Vault ID / Folder</span>
          <input
            type="text"
            className="sn-input w-full px-2.5 py-1.5 font-mono text-xs"
            value={form.remoteVaultId}
            onChange={(e) => setForm((prev) => ({ ...prev, remoteVaultId: e.target.value }))}
          />
          <p className="text-[11px] text-zinc-500">
            Subfolder inside your bucket/WebDAV root. Devices sharing this ID sync the same notes.
          </p>
        </label>

        {form.protocol === "s3" ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 sm:col-span-2">
              <span className="font-medium text-zinc-200">Endpoint URL</span>
              <input
                type="url"
                className="sn-input w-full px-2.5 py-1.5"
                placeholder="https://<account>.r2.cloudflarestorage.com"
                value={form.s3Endpoint}
                onChange={(e) => setForm((prev) => ({ ...prev, s3Endpoint: e.target.value }))}
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-zinc-200">Bucket</span>
              <input
                type="text"
                className="sn-input w-full px-2.5 py-1.5"
                value={form.s3Bucket}
                onChange={(e) => setForm((prev) => ({ ...prev, s3Bucket: e.target.value }))}
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-zinc-200">Region</span>
              <input
                type="text"
                className="sn-input w-full px-2.5 py-1.5"
                placeholder="auto"
                value={form.s3Region}
                onChange={(e) => setForm((prev) => ({ ...prev, s3Region: e.target.value }))}
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-zinc-200">Access Key ID</span>
              <input
                type="text"
                className="sn-input w-full px-2.5 py-1.5"
                value={form.s3AccessKeyId}
                onChange={(e) => setForm((prev) => ({ ...prev, s3AccessKeyId: e.target.value }))}
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-zinc-200">Secret Access Key</span>
              <input
                type="password"
                className="sn-input w-full px-2.5 py-1.5"
                placeholder={
                  syncConfig?.hasS3SecretAccessKey ? "Saved (leave blank to keep)" : "Enter secret key"
                }
                value={s3Secret}
                onChange={(e) => setS3Secret(e.target.value)}
              />
            </label>
            <label className="flex items-center justify-between gap-2 pt-1 sm:col-span-2">
              <span className="text-zinc-400">Use Path-Style URLs (recommended for R2, MinIO, B2)</span>
              <Switch
                checked={form.s3PathStyle}
                onCheckedChange={(s3PathStyle) => setForm((prev) => ({ ...prev, s3PathStyle }))}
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
                value={form.webdavUrl}
                onChange={(e) => setForm((prev) => ({ ...prev, webdavUrl: e.target.value }))}
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-zinc-200">Username</span>
              <input
                type="text"
                className="sn-input w-full px-2.5 py-1.5"
                value={form.webdavUsername}
                onChange={(e) => setForm((prev) => ({ ...prev, webdavUsername: e.target.value }))}
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-zinc-200">Password / App Token</span>
              <input
                type="password"
                className="sn-input w-full px-2.5 py-1.5"
                placeholder={syncConfig?.hasWebdavPassword ? "Saved (leave blank to keep)" : "Enter password"}
                value={webdavPassword}
                onChange={(e) => setWebdavPassword(e.target.value)}
              />
            </label>
          </div>
        )}
      </div>

      <div className="space-y-3 py-3">
        <SettingRow
          title="End-to-End Encryption (Full Zero-Knowledge)"
          description="Encrypts note contents, attachments, filenames, and folder structure before upload using Argon2id + XChaCha20-Poly1305"
        >
          <Switch
            checked={form.e2eeEnabled}
            onCheckedChange={(e2eeEnabled) => setForm((prev) => ({ ...prev, e2eeEnabled }))}
          />
        </SettingRow>

        {form.e2eeEnabled && (
          <div className="grid grid-cols-1 gap-3 pb-1 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="flex items-center gap-1 font-medium text-zinc-200">
                <Lock size={11} className="text-[var(--nuza-accent)]" />
                Encryption Passphrase
              </span>
              <input
                type="password"
                className="sn-input w-full px-2.5 py-1.5"
                placeholder={
                  syncConfig?.hasE2eePassphrase ? "Saved (leave blank to keep)" : "Strong passphrase"
                }
                value={e2eePassphrase}
                onChange={(e) => setE2eePassphrase(e.target.value)}
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-zinc-200">Confirm Passphrase</span>
              <input
                type="password"
                className="sn-input w-full px-2.5 py-1.5"
                placeholder={syncConfig?.hasE2eePassphrase ? "Only needed if changing" : "Repeat passphrase"}
                value={e2eeConfirm}
                onChange={(e) => setE2eeConfirm(e.target.value)}
              />
            </label>
          </div>
        )}

        <SettingRow
          title="Smart Auto-Sync"
          description="Automatically syncs on vault open, ~5s after saves/edits, on window focus, and every 3 minutes"
        >
          <Switch
            checked={form.autoSync}
            onCheckedChange={(autoSync) => setForm((prev) => ({ ...prev, autoSync }))}
          />
        </SettingRow>

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleTest()}
            className="sn-btn-secondary"
          >
            {busy === "test" ? "Testing…" : "Test Connection"}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleSave()}
            className="sn-btn-primary"
          >
            {busy === "save" ? "Saving…" : "Save Sync Configuration"}
          </button>
        </div>
      </div>

      {syncConfig?.configured && (
        <div className="space-y-3 py-3">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-medium text-white">
              <QrCode size={14} className="text-[var(--nuza-accent)]" />
              Pair Another Device
            </h3>
            <p className="mt-1 text-xs text-zinc-500">
              Export an encrypted QR code & token protected by a temporary PIN so your phone or second laptop
              joins this vault with zero manual credential typing.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              className="sn-input w-52 px-2.5 py-1.5"
              placeholder="Temporary Pairing PIN (4+ chars)"
              value={pairingPin}
              onChange={(e) => setPairingPin(e.target.value)}
            />
            <button
              type="button"
              disabled={busy !== null || pairingPin.trim().length < 4}
              onClick={() => void handleGeneratePairing()}
              className="sn-btn-secondary"
            >
              {busy === "pair" ? "Encrypting…" : "Generate Pairing QR & Token"}
            </button>
          </div>

          {pairingToken && (
            <div className="flex flex-col items-start gap-4 rounded-lg border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] p-3.5 sm:flex-row">
              {qrSvgPaths && (
                <div className="shrink-0 overflow-hidden rounded-md bg-white p-1.5 shadow-sm">
                  <svg
                    viewBox={`0 0 ${qrSvgPaths.dim} ${qrSvgPaths.dim}`}
                    className="h-36 w-36"
                    shapeRendering="crispEdges"
                    role="img"
                    aria-label="Pairing QR code"
                  >
                    <rect width={qrSvgPaths.dim} height={qrSvgPaths.dim} fill="#ffffff" />
                    <path d={qrSvgPaths.d} fill="#09090b" />
                  </svg>
                </div>
              )}

              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-zinc-300">
                  On the new device, open <strong>Connect Remote Vault &gt; Pair Token / QR</strong> and
                  provide this token + your PIN:
                </p>
                <textarea
                  readOnly
                  rows={3}
                  value={pairingToken}
                  className="sn-input w-full select-all px-2 py-1.5 font-mono text-[10px]"
                />
                <button
                  type="button"
                  onClick={() => {
                    void copyText(pairingToken);
                    setCopiedToken(true);
                  }}
                  className="sn-btn-secondary inline-flex items-center gap-1.5"
                >
                  {copiedToken ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                  {copiedToken ? "Copied Pairing Token" : "Copy Pairing Token"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
