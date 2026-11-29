import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { NotePreview } from "@/lib/noteScope";

const REFRESH_DELAY_MS = 220;

const EMPTY_PREVIEWS: ReadonlyMap<string, NotePreview> = new Map();

/**
 * Fetches note titles, body snippets, and modified/created timestamps from the
 * Rust vault index for the middle Column 2 Notes List Pane.
 */
export function useNotePreviews(
  rootPath: string | null,
  notePaths: string[],
  currentFile: string,
  dirtyCount: number
) {
  const notesKey = useMemo(() => notePaths.join("\n"), [notePaths]);
  const [loaded, setLoaded] = useState<{ rootPath: string; map: ReadonlyMap<string, NotePreview> } | null>(
    null
  );

  useEffect(() => {
    if (!rootPath) return;

    let active = true;
    const timer = setTimeout(() => {
      invoke<NotePreview[]>("list_note_previews")
        .then((items) => {
          if (!active) return;
          setLoaded({ rootPath, map: new Map(items.map((item) => [item.path, item])) });
        })
        .catch((error) => console.error("Couldn't read note previews:", error));
    }, REFRESH_DELAY_MS);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [rootPath, notesKey, currentFile, dirtyCount]);

  return rootPath && loaded?.rootPath === rootPath ? loaded.map : EMPTY_PREVIEWS;
}
