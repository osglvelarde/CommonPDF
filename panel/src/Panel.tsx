import { useEffect } from "react";
import type { Engine } from "./engine";
import { chordFromEvent, describeChord } from "./keymap";
import { Help, Palette } from "./Overlays";
import { Properties, focusTree } from "./Properties";
import { TreeView } from "./TreeView";
import { useEngine } from "./useEngine";

function isTextInput(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

export function Panel({ engine }: { engine: Engine }) {
  const state = useEngine(engine);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (engine.state.overlay || e.defaultPrevented) return;
      const chord = chordFromEvent(e);
      if (!chord) return;
      if (isTextInput(e.target)) {
        if (chord === "f6") {
          e.preventDefault();
          engine.run("focusPage");
        }
        return;
      }
      if (chord === "escape") {
        if (engine.state.selection.length > 1 && engine.state.focus !== null) engine.selectOnly(engine.state.focus);
        return;
      }
      const action = engine.state.keymap.bindings[chord];
      if (!action) return;
      e.preventDefault();
      engine.run(action, "panel");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine]);

  useEffect(() => {
    if (!state.overlay && !state.editing) focusTree();
  }, [state.overlay, state.editing]);

  const errors = state.issues.filter((i) => i.severity === "error").length;
  const warnings = state.issues.length - errors;
  const nextIssueKey = engine.shortcutFor("nextIssue");

  return (
    <div className="panel" data-testid="panel">
      <header className="panel-head">
        <div className="doc">
          <span className="doc-name" title={state.doc.name}>
            {state.doc.open ? state.doc.name : "No document"}
          </span>
          {state.doc.open && (
            <span className="doc-meta">
              {state.doc.pages} pages · {state.idx.order.length} tags
            </span>
          )}
        </div>
        <button
          className={`mode${state.tagMode ? " on" : ""}`}
          data-testid="tagmode"
          aria-pressed={state.tagMode}
          onClick={() => engine.run("toggleTagMode")}
          title="Tag Mode: single-key tagging on the Acrobat page (Ctrl+Alt+T)"
        >
          Tag Mode {state.tagMode ? "ON" : "OFF"}
        </button>
        <button className="icon" onClick={() => engine.run("refresh")} title="Reload tag tree (F5)" aria-label="Reload tag tree">
          {"\u21BB"}
        </button>
        <button className="icon" onClick={() => engine.run("help")} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
          ?
        </button>
      </header>

      {!state.connected ? (
        <div className="empty-state">Connecting to Acrobat…</div>
      ) : !state.doc.open ? (
        <div className="empty-state">Open a PDF in Acrobat to start remediating.</div>
      ) : !state.doc.tagged ? (
        <div className="empty-state">
          This document has no tags yet. Creating tags from page content arrives in Phase 1; for now, add tags with Acrobat's
          Autotag and fix them here.
        </div>
      ) : (
        <>
          <TreeView engine={engine} state={state} />
          <div className="issues-bar" data-testid="issues-bar">
            {state.issues.length ? (
              <>
                <span className="count error">{errors} {errors === 1 ? "error" : "errors"}</span>
                <span className="count warning">{warnings} {warnings === 1 ? "warning" : "warnings"}</span>
                <span className="hint">
                  {nextIssueKey && <kbd>{describeChord(nextIssueKey)}</kbd>} next issue
                </span>
              </>
            ) : (
              <span className="count ok">Quick checks: no issues</span>
            )}
          </div>
          <Properties engine={engine} state={state} />
        </>
      )}

      <footer className="status" role="status" aria-live="polite" data-testid="status">
        <span className={state.status?.kind === "error" ? "err" : ""}>{state.status?.text ?? "Ready · press ? for shortcuts"}</span>
        <span className="spacer" />
        {state.status?.ms !== undefined && <span className="ms">{state.status.ms} ms</span>}
        <span className="ver">{state.hostKind === "demo" ? "demo" : `v${state.version}`}</span>
      </footer>

      {state.overlay?.kind === "palette" && <Palette engine={engine} state={state} />}
      {state.overlay?.kind === "help" && <Help engine={engine} state={state} />}
    </div>
  );
}
