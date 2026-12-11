import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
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

/** Bytes the app wrote for a path in its in-memory file system. */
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
  await page.mouse.move(x, y, { steps: 12 });
  await page.waitForTimeout(pause / 2);
  await page.mouse.click(x, y);
  await page.waitForTimeout(pause);
}

test("shows an update when GitHub has a newer installer", async ({ page }) => {
  await page.route("https://api.github.com/repos/osglvelarde/CommonPDF/releases/latest", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        tag_name: "v9.9.9",
        assets: [
          {
            name: "CommonPDF-Setup-9.9.9.exe",
            browser_download_url: "https://github.com/osglvelarde/CommonPDF/releases/download/v9.9.9/CommonPDF-Setup-9.9.9.exe",
          },
        ],
      }),
    }),
  );
  await openApp(page);
  await page.getByRole("tab", { name: "Settings" }).click();
  const button = page.getByTestId("update");
  await expect(button).toHaveText("Update to 9.9.9");
  await button.hover();
  await page.waitForTimeout(pause);
  await button.click();
  await expect(page.getByTestId("app-error")).toContainText("can't install updates");
});

test("tagged PDF: click to select, retag, undo, document settings, save", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await expect(page.getByTestId("file-name")).toHaveText("table.pdf");

  await clickText(page, "Example table");
  expect(await focusedType(page)).toBe("H1");
  await expect(page.getByTestId("sel-box").first()).toBeVisible();

  await key(page, "j");
  expect(await focusedType(page)).toBe("P");
  await key(page, "2");
  expect(await focusedType(page)).toBe("H2");
  await expect(page.getByTestId("dirty")).toBeVisible();
  await key(page, "Control+z");
  expect(await focusedType(page)).toBe("P");
  await key(page, "Control+y");
  expect(await focusedType(page)).toBe("H2");

  await key(page, "Alt+3");
  const title = page.getByTestId("meta-title");
  await title.hover();
  await title.click();
  await title.fill("Example data table");
  await key(page, "Enter");
  const lang = page.getByTestId("meta-lang");
  await lang.click();
  await lang.fill("en-US");
  await key(page, "Enter");
  await page.getByTestId("meta-display").check();
  await page.waitForTimeout(pause);

  await page.getByTestId("save").hover();
  await key(page, "Control+s");
  await expect(page.getByTestId("dirty")).toHaveCount(0);
  await expect(page.getByTestId("status")).toContainText("Saved table.pdf");

  const saved = await PdfModel.load(await savedBytes(page, "/files/table.pdf"));
  const types: string[] = [];
  const walk = (n: { t: string; k?: unknown[] }) => {
    types.push(n.t);
    (n.k as Array<typeof n> | undefined)?.forEach(walk);
  };
  saved.tree().forEach(walk);
  expect(types.slice(0, 4)).toEqual(["Sect", "H1", "H2", "P"]);
  expect(saved.meta()).toMatchObject({ title: "Example data table", lang: "en-US", displayDocTitle: true });
  await page.waitForTimeout(800);
});

test("opens a second PDF without retaining the first page viewport", async ({ page }) => {
  await openApp(page);
  await openFile(page, fixture("table.pdf"));
  await expect(page.getByTestId("file-name")).toHaveText("table.pdf");

  const open = page.getByTestId("open");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), open.click()]);
  await chooser.setFiles({ name: "second-table.pdf", mimeType: "application/pdf", buffer: readFileSync(fixture("table.pdf")) });

  await expect(page.getByTestId("file-name")).toHaveText("second-table.pdf");
  await expect(page.locator(".page.rendered").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("page-0")).toBeVisible();
});

test("untagged PDF: create the tag tree, tag content from the Content view, undo, save", async ({ page }) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([612, 792]);
  p.drawText("Quarterly report", { x: 72, y: 700, size: 26, font });
  p.drawText("Sales grew in every region this quarter.", { x: 72, y: 650, size: 13, font });
  p.drawRectangle({ x: 72, y: 630, width: 468, height: 2 });
  p.drawText("Page 1", { x: 290, y: 40, size: 9, font });
  const buffer = Buffer.from(await doc.save());

  await openApp(page);
  await openFile(page, { name: "untagged.pdf", mimeType: "application/pdf", buffer });
  await expect(page.getByTestId("untagged-doc")).toBeVisible();
  const init = page.getByTestId("init-tags");
  await init.hover();
  await page.waitForTimeout(pause);
  await init.click();
  await expect(page.getByTestId("content-view")).toBeVisible();
  const items = page.locator(".content-list .uc");
  await expect(items).toHaveCount(4);
  await expect(page.locator(".app-pages .box.untagged")).toHaveCount(4);

  await page.getByTestId("content-list").focus();
  await key(page, "1");
  await expect(items).toHaveCount(3);
  await key(page, "Enter");
  await expect(items).toHaveCount(2);
  await key(page, "a");
  await expect(items).toHaveCount(1);
  await key(page, "Shift+a");
  await expect(page.getByTestId("content-list")).toContainText("Everything on this page is tagged");

  await key(page, "Control+z");
  await expect(items).toHaveCount(1);
  await key(page, "Control+y");
  await expect(page.getByTestId("content-list")).toContainText("Everything on this page is tagged");

  await key(page, "Alt+1");
  await expect(page.locator(".tree .row")).toHaveCount(4);
  await key(page, "Control+s");
  await expect(page.getByTestId("dirty")).toHaveCount(0);

  const saved = await PdfModel.load(await savedBytes(page, "/files/untagged.pdf"));
  expect(saved.tagged).toBe(true);
  expect(saved.tree()[0].k!.map((n) => n.t)).toEqual(["H1", "P"]);
  expect(saved.contentInfo(0, 0).map((c) => c.tx)).toEqual(["Quarterly report", "Sales grew in every region this quarter."]);
  expect(saved.untagged(0)).toEqual([]);
  await page.waitForTimeout(800);
});

test.afterEach(async ({ page }, info) => {
  const v = page.video();
  await page.close();
  if (v && info.status === "passed") {
    mkdirSync(videoDir, { recursive: true });
    await v.saveAs(path.join(videoDir, `app-${info.title.split(":")[0].replace(/\W+/g, "-").toLowerCase()}.webm`));
  }
});
