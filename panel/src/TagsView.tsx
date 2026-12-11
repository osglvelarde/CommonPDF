import { useEffect, useMemo, useRef, useState } from "react";
import type { Engine, EngineState } from "./engine";
import { describeChord } from "./keymap";
import { effectiveType, type TagNode } from "./model";
import { UntaggedTree } from "./UntaggedTree";
import { Properties, focusTree } from "./Properties";
import { TreeView } from "./TreeView";

/**
 * Search syntax: words match type or text; filters are type:H1, page:3, noalt,
 * empty, issue, mapped, lang:es.
 */
export function matchTags(state: EngineState, query: string): number[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const test = (n: TagNode, term: string): boolean => {
    const [key, val] = term.includes(":") ? (term.split(/:(.*)/) as [string, string]) : ["", term];
    switch (key) {
      case "type": return effectiveType(n).toLowerCase() === val || n.t.toLowerCase() === val;
      case "page": return (n.pg ?? -1) + 1 === Number(val);
      case "lang": return (n.lang ?? "").toLowerCase().startsWith(val);
      case "": break;
      default: return false;
    }
    if (term === "noalt") return ["Figure", "Formula"].includes(effectiveType(n)) && !n.alt && !n.act;
    if (term === "empty") return !n.k?.length && !n.mc && !n.ob;
    if (term === "issue") return state.issuesById.has(n.id);
    if (term === "mapped") return !!n.s;
    const hay = `${n.t} ${n.s ?? ""} ${n.alt ?? ""} ${n.act ?? ""} ${n.ttl ?? ""} ${n.e ?? ""}`.toLowerCase();
    return hay.includes(term);
  };
  return state.idx.order.filter((id) => {
    const n = state.idx.byId.get(id)!;
    return terms.every((t) => test(n, t));
  });
}

export function SearchBar({ engine, state }: { engine: Engine; state: EngineState }) {
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => matchTags(state, q), [state.idx, state.issuesById, q]);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, [state.searchTick]);

  const go = (i: number) => {
    if (!matches.length) return;
    const j = (i + matches.length) % matches.length;
    setCursor(j);
    engine.selectOnly(matches[j]);
  };

  return (
    <div className="search" data-testid="search">
      <input
        ref={ref}
        value={q}
        aria-label="Find tags"
        placeholder="Find: text, type:H2, page:3, noalt, empty, issue"
        data-testid="search-input"
        onChange={(e) => {
          setQ(e.target.value);
          setCursor(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.ctrlKey) {
            e.preventDefault();
            engine.selectMany(matches);
            focusTree();
          } else if (e.key === "Enter") {
            e.preventDefault();
            go(e.shiftKey ? cursor - 1 : cursor + 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            engine.closeSearch();
            focusTree();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            focusTree();
          }
        }}
      />
      <span className="count" data-testid="search-count">
        {q ? `${matches.length ? Math.max(cursor, 0) + 1 : 0}/${matches.length}` : ""}
      </span>
      <span className="hint">
        <kbd>Enter</kbd> next <kbd>Ctrl+Enter</kbd> select all
      </span>
    </div>
  );
}

export function TagsView({
  engine,
  state,
  embedSearch = true,
  showProperties = true,
}: {
  engine: Engine;
  state: EngineState;
  embedSearch?: boolean;
  showProperties?: boolean;
}) {
  const tagIssues = state.issues.filter((i) => i.id !== 0);
  const docIssues = state.issues.length - tagIssues.length;
  const errors = tagIssues.filter((i) => i.severity === "error").length;
  const warnings = tagIssues.length - errors;
  const nextIssueKey = engine.shortcutFor("nextIssue");
  const untagged = state.tagPane === "untagged";
  const untaggedCount = [...state.untagged.values()].reduce((sum, items) => sum + items.length, 0);
  return (
    <>
      {embedSearch && state.searchOpen && <SearchBar engine={engine} state={state} />}
      <div className="tree-tabs" role="tablist" aria-label="Tag panel">
        <button type="button" role="tab" aria-selected={!untagged} onClick={() => engine.setTagPane("tags")}>Tags</button>
        <button type="button" role="tab" aria-selected={untagged} data-testid="untagged-tab" onClick={() => engine.setTagPane("untagged")}>
          Untagged{untaggedCount ? ` (${untaggedCount})` : ""}
        </button>
      </div>
      {untagged ? <UntaggedTree engine={engine} state={state} /> : <TreeView engine={engine} state={state} />}
      {!untagged && <div className="issues-bar" data-testid="issues-bar">
        {tagIssues.length ? (
          <>
            <span className="count error">
              {errors} {errors === 1 ? "error" : "errors"}
            </span>
            <span className="count warning">
              {warnings} {warnings === 1 ? "warning" : "warnings"}
            </span>
          </>
        ) : (
          <span className="count ok">Tags: no issues</span>
        )}
        {docIssues > 0 && (
          <button className="link" onClick={() => engine.setView("document")} data-testid="doc-issues">
            {docIssues} document {docIssues === 1 ? "issue" : "issues"}
          </button>
        )}
        <span className="hint">
          {nextIssueKey && <kbd>{describeChord(nextIssueKey)}</kbd>} next issue
        </span>
      </div>}
      {showProperties && !untagged && <Properties engine={engine} state={state} />}
    </>
  );
}
