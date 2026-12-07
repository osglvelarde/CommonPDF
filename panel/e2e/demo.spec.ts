import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickBox, cursorScript, key, panelHtml, pause, size, videoDir } from "./helpers";

const focusedRow = (page: Page) => page.locator(".row.focused");

test("keyboard-first remediation in the demo shell", async ({ browser }) => {
  mkdirSync(videoDir, { recursive: true });
  const context = await browser.newContext({ viewport: size, recordVideo: { dir: videoDir, size } });
  await context.addInitScript(cursorScript);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(panelHtml);
  await expect(page.locator(".doc-name")).toContainText("era_registration");
  await page.waitForTimeout(pause * 2);

  // Tag Mode from the page view, then click-to-select on the page.
  const pageview = page.getByTestId("pageview");
  await pageview.hover({ position: { x: 300, y: 40 } });
  await pageview.click({ position: { x: 300, y: 40 } });
  await key(page, "Control+Alt+t");
  await expect(page.locator(".tagmode-banner")).toBeVisible();
  await expect(page.locator("button.mode.on")).toBeVisible();

  // One key retags: P -> H2.
  await clickBox(page, "Before you begin");
  await expect(focusedRow(page).locator(".tag")).toHaveText("P");
  await expect(page.locator(".box.hl", { hasText: "Before you begin" })).toBeVisible();
  await key(page, "2");
  await expect(focusedRow(page).locator(".tag")).toHaveText("H2");
  await expect(page.locator(".status")).toContainText("Tagged as H2");

  // J/K walk the reading order; the highlight follows on the page.
  await key(page, "j");
  await expect(page.locator(".box.hl", { hasText: "Have the following information ready:" })).toBeVisible();
  await key(page, "j");
  await key(page, "k");
  await expect(page.locator(".box.hl", { hasText: "Have the following information ready:" })).toBeVisible();

  // Alt text without touching the mouse: E opens the field, Enter saves and returns to the page.
  await clickBox(page, "eRA logo");
  await expect(focusedRow(page).locator(".tag")).toHaveText("Figure");
  await expect(focusedRow(page).locator(".issue-dot")).toBeVisible();
  await key(page, "e");
  const alt = page.locator(".field.editing textarea");
  await expect(alt).toBeFocused();
  await page.keyboard.type("eRA Commons logo", { delay: 40 });
  await key(page, "Enter");
  await expect(pageview).toBeFocused();
  await expect(focusedRow(page).locator(".issue-dot")).toHaveCount(0);

  // Undo / redo the alt text from the page.
  await key(page, "Control+z");
  await expect(focusedRow(page).locator(".issue-dot")).toBeVisible();
  await key(page, "Control+y");
  await expect(focusedRow(page).locator(".issue-dot")).toHaveCount(0);

  // X jumps to the next problem.
  await key(page, "x");
  const issueRow = focusedRow(page);
  await expect(issueRow.locator(".issue-dot")).toBeVisible();
  await page.waitForTimeout(pause);

  // Shortcut sheet from the page, Esc closes it.
  await key(page, "Shift+?");
  await expect(page.locator(".help")).toBeVisible();
  await page.waitForTimeout(pause * 2);
  await key(page, "Escape");
  await expect(page.locator(".help")).toHaveCount(0);

  // Leave Tag Mode with Esc on the page.
  await pageview.click({ position: { x: 20, y: 20 } });
  await key(page, "Escape");
  await expect(page.locator(".tagmode-banner")).toHaveCount(0);

  // Panel-side keyboard: arrows, retag with a key, command palette.
  const tree = page.getByTestId("tree");
  await tree.hover();
  await tree.focus();
  await key(page, "Home");
  await key(page, "ArrowDown");
  await key(page, "ArrowDown");
  await key(page, "/");
  await expect(page.locator(".palette input")).toBeFocused();
  await page.keyboard.type("blockq", { delay: 60 });
  await page.waitForTimeout(pause);
  await key(page, "Enter");
  await expect(focusedRow(page).locator(".tag")).toHaveText("BlockQuote");
  await key(page, "Control+z");
  await expect(focusedRow(page).locator(".tag")).not.toHaveText("BlockQuote");
  await page.waitForTimeout(pause * 2);

  expect(errors).toEqual([]);
  await context.close();
});
