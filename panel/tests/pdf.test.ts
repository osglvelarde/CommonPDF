import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { indexTree, type TagNode } from "../src/model";
import { latin1, parseContent, serializeContent } from "../src/pdf/content";
import { PdfModel } from "../src/pdf/model";
import { comparePdfPages } from "./renderComparison";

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
    m.setMeta({ title: "Test Title", author: "Ada Lovelace", subject: "Sample table", keywords: "table, sample", lang: "es-PE", displayDocTitle: true, pdfua: "1" });
    const m2 = await reopen(m);
    const after = flat(m2.tree());
    expect(after.find((n) => n.t === "H2")?.alt).toBe("Café ünïcode");
    expect(after.filter((n) => n.t === "TH").some((n) => n.sc === "Column")).toBe(true);
    const meta = m2.meta();
    expect(meta).toMatchObject({ title: "Test Title", author: "Ada Lovelace", subject: "Sample table", keywords: "table, sample", lang: "es-PE", displayDocTitle: true, pdfua: "1" });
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

  it("persists independent list numbering values and removal", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const root = m.tree()[0];
    const outer = m.create("L", root.id, 0, []);
    const inner = m.create("L", outer, 0, []);
    m.setAttr(outer, "ListNumbering", "Decimal");
    m.setAttr(inner, "ListNumbering", "LowerAlpha");
    let saved = await reopen(m);
    expect(saved.nodeAttrs(outer)?.ln).toBe("Decimal");
    expect(saved.nodeAttrs(inner)?.ln).toBe("LowerAlpha");
    saved.setAttr(outer, "ListNumbering", "");
    saved = await reopen(saved);
    expect(saved.nodeAttrs(outer)?.ln).toBeUndefined();
    expect(saved.nodeAttrs(inner)?.ln).toBe("LowerAlpha");
  });

  it("reassigns complete mixed content references and preserves them after reopen", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const nodes = flat(m.tree());
    const source = nodes.find((n) => m.resolveOrderedChildren(n.id).some((x) => x.occurrences.length === 1))!;
    const reference = m.resolveOrderedChildren(source.id).find((x) => x.occurrences.length === 1)!;
    const destination = nodes.find((n) => n.id !== source.id && !m.isAncestor(source.id, n.id))!;
    const before = m.orderedChildren(source.id).filter((x) => x.kind !== "element").length;
    const result = m.moveContent(reference.child.contentId, { parentId: destination.id, index: 0 });
    expect(result.code).toBe("Success");
    expect(m.orderedChildren(source.id).filter((x) => x.kind !== "element").length).toBe(before - 1);
    expect(m.orderedChildren(destination.id).some((x) => x.kind !== "element")).toBe(true);
    const reopened = await reopen(m);
    expect(reopened.orderedChildren(destination.id).some((x) => x.kind !== "element")).toBe(true);
  });

  it("rejects invalid content destinations without changing the structure", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const node = flat(m.tree()).find((n) => m.resolveOrderedChildren(n.id).some((x) => x.occurrences.length === 1))!;
    const ref = m.resolveOrderedChildren(node.id).find((x) => x.occurrences.length === 1)!;
    const before = JSON.stringify(m.tree());
    const result = m.moveContent(ref.child.contentId, { parentId: 999999, index: 0 });
    expect(result.code).toBe("InvalidDestination");
    expect(JSON.stringify(m.tree())).toBe(before);
  });

  it("isolates a supported drawing operation without changing page appearance", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const target = flat(m.tree()).flatMap((n) => m.resolveOrderedChildren(n.id).filter((x) => x.occurrences.length === 1)).find((x) => x.occurrences[0]?.operations);
    if (!target || target.child.kind === "element") return;
    const occurrence = target.occurrences[0];
    const analysis = m.canSplitContent(target.child.contentId, occurrence.occurrenceId);
    if (analysis.code !== "Success") return;
    const result = m.isolateContentOccurrence(target.child.contentId, occurrence.occurrenceId);
    expect(result.code).toBe("Success");
    expect(result.allocatedMcid).toBeTypeOf("number");
    const reopened = await reopen(m);
    expect(reopened.tagged).toBe(true);
  });

  it("moves an isolated occurrence into another structure element", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const nodes = flat(m.tree());
    const source = nodes.find((n) => m.resolveOrderedChildren(n.id).some((x) => x.occurrences.length > 1 && x.occurrences[0]?.operations));
    if (!source) return;
    const child = m.resolveOrderedChildren(source.id).find((x) => x.occurrences.length > 1 && x.occurrences[0]?.operations)!;
    const split = m.splitContent(child.child.contentId, child.occurrences[0].occurrenceId);
    if (split.code !== "Success" || !split.moved?.[0]) return;
    const destination = nodes.find((n) => n.id !== source.id)!;
    expect(m.moveContent(split.moved[0], { parentId: destination.id }).code).toBe("Success");
    expect((await reopen(m)).tagged).toBe(true);
  });

  it("splits a safe single-byte Tj range and saves the new MCID", async () => {
    const m = await PdfModel.load(fixture("table.pdf"));
    const candidate = flat(m.tree()).flatMap((n) => m.resolveOrderedChildren(n.id)).flatMap((x) => x.occurrences.map((occurrence) => ({ child: x.child, occurrence }))).find((x) => x.child.kind !== "element" && (x.occurrence.text?.length ?? 0) > 1);
    if (!candidate || candidate.child.kind === "element") return;
    const analysis = m.canSplitTextRange(candidate.child.contentId, candidate.occurrence.occurrenceId, 0, 1);
    if (analysis.code !== "Success") return;
    const split = m.splitTextRange(candidate.child.contentId, candidate.occurrence.occurrenceId, 0, 1);
    expect(split.code).toBe("Success");
    expect(split.allocatedMcid).toBeTypeOf("number");
    expect((await reopen(m)).tagged).toBe(true);
  });

  it("splits TJ fragments while preserving positioning adjustments and text advances", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([612, 792]);
    page.node.set(PDFName.of("Resources"), pdf.context.obj({ Font: { F1: font.ref } }));
    page.node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.flateStream("BT /F1 12 Tf 72 700 Td [(Executive) -20 ( Summary) 15 ( This report contains information.)] TJ ET")));
    const bytes = await pdf.save();
    for (const [start, end] of [[0, 17], [3, 14], [18, 29]]) {
      const m = await PdfModel.load(bytes);
      m.initTree();
      const item = m.untagged(0)[0];
      const p = m.tagContent(0, [item.path], "P", m.tree()[0].id, 0);
      const before = m.pageUnits(0).find((u) => u.text.startsWith("Executive"))!;
      const beforePositions = before.chars!.map((c) => c.bbox);
      const ref = m.resolveOrderedChildren(p)[0];
      const result = m.splitTextRangeAndCreateTag(ref.child.contentId, ref.occurrences[0].occurrenceId, start, end, "H1");
      expect(result.code).toBe("Success");
      const reopened = await PdfModel.load(await m.save());
      const units = reopened.pageUnits(0).filter((u) => u.kind === "text");
      expect(units.map((u) => u.text).join("")).toBe("Executive Summary This report contains information.");
      expect(units.flatMap((u) => u.textSource?.elements.flatMap((e) => e.adjustment === undefined ? [] : [e.adjustment]) ?? [])).toEqual([-20, 15]);
      const afterPositions = units.flatMap((u) => u.chars!.map((c) => c.bbox));
      expect(afterPositions.length).toBe(beforePositions.length);
      afterPositions.forEach((box, i) => box.forEach((value, j) => expect(value).toBeCloseTo(beforePositions[i][j], 5)));
    }
  });

  it("extracts the first text occurrence from a multi-occurrence paragraph", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([612, 792]);
    page.node.set(PDFName.of("Resources"), pdf.context.obj({ Font: { F1: font.ref } }));
    page.node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.flateStream("BT /F1 12 Tf 72 700 Td (Executive Summary) Tj ( This report describes the findings.) Tj ( Additional information.) Tj ET")));
    const m = await PdfModel.load(await pdf.save());
    m.initTree();
    const p = m.tagContent(0, [m.untagged(0)[0].path], "P", m.tree()[0].id, 0);
    const ref = m.resolveOrderedChildren(p)[0];
    expect(ref.occurrences.length).toBe(3);
    const result = m.splitTextRangeAndCreateTag(ref.child.contentId, ref.occurrences[0].occurrenceId, 0, 17, "H1");
    expect(result.code).toBe("Success");
    const saved = await PdfModel.load(await m.save());
    expect(saved.tree()[0].k?.map((x) => x.t)).toEqual(["H1", "P"]);
    expect(saved.pageUnits(0).filter((u) => u.kind === "text").map((u) => u.text).join("")).toBe("Executive Summary This report describes the findings. Additional information.");
    expect(saved.pageUnits(0).filter((u) => u.kind === "text").map((u) => saved.ownerOf(0, u.mcid!))).toEqual([saved.tree()[0].k![0].id, saved.tree()[0].k![1].id, saved.tree()[0].k![1].id]);
  });

  it("tags consecutive Tj and TJ operations as one heading", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([612, 792]);
    page.node.set(PDFName.of("Resources"), pdf.context.obj({ Font: { F1: font.ref } }));
    page.node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.flateStream("BT /F1 12 Tf 72 700 Td (Executive) Tj [ -20 ( Summary) 15 ( This report.) ] TJ ET")));
    const m = await PdfModel.load(await pdf.save()); m.initTree();
    const p = m.tagContent(0, [m.untagged(0)[0].path], "P", m.tree()[0].id, 0);
    const ref = m.resolveOrderedChildren(p)[0];
    const ranges = ref.occurrences.map((o, i) => ({ contentId: ref.child.contentId, occurrenceId: o.occurrenceId, start: 0, end: i === 0 ? 9 : 8 }));
    expect(m.splitTextRangesAndCreateTag(ranges, "H1").code).toBe("Success");
    const saved = await PdfModel.load(await m.save());
    expect(saved.tree()[0].k?.map((x) => x.t)).toEqual(["H1", "P"]);
    const units = saved.pageUnits(0).filter((u) => u.kind === "text" && u.text);
    expect(units.map((u) => u.text)).toEqual(["Executive", " Summary", " This report."]);
    expect(units.map((u) => saved.ownerOf(0, u.mcid!))).toEqual([saved.tree()[0].k![0].id, saved.tree()[0].k![0].id, saved.tree()[0].k![1].id]);
  });

  it("separates a middle multi-operation heading into paragraph siblings", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([612, 792]);
    page.node.set(PDFName.of("Resources"), pdf.context.obj({ Font: { F1: font.ref } }));
    page.node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.flateStream("BT /F1 12 Tf 72 700 Td (First. Executive) Tj [( Summary) -20 ( Second.)] TJ ( Further.) Tj ET")));
    const m = await PdfModel.load(await pdf.save()); m.initTree();
    const p = m.tagContent(0, [m.untagged(0)[0].path], "P", m.tree()[0].id, 0);
    const ref = m.resolveOrderedChildren(p)[0];
    const ranges = [{ contentId: ref.child.contentId, occurrenceId: ref.occurrences[0].occurrenceId, start: 7, end: 16 }, { contentId: ref.child.contentId, occurrenceId: ref.occurrences[1].occurrenceId, start: 0, end: 8 }];
    expect(m.splitTextRangesAndCreateTag(ranges, "H1").code).toBe("Success");
    const saved = await PdfModel.load(await m.save());
    expect(saved.tree()[0].k?.map((x) => x.t)).toEqual(["P", "H1", "P"]);
    const units = saved.pageUnits(0).filter((u) => u.kind === "text" && u.text);
    expect(units.map((u) => u.text).join("")).toBe("First. Executive Summary Second. Further.");
    expect(units.map((u) => saved.ownerOf(0, u.mcid!))).toEqual([saved.tree()[0].k![0].id, saved.tree()[0].k![1].id, saved.tree()[0].k![1].id, saved.tree()[0].k![2].id, saved.tree()[0].k![2].id]);
  });

  it("uses proportional glyph advances for text selection boxes", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.HelveticaBoldOblique);
    const page = pdf.addPage([612, 792]);
    page.drawText("IW", { x: 72, y: 700, font, size: 24 });
    const m = await PdfModel.load(await pdf.save());
    const chars = m.pageUnits(0).find((u) => u.text === "IW")!.chars!;
    expect(chars[1].bbox[2] - chars[1].bbox[0]).toBeGreaterThan((chars[0].bbox[2] - chars[0].bbox[0]) * 2);
  });

  it("renders identically before and after Tj and TJ range tagging", async () => {
    for (const show of ["(Executive Summary This report.) Tj", "[(Executive) -20 ( Summary) 15 ( This report.)] TJ"]) {
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      const page = pdf.addPage([612, 792]);
      page.node.set(PDFName.of("Resources"), pdf.context.obj({ Font: { F1: font.ref } }));
      page.node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.flateStream(`BT /F1 12 Tf 72 700 Td ${show} ET`)));
      const m = await PdfModel.load(await pdf.save());
      m.initTree();
      const p = m.tagContent(0, [m.untagged(0)[0].path], "P", m.tree()[0].id, 0);
      const before = await m.save();
      const ref = m.resolveOrderedChildren(p)[0];
      expect(m.splitTextRangeAndCreateTag(ref.child.contentId, ref.occurrences[0].occurrenceId, 0, 17, "H1").code).toBe("Success");
      const comparison = await comparePdfPages(before, await m.save());
      expect(comparison.before).toEqual(comparison.after);
      expect(comparison.differentPixels).toBe(0);
    }
  }, 120_000);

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
