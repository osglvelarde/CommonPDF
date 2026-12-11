export type VeraProfile = "ua1" | "ua2";
export type VeraStatus = "passed" | "failed" | "notApplicable" | "warning";

export interface VeraFinding {
  profile: VeraProfile;
  status: VeraStatus;
  rule: string;
  test: string;
  description: string;
  guidance: string;
  location?: string;
  clause?: string;
}

export interface VeraRun {
  revision: number;
  ranAt: string;
  elapsedMs: number;
  findings: VeraFinding[];
  raw: Partial<Record<VeraProfile, string>>;
  error?: string;
}

const text = (value: string) => value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const attr = (source: string, name: string) => new RegExp(`${name}=["']([^"']*)["']`, "i").exec(source)?.[1] ?? "";
const inner = (source: string, name: string) => new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(source)?.[1]?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() ?? "";

function friendlyDescription(description: string): string {
  const value = description.toLowerCase();
  if (value.includes("link annotation does not include an alternate description")) return "This link needs a short accessible description so screen-reader users know what it does.";
  if (value.includes("link annotation") && value.includes("neither contents key nor an alt entry")) return "Add accessible link text in the link annotation or its enclosing Link tag.";
  if (value.includes("text annotation") && value.includes("instead of annot")) return "This text annotation must be tagged as an Annot element instead of being left untagged.";
  if (value.includes("pdf/ua identification") && value.includes("instead of 1")) return "The PDF/UA identifier says version 2, but PDF/UA-1 validation requires version 1.";
  if (value.includes("file version is not 2.0")) return "PDF/UA-2 requires the document to use PDF version 2.0.";
  if (value.includes("list items contain lbl") && value.includes("listnumbering")) return "This list needs its ListNumbering setting, such as Ordered or Unordered.";
  if (value.includes("document uses note structure type")) return "This Note structure is not permitted here by PDF/UA-2. Review its structure role.";
  if (value.includes("destination") && value.includes("not a structure destination")) return "This bookmark points directly to a page instead of to a tagged structure destination.";
  if (value.includes("dc:title")) return "Add a document title to the PDF metadata.";
  return description;
}

function fixGuidance(description: string): string {
  const value = description.toLowerCase();
  if (value.includes("link annotation")) return "Select the Link tag, add meaningful link text or alternate text, and ensure the annotation is inside the Link structure.";
  if (value.includes("text annotation")) return "Select the annotation and place it inside an Annot tag in the tag tree.";
  if (value.includes("displaydoctitle")) return "Document view > enable Show document title in the window bar.";
  if (value.includes("pdf/ua identification")) return "Document view > set the PDF/UA identifier to the profile being validated.";
  if (value.includes("file version is not 2.0")) return "Re-save or export the document as PDF 2.0 before validating PDF/UA-2.";
  if (value.includes("listnumbering")) return "Select the list and set ListNumbering to Ordered or Unordered.";
  if (value.includes("note structure")) return "Review the Note tag and retag or move it to a permitted PDF/UA-2 structure.";
  if (value.includes("destination")) return "Rebuild the bookmark from the corresponding tagged heading or structure element.";
  if (value.includes("dc:title")) return "Document view > enter a descriptive document title.";
  return "Review this assertion in the document structure and apply the recommended PDF/UA correction.";
}

/** Converts veraPDF XML into stable rows without coupling the UI to a specific report layout. */
export function parseVeraPdfXml(profile: VeraProfile, xml: string): VeraFinding[] {
  const rows: VeraFinding[] = [];
  const rules = xml.match(/<rule\b[\s\S]*?<\/rule>/gi) ?? [];
  for (const ruleXml of rules) {
    const rule = attr(ruleXml, "id") || attr(ruleXml, "testNumber") || attr(ruleXml, "specification") || "veraPDF";
    const clause = attr(ruleXml, "clause");
    const test = attr(ruleXml, "testNumber") || rule;
    const checks = ruleXml.match(/<(?:check|assertion)\b[^>]*(?:\/>|>[\s\S]*?<\/(?:check|assertion)>)/gi) ?? [ruleXml];
    for (const check of checks) {
      const rawStatus = (attr(check, "status") || attr(check, "result") || attr(ruleXml, "status")).toLowerCase();
      const status: VeraStatus = /fail|false/.test(rawStatus) ? "failed" : /not.?applicable|na/.test(rawStatus) ? "notApplicable" : /warn/.test(rawStatus) ? "warning" : "passed";
      const rawDescription = attr(check, "message") || attr(ruleXml, "description") || inner(ruleXml, "description") || inner(check, "errorMessage") || text(check) || "veraPDF assertion";
      const location = inner(check, "context") || inner(check, "location");
      rows.push({ profile, status, rule, test: inner(ruleXml, "test") || test, description: friendlyDescription(rawDescription), guidance: fixGuidance(rawDescription), location: location || undefined, clause: clause || undefined });
    }
  }
  return rows;
}

export function veraSummary(run: VeraRun | null) {
  const rows = run?.findings ?? [];
  return { failed: rows.filter((row) => row.status === "failed").length, passed: rows.filter((row) => row.status === "passed").length, total: rows.length };
}
