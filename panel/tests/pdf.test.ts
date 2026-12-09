import { readFileSync } from "node:fs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { indexTree, type TagNode } from "../src/model";
import { latin1, parseContent, serializeContent } from "../src/pdf/content";
import { PdfModel } from "../src/pdf/model";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

function flat(tree: TagNode[]): TagNode[] {
  return [...indexTree(tree).byId.values()];
}

async function reopen(m: PdfModel) {
  return PdfModel.load(await m.save());
}

async function untaggedPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText("Heading text", { x: 72, y: 700, size: 24, font });
  page.drawText("Body paragraph line one", { x: 72, y: 650, size: 12, font });
  page.drawRectangle({ x: 72, y: 100, width: 400, height: 2 });
  return doc.save({ useObjectStreams: false });
}

describe("content streams", () => {
  it("round-trips operators byte for byte", () => {
    const src = new TextEncoder().encode("q 1 0 0 1 0 0 cm BT /F1 12 Tf (a\\)b) Tj [(x) -20 <4142>] TJ ET Q /P <</MCID 3>> BDC 0 0 m 1 1 l S EMC");
    const parsed = parseContent(src);
    expect(parsed.ops.map((o) => o.op)).toEqual(["q", "cm", "BT", "Tf", "Tj", "TJ", "ET", "Q", "BDC", "m", "l", "S", "EMC"]);
    const out = latin1(serializeContent(parsed.ops, src));
    expect(parseContent(new TextEncoder().encode(out)).ops.length).toBe(13);
    expect(out).toContain("(a\\)b) Tj");
  });
});

describe("PdfModel", () => {
  it("reads and saves a tagged file without changing the tree", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const tree = m.tree();
    const m2 = await reopen(m);
    expect(JSON.stringify(m2.tree())).toBe(JSON.stringify(tree));
    expect(m2.tagged).toBe(true);
  });

  it("refuses encrypted files with a clear message", async () => {
    await expect(PdfModel.load(fixture("encrypted.pdf"))).rejects.toThrow(/encrypted/i);
  });

  it("persists type, text, attribute and role-map edits", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const nodes = flat(m.tree());
    const th = nodes.find((n) => n.t === "TH")!;
    const p = nodes.find((n) => n.t === "P")!;
    m.setType([p.id], "H2");
    m.setText(p.id, "alt", "Café ünïcode");
    m.setAttr(th.id, "Scope", "Column");
    m.setRole("MyPara", "P");
    m.setMeta({ title: "Test Title", lang: "es-PE", displayDocTitle: true, pdfua: "1" });
    const m2 = await reopen(m);
    const after = flat(m2.tree());
    expect(after.find((n) => n.t === "H2")?.alt).toBe("Café ünïcode");
    expect(after.filter((n) => n.t === "TH").some((n) => n.sc === "Column")).toBe(true);
    const meta = m2.meta();
    expect(meta).toMatchObject({ title: "Test Title", lang: "es-PE", displayDocTitle: true, pdfua: "1" });
    expect(meta.roleMap.MyPara).toBe("P");
  });

  it("wraps, moves, unwraps, merges and deletes", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const root = m.tree()[0];
    const kids = root.k!;
    const wrap = m.create("Sect", root.id, kids[0].id, [kids[0].id, kids[1].id]);
    let t = m.tree()[0];
    expect(t.k![0].id).toBe(wrap);
    expect(t.k![0].k!.map((n) => n.id)).toEqual([kids[0].id, kids[1].id]);
    m.unwrap(wrap);
    expect(m.tree()[0].k!.slice(0, 2).map((n) => n.id)).toEqual([kids[0].id, kids[1].id]);
    const empty = m.create("Div", root.id, 0, []);
    m.remove(empty);
    expect(() => m.remove(kids[0].id)).toThrow();
    m.move(kids[1].id, root.id, kids[0].id);
    expect(m.tree()[0].k![0].id).toBe(kids[1].id);
    const mcBefore = (m.nodeAttrs(kids[0].id)!.mc ?? 0) + (m.nodeAttrs(kids[1].id)!.mc ?? 0);
    m.merge([kids[1].id, kids[0].id]);
    expect(m.nodeAttrs(kids[1].id)!.mc).toBe(mcBefore);
    const m2 = await reopen(m);
    expect(flat(m2.tree()).length).toBe(flat(m.tree()).length);
  });

  it("turns a tag into an artifact and the content stays painted", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const target = m.contentInfo(0, 0).find((c) => c.tx)!;
    const before = flat(m.tree()).length;
    m.artifact([target.id], "Layout");
    const m2 = await reopen(m);
    expect(flat(m2.tree()).length).toBeLessThan(before);
    expect(m2.untagged(0).length).toBe(0);
    expect(m2.pageUnits(0).some((u) => u.artifact)).toBe(true);
  });

  it("snapshots restore the exact state", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const snap = m.snapshot();
    const tree = JSON.stringify(m.tree());
    const id = m.contentInfo(0, 0)[0].id;
    m.artifact([id], "");
    m.setMeta({ title: "x" });
    m.restore(snap);
    expect(JSON.stringify(m.tree())).toBe(tree);
    expect(m.meta().title).not.toBe("x");
    const m2 = await reopen(m);
    expect(JSON.stringify(m2.tree())).toBe(tree);
  });

  it("tags untagged content in a file without a tag tree", async () => {
    const m = await PdfModel.load(await untaggedPdf());
    expect(m.tagged).toBe(false);
    const items = m.untagged(0);
    expect(items.map((i) => i.kind)).toEqual(["text", "text", "path"]);
    expect(items[0].text).toBe("Heading text");
    m.initTree();
    const root = m.tree()[0].id;
    const h = m.tagContent(0, [items[0].path], "H1", root, 0);
    m.tagContent(0, [m.untagged(0)[0].path], "P", root, 0);
    m.artifactContent(0, [m.untagged(0)[0].path], "Layout");
    expect(m.untagged(0)).toEqual([]);
    const m2 = await reopen(m);
    expect(m2.tagged).toBe(true);
    const tree = m2.tree();
    expect(tree[0].t).toBe("Document");
    expect(tree[0].k!.map((n) => n.t)).toEqual(["H1", "P"]);
    expect(m2.contentInfo(0, 0).map((c) => c.tx)).toEqual(["Heading text", "Body paragraph line one"]);
    expect(m2.untagged(0)).toEqual([]);
    expect(m2.meta().marked).toBe(true);
    expect(h).toBeGreaterThan(0);
  });

  it("writes bookmarks and form tooltips", async () => {
    const m = await PdfModel.load(fixture("fw9.pdf"));
    const meta = m.meta();
    expect(meta.fields.length).toBeGreaterThan(5);
    const f = meta.fields[0];
    m.setTooltip(f.name, "Your full name");
    const heads = m.contentInfo(0, 0).slice(0, 2);
    m.setBookmarks(heads.map((h, i) => ({ id: h.id, level: i + 1, title: `Mark ${i}`, pg: 0 })));
    m.setMeta({ fixTabs: true });
    const m2 = await reopen(m);
    const meta2 = m2.meta();
    expect(meta2.fields.find((x) => x.name === f.name)?.tu).toBe("Your full name");
    expect(meta2.bookmarks).toBe(2);
    expect(meta2.tabsMissing).toEqual([]);
  });

  it("finds the tag under a point", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const c = m.contentInfo(0, 0).find((x) => x.tx)!;
    const b = c.bbox;
    expect(m.hit(0, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2)).toBe(c.id);
  });
});
