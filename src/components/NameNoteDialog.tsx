import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { useExitAnimation } from "@/hooks/useExitAnimation";
import { nameProblem, withNoteExtension } from "@/lib/entryName";
import { noteKindOf } from "@/lib/fileIndex";

interface NameNoteDialogProps {
  /** The draft being saved, and the name offered for it; null when nothing is. */
  naming: { path: string; suggested: string } | null;
  onSave: (path: string, name: string) => void;
  onCancel: () => void;
}

/**
 * Asks what a new note is to be called the first time it is saved, offering
 * its heading. The `.md` is added when it is left off, as in New File.
 */
export default function NameNoteDialog({ naming, onSave, onCancel }: NameNoteDialogProps) {
  const { isMounted, isClosing } = useExitAnimation(!!naming);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // Held while it fades out, so the dialog still says what it was asking.
  const asking = useRef(naming);
  if (naming) asking.current = naming;

  useEffect(() => {
    if (!naming) return;
    setName(naming.suggested);
    setProblem(null);
  }, [naming]);

  if (!isMounted || !asking.current) return null;

  function submit() {
    if (!naming) return;
    const wanted = name.trim();
    const complaint = nameProblem(withNoteExtension(wanted, noteKindOf(naming.path)));
    if (complaint) {
      setProblem(complaint);
      return;
    }
    onSave(naming.path, wanted);
  }

  return (
    <div
      className={cn(
        "fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[18vh]",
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
          <h2 className="text-sm font-semibold text-white">Save note</h2>
          <p className="mt-0.5 text-xs text-zinc-500">What should this note be called?</p>
        </div>
        <div className="p-4">
          <input
            ref={input}
            // Mounted a render after the dialog is asked for, so it takes the
            // keyboard itself, with the name offered selected to type over.
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            value={name}
            aria-label="Note name"
            aria-invalid={problem ? true : undefined}
            placeholder="Untitled"
            onChange={(e) => {
              setName(e.target.value);
              if (problem) setProblem(null);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onCancel();
              }
            }}
            className="sn-input w-full px-2.5 py-1.5 text-sm"
          />
          <p className={cn("mt-1.5 min-h-4 text-xs", problem ? "text-red-400" : "text-zinc-500")}>
            {problem ?? (name.trim() ? withNoteExtension(name.trim(), noteKindOf(asking.current.path)) : "")}
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={onCancel} className="sn-btn-secondary">
              Cancel
            </button>
            <button type="button" onClick={submit} className="sn-btn-primary">
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
