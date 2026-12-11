import { useEffect, useRef, useState } from "react";
import type { Engine, EngineState } from "./engine";
import { describeChord } from "./keymap";
import { effectiveType, STANDARD_TYPES, type TagNode, type TextField } from "./model";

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

function SummaryField({ engine, node }: { engine: Engine; node: TagNode }) {
  const [draft, setDraft] = useState(node.sum ?? "");
  useEffect(() => setDraft(node.sum ?? ""), [node.id, node.sum]);
  return (
    <div className="field">
      <label htmlFor="field-summary">Summary</label>
      <textarea
        id="field-summary"
        data-testid="field-summary"
        rows={2}
        value={draft}
        placeholder="Describe a complex table"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void engine.setAttr(node.id, "Summary", draft)}
        onKeyDown={(e) => e.stopPropagation()}
      />
    </div>
  );
}

function cellTargets(state: EngineState, node: TagNode): number[] {
  const picked = state.selection.filter((id) => {
    const item = state.idx.byId.get(id);
    return !!item && (effectiveType(item) === "TH" || effectiveType(item) === "TD");
  });
  return picked.length ? picked : [node.id];
}

function CellStructure({ engine, state, node }: { engine: Engine; state: EngineState; node: TagNode }) {
  const ids = cellTargets(state, node);
  const many = ids.length > 1;
  return (
    <>
      <div className="field">
        <label htmlFor="field-scope">Scope{many ? ` (${ids.length} cells)` : ""}</label>
        <select
          id="field-scope"
          data-testid="field-scope"
          value={node.sc ?? ""}
          onChange={(e) => {
            const value = e.target.value;
            if (!value) {
              for (const id of ids) void engine.setAttr(id, "Scope", "");
            } else void engine.setCellRole(ids, "TH", value);
          }}
        >
          <option value="">None</option>
          <option value="Row">Row</option>
          <option value="Column">Column</option>
          <option value="Both">Both</option>
        </select>
      </div>
      <div className="field-row">
        <SpanField engine={engine} ids={ids} node={node} label="Row span" attr="RowSpan" />
        <SpanField engine={engine} ids={ids} node={node} label="Column span" attr="ColSpan" />
      </div>
    </>
  );
}

const LIST_NUMBERING = [
  ["", "Not specified"], ["None", "None"], ["Disc", "Disc"], ["Circle", "Circle"], ["Square", "Square"],
  ["Decimal", "Decimal"], ["UpperRoman", "Upper Roman"], ["LowerRoman", "Lower Roman"], ["UpperAlpha", "Upper Alpha"], ["LowerAlpha", "Lower Alpha"],
] as const;

function ListProperties({ engine, node }: { engine: Engine; node: TagNode }) {
  const value = node.ln ?? "";
  const examples: Record<string, string[]> = {
    None: ["", "", ""], Disc: ["•", "•", "•"], Circle: ["○", "○", "○"], Square: ["▪", "▪", "▪"],
    Decimal: ["1.", "2.", "3."], UpperRoman: ["I.", "II.", "III."], LowerRoman: ["i.", "ii.", "iii."],
    UpperAlpha: ["A.", "B.", "C."], LowerAlpha: ["a.", "b.", "c."],
  };
  const marks = examples[value] ?? ["1.", "2.", "3."];
  return <fieldset className="list-properties">
    <legend>List Properties</legend>
    <div className="field">
      <label htmlFor="field-list-numbering" title="Defines the semantic numbering style of a list">List numbering</label>
      <select id="field-list-numbering" data-testid="field-list-numbering" value={value} onChange={(e) => void engine.setAttr(node.id, "ListNumbering", e.target.value)}>
        {value && !LIST_NUMBERING.some(([v]) => v === value) && <option value={value}>{value} (existing)</option>}
        {LIST_NUMBERING.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select>
    </div>
    <div className="list-preview" aria-label="List numbering preview">
      {marks.map((mark, i) => <div key={i}><span>{mark}</span> Example list item</div>)}
    </div>
  </fieldset>;
}

function SpanField({
  engine,
  ids,
  node,
  label,
  attr,
}: {
  engine: Engine;
  ids: number[];
  node: TagNode;
  label: string;
  attr: "RowSpan" | "ColSpan";
}) {
  const field = attr === "RowSpan" ? "rs" : "cs";
  const [draft, setDraft] = useState(String(node[field] ?? 1));
  useEffect(() => setDraft(String(node[field] ?? 1)), [node.id, node[field]]);
  return (
    <div className="field">
      <label htmlFor={`field-${attr}`}>{label}</label>
      <input
        id={`field-${attr}`}
        data-testid={`field-${attr}`}
        inputMode="numeric"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const n = Math.max(1, Math.round(Number(draft) || 1));
          setDraft(String(n));
          for (const id of ids) void engine.setAttr(id, attr, String(n));
        }}
        onKeyDown={(e) => e.stopPropagation()}
      />
    </div>
  );
}

export function focusTree(force = false) {
  requestAnimationFrame(() => {
    if (!force && document.activeElement?.closest("[data-testid=pageview]")) return;
    document.querySelector<HTMLElement>("[data-testid=tree]")?.focus();
  });
}

export function Properties({ engine, state }: { engine: Engine; state: EngineState }) {
  const content = state.contentFocus ? [...state.contentByTag.values()].flat().find((row) => row.occurrenceId === state.contentFocus) : undefined;
  if (content) {
    const parent = state.idx.byId.get(content.parentId);
    return <section className="props" aria-label="Content Properties" data-testid="properties" data-section="properties">
      <div className="props-head"><label>Content</label><span className="meta">{content.type} · page {content.page + 1}</span></div>
      {content.text && <div className="field"><label>Text</label><div title={content.text}>{content.text}</div></div>}
      {content.actualText && <div className="field"><label>ActualText</label><div>{content.actualText}</div></div>}
      <div className="content-meta">Parent: {parent?.t ?? content.parentId}{content.fontName ? ` · ${content.fontName}` : ""}{content.fontSize ? ` · ${content.fontSize} pt` : ""}{content.characterCount !== undefined ? ` · ${content.characterCount} characters` : ""}</div>
      {content.type === "form" && <fieldset className="scope-choice"><legend>Editing scope</legend><label><input type="radio" name="form-scope" checked={state.formEditScope !== "all"} onChange={() => engine.setFormEditScope("current")} /> Current occurrence</label><label><input type="radio" name="form-scope" checked={state.formEditScope === "all"} onChange={() => engine.setFormEditScope("all")} /> All eligible occurrences</label></fieldset>}
      {content.type === "form" && content.capabilities.sharedXObject && state.formEditScope !== "all" && <button type="button" onClick={() => void engine.isolateSelectedForm()}>Isolate current Form occurrence</button>}
      <details><summary>Advanced Properties</summary><dl className="content-details">
        <dt>Content ID</dt><dd>{content.contentId}</dd><dt>Occurrence ID</dt><dd>{content.occurrenceId}</dd>
        {content.mcid !== undefined && <><dt>MCID</dt><dd>{content.mcid}</dd></>}
        <dt>Status</dt><dd>{content.status}</dd><dt>Operations</dt><dd>{content.operations ? `${content.operations.start}–${content.operations.end}` : "Unavailable"}</dd>
        {content.objectRef && <><dt>Object reference</dt><dd>{content.objectRef}</dd></>}
        {content.streamRef && <><dt>Stream reference</dt><dd>{content.streamRef}</dd></>}
        {content.encoding && <><dt>Encoding</dt><dd>{content.encoding}{content.vertical ? " (vertical)" : ""}</dd></>}
        {content.glyphCount !== undefined && <><dt>Glyphs</dt><dd>{content.glyphCount}</dd></>}
        {content.markedContentDepth !== undefined && <><dt>Marked-content depth</dt><dd>{content.markedContentDepth}</dd></>}
        {content.sharedOccurrences !== undefined && <><dt>Known occurrences</dt><dd>{content.sharedOccurrences}</dd><dt>Shared object</dt><dd>{content.capabilities.sharedXObject ? "Yes" : "No"}</dd></>}
        <dt>Capabilities</dt><dd>{Object.entries(content.capabilities).filter(([, enabled]) => enabled).map(([name]) => name).join(", ") || "Inspect only"}</dd>
        {content.bbox && <><dt>Bounding box</dt><dd>{content.bbox.join(", ")}</dd></>}
      </dl></details>
    </section>;
  }
  const page = state.pageSelection[0];
  if (!content && page && state.focus === null) {
    return <section className="props" aria-label="Content Properties" data-testid="properties">
      <div className="props-head"><label>Content</label><span className="meta">{page.type} · page {page.page + 1}</span></div>
      {page.text && <div className="field"><label>Text</label><div>{page.selectedText || page.text}</div></div>}
      <div className="content-meta">{page.status}{page.artifactClass ? ` · ${page.artifactClass}` : ""}{page.charRange ? ` · ${page.charRange.end - page.charRange.start} characters` : ""}</div>
    </section>;
  }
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
      {effectiveType(node) === "Table" && <SummaryField engine={engine} node={node} />}
      {(effectiveType(node) === "TH" || effectiveType(node) === "TD") && <CellStructure engine={engine} state={state} node={node} />}
      {effectiveType(node) === "L" && <ListProperties engine={engine} node={node} />}
      {(effectiveType(node) === "TH" || effectiveType(node) === "TD" || effectiveType(node) === "Table" || effectiveType(node) === "TR") && (
        <p className="table-attrs">
          <button className="link" onClick={() => engine.setView("table")}>
            Edit in Table editor <kbd>Alt+4</kbd>
          </button>
        </p>
      )}
    </section>
  );
}
