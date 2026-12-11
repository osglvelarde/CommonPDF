export type ActionId = string;

export interface ActionInfo {
  id: ActionId;
  label: string;
  group: "Navigate" | "Tag" | "Edit" | "Structure" | "Check" | "View" | "App";
  /** Panel-only actions are not forwarded from Acrobat's page view. */
  panelOnly?: boolean;
}

/** Tag shortcuts; any other standard type is reachable through the command palette. */
export const TAG_KEYS: Record<string, string> = {
  p: "P",
  "1": "H1",
  "2": "H2",
  "3": "H3",
  "4": "H4",
  "5": "H5",
  "6": "H6",
  f: "Figure",
  c: "Caption",
  l: "L",
  i: "LI",
  "shift+l": "Lbl",
  b: "LBody",
  t: "Table",
  r: "TR",
  d: "TD",
  "shift+d": "TH",
  s: "Span",
  "shift+s": "Sect",
  "0": "Div",
  q: "BlockQuote",
  n: "Note",
};

/** File and editing chords that must not become tag shortcuts. */
const RESERVED_CHORDS = new Set([
  "ctrl+s", "ctrl+shift+s", "ctrl+o", "ctrl+w", "ctrl+0", "ctrl+p", "ctrl+f",
  "ctrl+x", "ctrl+v", "ctrl+shift+v", "ctrl+z", "ctrl+y", "ctrl+shift+z", "ctrl+alt+t",
  "ctrl+=", "ctrl++", "ctrl+-",
]);

/**
 * Ctrl+key creates that tag as the parent of the selection.
 * Ctrl+Shift+key changes the selected tag to that type.
 * Keys that already include Shift (Lbl, TH, Sect) use Ctrl+Alt so they do not collide.
 * Save, Find, and Promote keep Ctrl+S, Ctrl+F, and Ctrl+P.
 */
function tagShortcutBindings(): Record<string, ActionId> {
  const out: Record<string, ActionId> = {};
  const put = (chord: string, action: ActionId) => {
    if (!RESERVED_CHORDS.has(chord)) out[chord] = action;
  };
  for (const [key, type] of Object.entries(TAG_KEYS)) {
    const shifted = key.startsWith("shift+");
    const base = shifted ? key.slice("shift+".length) : key;
    put(shifted ? `ctrl+alt+${base}` : `ctrl+${base}`, `wrap:${type}`);
    put(shifted ? `ctrl+alt+shift+${base}` : `ctrl+shift+${base}`, `convert:${type}`);
  }
  put("ctrl+7", "wrap:P");
  put("ctrl+shift+7", "convert:P");
  put("ctrl+alt+f", "wrap:Figure");
  return out;
}

export const DEFAULT_BINDINGS: Record<string, ActionId> = {
  "ctrl+x": "cut",
  "ctrl+v": "pasteInside",
  "ctrl+shift+v": "pasteAfter",
  j: "next",
  k: "prev",
  "shift+j": "extendNext",
  "shift+k": "extendPrev",
  u: "parent",
  e: "editAlt",
  enter: "editAlt",
  "shift+e": "editActual",
  g: "editLang",
  a: "artifact",
  "shift+a": "artifactPagination",
  w: "wrap",
  "shift+u": "unwrap",
  delete: "deleteTag",
  m: "merge",
  o: "readingOrder",
  "alt+e": "editExpansion",
  "ctrl+f": "search",
  "alt+1": "view:tags",
  "alt+2": "view:content",
  "alt+3": "view:document",
  "alt+4": "view:table",
  "alt+5": "view:report",
  "alt+6": "view:bulk",
  "alt+up": "moveUp",
  "alt+down": "moveDown",
  "alt+left": "moveOut",
  "alt+right": "moveIn",
  "alt+home": "moveBeginning",
  "alt+end": "moveEnd",
  ".": "repeat",
  x: "nextIssue",
  "shift+x": "prevIssue",
  "ctrl+z": "undo",
  "ctrl+y": "redo",
  "ctrl+shift+z": "redo",
  "/": "palette",
  "?": "help",
  f6: "focusPage",
  f5: "refresh",
  "ctrl+alt+t": "toggleTagMode",
  "ctrl+p": "promote",
  up: "rowUp",
  down: "rowDown",
  "shift+up": "extendRowUp",
  "shift+down": "extendRowDown",
  left: "collapse",
  right: "expand",
  home: "first",
  end: "last",
  space: "toggleExpand",
  ...tagShortcutBindings(),
};

const BASE_ACTIONS: ActionInfo[] = [
  { id: "next", label: "Next tag", group: "Navigate" },
  { id: "prev", label: "Previous tag", group: "Navigate" },
  { id: "extendNext", label: "Extend selection down", group: "Navigate" },
  { id: "extendPrev", label: "Extend selection up", group: "Navigate" },
  { id: "parent", label: "Go to parent tag", group: "Navigate" },
  { id: "rowUp", label: "Previous visible row", group: "Navigate", panelOnly: true },
  { id: "rowDown", label: "Next visible row", group: "Navigate", panelOnly: true },
  { id: "extendRowUp", label: "Extend selection to the previous row", group: "Navigate", panelOnly: true },
  { id: "extendRowDown", label: "Extend selection to the next row", group: "Navigate", panelOnly: true },
  { id: "collapse", label: "Collapse one level / go to parent", group: "Navigate", panelOnly: true },
  { id: "expand", label: "Expand one level / go to first child", group: "Navigate", panelOnly: true },
  { id: "toggleExpand", label: "Expand or collapse one level", group: "Navigate", panelOnly: true },
  { id: "first", label: "First tag", group: "Navigate", panelOnly: true },
  { id: "last", label: "Last tag", group: "Navigate", panelOnly: true },
  { id: "editAlt", label: "Edit alternate text", group: "Edit" },
  { id: "editActual", label: "Edit actual text", group: "Edit" },
  { id: "editLang", label: "Edit language", group: "Edit" },
  { id: "editTitle", label: "Edit title", group: "Edit" },
  { id: "editExpansion", label: "Edit expansion text (abbreviation)", group: "Edit" },
  { id: "artifact", label: "Mark tag content as artifact", group: "Edit" },
  { id: "artifactPagination", label: "Mark as artifact: header/footer (Pagination)", group: "Edit" },
  { id: "repeat", label: "Repeat last action on next tag", group: "Edit" },
  { id: "undo", label: "Undo", group: "Edit" },
  { id: "redo", label: "Redo", group: "Edit" },
  { id: "moveUp", label: "Move tag up", group: "Structure" },
  { id: "moveDown", label: "Move tag down", group: "Structure" },
  { id: "moveOut", label: "Move tag out of its parent", group: "Structure" },
  { id: "promote", label: "Move selection up one level", group: "Structure" },
  { id: "moveIn", label: "Move tag into previous sibling", group: "Structure" },
  { id: "moveBeginning", label: "Move tag to beginning", group: "Structure" },
  { id: "moveEnd", label: "Move tag to end", group: "Structure" },
  { id: "cut", label: "Cut selected tags", group: "Structure" },
  { id: "pasteInside", label: "Paste inside selected tag", group: "Structure" },
  { id: "pasteAfter", label: "Paste after selected tag", group: "Structure" },
  { id: "wrap", label: "Wrap selection in a new tag", group: "Structure" },
  { id: "unwrap", label: "Unwrap tag (keep its children)", group: "Structure" },
  { id: "deleteTag", label: "Delete tag (content becomes untagged)", group: "Structure" },
  { id: "merge", label: "Merge selected tags into the first", group: "Structure" },
  { id: "findEmptyTags", label: "Find empty tags", group: "Check" },
  { id: "expandAll", label: "Expand all tags", group: "Navigate" },
  { id: "collapseAll", label: "Collapse all tags", group: "Navigate" },
  { id: "expandBranch", label: "Expand selected branch", group: "Navigate" },
  { id: "collapseBranch", label: "Collapse selected branch", group: "Navigate" },
  { id: "moveContentUp", label: "Move content up", group: "Structure" },
  { id: "moveContentDown", label: "Move content down", group: "Structure" },
  { id: "moveContentBeginning", label: "Move content to beginning", group: "Structure" },
  { id: "moveContentEnd", label: "Move content to end", group: "Structure" },
  { id: "cutContent", label: "Cut selected content", group: "Structure" },
  { id: "pasteContentBefore", label: "Paste content before", group: "Structure" },
  { id: "pasteContentAfter", label: "Paste content after", group: "Structure" },
  { id: "pasteContentInside", label: "Paste content inside", group: "Structure" },
  { id: "locateOnPage", label: "Locate content on the page", group: "Navigate" },
  { id: "selectParent", label: "Select parent tag", group: "Navigate" },
  { id: "copyText", label: "Copy selected text", group: "Edit" },
  { id: "clearSelection", label: "Clear selection", group: "Navigate" },
  { id: "showProperties", label: "Show properties", group: "View" },
  { id: "moveToTag", label: "Move content to tag", group: "Structure" },
  { id: "untagArtifact", label: "Return artifact to untagged content", group: "Edit" },
  { id: "addBookmark", label: "Create bookmark from selection", group: "Edit" },
  { id: "isolateForm", label: "Isolate current Form occurrence", group: "Edit" },
  { id: "removeEmptyTags", label: "Remove selected empty tags", group: "Structure" },
  { id: "pasteBefore", label: "Paste before selected tag", group: "Structure" },
  { id: "cancelCut", label: "Cancel pending cut", group: "Structure" },
  { id: "readingOrder", label: "Reading-order numbers for the current page", group: "Check" },
  { id: "fullCheck", label: "Run full check", group: "Check" },
  { id: "saveReport", label: "Save accessibility report (HTML)", group: "Check" },
  { id: "search", label: "Find tags", group: "Navigate", panelOnly: true },
  { id: "view:tags", label: "Tags view", group: "View" },
  { id: "view:content", label: "Untagged content view", group: "View" },
  { id: "view:document", label: "Document settings view", group: "View" },
  { id: "view:table", label: "Table editor", group: "View" },
  { id: "view:report", label: "Checker and report view", group: "View" },
  { id: "view:bulk", label: "Bulk fixes, batch and settings view", group: "View" },
  { id: "cheatSheet", label: "Print keyboard cheat sheet", group: "App" },
  { id: "nextIssue", label: "Next issue", group: "Check" },
  { id: "prevIssue", label: "Previous issue", group: "Check" },
  { id: "palette", label: "Command palette", group: "App" },
  { id: "help", label: "Keyboard shortcuts", group: "App" },
  { id: "focusPage", label: "Switch focus to the page", group: "App" },
  { id: "refresh", label: "Reload tag tree", group: "App" },
  { id: "toggleTagMode", label: "Tag Mode on/off", group: "App" },
];

export function actionInfo(id: ActionId): ActionInfo | undefined {
  if (id.startsWith("tag:")) return { id, label: `Tag as ${id.slice(4)}`, group: "Tag" };
  if (id.startsWith("wrap:")) return { id, label: `Create ${id.slice(5)} on top of the selection`, group: "Tag" };
  if (id.startsWith("convert:")) return { id, label: `Convert to ${id.slice(8)}`, group: "Tag" };
  if (id.startsWith("child:")) return { id, label: `Create child ${id.slice(6)}`, group: "Tag" };
  if (id.startsWith("sibling:")) return { id, label: `Create sibling ${id.slice(8)}`, group: "Tag" };
  if (id.startsWith("artifactTag:")) return { id, label: `Create ${id.slice(12)} from artifact`, group: "Tag" };
  return BASE_ACTIONS.find((a) => a.id === id);
}

export function allActions(tagTypes: readonly string[]): ActionInfo[] {
  return [...BASE_ACTIONS, ...tagTypes.flatMap((t) => [actionInfo(`tag:${t}`)!, actionInfo(`wrap:${t}`)!, actionInfo(`convert:${t}`)!])];
}

export interface Keymap {
  bindings: Record<string, ActionId>;
}

/**
 * keymap.json format: {"bindings": {"h": "tag:H1", "1": null}} — a null value
 * removes a default binding.
 */
export function mergeKeymap(override: unknown): Keymap {
  const bindings: Record<string, ActionId> = { ...DEFAULT_BINDINGS };
  const o = override as { bindings?: Record<string, ActionId | null> } | null;
  if (o && typeof o === "object" && o.bindings && typeof o.bindings === "object") {
    for (const [chord, action] of Object.entries(o.bindings)) {
      const c = normalizeChord(chord);
      if (action === null) delete bindings[c];
      else if (typeof action === "string") bindings[c] = action;
    }
  }
  return { bindings };
}

export function normalizeChord(chord: string): string {
  const parts = chord.toLowerCase().split("+").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return "";
  const key = parts[parts.length - 1] === "" ? "+" : parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1));
  let out = "";
  if (mods.has("ctrl") || mods.has("control")) out += "ctrl+";
  if (mods.has("alt")) out += "alt+";
  if (mods.has("shift")) out += "shift+";
  return out + key;
}

const NAMED: Record<string, string> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Escape: "escape",
  Enter: "enter",
  Tab: "tab",
  " ": "space",
  Backspace: "backspace",
  Delete: "delete",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
};

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey?: boolean;
}

/**
 * Same normalization as the plug-in's page-view handler: letters are
 * lower-case with an explicit shift+, punctuation is the produced character
 * (so "?" works on any keyboard layout), and AltGr (Ctrl+Alt) is ignored for
 * punctuation.
 */
export function chordFromEvent(e: KeyLike): string {
  let ctrl = e.ctrlKey || !!e.metaKey;
  let alt = e.altKey;
  let shift = e.shiftKey;
  let base: string;
  if (NAMED[e.key]) base = NAMED[e.key];
  else if (/^F\d{1,2}$/.test(e.key)) base = e.key.toLowerCase();
  else if (e.key.length === 1) {
    const ch = e.key;
    if (ctrl && e.code?.startsWith("Digit") && /^Digit\d$/.test(e.code)) base = e.code.slice(5);
    else if (/[a-z]/i.test(ch)) base = ch.toLowerCase();
    else if (/[0-9]/.test(ch)) {
      base = ch;
      if (!ctrl) shift = false;
    } else {
      if (ctrl && alt) {
        ctrl = false;
        alt = false;
      }
      shift = false;
      base = ch;
    }
    // Ctrl+letter on some layouts reports the letter in e.code only.
    if (ctrl && e.code?.startsWith("Key") && !/[a-z]/i.test(ch)) base = e.code.slice(3).toLowerCase();
  } else {
    return "";
  }
  let out = "";
  if (ctrl) out += "ctrl+";
  if (alt) out += "alt+";
  if (shift) out += "shift+";
  return out + base;
}

export function describeChord(chord: string): string {
  return chord
    .split("+")
    .map((p) => (p.length === 1 ? p.toUpperCase() : p === "ctrl" ? "Ctrl" : p === "alt" ? "Alt" : p === "shift" ? "Shift" : p[0].toUpperCase() + p.slice(1)))
    .join("+");
}

/** Chords the plug-in should intercept on the page view while Tag Mode is on. */
export function pageChords(km: Keymap): string[] {
  return Object.entries(km.bindings)
    .filter(([, action]) => !actionInfo(action)?.panelOnly)
    .map(([chord]) => chord);
}

export function chordsFor(km: Keymap, action: ActionId): string[] {
  return Object.entries(km.bindings)
    .filter(([, a]) => a === action)
    .map(([c]) => c);
}
