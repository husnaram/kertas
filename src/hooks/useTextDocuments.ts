import { useCallback, useRef, useState } from "react";

interface TextDocEntry {
  content: string;
  revision: number;
}

/**
 * Lightweight document store for non-Markdown note types (Spreadsheets and Typst
 * documents) that render in dedicated React/CodeMirror panes instead of sharing
 * the Markdown editor container.
 */
export function useTextDocuments() {
  const docsRef = useRef(new Map<string, TextDocEntry>());
  const [contents, setContents] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [dirtyPaths, setDirtyPaths] = useState<ReadonlySet<string>>(() => new Set());

  const syncContentsState = useCallback(() => {
    const next = new Map<string, string>();
    for (const [path, entry] of docsRef.current) {
      next.set(path, entry.content);
    }
    setContents(next);
  }, []);

  const isOpen = useCallback((path: string) => docsRef.current.has(path), []);

  const read = useCallback((path: string) => docsRef.current.get(path)?.content ?? "", []);

  const revision = useCallback((path: string) => docsRef.current.get(path)?.revision ?? 0, []);

  const open = useCallback(
    (path: string, content: string) => {
      if (!docsRef.current.has(path)) {
        docsRef.current.set(path, { content, revision: 0 });
        syncContentsState();
      }
    },
    [syncContentsState]
  );

  const replace = useCallback(
    (path: string, content: string) => {
      const prev = docsRef.current.get(path);
      docsRef.current.set(path, { content, revision: (prev?.revision ?? 0) + 1 });
      syncContentsState();
    },
    [syncContentsState]
  );

  const update = useCallback(
    (path: string, content: string) => {
      const prev = docsRef.current.get(path);
      if (prev && prev.content === content) return;
      docsRef.current.set(path, { content, revision: (prev?.revision ?? 0) + 1 });
      syncContentsState();
      setDirtyPaths((paths) => (paths.has(path) ? paths : new Set(paths).add(path)));
    },
    [syncContentsState]
  );

  const markSaved = useCallback((path: string) => {
    setDirtyPaths((paths) => {
      if (!paths.has(path)) return paths;
      const next = new Set(paths);
      next.delete(path);
      return next;
    });
  }, []);

  const forget = useCallback(
    (keep: (path: string) => boolean) => {
      let changed = false;
      for (const path of Array.from(docsRef.current.keys())) {
        if (!keep(path)) {
          docsRef.current.delete(path);
          changed = true;
        }
      }
      if (changed) syncContentsState();
      setDirtyPaths((paths) => {
        const next = new Set(Array.from(paths).filter(keep));
        return next.size === paths.size ? paths : next;
      });
    },
    [syncContentsState]
  );

  const rewrite = useCallback(
    (mapPath: (path: string) => string) => {
      let changed = false;
      const nextMap = new Map<string, TextDocEntry>();
      for (const [path, entry] of docsRef.current) {
        const mapped = mapPath(path);
        if (mapped !== path) changed = true;
        nextMap.set(mapped, entry);
      }
      if (changed) {
        docsRef.current = nextMap;
        syncContentsState();
      }
      setDirtyPaths((paths) => {
        const next = new Set(Array.from(paths, mapPath));
        return next;
      });
    },
    [syncContentsState]
  );

  return {
    contents,
    dirtyPaths,
    isOpen,
    read,
    revision,
    open,
    replace,
    update,
    markSaved,
    forget,
    rewrite,
  };
}
