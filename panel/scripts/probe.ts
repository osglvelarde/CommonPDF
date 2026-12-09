// Round-trip check on real files: vite-node scripts/probe.ts file.pdf... (writes <name>.out.pdf to /tmp/probe)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { PdfModel } from "../src/pdf/model";
import type { TagNode } from "../src/model";

const count = (t: TagNode[]): number => t.reduce((n, x) => n + 1 + count(x.k ?? []), 0);
const sig = (t: TagNode[]): string => t.map((x) => `${x.t}${x.alt ? "!" : ""}${x.mc ?? 0}(${sig(x.k ?? [])})`).join(",");

mkdirSync("/tmp/probe", { recursive: true });
for (const file of process.argv.slice(2)) {
  const t0 = performance.now();
  try {
    const m = await PdfModel.load(new Uint8Array(readFileSync(file)));
    const t1 = performance.now();
    const tree = m.tree();
    let untagged = 0;
    let units = 0;
    for (let p = 0; p < Math.min(3, m.pages.length); p++) {
      untagged += m.untagged(p).length;
      units += m.pageUnits(p).length;
    }
    const info = m.contentInfo(0, 0);
    const t2 = performance.now();
    const out = await m.save();
    const t3 = performance.now();
    const name = `/tmp/probe/${basename(file, ".pdf")}.out.pdf`;
    writeFileSync(name, out);
    const m2 = await PdfModel.load(out);
    const same = sig(m2.tree()) === sig(tree);
    console.log(
      `${basename(file)} pages=${m.pages.length} tags=${count(tree)} units=${units} untagged=${untagged} info0=${info.length} ` +
        `load=${(t1 - t0).toFixed(0)}ms scan=${(t2 - t1).toFixed(0)}ms save=${(t3 - t2).toFixed(0)}ms size=${readFileSync(file).length}->${out.length} treeSame=${same} warn=${m.warnings.length}`,
    );
    if (info[0]) console.log("   first:", JSON.stringify(info.slice(0, 3).map((i) => [i.id, i.tx.slice(0, 40), +i.fs.toFixed(1)])));
  } catch (e) {
    console.log(`${basename(file)} ERROR ${(e as Error).stack}`);
  }
}
