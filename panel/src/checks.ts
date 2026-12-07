import { effectiveType, isStandard, type TagNode, type TreeIndex, ROOT } from "./model";

export type Severity = "error" | "warning";

export interface Issue {
  id: number;
  severity: Severity;
  rule: string;
  message: string;
}

const TABLE_ROW_PARENTS = new Set(["Table", "THead", "TBody", "TFoot"]);
const PLACEHOLDER_ALT = /^(image|img|picture|graphic|figure|photo|logo|icon)\s*\d*$/i;
const FILENAME_ALT = /\.(png|jpe?g|gif|bmp|tiff?|svg|emf|wmf)$/i;

function hasDescendantOfType(n: TagNode, types: Set<string>): boolean {
  for (const k of n.k ?? []) {
    if (types.has(effectiveType(k)) || hasDescendantOfType(k, types)) return true;
  }
  return false;
}

/**
 * Fast structural checks that run on every edit. These are a subset of the
 * PDF/UA (Matterhorn) and WCAG rules; the full checker arrives in Phase 3.
 */
export function runChecks(idx: TreeIndex): Issue[] {
  const issues: Issue[] = [];
  let lastHeading = 0;
  let seenHeading = false;

  for (const id of idx.order) {
    const n = idx.byId.get(id)!;
    const type = effectiveType(n);
    const parentId = idx.parent.get(id) ?? ROOT;
    const parentType = parentId === ROOT ? "" : effectiveType(idx.byId.get(parentId)!);
    const add = (severity: Severity, rule: string, message: string) => issues.push({ id, severity, rule, message });

    if (!isStandard(type)) {
      add("error", "role-map", `"${n.t}" is not a standard tag and is not role-mapped to one`);
    }

    if (type === "Figure" || type === "Formula") {
      if (!n.alt && !n.act) add("error", "alt-missing", `${type} has no alternate text`);
      else if (n.alt && (FILENAME_ALT.test(n.alt.trim()) || PLACEHOLDER_ALT.test(n.alt.trim())))
        add("warning", "alt-placeholder", `Alternate text "${n.alt}" looks like a placeholder or file name`);
    }

    const headingMatch = /^H([1-6])$/.exec(type);
    if (headingMatch) {
      const level = Number(headingMatch[1]);
      if (!seenHeading && level !== 1) add("warning", "heading-first", `First heading is ${type}, expected H1`);
      else if (seenHeading && level > lastHeading + 1)
        add("warning", "heading-skip", `Heading level skips from H${lastHeading} to ${type}`);
      seenHeading = true;
      lastHeading = level;
    }

    const empty = !n.k?.length && !n.mc && !n.ob;
    if (empty && type !== "Document" && type !== "Figure") add("warning", "empty", `Empty ${n.t} tag (no content)`);

    if (type === "Table" && !hasDescendantOfType(n, new Set(["TH"]))) add("warning", "table-headers", "Table has no header cells (TH)");
    if (type === "TR" && !TABLE_ROW_PARENTS.has(parentType)) add("error", "nesting", "TR must be inside Table, THead, TBody or TFoot");
    if ((type === "TH" || type === "TD") && parentType !== "TR") add("error", "nesting", `${type} must be inside TR`);
    if (type === "LI" && parentType !== "L") add("error", "nesting", "LI must be inside L");
    if ((type === "Lbl" || type === "LBody") && parentType !== "LI" && !(type === "Lbl" && parentType === "TOCI"))
      add("error", "nesting", `${type} must be inside LI`);
    if (type === "L") {
      const bad = (n.k ?? []).find((k) => !["LI", "Caption", "L"].includes(effectiveType(k)));
      if (bad) add("error", "nesting", `L contains ${bad.t}; only LI and Caption are allowed`);
    }
    if (type === "Link" && !n.ob) add("warning", "link-annot", "Link tag has no link annotation");
  }
  return issues;
}
