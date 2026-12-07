import { useEffect, useMemo, useRef, useState } from "react";
import type { Engine, EngineState } from "./engine";
import { effectiveType, previewText } from "./model";

const ROW_HEIGHT = 26;
const OVERSCAN = 12;

export function TreeView({ engine, state }: { engine: Engine; state: EngineState }) {
  const rows = useMemo(() => engine.visibleRows(), [engine, state.tree, state.expanded]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const selected = useMemo(() => new Set(state.selection), [state.selection]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || state.focus === null) return;
    const i = rows.findIndex((r) => r.id === state.focus);
    if (i < 0) return;
    const top = i * ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top - ROW_HEIGHT;
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top - el.clientHeight + ROW_HEIGHT * 2;
  }, [state.scrollTick]);

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  const activeId = state.focus !== null ? `row-${state.focus}` : undefined;

  return (
    <div
      ref={containerRef}
      className="tree"
      role="tree"
      aria-label="Tags"
      aria-multiselectable="true"
      aria-activedescendant={activeId}
      tabIndex={0}
      data-testid="tree"
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
    >
      <div style={{ height: rows.length * ROW_HEIGHT, position: "relative" }}>
        {rows.slice(start, end).map((r, i) => {
          const n = state.idx.byId.get(r.id)!;
          const hasKids = !!n.k?.length;
          const open = state.expanded.has(r.id);
          const issues = state.issuesById.get(r.id);
          const isError = issues?.some((x) => x.severity === "error");
          const eff = effectiveType(n);
          const preview = previewText(n);
          return (
            <div
              key={r.id}
              id={`row-${r.id}`}
              role="treeitem"
              aria-level={r.depth + 1}
              aria-expanded={hasKids ? open : undefined}
              aria-selected={selected.has(r.id)}
              className={`row${selected.has(r.id) ? " selected" : ""}${state.focus === r.id ? " focused" : ""}`}
              style={{ top: (start + i) * ROW_HEIGHT, paddingLeft: 6 + r.depth * 16 }}
              onMouseDown={(e) => {
                e.preventDefault();
                containerRef.current?.focus();
                engine.selectOnly(r.id);
              }}
              onDoubleClick={() => engine.run("editAlt")}
            >
              <span
                className={`caret${hasKids ? "" : " none"}`}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  if (hasKids) engine.toggleExpanded(r.id);
                }}
                aria-hidden="true"
              >
                {hasKids ? (open ? "\u25BE" : "\u25B8") : ""}
              </span>
              <span className={`tag tag-${eff.replace(/[^A-Za-z0-9]/g, "")}`}>{n.t}</span>
              {n.s && <span className="mapped">{"\u2192 " + n.s}</span>}
              {preview && <span className="preview">{preview}</span>}
              <span className="spacer" />
              {issues && (
                <span className={`issue-dot${isError ? " error" : ""}`} title={issues.map((x) => x.message).join("\n")}>
                  {issues.length}
                </span>
              )}
              {n.pg !== undefined && <span className="pg">p{n.pg + 1}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
