export interface HostMessage {
  type: string;
  [key: string]: unknown;
}

export interface Host {
  kind: "acrobat" | "demo" | "app";
  send(msg: Record<string, unknown>): void;
  onMessage(cb: (msg: HostMessage) => void): void;
}

interface WebViewApi {
  postMessage(data: string): void;
  addEventListener(type: "message", cb: (e: { data: unknown }) => void): void;
}

export function webviewApi(): WebViewApi | null {
  const w = window as unknown as { chrome?: { webview?: WebViewApi } };
  return w.chrome?.webview ?? null;
}

export function acrobatHost(api: WebViewApi): Host {
  return {
    kind: "acrobat",
    send: (msg) => api.postMessage(JSON.stringify(msg)),
    onMessage: (cb) =>
      api.addEventListener("message", (e) => {
        const data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
        if (data && typeof data === "object") cb(data as HostMessage);
      }),
  };
}
