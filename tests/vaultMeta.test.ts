import { describe, expect, test } from "bun:test";
import { mergeWordLists } from "../src/lib/userDictionary";

describe("mergeWordLists", () => {
  test("trims blanks and deduplicates case-insensitively while preserving order", () => {
    expect(
      mergeWordLists(["Antigravity", "  Kertas  ", ""], ["kertas", "Nuza", "  ", "ANTIGRAVITY"])
    ).toEqual(["Antigravity", "Kertas", "Nuza"]);
  });
});
