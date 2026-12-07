import { effectiveType, type ContentInfo, type TreeIndex, type UntaggedItem } from "./model";

export interface RepeatGroup {
  key: string;
  band: "header" | "footer";
  sample: string;
  pages: number[];
  /** Tagged content: tag ids. */
  ids: number[];
  /** Untagged content: page -> content paths. */
  untagged: Map<number, number[][]>;
}

/** Digits become # so "Page 3 of 12" matches "Page 4 of 12". */
export function normalizeRepeat(text: string): string {
  return text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
}

const PAGE_NUMBER = /^(page\s*)?#(\s*(of|\/)\s*#)?$/;

/**
 * Finds running headers and footers: text in the top or bottom band of the page
 * that repeats on at least `minShare` of the pages (page numbers always count).
 */
export function findRepeats(
  info: ContentInfo[],
  untagged: Map<number, UntaggedItem[]>,
  pages: number,
  opts: { band?: number; minShare?: number } = {},
): RepeatGroup[] {
  const band = opts.band ?? 0.09;
  const minShare = opts.minShare ?? 0.5;
  const groups = new Map<string, RepeatGroup>();
  const bandOf = (y?: number, h?: number): RepeatGroup["band"] | null => {
    if (y === undefined) return null;
    if (y <= band) return "header";
    if (y + (h ?? 0) >= 1 - band) return "footer";
    return null;
  };
  const touch = (text: string, b: RepeatGroup["band"], page: number) => {
    const key = `${b}:${normalizeRepeat(text)}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, band: b, sample: text, pages: [], ids: [], untagged: new Map() };
      groups.set(key, g);
    }
    if (!g.pages.includes(page)) g.pages.push(page);
    return g;
  };
  for (const c of info) {
    const b = bandOf(c.y, c.h);
    if (!b || !c.tx.trim()) continue;
    const g = touch(c.tx, b, c.pg);
    if (!g.ids.includes(c.id)) g.ids.push(c.id);
  }
  for (const [page, items] of untagged) {
    for (const it of items) {
      const b = bandOf(it.y, it.h);
      if (!b || !it.text?.trim()) continue;
      const g = touch(it.text, b, page);
      g.untagged.set(page, [...(g.untagged.get(page) ?? []), it.path]);
    }
  }
  const need = Math.max(2, Math.ceil(pages * minShare));
  return [...groups.values()]
    .filter((g) => g.pages.length >= need || (PAGE_NUMBER.test(normalizeRepeat(g.sample)) && g.pages.length >= Math.min(2, pages)))
    .sort((a, b) => b.pages.length - a.pages.length);
}

export interface SizeRow {
  size: number;
  count: number;
  chars: number;
  sample: string;
  ids: number[];
  suggested: string;
}

const RETAGGABLE = new Set(["P", "Span", "Div", "H", "H1", "H2", "H3", "H4", "H5", "H6", "NonStruct"]);

/**
 * Groups paragraph-like tags by font size. The size with the most characters is
 * treated as body text; larger sizes are suggested as H1, H2, … from the top.
 */
export function sizeTable(info: ContentInfo[], idx: TreeIndex): SizeRow[] {
  const bySize = new Map<number, SizeRow>();
  const seen = new Set<number>();
  for (const c of info) {
    const n = idx.byId.get(c.id);
    if (!n || seen.has(c.id) || !RETAGGABLE.has(effectiveType(n)) || !c.fs) continue;
    seen.add(c.id);
    const size = Math.round(c.fs * 2) / 2;
    const row = bySize.get(size) ?? { size, count: 0, chars: 0, sample: "", ids: [], suggested: "" };
    row.count++;
    row.chars += c.tx.length;
    if (!row.sample && c.tx.trim()) row.sample = c.tx.slice(0, 60);
    row.ids.push(c.id);
    bySize.set(size, row);
  }
  const rows = [...bySize.values()].sort((a, b) => b.size - a.size);
  if (!rows.length) return rows;
  const body = rows.reduce((a, b) => (b.chars > a.chars ? b : a));
  let level = 1;
  for (const r of rows) {
    if (r.size > body.size + 0.5 && level <= 6 && r.chars / Math.max(1, r.count) < 160) r.suggested = `H${level++}`;
    else if (r.size <= body.size + 0.5) r.suggested = "P";
    else r.suggested = "";
  }
  return rows;
}

// ---------- fix templates ----------

export interface TemplateRule {
  match: "starts" | "exact" | "contains" | "regex";
  pattern: string;
  type?: string;
  alt?: string;
  lang?: string;
  artifact?: boolean;
}

export interface FixTemplate {
  name: string;
  rules: TemplateRule[];
}

export function ruleMatches(rule: TemplateRule, text: string): boolean {
  const t = text.trim();
  const p = rule.pattern;
  if (!p) return false;
  switch (rule.match) {
    case "starts": return t.toLowerCase().startsWith(p.toLowerCase());
    case "exact": return t.toLowerCase() === p.toLowerCase();
    case "contains": return t.toLowerCase().includes(p.toLowerCase());
    case "regex":
      try {
        return new RegExp(p, "i").test(t);
      } catch {
        return false;
      }
  }
}

export interface TemplateHit {
  id: number;
  text: string;
  rule: TemplateRule;
}

/** First matching rule for each tag, in reading order. */
export function matchTemplate(tpl: FixTemplate, info: ContentInfo[]): TemplateHit[] {
  const text = new Map<number, string>();
  for (const c of info) text.set(c.id, text.has(c.id) ? `${text.get(c.id)} ${c.tx}` : c.tx);
  const hits: TemplateHit[] = [];
  for (const [id, tx] of text) {
    const rule = tpl.rules.find((r) => ruleMatches(r, tx));
    if (rule) hits.push({ id, text: tx, rule });
  }
  return hits;
}

export function parseTemplate(json: string): FixTemplate {
  const v = JSON.parse(json) as Partial<FixTemplate>;
  if (!v || typeof v !== "object" || !Array.isArray(v.rules)) throw new Error("Template needs a rules array");
  return {
    name: String(v.name ?? "Untitled"),
    rules: v.rules
      .filter((r) => r && typeof r.pattern === "string")
      .map((r) => ({ match: (["starts", "exact", "contains", "regex"].includes(r.match) ? r.match : "starts") as TemplateRule["match"], pattern: r.pattern, type: r.type || undefined, alt: r.alt || undefined, lang: r.lang || undefined, artifact: !!r.artifact })),
  };
}
