import { describe, expect, it } from "vitest";
import {
  applyDrop,
  clampFloats,
  closeTool,
  defaultLayout,
  dock,
  floatTool,
  groupWith,
  hitDrop,
  isOpen,
  parseLayout,
  placeBeside,
  reveal,
  type Rect,
} from "../src/workspaceLayout";

const area: Rect = { x: 0, y: 0, w: 1000, h: 600 };
const page: Rect = { x: 200, y: 0, w: 500, h: 600 };

describe("workspace layout", () => {
  it("starts with Tags above Properties on the right of the page", () => {
    const layout = defaultLayout();
    expect(layout.left).toBeNull();
    expect(layout.bottom).toBeNull();
    expect(layout.right?.groups.map((g) => g.active)).toEqual(["tags", "properties"]);
  });

  it("opens the table editor under the page and keeps Properties on the right", () => {
    const layout = reveal(defaultLayout(), "table");
    expect(layout.bottom?.height).toBeGreaterThan(0);
    expect(layout.right?.groups.map((g) => g.active)).toEqual(["tags", "properties"]);
    expect(isOpen(layout, "table")).toBe(true);
    const again = reveal(layout, "table");
    expect(again.bottom).toEqual(layout.bottom);
    const closed = closeTool(layout, "table");
    expect(closed.bottom).toBeNull();
    expect(reveal(closed, "table").bottom?.height).toBe(layout.bottom?.height);
  });

  it("docks, stacks, tabs, floats, and restores a closed tool", () => {
    let layout = reveal(defaultLayout(), "bookmarks");
    expect(layout.right?.groups.some((g) => g.tabs.includes("bookmarks"))).toBe(true);
    layout = dock(layout, "bookmarks", "left");
    expect(layout.left?.groups[0].tabs).toEqual(["bookmarks"]);
    expect(isOpen(layout, "tags")).toBe(true);
    layout = placeBeside(layout, "properties", "tags", "below");
    const right = layout.right!.groups.map((g) => g.active);
    expect(right.indexOf("properties")).toBeGreaterThan(right.indexOf("tags"));
    layout = groupWith(layout, "bookmarks", "tags");
    expect(layout.left).toBeNull();
    expect(layout.right!.groups.find((g) => g.tabs.includes("tags"))!.tabs).toContain("bookmarks");
    layout = floatTool(layout, "bookmarks", 40, 50, 300, 400);
    expect(layout.floats[0]).toMatchObject({ id: "bookmarks", x: 40, y: 50 });
    const closed = closeTool(layout, "bookmarks");
    expect(isOpen(closed, "bookmarks")).toBe(false);
    const again = reveal(closed, "bookmarks");
    expect(again.floats[0]).toMatchObject({ id: "bookmarks", x: 40, y: 50 });
  });

  it("previews an edge dock, a split, a tab, and a float", () => {
    expect(hitDrop(10, 100, area, page, [])).toEqual({ type: "left" });
    expect(hitDrop(990, 100, area, page, [])).toEqual({ type: "right" });
    const group = { tool: "tags" as const, rect: { x: 700, y: 0, w: 250, h: 400 } };
    expect(hitDrop(760, 20, area, page, [group]).type).toBe("above");
    expect(hitDrop(760, 380, area, page, [group]).type).toBe("below");
    expect(hitDrop(760, 200, area, page, [group])).toEqual({ type: "tab", tool: "tags" });
    expect(hitDrop(300, 200, area, page, [group]).type).toBe("float");
  });

  it("keeps a floating title bar reachable and ignores a corrupt layout", () => {
    const floated = floatTool(defaultLayout(), "bookmarks", 4000, -80, 900, 40);
    const clamped = clampFloats(floated, 640, 480);
    expect(clamped.floats[0].x).toBeLessThan(640);
    expect(clamped.floats[0].y).toBeGreaterThanOrEqual(0);
    expect(clamped.floats[0].w).toBeGreaterThanOrEqual(220);
    expect(parseLayout(null).right?.groups[0].active).toBe("tags");
    expect(parseLayout({ version: 2 }).right?.groups[0].active).toBe("tags");
    const kept = parseLayout({
      version: 1,
      seq: 4,
      left: { width: 300, groups: [{ id: "g9", tabs: ["bookmarks", "future-tool"], active: "bookmarks", size: 1 }] },
      right: { width: 400, groups: [{ id: "g1", tabs: ["tags"], active: "tags", size: 1 }] },
      floats: [],
      memory: {},
      lastActive: "bookmarks",
    });
    expect(kept.left?.groups[0].tabs).toEqual(["bookmarks"]);
    expect(kept.right?.groups[0].tabs).toEqual(["tags"]);
    expect(applyDrop(defaultLayout(), "bookmarks", { type: "left" }).left?.groups[0].active).toBe("bookmarks");
  });
});
