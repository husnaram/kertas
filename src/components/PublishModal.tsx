import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Copy, ExternalLink, Globe, Settings, Trash2, UploadCloud, X } from "lucide-react";
import { cn } from "cn";
import { useExitAnimation } from "@/hooks/useExitAnimation";
import { copyText } from "@/lib/clipboard";
import type { NoteKind } from "@/lib/fileIndex";
import {
  previewPublishUrl,
  slugifyNoteName,
  type PublishConfigView,
  type PublishedNoteEntry,
} from "@/lib/publish";

interface PublishModalProps {
  isOpen: boolean;
  notePath: string;
  noteTitle: string;
  noteKind: NoteKind;
  publishConfig: PublishConfigView | null;
  existingRecord: PublishedNoteEntry | null;
  onClose: () => void;
  onOpenSettings: () => void;
  onPublish: (slug: string) => Promise<PublishedNoteEntry>;
  onUnpublish: (notePath: string) => Promise<void>;
}

export default function PublishModal(props: PublishModalProps) {
  if (!props.isOpen) return null;
  return <PublishDialog key={`${props.notePath}:${props.existingRecord?.slug ?? ""}`} {...props} />;
}

function PublishDialog({
  notePath,
  noteTitle,
  noteKind,
  publishConfig,
  existingRecord,
  onClose,
  onOpenSettings,
  onPublish,
  onUnpublish,
}: Omit<PublishModalProps, "isOpen">) {
  const { isMounted, isClosing } = useExitAnimation(true);
  const [slug, setSlug] = useState(
    () => existingRecord?.slug ?? slugifyNoteName(noteTitle || notePath.split(/[/\\]/).pop() || "note")
  );
  const [record, setRecord] = useState<PublishedNoteEntry | null>(existingRecord);
  const [busy, setBusy] = useState<"publish" | "unpublish" | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRecord(existingRecord);
  }, [existingRecord]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && busy === null) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  if (!isMounted) return null;

  const isConfigured = Boolean(publishConfig?.configured);
  const urlPreview = previewPublishUrl(publishConfig, slug, noteKind);
  const formatLabel = noteKind === "typst" ? "Published PDF (.pdf)" : "Static Web Page (.html)";

  async function handlePublish() {
    setError(null);
    setBusy("publish");
    try {
      const next = await onPublish(slug);
      setRecord(next);
      setSlug(next.slug);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleUnpublish() {
    setError(null);
    setBusy("unpublish");
    try {
      await onUnpublish(notePath);
      setRecord(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleCopyLink(url: string) {
    await copyText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-3",
        isClosing ? "animate-fade-out" : "animate-fade-in"
      )}
      onClick={() => {
        if (busy === null) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "sn-panel w-[500px] max-w-full overflow-hidden flex flex-col",
          isClosing ? "animate-panel-out" : "animate-panel-in"
        )}
      >
        <div className="flex items-center justify-between border-b border-[var(--sn-border)] bg-[var(--sn-contrast-bg)] px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <Globe size={16} className="shrink-0 text-[var(--nuza-accent)]" />
            <h2 className="truncate text-sm font-semibold text-white">Publish to Web</h2>
          </div>
          <button
            type="button"
            disabled={busy !== null}
            onClick={onClose}
            aria-label="Close publish dialog"
            className="sn-icon-btn p-1"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4 p-4 text-xs text-zinc-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-white">{noteTitle}</div>
              <div className="text-[11px] text-zinc-400">{formatLabel}</div>
            </div>
            {record ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Live on Web
              </span>
            ) : (
              <span className="rounded-full bg-zinc-800 px-2.5 py-0.5 text-[11px] text-zinc-400">
                Not Published
              </span>
            )}
          </div>

          {!isConfigured && (
            <div className="rounded-md border border-amber-500/35 bg-amber-950/30 p-3 text-amber-200">
              <p className="font-medium">S3 / Cloudflare R2 public bucket is not configured yet.</p>
              <p className="mt-1 text-[11px] text-amber-200/80">
                Configure your public bucket and URL in Settings -&gt; Publish (you can copy credentials
                directly from Sync).
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
                className="sn-btn-primary mt-2 inline-flex items-center gap-1.5"
              >
                <Settings size={12} />
                Open Publish Settings...
              </button>
            </div>
          )}

          <label className="block space-y-1">
            <span className="font-medium text-zinc-300">Public URL Slug</span>
            <input
              type="text"
              className="sn-input w-full px-2.5 py-1.5 font-mono text-xs"
              placeholder="catatan-rapat"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
            <div className="truncate font-mono text-[11px] text-zinc-400">
              Target URL: <span className="text-[var(--nuza-accent)]">{urlPreview}</span>
            </div>
          </label>

          {record && (
            <div className="space-y-2 rounded-md border border-[var(--sn-border)] bg-[var(--sn-nav-bg)] p-3">
              <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                <span>Published Link</span>
                <span>{new Date(record.publishedAtMs).toLocaleString()}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  readOnly
                  value={record.publicUrl}
                  className="sn-input min-w-0 flex-1 px-2 py-1 font-mono text-[11px] text-zinc-200"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyLink(record.publicUrl)}
                  title="Copy public link"
                  className="sn-btn-secondary inline-flex items-center gap-1 px-2 py-1"
                >
                  {copied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                  {copied ? "Copied" : "Copy"}
                </button>
                <button
                  type="button"
                  onClick={() => void openUrl(record.publicUrl)}
                  title="Open in browser"
                  className="sn-icon-btn p-1.5"
                >
                  <ExternalLink size={13} />
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded border border-red-500/40 bg-red-950/35 px-3 py-2 text-xs text-red-200">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--sn-border)] bg-[var(--sn-contrast-bg)]/60 px-4 py-3 text-xs">
          <div>
            {record && (
              <button
                type="button"
                disabled={busy !== null || !isConfigured}
                onClick={() => void handleUnpublish()}
                className="sn-btn-secondary inline-flex items-center gap-1.5 text-red-300"
              >
                <Trash2 size={12} />
                {busy === "unpublish" ? "Removing..." : "Unpublish"}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy !== null} onClick={onClose} className="sn-btn-secondary">
              Close
            </button>
            <button
              type="button"
              disabled={busy !== null || !isConfigured || !slug.trim()}
              onClick={() => void handlePublish()}
              className="sn-btn-primary inline-flex items-center gap-1.5"
            >
              <UploadCloud size={13} />
              {busy === "publish" ? "Publishing..." : record ? "Update Live Page" : "Publish to Web"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
