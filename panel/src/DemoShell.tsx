import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Engine } from "./engine";
import { chordFromEvent } from "./keymap";
import { DEMO_PAGE_H, DEMO_PAGE_W, type DemoHost } from "./mockHost";
import { indexTree, type TagNode } from "./model";
import { Panel } from "./Panel";

const SCALE = 0.62;

function subtreeIds(tree: TagNode[], id: number): Set<number> {
  const idx = indexTree(tree);
  const out = new Set<number>();
  const root = idx.byId.get(id);
  const walk = (n: TagNode) => {
    out.add(n.id);
    n.k?.forEach(walk);
  };
  if (root) walk(root);
  return out;
}

/**
 * Browser-only stand-in for Acrobat's document window, used for demos and
 * end-to-end tests. In Acrobat the plug-in draws the highlight on the real page.
 */
export function DemoShell({ engine, host }: { engine: Engine; host: DemoHost }) {
  const hs = useSyncExternalStore(
    (cb) => host.subscribe(cb),
    () => host.state,
  );
  const pageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    host.focusPageHandler = () => pageRef.current?.focus();
    host.focusPanelHandler = () => document.querySelector<HTMLElement>("[data-testid=tree]")?.focus();
  }, [host]);

  const highlighted = hs.selected ? subtreeIds(hs.tree, hs.selected) : new Set<number>();
  const contentHl = new Set(hs.contentHl);
  const pages = [0, 1];
  const pageOrder = new Map<number, Map<number, number>>();
  for (const pg of pages) {
    const order = new Map<number, number>();
    let n = 0;
    for (const id of hs.marks.keys()) {
      if (hs.boxes.some((b) => b.page === pg && b.owner === id && !b.artifact)) order.set(id, ++n);
    }
    pageOrder.set(pg, order);
  }

  return (
    <div className="demo">
      <div className="acrobat">
        <div className="acrobat-bar">
          <span className="app">Adobe Acrobat Pro</span>
          <span className="menu">File</span>
          <span className="menu">Edit</span>
          <span className="menu">View</span>
          <span className="menu">Window</span>
          <span className="menu active">Remediate</span>
          <span className="menu">Help</span>
          {hs.lastOpened && (
            <span className="opened" data-testid="opened-file" title={hs.lastOpened}>
              Opened in browser: {hs.lastOpened.split("\\").pop()}
            </span>
          )}
        </div>
        <div
          ref={pageRef}
          className={`pageview${hs.tagMode ? " tagmode" : ""}`}
          tabIndex={0}
          data-testid="pageview"
          aria-label="Page view (simulated Acrobat)"
          onKeyDown={(e) => {
            // The panel is a separate window in Acrobat; page keys never reach it directly.
            e.stopPropagation();
            const chord = chordFromEvent(e.nativeEvent);
            if (chord && host.pageKey(chord)) e.preventDefault();
          }}
        >
          {hs.tagMode && <div className="tagmode-banner">Tag Mode · keys tag the selection · Esc to leave</div>}
          {pages.map((pg) => (
            <div key={pg} className="page" style={{ width: DEMO_PAGE_W * SCALE, height: DEMO_PAGE_H * SCALE }} data-testid={`page-${pg}`}>
              {hs.boxes
                .filter((b) => b.page === pg)
                .map((b) => {
                  const mark = b.owner && !b.artifact ? pageOrder.get(pg)?.get(b.owner) : undefined;
                  const cls = [
                    "box",
                    b.kind,
                    b.artifact ? "artifact" : "",
                    !b.owner && !b.artifact ? "untagged" : "",
                    b.owner && highlighted.has(b.owner) && !b.artifact ? "hl" : "",
                    contentHl.has(b.key) ? "chl" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <div
                      key={b.key}
                      className={cls}
                      data-key={b.key}
                      title={b.artifact ? `Artifact${b.artifact !== "Artifact" ? ` (${b.artifact})` : ""}` : !b.owner ? "Untagged content" : undefined}
                      style={{ left: b.x * SCALE, top: b.y * SCALE, width: b.w * SCALE, height: Math.max(2, b.h * SCALE) }}
                      onMouseDown={(e) => {
                        if (b.owner && !b.artifact && host.pageClick(b.owner)) e.preventDefault();
                        pageRef.current?.focus();
                      }}
                    >
                      {b.kind === "image" ? <span className="img-label">{b.text}</span> : b.text}
                      {mark !== undefined && <span className="order-mark">{mark}</span>}
                    </div>
                  );
                })}
            </div>
          ))}
        </div>
      </div>
      <aside className="panel-frame" aria-label="Remediate panel">
        <div className="panel-title">Remediate</div>
        <Panel engine={engine} />
      </aside>
    </div>
  );
}
