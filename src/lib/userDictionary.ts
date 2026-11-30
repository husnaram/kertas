/**
 * The words the writer has told the spell checker to accept, kept in
 * localStorage so they outlive the app and synced per vault via
 * `<vault>/.kertas/dictionary.json`.
 */

import { invoke, isTauri } from "@tauri-apps/api/core";

export const USER_WORDS_KEY = "spellcheckWords";
const USER_WORDS_CHANGED_EVENT = "nuza:user-words-changed";

/** Merges word lists with case-insensitive deduplication preserving order. */
export function mergeWordLists(existing: string[], incoming: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...existing, ...incoming]) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(trimmed);
    }
  }
  return out;
}

export function readUserWords(): string[] {
  try {
    const saved = localStorage.getItem(USER_WORDS_KEY);
    const parsed: unknown = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed.filter((word): word is string => typeof word === "string") : [];
  } catch {
    return [];
  }
}

export function writeUserWords(words: string[]): void {
  try {
    localStorage.setItem(USER_WORDS_KEY, JSON.stringify(mergeWordLists(words, [])));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(USER_WORDS_CHANGED_EVENT));
    }
  } catch (error) {
    console.error("Failed to store the personal dictionary:", error);
  }
}

/** Adds `word` to the list, once; true when it was new. */
export function addUserWord(word: string) {
  const words = readUserWords();
  if (words.some((known) => known.toLowerCase() === word.toLowerCase())) return false;

  try {
    localStorage.setItem(USER_WORDS_KEY, JSON.stringify([...words, word]));
  } catch (error) {
    console.error("Failed to store the personal dictionary:", error);
  }
  if (isTauri()) {
    void invoke<string[]>("add_vault_dictionary_word", { word }).catch(() => {});
  }
  return true;
}

/**
 * Merges local dictionary words with `<vault>/.kertas/dictionary.json` on the
 * active vault and refreshes in-window spellcheckers if new words arrived.
 */
export async function hydrateVaultDictionary(): Promise<string[]> {
  const local = readUserWords();
  if (!isTauri()) return local;
  try {
    const merged = await invoke<string[]>("merge_vault_dictionary", { words: local });
    const next = mergeWordLists(local, merged);
    if (next.length !== local.length || next.some((w, i) => w !== local[i])) {
      writeUserWords(next);
    }
    return next;
  } catch {
    return local;
  }
}

/** Calls `listener` when another window adds a word or vault sync updates it. Returns the way to stop. */
export function onUserWordsChanged(listener: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.storageArea === localStorage && event.key === USER_WORDS_KEY) listener();
  }
  function onLocalUpdate() {
    listener();
  }
  window.addEventListener("storage", onStorage);
  window.addEventListener(USER_WORDS_CHANGED_EVENT, onLocalUpdate);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(USER_WORDS_CHANGED_EVENT, onLocalUpdate);
  };
}
