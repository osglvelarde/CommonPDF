import { issuesFor, manualItemsFor, PROFILES, RULES, type Issue, type ManualStatus, type ProfileId } from "./checks";
import { describeChord, allActions, type Keymap } from "./keymap";
import { STANDARD_TYPES, type DocMeta, type TreeIndex } from "./model";
import { veraSummary, type VeraRun } from "./verapdf";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const STYLE = `
body{font:14px/1.45 "Segoe UI",system-ui,sans-serif;color:#1d2330;margin:32px auto;max-width:1000px;padding:0 20px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px;border-bottom:1px solid #dcdfe5;padding-bottom:4px}
.sub{color:#5b6474}table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #dcdfe5;padding:5px 8px;text-align:left;vertical-align:top}
th{background:#f5f6f8}.pass{color:#1e7d32;font-weight:600}.fail{color:#c62828;font-weight:600}.warn{color:#a15c00;font-weight:600}.na,.untested{color:#8a92a1}
.cards{display:flex;gap:12px;flex-wrap:wrap}.card{border:1px solid #dcdfe5;border-radius:8px;padding:10px 14px;min-width:150px}
.card b{display:block;font-size:20px}kbd{border:1px solid #ccc;border-bottom-width:2px;border-radius:4px;padding:0 5px;font:12px Consolas,monospace;background:#f5f6f8}
@media print{body{margin:0}h2{break-after:avoid}tr{break-inside:avoid}}
`;

export interface ManualResult {
  status: ManualStatus;
  note: string;
}

export interface ReportInput {
  docName: string;
  profile: ProfileId;
  issues: Issue[];
  idx: TreeIndex;
  meta: DocMeta | null;
  manual: Record<string, ManualResult>;
  version: string;
  reviewer?: string;
  date?: Date;
  vera?: VeraRun | null;
}

function tagLabel(idx: TreeIndex, id: number): string {
  if (!id) return "Document";
  const n = idx.byId.get(id);
  if (!n) return `#${id}`;
  const path: string[] = [];
  let cur: number | undefined = id;
  while (cur && path.length < 4) {
    const x = idx.byId.get(cur);
    if (!x) break;
    path.unshift(x.t);
    cur = idx.parent.get(cur);
  }
  return `${path.join(" › ")} #${id}`;
}

export function profileVerdict(issues: Issue[], manual: Record<string, ManualResult>, profile: ProfileId) {
  const auto = issuesFor(issues, profile);
  const errors = auto.filter((i) => i.severity === "error").length;
  const warnings = auto.length - errors;
  const items = manualItemsFor(profile);
  const failed = items.filter((m) => manual[m.id]?.status === "fail").length;
  const untested = items.filter((m) => !manual[m.id] || manual[m.id].status === "untested").length;
  const verdict = errors || failed ? "fail" : untested ? "incomplete" : "pass";
  return { errors, warnings, failed, untested, verdict, auto, items };
}

export function buildReport(r: ReportInput): string {
  const date = r.date ?? new Date();
  const p = PROFILES.find((x) => x.id === r.profile)!;
  const v = profileVerdict(r.issues, r.manual, r.profile);
  const verdictText = v.verdict === "pass" ? "Passes" : v.verdict === "fail" ? "Does not pass" : "Automatic checks done; manual review incomplete";
  const byRule = new Map<string, Issue[]>();
  for (const i of v.auto) byRule.set(i.rule, [...(byRule.get(i.rule) ?? []), i]);

  const rows = [...byRule.entries()]
    .map(([rule, list]) => {
      const info = RULES[rule];
      const refs = [info?.ua ? `Matterhorn ${info.ua}` : "", ...(info?.wcag ?? []).map((c) => `WCAG ${c}`)].filter(Boolean).join(", ");
      const where = list
        .slice(0, 25)
        .map((i) => `<li>${esc(i.message)} <span class="sub">— ${esc(tagLabel(r.idx, i.id))}${i.page !== undefined ? `, page ${i.page + 1}` : ""}</span></li>`)
        .join("");
      const more = list.length > 25 ? `<li class="sub">…and ${list.length - 25} more</li>` : "";
      const sev = list.some((i) => i.severity === "error") ? "fail" : "warn";
      return `<tr><td class="${sev}">${sev === "fail" ? "Error" : "Warning"}</td><td><b>${esc(info?.title ?? rule)}</b><ul>${where}${more}</ul><div class="sub">Fix: ${esc(info?.fix ?? "")}</div></td><td>${esc(refs)}</td><td>${list.length}</td></tr>`;
    })
    .join("");

  const manualRows = v.items
    .map((m) => {
      const res = r.manual[m.id] ?? { status: "untested", note: "" };
      const label = { pass: "Pass", fail: "Fail", na: "Not applicable", untested: "Not tested" }[res.status];
      const refs = [m.wcag ? `WCAG ${m.wcag}` : "", m.ua ? `Matterhorn ${m.ua}` : ""].filter(Boolean).join(", ");
      return `<tr><td class="${res.status}">${label}</td><td><b>${esc(m.title)}</b><div class="sub">${esc(m.how)}</div>${res.note ? `<div>Note: ${esc(res.note)}</div>` : ""}</td><td>${esc(refs)}</td></tr>`;
    })
    .join("");
  const vera = r.vera;
  const veraCounts = veraSummary(vera ?? null);
  const veraRows = vera?.findings.map((finding) => `<tr><td class="${finding.status === "failed" ? "fail" : finding.status === "passed" ? "pass" : "na"}">${esc(finding.status === "notApplicable" ? "Not applicable" : finding.status)}</td><td>PDF/UA-${finding.profile === "ua1" ? "1" : "2"}</td><td>${esc(finding.clause ? `${finding.clause} · ${finding.test}` : finding.test)}</td><td>${esc(finding.description)}</td></tr>`).join("") ?? "";
  const veraSection = !vera ? `<p class="sub">veraPDF has not been run for this document revision.</p>` : vera.error ? `<p class="fail">veraPDF could not run: ${esc(vera.error)}</p>` : `<p class="${veraCounts.failed ? "fail" : "pass"}"><b>${veraCounts.failed ? "Unresolved" : "Solved"}</b>: ${veraCounts.failed} failed assertion(s) across PDF/UA-1 and PDF/UA-2.</p><p class="sub">Validated ${esc(vera.ranAt)} in ${vera.elapsedMs} ms.</p><table><thead><tr><th>Status</th><th>Profile</th><th>Test</th><th>Description</th></tr></thead><tbody>${veraRows}</tbody></table>`;

  const m = r.meta;
  const metaRows = m
    ? [
        ["Title", m.title || "—"],
        ["Author", m.author || "—"],
        ["Subject", m.subject || "—"],
        ["Keywords", m.keywords || "—"],
        ["Show title in window bar", m.displayDocTitle ? "Yes" : "No"],
        ["Language", m.lang || "—"],
        ["Tagged (MarkInfo)", m.marked ? "Yes" : "No"],
        ["PDF/UA identifier", m.pdfua ? `PDF/UA-${m.pdfua}` : "—"],
        ["Pages", String(m.pages)],
        ["Bookmarks", String(m.bookmarks)],
        ["Form fields", String(m.fields.length)],
      ]
        .map(([k, val]) => `<tr><th>${esc(k)}</th><td>${esc(val)}</td></tr>`)
        .join("")
    : "";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Accessibility report – ${esc(r.docName)}</title><style>${STYLE}</style></head><body>
<h1>Accessibility report</h1>
<div class="sub">${esc(r.docName)} · ${esc(p.label)} · ${esc(date.toLocaleString())}${r.reviewer ? ` · Reviewer: ${esc(r.reviewer)}` : ""} · Remediate ${esc(r.version)}</div>
<h2>Summary</h2>
<div class="cards">
<div class="card"><span>Result</span><b class="${v.verdict === "pass" ? "pass" : v.verdict === "fail" ? "fail" : "warn"}">${esc(verdictText)}</b></div>
<div class="card"><span>Automatic errors</span><b>${v.errors}</b></div>
<div class="card"><span>Warnings</span><b>${v.warnings}</b></div>
<div class="card"><span>Manual checks failed</span><b>${v.failed}</b></div>
<div class="card"><span>Manual checks not done</span><b>${v.untested}</b></div>
</div>
${metaRows ? `<h2>Document</h2><table>${metaRows}</table>` : ""}
<h2>Automatic checks</h2>
${rows ? `<table><thead><tr><th>Severity</th><th>Issue</th><th>Reference</th><th>Count</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="pass">No automatic issues for this profile.</p>`}
 <h2>Manual checks</h2>
 <table><thead><tr><th>Result</th><th>Check</th><th>Reference</th></tr></thead><tbody>${manualRows}</tbody></table>
 <h2>veraPDF validation</h2>
 ${veraSection}
<p class="sub">Automatic checks cover what software can verify. A document conforms only when the manual checks also pass.</p>
</body></html>`;
}

export interface BatchRow {
  file: string;
  ok: boolean;
  error?: string;
  pages?: number;
  tagged?: boolean;
  issues: Issue[];
}

export function buildBatchReport(rows: BatchRow[], profile: ProfileId, folder: string, version: string, date = new Date()): string {
  const p = PROFILES.find((x) => x.id === profile)!;
  let pass = 0;
  const body = rows
    .map((r) => {
      if (!r.ok) return `<tr><td>${esc(r.file)}</td><td class="na">Not checked</td><td colspan="3">${esc(r.error)}</td></tr>`;
      const list = issuesFor(r.issues, profile);
      const errors = list.filter((i) => i.severity === "error");
      if (!errors.length) pass++;
      const rules = [...new Set(errors.map((i) => RULES[i.rule]?.title ?? i.rule))].slice(0, 6);
      return `<tr><td>${esc(r.file)}</td><td class="${errors.length ? "fail" : "pass"}">${errors.length ? "Fails" : "Passes automatic checks"}</td><td>${errors.length}</td><td>${list.length - errors.length}</td><td>${rules.map(esc).join("<br>")}</td></tr>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Batch accessibility report</title><style>${STYLE}</style></head><body>
<h1>Batch accessibility report</h1>
<div class="sub">${esc(folder)} · ${esc(p.label)} · ${esc(date.toLocaleString())} · Remediate ${esc(version)}</div>
<div class="cards" style="margin-top:12px"><div class="card"><span>Files</span><b>${rows.length}</b></div><div class="card"><span>Pass automatic checks</span><b class="pass">${pass}</b></div><div class="card"><span>Need work</span><b class="fail">${rows.filter((r) => r.ok).length - pass}</b></div><div class="card"><span>Could not open</span><b>${rows.filter((r) => !r.ok).length}</b></div></div>
<h2>Files</h2>
<table><thead><tr><th>File</th><th>Result</th><th>Errors</th><th>Warnings</th><th>Main problems</th></tr></thead><tbody>${body}</tbody></table>
<p class="sub">Batch checking runs the automatic rules only. Each file still needs a manual review.</p>
</body></html>`;
}

/** Printable one-page list of every key binding. */
export function buildCheatSheet(keymap: Keymap, version: string): string {
  const actions = allActions(STANDARD_TYPES);
  const byAction = new Map<string, string[]>();
  for (const [chord, action] of Object.entries(keymap.bindings)) byAction.set(action, [...(byAction.get(action) ?? []), chord]);
  const groups = new Map<string, string[]>();
  for (const a of actions) {
    const chords = byAction.get(a.id);
    if (!chords) continue;
    groups.set(a.group, [...(groups.get(a.group) ?? []), `<tr><td>${chords.map((c) => `<kbd>${esc(describeChord(c))}</kbd>`).join(" ")}</td><td>${esc(a.label)}</td></tr>`]);
  }
  const sections = [...groups.entries()].map(([g, rows]) => `<section><h2>${esc(g)}</h2><table>${rows.join("")}</table></section>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Remediate keyboard cheat sheet</title><style>${STYLE}
body{max-width:none;margin:16px}.cols{columns:3 260px;column-gap:24px}section{break-inside:avoid}h2{font-size:14px;margin:12px 0 4px}td{padding:2px 6px;font-size:12px}td:first-child{white-space:nowrap;width:1%}
</style></head><body><h1>Remediate keyboard cheat sheet</h1><div class="sub">Version ${esc(version)} · Ctrl+Alt+P panel · Ctrl+Alt+T Tag Mode (keys work on the page) · Esc leaves Tag Mode · print with Ctrl+P</div>
<div class="cols">${sections}</div></body></html>`;
}
