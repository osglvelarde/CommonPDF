import { useEffect } from "react";
import { BulkView } from "./BulkView";
import { ContentView } from "./ContentView";
import { DocumentView } from "./DocumentView";
import { VIEWS, type Engine } from "./engine";
import { chordFromEvent } from "./keymap";
import { Help, Palette } from "./Overlays";
import { focusTree } from "./Properties";
import { ReportView } from "./ReportView";
import { TableEditor } from "./TableEditor";
import { TagsView } from "./TagsView";
import { useEngine } from "./useEngine";

export function isTextInput(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

/** Actions that work in every view; the rest belong to the Tags view. */
const GLOBAL_ACTIONS = new Set([
  "help", "palette", "undo", "redo", "focusPage", "refresh", "toggleTagMode", "cheatSheet", "fullCheck", "saveReport", "search", "readingOrder",
]);

export function useRemediationKeys(engine: Engine) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (engine.state.overlay || engine.state.prompt || e.defaultPrevented) return;
      const chord = chordFromEvent(e);
      if (!chord) return;
      const action = engine.state.keymap.bindings[chord];
      const inRibbon = e.target instanceof HTMLElement && !!e.target.closest("[data-ribbon-field]");
      const inLayout = e.target instanceof HTMLElement && !!e.target.closest("[data-dock-chrome]");
      if (isTextInput(e.target) || inRibbon || inLayout) {
        const layoutCommand = inLayout && (action === "undo" || action === "redo");
        if (chord === "f6" || layoutCommand || (action?.startsWith("view:") && chord.startsWith("alt+"))) {
          e.preventDefault();
          engine.run(action ?? "focusPage");
        }
        return;
      }
      if (chord === "escape") {
        if (engine.state.view !== "tags") {
          e.preventDefault();
          engine.setView("tags");
        } else if (engine.state.selection.length > 1 && engine.state.focus !== null) engine.selectOnly(engine.state.focus);
        return;
      }
      if (!action) return;
      if (engine.state.view !== "tags" && !action.startsWith("view:") && !GLOBAL_ACTIONS.has(action)) return;
      e.preventDefault();
      engine.run(action, "panel");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine]);
}

export function Panel({ engine }: { engine: Engine }) {
  const state = useEngine(engine);
  useRemediationKeys(engine);

  useEffect(() => {
    if (state.view === "tags" && !state.overlay && !state.editing && !state.searchOpen && !state.toolSection) focusTree();
  }, [state.overlay, state.editing, state.view, state.searchOpen, state.toolSection]);

  useEffect(() => {
    if (!state.toolSection || state.toolSection === "search") return;
    let cancelled = false;
    let timer = 0;
    let tries = 0;
    const go = () => {
      if (cancelled) return;
      const root = document.querySelector<HTMLElement>(`[data-section="${state.toolSection}"]`);
      const target = state.toolFocus ? document.querySelector<HTMLElement>(`[data-testid="${state.toolFocus}"]`) : null;
      if (!root && !target) {
        if (tries++ < 20) timer = window.setTimeout(go, 50);
        return;
      }
      (root ?? target)?.scrollIntoView({ block: "nearest" });
      const focusable =
        target ??
        (root && (root.matches("input, select, button, summary, [tabindex]") ? root : root.querySelector<HTMLElement>("input, select, button, summary, [tabindex]")));
      focusable?.focus();
    };
    timer = window.setTimeout(go, 40);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [state.toolSection, state.toolFocus, state.view]);

  const ready = state.connected && state.doc.open;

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
        {state.hostKind !== "app" && (
        <button
          className={`mode${state.tagMode ? " on" : ""}`}
          data-testid="tagmode"
          aria-pressed={state.tagMode}
          onClick={() => engine.run("toggleTagMode")}
          title="Tag Mode: single-key tagging on the Acrobat page (Ctrl+Alt+T)"
        >
          Tag Mode {state.tagMode ? "ON" : "OFF"}
        </button>
        )}
        <button
          className={`icon${state.orderOverlay ? " on" : ""}`}
          onClick={() => engine.run("readingOrder")}
          title="Reading-order numbers for the current page (O)"
          aria-label="Reading-order numbers"
          aria-pressed={state.orderOverlay}
          data-testid="order-toggle"
        >
          #
        </button>
        <button className="icon" onClick={() => engine.run("refresh")} title="Reload tag tree (F5)" aria-label="Reload tag tree">
          {"\u21BB"}
        </button>
        <button className="icon" onClick={() => engine.run("help")} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
          ?
        </button>
      </header>

      {ready && (
        <nav className="views" role="tablist" aria-label="Views">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              role="tab"
              aria-selected={state.view === v.id}
              className={state.view === v.id ? "active" : ""}
              data-testid={`view-${v.id}`}
              title={`${v.label} (${v.key})`}
              tabIndex={-1}
              onClick={() => engine.setView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </nav>
      )}

      {!state.connected ? (
        <div className="empty-state">{state.hostKind === "app" ? "Starting…" : "Connecting to Acrobat…"}</div>
      ) : !state.doc.open ? (
        <div className="empty-state">{state.hostKind === "app" ? "Open a PDF (Ctrl+O) to start remediating." : "Open a PDF in Acrobat to start remediating."}</div>
      ) : state.view === "content" ? (
        <ContentView engine={engine} state={state} />
      ) : state.view === "document" ? (
        <DocumentView engine={engine} state={state} />
      ) : state.view === "table" ? (
        <TableEditor engine={engine} state={state} />
      ) : state.view === "report" ? (
        <ReportView engine={engine} state={state} />
      ) : state.view === "bulk" ? (
        <BulkView engine={engine} state={state} />
      ) : !state.doc.tagged ? (
        state.hostKind === "app" ? (
          <div className="empty-state" data-testid="untagged-doc">
            <p>This document has no tags yet.</p>
            <p>
              <button className="primary" data-testid="init-tags" onClick={() => void engine.initTags()}>
                Create tag tree
              </button>
            </p>
            <p>Then tag the page content from the Content view (Alt+2): select items and press a tag key, or mark them as artifacts.</p>
          </div>
        ) : (
          <div className="empty-state">
            This document has no tags yet. Run Acrobat's Autotag (or add a Document tag), then fix the tags here; untagged content is listed
            in the Content view (Alt+2).
          </div>
        )
      ) : (
        <TagsView engine={engine} state={state} />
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
