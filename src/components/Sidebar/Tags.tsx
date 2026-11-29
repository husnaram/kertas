import { useState } from "react";
import { TagIndex, firstUseInEachNote } from "@/lib/tagIndex";
import { fileNameOf } from "@/lib/media";
import { FileIcon } from "@/lib/utils";

interface TagsProps {
  index: TagIndex;
  onOpen: (path: string, line: number) => void;
  selectedTag?: string | null;
  onSelectTag?: (tag: string) => void;
}

/**
 * Every `#tag` in the vault: each a row with the number of notes it is in.
 * When `onSelectTag` is wired (3-column layout), clicking selects the tag to
 * populate Column 2; otherwise it expands the notes inline.
 */
export default function Tags({ index, onOpen, selectedTag = null, onSelectTag }: TagsProps) {
  // Fallback expanded state when used outside Column 2 filtering.
  const [chosen, setChosen] = useState<string | null>(null);

  return (
    <>
      {index.tags.length === 0 ? (
        <p className="px-2 py-1 text-xs text-zinc-600">No tags yet. Write #something in a note.</p>
      ) : (
        <ul>
          {index.tags.map((tag) => {
            const active = selectedTag === tag.name;
            const open = !onSelectTag && chosen === tag.name;
            return (
              <li key={tag.name}>
                <button
                  type="button"
                  onClick={() => {
                    if (onSelectTag) onSelectTag(tag.name);
                    else setChosen(open ? null : tag.name);
                  }}
                  aria-current={active ? "true" : undefined}
                  aria-expanded={onSelectTag ? undefined : open}
                  className={`flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors compact:py-1 ${
                    active
                      ? "bg-[var(--sn-nav-selected)] font-medium text-white shadow-2xs"
                      : "text-zinc-300 hover:bg-[var(--sn-nav-selected)]/60 hover:text-white"
                  }`}
                >
                  <span className="truncate">
                    <span className="text-[var(--nuza-accent)]">#</span>
                    {tag.name}
                  </span>
                  <span className="ml-auto shrink-0 pl-2 text-[11px] font-medium tabular-nums text-zinc-500">
                    {tag.notes}
                  </span>
                </button>

                {open && (
                  <ul className="animate-fade-in ml-3.5 border-l border-zinc-800 pl-1 pb-0.5">
                    {firstUseInEachNote(tag).map((use) => (
                      <li key={use.from}>
                        <button
                          type="button"
                          onClick={() => onOpen(use.from, use.line)}
                          title={`${use.from}:${use.line}`}
                          className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-0.5 text-left text-xs text-zinc-500 transition-colors hover:bg-zinc-800/50 hover:text-zinc-200"
                        >
                          <FileIcon name={fileNameOf(use.from)} />
                          <span className="truncate">{fileNameOf(use.from)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
