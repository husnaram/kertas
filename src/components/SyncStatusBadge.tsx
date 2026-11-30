import { memo } from "react";
import { AlertCircle, Cloud, CloudCheck, CloudOff, RefreshCw } from "lucide-react";
import { cn } from "cn";
import { describeSyncStatus, type SyncStatusSummary } from "@/lib/sync";

interface SyncStatusBadgeProps {
  status: SyncStatusSummary;
  onSyncNow: () => void;
  onOpenSyncSettings: () => void;
}

function SyncStatusBadge({ status, onSyncNow, onOpenSyncSettings }: SyncStatusBadgeProps) {
  if (!status.configured) return null;

  const { label, detail } = describeSyncStatus(status);
  const isError = status.state === "error";
  const isOffline = status.state === "offline";
  const isSyncing = status.state === "syncing";
  const isSynced = status.state === "synced";

  return (
    <button
      type="button"
      data-tauri-drag-region="false"
      title={detail}
      aria-label={detail}
      disabled={isSyncing}
      onClick={() => {
        if (isError) onOpenSyncSettings();
        else onSyncNow();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onOpenSyncSettings();
      }}
      className={cn(
        "sn-icon-btn flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] font-medium transition-colors",
        isError && "text-red-400 hover:text-red-300",
        isOffline && "text-amber-400 hover:text-amber-300",
        isSyncing && "text-[var(--nuza-accent)] opacity-90",
        isSynced && "text-zinc-400 hover:text-zinc-200",
        !isError && !isOffline && !isSyncing && !isSynced && "text-zinc-400"
      )}
    >
      {isSyncing && <RefreshCw size={13} className="animate-spin shrink-0" />}
      {isError && <AlertCircle size={13} className="shrink-0" />}
      {isOffline && <CloudOff size={13} className="shrink-0" />}
      {isSynced && <CloudCheck size={13} className="shrink-0 text-emerald-400/85" />}
      {!isSyncing && !isError && !isOffline && !isSynced && <Cloud size={13} className="shrink-0" />}
      <span className="hidden md:inline max-w-[92px] truncate">{label}</span>
    </button>
  );
}

export default memo(SyncStatusBadge);
