import { useEffect, useRef, useState } from "react";
import { parseTemplate, type FixTemplate, type RepeatGroup, type SizeRow, type TemplateHit } from "./bulk";
import { issuesFor } from "./checks";
import type { Engine, EngineState } from "./engine";
import { allActions, chordFromEvent, chordsFor, describeChord, type ActionId } from "./keymap";
import { STANDARD_TYPES } from "./model";

const SAMPLE_TEMPLATE: FixTemplate = {
  name: "Agency defaults",
  rules: [
    { match: "regex", pattern: "^page \\d+( of \\d+)?$", artifact: true },
    { match: "starts", pattern: "Figure ", type: "Caption" },
    { match: "starts", pattern: "Note:", type: "Note" },
    { match: "exact", pattern: "Table of Contents", type: "H1" },
  ],
};

function Section({
  title,
  children,
  open = false,
  testId,
  section,
  forceOpen = false,
}: {
  title: string;
  children: React.ReactNode;
  open?: boolean;
  testId?: string;
  section?: string;
  forceOpen?: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (forceOpen) ref.current?.setAttribute("open", "");
  }, [forceOpen]);
  return (
    <details ref={ref} className="bulk-section" open={open} data-testid={testId} data-section={section}>
      <summary>{title}</summary>
      <div className="bulk-body">{children}</div>
    </details>
  );
}

function HeaderFooter({ engine }: { engine: Engine }) {
  const [groups, setGroups] = useState<RepeatGroup[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const find = async () => {
    setBusy(true);
    const g = await engine.findHeaderFooters();
    setGroups(g);
    setPicked(new Set(g.map((x) => x.key)));
    setBusy(false);
  };
  return (
    <>
      <p className="sub">Finds text repeated in the top or bottom band of most pages (running heads, page numbers) and marks it as Pagination artifacts.</p>
      <div className="buttons">
        <button onClick={() => void find()} disabled={busy} data-testid="find-repeats">
          {busy ? "Scanning…" : "Find headers and footers"}
        </button>
        {groups && groups.length > 0 && (
          <button
            className="primary"
            data-testid="artifact-repeats"
            disabled={!picked.size}
            onClick={async () => {
              await engine.artifactGroups(groups.filter((g) => picked.has(g.key)));
              setGroups(null);
            }}
          >
            Mark {picked.size} as artifacts
          </button>
        )}
      </div>
      {groups && !groups.length && <p className="ok-text">No repeated headers or footers found.</p>}
      {groups && groups.length > 0 && (
        <ul className="plain" data-testid="repeat-list">
          {groups.map((g) => (
            <li key={g.key}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={picked.has(g.key)}
                  onChange={(e) => {
                    const s = new Set(picked);
                    if (e.target.checked) s.add(g.key);
                    else s.delete(g.key);
                    setPicked(s);
                  }}
                />
                <span>
                  <b>{g.band === "header" ? "Header" : "Footer"}</b> “{g.sample}” — {g.pages.length} pages
                  {g.ids.length ? `, ${g.ids.length} tags` : ""}
                  {g.untagged.size ? `, untagged on ${g.untagged.size} pages` : ""}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function FontSizes({ engine }: { engine: Engine }) {
  const [rows, setRows] = useState<SizeRow[] | null>(null);
  const [choice, setChoice] = useState<Record<number, string>>({});
  const analyse = async () => {
    const r = await engine.sizeRows();
    setRows(r);
    setChoice(Object.fromEntries(r.map((x) => [x.size, x.suggested === "P" ? "" : x.suggested])));
  };
  return (
    <>
      <p className="sub">Groups paragraphs by font size. Larger sizes are suggested as headings; Ctrl+Z undoes the whole retag.</p>
      <div className="buttons">
        <button onClick={() => void analyse()} data-testid="analyse-sizes">
          Analyse font sizes
        </button>
        {rows && (
          <button
            className="primary"
            data-testid="apply-sizes"
            onClick={async () => {
              await engine.applySizes(rows.map((r) => ({ ids: r.ids, type: choice[r.size] ?? "" })));
              setRows(null);
            }}
          >
            Retag
          </button>
        )}
      </div>
      {rows && (
        <table className="grid" data-testid="size-table">
          <thead>
            <tr>
              <th>Size</th>
              <th>Tags</th>
              <th>Example</th>
              <th>Retag as</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.size}>
                <td>{r.size} pt</td>
                <td>{r.count}</td>
                <td className="preview">{r.sample}</td>
                <td>
                  <select aria-label={`Retag ${r.size} pt as`} value={choice[r.size] ?? ""} onChange={(e) => setChoice({ ...choice, [r.size]: e.target.value })}>
                    <option value="">(leave)</option>
                    {["P", "H1", "H2", "H3", "H4", "H5", "H6", "Caption", "Note"].map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function Templates({ engine, state }: { engine: Engine; state: EngineState }) {
  const [text, setText] = useState(JSON.stringify(SAMPLE_TEMPLATE, null, 2));
  const [name, setName] = useState("agency-defaults");
  const [shared, setShared] = useState(false);
  const [files, setFiles] = useState<string[]>([]);
  const [hits, setHits] = useState<TemplateHit[] | null>(null);
  const [error, setError] = useState("");
  const refresh = async () => setFiles((await engine.listFiles("templates", shared)).files);
  useEffect(() => {
    void refresh();
  }, [shared]);
  const parsed = (): FixTemplate | null => {
    try {
      setError("");
      return parseTemplate(text);
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  };
  return (
    <>
      <p className="sub">
        Rules match the text of each tag (starts / exact / contains / regex) and set a type, alt text, language, or artifact. Save them for the team in the shared folder.
      </p>
      <div className="buttons">
        <select aria-label="Saved templates" value="" onChange={async (e) => {
          const t = await engine.loadText("templates", e.target.value, shared);
          if (t !== null) {
            setText(t);
            setName(e.target.value.replace(/\.json$/i, ""));
          }
        }}>
          <option value="">Open saved template…</option>
          {files.map((f) => (
            <option key={f}>{f}</option>
          ))}
        </select>
        <label className="check">
          <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} disabled={!state.settings.sharedFolder} />
          Shared folder
        </label>
      </div>
      <textarea className="code" aria-label="Template JSON" rows={9} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.stopPropagation()} data-testid="template-json" />
      {error && <p className="error-text">{error}</p>}
      <div className="buttons">
        <button data-testid="preview-template" onClick={async () => {
          const t = parsed();
          if (t) setHits(await engine.previewTemplate(t));
        }}>
          Preview matches
        </button>
        {hits && hits.length > 0 && (
          <button className="primary" data-testid="apply-template" onClick={async () => {
            await engine.applyTemplate(hits);
            setHits(null);
          }}>
            Apply to {hits.length} tags
          </button>
        )}
        <input aria-label="Template name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <button onClick={async () => {
          const t = parsed();
          if (t && (await engine.saveJson("templates", name, t, shared))) void refresh();
        }}>
          Save
        </button>
      </div>
      {hits && (
        <ul className="plain" data-testid="template-hits">
          {hits.length === 0 && <li className="sub">No tag matches the rules.</li>}
          {hits.slice(0, 30).map((h) => (
            <li key={h.id}>
              “{h.text.slice(0, 60)}” → {h.rule.artifact ? "artifact" : [h.rule.type, h.rule.alt && "alt", h.rule.lang].filter(Boolean).join(", ")}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function BatchCheck({ engine, state }: { engine: Engine; state: EngineState }) {
  const b = state.batch;
  const [folder, setFolder] = useState(b.folder);
  const [recursive, setRecursive] = useState(b.recursive);
  return (
    <>
      <p className="sub">Opens every PDF in a folder in the background, runs the automatic checks for the selected standard, and writes one report.</p>
      <div className="buttons">
        <input aria-label="Folder" value={folder} placeholder="C:\\Path\\To\\PDFs" onChange={(e) => setFolder(e.target.value)} onKeyDown={(e) => e.stopPropagation()} data-testid="batch-folder" className="grow" />
        <button onClick={async () => {
          const f = await engine.pickFolder("Folder of PDFs to check");
          if (f) setFolder(f);
        }} data-testid="batch-browse">
          Browse…
        </button>
      </div>
      <div className="buttons">
        <label className="check">
          <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
          Include subfolders
        </label>
        {b.running ? (
          <button onClick={() => engine.cancelBatch()}>Cancel</button>
        ) : (
          <button className="primary" disabled={!folder} onClick={() => void engine.startBatch(folder, recursive)} data-testid="batch-start">
            Check folder
          </button>
        )}
        {!b.running && b.rows.length > 0 && (
          <button onClick={() => void engine.saveBatchReport()} data-testid="batch-report">
            Save batch report
          </button>
        )}
      </div>
      {(b.running || b.rows.length > 0) && (
        <>
          <progress max={Math.max(1, b.total)} value={b.rows.length} aria-label="Batch progress" />
          <table className="grid" data-testid="batch-table">
            <thead>
              <tr>
                <th>File</th>
                <th>Errors</th>
                <th>Warnings</th>
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r) => {
                const list = issuesFor(r.issues, state.profile);
                const errors = list.filter((i) => i.severity === "error").length;
                return (
                  <tr key={r.file} className={!r.ok ? "missing" : ""}>
                    <td>{r.file}</td>
                    {r.ok ? (
                      <>
                        <td className={errors ? "error-text" : "ok-text"}>{errors}</td>
                        <td>{list.length - errors}</td>
                      </>
                    ) : (
                      <td colSpan={2} className="sub">
                        {r.error}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}

function TeamSettings({ engine, state }: { engine: Engine; state: EngineState }) {
  const [folder, setFolder] = useState(state.settings.sharedFolder);
  const [profileName, setProfileName] = useState("team-profile");
  const [profiles, setProfiles] = useState<string[]>([]);
  const shared = !!state.settings.sharedFolder;
  useEffect(() => {
    void engine.listFiles("profiles", shared).then((r) => setProfiles(r.files));
  }, [engine, shared]);
  const times = engine.timings.map((t) => t.ms).sort((a, b) => a - b);
  const median = times.length ? times[Math.floor(times.length / 2)] : 0;
  const p95 = times.length ? times[Math.min(times.length - 1, Math.floor(times.length * 0.95))] : 0;
  return (
    <>
      <h4>Appearance</h4>
      <label className="row-field">
        <span>Theme</span>
        <select aria-label="Theme" value={state.settings.theme} onChange={(e) => engine.setTheme(e.target.value as "light" | "dark" | "system")}>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
          <option value="system">Use Windows setting</option>
        </select>
      </label>
      <p className="sub">
        A shared folder (for example on a network drive) holds team templates, profiles and a keymap.json that everyone picks up.
      </p>
      <div className="buttons">
        <input aria-label="Shared folder" value={folder} placeholder="\\\\server\\remediation\\shared" onChange={(e) => setFolder(e.target.value)} onKeyDown={(e) => e.stopPropagation()} className="grow" data-testid="shared-folder" />
        <button onClick={async () => {
          const f = await engine.pickFolder("Team shared folder");
          if (f) setFolder(f);
        }}>
          Browse…
        </button>
        <button onClick={() => void engine.setSharedFolder(folder)} data-testid="save-shared">
          Save
        </button>
      </div>
      <div className="buttons">
        <input aria-label="Profile name" value={profileName} onChange={(e) => setProfileName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <button onClick={async () => {
          await engine.saveProfileFile(profileName, shared);
          setProfiles((await engine.listFiles("profiles", shared)).files);
        }}>
          Save standard + keymap as profile
        </button>
        <select aria-label="Load profile" value="" onChange={(e) => void engine.loadProfileFile(e.target.value, shared)}>
          <option value="">Load profile…</option>
          {profiles.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </div>
      <div className="buttons">
        <button onClick={() => void engine.cheatSheet()} data-testid="cheat-sheet">
          Print keyboard cheat sheet
        </button>
        <button onClick={() => engine.call("openFolder", { kind: "reports" })}>Open reports folder</button>
      </div>
      <p className="sub" data-testid="timing">
        This session: {times.length} edits · median {Math.round(median)} ms · 95th percentile {Math.round(p95)} ms
      </p>
    </>
  );
}

function ShortcutEditor({ engine, state }: { engine: Engine; state: EngineState }) {
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<ActionId | null>(null);
  const actions = allActions(STANDARD_TYPES).filter((action) => {
    const haystack = `${action.label} ${action.id.replace("tag:", "")} ${chordsFor(state.keymap, action.id).join(" ")}`.toLowerCase();
    return haystack.includes(query.toLowerCase());
  });
  const record = (event: React.KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return setRecording(null);
    const chord = chordFromEvent(event.nativeEvent);
    if (!chord || ["ctrl", "shift", "alt"].includes(chord)) return;
    const existing = state.keymap.bindings[chord];
    if (existing && existing !== recording && !window.confirm(`${describeChord(chord)} is assigned to ${allActions(STANDARD_TYPES).find((a) => a.id === existing)?.label ?? existing}. Reassign it?`)) return;
    const next = { ...state.settings.keymap, [chord]: recording! };
    if (existing && existing !== recording) next[chord] = recording!;
    engine.setKeymapOverrides(next);
    setRecording(null);
  };
  return <section className="shortcut-editor" data-section="shortcuts">
    <h3>Keyboard Shortcuts</h3>
    <input aria-label="Search keyboard shortcuts" placeholder="Search commands, roles, or keys" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
    {recording && <div className="shortcut-recorder" role="dialog" aria-label="Record shortcut" tabIndex={0} autoFocus onKeyDown={record}>Press the shortcut you want to use. <button onClick={() => setRecording(null)}>Cancel</button></div>}
    <div className="shortcut-list">
      {actions.map((action) => {
        const keys = chordsFor(state.keymap, action.id);
        return <div className="shortcut-row" key={action.id}>
          <span><strong>{action.label}</strong>{action.id.startsWith("tag:") && <small> PDF role {action.id.slice(4)}</small>}</span>
          <span className="shortcut-keys">{keys.map((key) => <kbd key={key}>{describeChord(key)}</kbd>)}</span>
          <button onClick={() => setRecording(action.id)}>Add shortcut</button>
          <button disabled={!keys.length} onClick={() => {
            const chord = keys[keys.length - 1];
            const next = { ...state.settings.keymap, [chord]: null };
            engine.setKeymapOverrides(next);
          }}>Remove</button>
        </div>;
      })}
    </div>
    <button onClick={() => { if (window.confirm("Restore all keyboard shortcut defaults?")) engine.setKeymapOverrides({}); }}>Restore All Defaults</button>
  </section>;
}

export function BulkView({ engine, state }: { engine: Engine; state: EngineState }) {
  return (
    <div className="view bulk-view" data-testid="bulk-view">
      <Section title="Headers, footers and page numbers" open testId="bulk-repeats">
        <HeaderFooter engine={engine} />
      </Section>
      <Section title="Retag by font size" testId="bulk-sizes">
        <FontSizes engine={engine} />
      </Section>
      <Section title="Fix templates" testId="bulk-templates">
        <Templates engine={engine} state={state} />
      </Section>
      <Section title="Batch: check a folder" testId="bulk-batch" section="batch" forceOpen={state.toolSection === "batch"}>
        <BatchCheck engine={engine} state={state} />
      </Section>
      <Section title="Team settings, profiles and cheat sheet" testId="bulk-settings">
        <TeamSettings engine={engine} state={state} />
      </Section>
      <Section title="Keyboard shortcuts" testId="keyboard-shortcuts" section="shortcuts" forceOpen={state.toolSection === "shortcuts"}>
        <ShortcutEditor engine={engine} state={state} />
      </Section>
    </div>
  );
}
