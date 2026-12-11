import { useEffect, useMemo, useRef, useState } from "react";
import { tableWidths } from "./checks";
import type { Engine, EngineState } from "./engine";
import { chordFromEvent } from "./keymap";
import { effectiveType, subtreeIds, type TagNode } from "./model";

const SCOPES = ["", "Column", "Row", "Both"];

interface Row {
  node: TagNode;
  section: string;
  cells: TagNode[];
}

function tableRows(table: TagNode): Row[] {
  const rows: Row[] = [];
  const cellsOf = (tr: TagNode) => (tr.k ?? []).filter((c) => ["TH", "TD"].includes(effectiveType(c)));
  for (const k of table.k ?? []) {
    const t = effectiveType(k);
    if (t === "TR") rows.push({ node: k, section: "", cells: cellsOf(k) });
    else if (t === "THead" || t === "TBody" || t === "TFoot")
      for (const r of k.k ?? []) if (effectiveType(r) === "TR") rows.push({ node: r, section: t, cells: cellsOf(r) });
  }
  return rows;
}

function rectIds(rows: Row[], a: { r: number; c: number }, b: { r: number; c: number }): number[] {
  const r0 = Math.min(a.r, b.r);
  const r1 = Math.max(a.r, b.r);
  const c0 = Math.min(a.c, b.c);
  const c1 = Math.max(a.c, b.c);
  const ids: number[] = [];
  for (let r = r0; r <= r1; r++) {
    const cells = rows[r]?.cells ?? [];
    for (let c = c0; c <= Math.min(c1, cells.length - 1); c++) ids.push(cells[c].id);
  }
  return ids;
}

export function TableEditor({ engine, state }: { engine: Engine; state: EngineState }) {
  const tables = useMemo(() => state.idx.order.filter((id) => effectiveType(state.idx.byId.get(id)!) === "Table"), [state.idx]);
  const tableId = state.tableId !== null && state.idx.byId.has(state.tableId) ? state.tableId : tables[0] ?? null;
  const table = tableId !== null ? state.idx.byId.get(tableId) : undefined;
  const rows = useMemo(() => (table ? tableRows(table) : []), [table]);
  const cellIds = useMemo(() => new Set(rows.flatMap((r) => r.cells.map((c) => c.id))), [rows]);
  const picked = state.selection.filter((id) => cellIds.has(id));
  const [cur, setCur] = useState({ r: 0, c: 0 });
  const [text, setText] = useState<Map<number, string>>(new Map());
  const gridRef = useRef<HTMLDivElement>(null);
  const anchor = useRef({ r: 0, c: 0 });
  const [summary, setSummary] = useState(table?.sum ?? "");
  const [cellRole, setCellRole] = useState<"TD" | "TH">("TH");
  const [cellScope, setCellScope] = useState("");

  useEffect(() => setSummary(table?.sum ?? ""), [table?.id, table?.sum]);
  useEffect(() => {
    const found = table ? tableRows(table) : [];
    let at = { r: 0, c: 0 };
    if (state.focus !== null) {
      for (let r = 0; r < found.length; r++) {
        const c = found[r].cells.findIndex((item) => item.id === state.focus);
        if (c >= 0) {
          at = { r, c };
          break;
        }
      }
    }
    anchor.current = at;
    setCur(at);
    const first = found[at.r]?.cells[at.c];
    if (first && first.id !== state.focus) engine.selectOnly(first.id, { scrollPage: false });
    gridRef.current?.focus();
    // Only when the open table changes. Cell clicks update the cursor themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, tableId]);

  useEffect(() => {
    if (state.focus === null) return;
    for (let r = 0; r < rows.length; r++) {
      const c = rows[r].cells.findIndex((item) => item.id === state.focus);
      if (c >= 0) {
        setCur({ r, c });
        return;
      }
    }
  }, [rows, state.focus]);

  useEffect(() => {
    if (!table) return;
    let live = true;
    const pg = table.pg ?? 0;
    void engine.contentInfo(pg, pg + 3).then((info) => {
      if (!live) return;
      const own = new Map<number, string>();
      for (const c of info) own.set(c.id, own.has(c.id) ? `${own.get(c.id)} ${c.tx}` : c.tx);
      const out = new Map<number, string>();
      for (const r of tableRows(table))
        for (const cell of r.cells) out.set(cell.id, subtreeIds(cell).map((id) => own.get(id) ?? "").filter(Boolean).join(" "));
      setText(out);
    });
    return () => {
      live = false;
    };
  }, [engine, table?.id, state.idx]);

  if (!table) {
    return (
      <div className="view" data-testid="table-editor">
        <div className="empty-state">No Table tags in this document. Select rows of content in the Tags view and wrap them (W) in a Table.</div>
      </div>
    );
  }

  const row = rows[Math.min(cur.r, rows.length - 1)];
  const cell = row?.cells[Math.min(cur.c, (row?.cells.length ?? 1) - 1)];
  const widths = tableWidths(table);
  const irregular = new Set(widths).size > 1;
  const targets = () => (picked.length ? picked : cell ? [cell.id] : []);

  const focusAt = (r: number, c: number, ids: number[]) => {
    const next = rows[r]?.cells[c];
    if (!next) return;
    setCur({ r, c });
    engine.selectIds(ids.length ? ids : [next.id], next.id);
  };

  const replace = (r: number, c: number) => {
    anchor.current = { r, c };
    const id = rows[r]?.cells[c]?.id;
    if (id) focusAt(r, c, [id]);
  };

  const toggle = (r: number, c: number) => {
    const id = rows[r]?.cells[c]?.id;
    if (!id) return;
    const have = state.selection.filter((x) => cellIds.has(x));
    const next = have.includes(id) ? have.filter((x) => x !== id) : [...have, id];
    anchor.current = { r, c };
    if (!next.length) replace(r, c);
    else focusAt(r, c, next);
  };

  const extend = (r: number, c: number) => focusAt(r, c, rectIds(rows, anchor.current, { r, c }));

  const move = (dr: number, dc: number) => {
    const r = Math.max(0, Math.min(rows.length - 1, cur.r + dr));
    const c = Math.max(0, Math.min((rows[r]?.cells.length ?? 1) - 1, dr ? cur.c : cur.c + dc));
    replace(r, c);
  };

  const extendMove = (dr: number, dc: number) => {
    const r = Math.max(0, Math.min(rows.length - 1, cur.r + dr));
    const c = Math.max(0, Math.min((rows[r]?.cells.length ?? 1) - 1, dc ? cur.c + dc : cur.c));
    extend(r, c);
  };

  const insert = (where: "left" | "right" | "end") => {
    if (!cell) return;
    const done = () => gridRef.current?.focus();
    if (where === "end") void engine.appendStructure("TD", state.idx.parent.get(cell.id) ?? 0).then(done);
    else void engine.insertSibling("TD", cell.id, where === "left" ? "before" : "after").then(done);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const chord = chordFromEvent(e.nativeEvent);
    const act = (fn: () => void) => {
      e.preventDefault();
      e.stopPropagation();
      fn();
    };
    switch (chord) {
      case "up": case "k": return act(() => move(-1, 0));
      case "down": case "j": return act(() => move(1, 0));
      case "left": return act(() => move(0, -1));
      case "right": return act(() => move(0, 1));
      case "shift+up": case "shift+k": return act(() => extendMove(-1, 0));
      case "shift+down": case "shift+j": return act(() => extendMove(1, 0));
      case "shift+left": return act(() => extendMove(0, -1));
      case "shift+right": return act(() => extendMove(0, 1));
      case "]": return act(() => engine.setTable(tables[(tables.indexOf(table.id) + 1) % tables.length]));
      case "[": return act(() => engine.setTable(tables[(tables.indexOf(table.id) - 1 + tables.length) % tables.length]));
    }
    if (!cell) return;
    const ids = targets();
    switch (chord) {
      case "h":
        return act(() => void engine.retag(effectiveType(cell) === "TH" ? "TD" : "TH", ids));
      case "s":
        return act(() => {
          const next = SCOPES[(SCOPES.indexOf(cell.sc ?? "") + 1) % SCOPES.length];
          if (next) void engine.setCellRole(ids, "TH", next);
          else for (const id of ids) void engine.setAttr(id, "Scope", "");
        });
      case "shift+r":
        return act(() => void engine.setCellRole(row.cells.map((c) => c.id), "TH", "Column"));
      case "shift+c":
        return act(() => void engine.setCellRole(rows.map((r) => r.cells[cur.c]?.id).filter((x): x is number => x !== undefined), "TH", "Row"));
      case "ctrl+right": return act(() => void engine.setAttr(cell.id, "ColSpan", String((cell.cs ?? 1) + 1)));
      case "ctrl+left": return act(() => void engine.setAttr(cell.id, "ColSpan", String(Math.max(1, (cell.cs ?? 1) - 1))));
      case "ctrl+down": return act(() => void engine.setAttr(cell.id, "RowSpan", String((cell.rs ?? 1) + 1)));
      case "ctrl+up": return act(() => void engine.setAttr(cell.id, "RowSpan", String(Math.max(1, (cell.rs ?? 1) - 1))));
      case "enter": return act(() => engine.selectOnly(cell.id));
    }
  };

  const index = tables.indexOf(table.id);
  const cols = widths.length ? Math.max(...widths) : 0;
  const count = targets().length;
  return (
    <div className="view table-view" data-testid="table-editor">
      <div className="table-toolbar">
        <button type="button" className="nav" aria-label="Previous table" disabled={index <= 0} onClick={() => engine.setTable(tables[index - 1])}>
          ‹
        </button>
        <button type="button" className="nav" aria-label="Next table" disabled={index < 0 || index >= tables.length - 1} onClick={() => engine.setTable(tables[index + 1])}>
          ›
        </button>
        <strong>
          Table {index + 1} of {tables.length}
        </strong>
        <span>page {(table.pg ?? 0) + 1}</span>
        <button type="button" className="nav table-reload" aria-label="Reload table editor" title="Reload table data from the tag tree" onClick={() => engine.setTable(table.id)}>
          ↻
        </button>
        {irregular ? <span className="error-text">Rows have {[...new Set(widths)].join(" / ")} columns</span> : <span className="ok-text">{cols} columns</span>}
        <span className="spacer" />
        <span>{count} cell{count === 1 ? "" : "s"} selected</span>
      </div>
      <div className="table-toolbar">
        <button type="button" className="act" data-testid="table-insert-cell" disabled={!cell} title="Add an empty cell at the end of this row" onClick={() => insert("end")}>
          Insert cell
        </button>
        <button type="button" className="act" data-testid="table-insert-left" disabled={!cell} title="Insert an empty cell to the left of the active cell" onClick={() => insert("left")}>
          Insert cell to the left
        </button>
        <button type="button" className="act" data-testid="table-insert-right" disabled={!cell} title="Insert an empty cell to the right of the active cell" onClick={() => insert("right")}>
          Insert cell to the right
        </button>
        <label className="table-control">Type <select value={cellRole} onChange={(e) => setCellRole(e.target.value as "TD" | "TH")}><option value="TH">TH</option><option value="TD">TD</option></select></label>
        <label className="table-control">Scope <select value={cellScope} disabled={cellRole === "TD"} onChange={(e) => setCellScope(e.target.value)}><option value="">None</option><option value="Row">Row</option><option value="Column">Column</option><option value="Both">Both</option></select></label>
        <button type="button" className="act" data-testid="table-apply-cells" disabled={!count} title="Apply type and scope to all selected cells" onClick={() => void engine.setCellRole(targets(), cellRole, cellScope)}>Apply to selected</button>
        <button type="button" className="act" disabled={!count} title="Span selected cells across one more column" onClick={() => void engine.setCellSpans(targets(), "ColSpan", 1)}>Column span +</button>
        <button type="button" className="act" disabled={!count} title="Reduce selected cells by one column span" onClick={() => void engine.setCellSpans(targets(), "ColSpan", -1)}>Column span −</button>
        <button type="button" className="act" disabled={!count} title="Span selected cells across one more row" onClick={() => void engine.setCellSpans(targets(), "RowSpan", 1)}>Row span +</button>
        <button type="button" className="act" disabled={!count} title="Reduce selected cells by one row span" onClick={() => void engine.setCellSpans(targets(), "RowSpan", -1)}>Row span −</button>
      </div>
      <div
        className="table-grid"
        tabIndex={0}
        ref={gridRef}
        onKeyDown={onKey}
        role="grid"
        aria-label="Table cells"
        aria-multiselectable="true"
        aria-activedescendant={cell ? `tc-${cell.id}` : undefined}
        data-testid="table-grid"
      >
        <table>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={r.node.id} role="row" className={r.section ? `sec-${r.section}` : ""}>
                {r.cells.map((c, ci) => {
                  const th = effectiveType(c) === "TH";
                  const span = r.cells.reduce((n, item) => n + (item.cs ?? 1), 0);
                  const banner = r.cells.length === 1 && span > 1;
                  const active = c.id === state.focus || (ri === cur.r && ci === Math.min(cur.c, r.cells.length - 1) && state.focus === c.id);
                  const on = picked.includes(c.id) || active;
                  return (
                    <td
                      key={c.id}
                      id={`tc-${c.id}`}
                      role="gridcell"
                      aria-selected={on}
                      colSpan={c.cs ?? 1}
                      rowSpan={c.rs ?? 1}
                      className={`${banner ? "banner" : th ? "th" : "td"}${on ? " picked" : ""}${c.id === state.focus ? " active" : ""}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        gridRef.current?.focus();
                        if (e.shiftKey) extend(ri, ci);
                        else if (e.ctrlKey || e.metaKey) toggle(ri, ci);
                        else replace(ri, ci);
                      }}
                    >
                      <span className="cell-tag">
                        {c.t}
                        {c.sc ? ` · ${c.sc}` : ""}
                      </span>
                      <span className="cell-text">{text.get(c.id) || "\u00A0"}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <label className="row-field">
        <span>Summary</span>
        <input
          aria-label="Table summary"
          value={summary}
          placeholder="Optional: describe complex tables"
          onChange={(e) => setSummary(e.target.value)}
          onBlur={() => void engine.setAttr(table.id, "Summary", summary)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              void engine.setAttr(table.id, "Summary", summary);
              gridRef.current?.focus();
            }
          }}
        />
      </label>
      <div className="keys-hint">
        <kbd>Click</kbd> one cell <kbd>Ctrl+click</kbd> toggle <kbd>Shift+click</kbd> or <kbd>Shift+arrows</kbd> a block. The buttons apply to every selected cell.
      </div>
    </div>
  );
}
