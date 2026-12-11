import { describe, expect, it } from "vitest";
import { runChecks } from "../src/checks";
import { Engine } from "../src/engine";
import { chordFromEvent, mergeKeymap, pageChords } from "../src/keymap";
import { DemoHost } from "../src/mockHost";
import { applyMove, indexTree, type TagNode } from "../src/model";

function setup() {
  const host = new DemoHost();
  host.latencyMs = 0;
  const engine = new Engine(host);
  engine.start();
  return { host, engine };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function findByText(engine: Engine, host: DemoHost, text: string): number {
  for (const box of host.state.boxes) if (box.text === text && engine.state.idx.byId.has(box.owner)) return box.owner;
  throw new Error(`no node with text ${text}`);
}

function typeOf(tree: TagNode[], id: number) {
  return indexTree(tree).byId.get(id)?.t;
}

describe("engine", () => {
  it("connects, loads the document and registers page chords", () => {
    const { host, engine } = setup();
    expect(engine.state.connected).toBe(true);
    expect(engine.state.doc.tagged).toBe(true);
    expect(engine.state.idx.order.length).toBeGreaterThan(20);
    const keys = host.log.find((m) => m.cmd === "keys")!.chords as string[];
    expect(keys).toContain("ctrl+l");
    expect(keys).toContain("ctrl+shift+i");
    expect(keys).not.toContain("p");
    expect(keys).toContain("j");
    expect(keys).toContain("alt+up");
    expect(keys).not.toContain("up");
  });

  it("keeps compact Tags display choices separate from the document", () => {
    const { host, engine } = setup();
    const before = structuredClone(host.state.tree);
    expect(engine.state.settings.tagDisplay).toEqual({ mappedRoles: false, pageNumbers: false, inlineDescriptions: false, contentNodes: true, textContent: true, graphicsContent: true, objectReferences: true, mcidValues: false, contentTypes: false });
    engine.setTagDisplay({ mappedRoles: true, inlineDescriptions: true });
    expect(engine.state.settings.tagDisplay).toEqual({ mappedRoles: true, pageNumbers: false, inlineDescriptions: true, contentNodes: true, textContent: true, graphicsContent: true, objectReferences: true, mcidValues: false, contentTypes: false });
    expect(host.settings.tagDisplay).toEqual({ mappedRoles: true, pageNumbers: false, inlineDescriptions: true, contentNodes: true, textContent: true, graphicsContent: true, objectReferences: true, mcidValues: false, contentTypes: false });
    expect(host.state.tree).toEqual(before);
  });

  it("opens one level at a time with Right", () => {
    const { engine } = setup();
    const leaf = engine.state.idx.order.find((id) => {
      const n = engine.state.idx.byId.get(id)!;
      return !n.k?.length && (n.mc ?? 0) > 0;
    });
    expect(leaf).toBeTypeOf("number");
    engine.selectOnly(leaf!);
    engine.toggleExpanded(leaf!, false);
    engine.run("expand");
    expect(engine.state.expanded.has(leaf!)).toBe(true);

    const list = engine.state.idx.order.find((id) => engine.state.idx.byId.get(id)!.t === "L")!;
    engine.selectOnly(list);
    engine.toggleExpanded(list, true);
    engine.run("collapse");
    const nested = engine.state.idx.byId.get(list)!.k ?? [];
    expect(nested.length).toBeGreaterThan(0);
    const deeper = nested.flatMap((child) => child.k ?? []);
    expect(deeper.length).toBeGreaterThan(0);
    engine.run("expand");
    expect(engine.state.expanded.has(list)).toBe(true);
    expect(nested.every((child) => !engine.state.expanded.has(child.id))).toBe(true);
    engine.selectOnly(nested[0].id);
    engine.run("expand");
    expect(engine.state.expanded.has(nested[0].id)).toBe(true);
    expect(deeper.every((child) => !engine.state.expanded.has(child.id))).toBe(true);
  });

  it("moves the selected tag up one level", async () => {
    const { engine } = setup();
    const list = engine.state.idx.order.find((id) => engine.state.idx.byId.get(id)!.t === "L")!;
    const item = engine.state.idx.byId.get(list)!.k![0].id;
    const grandparent = engine.state.idx.parent.get(list);
    engine.selectOnly(item);
    engine.run("promote");
    await flush();
    expect(engine.state.focus).toBe(item);
    expect(engine.state.idx.parent.get(item)).toBe(grandparent);
    const top = engine.state.tree[0].id;
    engine.selectOnly(top);
    engine.run("promote");
    expect(engine.state.focus).toBe(top);
    expect(engine.state.status?.text).toBe("Can't move further in that direction");
  });

  it("navigates in reading order with J and K", () => {
    const { engine } = setup();
    engine.run("next");
    const first = engine.state.idx.order[0];
    expect(engine.state.focus).toBe(first);
    engine.run("next");
    expect(engine.state.focus).toBe(engine.state.idx.order[1]);
    engine.run("prev");
    expect(engine.state.focus).toBe(first);
  });

  it("retags with one key, and undo/redo restore it in Acrobat too", async () => {
    const { host, engine } = setup();
    const id = findByText(engine, host, "Before you begin");
    engine.selectOnly(id);
    engine.run("tag:H2");
    expect(engine.state.idx.byId.get(id)!.t).toBe("H2");
    await flush();
    expect(typeOf(host.state.tree, id)).toBe("H2");
    expect(engine.state.status?.text).toBe("Tagged as H2");

    engine.run("undo");
    await flush();
    expect(typeOf(host.state.tree, id)).toBe("P");
    expect(engine.state.idx.byId.get(id)!.t).toBe("P");

    engine.run("redo");
    await flush();
    expect(typeOf(host.state.tree, id)).toBe("H2");
  });

  it("repeat ('.') moves to the next tag at the same level and applies the last tag", async () => {
    const { host, engine } = setup();
    const lists = engine.state.idx.order.filter((id) => engine.state.idx.byId.get(id)!.t === "LI");
    engine.selectOnly(lists[0]);
    engine.run("tag:P");
    await flush();
    engine.run("repeat");
    await flush();
    expect(engine.state.focus).toBe(lists[1]);
    expect(typeOf(host.state.tree, lists[0])).toBe("P");
    expect(typeOf(host.state.tree, lists[1])).toBe("P");
  });

  it("edits alt text and clears the missing-alt issue", async () => {
    const { host, engine } = setup();
    const logo = findByText(engine, host, "eRA logo");
    engine.selectOnly(logo);
    expect(engine.state.issuesById.get(logo)?.some((i) => i.rule === "alt-missing")).toBe(true);
    engine.run("editAlt");
    expect(engine.state.editing).toEqual({ id: logo, field: "alt", origin: "panel" });
    await engine.commitEdit("eRA Commons logo");
    expect(engine.state.editing).toBeNull();
    expect(indexTree(host.state.tree).byId.get(logo)!.alt).toBe("eRA Commons logo");
    expect(engine.state.issuesById.get(logo)).toBeUndefined();
  });

  it("returns focus to the page after editing started from the page", async () => {
    const { host, engine } = setup();
    engine.selectOnly(findByText(engine, host, "eRA logo"));
    host.log.length = 0;
    engine.run("editAlt", "page");
    expect(host.log.map((m) => m.cmd)).toContain("focusPanel");
    await engine.commitEdit("Logo");
    expect(host.log.map((m) => m.cmd)).toContain("focusPage");
  });

  it("moves tags with Alt+arrows and undoes the move", async () => {
    const { host, engine } = setup();
    const id = findByText(engine, host, "Have the following information ready:");
    const before = engine.state.idx.order.indexOf(id);
    engine.selectOnly(id);
    engine.run("moveUp");
    await flush();
    expect(engine.state.idx.order.indexOf(id)).toBe(before - 1);
    expect(indexTree(host.state.tree).order.indexOf(id)).toBe(before - 1);
    engine.run("undo");
    await flush();
    expect(indexTree(host.state.tree).order.indexOf(id)).toBe(before);
  });

  it("moves a tag into the previous sibling and back out", async () => {
    const { host, engine } = setup();
    const id = findByText(engine, host, "Have the following information ready:");
    const prev = findByText(engine, host, "Before you begin");
    engine.selectOnly(id);
    engine.run("moveIn");
    await flush();
    expect(indexTree(host.state.tree).parent.get(id)).toBe(prev);
    engine.run("moveOut");
    await flush();
    const idx = indexTree(host.state.tree);
    expect(idx.parent.get(id)).toBe(idx.parent.get(prev));
    expect(idx.order.indexOf(id)).toBe(idx.order.indexOf(prev) + 1);
  });

  it("jumps between issues in reading order", () => {
    const { host, engine } = setup();
    engine.run("nextIssue");
    expect(engine.state.focus).toBe(findByText(engine, host, "eRA logo"));
    engine.run("nextIssue");
    const second = engine.state.focus!;
    expect(engine.state.idx.position.get(second)!).toBeGreaterThan(engine.state.idx.position.get(findByText(engine, host, "eRA logo"))!);
    engine.run("prevIssue");
    expect(engine.state.focus).toBe(findByText(engine, host, "eRA logo"));
  });

  it("extends the visible rows with Shift+Down and toggles a tag with Ctrl+click", () => {
    const { engine } = setup();
    const list = engine.state.idx.order.find((id) => engine.state.idx.byId.get(id)!.t === "L")!;
    engine.selectOnly(list);
    engine.toggleExpanded(list, false);
    engine.run("extendRowDown");
    expect(engine.state.selection.length).toBeGreaterThan(1);
    expect(engine.state.selection[0]).toBe(list);
    expect(engine.state.anchor).toBe(list);
    const added = engine.state.selection[1];
    engine.run("rowDown");
    expect(engine.state.selection).toHaveLength(1);
    engine.selectOnly(list);
    engine.selectTreeTag(added, { additive: true });
    expect(engine.state.selection).toEqual([list, added]);
    engine.selectTreeTag(added, { additive: true });
    expect(engine.state.selection).toEqual([list]);
  });

  it("extends the selection with Shift+J and retags all selected tags at once", async () => {
    const { host, engine } = setup();
    const cells = engine.state.idx.order.filter((id) => engine.state.idx.byId.get(id)!.t === "TD").slice(0, 2);
    engine.selectOnly(cells[0]);
    engine.run("extendNext");
    expect(engine.state.selection).toEqual(cells);
    engine.run("tag:TH");
    await flush();
    expect(cells.map((c) => typeOf(host.state.tree, c))).toEqual(["TH", "TH"]);
    expect(engine.state.issues.some((i) => i.rule === "table-headers")).toBe(false);
  });

  it("only forwards page keys while Tag Mode is on", async () => {
    const { host, engine } = setup();
    const id = findByText(engine, host, "Before you begin");
    engine.selectOnly(id);
    expect(host.pageKey("ctrl+shift+2")).toBe(false);
    expect(host.pageKey("ctrl+alt+t")).toBe(true);
    await flush();
    expect(engine.state.tagMode).toBe(true);
    expect(host.pageKey("ctrl+shift+2")).toBe(true);
    await flush();
    await flush();
    expect(typeOf(host.state.tree, id)).toBe("H2");
    expect(host.pageKey("escape")).toBe(true);
    await flush();
    expect(engine.state.tagMode).toBe(false);
  });
});

describe("quick checks", () => {
  it("flags the demo document's known problems", () => {
    const { engine } = setup();
    const rules = new Set(engine.state.issues.map((i) => i.rule));
    for (const r of ["alt-missing", "alt-placeholder", "heading-skip", "table-headers", "role-map"]) expect(rules).toContain(r);
    const messages = engine.state.issues.map((i) => i.message);
    expect(messages.some((m) => m.includes('"Body Text"'))).toBe(true);
    expect(messages.some((m) => m.includes('"Title"'))).toBe(false);
  });

  it("checks list structure", () => {
    const tree: TagNode[] = [{ id: 1, t: "L", k: [{ id: 2, t: "P", mc: 1 }, { id: 3, t: "LI", k: [{ id: 4, t: "LBody", mc: 1 }] }] }];
    const issues = runChecks(indexTree(tree));
    expect(issues.find((i) => i.id === 1)?.message).toMatch(/L contains P/);
    expect(issues.some((i) => i.id === 4)).toBe(false);
  });
});

describe("keymap", () => {
  const ev = (key: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
    key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  });

  it("normalizes key events like the plug-in does", () => {
    expect(chordFromEvent(ev("p"))).toBe("p");
    expect(chordFromEvent(ev("P", { shiftKey: true }))).toBe("shift+p");
    expect(chordFromEvent(ev("?", { shiftKey: true }))).toBe("?");
    expect(chordFromEvent(ev("@", { ctrlKey: true, altKey: true }))).toBe("@");
    expect(chordFromEvent(ev("ArrowUp", { altKey: true }))).toBe("alt+up");
    expect(chordFromEvent(ev("z", { ctrlKey: true }))).toBe("ctrl+z");
    expect(chordFromEvent(ev("t", { ctrlKey: true, altKey: true }))).toBe("ctrl+alt+t");
    expect(chordFromEvent(ev("2"))).toBe("2");
    expect(chordFromEvent(ev("1", { shiftKey: true }))).toBe("1");
    expect(chordFromEvent(ev("1", { ctrlKey: true, shiftKey: true }))).toBe("ctrl+shift+1");
    expect(chordFromEvent({ key: "!", ctrlKey: true, altKey: false, shiftKey: true, code: "Digit1" })).toBe("ctrl+shift+1");
    expect(chordFromEvent(ev("F6"))).toBe("f6");
  });

  it("converts a block of cells and inserts an empty cell beside the active one", async () => {
    const { engine } = setup();
    const table = engine.state.idx.order.find((id) => engine.state.idx.byId.get(id)!.t === "Table")!;
    const row = engine.state.idx.byId.get(table)!.k![0];
    const [first, second] = row.k!;
    engine.selectIds([first.id, second.id], first.id);
    await engine.setCellRole([first.id, second.id], "TH", "Column");
    await flush();
    expect(engine.state.idx.byId.get(first.id)!.t).toBe("TH");
    expect(engine.state.idx.byId.get(second.id)!.t).toBe("TH");
    expect(engine.state.idx.byId.get(first.id)!.sc).toBe("Column");
    expect(engine.state.idx.byId.get(second.id)!.sc).toBe("Column");
    const created = await engine.insertSibling("TD", first.id, "before");
    expect(created).toBeTypeOf("number");
    const kids = engine.state.idx.byId.get(row.id)!.k!.map((n) => n.id);
    expect(kids[0]).toBe(created);
    expect(kids[1]).toBe(first.id);
    await engine.setCellRole([first.id], "TD");
    expect(engine.state.idx.byId.get(first.id)!.t).toBe("TD");
    expect(engine.state.idx.byId.get(first.id)!.sc).toBeUndefined();
  });

  it("creates a parent tag with Ctrl+key and retags with Ctrl+Shift+key", async () => {
    const { engine } = setup();
    expect(engine.state.keymap.bindings["ctrl+l"]).toBe("wrap:L");
    expect(engine.state.keymap.bindings["ctrl+shift+l"]).toBe("convert:L");
    expect(engine.state.keymap.bindings["ctrl+i"]).toBe("wrap:LI");
    expect(engine.state.keymap.bindings["ctrl+shift+i"]).toBe("convert:LI");
    expect(engine.state.keymap.bindings["ctrl+p"]).toBe("promote");
    expect(engine.state.keymap.bindings["ctrl+s"]).toBeUndefined();
    expect(engine.state.keymap.bindings["ctrl+f"]).toBe("search");
    const list = engine.state.idx.order.find((id) => engine.state.idx.byId.get(id)!.t === "L")!;
    const item = engine.state.idx.byId.get(list)!.k![0].id;
    engine.selectOnly(item);
    engine.run("convert:P");
    await flush();
    expect(engine.state.idx.byId.get(item)!.t).toBe("P");
    engine.run("wrap:L");
    await flush();
    const parent = engine.state.idx.parent.get(item);
    expect(engine.state.idx.byId.get(parent!)!.t).toBe("L");
    expect(engine.state.focus).toBe(parent);
  });

  it("merges a team keymap override", () => {
    const km = mergeKeymap({ bindings: { "Shift+H": "tag:H1", "1": null } });
    expect(km.bindings["shift+h"]).toBe("tag:H1");
    expect(km.bindings["1"]).toBeUndefined();
    expect(pageChords(km)).toContain("shift+h");
  });
});

describe("model", () => {
  it("applyMove keeps the tree intact", () => {
    const tree: TagNode[] = [{ id: 1, t: "Document", k: [{ id: 2, t: "P" }, { id: 3, t: "P" }, { id: 4, t: "P" }] }];
    const moved = applyMove(tree, 4, { parent: 1, before: 2 });
    expect(moved[0].k!.map((n) => n.id)).toEqual([4, 2, 3]);
    expect(tree[0].k!.map((n) => n.id)).toEqual([2, 3, 4]);
  });
});
