import { useEffect, useMemo, useState } from "react";
import { validLang } from "./checks";
import type { Engine, EngineState } from "./engine";
import { isStandard, STANDARD_TYPES } from "./model";

const LANGS = ["en-US", "en-GB", "es-ES", "es-PE", "es-MX", "es-419", "fr-FR", "fr-CA", "pt-BR", "de-DE", "it-IT", "zh-CN", "ja-JP", "ko-KR"];

/** Text input that saves on Enter or when focus leaves. */
function CommitInput({
  value,
  onCommit,
  label,
  list,
  testId,
  placeholder,
}: {
  value: string;
  onCommit: (v: string) => void;
  label: string;
  list?: string;
  testId?: string;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <input
      aria-label={label}
      value={draft}
      list={list}
      data-testid={testId}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          setDraft(value);
        }
        e.stopPropagation();
      }}
    />
  );
}

export function BookmarksSection({ engine, state, embedded = false }: { engine: Engine; state: EngineState; embedded?: boolean }) {
  const m = state.meta;
  const outline = useMemo(() => engine.headingOutline(), [engine, state.idx]);
  if (!m) return <div className="empty-state">Reading document settings…</div>;
  return (
    <section className={embedded ? undefined : "view bookmarks-view"} data-section="bookmarks" data-testid={embedded ? undefined : "bookmarks-view"}>
      <h3>Bookmarks</h3>
      <p className="sub">
        {m.bookmarks ? `${m.bookmarks} bookmarks.` : "No bookmarks."} {outline.length} headings in the tag tree.
      </p>
      {outline.length > 0 && (
        <ol className="outline">
          {outline.slice(0, 40).map((o) => (
            <li key={o.id} style={{ paddingLeft: (o.level - 1) * 12 }}>
              <button className="link" onClick={() => engine.selectOnly(o.id)}>
                H{o.level} {o.title || `(page ${o.pg + 1})`}
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="buttons">
        <button disabled={!outline.length} data-testid="build-bookmarks" onClick={() => void engine.buildBookmarks()}>
          {m.bookmarks ? "Rebuild bookmarks from headings" : "Build bookmarks from headings"}
        </button>
      </div>
    </section>
  );
}

export function DocumentView({ engine, state, bookmarks = true }: { engine: Engine; state: EngineState; bookmarks?: boolean }) {
  const m = state.meta;
  const customTypes = useMemo(() => {
    const out = new Map<string, number>();
    for (const id of state.idx.order) {
      const n = state.idx.byId.get(id)!;
      if (!isStandard(n.t)) out.set(n.t, (out.get(n.t) ?? 0) + 1);
    }
    for (const k of Object.keys(m?.roleMap ?? {})) if (!out.has(k)) out.set(k, 0);
    return [...out.entries()].sort();
  }, [state.idx, m?.roleMap]);
  const docIssues = state.issues.filter((i) => i.id === 0);

  if (!m) return <div className="empty-state">Reading document settings…</div>;

  return (
    <div className="view doc-view" data-testid="document-view">
      {docIssues.length > 0 && (
        <ul className="node-issues" aria-label="Document issues" data-testid="doc-issue-list">
          {docIssues.map((i, n) => (
            <li key={n} className={i.severity}>
              {i.message}
            </li>
          ))}
        </ul>
      )}

      <section data-section="meta">
        <h3>Metadata</h3>
        <label className="row-field">
          <span>Title</span>
          <CommitInput label="Title" value={m.title} onCommit={(v) => void engine.setMeta({ title: v })} testId="meta-title" placeholder="Required" />
        </label>
        <label className="row-field">
          <span>Author</span>
          <CommitInput label="Author" value={m.author} onCommit={(v) => void engine.setMeta({ author: v })} testId="meta-author" placeholder="Person or organization" />
        </label>
        <label className="row-field">
          <span>Subject</span>
          <CommitInput label="Subject" value={m.subject} onCommit={(v) => void engine.setMeta({ subject: v })} testId="meta-subject" placeholder="What this document is about" />
        </label>
        <label className="row-field">
          <span>Keywords</span>
          <CommitInput label="Keywords" value={m.keywords} onCommit={(v) => void engine.setMeta({ keywords: v })} testId="meta-keywords" placeholder="Comma-separated" />
        </label>
        <label className="row-field">
          <span>Language</span>
          <CommitInput label="Language" value={m.lang} list="doc-langs" onCommit={(v) => void engine.setMeta({ lang: v.trim() })} testId="meta-lang" placeholder="e.g. en-US" />
          <datalist id="doc-langs">
            {LANGS.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
        </label>
        {m.lang && !validLang(m.lang) && <p className="warn-text">"{m.lang}" is not a valid language code.</p>}
        <label className="check">
          <input type="checkbox" checked={m.displayDocTitle} data-testid="meta-display" onChange={(e) => void engine.setMeta({ displayDocTitle: e.target.checked })} />
          Show the title (not the file name) in the window bar
        </label>
        <label className="check">
          <input type="checkbox" checked={m.marked} data-testid="meta-marked" onChange={(e) => void engine.setMeta({ marked: e.target.checked })} />
          Marked as a tagged PDF
        </label>
        <div className="buttons">
          <button disabled={!!m.pdfua} data-testid="meta-pdfua" onClick={() => void engine.setMeta({ pdfua: "1" })}>
            {m.pdfua ? `Claims PDF/UA-${m.pdfua}` : "Claim PDF/UA-1 in metadata"}
          </button>
          <button disabled={!m.tabsMissing.length} data-testid="meta-tabs" onClick={() => void engine.setMeta({ fixTabs: true })}>
            {m.tabsMissing.length ? `Set structure tab order (${m.tabsMissing.length} pages)` : "Tab order uses structure"}
          </button>
        </div>
      </section>

      {bookmarks && <BookmarksSection engine={engine} state={state} embedded />}

      <section data-section="roles">
        <h3>Role map</h3>
        {customTypes.length ? (
          <table className="grid">
            <thead>
              <tr>
                <th>Custom tag</th>
                <th>Uses</th>
                <th>Maps to</th>
              </tr>
            </thead>
            <tbody>
              {customTypes.map(([t, count]) => (
                <tr key={t}>
                  <td>
                    <code>{t}</code>
                  </td>
                  <td>{count}</td>
                  <td>
                    <select
                      aria-label={`Role map for ${t}`}
                      data-testid={`role-${t.replace(/\s/g, "_")}`}
                      value={m.roleMap[t] ?? ""}
                      onChange={(e) => void engine.setRole(t, e.target.value)}
                    >
                      <option value="">(not mapped)</option>
                      {STANDARD_TYPES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="sub">Only standard tags are used.</p>
        )}
      </section>

      <section data-section="fields">
        <h3>Form fields</h3>
        {m.fields.length ? (
          <table className="grid">
            <thead>
              <tr>
                <th>Field</th>
                <th>Page</th>
                <th>Tooltip (accessible name)</th>
              </tr>
            </thead>
            <tbody>
              {m.fields.map((f) => (
                <tr key={f.name} className={f.tu ? "" : "missing"}>
                  <td>
                    <code>{f.name}</code> <span className="sub">{f.type}</span>
                  </td>
                  <td>{f.pg !== undefined ? f.pg + 1 : ""}</td>
                  <td>
                    <CommitInput label={`Tooltip for ${f.name}`} value={f.tu} onCommit={(v) => void engine.setTooltip(f.name, v)} testId={`tooltip-${f.name}`} placeholder="Missing" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="sub">No form fields.</p>
        )}
        <p className="sub">Tab order follows the tag tree once structure tab order is set above.</p>
      </section>

      <section data-section="fonts">
        <h3>Fonts</h3>
        {state.fonts ? (
          <ul className="plain">
            {state.fonts.map((f) => (
              <li key={f.name} className={f.embedded ? "" : "error-text"}>
                {f.name} <span className="sub">{f.subtype}</span> {f.embedded ? "" : "— not embedded"}
              </li>
            ))}
          </ul>
        ) : (
          <button onClick={() => void engine.fullCheck()}>Check fonts</button>
        )}
      </section>
    </div>
  );
}
