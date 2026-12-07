import { effectiveType, isStandard, type DocMeta, type FontInfo, type TagNode, type TreeIndex, ROOT } from "./model";

export type Severity = "error" | "warning";

export type ProfileId = "pdfua" | "wcag20" | "wcag21" | "wcag22" | "s508" | "hhs";

export interface Profile {
  id: ProfileId;
  label: string;
  short: string;
}

export const PROFILES: Profile[] = [
  { id: "pdfua", label: "PDF/UA-1 (Matterhorn Protocol)", short: "PDF/UA" },
  { id: "wcag20", label: "WCAG 2.0 AA", short: "WCAG 2.0" },
  { id: "wcag21", label: "WCAG 2.1 AA", short: "WCAG 2.1" },
  { id: "wcag22", label: "WCAG 2.2 AA", short: "WCAG 2.2" },
  { id: "s508", label: "Section 508 (WCAG 2.0 AA + PDF/UA)", short: "508" },
  { id: "hhs", label: "HHS PDF checklist", short: "HHS" },
];

export interface RuleInfo {
  id: string;
  title: string;
  /** Matterhorn checkpoint or section. */
  ua?: string;
  /** WCAG success criteria. */
  wcag?: string[];
  hhs?: boolean;
  /** Only reported for these profiles (otherwise derived from ua/wcag/hhs). */
  only?: ProfileId[];
  fix: string;
}

export const RULES: Record<string, RuleInfo> = {
  "doc-untagged": { id: "doc-untagged", title: "Document is not tagged", ua: "01", wcag: ["1.3.1"], hhs: true, fix: "Tag the document (Acrobat Autotag, then fix here) or build tags from the Content view." },
  "doc-marked": { id: "doc-marked", title: "MarkInfo /Marked is not true", ua: "06", wcag: ["1.3.1"], fix: "Document view › Marked as tagged." },
  "doc-suspects": { id: "doc-suspects", title: "MarkInfo /Suspects is true", ua: "01", fix: "Review the tags, then save; Acrobat clears the flag when tags are fixed." },
  "doc-title": { id: "doc-title", title: "Document has no title", ua: "06-003", wcag: ["2.4.2"], hhs: true, fix: "Document view › Title." },
  "doc-display-title": { id: "doc-display-title", title: "Title bar shows the file name, not the title", ua: "07-001", wcag: ["2.4.2"], hhs: true, fix: "Document view › Show title in the window bar." },
  "doc-lang": { id: "doc-lang", title: "Document language is not set", ua: "11-006", wcag: ["3.1.1"], hhs: true, fix: "Document view › Language." },
  "lang-invalid": { id: "lang-invalid", title: "Language code is not a valid BCP 47 tag", ua: "11", wcag: ["3.1.1", "3.1.2"], hhs: true, fix: "Use a code such as en-US or es-PE." },
  "doc-pdfua": { id: "doc-pdfua", title: "No PDF/UA identifier in the metadata", ua: "06-002", only: ["pdfua", "s508"], fix: "Document view › Claim PDF/UA-1." },
  "doc-tabs": { id: "doc-tabs", title: "Pages with annotations do not use structure tab order", ua: "28", wcag: ["2.4.3"], hhs: true, fix: "Document view › Set tab order to structure on all pages." },
  "doc-bookmarks": { id: "doc-bookmarks", title: "Long document has no bookmarks", wcag: ["2.4.5"], hhs: true, fix: "Document view › Build bookmarks from headings." },
  "doc-filename": { id: "doc-filename", title: "File name has spaces or special characters", only: ["hhs"], hhs: true, fix: "Rename the file using letters, numbers, - and _ only." },
  "font-embed": { id: "font-embed", title: "Font is not embedded", ua: "31", fix: "Embed the font (Acrobat Preflight › Embed missing fonts)." },
  "annot-untagged": { id: "annot-untagged", title: "Annotation is not in the tag tree", ua: "28", wcag: ["1.3.1", "4.1.2"], hhs: true, fix: "Tag the annotation (Link or Annot tag) or delete it." },
  "field-tooltip": { id: "field-tooltip", title: "Form field has no tooltip (accessible name)", ua: "28", wcag: ["1.3.1", "3.3.2", "4.1.2"], hhs: true, fix: "Document view › Form fields › Tooltip." },
  "untagged-content": { id: "untagged-content", title: "Content is neither tagged nor an artifact", ua: "01", wcag: ["1.3.1"], hhs: true, fix: "Content view: tag it (T) or mark it as an artifact (A)." },
  "role-map": { id: "role-map", title: "Tag is not standard and not role-mapped", ua: "02", wcag: ["1.3.1"], fix: "Retag, or role-map the custom tag in the Document view." },
  "role-map-standard": { id: "role-map-standard", title: "A standard tag is remapped", ua: "02", fix: "Remove the role-map entry for the standard tag." },
  "role-map-cycle": { id: "role-map-cycle", title: "Role map contains a cycle", ua: "02", fix: "Remove one of the role-map entries in the cycle." },
  "alt-missing": { id: "alt-missing", title: "Figure has no alternate text", ua: "13-004", wcag: ["1.1.1"], hhs: true, fix: "Select it and press E, or mark it as an artifact (A) if decorative." },
  "alt-placeholder": { id: "alt-placeholder", title: "Alternate text looks like a placeholder or file name", wcag: ["1.1.1"], hhs: true, fix: "Describe the image's purpose." },
  "alt-long": { id: "alt-long", title: "Alternate text is very long", wcag: ["1.1.1"], fix: "Keep alt short; put long descriptions in the text." },
  "formula-alt": { id: "formula-alt", title: "Formula has no alternate text", ua: "17", wcag: ["1.1.1"], hhs: true, fix: "Add alternate text describing the formula." },
  "heading-first": { id: "heading-first", title: "First heading is not H1", ua: "14-002", wcag: ["1.3.1", "2.4.6"], hhs: true, fix: "Retag the first heading as H1." },
  "heading-skip": { id: "heading-skip", title: "Heading level is skipped", ua: "14-003", wcag: ["1.3.1"], hhs: true, fix: "Use the next level down." },
  "heading-mixed": { id: "heading-mixed", title: "Both H and H1–H6 headings are used", ua: "14", fix: "Use numbered headings only." },
  "empty": { id: "empty", title: "Empty tag", wcag: ["1.3.1"], fix: "Delete it (Del) or move content into it." },
  "nesting": { id: "nesting", title: "Tag is nested incorrectly", ua: "09", wcag: ["1.3.1"], hhs: true, fix: "Move or wrap tags so lists and tables follow the standard structure." },
  "table-headers": { id: "table-headers", title: "Table has no header cells", ua: "15", wcag: ["1.3.1"], hhs: true, fix: "Table editor: select header cells and press H." },
  "table-scope": { id: "table-scope", title: "Header cell has no scope", ua: "15-003", wcag: ["1.3.1"], hhs: true, fix: "Table editor: press S on the header cell." },
  "table-irregular": { id: "table-irregular", title: "Table rows have different numbers of columns", ua: "15", wcag: ["1.3.1"], hhs: true, fix: "Table editor: fix row and column spans." },
  "list-items": { id: "list-items", title: "List item has no label or body", ua: "16", wcag: ["1.3.1"], fix: "Wrap item text in LBody (and the bullet in Lbl)." },
  "link-annot": { id: "link-annot", title: "Link tag has no link annotation", ua: "28", wcag: ["2.4.4"], fix: "Tag the link annotation inside it, or retag as Span." },
  "link-text": { id: "link-text", title: "Link has no text or alternate text", wcag: ["2.4.4"], hhs: true, fix: "Add alternate text that describes the destination." },
};

const WCAG20 = new Set(["1.1.1", "1.3.1", "1.3.2", "1.3.3", "1.4.1", "1.4.3", "1.4.5", "2.1.1", "2.4.1", "2.4.2", "2.4.3", "2.4.4", "2.4.5", "2.4.6", "3.1.1", "3.1.2", "3.3.1", "3.3.2", "4.1.2"]);
const WCAG21 = new Set([...WCAG20, "1.3.4", "1.3.5", "1.4.10", "1.4.11", "1.4.12", "1.4.13"]);
const WCAG22 = new Set([...WCAG21, "2.4.11", "3.3.7", "3.3.8"]);

export function ruleApplies(rule: RuleInfo, profile: ProfileId): boolean {
  if (rule.only) return rule.only.includes(profile);
  const wcag = rule.wcag ?? [];
  switch (profile) {
    case "pdfua": return !!rule.ua;
    case "wcag20": return wcag.some((c) => WCAG20.has(c));
    case "wcag21": return wcag.some((c) => WCAG21.has(c));
    case "wcag22": return wcag.some((c) => WCAG22.has(c));
    case "s508": return !!rule.ua || wcag.some((c) => WCAG20.has(c));
    case "hhs": return !!rule.hhs;
  }
}

export interface Issue {
  /** Tag id, or 0 for document-level issues. */
  id: number;
  severity: Severity;
  rule: string;
  message: string;
  page?: number;
}

export interface CheckContext {
  meta?: DocMeta | null;
  fonts?: FontInfo[] | null;
  name?: string;
  tagged?: boolean;
  /** Untagged content items per scanned page. */
  untagged?: Map<number, number>;
}

const TABLE_ROW_PARENTS = new Set(["Table", "THead", "TBody", "TFoot"]);
const PLACEHOLDER_ALT = /^(image|img|picture|graphic|figure|photo|logo|icon)\s*\d*$/i;
const FILENAME_ALT = /\.(png|jpe?g|gif|bmp|tiff?|svg|emf|wmf)$/i;
const BCP47 = /^[a-z]{2,3}(-[A-Za-z]{4})?(-([A-Za-z]{2}|\d{3}))?(-[A-Za-z0-9]{5,8})*$/i;

export function validLang(code: string): boolean {
  return BCP47.test(code.trim()) || /^x-[a-z0-9-]+$/i.test(code.trim());
}

function hasDescendantOfType(n: TagNode, types: Set<string>): boolean {
  for (const k of n.k ?? []) {
    if (types.has(effectiveType(k)) || hasDescendantOfType(k, types)) return true;
  }
  return false;
}

function rowsOf(table: TagNode): TagNode[] {
  const rows: TagNode[] = [];
  for (const k of table.k ?? []) {
    const t = effectiveType(k);
    if (t === "TR") rows.push(k);
    else if (t === "THead" || t === "TBody" || t === "TFoot") rows.push(...(k.k ?? []).filter((r) => effectiveType(r) === "TR"));
  }
  return rows;
}

/** Column count of each row, accounting for row and column spans. */
export function tableWidths(table: TagNode): number[] {
  const rows = rowsOf(table);
  const carry: number[] = [];
  return rows.map((r) => {
    let width = 0;
    const cells = (r.k ?? []).filter((c) => ["TH", "TD"].includes(effectiveType(c)));
    let col = 0;
    for (const c of cells) {
      while ((carry[col] ?? 0) > 0) {
        carry[col]--;
        col++;
        width++;
      }
      const cs = c.cs ?? 1;
      const rs = c.rs ?? 1;
      for (let i = 0; i < cs; i++) carry[col + i] = rs - 1;
      col += cs;
      width += cs;
    }
    while (col < carry.length) {
      if ((carry[col] ?? 0) > 0) {
        carry[col]--;
        width++;
      }
      col++;
    }
    return width;
  });
}

/** Runs every automatic rule. Tag-level rules run on each edit; document-level rules need `ctx.meta`. */
export function runChecks(idx: TreeIndex, ctx: CheckContext = {}): Issue[] {
  const issues: Issue[] = [];
  let lastHeading = 0;
  let seenHeading = false;
  let usesH = false;
  let usesHn = false;

  for (const id of idx.order) {
    const n = idx.byId.get(id)!;
    const type = effectiveType(n);
    const parentId = idx.parent.get(id) ?? ROOT;
    const parentType = parentId === ROOT ? "" : effectiveType(idx.byId.get(parentId)!);
    const add = (severity: Severity, rule: string, message: string) => issues.push({ id, severity, rule, message, page: n.pg });

    if (!isStandard(type)) add("error", "role-map", `"${n.t}" is not a standard tag and is not role-mapped to one`);

    if (type === "Figure") {
      if (!n.alt && !n.act) add("error", "alt-missing", "Figure has no alternate text");
      else if (n.alt && (FILENAME_ALT.test(n.alt.trim()) || PLACEHOLDER_ALT.test(n.alt.trim())))
        add("warning", "alt-placeholder", `Alternate text "${n.alt}" looks like a placeholder or file name`);
      else if (n.alt && n.alt.length > 300) add("warning", "alt-long", `Alternate text is ${n.alt.length} characters long`);
    }
    if (type === "Formula" && !n.alt && !n.act) add("error", "formula-alt", "Formula has no alternate text");

    if (n.lang && !validLang(n.lang)) add("error", "lang-invalid", `"${n.lang}" is not a valid language code`);

    if (type === "H") usesH = true;
    const headingMatch = /^H([1-6])$/.exec(type);
    if (headingMatch) {
      usesHn = true;
      const level = Number(headingMatch[1]);
      if (!seenHeading && level !== 1) add("warning", "heading-first", `First heading is ${type}, expected H1`);
      else if (seenHeading && level > lastHeading + 1) add("warning", "heading-skip", `Heading level skips from H${lastHeading} to ${type}`);
      seenHeading = true;
      lastHeading = level;
    }

    const empty = !n.k?.length && !n.mc && !n.ob;
    if (empty && type !== "Document" && type !== "Figure") add("warning", "empty", `Empty ${n.t} tag (no content)`);

    if (type === "Table") {
      if (!hasDescendantOfType(n, new Set(["TH"]))) add("warning", "table-headers", "Table has no header cells (TH)");
      const widths = tableWidths(n);
      if (widths.length > 1 && new Set(widths).size > 1)
        add("error", "table-irregular", `Rows have ${[...new Set(widths)].join(", ")} columns`);
    }
    if (type === "TH" && !n.sc && parentType === "TR") add("warning", "table-scope", "Header cell has no Scope (Row, Column or Both)");
    if (type === "TR" && !TABLE_ROW_PARENTS.has(parentType)) add("error", "nesting", "TR must be inside Table, THead, TBody or TFoot");
    if ((type === "TH" || type === "TD") && parentType !== "TR") add("error", "nesting", `${type} must be inside TR`);
    if (type === "LI" && parentType !== "L") add("error", "nesting", "LI must be inside L");
    if (type === "LI" && !(n.k ?? []).some((k) => ["LBody", "Lbl"].includes(effectiveType(k))))
      add("warning", "list-items", "List item has no Lbl or LBody");
    if ((type === "Lbl" || type === "LBody") && parentType !== "LI" && !(type === "Lbl" && parentType === "TOCI"))
      add("error", "nesting", `${type} must be inside LI`);
    if (type === "L") {
      const bad = (n.k ?? []).find((k) => !["LI", "Caption", "L"].includes(effectiveType(k)));
      if (bad) add("error", "nesting", `L contains ${bad.t}; only LI and Caption are allowed`);
    }
    if (type === "Link") {
      if (!n.ob) add("warning", "link-annot", "Link tag has no link annotation");
      if (!n.mc && !n.alt && !hasDescendantOfType(n, new Set(["Span"]))) add("warning", "link-text", "Link has no visible text or alternate text");
    }
  }
  if (usesH && usesHn) {
    const first = idx.order.find((id) => effectiveType(idx.byId.get(id)!) === "H");
    if (first !== undefined) issues.push({ id: first, severity: "warning", rule: "heading-mixed", message: "Document mixes H with H1–H6" });
  }

  issues.push(...documentIssues(ctx, idx.order.length));
  return issues;
}

function documentIssues(ctx: CheckContext, tagCount: number): Issue[] {
  const out: Issue[] = [];
  const add = (severity: Severity, rule: string, message: string, page?: number) => out.push({ id: 0, severity, rule, message, page });
  if (ctx.tagged === false || (ctx.tagged === undefined && ctx.meta && tagCount === 0)) add("error", "doc-untagged", "The document has no tag tree");
  if (ctx.name && /[^A-Za-z0-9._-]/.test(ctx.name)) add("warning", "doc-filename", `File name "${ctx.name}" has spaces or special characters`);
  const m = ctx.meta;
  if (m) {
    if (!m.marked) add("error", "doc-marked", "MarkInfo /Marked is not set to true");
    if (m.suspects) add("warning", "doc-suspects", "MarkInfo /Suspects is true");
    if (!m.title.trim()) add("error", "doc-title", "No document title");
    if (!m.displayDocTitle) add("error", "doc-display-title", "DisplayDocTitle is not true");
    if (!m.lang.trim()) add("error", "doc-lang", "No document language");
    else if (!validLang(m.lang)) add("error", "lang-invalid", `Document language "${m.lang}" is not a valid code`);
    if (!m.pdfua) add("error", "doc-pdfua", "No pdfuaid:part in the XMP metadata");
    if (m.tabsMissing.length)
      add("error", "doc-tabs", `${m.tabsMissing.length} page(s) with annotations lack /Tabs /S (first: page ${m.tabsMissing[0] + 1})`, m.tabsMissing[0]);
    if (m.pages > 20 && m.bookmarks === 0) add("warning", "doc-bookmarks", `${m.pages} pages and no bookmarks`);
    else if (m.pages > 9 && m.bookmarks === 0) out.push({ id: 0, severity: "warning", rule: "doc-bookmarks", message: `${m.pages} pages and no bookmarks (HHS requires them over 9 pages)` });
    for (const a of m.untaggedAnnots.slice(0, 200)) add("error", "annot-untagged", `${a.subtype} annotation on page ${a.pg + 1} is not tagged`, a.pg);
    for (const f of m.fields) if (!f.tu.trim()) add("error", "field-tooltip", `Field "${f.name}" has no tooltip`, f.pg);
    const roles = m.roleMap ?? {};
    for (const [from, to] of Object.entries(roles)) {
      if (isStandard(from)) add("warning", "role-map-standard", `Standard tag ${from} is remapped to ${to}`);
      const seen = new Set([from]);
      let cur = to;
      while (roles[cur] && !seen.has(cur)) {
        seen.add(cur);
        cur = roles[cur];
      }
      if (seen.has(cur) && roles[cur]) add("error", "role-map-cycle", `Role map cycle starting at ${from}`);
    }
  }
  for (const f of ctx.fonts ?? []) if (!f.embedded) add("error", "font-embed", `Font ${f.name} (${f.subtype}) is not embedded`);
  if (ctx.untagged) {
    let total = 0;
    let firstPage: number | undefined;
    for (const [pg, count] of [...ctx.untagged.entries()].sort((a, b) => a[0] - b[0])) {
      total += count;
      if (count && firstPage === undefined) firstPage = pg;
    }
    if (total) add("error", "untagged-content", `${total} untagged content item(s) on the scanned pages`, firstPage);
  }
  return out;
}

export function issuesFor(issues: Issue[], profile: ProfileId): Issue[] {
  return issues.filter((i) => {
    const r = RULES[i.rule];
    if (!r) return true;
    if (i.rule === "doc-bookmarks" && profile !== "hhs" && /HHS/.test(i.message)) return false;
    return ruleApplies(r, profile);
  });
}

// ---------- manual checklist ----------

export type ManualStatus = "untested" | "pass" | "fail" | "na";

export interface ManualItem {
  id: string;
  title: string;
  how: string;
  wcag?: string;
  ua?: string;
  hhs?: boolean;
  minWcag?: "2.0" | "2.1" | "2.2";
}

export const MANUAL_ITEMS: ManualItem[] = [
  { id: "m-order", title: "Reading order is logical", how: "Turn on the reading-order overlay (O in the Tags view) and follow the numbers.", wcag: "1.3.2", ua: "09", hhs: true },
  { id: "m-alt", title: "Alternate text is accurate and meaningful", how: "Step through figures with X; each alt should convey the image's purpose.", wcag: "1.1.1", ua: "13", hhs: true },
  { id: "m-artifacts", title: "Decorative content is marked as artifact", how: "Check borders, background images, headers, footers and page numbers.", wcag: "1.3.1", ua: "01", hhs: true },
  { id: "m-headings", title: "Headings describe the content that follows", how: "Read the heading outline in the Document view.", wcag: "2.4.6", ua: "14", hhs: true },
  { id: "m-tables", title: "Table headers and scopes are correct", how: "Open each table in the Table editor (Alt+4).", wcag: "1.3.1", ua: "15", hhs: true },
  { id: "m-lists", title: "Lists are tagged as lists", how: "Bulleted and numbered text uses L / LI / Lbl / LBody.", wcag: "1.3.1", ua: "16", hhs: true },
  { id: "m-links", title: "Link purpose is clear from the text", how: "Links like \"click here\" need alt text that names the destination.", wcag: "2.4.4", hhs: true },
  { id: "m-contrast", title: "Text contrast is at least 4.5:1 (3:1 for large text)", how: "Use a colour contrast analyser on body text, tables and charts.", wcag: "1.4.3", hhs: true },
  { id: "m-color", title: "Colour is not the only way information is conveyed", how: "Check charts, required-field markers and status colours.", wcag: "1.4.1", hhs: true },
  { id: "m-sensory", title: "Instructions do not rely on shape, size or position only", how: "Look for \"see the box on the right\" or \"click the green button\".", wcag: "1.3.3" },
  { id: "m-images-text", title: "No images of text (except logos)", how: "Scanned text and text in pictures must be real text or have full alt.", wcag: "1.4.5", hhs: true },
  { id: "m-lang-parts", title: "Passages in other languages have their own language", how: "Set Language (G) on tags in another language.", wcag: "3.1.2", ua: "11", hhs: true },
  { id: "m-forms-labels", title: "Form fields have labels and instructions", how: "Tooltips match the visible labels; required fields are identified.", wcag: "3.3.2", ua: "28", hhs: true },
  { id: "m-forms-order", title: "Form fields follow a logical tab order", how: "Tab through the fields in Acrobat.", wcag: "2.4.3", hhs: true },
  { id: "m-forms-errors", title: "Form errors are identified in text", how: "Check validation scripts and messages.", wcag: "3.3.1" },
  { id: "m-nontext-contrast", title: "Charts and form borders have 3:1 contrast", how: "Measure graphic objects needed to understand content.", wcag: "1.4.11", minWcag: "2.1" },
  { id: "m-orientation", title: "Content is not locked to one orientation", how: "Pages are readable in portrait and landscape.", wcag: "1.3.4", minWcag: "2.1" },
  { id: "m-reflow", title: "Content reflows (Acrobat Reflow view keeps the reading order)", how: "View › Zoom › Reflow and read a few pages.", wcag: "1.4.10", minWcag: "2.1" },
  { id: "m-focus-obscured", title: "Focused form fields are not hidden", how: "Tab through fields; none is covered by other content.", wcag: "2.4.11", minWcag: "2.2" },
  { id: "m-security", title: "Security settings allow assistive technology", how: "File › Properties › Security: content copying for accessibility is allowed.", ua: "26", hhs: true },
];

export function manualItemsFor(profile: ProfileId): ManualItem[] {
  const level = profile === "wcag22" ? 3 : profile === "wcag21" ? 2 : 1;
  const rank = (m: ManualItem) => (m.minWcag === "2.2" ? 3 : m.minWcag === "2.1" ? 2 : 1);
  return MANUAL_ITEMS.filter((m) => {
    if (profile === "pdfua") return !!m.ua;
    if (profile === "hhs") return !!m.hhs;
    if (profile === "s508") return (!!m.wcag && rank(m) === 1) || !!m.ua;
    return !!m.wcag && rank(m) <= level;
  });
}
