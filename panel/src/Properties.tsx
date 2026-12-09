import { useEffect, useRef, useState } from "react";
import type { Engine, EngineState } from "./engine";
import { describeChord } from "./keymap";
import { STANDARD_TYPES, type TagNode, type TextField } from "./model";

const LANGS = ["en-US", "en-GB", "es-ES", "es-PE", "es-MX", "es-419", "fr-FR", "fr-CA", "pt-BR", "de-DE", "it-IT", "zh-CN", "ja-JP", "ko-KR"];

function Field({
  engine,
  state,
  node,
  field,
  label,
  multiline,
}: {
  engine: Engine;
  state: EngineState;
  node: TagNode;
  field: TextField;
  label: string;
  multiline?: boolean;
}) {
  const value = node[field] ?? "";
  const [draft, setDraft] = useState(value);
  const editing = state.editing?.field === field && state.editing.id === node.id;
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, node.id, editing]);

  useEffect(() => {
    if (editing && ref.current && document.activeElement !== ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, [editing]);

  const shortcut = engine.shortcutFor(actionFor(field));
  const common = {
    ref,
    id: `field-${field}`,
    value: draft,
    "data-testid": `field-${field}`,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => setDraft(e.target.value),
    onFocus: () => {
      if (!editing) engineBeginFromUi(engine, field);
    },
    onBlur: () => {
      if (state.editing?.field === field) void engine.commitEdit(draft);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setDraft(value);
        engine.cancelEdit();
        focusTree();
      } else if (e.key === "Enter" && !(multiline && e.shiftKey)) {
        e.preventDefault();
        void engine.commitEdit(draft);
        focusTree();
      }
      e.stopPropagation();
    },
  };

  return (
    <div className={`field${editing ? " editing" : ""}`}>
      <label htmlFor={`field-${field}`}>
        {label}
        {shortcut && <kbd>{describeChord(shortcut)}</kbd>}
      </label>
      {multiline ? (
        <textarea {...common} rows={3} placeholder={editing ? "Type, then Enter to save · Esc to cancel" : "None"} />
      ) : field === "lang" ? (
        <>
          <input {...common} list="langs" placeholder={editing ? "e.g. en-US, then Enter" : "Inherited"} />
          <datalist id="langs">
            {LANGS.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
        </>
      ) : (
        <input {...common} placeholder="None" />
      )}
    </div>
  );
}

function actionFor(field: TextField): string {
  return { alt: "editAlt", act: "editActual", lang: "editLang", ttl: "editTitle", e: "editExpansion" }[field];
}

function engineBeginFromUi(engine: Engine, field: TextField) {
  engine.run(actionFor(field), "panel");
}

export function focusTree(force = false) {
  requestAnimationFrame(() => {
    if (!force && document.activeElement?.closest("[data-testid=pageview]")) return;
    document.querySelector<HTMLElement>("[data-testid=tree]")?.focus();
  });
}

export function Properties({ engine, state }: { engine: Engine; state: EngineState }) {
  const node = state.focus !== null ? state.idx.byId.get(state.focus) : undefined;
  if (!node) {
    return (
      <section className="props empty" aria-label="Properties" data-section="properties">
        <p>
          Press <kbd>J</kbd> to go to the first tag.
        </p>
      </section>
    );
  }
  const issues = state.issuesById.get(node.id) ?? [];
  const multi = state.selection.length > 1;
  return (
    <section className="props" aria-label="Properties" data-testid="properties" data-section="properties">
      <div className="props-head">
        <label htmlFor="field-type">Type</label>
        <select
          id="field-type"
          data-testid="field-type"
          value={node.t}
          onChange={(e) => {
            engine.run(`tag:${e.target.value}`);
            focusTree();
          }}
        >
          {!STANDARD_TYPES.includes(node.t as (typeof STANDARD_TYPES)[number]) && <option value={node.t}>{node.t}</option>}
          {STANDARD_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        {node.s && <span className="mapped">role-mapped to {node.s}</span>}
        <span className="spacer" />
        <span className="meta">
          {multi ? `${state.selection.length} selected` : `#${node.id}`}
          {node.pg !== undefined ? ` · page ${node.pg + 1}` : ""}
          {node.mc ? ` · ${node.mc} content` : ""}
          {node.ob ? ` · ${node.ob} annot` : ""}
        </span>
      </div>
      {issues.length > 0 && (
        <ul className="node-issues" aria-label="Issues for this tag">
          {issues.map((i, n) => (
            <li key={n} className={i.severity}>
              {i.message}
            </li>
          ))}
        </ul>
      )}
      <Field engine={engine} state={state} node={node} field="alt" label="Alternate text" multiline />
      <div className="field-row">
        <Field engine={engine} state={state} node={node} field="act" label="Actual text" />
        <Field engine={engine} state={state} node={node} field="lang" label="Language" />
      </div>
      <div className="field-row">
        <Field engine={engine} state={state} node={node} field="ttl" label="Title" />
        <Field engine={engine} state={state} node={node} field="e" label="Expansion (abbreviation)" />
      </div>
      {(node.t === "TH" || node.t === "TD" || node.s === "TH" || node.s === "TD" || node.t === "Table") && (
        <p className="table-attrs">
          {node.sc ? `Scope ${node.sc}` : node.t === "TH" ? "No scope" : ""}
          {node.rs ? ` · rows ${node.rs}` : ""}
          {node.cs ? ` · columns ${node.cs}` : ""}
          {node.sum ? ` · summary "${node.sum}"` : ""}
          <button className="link" onClick={() => engine.setView("table")}>
            Edit in Table editor <kbd>Alt+4</kbd>
          </button>
        </p>
      )}
    </section>
  );
}
