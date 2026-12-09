import * as pdfjs from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker&inline";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Engine } from "./engine";
import { chordFromEvent } from "./keymap";
import { baseName } from "./native";
import { checkForUpdate, type UpdateOffer } from "./update";
import { Panel } from "./Panel";
import { focusTree } from "./Properties";
import { toView, type PdfHost, type ViewRect } from "./pdf/host";
import { useEngine } from "./useEngine";

pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();

type PdfDoc = pdfjs.PDFDocumentProxy;

const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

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
  const doc = host.doc;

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
    const task = pdfjs.getDocument({ data: doc.renderBytes.slice(), enableXfa: false });
    task.promise.then(
      (p) => {
        if (!cancelled) setPdf(p);
      },
      (e) => !cancelled && toast(`Can't display this PDF: ${e instanceof Error ? e.message : String(e)}`),
    );
    return () => {
      cancelled = true;
      void task.destroy();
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
      setUpdateLabel("Installing… CommonPDF will reopen.");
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
    host.focusPanelHandler = () => focusTree();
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
      switch (chord) {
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
      setZoom((z) => {
        const i = ZOOMS.findIndex((x) => x >= z - 0.001);
        return ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (i < 0 ? ZOOMS.length - 1 : i) + d))];
      });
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

  const showUntagged = state.view === "content";

  return (
    <div className="app" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <header className="app-bar" role="toolbar" aria-label="File">
        <span className="brand">CommonPDF</span>
        <button onClick={() => void openDialog()} title="Open a PDF (Ctrl+O)" data-testid="open">
          Open
        </button>
        <button onClick={() => void save(false)} disabled={!doc} title="Save (Ctrl+S)" data-testid="save">
          Save
        </button>
        <button onClick={() => void save(true)} disabled={!doc} title="Save as (Ctrl+Shift+S)" data-testid="save-as">
          Save as…
        </button>
        <button onClick={() => void closeDoc()} disabled={!doc} title="Close (Ctrl+W)">
          Close
        </button>
        <span className="sep" />
        {doc && (
          <>
            <button onClick={() => { setFitWidth(false); setZoom((z) => ZOOMS[Math.max(0, ZOOMS.findIndex((x) => x >= z - 0.001) - 1)] ?? z); }} title="Zoom out (Ctrl+-)" aria-label="Zoom out">
              −
            </button>
            <span className="zoom" data-testid="zoom">{fitWidth ? "Fit" : `${Math.round(zoom * 100)}%`}</span>
            <button onClick={() => { setFitWidth(false); setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.findIndex((x) => x > z + 0.001))] ?? z); }} title="Zoom in (Ctrl+=)" aria-label="Zoom in">
              +
            </button>
            <button onClick={() => setFitWidth(true)} className={fitWidth ? "on" : ""} title="Fit width (Ctrl+0)">
              Fit width
            </button>
            <span className="pageno" data-testid="page-indicator">
              Page {current + 1} / {doc.model.pages.length}
            </span>
          </>
        )}
        <span className="spacer" />
        <button
          className={offer ? "update" : ""}
          data-testid="update"
          disabled={updating}
          title={offer ? `Install CommonPDF ${offer.version} and restart` : "Check for a new version"}
          onClick={() => void runUpdate()}
        >
          {updateLabel ?? (offer ? `Update to ${offer.version}` : "Updates")}
        </button>
        {doc && (
          <span className="file" title={doc.path} data-testid="file-name">
            {doc.dirty && <span className="dirty" data-testid="dirty" aria-label="Unsaved changes">●</span>}
            {doc.name}
          </span>
        )}
        {busy && <span className="busy">{busy}</span>}
      </header>
      {error && (
        <div className="app-error" role="alert" data-testid="app-error" onClick={() => setError(null)}>
          {error}
        </div>
      )}
      <div className="app-main">
        {doc ? (
          <PageView
            host={host}
            pdf={pdf}
            zoom={zoom}
            fitWidth={fitWidth}
            view={view}
            pageRef={pageRef}
            showUntagged={showUntagged}
            onCurrent={setCurrent}
          />
        ) : (
          <StartScreen host={host} onOpen={() => void openDialog()} onRecent={(p) => void openPath(p)} />
        )}
        <aside className="panel-frame" aria-label="Remediation panel">
          <Panel engine={engine} />
        </aside>
      </div>
    </div>
  );
}

function StartScreen({ host, onOpen, onRecent }: { host: PdfHost; onOpen: () => void; onRecent: (p: string) => void }) {
  const recent = host.settings.recent;
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  return (
    <div className="start" data-testid="start">
      <h1>CommonPDF</h1>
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
  showUntagged: boolean;
  onCurrent: (page: number) => void;
}

const GAP = 16;

function PageView({ host, pdf, zoom, fitWidth, view, pageRef, showUntagged, onCurrent }: PageViewProps) {
  const model = host.doc!.model;
  const [width, setWidth] = useState(800);
  const [range, setRange] = useState<[number, number]>([0, 2]);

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

  // Keep the selected tag in view.
  const selBoxes = useMemo(() => (view.selected ? host.boxesFor(view.selected) : []), [host, view.selected, view.version]);
  useEffect(() => {
    const el = pageRef.current;
    const b = selBoxes[0];
    if (!el || !b) return;
    const y = tops[b.pg] + b.rect.y * sizes[b.pg].h * scale;
    const h = b.rect.h * sizes[b.pg].h * scale;
    if (y < el.scrollTop + 8 || y + h > el.scrollTop + el.clientHeight - 8) el.scrollTo({ top: Math.max(0, y - el.clientHeight / 3) });
  }, [selBoxes]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll to highlighted untagged content.
  useEffect(() => {
    const el = pageRef.current;
    const hl = view.contentHl;
    if (!el || !hl?.rects.length) return;
    const y = tops[hl.page] + hl.rects[0].y * sizes[hl.page].h * scale;
    if (y < el.scrollTop || y > el.scrollTop + el.clientHeight - 20) el.scrollTo({ top: Math.max(0, y - el.clientHeight / 3) });
  }, [view.contentHl]); // eslint-disable-line react-hooks/exhaustive-deps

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
          focusTree();
          return;
        }
        if (host.pageKey(chord)) e.preventDefault();
      }}
    >
      <div className="pages-inner" style={{ height: tops[tops.length - 1] }}>
        {visible.map((pg) => (
          <PageBox
            key={pg}
            host={host}
            pdf={pdf}
            pg={pg}
            top={tops[pg]}
            w={sizes[pg].w * scale}
            h={sizes[pg].h * scale}
            scale={scale}
            sel={selBoxes.filter((b) => b.pg === pg).map((b) => b.rect)}
            hl={view.contentHl?.page === pg ? view.contentHl.rects : []}
            untagged={showUntagged ? view.untagged.get(pg) ?? [] : []}
            marks={view.marks}
            version={view.version}
            onPick={(u, v) => {
              const id = host.hit(pg, u, v);
              if (id) host.pageSelect(id);
              pageRef.current?.focus();
            }}
          />
        ))}
      </div>
    </div>
  );
}

interface PageBoxProps {
  host: PdfHost;
  pdf: PdfDoc | null;
  pg: number;
  top: number;
  w: number;
  h: number;
  scale: number;
  sel: ViewRect[];
  hl: ViewRect[];
  untagged: Array<{ x?: number; y?: number; w?: number; h?: number; kind: string; text?: string }>;
  marks: Map<number, number>;
  version: number;
  onPick: (u: number, v: number) => void;
}

const PageBox = memo(function PageBox({ host, pdf, pg, top, w, h, scale, sel, hl, untagged, marks, version, onPick }: PageBoxProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [rendered, setRendered] = useState(false);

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
    if (!marks.size) return [];
    const m = host.doc?.model;
    if (!m) return [];
    const seen = new Set<number>();
    const out: Array<{ n: number; rect: ViewRect }> = [];
    for (const c of m.contentInfo(pg, pg)) {
      const n = marks.get(c.id);
      if (n === undefined || seen.has(c.id)) continue;
      seen.add(c.id);
      out.push({ n, rect: toView(m.pages[pg], c.bbox) });
    }
    return out;
  }, [host, marks, pg, version]);

  const style = (r: { x?: number; y?: number; w?: number; h?: number }) => ({
    left: (r.x ?? 0) * w,
    top: (r.y ?? 0) * h,
    width: Math.max(2, (r.w ?? 0) * w),
    height: Math.max(2, (r.h ?? 0) * h),
  });

  return (
    <div
      className={`page${rendered ? " rendered" : ""}`}
      data-testid={`page-${pg}`}
      style={{ top, width: w, height: h }}
      onMouseDown={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onPick((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
        e.preventDefault();
      }}
    >
      <canvas ref={canvasRef} style={{ width: w, height: h }} />
      {untagged.map((u, i) => (
        <div key={`u${i}`} className="box untagged" style={style(u)} title={`Untagged ${u.kind}${u.text ? `: ${u.text}` : ""}`} />
      ))}
      {hl.map((r, i) => (
        <div key={`c${i}`} className="box chl" style={style(r)} />
      ))}
      {sel.map((r, i) => (
        <div key={`s${i}`} className="box hl" data-testid="sel-box" style={style(r)} />
      ))}
      {orderMarks.map((m) => (
        <span key={`o${m.n}`} className="order-mark" style={{ left: m.rect.x * w - 4, top: m.rect.y * h - 4 }}>
          {m.n}
        </span>
      ))}
      <span className="page-label">{pg + 1}</span>
    </div>
  );
});
