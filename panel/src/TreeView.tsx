import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ContextMenu } from "./ContextMenu";
import { contentContextMenu, tagContextMenu } from "./commandRegistry";
import type { ContentRow, Engine, EngineState } from "./engine";
import { ancestors, effectiveType, isDescendant, previewText, type TagNode } from "./model";

const ROW_HEIGHT = 20;
const OVERSCAN = 12;

function TypeIcon({ type }: { type: string }) {
  const heading = /^H(?:[1-6])?$/.test(type);
  if (heading) return <span className="tree-icon heading" aria-hidden="true">H</span>;
  if (type === "Table") return <span className="tree-icon table" aria-hidden="true">▦</span>;
  if (["P", "Span", "Code", "Quote", "Note"].includes(type)) return <span className="tree-icon text" aria-hidden="true">¶</span>;
  return <span className="tree-icon tag-icon" aria-hidden="true">◇</span>;
}

function placeBefore(siblings: Array<{ id: number }>, index: number, moving: Set<number>): number {
  for (let i = Math.max(0, index); i < siblings.length; i++) {
    if (!moving.has(siblings[i].id)) return siblings[i].id;
  }
  return 0;
}

function ContentIcon({ type }: { type: string }) {
  if (type === "text") return <span className="tree-icon text" aria-hidden="true">T</span>;
  if (type === "path") return <span className="tree-icon path" aria-hidden="true">⌁</span>;
  if (type === "image" || type === "inline") return <span className="tree-icon image" aria-hidden="true">▧</span>;
  if (type === "form") return <span className="tree-icon object" aria-hidden="true">□</span>;
  if (type === "annotation" || type === "formField") return <span className="tree-icon annotation" aria-hidden="true">⌑</span>;
  return <span className="tree-icon object" aria-hidden="true">◇</span>;
}

export function TreeView({ engine, state }: { engine: Engine; state: EngineState }) {
  const tagRows = useMemo(() => engine.visibleRows(), [engine, state.tree, state.expanded, state.contentByTag, state.settings.tagDisplay]);
  const rows = useMemo(() => {
    const out: Array<{ id: number; depth: number; root?: boolean; content?: ContentRow }> = [{ id: 0, depth: 0, root: true }];
    for (const row of tagRows) {
      out.push({ ...row, depth: row.depth + 1, root: false });
      if (state.settings.tagDisplay.contentNodes && state.expanded.has(row.id)) {
        for (const content of state.contentByTag.get(row.id) ?? []) out.push({ id: -1, depth: row.depth + 2, content });
      }
    }
    return out;
  }, [tagRows, state.contentByTag, state.expanded, state.settings.tagDisplay]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const [menu, setMenu] = useState<{ id: number; x: number; y: number; content?: ContentRow } | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const [drop, setDrop] = useState<{ key: string; mode: "before" | "after" | "inside" | "invalid" } | null>(null);
  const [dragPreview, setDragPreview] = useState<{ count: number; label: string; x: number; y: number } | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const dragRef = useRef<{ kind: "tags"; ids: number[] } | { kind: "content"; ids: string[] } | null>(null);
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
    if (!el) return;
    const i = state.contentFocus ? rows.findIndex((r) => r.content?.occurrenceId === state.contentFocus) : state.focus === null ? -1 : rows.findIndex((r) => r.id === state.focus);
    if (i < 0) return;
    const top = i * ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top - ROW_HEIGHT;
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top - el.clientHeight + ROW_HEIGHT * 2;
  }, [rows, state.scrollTick]);

  useEffect(() => { const cancel = (event: KeyboardEvent) => { if (event.key === "Escape") { setDrop(null); setDragPreview(null); } }; window.addEventListener("keydown", cancel, true); return () => window.removeEventListener("keydown", cancel, true); }, []);

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  const focusedIndex = state.focus === null ? -1 : rows.findIndex((r) => r.id === state.focus);
  const rendered = [...new Set([...Array(end - start).keys()].map((i) => start + i).concat(focusedIndex >= 0 ? [focusedIndex] : []))].sort((a, b) => a - b);
  const activeId = state.contentFocus ? `content-${state.contentFocus}` : state.focus !== null ? `row-${state.focus}` : undefined;
  useEffect(() => {
    if (!state.settings.tagDisplay.contentNodes) return;
    for (const row of tagRows) if (state.expanded.has(row.id)) void engine.loadContent(row.id);
  }, [engine, tagRows, state.expanded, state.settings.tagDisplay.contentNodes]);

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
      onDragOver={(e) => { const rect = e.currentTarget.getBoundingClientRect(); if (e.clientY < rect.top + 32) e.currentTarget.scrollBy(0, -12); else if (e.clientY > rect.bottom - 32) e.currentTarget.scrollBy(0, 12); setDragPreview((preview) => preview ? { ...preview, x: e.clientX + 14, y: e.clientY + 14 } : null); }}
      onKeyDown={(e) => {
        if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && state.focus !== null) {
          e.preventDefault();
          const rect = containerRef.current?.getBoundingClientRect();
          setMenu({ id: state.focus, x: (rect?.left ?? 0) + 16, y: (rect?.top ?? 0) + 16 });
        }
      }}
    >
      <div style={{ height: rows.length * ROW_HEIGHT, position: "relative" }}>
        {rendered.map((index) => {
          const r = rows[index];
          const display = state.settings.tagDisplay;
          if (r.root) {
            return <div key="root" className="row tree-root" role="presentation" style={{ top: index * ROW_HEIGHT }}><span className="caret" aria-hidden="true">▾</span><span className="tree-root-label">Tags</span></div>;
          }
          if (r.content) {
            const c = r.content;
            const label = c.text || ({ formField: "Form Field", annotation: "Annotation", object: "Object Reference", form: "Form XObject", shading: "Shading", path: "Path", image: "Image", inline: "Inline Image" }[c.type] ?? "Unresolved Content");
            const contentDrop = drop?.key === c.occurrenceId ? drop.mode : "";
            return <div key={c.occurrenceId} id={`content-${c.occurrenceId}`} role="treeitem" aria-level={r.depth} aria-selected={state.contentSelection.includes(c.occurrenceId)} aria-label={`${label}${c.page !== undefined ? `, page ${c.page + 1}` : ""}`} className={`row content-row${state.contentSelection.includes(c.occurrenceId) ? " selected" : ""}${state.contentFocus === c.occurrenceId ? " focused" : ""}${state.contentCutSelection.includes(c.occurrenceId) ? " cut-pending" : ""}${contentDrop ? ` drop-${contentDrop}` : ""}`} style={{ top: index * ROW_HEIGHT, paddingLeft: 4 + r.depth * 14 }} draggable onDragStart={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) { e.preventDefault(); return; } const live = engine.state.contentSelection; const ids = live.includes(c.occurrenceId) ? live : [c.occurrenceId]; dragRef.current = { kind: "content", ids }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("application/x-commonpdf-content", JSON.stringify(ids)); e.dataTransfer.setData("text/plain", `content:${ids.join(",")}`); setDragPreview({ count: ids.length, label: (c.text || label).slice(0, 48), x: e.clientX + 14, y: e.clientY + 14 }); }} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (dragRef.current?.kind !== "content") return; const rect = e.currentTarget.getBoundingClientRect(); setDrop({ key: c.occurrenceId, mode: e.clientY - rect.top > rect.height / 2 ? "after" : "before" }); }} onDrop={(e) => { e.preventDefault(); const payload = dragRef.current; dragRef.current = null; setDrop(null); setDragPreview(null); if (payload?.kind !== "content") return; const siblings = state.contentByTag.get(c.parentId) ?? []; const at = siblings.findIndex((x) => x.occurrenceId === c.occurrenceId); const rect = e.currentTarget.getBoundingClientRect(); const index = e.clientY - rect.top > rect.height / 2 ? at + 1 : at; engine.selectContentIds(payload.ids); void engine.moveSelectedContent({ parentId: c.parentId, index }); }} onDragEnd={() => { dragRef.current = null; setDrop(null); setDragPreview(null); }} onMouseDown={(e) => { if (e.button !== 0) return; containerRef.current?.focus({ preventScroll: true }); const contentRows = rows.flatMap((x) => x.content ? [x.content] : []); const at = contentRows.findIndex((x) => x.occurrenceId === c.occurrenceId); const old = state.contentSelection.length ? contentRows.findIndex((x) => x.occurrenceId === state.contentSelection[0]) : -1; const range = e.shiftKey && old >= 0 ? contentRows.slice(Math.min(old, at), Math.max(old, at) + 1) : undefined; engine.selectContent(c, { additive: e.ctrlKey || e.metaKey, range }); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); if (!state.contentSelection.includes(c.occurrenceId)) engine.selectContent(c); setMenu({ id: c.parentId, x: e.clientX, y: e.clientY, content: c }); }} title={c.text ?? label}>
              <span className="caret none" aria-hidden="true" />
              <ContentIcon type={c.type} />
              <span className="tag-name">{label}</span>
              {display.contentTypes && <span className="mapped">{c.type}</span>}
              {display.mcidValues && c.mcid !== undefined && <span className="mapped">MCID {c.mcid}</span>}
              <span className="spacer" />
              {display.pageNumbers && <span className="pg">p{c.page + 1}</span>}
            </div>;
          }
          const n = state.idx.byId.get(r.id)!;
          const hasKids = !!n.k?.length || (n.mc ?? 0) > 0 || (n.ob ?? 0) > 0;
          const open = state.expanded.has(r.id);
          const preview = previewText(n);
          const details = [display.mappedRoles && n.s ? `mapped to ${n.s}` : "", display.pageNumbers && n.pg !== undefined ? `page ${n.pg + 1}` : "", display.inlineDescriptions ? preview : ""].filter(Boolean).join(", ");
          return (
            <div
              key={r.id}
              id={`row-${r.id}`}
              role="treeitem"
              aria-level={r.depth}
              aria-expanded={hasKids ? open : undefined}
              aria-selected={selected.has(r.id)}
              aria-label={details ? `${n.t}, ${details}` : n.t}
              className={`row${selected.has(r.id) ? " selected" : ""}${state.cutSelection.includes(r.id) ? " cut-pending" : ""}${state.focus === r.id ? " focused" : ""}${drop?.key === String(r.id) ? ` drop-${drop.mode}` : ""}`}
              draggable
              onDragStart={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) { e.preventDefault(); return; } const live = engine.state.selection; const ids = live.includes(r.id) ? live : [r.id]; dragRef.current = { kind: "tags", ids }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("application/x-commonpdf-tags", JSON.stringify(ids)); e.dataTransfer.setData("text/plain", `tags:${ids.join(",")}`); setDragPreview({ count: ids.length, label: `${n.t}${preview ? ` · ${preview.slice(0, 45)}` : ""}`, x: e.clientX + 14, y: e.clientY + 14 }); }}
              onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; const rect = e.currentTarget.getBoundingClientRect(); const y = e.clientY - rect.top; const mode = y < rect.height * 0.25 ? "before" : y > rect.height * 0.75 ? "after" : "inside"; const contentDrag = dragRef.current?.kind === "content"; const parent = mode === "inside" ? r.id : state.idx.parent.get(r.id) ?? 0; const moving = dragRef.current?.kind === "tags" ? dragRef.current.ids : state.selection; const invalid = !contentDrag && moving.some((id) => isDescendant(state.idx, parent, id) || (mode === "inside" && (id === r.id || isDescendant(state.idx, r.id, id)))); setDrop({ key: String(r.id), mode: invalid ? "invalid" : mode }); if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current); if (!invalid && mode === "inside" && !state.expanded.has(r.id)) hoverTimer.current = window.setTimeout(() => engine.toggleExpanded(r.id, true), 600); }}
              onDragLeave={() => setDrop((d) => d?.key === String(r.id) ? null : d)}
               onDrop={(e) => { e.preventDefault(); const payload = dragRef.current; const d = drop?.key === String(r.id) ? drop : null; dragRef.current = null; setDrop(null); setDragPreview(null); if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current); if (!d || d.mode === "invalid" || !payload) return engine.info("That destination would create an invalid structure"); if (payload.kind === "content") { engine.selectContentIds(payload.ids); if (d.mode === "inside") { engine.toggleExpanded(r.id, true); void engine.moveSelectedContent({ parentId: r.id, index: (state.contentByTag.get(r.id) ?? []).length }); return; } const parentId = state.idx.parent.get(r.id) ?? 0; if (!parentId) return engine.info("Drop the content inside a tag"); const siblings = state.idx.byId.get(parentId)?.k ?? []; const at = siblings.findIndex((x) => x.id === r.id); const next = siblings[at + 1]; void engine.moveSelectedContent(d.mode === "before" ? { parentId, beforeElementId: r.id } : next ? { parentId, beforeElementId: next.id } : { parentId }); return; } const moving = new Set(payload.ids); const parent = d.mode === "inside" ? r.id : state.idx.parent.get(r.id) ?? 0; const siblings = parent === 0 ? state.tree : state.idx.byId.get(parent)?.k ?? []; const at = d.mode === "before" ? siblings.findIndex((x) => x.id === r.id) : d.mode === "after" ? siblings.findIndex((x) => x.id === r.id) + 1 : siblings.length; const before = d.mode === "inside" ? 0 : placeBefore(siblings, at, moving); void engine.moveSelectionTo(payload.ids, { parent, before }); }}
               onDragEnd={() => { dragRef.current = null; setDrop(null); setDragPreview(null); if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current); }}
              style={{ top: index * ROW_HEIGHT, paddingLeft: 4 + r.depth * 14 }}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                containerRef.current?.focus({ preventScroll: true });
                engine.selectTreeTag(r.id, { additive: e.ctrlKey || e.metaKey, range: e.shiftKey });
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                containerRef.current?.focus();
                if (!selected.has(r.id)) engine.selectOnly(r.id);
                 setMenu({ id: r.id, x: e.clientX, y: e.clientY });
              }}
            >
              <span className={`caret${hasKids ? "" : " none"}`} onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); if (hasKids) engine.toggleExpanded(r.id); }} aria-hidden="true">
                {hasKids ? (open ? "▾" : "▸") : ""}
              </span>
              <TypeIcon type={effectiveType(n)} />
              <span className="tag-name" title={n.t}>{n.t}</span>
              {display.mappedRoles && n.s && <span className="mapped">{n.s}</span>}
              {display.inlineDescriptions && preview && <span className="preview" title={preview}>{preview}</span>}
              <span className="spacer" />
              {display.pageNumbers && n.pg !== undefined && <span className="pg">p{n.pg + 1}</span>}
            </div>
          );
        })}
      </div>
      {menu && <ContextMenu engine={engine} items={menu.content ? contentContextMenu(engine) : tagContextMenu(engine)} x={menu.x} y={menu.y} label={menu.content ? "Content actions" : `${state.idx.byId.get(menu.id)?.t ?? "Tag"} actions`} onClose={() => { setMenu(null); containerRef.current?.focus(); }} onAction={(action) => { if (action.startsWith("tag:")) { const role = action.slice(4); if (menu.content) void engine.createTagFromSelectedContent(role); else void engine.createRelative(role, "sibling"); } else engine.run(action); }} />}
      {(moveOpen || state.moveDialog) && <MoveDialog engine={engine} state={state} onClose={() => { setMoveOpen(false); engine.closeMoveDialog(); }} />}
      {dragPreview && createPortal(<div className="drag-preview" style={{ left: dragPreview.x, top: dragPreview.y }}><span className="tree-icon" aria-hidden="true">◇</span>{dragPreview.label}{dragPreview.count > 1 ? ` · ${dragPreview.count} selected` : ""}</div>, document.body)}
    </div>
  );
}

function MoveDialog({ engine, state, onClose }: { engine: Engine; state: EngineState; onClose: () => void }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState("");
  const [type, setType] = useState("");
  const [placement, setPlacement] = useState<"start" | "end" | "before" | "after">("end");
  const [destination, setDestination] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set(state.tree.map((node) => node.id)));
  const [scrollTop, setScrollTop] = useState(0);
  const filtering = !!(search || page || type);
  const matches = (id: number) => {
    const node = state.idx.byId.get(id);
    if (!node) return false;
    const text = `${node.t} ${node.s ?? ""} ${previewText(node)}`.toLowerCase();
    return (!search || text.includes(search.toLowerCase())) && (!page || String((node.pg ?? -1) + 1) === page) && (!type || node.t === type || node.s === type);
  };
  const rows = useMemo(() => {
    if (filtering) return state.idx.order.filter(matches);
    const out: number[] = [];
    const walk = (nodes: TagNode[]) => {
      for (const node of nodes) {
        out.push(node.id);
        if (expanded.has(node.id) && node.k) walk(node.k);
      }
    };
    walk(state.tree);
    return out;
  }, [filtering, search, page, type, expanded, state.idx, state.tree]);
  const index = destination === null ? -1 : rows.indexOf(destination);
  const start = Math.max(0, Math.floor(scrollTop / 22) - 4);
  const visible = rows.slice(start, start + 16);
  const path = destination === null ? "" : [...ancestors(state.idx, destination)].reverse().map((id) => state.idx.byId.get(id)?.t).filter(Boolean).concat(state.idx.byId.get(destination)?.t ?? []).join(" › ");
  const selectedText = state.pageSelection.map((item) => item.selectedText || item.text || item.type).filter(Boolean).join(", ") || state.contentSelection.map((id) => [...state.contentByTag.values()].flat().find((row) => row.occurrenceId === id)?.text || "content").join(", ");
  const invalid = destination !== null && !state.contentSelection.length && state.selection.some((id) => id === destination || isDescendant(state.idx, destination, id));
  const choose = (delta: number) => { if (!rows.length) return; const next = rows[Math.max(0, Math.min(rows.length - 1, (index < 0 ? 0 : index) + delta))]; setDestination(next); };
  const apply = () => {
    if (destination === null || invalid) return;
    const parent = state.idx.parent.get(destination) ?? 0;
    const siblings = parent === 0 ? state.tree : state.idx.byId.get(parent)?.k ?? [];
    const at = siblings.findIndex((node) => node.id === destination);
    const target = placement === "start" ? { parentId: destination, index: 0 } : placement === "end" ? { parentId: destination } : { parentId: parent, beforeElementId: placement === "before" ? destination : siblings[at + 1]?.id };
    onClose();
    if (state.contentSelection.length) { void engine.moveSelectedContent(target); return; }
    const inside = placement === "start" || placement === "end";
    const firstChild = state.idx.byId.get(destination)?.k?.[0]?.id ?? 0;
    void engine.moveSelectionTo(state.selection, { parent: inside ? destination : parent, before: placement === "start" ? firstChild : placement === "end" ? 0 : target.beforeElementId ?? 0 });
  };
  return createPortal(
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <div className="move-dialog" role="dialog" aria-modal="true" aria-label="Move to tag" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); choose(event.key === "ArrowDown" ? 1 : -1); } }}>
        <h2>Move to Tag</h2>
        <div className="move-filters">
          <input autoFocus placeholder="Search tag, role, or text" value={search} onChange={(event) => setSearch(event.target.value)} />
          <input type="number" min="1" placeholder="Page" value={page} onChange={(event) => setPage(event.target.value)} />
          <select value={type} onChange={(event) => setType(event.target.value)}><option value="">All tag types</option>{[...new Set(state.idx.order.map((id) => state.idx.byId.get(id)?.t).filter(Boolean))].map((tag) => <option key={tag} value={tag}>{tag}</option>)}</select>
        </div>
        <div className="move-preview">Selected: {selectedText || `${state.selection.length || state.contentSelection.length} element(s)`}{path && <> · Destination: {path}</>}</div>
        <div className="move-nav"><button type="button" disabled={index <= 0} onClick={() => choose(-1)}>Previous result</button><span>{rows.length ? `${Math.max(index, 0) + 1} of ${rows.length}` : "No matches"}</span><button type="button" disabled={index < 0 || index >= rows.length - 1} onClick={() => choose(1)}>Next result</button></div>
        <div className="move-destinations" role="tree" onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
          <div style={{ height: rows.length * 22, position: "relative" }}>
            {visible.map((id, offset) => {
              const node = state.idx.byId.get(id)!;
              const depth = state.idx.depth.get(id) ?? 0;
              return <button key={id} type="button" role="treeitem" aria-selected={destination === id} aria-expanded={node.k?.length ? expanded.has(id) : undefined} className={destination === id ? "selected" : ""} style={{ top: (start + offset) * 22, paddingLeft: 8 + depth * 12 }} onClick={() => setDestination(id)} onDoubleClick={() => node.k?.length && setExpanded((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; })}>{!filtering && node.k?.length ? (expanded.has(id) ? "▾ " : "▸ ") : ""}{node.t}{node.s ? ` (${node.s})` : ""}{previewText(node) ? ` · ${previewText(node).slice(0, 60)}` : ""}{node.pg !== undefined ? ` · p${node.pg + 1}` : ""}</button>;
            })}
          </div>
        </div>
        {invalid && <p className="move-invalid">That destination is inside the selection.</p>}
        <label>Placement <select value={placement} onChange={(event) => setPlacement(event.target.value as typeof placement)}><option value="start">Inside at beginning</option><option value="end">Inside at end</option><option value="before">Before destination</option><option value="after">After destination</option></select></label>
        <div className="dialog-actions"><button type="button" disabled={destination === null || invalid} onClick={apply}>Move</button><button type="button" onClick={onClose}>Cancel</button></div>
      </div>
    </div>,
    document.body,
  );
}
