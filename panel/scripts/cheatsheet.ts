import { mkdirSync, writeFileSync } from "node:fs";
import { mergeKeymap } from "../src/keymap";
import { buildCheatSheet } from "../src/report";

const out = process.argv[2] ?? "dist/cheat-sheet.html";
const version = process.argv[3] ?? "dev";
mkdirSync(out.replace(/[\\/][^\\/]*$/, ""), { recursive: true });
writeFileSync(out, buildCheatSheet(mergeKeymap(null), version));
console.log(`cheat sheet: ${out}`);
