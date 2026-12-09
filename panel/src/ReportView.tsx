import { useEffect, useMemo, useRef, useState } from "react";
import { issuesFor, manualItemsFor, PROFILES, RULES, type ManualStatus, type ProfileId } from "./checks";
import type { Engine, EngineState } from "./engine";
import { chordFromEvent } from "./keymap";
import { profileVerdict } from "./report";

const STATUS_LABEL: Record<ManualStatus, string> = { untested: "Not tested", pass: "Pass", fail: "Fail", na: "N/A" };

export function ReportView({ engine, state }: { engine: Engine; state: EngineState }) {
  const [cursor, setCursor] = useState(0);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [reviewer, setReviewer] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => listRef.current?.focus(), []);
  const auto = useMemo(() => issuesFor(state.issues, state.profile), [state.issues, state.profile]);
  const manual = useMemo(() => manualItemsFor(state.profile), [state.profile]);
  const verdict = profileVerdict(state.issues, state.manual, state.profile);
  const grouped = useMemo(() => {
    const g = new Map<string, typeof auto>();
    for (const i of auto) g.set(i.rule, [...(g.get(i.rule) ?? []), i]);
    return [...g.entries()].sort((a, b) => Number(b[1][0].severity === "error") - Number(a[1][0].severity === "error"));
  }, [auto]);

  const rows: Array<{ kind: "issue"; rule: string } | { kind: "manual"; id: string }> = [
    ...grouped.map(([rule]) => ({ kind: "issue" as const, rule })),
    ...manual.map((m) => ({ kind: "manual" as const, id: m.id })),
  ];
  const current = rows[Math.min(cursor, rows.length - 1)];

  const openIssue = (rule: string) => {
    const first = grouped.find(([r]) => r === rule)?.[1][0];
    if (!first) return;
    if (first.id && state.idx.byId.has(first.id)) {
      engine.setView("tags");
      engine.selectOnly(first.id);
    } else if (rule === "untagged-content") engine.setView("content");
    else if (rule.startsWith("table")) engine.setView("table");
    else engine.setView("document");
  };

  const onKey = (e: React.KeyboardEvent) => {
    const chord = chordFromEvent(e.nativeEvent);
    const act = (fn: () => void) => {
      e.preventDefault();
      e.stopPropagation();
      fn();
    };
    if (chord === "j" || chord === "down") return act(() => setCursor((c) => Math.min(rows.length - 1, c + 1)));
    if (chord === "k" || chord === "up") return act(() => setCursor((c) => Math.max(0, c - 1)));
    if (chord === "ctrl+shift+e") return act(() => void engine.saveReport(reviewer));
    if (chord === "r") return act(() => void engine.fullCheck());
    if (!current) return;
    if (current.kind === "issue" && chord === "enter") return act(() => openIssue(current.rule));
    if (current.kind === "manual") {
      const map: Record<string, ManualStatus> = { p: "pass", f: "fail", n: "na", u: "untested" };
      if (map[chord]) return act(() => {
        engine.setManual(current.id, map[chord]);
        setCursor((c) => Math.min(rows.length - 1, c + 1));
      });
      if (chord === "e" || chord === "enter") return act(() => setNoteFor(current.id));
    }
  };

  return (
    <div className="view report-view" data-testid="report-view">
      <div className="view-head" data-section="checker">
        <select aria-label="Standard" value={state.profile} data-testid="profile" onChange={(e) => engine.setProfile(e.target.value as ProfileId)}>
          {PROFILES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <button onClick={() => void engine.fullCheck()} title="Run the full check again (R)">
          Re-check
        </button>
        <button className="primary" data-testid="save-report" onClick={() => void engine.saveReport(reviewer)} title="Save the HTML report (Ctrl+Shift+E)">
          Save report
        </button>
      </div>
      <div className={`verdict ${verdict.verdict}`} data-testid="verdict">
        <b>{verdict.verdict === "pass" ? "Passes" : verdict.verdict === "fail" ? "Does not pass" : "Manual review incomplete"}</b>
        <span>
          {verdict.errors} errors · {verdict.warnings} warnings · manual {verdict.items.length - verdict.untested}/{verdict.items.length} done
          {verdict.failed ? ` · ${verdict.failed} failed` : ""}
        </span>
      </div>
      <div className="report-list" tabIndex={0} ref={listRef} onKeyDown={onKey} role="listbox" aria-label="Checks" data-testid="report-list" data-section="results"
        aria-activedescendant={current ? `rr-${cursor}` : undefined}>
        <h3>Automatic checks</h3>
        {grouped.length === 0 && <p className="ok-text">No automatic issues for this standard.</p>}
        {grouped.map(([rule, list]) => {
          const i = rows.findIndex((r) => r.kind === "issue" && r.rule === rule);
          const info = RULES[rule];
          const err = list.some((x) => x.severity === "error");
          return (
            <div key={rule} id={`rr-${i}`} role="option" aria-selected={i === cursor} className={`rr${i === cursor ? " focused" : ""}`}
              onMouseDown={(e) => { e.preventDefault(); listRef.current?.focus(); setCursor(i); }} onDoubleClick={() => openIssue(rule)}>
              <span className={`sev ${err ? "error" : "warning"}`}>{list.length}</span>
              <div className="rr-body">
                <b>{info?.title ?? rule}</b>
                <span className="sub">
                  {list[0].message}
                  {list.length > 1 ? ` (+${list.length - 1} more)` : ""} · {info?.ua ? `Matterhorn ${info.ua}` : ""}
                  {info?.wcag?.length ? ` WCAG ${info.wcag.join(", ")}` : ""}
                </span>
                {i === cursor && info && <span className="fix">Fix: {info.fix} (Enter to go there)</span>}
              </div>
            </div>
          );
        })}
        <h3>Manual checks</h3>
        {manual.map((m) => {
          const i = rows.findIndex((r) => r.kind === "manual" && r.id === m.id);
          const res = state.manual[m.id] ?? { status: "untested" as ManualStatus, note: "" };
          return (
            <div key={m.id} id={`rr-${i}`} role="option" aria-selected={i === cursor} className={`rr${i === cursor ? " focused" : ""}`} data-testid={`manual-${m.id}`}
              onMouseDown={(e) => { e.preventDefault(); listRef.current?.focus(); setCursor(i); }}>
              <span className={`status-pill ${res.status}`}>{STATUS_LABEL[res.status]}</span>
              <div className="rr-body">
                <b>{m.title}</b>
                <span className="sub">
                  {m.how} {m.wcag ? `· WCAG ${m.wcag}` : ""}
                </span>
                {res.note && noteFor !== m.id && <span className="note">Note: {res.note}</span>}
                {noteFor === m.id && (
                  <input
                    autoFocus
                    aria-label={`Note for ${m.title}`}
                    defaultValue={res.note}
                    placeholder="Note, then Enter"
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter" || e.key === "Escape") {
                        if (e.key === "Enter") engine.setManual(m.id, res.status, e.currentTarget.value);
                        setNoteFor(null);
                        listRef.current?.focus();
                      }
                    }}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      <label className="row-field">
        <span>Reviewer</span>
        <input aria-label="Reviewer name" value={reviewer} placeholder="Name shown in the report" onChange={(e) => setReviewer(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      </label>
      <div className="keys-hint">
        <kbd>J</kbd>/<kbd>K</kbd> move <kbd>Enter</kbd> go to issue <kbd>P</kbd> pass <kbd>F</kbd> fail <kbd>N</kbd> n/a <kbd>E</kbd> note <kbd>R</kbd> re-check
        <kbd>Ctrl+Shift+E</kbd> save report
      </div>
    </div>
  );
}
