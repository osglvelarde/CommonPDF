import { isStandard, STANDARD_TYPES } from "./model";

/**
 * Commands from the CommonLook reference that CommonPDF does not implement, so the
 * ribbon omits them: Sticky Button, Individual Parents, Recall, pagination structure
 * generator, ReversedChars, generate Table/List/TOC from a selection, selection
 * filters, physical/logical order, text direction, text-selection modes, highlight
 * color, license management, Find and Replace, and Untagged Destinations.
 * Artifact Pagination (Shift+A) is a different operation and is not shown in their place.
 */

/** Roles that have their own ribbon button, so they are not repeated in Standard tags. */
export const BUTTON_TYPES = new Set([
  "P", "H", "H1", "H2", "H3", "H4", "H5", "H6",
  "Figure", "Caption",
  "Table", "TR", "TH", "TD",
  "L", "LI", "Lbl", "LBody",
  "Span", "Link", "Form", "Note", "TOC", "TOCI", "Reference",
]);

export interface RibbonContext {
  open: boolean;
  tagged: boolean;
  view: string;
  selectionCount: number;
  /** Untagged content items currently targeted, and only while the Content view is active. */
  contentPaths: number;
}

export const RIBBON_TABS = ["insert", "convert", "settings", "windows"] as const;
export type RibbonTab = (typeof RIBBON_TABS)[number];

export const TAB_LABEL: Record<RibbonTab, string> = {
  insert: "Insert Tag",
  convert: "Convert Tag",
  settings: "Settings",
  windows: "Windows",
};

export function standardMenuTypes(): string[] {
  return STANDARD_TYPES.filter((t) => !BUTTON_TYPES.has(t));
}

/** Custom roles the model can assign: role-map keys and custom types already in the tree. */
export function roleMapMenuTypes(roleMap: Record<string, string> | undefined, used: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const key of Object.keys(roleMap ?? {})) if (!isStandard(key)) out.add(key);
  for (const type of used) if (!isStandard(type)) out.add(type);
  return [...out].sort();
}

export function insertReason(c: RibbonContext): string | null {
  if (!c.open) return "Open a PDF first";
  if (c.view !== "content" || c.contentPaths === 0) return "Select untagged content to insert a tag";
  return null;
}

export function convertReason(c: RibbonContext): string | null {
  if (!c.open) return "Open a PDF first";
  if (!c.tagged) return "This document has no tags yet. Use Insert Tag.";
  if (c.view === "content") return "Select a tag to convert. Untagged content is tagged from Insert Tag.";
  if (c.selectionCount === 0) return "Select a tag to convert";
  return null;
}

export function wrapReason(c: RibbonContext): string | null {
  if (!c.open) return "Open a PDF first";
  if (!c.tagged) return "This document has no tags yet";
  if (c.view === "content" || c.selectionCount === 0) return "Select tags in the tag tree to wrap";
  return null;
}

export function createTreeReason(c: RibbonContext): string | null {
  if (!c.open) return "Open a PDF first";
  if (c.tagged) return "This document already has a tag tree";
  return null;
}

export function documentReason(open: boolean): string | null {
  return open ? null : "Open a PDF first";
}

export function prettyChord(chord?: string): string {
  if (!chord) return "";
  return chord
    .split("+")
    .map((part) => {
      if (part === "ctrl") return "Ctrl";
      if (part === "shift") return "Shift";
      if (part === "alt") return "Alt";
      return part.length === 1 ? part.toUpperCase() : part;
    })
    .join("+");
}
