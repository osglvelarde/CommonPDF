// Timing of common edits on a large file: vite-node scripts/perf.ts file.pdf
import { readFileSync } from "node:fs";
import { PdfModel } from "../src/pdf/model";

const t = (label: string, fn: () => unknown) => {
  const t0 = performance.now();
  const r = fn();
  console.log(`${label}: ${(performance.now() - t0).toFixed(1)} ms`);
  return r;
};
const m = await PdfModel.load(new Uint8Array(readFileSync(process.argv[2])));
const tree = t("tree()", () => m.tree());
const info = t("contentInfo page 5", () => m.contentInfo(5, 5)) as Array<{ id: number }>;
const id = info[2]?.id ?? (tree as Array<{ id: number }>)[0].id;
t("setType", () => m.setType([id], "H2"));
t("snapshot", () => m.snapshot());
t("artifact", () => {
  try {
    m.artifact([id], "");
  } catch (e) {
    console.log(`  (${(e as Error).message})`);
  }
});
t("untagged page 5", () => m.untagged(5));
t("boxesOf", () => m.boxesOf(info[3]?.id ?? id));
t("hit", () => m.hit(5, 300, 400));
t("order()", () => m.order());
t("contentInfo all pages", () => m.contentInfo(0, m.pages.length - 1));
const t0 = performance.now();
await m.save();
console.log(`save: ${(performance.now() - t0).toFixed(0)} ms`);
