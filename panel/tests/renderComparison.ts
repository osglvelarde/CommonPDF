import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

/** Render both PDFs in the same Chromium/PDF.js environment and compare RGBA pixels. */
export async function comparePdfPages(before: Uint8Array, after: Uint8Array) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("http://pdf-render.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({ contentType: "text/html", body: '<!doctype html><script type="module">import * as pdfjs from "/pdf.mjs"; window.pdfjsLib = pdfjs;</script>' });
      if (path === "/pdf.mjs" || path === "/pdf.worker.mjs") return route.fulfill({ contentType: "text/javascript", body: readFileSync(new URL(`../node_modules/pdfjs-dist/build${path}`, import.meta.url)) });
      return route.abort();
    });
    await page.goto("http://pdf-render.test/");
    await page.waitForFunction(() => !!(window as unknown as { pdfjsLib?: unknown }).pdfjsLib);
    return await page.evaluate(async ({ first, second }) => {
      const pdfjs = (window as unknown as { pdfjsLib: typeof import("pdfjs-dist") }).pdfjsLib;
      pdfjs.GlobalWorkerOptions.workerSrc = "http://pdf-render.test/pdf.worker.mjs";
      const render = async (data: number[]) => {
        const pdf = await pdfjs.getDocument({ data: new Uint8Array(data), useSystemFonts: true }).promise;
        const p = await pdf.getPage(1), viewport = p.getViewport({ scale: 1.5 });
        const canvas = document.createElement("canvas"); canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext("2d")!;
        await p.render({ canvas, canvasContext: context, viewport }).promise;
        return { width: canvas.width, height: canvas.height, pixels: context.getImageData(0, 0, canvas.width, canvas.height).data };
      };
      const a = await render(first), b = await render(second);
      let differentPixels = 0;
      for (let i = 0; i < Math.min(a.pixels.length, b.pixels.length); i += 4)
        if (a.pixels[i] !== b.pixels[i] || a.pixels[i + 1] !== b.pixels[i + 1] || a.pixels[i + 2] !== b.pixels[i + 2] || a.pixels[i + 3] !== b.pixels[i + 3]) differentPixels++;
      return { before: [a.width, a.height], after: [b.width, b.height], differentPixels };
    }, { first: Array.from(before), second: Array.from(after) });
  } finally { await browser.close(); }
}
