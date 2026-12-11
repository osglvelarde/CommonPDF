import { readFileSync } from "node:fs";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { Engine } from "../src/engine";
import type { NativeApi } from "../src/native";
import { PdfHost } from "../src/pdf/host";
import { PdfModel } from "../src/pdf/model";

class MemoryNative implements NativeApi {
  kind = "browser" as const;
  files = new Map<string, Uint8Array>();
  texts = new Map<string, string>();
  title = "";
  async startup() {
    return { version: "test", dataDir: "/data" };
  }
  async openDialog() {
    return null;
  }
  async saveDialog(name: string) {
    return `/files/${name}`;
  }
  async pickFolder() {
    return "/files";
  }
  async readFile(p: string) {
    const b = this.files.get(p);
    if (!b) throw new Error("missing");
    return b;
  }
  async writeFile(p: string, b: Uint8Array) {
    this.files.set(p, b);
  }
  async readText(p: string) {
    return this.texts.get(p) ?? null;
  }
  async writeText(p: string, t: string) {
    this.texts.set(p, t);
  }
  async listDir(folder: string) {
    return [...this.texts.keys()].filter((k) => k.startsWith(folder + "/")).map((k) => k.slice(folder.length + 1));
  }
  async findPdfs(folder: string) {
    return [...this.files.keys()].filter((k) => k.startsWith(folder + "/") && k.endsWith(".pdf"));
  }
  async copyFile(from: string, to: string) {
    const b = this.files.get(from);
    if (b) this.files.set(to, b);
  }
  async runVeraPdf(): Promise<Record<string, string>> {
    throw new Error("not available in memory host");
  }
  async openPath() {}
  setTitle(t: string) {
    this.title = t;
  }
  log() {}
  async applyUpdate() {}
  onCloseRequest() {}
  quit() {}
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

async function setup(bytes: Uint8Array, name = "doc.pdf") {
  const native = new MemoryNative();
  native.files.set(`/files/${name}`, bytes);
  const host = new PdfHost(native);
  await host.init();
  const engine = new Engine(host);
  engine.start();
  await host.open(`/files/${name}`);
  await settle();
  return { native, host, engine };
}

async function untagged() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText("Title line", { x: 72, y: 700, size: 24, font });
  page.drawText("Body text", { x: 72, y: 650, size: 12, font });
  return doc.save();
}

describe("PdfHost with the engine", () => {
  it("loads the tree, retags, saves with a backup and clears the dirty flag", async () => {
    const bytes = new Uint8Array(readFileSync(new URL("./fixtures/table.pdf", import.meta.url)));
    const { native, host, engine } = await setup(bytes, "table.pdf");
    expect(engine.state.doc).toMatchObject({ open: true, name: "table.pdf", tagged: true });
    const p = engine.state.idx.order.find((id) => engine.state.idx.byId.get(id)!.t === "P")!;
    engine.selectOnly(p);
    await engine.retag("H2");
    expect(host.doc!.dirty).toBe(true);
    expect(native.title).toContain("•");
    await host.save();
    expect(host.doc!.dirty).toBe(false);
    expect([...native.files.keys()].some((k) => k.startsWith("/data/backups/"))).toBe(true);
    const saved = await PdfModel.load(native.files.get("/files/table.pdf")!);
    expect(JSON.stringify(saved.tree())).toContain('"t":"H2"');
  });

  it("replaces all document state when a second PDF is opened", async () => {
    const first = new Uint8Array(readFileSync(new URL("./fixtures/table.pdf", import.meta.url)));
    const { native, host, engine } = await setup(first, "first.pdf");
    const second = await untagged();
    native.files.set("/files/second.pdf", second);

    const originalModel = host.doc!.model;
    await host.open("/files/second.pdf");
    await settle();

    expect(host.doc?.name).toBe("second.pdf");
    expect(host.doc?.model).not.toBe(originalModel);
    expect(host.doc?.dirty).toBe(false);
    expect(host.view.selected).toBe(0);
    expect(engine.state.doc).toMatchObject({ open: true, name: "second.pdf", tagged: false });
    expect(engine.state.selection).toEqual([]);
  });

  it("undoes and redoes content tagging through snapshots", async () => {
    const { host, engine } = await setup(await untagged());
    expect(engine.state.doc.tagged).toBe(false);
    await engine.initTags();
    await settle();
    expect(engine.state.doc.tagged).toBe(true);
    let items = await engine.scanUntagged(0);
    expect(items.length).toBe(2);
    await engine.tagContent(0, [items[0].path], "H1");
    items = engine.state.untagged.get(0)!;
    expect(items.length).toBe(1);
    await engine.tagContent(0, [items[0].path], "P");
    expect(engine.state.untagged.get(0)!.length).toBe(0);
    expect(engine.state.tree[0].k!.map((n) => n.t)).toEqual(["H1", "P"]);

    engine.run("undo");
    await settle();
    expect(engine.state.tree[0].k!.map((n) => n.t)).toEqual(["H1"]);
    expect(engine.state.untagged.get(0)!.length).toBe(1);
    engine.run("undo");
    await settle();
    expect(engine.state.tree[0].k ?? []).toEqual([]);
    engine.run("redo");
    await settle();
    engine.run("redo");
    await settle();
    expect(engine.state.tree[0].k!.map((n) => n.t)).toEqual(["H1", "P"]);

    const saved = await PdfModel.load(await host.doc!.model.save());
    expect(saved.contentInfo(0, 0).map((c) => c.tx)).toEqual(["Title line", "Body text"]);
  });

  it("checks a folder in batch", async () => {
    const bytes = new Uint8Array(readFileSync(new URL("./fixtures/table.pdf", import.meta.url)));
    const { native, engine } = await setup(bytes, "table.pdf");
    native.files.set("/files/broken.pdf", new TextEncoder().encode("not a pdf"));
    await engine.startBatch("/files", false);
    for (let i = 0; i < 50 && engine.state.batch.running; i++) await settle();
    const rows = engine.state.batch.rows;
    expect(rows.length).toBe(2);
    expect(rows.find((r) => r.file === "table.pdf")?.ok).toBe(true);
    expect(rows.find((r) => r.file === "broken.pdf")?.ok).toBe(false);
  });

  it("splits mouse-selected paragraph text into a heading through the shortcut and snapshots", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([612, 792]);
    const text = "Executive Summary This document presents the annual findings.";
    page.drawText(text, { x: 72, y: 700, size: 12, font });
    const { host, engine } = await setup(await pdf.save());
    await engine.initTags();
    const items = await engine.scanUntagged(0);
    await engine.tagContent(0, [items[0].path], "P");
    const model = host.doc!.model;
    const unit = model.pageUnits(0).find((u) => u.text === text)!;
    const a = unit.chars![0].bbox, b = unit.chars![16].bbox;
    const picked = host.textAtRect(0, (a[0] + a[2]) / 2 / 612, (792 - a[3] + 1) / 792, (b[0] + b[2]) / 2 / 612, (792 - a[1] - 1) / 792);
    expect(picked[0]).toMatchObject({ selectedText: "Executive Summary", charRange: { start: 0, end: 17 } });
    engine.selectPageContents(picked);
    expect(host.pageKey("ctrl+1")).toBe(true);
    await settle();
    expect(engine.state.tree[0].k?.map((n) => n.t)).toEqual(["H1", "P"]);
    expect(engine.state.focus).toBe(engine.state.tree[0].k![0].id);
    expect(engine.state.pageSelection[0].selectedText).toBe("Executive Summary");
    const texts = () => model.pageUnits(0).filter((u) => u.kind === "text").map((u) => u.text);
    expect(texts()).toEqual(["Executive Summary", " This document presents the annual findings."]);
    expect(new Set(model.pageUnits(0).filter((u) => u.kind === "text").map((u) => u.mcid)).size).toBe(2);
    expect(host.pageKey("ctrl+z")).toBe(true); await settle();
    expect(texts()).toEqual([text]);
    expect(host.pageKey("ctrl+y")).toBe(true); await settle();
    expect(texts()).toEqual(["Executive Summary", " This document presents the annual findings."]);
    const bytes = await model.save();
    const reopened = await PdfModel.load(bytes);
    expect(reopened.tree()[0].k?.map((n) => n.t)).toEqual(["H1", "P"]);
    expect(reopened.pageUnits(0).filter((u) => u.kind === "text").map((u) => u.text).join("")).toBe(text);
    const savedPdf = await PDFDocument.load(bytes);
    const ctx = savedPdf.context, name = PDFName.of;
    const root = ctx.lookup(savedPdf.catalog.get(name("StructTreeRoot")), PDFDict);
    const parentTree = ctx.lookup(root.get(name("ParentTree")), PDFDict);
    const nums = ctx.lookup(parentTree.get(name("Nums")), PDFArray);
    const key = savedPdf.getPage(0).node.lookup(name("StructParents"), PDFNumber).asNumber();
    let parents: PDFArray | undefined;
    for (let i = 0; i < nums.size(); i += 2) if (nums.lookup(i, PDFNumber).asNumber() === key) parents = nums.lookup(i + 1, PDFArray);
    const units = reopened.pageUnits(0).filter((u) => u.kind === "text");
    expect(parents).toBeDefined();
    const roles = units.map((u) => ctx.lookup(parents!.get(u.mcid!) as PDFRef, PDFDict).lookup(name("S"), PDFName).decodeText());
    expect(roles).toEqual(["H1", "P"]);
  });
});
