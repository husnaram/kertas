import { useEffect, useRef } from "react";
import { Check } from "lucide-react";

export interface ContextMenuItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
  /** For a choice among several: the one in force carries a tick. */
  checked?: boolean;
  /** A line above it, setting it and what follows apart from what came before. */
  divided?: boolean;
}

export default function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handlePointerDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  if (items.length === 0) return null;

  // Clamped at both ends: a tall menu in a short window was placed at a
  // negative offset and ran off the top of the screen.
  const left = Math.max(8, Math.min(x, window.innerWidth - 180));
  const top = Math.max(8, Math.min(y, window.innerHeight - items.length * 32 - 16));

  return (
    <div ref={ref} style={{ top, left }} className="animate-menu-in sn-panel fixed z-50 min-w-[168px] py-1">
      {items.map((item) => (
        <button
          key={item.label}
          onClick={() => {
            item.onClick();
            onClose();
          }}
          className={`block w-full cursor-pointer px-3 py-1.5 text-left text-[13px] transition-colors hover:bg-[var(--sn-contrast-bg)] ${
            item.danger ? "text-[#cc2128] hover:text-[#e03138]" : "text-zinc-200 hover:text-white"
          } ${item.divided ? "mt-1 border-t border-[var(--sn-border)] pt-2" : ""}`}
        >
          {item.checked === undefined ? (
            item.label
          ) : (
            <span className="flex items-center gap-2">
              <Check
                className={`h-3.5 w-3.5 shrink-0 text-[var(--nuza-accent)] ${item.checked ? "" : "invisible"}`}
              />
              {item.label}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
