import { webviewApi } from "./bridge";

export interface Startup {
  version: string;
  dataDir: string;
  /** File passed on the command line ("Open with"). */
  file?: string;
}

/** What the app needs from the operating system. Paths are opaque strings. */
export interface NativeApi {
  kind: "windows" | "browser";
  startup(): Promise<Startup>;
  openDialog(): Promise<string | null>;
  saveDialog(suggested: string): Promise<string | null>;
  pickFolder(title: string): Promise<string | null>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  /** File names (not paths) in a folder; empty when it doesn't exist. */
  listDir(folder: string): Promise<string[]>;
  findPdfs(folder: string, recursive: boolean): Promise<string[]>;
  copyFile(from: string, to: string): Promise<void>;
  /** Runs the bundled veraPDF executable against an app-generated temporary PDF. */
  runVeraPdf(path: string, profiles: string[]): Promise<Record<string, string>>;
  openPath(path: string): Promise<void>;
  setTitle(title: string): void;
  log(text: string): void;
  /**
   * Downloads a GitHub release installer (url) or runs one already on disk (path),
   * then closes this app so the installer can replace it. Reports bytes received.
   */
  applyUpdate(offer: { url: string; path: string }, onProgress?: (received: number, total: number) => void): Promise<void>;
  /** Called when the user closes the window; return false to keep it open. */
  onCloseRequest(cb: () => Promise<boolean>): void;
  quit(): void;
}

export function joinPath(folder: string, name: string): string {
  const sep = folder.includes("\\") ? "\\" : "/";
  return folder.endsWith(sep) ? folder + name : folder + sep + name;
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function dirName(path: string): string {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i > 0 ? path.slice(0, i) : "";
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ---------- Windows (WebView2 host in CommonPDF.exe) ----------

interface Reply {
  type: "native";
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

function windowsApi(): NativeApi | null {
  const api = webviewApi();
  if (!api) return null;
  let next = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let closeCb: (() => Promise<boolean>) | null = null;
  let progressCb: ((received: number, total: number) => void) | null = null;
  api.addEventListener("message", (e) => {
    const m = (typeof e.data === "string" ? JSON.parse(e.data) : e.data) as Reply | { type: "closeRequest" } | { type: "updateProgress"; received: number; total: number };
    if (m.type === "updateProgress") {
      progressCb?.(Number(m.received) || 0, Number(m.total) || 0);
      return;
    }
    if (m.type === "closeRequest") {
      void (async () => {
        const ok = closeCb ? await closeCb() : true;
        if (ok) api.postMessage(JSON.stringify({ op: "quit", id: 0 }));
      })();
      return;
    }
    if (m.type !== "native") return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.result);
    else p.reject(new Error(m.error ?? "failed"));
  });
  const call = <T,>(op: string, args: Record<string, unknown> = {}): Promise<T> =>
    new Promise((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      api.postMessage(JSON.stringify({ op, id, ...args }));
    });
  return {
    kind: "windows",
    startup: () => call<Startup>("startup"),
    openDialog: () => call<string | null>("openDialog"),
    saveDialog: (suggested) => call<string | null>("saveDialog", { name: suggested }),
    pickFolder: (title) => call<string | null>("pickFolder", { title }),
    async readFile(path) {
      try {
        const r = await fetch(`https://native.commonpdf/file?path=${encodeURIComponent(path)}`);
        if (!r.ok) throw new Error(await r.text());
        return new Uint8Array(await r.arrayBuffer());
      } catch {
        return fromBase64(await call<string>("readFile", { path }));
      }
    },
    writeFile: (path, bytes) => call<void>("writeFile", { path, data: toBase64(bytes) }),
    readText: (path) => call<string | null>("readText", { path }),
    writeText: (path, text) => call<void>("writeText", { path, text }),
    listDir: (folder) => call<string[]>("listDir", { folder }),
    findPdfs: (folder, recursive) => call<string[]>("findPdfs", { folder, recursive }),
    copyFile: (from, to) => call<void>("copyFile", { from, to }),
    runVeraPdf: (path, profiles) => call<Record<string, string>>("runVeraPdf", { path, profiles }),
    openPath: (path) => call<void>("openPath", { path }),
    setTitle: (title) => void call("setTitle", { title }),
    log: (text) => void call("log", { text }),
    applyUpdate: (offer, onProgress) => {
      progressCb = onProgress ?? null;
      return call<void>("applyUpdate", { url: offer.url, path: offer.path }).finally(() => {
        progressCb = null;
      });
    },
    onCloseRequest: (cb) => {
      closeCb = cb;
    },
    quit: () => api.postMessage(JSON.stringify({ op: "quit", id: 0 })),
  };
}

// ---------- Browser (development and end-to-end tests) ----------

export class BrowserApi implements NativeApi {
  kind = "browser" as const;
  /** In-memory file system: path -> bytes. */
  files = new Map<string, Uint8Array>();
  /** Paths written by the app, for tests. */
  writes: string[] = [];
  title = "";
  private closeCb: (() => Promise<boolean>) | null = null;

  async startup(): Promise<Startup> {
    const params = new URLSearchParams(location.search);
    const file = params.get("file");
    if (file) {
      const r = await fetch(file);
      const bytes = new Uint8Array(await r.arrayBuffer());
      const path = `/files/${baseName(file)}`;
      this.files.set(path, bytes);
      return { version: "0.3.2-dev", dataDir: "/data", file: path };
    }
    return { version: "0.3.2-dev", dataDir: "/data" };
  }

  /** Adds a file to the in-memory file system (tests and drag-and-drop). */
  addFile(name: string, bytes: Uint8Array): string {
    const path = `/files/${name}`;
    this.files.set(path, bytes);
    return path;
  }

  openDialog(): Promise<string | null> {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "application/pdf,.pdf";
      input.style.display = "none";
      input.onchange = async () => {
        const f = input.files?.[0];
        input.remove();
        if (!f) return resolve(null);
        resolve(this.addFile(f.name, new Uint8Array(await f.arrayBuffer())));
      };
      input.addEventListener("cancel", () => resolve(null));
      document.body.appendChild(input);
      input.click();
    });
  }

  async saveDialog(suggested: string): Promise<string | null> {
    return `/files/${suggested}`;
  }

  async pickFolder(): Promise<string | null> {
    return "/files";
  }

  async readFile(path: string): Promise<Uint8Array> {
    const b = this.files.get(path);
    if (!b) throw new Error(`File not found: ${path}`);
    return b;
  }

  async writeFile(path: string, bytes: Uint8Array): Promise<void> {
    this.files.set(path, bytes);
    this.writes.push(path);
    if (!navigator.webdriver && path.startsWith("/files/")) {
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = baseName(path);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
  }

  async readText(path: string): Promise<string | null> {
    const stored = localStorage.getItem(`commonpdf:${path}`);
    if (stored !== null) return stored;
    const b = this.files.get(path);
    return b ? new TextDecoder().decode(b) : null;
  }

  async writeText(path: string, text: string): Promise<void> {
    this.writes.push(path);
    try {
      localStorage.setItem(`commonpdf:${path}`, text);
    } catch {
      this.files.set(path, new TextEncoder().encode(text));
    }
  }

  async listDir(folder: string): Promise<string[]> {
    const prefix = `commonpdf:${folder}/`;
    const names = new Set<string>();
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.startsWith(prefix) && !k.slice(prefix.length).includes("/")) names.add(k.slice(prefix.length));
    }
    for (const p of this.files.keys()) if (dirName(p) === folder) names.add(baseName(p));
    return [...names];
  }

  async findPdfs(folder: string, recursive: boolean): Promise<string[]> {
    return [...this.files.keys()].filter((p) => p.toLowerCase().endsWith(".pdf") && (recursive ? p.startsWith(folder + "/") : dirName(p) === folder));
  }

  async copyFile(from: string, to: string): Promise<void> {
    const b = this.files.get(from);
    if (b) this.files.set(to, b);
  }

  async runVeraPdf(_path: string, profiles: string[]): Promise<Record<string, string>> {
    const bytes = this.files.get(_path);
    if (!bytes) throw new Error(`File not found: ${_path}`);
    const response = await fetch("/__verapdf", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bytes: toBase64(bytes), profiles }) });
    const result = (await response.json()) as { error?: string; reports?: Record<string, string> };
    if (!response.ok || result.error) throw new Error(result.error ?? "veraPDF validation failed");
    return result.reports ?? {};
  }

  async openPath(path: string): Promise<void> {
    const text = await this.readText(path);
    if (text === null || navigator.webdriver) return;
    const url = URL.createObjectURL(new Blob([text], { type: path.endsWith(".html") ? "text/html" : "text/plain" }));
    window.open(url, "_blank");
  }

  setTitle(title: string) {
    this.title = title;
    document.title = title;
  }

  log(text: string) {
    console.info(`[CommonPDF] ${text}`);
  }

  async applyUpdate(offer: { url: string; path: string }): Promise<void> {
    if (offer.url && !navigator.webdriver) window.open(offer.url, "_blank");
    throw new Error(
      offer.path
        ? "This browser build can't install updates. On Windows, iAccessiblePDF downloads the installer and restarts itself."
        : "This browser build can't install updates. The installer page was opened instead.",
    );
  }

  onCloseRequest(cb: () => Promise<boolean>) {
    this.closeCb = cb;
    window.addEventListener("beforeunload", (e) => {
      if ((window as unknown as { __dirty?: boolean }).__dirty) e.preventDefault();
    });
  }

  async requestClose(): Promise<boolean> {
    return this.closeCb ? this.closeCb() : true;
  }

  quit() {
    /* nothing to close in a browser tab */
  }
}

export function createNative(): NativeApi {
  return windowsApi() ?? new BrowserApi();
}
