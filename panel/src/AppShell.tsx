import * as pdfjs from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker&inline";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Engine, EngineState, PageContentSelection } from "./engine";
import { isTextInput } from "./Panel";
import { chordFromEvent } from "./keymap";
import { pageContextMenu } from "./commandRegistry";
import { ContextMenu } from "./ContextMenu";
import { baseName } from "./native";
import { checkForUpdate, type UpdateOffer } from "./update";
import { Ribbon } from "./Ribbon";
import { focusTree } from "./Properties";
import { Workspace } from "./Workspace";
import { toView, type PdfHost, type ViewRect } from "./pdf/host";
import { useEngine } from "./useEngine";

pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();

type PdfDoc = pdfjs.PDFDocumentProxy;

const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

/** Next ribbon zoom step. Positive dir zooms in. */
function stepZoom(z: number, dir: number): number {
  if (dir > 0) {
    const i = ZOOMS.findIndex((x) => x > z + 0.001);
    return i < 0 ? ZOOMS[ZOOMS.length - 1] : ZOOMS[i];
  }
  const i = ZOOMS.findIndex((x) => x >= z - 0.001);
  const at = i < 0 ? ZOOMS.length : i;
  return ZOOMS[Math.max(0, at - 1)];
}

function useHost(host: PdfHost) {
  return useSyncExternalStore(
    (cb) => host.subscribe(cb),
    () => host.view,
  );
}

/** Asks before discarding unsaved changes. */
export async function confirmDiscard(host: PdfHost): Promise<boolean> {
  if (!host.doc?.dirty) return true;
  return window.confirm(`Discard unsaved changes to ${host.doc.name}?`);
}

export function AppShell({ engine, host }: { engine: Engine; host: PdfHost }) {
  const view = useHost(host);
  const state = useEngine(engine);
  const [pdf, setPdf] = useState<PdfDoc | null>(null);
  const [zoom, setZoom] = useState(1);
  const [fitWidth, setFitWidth] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState(0);
  const [offer, setOffer] = useState<UpdateOffer | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateLabel, setUpdateLabel] = useState<string | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const pdfWork = useRef<Promise<void>>(Promise.resolve());
  const doc = host.doc;

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = state.settings.theme === "dark" || (state.settings.theme === "system" && media.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      document.documentElement.style.colorScheme = dark ? "dark" : "light";
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [state.settings.theme]);

  const toast = useCallback((text: string) => {
    setError(text);
    window.setTimeout(() => setError((e) => (e === text ? null : e)), 6000);
  }, []);

  const openPath = useCallback(
    async (path: string) => {
      if (!(await confirmDiscard(host))) return;
      setBusy(`Opening ${baseName(path)}…`);
      try {
        await host.open(path);
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
    },
    [host, toast],
  );

  const openDialog = useCallback(async () => {
    const path = await host.native.openDialog();
    if (path) await openPath(path);
  }, [host, openPath]);

  const save = useCallback(
    async (as: boolean) => {
      if (!host.doc) return;
      let path: string | null = host.doc.path;
      if (as) path = await host.native.saveDialog(host.doc.name);
      if (!path) return;
      setBusy("Saving…");
      try {
        const out = await host.save(path);
        engine.info(`Saved ${baseName(out)}`);
      } catch (e) {
        toast(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setBusy(null);
      }
    },
    [engine, host, toast],
  );

  const closeDoc = useCallback(async () => {
    if (await confirmDiscard(host)) host.close();
  }, [host]);

  // Render the bytes of the open document with pdf.js.
  useEffect(() => {
    if (!doc) {
      setPdf(null);
      return;
    }
    let cancelled = false;
    let task: ReturnType<typeof pdfjs.getDocument> | null = null;
    const previous = pdfWork.current;
    const work = previous.then(async () => {
      if (cancelled) return;
      task = pdfjs.getDocument({ data: doc.renderBytes.slice(), enableXfa: false });
      try {
        const loaded = await task.promise;
        if (!cancelled) setPdf(loaded);
      } catch (e) {
        if (!cancelled) toast(`Can't display this PDF: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    pdfWork.current = work;
    return () => {
      cancelled = true;
      pdfWork.current = work.then(async () => {
        await task?.destroy();
      });
      setPdf(null);
    };
  }, [doc?.renderBytes, toast]);

  useEffect(() => {
    let live = true;
    void checkForUpdate(host.version, host.settings.sharedFolder, (p) => host.native.readText(p)).then((r) => {
      if (live && r.offer) setOffer(r.offer);
    });
    return () => {
      live = false;
    };
  }, [host]);

  const runUpdate = useCallback(async () => {
    if (updating) return;
    setUpdating(true);
    try {
      let next = offer;
      if (!next) {
        setUpdateLabel("Checking…");
        const r = await checkForUpdate(host.version, host.settings.sharedFolder, (p) => host.native.readText(p));
        if (!r.offer) {
          toast(r.message);
          setUpdateLabel(null);
          return;
        }
        next = r.offer;
        setOffer(next);
      }
      if (!(await confirmDiscard(host))) {
        setUpdateLabel(null);
        return;
      }
      const where = next.source === "shared" ? "the shared folder" : "GitHub";
      setUpdateLabel(next.path ? "Installing…" : "Downloading…");
      await host.native.applyUpdate(next, (got, total) => {
        setUpdateLabel(total > 0 ? `Downloading ${Math.min(100, Math.round((got / total) * 100))}%` : "Downloading…");
      });
      setUpdateLabel("Installing… iAccessiblePDF will reopen.");
      host.native.log(`updating to ${next.version} from ${where}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
      setUpdateLabel(null);
    } finally {
      setUpdating(false);
    }
  }, [host, offer, toast, updating]);

  useEffect(() => {
    host.focusPageHandler = () => pageRef.current?.focus();
    host.native.onCloseRequest(async () => confirmDiscard(host));
  }, [host]);

  // File shortcuts work everywhere, before the panel sees the key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const chord = chordFromEvent(e);
      const run = (fn: () => void) => {
        e.preventDefault();
        e.stopPropagation();
        fn();
      };
      if (isTextInput(e.target)) return;
      switch (chord) {
        case "escape": return run(() => { if (engine.state.prompt) engine.resolvePrompt(false); else if (!engine.cancelClipboard()) engine.clearSelection(); });
        case "ctrl+o": return run(() => void openDialog());
        case "ctrl+s": return run(() => void save(false));
        case "ctrl+shift+s": return run(() => void save(true));
        case "ctrl+w": return run(() => void closeDoc());
        case "ctrl+=":
        case "ctrl++":
        case "ctrl+shift+=":
          return run(() => zoomBy(1));
        case "ctrl+-": return run(() => zoomBy(-1));
        case "ctrl+0": return run(() => setFitWidth(true));
      }
    };
    const zoomBy = (d: number) => {
      setFitWidth(false);
      setZoom((z) => stepZoom(z, d));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [openDialog, save, closeDoc]);

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const f = e.dataTransfer.files?.[0];
    if (!f || !f.name.toLowerCase().endsWith(".pdf")) return;
    const native = host.native as { addFile?: (n: string, b: Uint8Array) => string };
    if (native.addFile) await openPath(native.addFile(f.name, new Uint8Array(await f.arrayBuffer())));
  };

  const [contentOpen, setContentOpen] = useState(false);
  const showUntagged = contentOpen || state.view === "content";
  const zoomOut = () => {
    setFitWidth(false);
    setZoom((z) => stepZoom(z, -1));
  };
  const zoomIn = () => {
    setFitWidth(false);
    setZoom((z) => stepZoom(z, 1));
  };
  const setPageZoom = useCallback((z: number) => {
    setFitWidth(false);
    setZoom(z);
  }, []);

  return (
    <div className="app" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <Ribbon
        engine={engine}
        state={state}
        file={{
          docOpen: !!doc,
          docName: doc?.name,
          docPath: doc?.path,
          dirty: !!doc?.dirty,
          pageLabel: doc ? `Page ${current + 1} / ${doc.model.pages.length}` : null,
          zoomLabel: doc ? (fitWidth ? "Fit" : `${Math.round(zoom * 100)}%`) : null,
          fitWidth,
          busy,
          offer,
          updating,
          updateLabel,
          onOpen: () => void openDialog(),
          onSave: () => void save(false),
          onSaveAs: () => void save(true),
          onClose: () => void closeDoc(),
          onZoomIn: zoomIn,
          onZoomOut: zoomOut,
          onFit: () => setFitWidth(true),
          onUpdate: () => void runUpdate(),
          onResetLayout: () => host.arrangeReset?.(),
        }}
      />
      {error && (
        <div className="app-error" role="alert" data-testid="app-error" onClick={() => setError(null)}>
          {error}
        </div>
      )}
      <div className="app-main">
        <Workspace
          engine={engine}
          host={host}
          showUntagged={setContentOpen}
          center={
            doc ? (
              <PageView
                host={host}
                engine={engine}
                state={state}
                pdf={pdf}
                zoom={zoom}
                fitWidth={fitWidth}
                view={view}
                pageRef={pageRef}
                onZoom={setPageZoom}
                showUntagged={showUntagged}
                onCurrent={setCurrent}
                orderPage={current}
                orderTrace={state.orderTrace}
                onUntaggedPick={(page, left, top, right, bottom, additive) => {
                  if (state.selectionMode === "character") {
                    const selected = host.textAtRect(page, left, top, right, bottom);
                    if (selected.length) return engine.selectPageContents(selected, { additive });
                    return engine.info("No character in this range");
                  }
                  if (["text", "word", "line", "paragraph"].includes(state.selectionMode)) {
                    const f = state.selectionFilters;
                    const text = f.text ? host.textAtRect(page, state.selectionMode === "line" ? 0 : left, top, state.selectionMode === "line" ? 1 : right, bottom).filter((c) => c.status === "tagged" ? f.tagged : c.status === "untagged" ? f.untagged : f.artifacts) : [];
                    if (text.length) return engine.selectPageContents(text, { additive });
                    return engine.info("No selectable text in this range");
                  }
                  if (state.selectionMode === "rectangle") {
                    const candidates = host.hitContentRect(page, left, top, right, bottom);
                    const filtered = candidates.filter((c) => {
                      const f = state.selectionFilters;
                      const type = c.type as string;
                      const contained = state.settings.rectangleBehavior !== "contained" || c.rects.every((r) => r.x >= left && r.y >= top && r.x + r.w <= right && r.y + r.h <= bottom);
                      return contained && (c.status === "tagged" ? f.tagged : c.status === "untagged" ? f.untagged : f.artifacts) && (type === "text" ? f.text : type === "image" ? f.images : type === "path" ? f.paths : type === "annotation" ? f.annotations : type === "formField" ? f.formFields : f.forms);
                    });
                    return engine.selectPageContents(filtered, { additive });
                  }
                  const paths = host.pickUntagged(page, left, top, right, bottom);
                  if (!paths.length) {
                    const tagged = host.hit(page, (left + right) / 2, (top + bottom) / 2);
                    if (tagged) {
                      host.pageSelect(tagged);
                      engine.openTool("tags");
                      return engine.info("Tagged content selected");
                    }
                    return engine.info("No safe taggable content in this selection");
                  }
                  engine.highlightContent(page, paths);
                  engine.setContentPick(page, paths);
                  engine.info(`Untagged content selected (${paths.length} item${paths.length === 1 ? "" : "s"})`);
                }}
              />
            ) : (
              <StartScreen host={host} onOpen={() => void openDialog()} onRecent={(p) => void openPath(p)} />
            )
          }
        />
      </div>
    </div>
  );
}

function StartScreen({ host, onOpen, onRecent }: { host: PdfHost; onOpen: () => void; onRecent: (p: string) => void }) {
  const recent = host.settings.recent.filter((p) => p.toLowerCase().endsWith(".pdf")).slice(0, 5);
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  return (
    <div className="start" data-testid="start">
      <div className="wordmark" aria-hidden="true">iA</div>
      <h1>iAccessiblePDF</h1>
      <p className="lead">Keyboard-first PDF accessibility remediation.</p>
      <button className="primary big" onClick={onOpen} data-testid="start-open">
        Open PDF <kbd>Ctrl+O</kbd>
      </button>
      <p className="hint">or drop a PDF here</p>
      {recent.length > 0 && (
        <>
          <h2>Recent files</h2>
          <ul
            className="recent"
            ref={listRef}
            tabIndex={0}
            data-testid="recent"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "j") setCursor((c) => Math.min(recent.length - 1, c + 1));
              else if (e.key === "ArrowUp" || e.key === "k") setCursor((c) => Math.max(0, c - 1));
              else if (e.key === "Enter") onRecent(recent[cursor]);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            {recent.map((p, i) => (
              <li key={p} className={i === cursor ? "active" : ""} onClick={() => onRecent(p)} title={p}>
                <span className="name">{baseName(p)}</span>
                <span className="path">{p}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

interface PageViewProps {
  host: PdfHost;
  pdf: PdfDoc | null;
  zoom: number;
  fitWidth: boolean;
  view: PdfHost["view"];
  pageRef: React.RefObject<HTMLDivElement>;
  onZoom: (zoom: number) => void;
  showUntagged: boolean;
  onCurrent: (page: number) => void;
  orderPage: number;
  orderTrace: boolean;
}

const GAP = 16;

function PageView({ host, engine, state, pdf, zoom, fitWidth, view, pageRef, onZoom, showUntagged, onCurrent, onUntaggedPick, orderPage }: PageViewProps & { engine: Engine; state: EngineState; onUntaggedPick: (page: number, left: number, top: number, right: number, bottom: number, additive?: boolean) => void }) {
  const model = host.doc!.model;
  const [width, setWidth] = useState(800);
  const [range, setRange] = useState<[number, number]>([0, 2]);
  const cycleRef = useRef<{ page: number; x: number; y: number; index: number } | null>(null);

  useEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [pageRef]);

  const sizes = useMemo(() => model.pages.map((_, i) => host.pageSize(i)), [model, host]);
  const maxW = Math.max(...sizes.map((s) => s.w));
  const scale = fitWidth ? Math.max(0.2, (width - 2 * GAP - 4) / maxW) : zoom * (96 / 72);
  const contentW = Math.max(width, maxW * scale + 2 * GAP);
  const scrollAnchor = useRef<{ left: number; top: number } | null>(null);
  const tops = useMemo(() => {
    const out: number[] = [];
    let y = GAP;
    for (const s of sizes) {
      out.push(y);
      y += s.h * scale + GAP;
    }
    out.push(y);
    return out;
  }, [sizes, scale]);

  const updateRange = useCallback(() => {
    const el = pageRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const bottom = top + el.clientHeight;
    let first = 0;
    while (first < sizes.length - 1 && tops[first + 1] < top) first++;
    let last = first;
    while (last < sizes.length - 1 && tops[last + 1] < bottom) last++;
    let mid = first;
    while (mid < last && tops[mid + 1] < top + el.clientHeight / 3) mid++;
    onCurrent(mid);
    setRange((r) => (r[0] === Math.max(0, first - 1) && r[1] === Math.min(sizes.length - 1, last + 1) ? r : [Math.max(0, first - 1), Math.min(sizes.length - 1, last + 1)]));
  }, [pageRef, sizes, tops, onCurrent]);

  useEffect(updateRange, [updateRange, width]);

  useLayoutEffect(() => {
    const el = pageRef.current;
    const anchor = scrollAnchor.current;
    if (!el || !anchor) return;
    scrollAnchor.current = null;
    el.scrollLeft = anchor.left;
    el.scrollTop = anchor.top;
  }, [scale, contentW, pageRef]);

  // Ctrl+scroll zooms the page, keeping the point under the pointer.
  useEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    let pending = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY;
      pending += dy;
      if (Math.abs(pending) < 40) return;
      const dir = pending > 0 ? -1 : 1;
      pending = 0;
      const visual = scale * (72 / 96);
      if (!(visual > 0)) return;
      const next = stepZoom(visual, dir);
      if (Math.abs(next - visual) < 0.001) return;
      const rect = el.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      const contentX = el.scrollLeft + localX;
      const contentY = el.scrollTop + localY;
      let pg = 0;
      while (pg < sizes.length - 1 && tops[pg + 1] < contentY) pg++;
      const pageLeft = (contentW - sizes[pg].w * scale) / 2;
      const ratio = (next * (96 / 72)) / scale;
      const nextScale = scale * ratio;
      const nextContentW = Math.max(width, maxW * nextScale + 2 * GAP);
      let nextTop = GAP;
      for (let i = 0; i < pg; i++) nextTop += sizes[i].h * nextScale + GAP;
      scrollAnchor.current = {
        left: (nextContentW - sizes[pg].w * nextScale) / 2 + (contentX - pageLeft) * ratio - localX,
        top: nextTop + (contentY - tops[pg]) * ratio - localY,
      };
      onZoom(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [pageRef, scale, contentW, width, maxW, sizes, tops, onZoom]);

  // Keep the selected tag in view.
  const selBoxes = useMemo(() => state.selection.length ? state.selection.flatMap((id) => host.boxesFor(id)) : (view.selected ? host.boxesFor(view.selected) : []), [host, view.selected, view.version, state.selection]);
  useEffect(() => {
    const el = pageRef.current;
    const b = selBoxes[0];
    if (!el || !b) return;
    const y = tops[b.pg] + b.rect.y * sizes[b.pg].h * scale;
    const h = b.rect.h * sizes[b.pg].h * scale;
    if (y < el.scrollTop + 8 || y + h > el.scrollTop + el.clientHeight - 8) el.scrollTo({ top: Math.max(0, y - el.clientHeight / 3) });
  }, [selBoxes]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll to the untagged row chosen in the tag panel.
  useEffect(() => {
    const el = pageRef.current;
    const hl = view.contentHl;
    if (!el || !hl?.rects.length || hl.page >= tops.length) return;
    const y = tops[hl.page] + hl.rects[0].y * sizes[hl.page].h * scale;
    const boxH = hl.rects[0].h * sizes[hl.page].h * scale;
    if (y < el.scrollTop + 8 || y + boxH > el.scrollTop + el.clientHeight - 8) el.scrollTo({ top: Math.max(0, y - el.clientHeight / 3) });
  }, [view.contentHl, view.version]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = pageRef.current;
    const page = state.pageTarget;
    if (!el || page === null || page < 0 || page >= tops.length) return;
    el.scrollTo({ top: Math.max(0, tops[page] - el.clientHeight / 4), behavior: "smooth" });
  }, [state.pageTarget, tops]);

  // Scroll to highlighted untagged content.
  useEffect(() => {
    const el = pageRef.current;
    const hl = state.pageSelection[0];
    if (!el || !state.highlight.autoScroll || state.settings.selectionBehavior?.autoScroll === false || !hl?.rects.length) return;
    const y = tops[hl.page] + hl.rects[0].y * sizes[hl.page].h * scale;
    if (y < el.scrollTop || y > el.scrollTop + el.clientHeight - 20) el.scrollTo({ top: Math.max(0, y - el.clientHeight / 3) });
  }, [state.pageSelection, state.highlight.autoScroll]); // eslint-disable-line react-hooks/exhaustive-deps

  const visible: number[] = [];
  for (let i = Math.min(range[0], sizes.length - 1); i <= Math.min(range[1], sizes.length - 1); i++) visible.push(i);

  return (
    <div
      ref={pageRef}
      className="pageview app-pages"
      tabIndex={0}
      data-testid="pageview"
      aria-label="Pages. Click content to select its tag; tag keys work here."
      onScroll={updateRange}
      onKeyDown={(e) => {
        e.stopPropagation();
        const chord = chordFromEvent(e.nativeEvent);
        if (!chord) return;
        if (chord === "f6") {
          e.preventDefault();
          if (host.focusPanelHandler) host.focusPanelHandler();
          else focusTree(true);
          return;
        }
        if (host.pageKey(chord)) e.preventDefault();
      }}
    >
      <div className="pages-inner" style={{ height: tops[tops.length - 1], width: contentW }}>
        {visible.map((pg) => (
          <PageBox
            key={pg}
            host={host}
            engine={engine}
            pdf={pdf}
            pg={pg}
            top={tops[pg]}
            x={(contentW - sizes[pg].w * scale) / 2}
            w={sizes[pg].w * scale}
            h={sizes[pg].h * scale}
            scale={scale}
            sel={(state.pageSelection.length || state.contentSelection.length) && !state.settings.selectionBehavior?.parentBoundaries ? [] : selBoxes.filter((b) => b.pg === pg).map((b) => b.rect)}
            hl={view.contentHl?.page === pg ? view.contentHl.rects : []}
            untagged={showUntagged ? view.untagged.get(pg) ?? [] : []}
            marks={view.marks}
            orderPage={orderPage}
            orderTrace={state.orderTrace}
            version={view.version}
             contentSelection={[
               ...state.pageSelection.filter((s) => s.page === pg),
               ...Array.from(state.contentByTag.values()).flat().filter((row) => state.contentSelection.includes(row.occurrenceId) && row.page === pg && row.bbox).map((row) => ({ page: pg, rects: [toView(host.doc!.model.pages[pg], row.bbox!)], type: row.type, owner: row.parentId, status: "tagged" as const, text: row.text })),
             ]}
             highlight={state.highlight}
             onPick={(u, v, cycle = false, additive = false) => {
               const candidates = host.hitContent(pg, u, v);
               const eligible = candidates.filter((c) => {
                 const f = state.selectionFilters;
                 if (c.status === "tagged" && !f.tagged || c.status === "untagged" && !f.untagged || c.status === "artifact" && !f.artifacts) return false;
                 if (c.type === "text" && !f.text) return false;
                 if ((c.type === "image" || c.type === "inline") && !f.images) return false;
                 if (c.type === "path" && !f.paths) return false;
                 if (c.type === "form" && !f.forms) return false;
                 return true;
               });
                const previous = cycleRef.current;
                const same = previous && previous.page === pg && Math.abs(previous.x - u) < 0.005 && Math.abs(previous.y - v) < 0.005;
                const start = cycle && state.settings.selectionBehavior?.overlapCycling !== false && same ? (previous.index + 1) % Math.max(1, eligible.length) : 0;
                cycleRef.current = { page: pg, x: u, y: v, index: start };
                const candidate = eligible[start];
                if (candidate) engine.selectPageContent(candidate, { structure: state.selectionMode === "structure", additive });
               else {
                 const id = host.hit(pg, u, v);
                 if (id) engine.selectOnly(id);
                }
                if (candidate && cycle) engine.info(`Object ${start + 1} of ${eligible.length} | ${candidate.type}${candidate.owner !== undefined ? ` | ${state.idx.byId.get(candidate.owner)?.t ?? "tag"}` : " | untagged"}`);
               pageRef.current?.focus();
             }}
            onUntaggedPick={onUntaggedPick}
          />
        ))}
      </div>
    </div>
  );
}

interface PageBoxProps {
  host: PdfHost;
  engine: Engine;
  pdf: PdfDoc | null;
  pg: number;
  top: number;
  x: number;
  w: number;
  h: number;
  scale: number;
  sel: ViewRect[];
  hl: ViewRect[];
  untagged: Array<{ x?: number; y?: number; w?: number; h?: number; kind: string; text?: string }>;
  marks: Map<number, number>;
  orderPage: number;
  orderTrace: boolean;
  version: number;
  onPick: (u: number, v: number, cycle?: boolean, additive?: boolean) => void;
  onUntaggedPick: (page: number, left: number, top: number, right: number, bottom: number, additive?: boolean) => void;
  contentSelection: PageContentSelection[];
  highlight: EngineState["highlight"];
}

const PageBox = memo(function PageBox({ host, engine, pdf, pg, top, x, w, h, scale, sel, hl, untagged, marks, orderPage, orderTrace, version, onPick, onUntaggedPick, contentSelection, highlight }: PageBoxProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [rendered, setRendered] = useState(false);
  const [drag, setDrag] = useState<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; candidate: PageContentSelection; candidates: PageContentSelection[] } | null>(null);
  const [underlying, setUnderlying] = useState<PageContentSelection | null>(null);
  const anchor = useRef<{ x: number; y: number } | null>(null);
  const scrollTimer = useRef<number | null>(null);
  const stopScroll = () => { if (scrollTimer.current !== null) window.clearInterval(scrollTimer.current); scrollTimer.current = null; };
  useEffect(() => () => stopScroll(), []);
  useEffect(() => { if (!drag) return; const cancel = (event: KeyboardEvent) => { if (event.key === "Escape") { setDrag(null); stopScroll(); } }; window.addEventListener("keydown", cancel); return () => window.removeEventListener("keydown", cancel); }, [drag !== null]);
  const point = (e: { clientX: number; clientY: number; currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) };
  };

  useEffect(() => {
    if (!pdf || !canvasRef.current) return;
    let task: ReturnType<pdfjs.PDFPageProxy["render"]> | null = null;
    let cancelled = false;
    setRendered(false);
    const timer = window.setTimeout(async () => {
      try {
        const page = await pdf.getPage(pg + 1);
        if (cancelled) return;
        const vp = page.getViewport({ scale: scale * (window.devicePixelRatio || 1) });
        const canvas = canvasRef.current!;
        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        task = page.render({ canvas, viewport: vp });
        await task.promise;
        if (!cancelled) setRendered(true);
      } catch {
        /* cancelled or failed; the outline stays visible */
      }
    }, 30);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      task?.cancel();
    };
  }, [pdf, pg, scale]);

  const orderMarks = useMemo(() => {
    if (!marks.size || pg !== orderPage) return [];
    const m = host.doc?.model;
    if (!m) return [];
    const rects = new Map<number, ViewRect>();
    for (const c of m.contentInfo(pg, pg)) {
      if (!marks.has(c.id) || rects.has(c.id)) continue;
      rects.set(c.id, toView(m.pages[pg], c.bbox));
    }
    const out: Array<{ n: number; rect: ViewRect }> = [];
    let n = 0;
    for (const id of marks.keys()) {
      const rect = rects.get(id);
      if (!rect) continue;
      n += 1;
      out.push({ n, rect });
    }
    return out;
  }, [host, marks, pg, orderPage, version]);

  const style = (r: { x?: number; y?: number; w?: number; h?: number }) => ({
    left: (r.x ?? 0) * w,
    top: (r.y ?? 0) * h,
    width: Math.max(2, (r.w ?? 0) * w),
    height: Math.max(2, (r.h ?? 0) * h),
  });
  const preview = useMemo(() => {
    if (!drag || engine.state.selectionMode !== "rectangle") return [];
    const left = Math.min(drag.x, drag.cx), right = Math.max(drag.x, drag.cx), top = Math.min(drag.y, drag.cy), bottom = Math.max(drag.y, drag.cy);
    const f = engine.state.selectionFilters;
    return host.hitContentRect(pg, left, top, right, bottom).filter((c) => {
      const visible = c.status === "tagged" ? f.tagged : c.status === "untagged" ? f.untagged : f.artifacts;
      const type = c.type as string;
      const allowed = type === "text" ? f.text : type === "image" ? f.images : type === "path" ? f.paths : type === "annotation" ? f.annotations : type === "formField" ? f.formFields : f.forms;
      return visible && allowed && (engine.state.settings.rectangleBehavior !== "contained" || c.rects.every((r) => r.x >= left && r.y >= top && r.x + r.w <= right && r.y + r.h <= bottom));
    });
  }, [drag, engine.state.selectionMode, engine.state.selectionFilters, engine.state.settings.rectangleBehavior, host, pg]);

  return (
    <div
      className={`page${rendered ? " rendered" : ""}`}
      data-testid={`page-${pg}`}
      style={{ top, left: x, width: w, height: h, transform: "none" }}
      onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.closest<HTMLElement>(".pageview")?.focus({ preventScroll: true }); const p = point(e); if (!e.shiftKey && !e.ctrlKey && !e.metaKey) anchor.current = p; e.currentTarget.setPointerCapture(e.pointerId); setDrag({ ...p, cx: p.x, cy: p.y }); }}
      onPointerMove={(e) => { if (drag) { const p = point(e); setDrag({ ...drag, cx: p.x, cy: p.y }); const viewer = e.currentTarget.closest<HTMLElement>(".pageview"); stopScroll(); if (viewer) { const rect = viewer.getBoundingClientRect(); const d = e.clientY < rect.top + 48 ? -Math.min(24, (rect.top + 48 - e.clientY) / 2) : e.clientY > rect.bottom - 48 ? Math.min(24, (e.clientY - rect.bottom + 48) / 2) : 0; if (d) scrollTimer.current = window.setInterval(() => viewer.scrollBy(0, d), 30); } } }}
      onPointerUp={(e) => {
        if (!drag) return;
        const p = point(e); const left = Math.min(drag.x, p.x), right = Math.max(drag.x, p.x), upper = Math.min(drag.y, p.y), lower = Math.max(drag.y, p.y);
        setDrag(null); stopScroll();
         if (e.shiftKey && anchor.current && ["text", "character", "word", "line", "paragraph"].includes(engine.state.selectionMode)) { const selected = host.textBetween(pg, anchor.current.x, anchor.current.y, p.x, p.y); if (selected.length) engine.selectPageContents(selected); }
         else if ((right - left) * w < 4 && (lower - upper) * h < 4 && engine.state.selectionMode === "character") { const selected = host.textAtRect(pg, p.x, p.y, p.x, p.y); if (selected.length) engine.selectPageContents(selected, { additive: e.ctrlKey || e.metaKey, toggle: e.ctrlKey || e.metaKey }); }
         else if ((right - left) * w < 4 && (lower - upper) * h < 4 && ["word", "paragraph", "line"].includes(engine.state.selectionMode)) { const selected = host.textAtPoint(pg, p.x, p.y, engine.state.selectionMode === "paragraph"); if (engine.state.selectionMode === "line" && selected[0]?.rects[0]) { const r = selected[0].rects[0]; engine.selectPageContents(host.textAtRect(pg, 0, r.y + r.h * 0.5, 1, r.y + r.h * 0.5), { additive: e.ctrlKey || e.metaKey, toggle: e.ctrlKey || e.metaKey }); } else if (selected.length) engine.selectPageContents(selected, { additive: e.ctrlKey || e.metaKey, toggle: e.ctrlKey || e.metaKey }); }
         else if ((right - left) * w < 4 && (lower - upper) * h < 4 && engine.state.selectionMode === "text" && (e.ctrlKey || e.metaKey)) { const selected = host.textAtPoint(pg, p.x, p.y, true, false); if (selected.length) engine.selectPageContents(selected, { additive: true, toggle: true }); }
         else if ((right - left) * w < 4 && (lower - upper) * h < 4 && engine.state.selectionMode === "text" && e.detail >= 2) { const selection = host.textAtPoint(pg, p.x, p.y, e.detail >= 3); if (selection.length) engine.selectPageContents(selection); }
         else if ((right - left) * w < 4 && (lower - upper) * h < 4) onPick(p.x, p.y, e.altKey, e.ctrlKey || e.metaKey);
        else onUntaggedPick(pg, left, upper, right, lower, e.ctrlKey || e.metaKey);
      }}
      onContextMenu={(e) => { e.preventDefault(); const p = point(e); const selected = engine.state.pageSelection.find((s) => s.page === pg && s.rects.some((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h)); const candidates = host.hitContent(pg, p.x, p.y); const candidate = selected ?? candidates[0]; if (candidate) { if (!selected) engine.selectPageContent(candidate); setMenu({ x: e.clientX, y: e.clientY, candidate, candidates }); } }}
    >
      <canvas ref={canvasRef} style={{ width: w, height: h }} />
      {drag && <div className="box page-drag" style={style({ x: Math.min(drag.x, drag.cx), y: Math.min(drag.y, drag.cy), w: Math.abs(drag.cx - drag.x), h: Math.abs(drag.cy - drag.y) })} />}
      {preview.flatMap((c, i) => c.rects.map((r, j) => <div key={`preview-${i}-${j}`} className="box phase4-highlight" style={{ ...style(r), borderColor: highlight.color, background: highlight.color, opacity: 0.2 }} />))}
      {drag && engine.state.selectionMode === "rectangle" && <span className="page-label" aria-live="polite">{preview.length} selected</span>}
      {underlying?.rects.map((r, i) => <div key={`underlying-${i}`} className="box phase4-highlight" style={{ ...style(r), borderColor: highlight.color, background: highlight.color, opacity: 0.3 }} />)}
      {untagged.map((u, i) => (
        <div key={`u${i}`} className="box untagged" style={style(u)} title={`Untagged ${u.kind}${u.text ? `: ${u.text}` : ""}`} />
      ))}
      {hl.map((r, i) => (
        <div key={`c${i}`} className="box chl" style={style(r)} />
      ))}
      {contentSelection.flatMap((selection, si) => selection.rects.map((r, i) => (
        <div key={`p${si}-${i}`} className={`box phase4-highlight ${selection.status}`} data-testid="content-selection-box" style={{ ...style(r), borderColor: highlight.color, borderWidth: highlight.showOutline ? `${highlight.outlineWidth}px` : 0, background: highlight.showFill ? highlight.color : "transparent", opacity: highlight.showFill ? highlight.fillOpacity : 1 }} title={`${selection.status} ${selection.type}${selection.approximate ? " (approximate)" : ""}`} />
      )))}
      {sel.map((r, i) => (
        <div key={`s${i}`} className="box hl" data-testid="sel-box" style={style(r)} />
      ))}
      {orderMarks.map((m) => (
        <span key={`o${m.n}`} className="order-mark" style={{ left: m.rect.x * w - 4, top: m.rect.y * h - 4 }}>
          {m.n}
        </span>
      ))}
      {orderTrace && orderMarks.length > 1 && <svg className="order-trace" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="Reading order trace">
        <defs><marker id="order-arrow" markerWidth="4" markerHeight="4" refX="3" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#c2410c" /></marker></defs>
        {orderMarks.slice(1).map((m, i) => {
          const from = orderMarks[i].rect;
          const x1 = (from.x + from.w / 2) * 100, y1 = (from.y + from.h / 2) * 100;
          const x2 = (m.rect.x + m.rect.w / 2) * 100, y2 = (m.rect.y + m.rect.h / 2) * 100;
          return <line key={`trace-${i}`} x1={x1} y1={y1} x2={x2} y2={y2} />;
        })}
      </svg>}
      {menu && <ContextMenu engine={engine} items={[...pageContextMenu(engine, menu.candidate), ...(menu.candidates.length > 1 ? [{ id: "underlying", label: "Select Underlying Content", children: menu.candidates.map((candidate, i) => ({ id: `underlying-${i}`, label: `${i + 1}. ${candidate.type} · ${candidate.owner === undefined ? candidate.status : engine.state.idx.byId.get(candidate.owner)?.t ?? "Tag"}`, action: `underlying:${i}` })) }] : [])]} x={menu.x} y={menu.y} label="Page actions" onClose={() => { setMenu(null); setUnderlying(null); }} onAction={(action) => { if (action.startsWith("underlying:")) { const candidate = menu.candidates[Number(action.slice(11))]; if (candidate) { setUnderlying(candidate); engine.selectPageContent(candidate); } } else engine.run(action); }} />}
      <span className="page-label">{pg + 1}</span>
    </div>
  );
});
