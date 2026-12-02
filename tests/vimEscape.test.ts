import { beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import * as vimMod from "@replit/codemirror-vim";
import { KEYMAP_ACTIONS } from "../src/lib/keymaps";
import { ownedHere, VIM_OWNED_KEYS } from "../src/hooks/useKeymaps";
import { applyVimInsertEscape, isVimEscapeMode } from "../src/hooks/useVimMode";

let win: Window;

beforeAll(() => {
  win = new Window();
  Object.assign(globalThis, {
    window: win,
    Window: win.Window,
    document: win.document,
    Element: win.Element,
    Node: win.Node,
    MutationObserver: win.MutationObserver,
    KeyboardEvent: win.KeyboardEvent,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(cb, 0),
  });
});

function press(target: Element, mods: { ctrl?: boolean; meta?: boolean }): KeyboardEvent {
  return {
    target,
    key: "[",
    code: "BracketLeft",
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    altKey: false,
    shiftKey: false,
    getModifierState: () => false,
  } as unknown as KeyboardEvent;
}

function editor(owning: boolean) {
  const host = document.createElement("div");
  if (owning) host.setAttribute("data-own-keys", VIM_OWNED_KEYS);
  const content = document.createElement("div");
  host.append(content);
  document.body.append(host);
  return content;
}

describe("Control and [ with Vim on", () => {
  test("Go Back is bound to the chord Vim reads as Escape off macOS", () => {
    const goBack = KEYMAP_ACTIONS.find((action) => action.id === "go-back");
    expect(goBack?.defaultBinding).toBe("mod+[");
  });

  test("the editor keeps it, so Vim sees it and leaves insert mode", () => {
    expect(ownedHere(press(editor(true), { ctrl: true }))).toBe(true);
  });

  test("with Vim off the window still has it, for Go Back", () => {
    expect(ownedHere(press(editor(false), { ctrl: true }))).toBe(false);
  });

  test("Command and [ is never the editor's: on a Mac it is still Go Back", () => {
    expect(ownedHere(press(editor(true), { meta: true }))).toBe(false);
  });
});

function createVimEditor(initialDoc = "hello") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView({
    state: EditorState.create({ doc: initialDoc, extensions: [vimMod.vim()] }),
    parent: host,
  });
  const cm = vimMod.getCM(view)!;
  const typeChar = (ch: string) => {
    const ev = new win.KeyboardEvent("keydown", {
      key: ch,
      bubbles: true,
      cancelable: true,
    }) as unknown as KeyboardEvent;
    const shouldInsert = view.contentDOM.dispatchEvent(ev);
    if (shouldInsert) {
      const pos = view.state.selection.main.head;
      view.dispatch({
        changes: { from: pos, to: pos, insert: ch },
        selection: { anchor: pos + ch.length },
        userEvent: "input.type",
      });
    }
  };
  return { view, cm, typeChar };
}

describe("Vim insert mode jk/kj escape option", () => {
  test("validates stored VimEscapeMode values", () => {
    expect(isVimEscapeMode("none")).toBe(true);
    expect(isVimEscapeMode("jk")).toBe(true);
    expect(isVimEscapeMode("kj")).toBe(true);
    expect(isVimEscapeMode("both")).toBe(true);
    expect(isVimEscapeMode("invalid")).toBe(false);
  });

  test("supports jk, kj, both, and unmapping cleanly without breaking regular typing", () => {
    const { view, cm, typeChar } = createVimEditor("hello");

    applyVimInsertEscape(vimMod, "jk");
    vimMod.Vim.handleKey(cm, "i", "user");
    expect(cm.state.vim.insertMode).toBe(true);
    typeChar("j");
    typeChar("k");
    expect(cm.state.vim.insertMode).toBe(false);
    expect(view.state.doc.toString()).toBe("hello");

    // In `jk`-only mode, typing `k`, `j`, `u` completes literal text `kju` without escaping.
    vimMod.Vim.handleKey(cm, "i", "user");
    typeChar("k");
    typeChar("j");
    typeChar("u");
    expect(cm.state.vim.insertMode).toBe(true);
    expect(view.state.doc.toString()).toBe("kjuhello");

    // Switching to `both` enables `jk` and `kj` while leaving `ja` untouched.
    applyVimInsertEscape(vimMod, "both");
    typeChar("k");
    typeChar("j");
    expect(cm.state.vim.insertMode).toBe(false);
    expect(view.state.doc.toString()).toBe("kjuhello");

    vimMod.Vim.handleKey(cm, "i", "user");
    typeChar("j");
    typeChar("a");
    expect(cm.state.vim.insertMode).toBe(true);
    expect(view.state.doc.toString()).toContain("ja");

    // `none` unmaps both sequences cleanly.
    applyVimInsertEscape(vimMod, "none");
    typeChar("j");
    typeChar("k");
    expect(cm.state.vim.insertMode).toBe(true);
    expect(view.state.doc.toString()).toContain("jk");
  });
});
