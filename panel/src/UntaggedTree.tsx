import { useEffect, useMemo, useRef, useState } from "react";
import type { Engine, EngineState } from "./engine";
import { chordFromEvent, TAG_KEYS } from "./keymap";
import type { UntaggedItem } from "./model";

const ROW_HEIGHT = 20;
const OVERSCAN = 12;
const KIND: Record<string, string> = { text: "Text", image: "Image", path: "Path", shading: "Shading", form: "Form" };

type Row =
  | { kind: "root" }
  | { kind: "page"; page: number; count: number }
  | { kind: "item"; page: number; index: number; item: UntaggedItem };

function itemKey(page: number, index: number) {
  return `${page}:${index}`;
}

export function UntaggedTree({ engine, state }: { engine: Engine; state: EngineState }) {
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<Set<number> | null>(null);
  const [cursor, setCursor] = useState(0);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    const pages = state.doc.pages ?? 1;
    setLoading(true);
    void (async () => {
      for (let page = 0; page < pages; page++) {
        if (!live) return;
        await engine.scanUntagged(page);
      }
      if (live) setLoading(false);
    })();
    return () => {
      live = false;
    };
  }, [engine, state.doc.name, state.doc.pages, state.tree]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => listRef.current?.focus(), [state.tagPane]);

  const pages = useMemo(() => {
    const out: Array<{ page: number; items: UntaggedItem[] }> = [];
    const total = state.doc.pages ?? 1;
    for (let page = 0; page < total; page++) {
      const items = state.untagged.get(page) ?? [];
      if (items.length) out.push({ page, items });
    }
    return out;
  }, [state.doc.pages, state.untagged]);

  const rows = useMemo(() => {
    const expanded = open ?? new Set(pages.map((page) => page.page));
    const out: Row[] = [{ kind: "root" }];
    for (const page of pages) {
      out.push({ kind: "page", page: page.page, count: page.items.length });
      if (!expanded.has(page.page)) continue;
      page.items.forEach((item, index) => out.push({ kind: "item", page: page.page, index, item }));
    }
    return out;
  }, [pages, open]);

  useEffect(() => {
    if (cursor >= rows.length) setCursor(Math.max(0, rows.length - 1));
  }, [rows.length, cursor]);

  const selectedItems = () => {
    const picked = marked.size ? rows.flatMap((row) => row.kind === "item" && marked.has(itemKey(row.page, row.index)) ? [row] : []) : [];
    if (picked.length) return picked;
    const current = rows[cursor];
    return current?.kind === "item" ? [current] : [];
  };

  useEffect(() => {
    const row = rows[cursor];
    if (!row || row.kind === "root") {
      engine.highlightContent(0, []);
      engine.setContentPick(0, []);
      return;
    }
    if (row.kind === "page") {
      const paths = (state.untagged.get(row.page) ?? []).map((item) => item.path);
      engine.highlightContent(row.page, paths);
      engine.setContentPick(row.page, paths);
      return;
    }
    const items = selectedItems();
    const page = items[0]?.page ?? row.page;
    const paths = items.filter((item) => item.page === page).map((item) => item.item.path);
    engine.highlightContent(page, paths.length ? paths : [row.item.path]);
    engine.setContentPick(page, paths.length ? paths : [row.item.path]);
  }, [engine, cursor, marked, rows, state.untagged]);

  useEffect(() => () => {
    engine.highlightContent(0, []);
    engine.setContentPick(0, []);
  }, [engine]);

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);

  const togglePage = (page: number) => {
    setOpen((current) => {
      const next = new Set(current ?? pages.map((entry) => entry.page));
      if (next.has(page)) next.delete(page);
      else next.add(page);
      return next;
    });
  };

  const moveTo = (index: number, extend: boolean, toggle: boolean) => {
    const row = rows[index];
    if (!row) return;
    if (row.kind === "page") {
      setCursor(index);
      setMarked(new Set());
      return;
    }
    if (row.kind !== "item") {
      setCursor(index);
      if (!extend && !toggle) setMarked(new Set());
      return;
    }
    const key = itemKey(row.page, row.index);
    if (toggle) {
      setMarked((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      setCursor(index);
      setAnchor(index);
      return;
    }
    if (extend) {
      const lo = Math.min(anchor, index);
      const hi = Math.max(anchor, index);
      const next = new Set<string>();
      for (let i = lo; i <= hi; i++) {
        const item = rows[i];
        if (item?.kind === "item") next.add(itemKey(item.page, item.index));
      }
      setMarked(next);
      setCursor(index);
      return;
    }
    setMarked(new Set([key]));
    setCursor(index);
    setAnchor(index);
  };

  const tagAs = (type: string) => {
    const items = selectedItems();
    if (!items.length) return;
    const byPage = new Map<number, number[][]>();
    for (const item of items) byPage.set(item.page, [...(byPage.get(item.page) ?? []), item.item.path]);
    setMarked(new Set());
    void (async () => {
      for (const [page, paths] of byPage) await engine.tagContent(page, paths, type);
    })();
  };

  const onKey = (event: React.KeyboardEvent) => {
    const chord = chordFromEvent(event.nativeEvent);
    const stop = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (chord === "down" || chord === "j") return stop(), moveTo(Math.min(rows.length - 1, cursor + 1), false, false);
    if (chord === "up" || chord === "k") return stop(), moveTo(Math.max(0, cursor - 1), false, false);
    if (chord === "shift+down" || chord === "shift+j") return stop(), moveTo(Math.min(rows.length - 1, cursor + 1), true, false);
    if (chord === "shift+up" || chord === "shift+k") return stop(), moveTo(Math.max(0, cursor - 1), true, false);
    if (chord === "right" || chord === "left" || chord === "space") {
      const row = rows[cursor];
      if (row?.kind === "page") return stop(), togglePage(row.page);
    }
    if (chord === "delete" || chord === "backspace") return stop();
    const type = chord === "enter" ? "P" : TAG_KEYS[chord];
    if (type) return stop(), tagAs(type);
    if (chord === "a") {
      stop();
      const items = selectedItems();
      const byPage = new Map<number, number[][]>();
      for (const item of items) byPage.set(item.page, [...(byPage.get(item.page) ?? []), item.item.path]);
      void (async () => {
        for (const [page, paths] of byPage) await engine.artifactContent(page, paths);
      })();
      return;
    }
  };

  const total = pages.reduce((sum, page) => sum + page.items.length, 0);

  return (
    <div
      ref={listRef}
      className="tree"
      role="tree"
      aria-label="Untagged content"
      tabIndex={0}
      data-testid="untagged-tree"
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      onKeyDown={onKey}
    >
      <div style={{ height: Math.max(rows.length, 1) * ROW_HEIGHT, position: "relative" }}>
        {rows.slice(start, end).map((row, offset) => {
          const index = start + offset;
          if (row.kind === "root") {
            return (
              <div key="root" className="row tree-root" style={{ top: index * ROW_HEIGHT }}>
                <span className="caret" aria-hidden="true">▾</span>
                <span className="tree-root-label">{loading ? "Scanning…" : `Untagged · ${total}`}</span>
              </div>
            );
          }
          if (row.kind === "page") {
            const isOpen = open ? open.has(row.page) : true;
            return (
              <div key={`page-${row.page}`} className={`row${index === cursor ? " focused" : ""}`} style={{ top: index * ROW_HEIGHT, paddingLeft: 18 }} onMouseDown={() => { setCursor(index); togglePage(row.page); }}>
                <span className="caret" aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
                <span className="tag-name">Page {row.page + 1}</span>
                <span className="spacer" />
                <span className="pg">{row.count}</span>
              </div>
            );
          }
          const key = itemKey(row.page, row.index);
          const on = marked.has(key) || (!marked.size && index === cursor);
          const label = row.item.text || KIND[row.item.kind] || row.item.kind;
          return (
            <div
              key={key}
              className={`row${on ? " selected" : ""}${index === cursor ? " focused" : ""}`}
              style={{ top: index * ROW_HEIGHT, paddingLeft: 46 }}
              onMouseDown={(event) => {
                listRef.current?.focus({ preventScroll: true });
                moveTo(index, event.shiftKey, event.ctrlKey || event.metaKey);
              }}
            >
              <span className="caret none" aria-hidden="true" />
              <span className="tree-icon text" aria-hidden="true">{row.item.kind === "text" ? "T" : row.item.kind === "image" ? "▧" : "◇"}</span>
              <span className="tag-name" title={label}>{label}</span>
              <span className="mapped">{KIND[row.item.kind] ?? row.item.kind}</span>
            </div>
          );
        })}
        {!loading && total === 0 && <div className="empty-state">Everything in this document is tagged or marked as an artifact.</div>}
      </div>
    </div>
  );
}
