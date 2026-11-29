import { fileNameOf } from "@/lib/media";

interface RecoveredEditsProps {
  /** The note being asked about, or null when there is nothing to ask. */
  path: string | null;
  /** Put the kept edits back in the tab. */
  onRestore: () => void;
  /** Throw them away and keep what was read from disk. */
  onDiscard: () => void;
}

/**
 * Edits that outlived the window they were typed in.
 *
 * This note changed on disk while it had unsaved edits, the bar asking which
 * copy to keep was never answered, and the app was closed. The edits were kept
 * outside the vault rather than lost with the window - nothing was written
 * over anything - and this is the question finally being put again, at the
 * first moment there is somewhere to put it.
 *
 * Deliberately not the same colour as the conflict bar. That one is a warning
 * about something that happened a moment ago; this one is an offer about
 * something that happened a session ago, and reading as an alarm would be
 * wrong for work that is not in any danger.
 */
export default function RecoveredEdits({ path, onRestore, onDiscard }: RecoveredEditsProps) {
  if (!path) return null;

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--sn-border)] bg-[var(--sn-contrast-bg)] px-4 py-2">
      <p className="min-w-0 flex-1 text-[13px] text-zinc-200">
        Unsaved edits to <span className="font-semibold text-white">"{fileNameOf(path)}"</span> were kept when
        the app last closed. This is what is on disk now.
      </p>
      <div className="flex shrink-0 gap-2">
        <button type="button" onClick={onDiscard} className="sn-btn-secondary py-1 text-xs">
          Discard them
        </button>
        <button type="button" onClick={onRestore} className="sn-btn-primary py-1 text-xs">
          Restore them
        </button>
      </div>
    </div>
  );
}
