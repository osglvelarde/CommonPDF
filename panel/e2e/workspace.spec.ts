import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PdfModel } from "../src/pdf/model";
import { here, key, pause, size } from "./helpers";

const appHtml = pathToFileURL(path.join(here, "..", "dist", "index.html")).href;
const fixture = (name: string) => path.join(here, "..", "tests", "fixtures", name);

test.use({ viewport: size });

async function openApp(page: Page) {
  await page.goto(appHtml);
  await expect(page.getByTestId("start")).toBeVisible();
}

async function openFile(page: Page, file: string) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("start-open").click()]);
  await chooser.setFiles(file);
  await expect(page.locator(".page.rendered").first()).toBeVisible({ timeout: 20_000 });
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

async function chooseMenu(page: Page, tool: string, label: string) {
  const options = page.getByTestId(`dock-options-${tool}`);
  await options.focus();
  await page.keyboard.press("ArrowDown");
  const menu = page.getByTestId(`dock-menu-${tool}`);
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: label, exact: true }).click();
  await page.waitForTimeout(pause / 2);
}

test("dock Bookmarks left, Properties below Tags, and keep selection in sync", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await page.getByRole("tab", { name: "Windows" }).click();
  await page.getByTestId("ribbon-window-bookmarks").click();
  await expect(page.getByTestId("bookmarks-view")).toBeVisible();
  await chooseMenu(page, "bookmarks", "Dock Left");
  const bookmarks = await page.getByTestId("dock-panel-bookmarks").boundingBox();
  const pdf = await page.getByTestId("pageview").boundingBox();
  const tags = await page.getByTestId("dock-panel-tags").boundingBox();
  expect(bookmarks!.x).toBeLessThan(pdf!.x);
  expect(tags!.x).toBeGreaterThan(pdf!.x);

  await chooseMenu(page, "properties", "Group as Tab With Tags");
  await expect(page.getByTestId("dock-tab-properties")).toBeVisible();
  await chooseMenu(page, "properties", "Place Below Tags");
  const props = await page.getByTestId("dock-panel-properties").boundingBox();
  const tagsAgain = await page.getByTestId("dock-panel-tags").boundingBox();
  expect(props!.y).toBeGreaterThan(tagsAgain!.y);

  await page.getByTestId("tree").focus();
  await key(page, "j");
  const type = await focusedType(page);
  await expect(page.getByTestId("field-type")).toHaveValue(type!);
  await expect(page.getByTestId("sel-box").first()).toBeVisible();
});

test("float Bookmarks, build them, re-dock, and keep them after save", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await page.getByRole("tab", { name: "Windows" }).click();
  await page.getByTestId("ribbon-window-bookmarks").click();
  await chooseMenu(page, "bookmarks", "Float");
  const floating = page.locator(".dock-float");
  await expect(floating).toBeVisible();
  const handle = page.getByRole("button", { name: /Resize Bookmarks/ });
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(page.getByTestId("build-bookmarks")).toBeEnabled();
  await page.getByTestId("build-bookmarks").click();
  await expect(page.getByTestId("status")).toContainText(/bookmark/i);
  await chooseMenu(page, "bookmarks", "Dock Left");
  await expect(page.locator(".dock-float")).toHaveCount(0);

  await page.getByTestId("save").click();
  await expect(page.getByTestId("dirty")).toHaveCount(0);
  const file = await page.evaluate(() => (window as unknown as { __app: { host: { doc: { path: string } } } }).__app.host.doc.path);
  const saved = await PdfModel.load(await savedBytes(page, file));
  expect(saved.meta().bookmarks).toBeGreaterThan(0);
});

test("tab grouping keeps the tag selection, and layout changes stay out of undo", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await page.getByTestId("tree").focus();
  await key(page, "j");
  await key(page, "ArrowRight");
  await key(page, "j");
  const before = await focusedType(page);
  const expanded = await page.locator(".tree [aria-expanded='true']").count();
  expect(expanded).toBeGreaterThan(0);
  await page.getByRole("tab", { name: "Windows" }).click();
  await page.getByTestId("ribbon-window-bookmarks").click();
  await chooseMenu(page, "bookmarks", "Group as Tab With Tags");
  await expect(page.getByTestId("dock-tab-bookmarks")).toHaveAttribute("aria-selected", "true");
  await page.getByTestId("dock-tab-tags").click();
  expect(await focusedType(page)).toBe(before);
  await chooseMenu(page, "bookmarks", "Dock Left");
  expect(await focusedType(page)).toBe(before);
  expect(await page.locator(".tree [aria-expanded='true']").count()).toBe(expanded);

  await page.getByTestId("tree").focus();
  await key(page, "2");
  const edited = await focusedType(page);
  expect(edited).not.toBe(before);
  await expect(page.getByTestId("dirty")).toBeVisible();
  await chooseMenu(page, "bookmarks", "Dock Right");
  await expect(page.getByTestId("dirty")).toBeVisible();
  await page.getByTestId("tree").focus();
  await key(page, "Control+z");
  expect(await focusedType(page)).toBe(before);
});

test("close and reopen a floating panel, then restore the layout after reload", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await page.getByRole("tab", { name: "Windows" }).click();
  await page.getByTestId("ribbon-window-bookmarks").click();
  await chooseMenu(page, "bookmarks", "Float");
  await page.getByTestId("dock-close-bookmarks").click();
  await expect(page.getByTestId("dock-panel-bookmarks")).toHaveCount(0);
  await page.getByTestId("ribbon-window-bookmarks").click();
  await expect(page.locator(".dock-float")).toBeVisible();

  await page.reload();
  await expect(page.getByTestId("workspace")).toBeVisible();
  await expect(page.locator(".dock-float")).toBeVisible();
  await page.setViewportSize({ width: 520, height: 420 });
  await expect(page.getByTestId("dock-tab-bookmarks")).toBeInViewport();
});

test("keyboard moves Bookmarks left, places Properties below, resizes, and returns to the PDF", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await page.getByRole("tab", { name: "Windows" }).click();
  await page.getByTestId("ribbon-window-bookmarks").click();
  await page.getByTestId("dock-options-bookmarks").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Dock Left" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("dock-tab-bookmarks")).toBeFocused();
  const bookmarks = await page.getByTestId("dock-panel-bookmarks").boundingBox();
  const pdf = await page.getByTestId("pageview").boundingBox();
  expect(bookmarks!.x).toBeLessThan(pdf!.x);

  await page.keyboard.press("Escape");
  await page.getByTestId("dock-options-properties").focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Place Below Tags" }).click();
  const props = await page.getByTestId("dock-panel-properties").boundingBox();
  const tags = await page.getByTestId("dock-panel-tags").boundingBox();
  expect(props!.y).toBeGreaterThan(tags!.y);

  const split = page.getByTestId("splitter-right");
  await split.focus();
  const before = await page.getByTestId("dock-right").boundingBox();
  await page.keyboard.press("ArrowLeft");
  const after = await page.getByTestId("dock-right").boundingBox();
  expect(after!.width).toBeGreaterThan(before!.width);

  await page.keyboard.press("F6");
  await expect(page.getByTestId("pageview")).toBeFocused();
});

test("drag shows a docking preview and keeps search text when the panel moves", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await page.getByRole("tab", { name: "Windows" }).click();
  await page.getByTestId("ribbon-window-bookmarks").click();
  const tab = page.getByTestId("dock-tab-bookmarks");
  const box = await tab.boundingBox();
  await page.mouse.move(box!.x + 24, box!.y + 10);
  await page.mouse.down();
  await page.mouse.move(16, box!.y + 120, { steps: 10 });
  await expect(page.getByTestId("dock-preview")).toBeVisible();
  await page.mouse.up();
  const bookmarks = await page.getByTestId("dock-panel-bookmarks").boundingBox();
  const pdf = await page.getByTestId("pageview").boundingBox();
  expect(bookmarks!.x).toBeLessThan(pdf!.x);

  await page.getByTestId("ribbon-window-search").click();
  await page.getByTestId("search-input").fill("Heading");
  await chooseMenu(page, "search", "Dock Left");
  await expect(page.getByTestId("search-input")).toHaveValue("Heading");
});

test("reset workspace keeps unsaved tag edits", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await page.getByTestId("tree").focus();
  await key(page, "j");
  await key(page, "2");
  const edited = await focusedType(page);
  await expect(page.getByTestId("dirty")).toBeVisible();
  await page.getByRole("tab", { name: "Windows" }).click();
  await page.getByTestId("ribbon-window-bookmarks").click();
  await chooseMenu(page, "bookmarks", "Dock Left");
  await page.getByTestId("workspace-reset").click();
  await expect(page.getByTestId("dock-left")).toHaveCount(0);
  await expect(page.getByTestId("dock-panel-tags")).toBeVisible();
  await expect(page.getByTestId("dirty")).toBeVisible();
  expect(await focusedType(page)).toBe(edited);
});
