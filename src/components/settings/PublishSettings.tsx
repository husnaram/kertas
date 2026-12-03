import { useState } from "react";
import { Check, Cloud, Copy, Globe } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import {
  copyPublishConfigFromSync,
  createDefaultPublishInput,
  savePublishConfig,
  testPublishConnection,
  type PublishConfigInput,
  type PublishConfigView,
} from "@/lib/publish";

interface PublishSettingsProps {
  rootPath: string | null | undefined;
  publishConfig: PublishConfigView | null;
  onConfigChange: (next: PublishConfigView) => void;
}

function toInput(view: PublishConfigView | null): PublishConfigInput {
  if (!view) return createDefaultPublishInput();
  return {
    publicBaseUrl: view.publicBaseUrl,
    s3Endpoint: view.s3Endpoint,
    s3Region: view.s3Region || "auto",
    s3Bucket: view.s3Bucket,
    s3PathStyle: view.s3PathStyle,
    s3AccessKeyId: view.s3AccessKeyId,
    prefix: view.prefix,
    copySecretFromSync: false,
  };
}

export default function PublishSettings(props: PublishSettingsProps) {
  if (!props.rootPath) {
    return (
      <div className="space-y-4 py-4">
        <div className="rounded-lg border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] p-4 text-xs text-zinc-300">
          <div className="flex items-start gap-3">
            <Globe size={18} className="mt-0.5 shrink-0 text-[var(--nuza-accent)]" />
            <div className="space-y-1.5">
              <p className="text-sm font-medium text-white">No vault is open yet</p>
              <p className="text-zinc-400">
                Open a local vault to configure S3 / Cloudflare R2 public web publishing for your notes.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const formKey = `${props.rootPath}:${props.publishConfig?.s3Bucket ?? ""}:${props.publishConfig?.configured ?? false}`;
  return <PublishSettingsForm key={formKey} {...props} />;
}

function PublishSettingsForm({ publishConfig, onConfigChange }: PublishSettingsProps) {
  const [form, setForm] = useState<PublishConfigInput>(() => toInput(publishConfig));
  const [s3Secret, setS3Secret] = useState("");
  const [copiedFromSync, setCopiedFromSync] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | "copy" | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  function buildPayload(): PublishConfigInput {
    return {
      ...form,
      s3SecretAccessKey: s3Secret || undefined,
    };
  }

  async function handleCopyFromSync() {
    setNotice(null);
    setBusy("copy");
    try {
      const preset = await copyPublishConfigFromSync();
      setForm((prev) => ({
        ...prev,
        s3Endpoint: preset.s3Endpoint,
        s3Region: preset.s3Region || "auto",
        s3Bucket: preset.s3Bucket,
        s3PathStyle: preset.s3PathStyle,
        s3AccessKeyId: preset.s3AccessKeyId,
        copySecretFromSync: preset.hasSecretKey,
      }));
      setS3Secret("");
      setCopiedFromSync(preset.hasSecretKey);
      setNotice({
        kind: "ok",
        text: "Copied S3/R2 credentials from Sync. Enter your public bucket URL (e.g. https://pub-xxx.r2.dev) and save.",
      });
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
      const msg = await testPublishConnection(buildPayload());
      setNotice({ kind: "ok", text: msg });
    } catch (err) {
      setNotice({ kind: "err", text: String(err) });
    } finally {
      setBusy(null);
    }
  }

  async function handleSave() {
    setNotice(null);
    setBusy("save");
    try {
      const saved = await savePublishConfig(buildPayload());
      onConfigChange(saved);
      setS3Secret("");
      setCopiedFromSync(false);
      setNotice({ kind: "ok", text: "Publish settings saved securely on this device." });
    } catch (err) {
      setNotice({ kind: "err", text: String(err) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3 py-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] px-3.5 py-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <Globe size={14} className="shrink-0 text-[var(--nuza-accent)]" />
            <span className="text-sm font-medium text-white">
              {publishConfig?.configured ? "Publish to Web Ready" : "Configure S3 / Cloudflare R2 Publish"}
            </span>
          </div>
          <p className="text-[11px] text-zinc-400">
            Upload Markdown &amp; Spreadsheet as static HTML and Typst notes as clean PDFs to a public bucket.
          </p>
        </div>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleCopyFromSync()}
          className="sn-btn-secondary inline-flex items-center gap-1.5"
        >
          <Cloud size={12} />
          Copy credentials from Sync
        </button>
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

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block space-y-1 sm:col-span-2">
          <span className="font-medium text-zinc-200">Public Base URL</span>
          <input
            type="url"
            className="sn-input w-full px-2.5 py-1.5"
            placeholder="https://pub-xxxxxxxxxxxxxxxx.r2.dev or https://notes.yourdomain.com"
            value={form.publicBaseUrl}
            onChange={(e) => setForm((prev) => ({ ...prev, publicBaseUrl: e.target.value }))}
          />
          <p className="text-[11px] text-zinc-500">
            The public URL serving objects from this bucket so partners can open shared links directly.
          </p>
        </label>

        <label className="block space-y-1 sm:col-span-2">
          <span className="font-medium text-zinc-200">Public Path Prefix (optional)</span>
          <input
            type="text"
            className="sn-input w-full px-2.5 py-1.5 font-mono"
            placeholder="public"
            value={form.prefix}
            onChange={(e) => setForm((prev) => ({ ...prev, prefix: e.target.value }))}
          />
        </label>

        <label className="block space-y-1 sm:col-span-2">
          <span className="font-medium text-zinc-200">S3 / R2 Endpoint URL</span>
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
              copiedFromSync
                ? "Copied from Sync (leave blank to use Sync secret)"
                : publishConfig?.hasS3SecretAccessKey
                  ? "Saved (leave blank to keep)"
                  : "Enter secret key"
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

      <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleTest()}
          className="sn-btn-secondary inline-flex items-center gap-1.5"
        >
          <Copy size={12} className="opacity-70" />
          {busy === "test" ? "Testing..." : "Test Connection"}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleSave()}
          className="sn-btn-primary inline-flex items-center gap-1.5"
        >
          <Check size={13} />
          {busy === "save" ? "Saving..." : "Save Publish Settings"}
        </button>
      </div>
    </div>
  );
}
