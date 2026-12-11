import { useMemo, useState } from "react";
import type { Engine, EngineState } from "./engine";
import { veraSummary, type VeraStatus } from "./verapdf";

const LABEL: Record<VeraStatus, string> = { passed: "Passed", failed: "Failed", notApplicable: "Not applicable", warning: "Warning" };

export function VeraPdfView({ engine, state }: { engine: Engine; state: EngineState }) {
  const [filter, setFilter] = useState<"all" | VeraStatus>("all");
  const run = state.vera;
  const rows = useMemo(() => (run?.findings ?? []).filter((finding) => filter === "all" || finding.status === filter), [run, filter]);
  const summary = veraSummary(run);
  const solved = !!run && !run.error && summary.failed === 0;
  return <div className="view vera-view" data-testid="verapdf-view">
    <div className="view-head" data-section="verapdf">
      <strong>veraPDF</strong><span className="sub">PDF/UA-1 + PDF/UA-2</span><span className="spacer" />
      <label>Filter <select aria-label="Filter veraPDF results" value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}><option value="all">All</option><option value="failed">Failed</option><option value="passed">Passed</option><option value="notApplicable">Not applicable</option><option value="warning">Warning</option></select></label>
      <button onClick={() => void engine.runVeraPdf()} disabled={state.veraBusy}>{state.veraBusy ? "Validating…" : "Run validation"}</button>
      <button onClick={() => void engine.fixVeraSafe()} disabled={!summary.failed || state.veraBusy}>Fix all safe</button>
      <button className="primary" onClick={() => void engine.saveReport()} disabled={!run || state.veraBusy}>Save report</button>
    </div>
    {!run && <div className="empty-state"><p>Run veraPDF against the current in-memory PDF.</p><p>The bundled validator checks both PDF/UA profiles; changes are not claimed fixed until both profiles are rerun.</p></div>}
    {run?.error && <div className="empty-state"><p className="err">{run.error}</p><p>Verify that the bundled `verapdf\verapdf.exe` is installed with CommonPDF.</p></div>}
    {run && !run.error && <>
      <div className={`verdict ${solved ? "pass" : "fail"}`}><b>{solved ? "Solved" : "Unresolved"}</b><span>{summary.failed} failed · {summary.passed} passed · {summary.total} assertions · {run.elapsedMs} ms</span></div>
      <div className="vera-grid" role="table" aria-label="veraPDF validation results">
        <div className="vera-row vera-head" role="row"><b>Status</b><b>Profile</b><b>Test</b><b>Description</b></div>
        {rows.map((finding, index) => <div className="vera-row" role="row" tabIndex={0} key={`${finding.profile}-${finding.rule}-${index}`} onClick={() => engine.locateVeraFinding(finding)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); engine.locateVeraFinding(finding); } }}><span className={`status-pill ${finding.status}`}>{LABEL[finding.status]}</span><span>PDF/UA-{finding.profile === "ua1" ? "1" : "2"}</span><span title={finding.rule}>{finding.clause ? `${finding.clause} · ` : ""}{finding.test}</span><span><b>{finding.description}</b><small className="vera-guidance">Fix: {finding.guidance}</small>{finding.location && <small className="vera-location">Location: {finding.location}</small>}<button type="button" className="vera-locate" onClick={(event) => { event.stopPropagation(); engine.locateVeraFinding(finding); }}>Locate in document</button></span></div>)}
      </div>
    </>}
  </div>;
}
