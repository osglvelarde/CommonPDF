import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PdfModel } from "../src/pdf/model";
import { cursorScript, here, key, pause, size, videoDir } from "./helpers";

const appHtml = pathToFileURL(path.join(here, "..", "dist", "index.html")).href;
const fixture = (name: string) => path.join(here, "..", "tests", "fixtures", name);

test.use({ viewport: size, video: { mode: "on", size } });

async function openApp(page: Page) {
  await page.addInitScript(cursorScript);
  await page.goto(appHtml);
  await expect(page.getByTestId("start")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Insert Tag" })).toHaveAttribute("aria-selected", "true");
}

async function openFile(page: Page, files: string | { name: string; mimeType: string; buffer: Buffer }) {
  const button = page.getByTestId("start-open");
  await button.hover();
  await page.waitForTimeout(pause);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button.click()]);
  await chooser.setFiles(files);
  await expect(page.locator(".page.rendered").first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(pause);
}

async function savedBytes(page: Page, file: string): Promise<Uint8Array> {
  const b64 = await page.evaluate((p) => {
    const app = (window as unknown as { __app: { native: { files: Map<string, Uint8Array> } } }).__app;
    const bytes = app.native.files.get(p)!;
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }, file);
  return new Uint8Array(Buffer.from(b64, "base64"));
}

async function focusedType(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const e = (window as unknown as { __app: { engine: { state: { focus: number | null; idx: { byId: Map<number, { t: string }> } } } } }).__app.engine;
    return e.state.focus === null ? undefined : e.state.idx.byId.get(e.state.focus)?.t;
  });
}

async function docPath(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as { __app: { host: { doc: { path: string } } } }).__app.host.doc.path);
}

async function clickText(page: Page, text: string) {
  const rect = await page.evaluate(async (t) => {
    const e = (window as unknown as { __app: { engine: { contentInfo(): Promise<Array<{ tx: string; pg: number; x: number; y: number; w: number; h: number }>> } } }).__app.engine;
    const info = await e.contentInfo();
    return info.find((c) => c.tx.startsWith(t));
  }, text);
  if (!rect) throw new Error(`no content ${text}`);
  const box = (await page.getByTestId(`page-${rect.pg}`).boundingBox())!;
  const x = box.x + (rect.x + rect.w / 2) * box.width;
  const y = box.y + (rect.y + rect.h / 2) * box.height;
  await page.mouse.click(x, y);
  await page.waitForTimeout(pause);
}

test("no PDF open: Open works and editing commands stay unavailable", async ({ page }) => {
  await openApp(page);
  await expect(page.getByTestId("open")).toBeEnabled();
  await expect(page.getByTestId("save")).toBeDisabled();
  const paragraph = page.getByTestId("ribbon-insert-P");
  await expect(paragraph).toHaveAttribute("aria-disabled", "true");
  await expect(paragraph).toHaveAttribute("title", "Open a PDF first");
  await paragraph.click({ force: true });
  await expect(page.getByTestId("status")).toContainText("Open a PDF first");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("open").click()]);
  await chooser.setFiles(fixture("table.pdf"));
  await expect(page.locator(".page.rendered").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("file-name")).toHaveText("table.pdf");
});

test("untagged PDF: Create Tag Tree, insert Paragraph, save and reopen", async ({ page }) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([612, 792]);
  p.drawText("Quarterly report", { x: 72, y: 700, size: 26, font });
  p.drawText("Sales grew in every region this quarter.", { x: 72, y: 650, size: 13, font });
  const buffer = Buffer.from(await doc.save());

  await openApp(page);
  await openFile(page, { name: "ribbon-untagged.pdf", mimeType: "application/pdf", buffer });
  await expect(page.getByTestId("ribbon-create-tree")).not.toHaveAttribute("aria-disabled", "true");
  await page.getByTestId("ribbon-insert-P").hover();
  await expect(page.getByTestId("ribbon-insert-P")).toHaveAttribute("title", "Select untagged content to insert a tag");

  await page.getByTestId("ribbon-create-tree").click();
  await expect(page.getByTestId("content-view")).toBeVisible();
  const items = page.locator(".content-list .uc");
  await expect(items).toHaveCount(2);
  await items.first().click();
  await page.waitForTimeout(pause);

  await page.getByRole("tab", { name: "Convert Tag" }).click();
  await expect(page.getByTestId("ribbon-convert-H2")).toHaveAttribute("title", /Insert Tag/);
  await page.getByRole("tab", { name: "Insert Tag" }).click();
  await page.getByTestId("ribbon-insert-P").click();
  await expect(items).toHaveCount(1);
  await expect(page.getByTestId("status")).toContainText("Tagged 1 item(s) as P");

  const owned = await page.evaluate(() => {
    const e = (window as unknown as { __app: { engine: { state: { focus: number; idx: { byId: Map<number, { t: string; mc?: number }> } } } } }).__app.engine;
    const node = e.state.idx.byId.get(e.state.focus)!;
    return { t: node.t, mc: node.mc ?? 0 };
  });
  expect(owned).toEqual({ t: "P", mc: 1 });

  const file = await docPath(page);
  await page.getByTestId("save").click();
  await expect(page.getByTestId("dirty")).toHaveCount(0);
  const saved = await PdfModel.load(await savedBytes(page, file));
  const tag = saved.tree()[0].k!.find((n) => n.t === "P")!;
  expect(tag.mc).toBeGreaterThan(0);
  const ownedText = saved.contentInfo(0, 0).find((c) => c.id === tag.id)?.tx ?? "";
  expect(["Quarterly report", "Sales grew in every region this quarter."]).toContain(ownedText);
  expect(saved.untagged(0).some((u) => u.text === ownedText)).toBe(false);

  await page.getByTestId("ribbon").getByRole("button", { name: "Close" }).click();
  await expect(page.getByTestId("start")).toBeVisible();
  await openFile(page, { name: "ribbon-untagged.pdf", mimeType: "application/pdf", buffer: Buffer.from(await savedBytes(page, file)) });
  const reopened = await PdfModel.load(await savedBytes(page, await docPath(page)));
  const again = reopened.tree()[0].k!.find((n) => n.t === "P")!;
  expect(reopened.contentInfo(0, 0).find((c) => c.id === again.id)?.tx).toBe(ownedText);
});

test("tagged PDF: Convert Tag H2 matches the keyboard retag, then undo and redo", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await clickText(page, "Example table");
  await key(page, "j");
  expect(await focusedType(page)).toBe("P");

  await page.getByRole("tab", { name: "Convert Tag" }).click();
  const h2 = page.getByTestId("ribbon-convert-H2");
  await expect(h2).not.toHaveAttribute("aria-disabled", "true");
  await h2.click();
  expect(await focusedType(page)).toBe("H2");
  await expect(page.getByTestId("field-type")).toHaveValue("H2");
  await expect(page.getByTestId("sel-box").first()).toBeVisible();
  await expect(page.getByTestId("dirty")).toBeVisible();

  await page.getByTestId("undo").click();
  expect(await focusedType(page)).toBe("P");
  await expect(page.getByTestId("field-type")).toHaveValue("P");
  await page.getByTestId("redo").click();
  expect(await focusedType(page)).toBe("H2");
  await expect(page.getByTestId("sel-box").first()).toBeVisible();

  const file = await docPath(page);
  await page.getByTestId("save").click();
  await expect(page.getByTestId("dirty")).toHaveCount(0);
  await page.getByTestId("ribbon").getByRole("button", { name: "Close" }).click();
  await openFile(page, { name: "table.pdf", mimeType: "application/pdf", buffer: Buffer.from(await savedBytes(page, file)) });
  const saved = await PdfModel.load(await savedBytes(page, await docPath(page)));
  const types: string[] = [];
  const walk = (n: { t: string; k?: unknown[] }) => {
    types.push(n.t);
    (n.k as Array<typeof n> | undefined)?.forEach(walk);
  };
  saved.tree().forEach(walk);
  expect(types).toContain("H2");
  const h = saved.tree()[0].k!.find((n) => n.t === "H2")!;
  expect(saved.contentInfo(0, 0).some((c) => c.id === h.id && c.tx.length > 0)).toBe(true);
});

test("Windows tab opens Results, Table Editor, and Untagged Content", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  const pageBox = await page.getByTestId("pageview").boundingBox();
  await page.getByRole("tab", { name: "Windows" }).click();

  await page.getByTestId("ribbon-window-results").click();
  await expect(page.getByTestId("report-view")).toBeVisible();
  await expect(page.getByTestId("ribbon-window-results")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("report-list")).toBeFocused();

  await page.getByTestId("ribbon-window-table").click();
  await expect(page.getByTestId("table-editor")).toBeVisible();
  await expect(page.getByTestId("ribbon-window-table")).toHaveAttribute("aria-pressed", "true");

  await page.getByTestId("ribbon-window-content").click();
  await expect(page.getByTestId("content-view")).toBeVisible();
  await expect(page.getByTestId("ribbon-window-content")).toHaveAttribute("aria-pressed", "true");

  const still = await page.getByTestId("pageview").boundingBox();
  expect(Math.abs((still?.y ?? 0) - (pageBox?.y ?? 0))).toBeLessThan(2);
});

test("keyboard: ribbon tabs, a tag menu, F6, retag shortcuts, and settings typing", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await clickText(page, "Example table");
  await key(page, "j");
  expect(await focusedType(page)).toBe("P");

  const tabs = page.getByRole("tab", { name: "Insert Tag" });
  await tabs.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Convert Tag" })).toBeFocused();
  await expect(page.getByRole("tab", { name: "Convert Tag" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(page.getByRole("tab", { name: "Windows" })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(page.getByRole("tab", { name: "Insert Tag" })).toBeFocused();

  await page.getByTestId("ribbon-insert-standard").focus();
  await page.keyboard.press("ArrowDown");
  const menu = page.getByRole("menu", { name: "Standard tags" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Document" })).toBeFocused();
  await page.keyboard.press("2");
  expect(await focusedType(page)).toBe("P");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("ribbon-insert-standard")).toBeFocused();
  await expect(menu).toHaveCount(0);

  await page.keyboard.press("F6");
  await expect(page.getByTestId("pageview")).toBeFocused();
  await page.keyboard.press("F6");
  await expect(page.getByTestId("tree")).toBeFocused();
  await key(page, "2");
  expect(await focusedType(page)).toBe("H2");

  await page.getByRole("tab", { name: "Settings" }).click();
  const undoBefore = await page.evaluate(() => (window as unknown as { __app: { engine: { state: { canUndo: boolean } } } }).__app.engine.state.canUndo);
  await page.getByTestId("ribbon-reading-order").click();
  await expect(page.getByTestId("ribbon-reading-order")).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => (window as unknown as { __app: { engine: { state: { canUndo: boolean } } } }).__app.engine.state.canUndo)).toBe(undoBefore);
  await page.getByTestId("ribbon-doc-title").click();
  const title = page.getByTestId("meta-title");
  await expect(title).toBeFocused();
  await page.keyboard.type("p");
  expect(await focusedType(page)).toBe("H2");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("field-type")).toHaveValue("H2");
});

test("layout keeps the rightmost command reachable when the window is narrow", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  const wide = await page.getByTestId("ribbon").boundingBox();
  const app = await page.locator(".app").boundingBox();
  expect(wide && app && Math.abs(wide.width - app.width)).toBeLessThan(2);
  expect(wide!.y).toBeLessThan((await page.getByTestId("pageview").boundingBox())!.y);
  expect(wide!.y).toBeLessThan((await page.getByTestId("dock-right").boundingBox())!.y);

  await page.setViewportSize({ width: 480, height: 720 });
  const body = page.getByTestId("ribbon-body");
  await expect.poll(async () => body.evaluate((el) => el.scrollWidth > el.clientWidth + 8)).toBe(true);
  await body.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await expect(page.getByTestId("ribbon-create-tree")).toBeInViewport();
  expect((await page.getByTestId("pageview").boundingBox())!.height).toBeGreaterThan(200);
  expect((await page.getByTestId("dock-right").boundingBox())!.height).toBeGreaterThan(200);
});

test("layout at higher display scaling still reaches the rightmost command", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 700, height: 640 }, deviceScaleFactor: 1.5 });
  const page = await context.newPage();
  try {
    await openApp(page);
    await openFile(page, fixture("table.pdf"));
    const body = page.getByTestId("ribbon-body");
    await expect.poll(async () => body.evaluate((el) => el.scrollWidth > el.clientWidth + 8)).toBe(true);
    await body.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await expect(page.getByTestId("ribbon-create-tree")).toBeInViewport();
    expect((await page.getByTestId("pageview").boundingBox())!.height).toBeGreaterThan(120);
  } finally {
    await context.close();
  }
});

test.afterEach(async ({ page }, info) => {
  const v = page.video();
  await page.close();
  if (v && info.status === "passed") {
    mkdirSync(videoDir, { recursive: true });
    await v.saveAs(path.join(videoDir, `ribbon-${info.title.split(":")[0].replace(/\W+/g, "-").toLowerCase()}.webm`));
  }
});
