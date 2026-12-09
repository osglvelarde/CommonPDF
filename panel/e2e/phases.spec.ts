import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickBox, cursorScript, key, panelHtml, pause, size, videoDir } from "./helpers";

const focusedRow = (page: Page) => page.locator(".row.focused");

async function click(page: Page, target: Locator) {
  await target.hover();
  await page.waitForTimeout(pause / 2);
  await target.click();
  await page.waitForTimeout(pause / 2);
}

async function typeInto(page: Page, target: Locator, text: string) {
  await click(page, target);
  await target.fill("");
  await page.keyboard.type(text, { delay: 30 });
  await key(page, "Enter");
}

test("phases 1-6: artifacts, structure, content, document, tables, checker, bulk and batch", async ({ browser }) => {
  mkdirSync(videoDir, { recursive: true });
  const context = await browser.newContext({ viewport: size, recordVideo: { dir: videoDir, size } });
  await context.addInitScript(cursorScript);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(panelHtml);
  await expect(page.locator(".doc-name")).toContainText("era_registration");
  await page.waitForTimeout(pause);

  // Phase 1 — artifact a running header from the page with one key, undo, redo.
  const pageview = page.getByTestId("pageview");
  await click(page, pageview);
  await key(page, "Control+Alt+t");
  await expect(page.locator(".tagmode-banner")).toBeVisible();
  const header = page.locator(".box", { hasText: "Updated 2026" }).first();
  await clickBox(page, "eRA Commons Registration · Updated 2026");
  await key(page, "Shift+A");
  await expect(header).toHaveClass(/artifact/);
  await expect(page.locator(".status")).toContainText("marked as artifact (Pagination)");
  await key(page, "Control+z");
  await expect(header).not.toHaveClass(/artifact/);
  await key(page, "Control+y");
  await expect(header).toHaveClass(/artifact/);

  // Wrap two paragraphs in a Sect: select, extend, W, type, Enter.
  await clickBox(page, "Individual applicants must register");
  await key(page, "Shift+j");
  await key(page, "w");
  await expect(page.locator(".palette input")).toBeFocused();
  await page.keyboard.type("sect", { delay: 60 });
  await key(page, "Enter");
  await expect(focusedRow(page).locator(".tag")).toHaveText("Sect");

  // Reading-order numbers on the page.
  await click(page, pageview);
  await key(page, "o");
  await expect(page.locator(".order-mark").first()).toBeVisible();
  await page.waitForTimeout(pause * 2);
  await key(page, "o");
  await expect(page.locator(".order-mark")).toHaveCount(0);
  await key(page, "Escape");

  // Phase 2 — untagged content: artifact the rule line and footer, tag a missed paragraph.
  await page.getByTestId("tree").focus();
  await key(page, "Alt+2");
  const list = page.getByTestId("content-list");
  await expect(list).toBeFocused();
  await expect(list.locator(".uc")).toHaveCount(2);
  await expect(page.locator(".box.chl")).toHaveCount(1);
  await key(page, "a");
  await expect(list.locator(".uc")).toHaveCount(1);
  await key(page, "Shift+A");
  await expect(list).toContainText("Everything on this page is tagged");
  await key(page, "]");
  await expect(page.getByTestId("content-page")).toHaveText("Page 2 of 2");
  await expect(list.locator(".uc")).toHaveCount(2);
  await key(page, "Shift+A");
  await expect(list.locator(".uc")).toHaveCount(1);
  await key(page, "p");
  await expect(list).toContainText("Everything on this page is tagged");
  await expect(page.locator(".box.untagged")).toHaveCount(0);

  // Document settings: title, language, display title, PDF/UA, tab order, role map, tooltip, bookmarks.
  await key(page, "Alt+3");
  const docView = page.getByTestId("document-view");
  await expect(docView).toBeVisible();
  await typeInto(page, page.getByTestId("meta-title"), "eRA Commons Registration Instructions");
  await typeInto(page, page.getByTestId("meta-lang"), "en-US");
  await click(page, page.getByTestId("meta-display"));
  await click(page, page.getByTestId("meta-pdfua"));
  await expect(page.getByTestId("meta-pdfua")).toHaveText("Claims PDF/UA-1");
  await click(page, page.getByTestId("meta-tabs"));
  await page.getByTestId("role-Body_Text").selectOption("P");
  await page.waitForTimeout(pause);
  await typeInto(page, page.getByTestId("tooltip-applicant.name"), "Applicant full name");
  await click(page, page.getByTestId("build-bookmarks"));
  await expect(page.locator(".status")).toContainText("bookmarks built");
  await expect(page.getByTestId("doc-issue-list")).toHaveCount(0);

  // Phase 4 — table editor: make the first row a header row with column scope.
  await key(page, "Alt+4");
  const grid = page.getByTestId("table-grid");
  await click(page, grid.locator("td").first());
  await key(page, "Shift+R");
  await expect(grid.locator("td.th")).toHaveCount(2);
  await expect(grid.locator("td.th").first()).toContainText("TH · Column");
  await key(page, "ArrowDown");
  await key(page, "ArrowRight");
  await expect(page.getByTestId("table-editor")).toContainText("2 columns");

  // Phase 3 — checker with a profile, manual checks, report.
  await key(page, "Alt+5");
  await page.getByTestId("profile").selectOption("wcag21");
  await page.waitForTimeout(pause);
  const reportList = page.getByTestId("report-list");
  await click(page, reportList.locator(".rr").first());
  for (let i = 0; i < 8; i++) {
    const manualFocused = await reportList.locator(".rr.focused[data-testid^=manual-]").count();
    if (manualFocused) break;
    await key(page, "j");
  }
  await key(page, "p");
  await key(page, "p");
  await key(page, "f");
  await expect(reportList.locator(".status-pill.pass")).toHaveCount(2);
  await expect(reportList.locator(".status-pill.fail")).toHaveCount(1);
  await key(page, "Control+Shift+e");
  await expect(page.getByTestId("opened-file")).toContainText("wcag21");

  // Phase 5 — bulk retag by font size, then batch-check a folder.
  await key(page, "Alt+6");
  await click(page, page.getByTestId("bulk-sizes").locator("summary"));
  await click(page, page.getByTestId("analyse-sizes"));
  await expect(page.getByTestId("size-table")).toBeVisible();
  await page.waitForTimeout(pause);
  await click(page, page.getByTestId("bulk-batch").locator("summary"));
  await click(page, page.getByTestId("batch-browse"));
  await expect(page.getByTestId("batch-folder")).toHaveValue("C:\\Remediation\\Incoming");
  await click(page, page.getByTestId("batch-start"));
  await expect(page.getByTestId("batch-table").locator("tbody tr")).toHaveCount(4);
  await click(page, page.getByTestId("batch-report"));
  await expect(page.getByTestId("opened-file")).toContainText("batch-");

  // Phase 6 — printable cheat sheet.
  await click(page, page.getByTestId("bulk-settings").locator("summary"));
  await click(page, page.getByTestId("cheat-sheet"));
  await expect(page.getByTestId("opened-file")).toContainText("cheat-sheet");

  // Find tags: Ctrl+F, filter, Enter jumps to the match.
  await key(page, "Alt+1");
  await page.getByTestId("tree").focus();
  await key(page, "Control+f");
  await expect(page.getByTestId("search-input")).toBeFocused();
  await page.keyboard.type("noalt", { delay: 60 });
  await expect(page.getByTestId("search-count")).toHaveText("1/1");
  await key(page, "Enter");
  await expect(focusedRow(page).locator(".tag")).toHaveText("Figure");
  await page.waitForTimeout(pause * 2);

  expect(errors).toEqual([]);
  await context.close();
});
