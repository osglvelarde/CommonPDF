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

export function TableEditor({ engine, state }: { engine: Engine; state: EngineState }) {
  const tables = useMemo(() => state.idx.order.filter((id) => effectiveType(state.idx.byId.get(id)!) === "Table"), [state.idx]);
  const tableId = state.tableId !== null && state.idx.byId.has(state.tableId) ? state.tableId : tables[0] ?? null;
  const table = tableId !== null ? state.idx.byId.get(tableId) : undefined;
  const rows = useMemo(() => (table ? tableRows(table) : []), [table]);
  const [cur, setCur] = useState({ r: 0, c: 0 });
  const [text, setText] = useState<Map<number, string>>(new Map());
  const gridRef = useRef<HTMLDivElement>(null);
  const [summary, setSummary] = useState(table?.sum ?? "");

  useEffect(() => setSummary(table?.sum ?? ""), [table?.id, table?.sum]);
  useEffect(() => {
    setCur({ r: 0, c: 0 });
    gridRef.current?.focus();
  }, [tableId]);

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
  }, [engine, table?.id]);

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

  const move = (dr: number, dc: number) => {
    const r = Math.max(0, Math.min(rows.length - 1, cur.r + dr));
    const c = Math.max(0, Math.min((rows[r]?.cells.length ?? 1) - 1, dr ? cur.c : cur.c + dc));
    setCur({ r, c });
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
      case "]": return act(() => engine.setTable(tables[(tables.indexOf(table.id) + 1) % tables.length]));
      case "[": return act(() => engine.setTable(tables[(tables.indexOf(table.id) - 1 + tables.length) % tables.length]));
    }
    if (!cell) return;
    switch (chord) {
      case "h":
        return act(() => void engine.retag(effectiveType(cell) === "TH" ? "TD" : "TH", [cell.id]));
      case "s":
        return act(() => {
          const next = SCOPES[(SCOPES.indexOf(cell.sc ?? "") + 1) % SCOPES.length];
          if (effectiveType(cell) !== "TH" && next) void engine.retag("TH", [cell.id]).then(() => engine.setAttr(cell.id, "Scope", next));
          else void engine.setAttr(cell.id, "Scope", next);
        });
      case "shift+r":
        return act(async () => {
          const ids = row.cells.map((c) => c.id);
          await engine.retag("TH", ids.filter((id) => effectiveType(state.idx.byId.get(id)!) !== "TH"));
          for (const id of ids) await engine.setAttr(id, "Scope", "Column");
        });
      case "shift+c":
        return act(async () => {
          const ids = rows.map((r) => r.cells[cur.c]?.id).filter((x): x is number => x !== undefined);
          await engine.retag("TH", ids.filter((id) => effectiveType(state.idx.byId.get(id)!) !== "TH"));
          for (const id of ids) await engine.setAttr(id, "Scope", "Row");
        });
      case "ctrl+right": return act(() => void engine.setAttr(cell.id, "ColSpan", String((cell.cs ?? 1) + 1)));
      case "ctrl+left": return act(() => void engine.setAttr(cell.id, "ColSpan", String(Math.max(1, (cell.cs ?? 1) - 1))));
      case "ctrl+down": return act(() => void engine.setAttr(cell.id, "RowSpan", String((cell.rs ?? 1) + 1)));
      case "ctrl+up": return act(() => void engine.setAttr(cell.id, "RowSpan", String(Math.max(1, (cell.rs ?? 1) - 1))));
      case "enter": return act(() => engine.selectOnly(cell.id));
    }
  };

  return (
    <div className="view table-view" data-testid="table-editor">
      <div className="view-head">
        <span>
          Table {tables.indexOf(table.id) + 1} of {tables.length} · page {(table.pg ?? 0) + 1} · {rows.length} rows
        </span>
        <span className="spacer" />
        {irregular ? <span className="error-text">Rows have {[...new Set(widths)].join(" / ")} columns</span> : <span className="ok-text">{widths[0] ?? 0} columns</span>}
      </div>
      <div
        className="table-grid"
        tabIndex={0}
        ref={gridRef}
        onKeyDown={onKey}
        role="grid"
        aria-label="Table cells"
        aria-activedescendant={cell ? `tc-${cell.id}` : undefined}
        data-testid="table-grid"
      >
        <table>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={r.node.id} role="row" className={r.section ? `sec-${r.section}` : ""}>
                {r.cells.map((c, ci) => {
                  const th = effectiveType(c) === "TH";
                  const active = ri === cur.r && ci === Math.min(cur.c, r.cells.length - 1);
                  return (
                    <td
                      key={c.id}
                      id={`tc-${c.id}`}
                      role="gridcell"
                      aria-selected={active}
                      colSpan={c.cs ?? 1}
                      rowSpan={c.rs ?? 1}
                      className={`${th ? "th" : "td"}${active ? " active" : ""}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        gridRef.current?.focus();
                        setCur({ r: ri, c: ci });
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
        <kbd>Arrows</kbd> move <kbd>H</kbd> header/data <kbd>S</kbd> scope <kbd>Shift+R</kbd> header row <kbd>Shift+C</kbd> header column
        <kbd>Ctrl+Arrows</kbd> spans <kbd>Enter</kbd> show in tree <kbd>[</kbd>/<kbd>]</kbd> table
      </div>
    </div>
  );
}
