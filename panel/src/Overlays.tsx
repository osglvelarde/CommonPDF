import { useEffect, useMemo, useRef, useState } from "react";
import type { Engine, EngineState } from "./engine";
import { allActions, describeChord, type ActionInfo } from "./keymap";
import { STANDARD_TYPES } from "./model";

function score(a: ActionInfo, q: string): number {
  if (!q) return 1;
  const hay = `${a.label} ${a.id.replace("tag:", "")}`.toLowerCase();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  let s = 0;
  for (const w of words) {
    const i = hay.indexOf(w);
    if (i < 0) return 0;
    s += i === 0 ? 3 : hay[i - 1] === " " ? 2 : 1;
  }
  if (a.id.toLowerCase() === `tag:${q.toLowerCase()}`) s += 10;
  return s;
}

export function Palette({ engine, state }: { engine: Engine; state: EngineState }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrap = state.overlay?.mode === "wrap";
  const actions = useMemo(
    () =>
      allActions(STANDARD_TYPES)
        .filter((a) => !a.panelOnly && (!wrap || a.group === "Tag"))
        .map((a) => (wrap ? { ...a, label: `Wrap in ${a.id.slice(4)}` } : a)),
    [wrap],
  );
  const results = useMemo(
    () =>
      actions
        .map((a) => ({ a, s: score(a, q) }))
        .filter((r) => r.s > 0)
        .sort((x, y) => y.s - x.s)
        .slice(0, 12)
        .map((r) => r.a),
    [actions, q],
  );

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => setSel(0), [q]);

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={wrap ? "Wrap selection in a new tag" : "Command palette"} data-testid="palette">
      <div className="palette">
        <input
          ref={inputRef}
          value={q}
          placeholder={wrap ? `Wrap ${state.selection.length} tag(s) in… (e.g. L, Table, Sect, Link)` : "Type a command or tag name (e.g. blockquote, link, th)…"}
          aria-label="Command"
          aria-controls="palette-list"
          aria-activedescendant={results[sel] ? `cmd-${sel}` : undefined}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(results.length - 1, s + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              const a = results[sel];
              engine.closeOverlay(a?.id);
            } else if (e.key === "Escape") {
              e.preventDefault();
              engine.closeOverlay();
            }
          }}
        />
        <ul id="palette-list" role="listbox">
          {results.map((a, i) => {
            const chord = wrap ? undefined : engine.shortcutFor(a.id);
            return (
              <li
                key={a.id}
                id={`cmd-${i}`}
                role="option"
                aria-selected={i === sel}
                className={i === sel ? "active" : ""}
                onMouseDown={(e) => {
                  e.preventDefault();
                  engine.closeOverlay(a.id);
                }}
              >
                <span>{a.label}</span>
                <span className="group">{a.group}</span>
                {chord && <kbd>{describeChord(chord)}</kbd>}
              </li>
            );
          })}
          {!results.length && <li className="none">No matching command</li>}
        </ul>
      </div>
    </div>
  );
}

export function Help({ engine, state }: { engine: Engine; state: EngineState }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const groups = useMemo(() => {
    const byGroup = new Map<string, Array<{ label: string; chords: string[] }>>();
    const byAction = new Map<string, string[]>();
    for (const [chord, action] of Object.entries(state.keymap.bindings)) byAction.set(action, [...(byAction.get(action) ?? []), chord]);
    for (const [action, chords] of byAction) {
      const info = allActions(STANDARD_TYPES).find((a) => a.id === action);
      if (!info) continue;
      byGroup.set(info.group, [...(byGroup.get(info.group) ?? []), { label: info.label, chords }]);
    }
    return [...byGroup.entries()];
  }, [state.keymap]);

  return (
    <div
      className="overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      data-testid="help"
      tabIndex={-1}
      ref={ref}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "?" || e.key === "Enter") {
          e.preventDefault();
          engine.closeOverlay();
        }
      }}
    >
      <div className="help">
        <header>
          <h2>Keyboard shortcuts</h2>
          <span>
            {state.hostKind === "app" ? (
              <>
                These work on the page and in the panel. File: <kbd>Ctrl+O</kbd> open, <kbd>Ctrl+S</kbd> save, <kbd>Ctrl+Shift+S</kbd> save as,{" "}
                <kbd>Ctrl+=</kbd>/<kbd>Ctrl+-</kbd> or <kbd>Ctrl</kbd>+scroll zoom. <kbd>Esc</kbd> closes.
              </>
            ) : (
              <>
                In Acrobat these work on the page while <b>Tag Mode</b> is on (<kbd>Ctrl+Alt+T</kbd>), and always inside this panel. <kbd>Esc</kbd> closes.
              </>
            )}
          </span>
        </header>
        <div className="help-grid">
          {groups.map(([group, items]) => (
            <section key={group}>
              <h3>{group}</h3>
              <table>
                <tbody>
                  {items.map((it) => (
                    <tr key={it.label}>
                      <td>
                        {it.chords.map((c) => (
                          <kbd key={c}>{describeChord(c)}</kbd>
                        ))}
                      </td>
                      <td>{it.label}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
