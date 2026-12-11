import { useEffect, useMemo, useRef, useState } from "react";
import type { Engine, EngineState } from "./engine";
import { chordFromEvent, TAG_KEYS } from "./keymap";
import type { UntaggedItem } from "./model";

const KIND_LABEL: Record<string, string> = { text: "Text", image: "Image", path: "Vector graphic", shading: "Shading", form: "Form XObject" };

export function ContentView({ engine, state }: { engine: Engine; state: EngineState }) {
  const pages = state.doc.pages ?? 1;
  const [page, setPage] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [marked, setMarked] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const scannedItems: UntaggedItem[] | undefined = state.untagged.get(page);
  const artifacts = useMemo(() => scannedItems?.filter((item) => item.status === "artifact") ?? [], [scannedItems]);
  const items = useMemo(() => scannedItems?.filter((item) => item.status !== "artifact") ?? [], [scannedItems]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    engine.setContentPick(0, []);
    void engine.scanUntagged(page).then(() => live && setLoading(false));
    setCursor(0);
    setMarked(new Set());
    return () => {
      live = false;
    };
  }, [engine, page]);

  useEffect(() => listRef.current?.focus(), []);

  const targets = useMemo(() => {
    if (!items?.length) return [];
    const idx = marked.size ? [...marked].sort((a, b) => a - b) : [Math.min(cursor, items.length - 1)];
    return idx.filter((i) => items[i]);
  }, [items, marked, cursor]);

  useEffect(() => {
    if (!items) return;
    const paths = targets.map((i) => items[i].path);
    engine.highlightContent(page, paths);
    engine.setContentPick(page, paths);
  }, [engine, page, items, targets]);

  useEffect(
    () => () => {
      engine.highlightContent(0, []);
      engine.setContentPick(0, []);
    },
    [engine],
  );

  useEffect(() => {
    if (items && cursor >= items.length) setCursor(Math.max(0, items.length - 1));
  }, [items, cursor]);

  const paths = () => targets.map((i) => items![i].path);
  const after = () => setMarked(new Set());

  const onKey = (e: React.KeyboardEvent) => {
    const chord = chordFromEvent(e.nativeEvent);
    const n = items?.length ?? 0;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (chord === "j" || chord === "down") return handled(), setCursor((c) => Math.min(n - 1, c + 1));
    if (chord === "k" || chord === "up") return handled(), setCursor((c) => Math.max(0, c - 1));
    if (chord === "shift+j" || chord === "shift+down" || chord === "shift+k" || chord === "shift+up") {
      handled();
      const next = chord.endsWith("j") || chord.endsWith("down") ? Math.min(n - 1, cursor + 1) : Math.max(0, cursor - 1);
      setMarked((m) => new Set([...m, cursor, next]));
      setCursor(next);
      return;
    }
    if (chord === "space") {
      handled();
      setMarked((m) => {
        const s = new Set(m);
        if (s.has(cursor)) s.delete(cursor);
        else s.add(cursor);
        return s;
      });
      return;
    }
    if (chord === "ctrl+a") return handled(), setMarked(new Set(Array.from({ length: n }, (_, i) => i)));
    if (chord === "pagedown" || chord === "]") return handled(), setPage((p) => Math.min(pages - 1, p + 1));
    if (chord === "pageup" || chord === "[") return handled(), setPage((p) => Math.max(0, p - 1));
    if (chord === "r") return handled(), void engine.scanUntagged(page);
    if (!n) return;
    if (chord === "a" || chord === "shift+a") {
      handled();
      void engine.artifactContent(page, paths(), chord === "a" ? "" : "Pagination").then(after);
      return;
    }
    if (chord === "enter") {
      handled();
      void engine.tagContent(page, paths(), "P").then(after);
      return;
    }
    const type = TAG_KEYS[chord];
    if (type) {
      handled();
      void engine.tagContent(page, paths(), type).then(after);
    }
  };

  return (
    <div className="view content-view" data-testid="content-view">
      <div className="view-head">
        <button className="icon" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}>
          {"\u2039"}
        </button>
        <span data-testid="content-page">
          Page {page + 1} of {pages}
        </span>
        <button className="icon" aria-label="Next page" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>
          {"\u203A"}
        </button>
        <span className="spacer" />
         <span className="sub">{loading ? "Scanning…" : `${items?.length ?? 0} untagged · ${artifacts.length} artifacts`}</span>
      </div>
      <div className="content-body">
        <div
          className="content-list"
          role="listbox"
           aria-label="Untagged content and artifacts"
          aria-multiselectable="true"
          aria-activedescendant={items?.length ? `uc-${cursor}` : undefined}
          tabIndex={0}
          ref={listRef}
          onKeyDown={onKey}
          data-testid="content-list"
        >
           {items?.length || artifacts.length ? (
             items.map((it, i) => (
              <div
                key={it.path.join(".")}
                id={`uc-${i}`}
                role="option"
                aria-selected={marked.has(i)}
                className={`uc${i === cursor ? " focused" : ""}${marked.has(i) ? " marked" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  listRef.current?.focus();
                  if (e.shiftKey || e.ctrlKey) setMarked((m) => new Set([...m, i]));
                  setCursor(i);
                }}
              >
                <span className="kind">{KIND_LABEL[it.kind] ?? it.kind}</span>
                <span className="preview">{it.text || (it.kind === "path" ? "line / shape" : "")}</span>
                {it.y !== undefined && <span className="pg">{it.y < 0.1 ? "top" : it.y > 0.88 ? "bottom" : ""}</span>}
              </div>
             )).concat(artifacts.map((it) => (
               <div key={`artifact-${it.path.join(".")}`} role="option" aria-selected={false} className="uc artifact-row" title="Artifact: excluded from untagged content by default">
                 <span className="kind">Artifact</span><span className="preview">{it.text || (it.kind === "path" ? "line / shape" : KIND_LABEL[it.kind] ?? it.kind)}</span><span className="pg">{it.artifactType ?? "Layout"}</span>
               </div>
             )))
          ) : (
            <div className="empty-state">{loading ? "Scanning the page…" : "Everything on this page is tagged or marked as an artifact."}</div>
          )}
        </div>
        <svg className="minipage" viewBox="0 0 100 130" aria-hidden="true">
          <rect x="0" y="0" width="100" height="130" fill="#fff" stroke="#cfd4dc" />
          {items?.map((it, i) =>
            it.x === undefined ? null : (
              <rect
                key={i}
                x={it.x * 100}
                y={(it.y ?? 0) * 130}
                width={Math.max(1, (it.w ?? 0) * 100)}
                height={Math.max(1, (it.h ?? 0) * 130)}
                fill={targets.includes(i) ? "rgba(255,128,0,.35)" : "rgba(120,130,150,.25)"}
                stroke={targets.includes(i) ? "#ff8000" : "none"}
              />
            ),
          )}
        </svg>
      </div>
      <div className="keys-hint">
        <kbd>J</kbd>/<kbd>K</kbd> move <kbd>Space</kbd> mark <kbd>Shift+J</kbd> extend <kbd>P</kbd> <kbd>1</kbd>–<kbd>6</kbd> <kbd>F</kbd>… tag as
        <kbd>A</kbd> artifact <kbd>Shift+A</kbd> header/footer <kbd>]</kbd>/<kbd>[</kbd> page
      </div>
    </div>
  );
}
