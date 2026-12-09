import type { Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const here = path.dirname(fileURLToPath(import.meta.url));
export const panelHtml = pathToFileURL(path.join(here, "..", "dist", "index.html")).href + "?demo";
export const videoDir = process.env.VIDEO_DIR ?? path.join(here, "..", "test-results", "video");
export const size = { width: 1400, height: 860 };
export const pause = Number(process.env.STEP_PAUSE ?? 450);

export const cursorScript = `
  window.addEventListener("DOMContentLoaded", () => {
    const c = document.createElement("div");
    c.id = "__cursor";
    Object.assign(c.style, {
      position: "fixed", left: "-40px", top: "-40px", width: "26px", height: "26px", borderRadius: "50%",
      background: "rgba(230,60,30,0.45)", border: "3px solid #d0201a", boxShadow: "0 0 0 2px #fff",
      pointerEvents: "none",
      zIndex: "2147483647", transform: "translate(-50%,-50%)", transition: "left 60ms, top 60ms"
    });
    document.body.appendChild(c);
    const k = document.createElement("div");
    k.id = "__keys";
    Object.assign(k.style, {
      position: "fixed", left: "16px", bottom: "16px", padding: "6px 12px", borderRadius: "6px",
      background: "rgba(20,24,33,0.85)", color: "#fff", font: "600 15px Segoe UI, sans-serif",
      pointerEvents: "none", zIndex: "2147483647", opacity: "0", transition: "opacity 150ms"
    });
    document.body.appendChild(k);
    let t;
    window.addEventListener("mousemove", (e) => { c.style.left = e.clientX + "px"; c.style.top = e.clientY + "px"; }, true);
    window.addEventListener("keydown", (e) => {
      if (["Control", "Alt", "Shift"].includes(e.key)) return;
      const parts = [];
      if (e.ctrlKey) parts.push("Ctrl"); if (e.altKey) parts.push("Alt"); if (e.shiftKey && e.key.length > 1) parts.push("Shift");
      parts.push(e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key);
      k.textContent = "Key: " + parts.join("+");
      k.style.opacity = "1"; clearTimeout(t); t = setTimeout(() => (k.style.opacity = "0"), 900);
    }, true);
  });
`;

export async function key(page: Page, chord: string) {
  await page.keyboard.press(chord);
  await page.waitForTimeout(pause);
}

export async function clickBox(page: Page, text: string) {
  const box = page.locator(".box", { hasText: text }).first();
  await box.hover();
  await page.waitForTimeout(pause / 2);
  await box.click();
  await page.waitForTimeout(pause);
}

