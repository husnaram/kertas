import { useEffect, useRef } from "react";
import { cn } from "cn";
import { useExitAnimation } from "@/hooks/useExitAnimation";
import { trashName } from "@/lib/platform";

interface ConfirmDeleteModalProps {
  /** What is being deleted, or null when nothing is. */
  target: { name: string; isDirectory: boolean; count?: number } | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDeleteModal({ target, onConfirm, onCancel }: ConfirmDeleteModalProps) {
  const { isMounted, isClosing } = useExitAnimation(!!target);

  // The target is cleared the moment the dialog starts closing, but the dialog
  // still has to say what it was asking about while it fades out - so hold on
  // to the last thing we were given.
  const asking = useRef(target);
  if (target) asking.current = target;

  useEffect(() => {
    // Only while it is really open: a stray Enter during the fade out would
    // otherwise delete something the dialog has already been dismissed for.
    if (!target) return;

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onCancel();
      if (e.key === "Enter") onConfirm();
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, onCancel, onConfirm]);

  if (!isMounted || !asking.current) return null;

  const { name, isDirectory, count = 1 } = asking.current;

  return (
    <div
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4",
        isClosing ? "animate-fade-out" : "animate-fade-in"
      )}
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "sn-panel w-[380px] max-w-full overflow-hidden",
          isClosing ? "animate-panel-out" : "animate-panel-in"
        )}
      >
        <div className="border-b border-[var(--sn-border)] bg-[var(--sn-contrast-bg)] px-4 py-3">
          <h2 className="text-sm font-semibold text-white">
            {count > 1 ? `Delete ${count} items` : `Delete ${isDirectory ? "folder" : "file"}`}
          </h2>
        </div>
        <div className="p-4">
          <p className="text-sm text-zinc-400">
            {count > 1 ? (
              <>Are you sure you want to delete these {count} items?</>
            ) : (
              <>
                Are you sure you want to delete <span className="font-medium text-white">"{name}"</span>?
              </>
            )}
            {isDirectory &&
              (count > 1 ? " Everything in the folders goes too." : " Everything in it goes too.")}{" "}
            It moves to the {trashName()}, where you can get {count > 1 ? "them" : "it"} back.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={onCancel} className="sn-btn-secondary">
              Cancel
            </button>
            <button type="button" onClick={onConfirm} className="sn-btn-danger">
              Delete
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
