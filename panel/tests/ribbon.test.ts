import { describe, expect, it } from "vitest";
import { STANDARD_TYPES } from "../src/model";
import {
  BUTTON_TYPES,
  convertReason,
  createTreeReason,
  insertReason,
  prettyChord,
  roleMapMenuTypes,
  standardMenuTypes,
  wrapReason,
  type RibbonContext,
} from "../src/ribbonCatalog";

const base: RibbonContext = { open: true, tagged: true, view: "tags", selectionCount: 1, contentPaths: 0 };

describe("ribbon availability", () => {
  it("keeps editing commands unavailable until a PDF is open", () => {
    const closed = { ...base, open: false };
    expect(insertReason(closed)).toBe("Open a PDF first");
    expect(convertReason(closed)).toBe("Open a PDF first");
    expect(createTreeReason(closed)).toBe("Open a PDF first");
  });

  it("inserts only for targeted untagged content and converts only an existing tag", () => {
    expect(insertReason(base)).toBe("Select untagged content to insert a tag");
    expect(insertReason({ ...base, view: "content", contentPaths: 2 })).toBeNull();
    expect(convertReason({ ...base, view: "content", contentPaths: 2 })).toMatch(/Insert Tag/);
    expect(convertReason({ ...base, selectionCount: 0 })).toBe("Select a tag to convert");
    expect(convertReason({ ...base, selectionCount: 3 })).toBeNull();
    expect(convertReason({ ...base, tagged: false })).toMatch(/Insert Tag/);
  });

  it("names wrapping and tag-tree creation by what they actually do", () => {
    expect(wrapReason({ ...base, selectionCount: 0 })).toMatch(/wrap/);
    expect(wrapReason(base)).toBeNull();
    expect(createTreeReason(base)).toMatch(/already has a tag tree/);
    expect(createTreeReason({ ...base, tagged: false })).toBeNull();
  });

  it("puts roles that already have buttons outside the standard menu, and lists real custom roles", () => {
    const menu = standardMenuTypes();
    expect(menu).not.toContain("P");
    expect(menu).not.toContain("H2");
    expect(menu).not.toContain("Figure");
    expect(menu).toContain("Sect");
    expect(menu).toContain("Formula");
    expect(new Set([...menu, ...BUTTON_TYPES])).toEqual(new Set(STANDARD_TYPES));
    expect(roleMapMenuTypes({ H1: "H1", Callout: "Note" }, ["P", "Sidebar"])).toEqual(["Callout", "Sidebar"]);
    expect(roleMapMenuTypes({}, [])).toEqual([]);
  });

  it("prints shortcut chords the way the tooltips show them", () => {
    expect(prettyChord("ctrl+z")).toBe("Ctrl+Z");
    expect(prettyChord("shift+d")).toBe("Shift+D");
    expect(prettyChord("2")).toBe("2");
    expect(prettyChord(undefined)).toBe("");
  });
});
