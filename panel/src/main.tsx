import { Component, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { acrobatHost, webviewApi } from "./bridge";
import { DemoShell } from "./DemoShell";
import { Engine } from "./engine";
import { DemoHost } from "./mockHost";
import { Panel } from "./Panel";
import "./styles.css";

const params = new URLSearchParams(location.search);
const api = webviewApi();
const root = createRoot(document.getElementById("root")!);

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const app = (window as unknown as { __app?: { native?: { log(text: string): void } } }).__app;
    app?.native?.log(`React render failure: ${error.message}\n${info.componentStack ?? ""}`);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <main style={{ fontFamily: "Segoe UI, sans-serif", padding: 24, maxWidth: 720 }}>
      <h1>iAccessiblePDF could not render this view</h1>
      <p>The document is still on disk. Reload the application view and try again.</p>
      <button type="button" onClick={() => location.reload()}>Reload application</button>
      <details><summary>Technical details</summary><pre style={{ whiteSpace: "pre-wrap" }}>{this.state.error.message}</pre></details>
    </main>;
  }
}

async function startApp() {
  const [{ AppShell }, { PdfHost }, { createNative }] = await Promise.all([import("./AppShell"), import("./pdf/host"), import("./native")]);
  const native = createNative();
  const host = new PdfHost(native);
  window.addEventListener("error", (e) => native.log(`error: ${e.message}`));
  window.addEventListener("unhandledrejection", (e) => native.log(`unhandled: ${String(e.reason)}`));
  const startup = await host.init();
  const engine = new Engine(host);
  (window as unknown as { __app: unknown }).__app = { host, engine, native };
  document.body.classList.add("app-body");
  root.render(<AppErrorBoundary><AppShell engine={engine} host={host} /></AppErrorBoundary>);
  engine.start();
  if (startup.file) {
    try {
      await host.open(startup.file);
    } catch (e) {
      engine.info(`Could not open ${startup.file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

if (params.has("demo")) {
  const host = new DemoHost();
  const engine = new Engine(host);
  (window as unknown as { __demo: unknown }).__demo = { host, engine };
  document.body.classList.add("demo-body");
  root.render(<DemoShell engine={engine} host={host} />);
  engine.start();
} else if (api && params.get("host") !== "app") {
  const engine = new Engine(acrobatHost(api));
  window.addEventListener("error", (e) => api.postMessage(JSON.stringify({ cmd: "log", text: `error: ${e.message}` })));
  root.render(<Panel engine={engine} />);
  engine.start();
} else {
  void startApp();
}
