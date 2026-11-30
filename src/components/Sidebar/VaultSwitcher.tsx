import { memo, useEffect, useRef, useState } from "react";
import { ChevronsUpDown, Cloud, FolderOpen, Pencil, X } from "lucide-react";
import { cn } from "cn";
import { Vault } from "@/lib/vaults";
import { useExitAnimation } from "@/hooks/useExitAnimation";
import InlineInput from "./InlineInput";

export interface VaultSwitcherProps {
  vaults: Vault[];
  /** The folder currently open, or null before one has been chosen. */
  currentPath: string | null;
  onSelect: (path: string) => Promise<boolean> | boolean;
  onOpenFolder?: () => void;
  onConnectRemote?: () => void;
  onRename: (path: string, name: string) => void;
  onForget: (path: string) => void;
}

/**
 * The vault the app is pointed at, and the way to point it somewhere else.
 *
 * It sits at the foot of the sidebar rather than in the header because it is
 * the thing you touch least: once a morning to pick up where you left off, and
 * otherwise never. A row is the vault's name and nothing else - the folder it
 * stands for is there on hover, for the rare moment two of them share a name.
 */
function VaultSwitcher({
  vaults,
  currentPath,
  onSelect,
  onOpenFolder,
  onConnectRemote,
  onRename,
  onForget,
}: VaultSwitcherProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** A vault that would not open, e.g. a folder that has since been moved. */
  const [missing, setMissing] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { isMounted, isClosing } = useExitAnimation(isOpen);

  const current = vaults.find((vault) => vault.path === currentPath);

  useEffect(() => {
    if (!isOpen) return;

    function onPointerDown(event: MouseEvent) {
      if (panel.current && !panel.current.contains(event.target as Node)) setIsOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setIsOpen(false);
    }

    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  function close() {
    setIsOpen(false);
    setRenaming(null);
    setMissing(null);
  }

  async function select(path: string) {
    if (path === currentPath) {
      close();
      return;
    }
    // The panel stays up if the folder has gone, so the row that failed can
    // say so and be removed without having to find it again.
    if (await onSelect(path)) close();
    else setMissing(path);
  }

  const action =
    "shrink-0 cursor-pointer rounded p-1 text-zinc-600 opacity-0 transition-colors focus:opacity-100 group-hover:opacity-100";

  return (
    <div ref={panel} className="relative shrink-0 border-t border-[var(--sn-border)] px-2 pb-2 pt-1.5">
      {isMounted && (
        <div
          className={cn(
            "sn-panel absolute bottom-full left-2 right-2 z-50 overflow-hidden",
            // On the way out it stops taking clicks: a row that is fading
            // away should not still be pressable.
            isClosing ? "animate-vault-out pointer-events-none" : "animate-vault-in"
          )}
        >
          {/* Capped at about seven rows: past that the list scrolls rather
              than growing up the side of the window. */}
          <div className="max-h-52 overflow-y-auto py-1">
            {vaults.length === 0 && <p className="px-2.5 py-1.5 text-xs text-zinc-500">No vaults yet.</p>}

            {vaults.map((vault) => (
              <div key={vault.path} className="group px-1">
                {renaming === vault.path ? (
                  <InlineInput
                    initialValue={vault.name}
                    onSubmit={(name) => {
                      onRename(vault.path, name);
                      setRenaming(null);
                    }}
                    onCancel={() => setRenaming(null)}
                    className="sn-input w-full px-1.5 py-1 text-sm"
                  />
                ) : (
                  <div className="flex items-center rounded-[4px] transition-colors hover:bg-[var(--sn-contrast-bg)]">
                    <button
                      onClick={() => void select(vault.path)}
                      title={vault.path}
                      className={cn(
                        "min-w-0 flex-1 cursor-pointer truncate px-2 py-1 text-left text-[13px]",
                        vault.path === currentPath ? "font-medium text-[var(--nuza-accent)]" : "text-zinc-300"
                      )}
                    >
                      {vault.name}
                    </button>

                    <button
                      onClick={() => setRenaming(vault.path)}
                      title="Rename in this list"
                      className={cn(action, "hover:text-white")}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      onClick={() => {
                        onForget(vault.path);
                        setMissing(null);
                      }}
                      title="Remove from this list"
                      className={cn(action, "mr-0.5 hover:text-[#cc2128]")}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {missing === vault.path && (
                  <p className="px-1.5 pb-1 text-[10px] text-red-400">
                    Could not open - the folder may have moved.
                  </p>
                )}
              </div>
            ))}
          </div>

          <button
            onClick={() => {
              close();
              onOpenFolder?.();
            }}
            className="flex w-full cursor-pointer items-center gap-2 border-t border-[var(--sn-border)] px-2.5 py-1.5 text-left text-[13px] text-zinc-300 transition-colors hover:bg-[var(--sn-contrast-bg)] hover:text-white"
          >
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--nuza-accent)]" />
            Open folder...
          </button>

          {onConnectRemote && (
            <button
              onClick={() => {
                close();
                onConnectRemote();
              }}
              className="flex w-full cursor-pointer items-center gap-2 border-t border-[var(--sn-border)] px-2.5 py-1.5 text-left text-[13px] text-zinc-300 transition-colors hover:bg-[var(--sn-contrast-bg)] hover:text-white"
            >
              <Cloud className="h-3.5 w-3.5 shrink-0 text-[var(--nuza-accent)]" />
              Connect remote / mobile vault...
            </button>
          )}
        </div>
      )}

      <button
        onClick={() => (isOpen ? close() : setIsOpen(true))}
        title={currentPath ?? "Choose a vault"}
        aria-expanded={isOpen}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2 rounded-[4px] border border-[var(--sn-border)] px-2.5 py-1.5 text-left transition-colors compact:py-1",
          isOpen
            ? "bg-[var(--sn-nav-selected)] shadow-2xs"
            : "bg-[var(--sn-nav-selected)]/65 hover:bg-[var(--sn-nav-selected)]"
        )}
      >
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-zinc-200">
          {current?.name ?? "Choose a vault"}
        </span>
        <ChevronsUpDown className="h-3 w-3 shrink-0 text-zinc-500" />
      </button>
    </div>
  );
}

export default memo(VaultSwitcher);
