import { describe, expect, it } from "vitest";
import { findRepeats, matchTemplate, normalizeRepeat, parseTemplate, sizeTable } from "../src/bulk";
import { issuesFor, manualItemsFor, runChecks, tableWidths, validLang } from "../src/checks";
import { Engine } from "../src/engine";
import { DemoHost } from "../src/mockHost";
import { effectiveType, indexTree, type ContentInfo, type TagNode } from "../src/model";
import { buildBatchReport, buildCheatSheet, buildReport } from "../src/report";
import { matchTags } from "../src/TagsView";

const flush = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

async function setup() {
  const host = new DemoHost();
  host.latencyMs = 0;
  const engine = new Engine(host);
  engine.start();
  await flush();
  return { host, engine };
}

function idByText(host: DemoHost, text: string): number {
  const b = host.state.boxes.find((x) => x.text === text && x.owner);
  if (!b) throw new Error(`no box ${text}`);
  return b.owner;
}

const typeOf = (e: Engine, id: number) => e.state.idx.byId.get(id)?.t;

describe("structure edits", () => {
  it("marks a tag as artifact and Ctrl+Z restores it in place", async () => {
    const { host, engine } = await setup();
    const header = idByText(host, "eRA Commons Registration · Updated 2026");
    const posBefore = engine.state.idx.position.get(header);
    engine.selectOnly(header);
    engine.run("artifactPagination");
    await flush();
    expect(engine.state.idx.byId.has(header)).toBe(false);
    expect(host.state.boxes.find((b) => b.owner === header)?.artifact).toBe("Pagination");
    expect(engine.state.focus).not.toBe(null);
    engine.run("undo");
    await flush();
    expect(engine.state.idx.byId.has(header)).toBe(true);
    expect(engine.state.idx.position.get(header)).toBe(posBefore);
    expect(host.state.boxes.find((b) => b.owner === header)?.artifact).toBeUndefined();
    engine.run("redo");
    await flush();
    expect(engine.state.idx.byId.has(header)).toBe(false);
  });

  it("refuses to artifact a tag that owns an annotation", async () => {
    const { host, engine } = await setup();
    const link = idByText(host, "grants.nih.gov/support");
    engine.selectOnly(link);
    engine.run("artifact");
    await flush();
    expect(engine.state.idx.byId.has(link)).toBe(true);
    expect(engine.state.status?.kind).toBe("error");
  });

  it("wraps selected siblings in a new tag and undo unwraps it", async () => {
    const { host, engine } = await setup();
    const a = idByText(host, "Individual applicants must register in eRA Commons before submitting an application to NIH.");
    const b = idByText(host, "Before you begin");
    engine.selectOnly(a);
    engine.run("extendNext");
    expect(engine.state.selection).toEqual([a, b]);
    await engine.wrap("Sect");
    const sect = engine.state.focus!;
    expect(typeOf(engine, sect)).toBe("Sect");
    expect(engine.state.idx.byId.get(sect)!.k!.map((k) => k.id)).toEqual([a, b]);
    expect(engine.state.idx.parent.get(a)).toBe(sect);
    engine.run("undo");
    await flush();
    expect(engine.state.idx.byId.has(sect)).toBe(false);
    expect(engine.state.idx.parent.get(a)).toBe(engine.state.tree[0].id);
  });

  it("opens the palette in wrap mode and wraps with the chosen type", async () => {
    const { host, engine } = await setup();
    const a = idByText(host, "Have the following information ready:");
    engine.selectOnly(a);
    engine.run("wrap");
    expect(engine.state.overlay?.mode).toBe("wrap");
    engine.closeOverlay("tag:Div");
    await flush();
    expect(typeOf(engine, engine.state.idx.parent.get(a)!)).toBe("Div");
  });

  it("unwraps a list, deletes a tag into untagged content, and merges paragraphs", async () => {
    const { host, engine } = await setup();
    const label = idByText(host, "1.");
    const li = engine.state.idx.parent.get(label)!;
    const list = engine.state.idx.parent.get(li)!;
    engine.selectOnly(list);
    engine.run("unwrap");
    await flush();
    expect(engine.state.idx.byId.has(list)).toBe(false);
    expect(typeOf(engine, engine.state.idx.parent.get(li)!)).toBe("Document");

    engine.selectOnly(li);
    engine.run("deleteTag");
    await flush();
    await flush();
    expect(engine.state.idx.byId.has(li)).toBe(false);
    expect(engine.state.idx.byId.has(label)).toBe(false);
    expect(host.state.boxes.find((b) => b.text === "1.")!.owner).toBe(0);
    expect(engine.state.tagPane).toBe("tags");
    expect(engine.state.focus).not.toBe(li);
    expect(engine.state.status?.text).toMatch(/untagged/);

    const p1 = idByText(host, "Questions? Contact the eRA Service Desk.");
    const h3 = idByText(host, "Account types");
    engine.selectMany([h3, p1]);
    engine.run("merge");
    await flush();
    expect(engine.state.idx.byId.has(p1)).toBe(false);
    expect(host.state.boxes.find((b) => b.text === "Questions? Contact the eRA Service Desk.")!.owner).toBe(h3);
  });

  it("sets table attributes with undo", async () => {
    const { host, engine } = await setup();
    const cell = idByText(host, "Step");
    await engine.retag("TH", [cell]);
    await engine.setAttr(cell, "Scope", "Column");
    expect(engine.state.idx.byId.get(cell)!.sc).toBe("Column");
    await engine.setAttr(cell, "ColSpan", "2");
    expect(engine.state.idx.byId.get(cell)!.cs).toBe(2);
    engine.run("undo");
    await flush();
    expect(engine.state.idx.byId.get(cell)!.cs).toBeUndefined();
    engine.run("undo");
    await flush();
    expect(engine.state.idx.byId.get(cell)!.sc).toBeUndefined();
  });

  it("edits expansion text through the edit flow", async () => {
    const { host, engine } = await setup();
    const id = idByText(host, "Your SAM.gov Unique Entity ID");
    engine.selectOnly(id);
    engine.run("editExpansion");
    expect(engine.state.editing?.field).toBe("e");
    await engine.commitEdit("System for Award Management");
    expect(engine.state.idx.byId.get(id)!.e).toBe("System for Award Management");
  });
});

describe("document settings", () => {
  it("loads metadata and reports document issues, then fixes them with undo", async () => {
    const { engine } = await setup();
    expect(engine.state.meta).not.toBe(null);
    const rules = () => engine.state.issues.filter((i) => i.id === 0).map((i) => i.rule);
    expect(rules()).toEqual(expect.arrayContaining(["doc-title", "doc-display-title", "doc-lang", "doc-pdfua", "doc-tabs", "field-tooltip"]));
    await engine.setMeta({ title: "eRA Commons Registration", lang: "en-US", displayDocTitle: true });
    await engine.setMeta({ pdfua: "1" });
    await engine.setMeta({ fixTabs: true });
    await engine.setTooltip("applicant.name", "Applicant full name");
    expect(rules()).not.toContain("doc-title");
    expect(rules()).not.toContain("doc-tabs");
    expect(rules()).not.toContain("field-tooltip");
    engine.run("undo");
    await flush();
    expect(rules()).toContain("field-tooltip");
    engine.run("undo");
    await flush();
    expect(engine.state.meta!.title).toBe("");
    expect(rules()).toContain("doc-lang");
  });

  it("role-maps a custom tag and clears its error", async () => {
    const { host, engine } = await setup();
    const id = idByText(host, "Choose the 'Individual' account type when asked.");
    expect(engine.state.issuesById.get(id)?.some((i) => i.rule === "role-map")).toBe(true);
    await engine.setRole("Body Text", "P");
    expect(engine.state.idx.byId.get(id)!.s).toBe("P");
    expect(engine.state.issuesById.get(id)?.some((i) => i.rule === "role-map") ?? false).toBe(false);
  });

  it("builds bookmarks from headings", async () => {
    const { host, engine } = await setup();
    await engine.buildBookmarks();
    const sent = host.log.find((m) => m.cmd === "bookmarks")!;
    const items = sent.items as Array<{ title: string; level: number }>;
    expect(items[0]).toMatchObject({ level: 1, title: "eRA Commons Registration Instructions for Individual Applicants" });
    expect(engine.state.meta!.bookmarks).toBe(items.length);
  });
});

describe("untagged content", () => {
  it("lists untagged items and tags or artifacts them", async () => {
    const { host, engine } = await setup();
    const items = await engine.scanUntagged(1);
    expect(items.map((i) => i.text ?? i.kind)).toEqual(["Page 2 of 2", "Office hours: Monday to Friday, 7:00 a.m. to 8:00 p.m. ET."]);
    expect(engine.state.issues.some((i) => i.rule === "untagged-content")).toBe(true);
    await engine.tagContent(1, [items[1].path], "P");
    const owner = host.state.boxes.find((b) => b.text?.startsWith("Office hours"))!.owner;
    expect(typeOf(engine, owner)).toBe("P");
    const desk = idByText(host, "Questions? Contact the eRA Service Desk.");
    expect(engine.state.idx.order.indexOf(owner)).toBeGreaterThan(engine.state.idx.order.indexOf(desk) - 1);
    await engine.artifactContent(1, [items[0].path], "Pagination");
    expect(engine.state.untagged.get(1)).toEqual([]);
  });
});

describe("checker", () => {
  const node = (id: number, t: string, extra: Partial<TagNode> = {}): TagNode => ({ id, t, mc: 1, ...extra });

  it("validates language codes", () => {
    for (const ok of ["en", "en-US", "es-419", "zh-Hant-TW", "x-klingon"]) expect(validLang(ok)).toBe(true);
    for (const bad of ["english", "en_US", "e", ""]) expect(validLang(bad)).toBe(false);
  });

  it("finds irregular tables and header cells without scope", () => {
    const table: TagNode = {
      id: 1,
      t: "Table",
      k: [
        { id: 2, t: "TR", k: [node(3, "TH"), node(4, "TH")] },
        { id: 5, t: "TR", k: [node(6, "TD", { cs: 2 }), node(7, "TD")] },
      ],
    };
    expect(tableWidths(table)).toEqual([2, 3]);
    const issues = runChecks(indexTree([table]));
    expect(issues.map((i) => i.rule)).toEqual(expect.arrayContaining(["table-irregular", "table-scope"]));
  });

  it("accounts for row spans in table widths", () => {
    const table: TagNode = {
      id: 1,
      t: "Table",
      k: [
        { id: 2, t: "TR", k: [node(3, "TH", { rs: 2 }), node(4, "TH")] },
        { id: 5, t: "TR", k: [node(7, "TD")] },
      ],
    };
    expect(tableWidths(table)).toEqual([2, 2]);
  });

  it("filters issues and manual checks by profile", () => {
    const issues = runChecks(indexTree([node(1, "Figure")]), {
      meta: { title: "", author: "", subject: "", keywords: "", lang: "en-US", displayDocTitle: true, marked: true, suspects: false, pdfua: "", pages: 12, tabsMissing: [], untaggedAnnots: [], fields: [], bookmarks: 0, roleMap: {} },
      name: "My File.pdf",
    });
    const rules = (p: Parameters<typeof issuesFor>[1]) => issuesFor(issues, p).map((i) => i.rule);
    expect(rules("pdfua")).toContain("doc-pdfua");
    expect(rules("wcag21")).not.toContain("doc-pdfua");
    expect(rules("hhs")).toContain("doc-filename");
    expect(rules("hhs")).toContain("doc-bookmarks");
    expect(rules("wcag20")).not.toContain("doc-bookmarks");
    expect(rules("wcag20")).toContain("alt-missing");
    expect(manualItemsFor("wcag22").some((m) => m.wcag === "2.4.11")).toBe(true);
    expect(manualItemsFor("wcag20").some((m) => m.wcag === "2.4.11")).toBe(false);
  });
});

describe("bulk tools", () => {
  const info: ContentInfo[] = [
    { id: 1, pg: 0, tx: "ACME Annual Report", fs: 8, x: 0.1, y: 0.02, w: 0.5, h: 0.02 },
    { id: 2, pg: 0, tx: "Page 1", fs: 8, x: 0.45, y: 0.95, w: 0.1, h: 0.02 },
    { id: 3, pg: 1, tx: "ACME Annual Report", fs: 8, x: 0.1, y: 0.02, w: 0.5, h: 0.02 },
    { id: 4, pg: 1, tx: "Page 2", fs: 8, x: 0.45, y: 0.95, w: 0.1, h: 0.02 },
    { id: 5, pg: 1, tx: "A paragraph in the middle", fs: 10, x: 0.1, y: 0.5, w: 0.8, h: 0.05 },
  ];

  it("finds running headers and page numbers", () => {
    expect(normalizeRepeat("Page 12 of 30")).toBe("page # of #");
    const groups = findRepeats(info, new Map(), 2);
    expect(groups.map((g) => [g.band, g.ids])).toEqual([
      ["header", [1, 3]],
      ["footer", [2, 4]],
    ]);
  });

  it("suggests headings from font sizes", () => {
    const tree: TagNode[] = [{ id: 100, t: "Document", k: [10, 11, 12, 13].map((id) => ({ id, t: "P", mc: 1 })) }];
    const rows = sizeTable(
      [
        { id: 10, pg: 0, tx: "Big title", fs: 24 },
        { id: 11, pg: 0, tx: "Section", fs: 14 },
        { id: 12, pg: 0, tx: "Body text ".repeat(20), fs: 10 },
        { id: 13, pg: 0, tx: "More body text ".repeat(20), fs: 10.2 },
      ],
      indexTree(tree),
    );
    expect(rows.map((r) => [r.size, r.suggested])).toEqual([
      [24, "H1"],
      [14, "H2"],
      [10, "P"],
    ]);
  });

  it("parses and matches fix templates", () => {
    const tpl = parseTemplate(JSON.stringify({ name: "t", rules: [{ match: "regex", pattern: "^page \\d+$", artifact: true }, { match: "starts", pattern: "acme", type: "H1" }] }));
    const hits = matchTemplate(tpl, info);
    expect(hits.map((h) => [h.id, h.rule.artifact ? "artifact" : h.rule.type])).toEqual([
      [1, "H1"],
      [2, "artifact"],
      [3, "H1"],
      [4, "artifact"],
    ]);
    expect(() => parseTemplate("{}")).toThrow();
  });

  it("finds the demo header and footer and artifacts them", async () => {
    const { host, engine } = await setup();
    const groups = await engine.findHeaderFooters();
    expect(groups.map((g) => g.band)).toEqual(["header", "footer"]);
    await engine.artifactGroups(groups);
    expect(host.state.boxes.filter((b) => /Updated 2026|Page \d of 2/.test(b.text)).every((b) => b.artifact === "Pagination")).toBe(true);
  });

  it("retags by font size with one undo step", async () => {
    const { host, engine } = await setup();
    const rows = await engine.sizeRows();
    const begin = rows.find((r) => r.sample === "Before you begin")!;
    expect(begin.suggested).toMatch(/^H/);
    await engine.applySizes([{ ids: begin.ids, type: "H2" }]);
    const id = idByText(host, "Before you begin");
    expect(typeOf(engine, id)).toBe("H2");
    engine.run("undo");
    await flush();
    expect(typeOf(engine, id)).toBe("P");
  });

  it("saves and lists templates", async () => {
    const { engine } = await setup();
    await engine.saveJson("templates", "mine", { name: "mine", rules: [] });
    expect((await engine.listFiles("templates")).files).toEqual(["mine.json"]);
    expect(await engine.loadText("templates", "mine.json")).toContain('"rules"');
  });
});

describe("batch and reports", () => {
  it("checks a folder and builds a batch report", async () => {
    const { host, engine } = await setup();
    await engine.startBatch("C:\\Remediation\\Incoming", false);
    await new Promise((r) => setTimeout(r, 400));
    const b = engine.state.batch;
    expect(b.running).toBe(false);
    expect(b.rows.map((r) => r.file)).toEqual(["annual_report_2026.pdf", "Flyer FINAL (2).pdf", "era_registration.pdf", "locked.pdf"]);
    expect(b.rows[1].issues.some((i) => i.rule === "doc-untagged")).toBe(true);
    expect(b.rows[3].ok).toBe(false);
    await engine.saveBatchReport();
    const saved = [...host.state.files.entries()].find(([k]) => k.startsWith("reports/batch-"))!;
    expect(saved[1]).toContain("Batch accessibility report");
    expect(saved[1]).toContain("locked.pdf");
  });

  it("writes an HTML report with automatic and manual results", async () => {
    const { host, engine } = await setup();
    engine.setProfile("wcag21");
    engine.setManual("m-contrast", "pass");
    engine.setManual("m-order", "fail", "Sidebar read before body");
    await engine.saveReport("Ana");
    const [name, html] = [...host.state.files.entries()].find(([k]) => k.startsWith("reports/era_"))!;
    expect(name).toMatch(/wcag21/);
    expect(html).toContain("WCAG 2.1 AA");
    expect(html).toContain("Sidebar read before body");
    expect(html).toContain("Reviewer: Ana");
    expect(html).toContain("Does not pass");
    expect(host.state.lastOpened).toMatch(/\.html$/);
  });

  it("escapes document text in reports and builds a cheat sheet", () => {
    const idx = indexTree([{ id: 1, t: "Figure", alt: "<script>" }]);
    const html = buildReport({ docName: "<b>x</b>.pdf", profile: "pdfua", issues: runChecks(idx), idx, meta: null, manual: {}, version: "0.2.0" });
    expect(html).not.toContain("<b>x</b>");
    expect(buildBatchReport([], "hhs", "C:\\x", "0.2.0")).toContain("HHS");
    const sheet = buildCheatSheet(new Engine(new DemoHost()).state.keymap, "0.2.0");
    expect(sheet).toContain("Mark tag content as artifact");
    expect(sheet).toContain("<kbd>Shift+U</kbd>");
  });
});

describe("search and reading order", () => {
  it("matches tags by filters", async () => {
    const { engine } = await setup();
    const s = engine.state;
    expect(matchTags(s, "type:figure").length).toBe(2);
    expect(matchTags(s, "noalt").length).toBe(1);
    expect(matchTags(s, "page:2 type:td").length).toBe(8);
    expect(matchTags(s, "issue type:figure").length).toBe(2);
    expect(matchTags(s, "mapped").every((id) => !!s.idx.byId.get(id)!.s)).toBe(true);
    expect(matchTags(s, "type:td").every((id) => effectiveType(s.idx.byId.get(id)!) === "TD")).toBe(true);
  });

  it("sends numbered reading order to the page and hides it again", async () => {
    const { host, engine } = await setup();
    engine.run("readingOrder");
    expect(host.state.marks.size).toBeGreaterThan(10);
    const first = [...host.state.marks.entries()].find(([, n]) => n === 1)![0];
    expect(host.state.boxes.find((b) => b.owner === first)!.text).toBe("eRA Commons Registration · Updated 2026");
    engine.run("readingOrder");
    expect(host.state.marks.size).toBe(0);
  });

  it("switches views with Alt+digits and opens the table editor on the focused table", async () => {
    const { host, engine } = await setup();
    const cell = idByText(host, "Step");
    engine.selectOnly(cell);
    engine.run(engine.state.keymap.bindings["alt+4"]);
    expect(engine.state.view).toBe("table");
    expect(typeOf(engine, engine.state.tableId!)).toBe("Table");
    engine.run(engine.state.keymap.bindings["alt+5"]);
    await flush();
    expect(engine.state.view).toBe("report");
    expect(engine.state.fullChecked).toBe(true);
    expect(engine.state.fonts?.length).toBe(2);
  });
});
