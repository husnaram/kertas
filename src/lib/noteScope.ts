import { NOTE_PATTERN, NoteKind, noteKindOf } from "./fileIndex";
import { MEDIA_FOLDER, fileNameOf, relativePath } from "./media";
import { parentOf } from "./fileTree";
import { openerFor } from "./openers";
import { samePath } from "./path";
import { FileEntry } from "./types";

export type NavScope =
  | { kind: "all" }
  | { kind: "pinned" }
  | { kind: "untagged" }
  | { kind: "attachments" }
  | { kind: "trash" }
  | { kind: "folder"; path: string }
  | { kind: "tag"; tag: string };

const PDF_PATTERN = /\.pdf$/i;

/** Files belonging to the Attachments view: images, photos, and any non-Markdown, non-PDF file. */
export function isVaultAttachment(name: string) {
  return !NOTE_PATTERN.test(name) && !PDF_PATTERN.test(name);
}

export type NoteListSort = "modified" | "created" | "title" | "name";

export interface NotePreview {
  path: string;
  title?: string;
  snippet: string;
  modified?: number;
  created?: number;
}

export interface ListEntryItem {
  kind: "note" | "attachment";
  noteKind: NoteKind;
  path: string;
  name: string;
  title: string;
  snippet: string;
  modified?: number;
  created?: number;
  pinned: boolean;
  folderLabel: string;
}

/** Whether `folderPath` points to the vault's root `attachments/` directory. */
export function isAttachmentsFolder(folderPath: string, rootPath: string | null) {
  if (!rootPath) return false;
  return (
    samePath(relativePath(rootPath, folderPath), MEDIA_FOLDER) ||
    fileNameOf(folderPath).toLowerCase() === MEDIA_FOLDER
  );
}

/** Strips `.md` suffix cleanly from a note filename. */
export function stripNoteExt(name: string) {
  return name.replace(NOTE_PATTERN, "");
}

/**
 * Produces the Middle Column (`NotesListPane`) items for the active Column 1
 * scope (`All Notes`, `Pinned`, `#tag`, or `folder`), combining backend note
 * previews with vault file entries, search/regex matches, and sorting.
 */
export function buildListItems(params: {
  scope: NavScope;
  rootPath: string | null;
  files: readonly FileEntry[];
  trashFiles?: readonly FileEntry[];
  previews: ReadonlyMap<string, NotePreview>;
  pinned: readonly string[];
  tagPaths?: ReadonlySet<string>;
  taggedPaths?: ReadonlySet<string>;
  query: string;
  matchedContentPaths?: ReadonlySet<string> | null;
  sort: NoteListSort;
  reversed: boolean;
  useNoteTitles?: boolean;
}): ListEntryItem[] {
  const {
    scope,
    rootPath,
    files,
    trashFiles = [],
    previews,
    pinned,
    tagPaths,
    taggedPaths,
    query,
    matchedContentPaths,
    sort,
    reversed,
    useNoteTitles = false,
  } = params;
  if (!rootPath) return [];

  const pinnedSet = new Set(pinned.map((p) => p.toLowerCase()));
  const normalizedQuery = query.trim().toLowerCase();
  const sourceFiles = scope.kind === "trash" ? trashFiles : files;

  const inScope = (entry: FileEntry) => {
    const isNote = NOTE_PATTERN.test(entry.name);
    if (scope.kind === "all") return isNote;
    if (scope.kind === "pinned") return isNote && pinnedSet.has(entry.path.toLowerCase());
    if (scope.kind === "untagged") return isNote && !(taggedPaths?.has(entry.path) ?? false);
    if (scope.kind === "attachments") return isVaultAttachment(entry.name);
    if (scope.kind === "trash") return true;
    if (scope.kind === "tag") return isNote && (tagPaths?.has(entry.path) ?? false);
    // Folder scope lists direct items inside the selected folder (both notes and attachments).
    return samePath(parentOf(entry.path), scope.path);
  };

  const items: ListEntryItem[] = [];
  for (const entry of sourceFiles) {
    if (entry.isDirectory || !inScope(entry)) continue;

    const isNote = NOTE_PATTERN.test(entry.name);
    if (scope.kind !== "folder" && scope.kind !== "attachments" && scope.kind !== "trash" && !isNote) {
      continue;
    }

    const preview = isNote ? previews.get(entry.path) : undefined;
    const title = isNote
      ? (useNoteTitles ? preview?.title : undefined) || stripNoteExt(entry.name)
      : entry.name;
    const snippet = isNote
      ? preview?.snippet || ""
      : openerFor(entry.path) === "pdf"
        ? "PDF document"
        : openerFor(entry.path) === "image"
          ? "Image attachment"
          : "Attachment";

    const parent = parentOf(entry.path);
    const relFolder = relativePath(rootPath, parent);
    const cleanedRel = scope.kind === "trash" ? relFolder.replace(/^\.trash(?:[/\\]|$)/, "") : relFolder;
    const folderLabel = cleanedRel === "." || cleanedRel === "" ? "" : cleanedRel;

    if (normalizedQuery) {
      if (matchedContentPaths) {
        const nameHit =
          title.toLowerCase().includes(normalizedQuery) || entry.name.toLowerCase().includes(normalizedQuery);
        if (!nameHit && !matchedContentPaths.has(entry.path)) continue;
      } else {
        const hay = `${title}\n${entry.name}\n${snippet}\n${folderLabel}`.toLowerCase();
        if (!hay.includes(normalizedQuery)) continue;
      }
    }

    items.push({
      kind: isNote ? "note" : "attachment",
      noteKind: noteKindOf(entry.name),
      path: entry.path,
      name: entry.name,
      title,
      snippet,
      modified: preview?.modified ?? entry.modified,
      created: preview?.created ?? entry.created,
      pinned: pinnedSet.has(entry.path.toLowerCase()),
      folderLabel,
    });
  }

  const dir = reversed ? -1 : 1;
  items.sort((a, b) => {
    // Keep pinned notes slightly prioritized when viewing "All Notes" unless sorted explicitly reversed?
    // Sorting cleanly by user's selected sort criterion (pinned filter has its own dedicated view too).
    if (sort === "modified" || sort === "created") {
      const aTime = (sort === "created" ? a.created : a.modified) ?? 0;
      const bTime = (sort === "created" ? b.created : b.modified) ?? 0;
      if (aTime !== bTime) {
        // Default ("newest first") puts larger timestamp earlier when !reversed.
        return (bTime - aTime) * dir;
      }
    }
    const left = (sort === "title" ? a.title : a.name).toLowerCase();
    const right = (sort === "title" ? b.title : b.name).toLowerCase();
    if (left < right) return -1 * dir;
    if (left > right) return 1 * dir;
    return 0;
  });

  return items;
}
