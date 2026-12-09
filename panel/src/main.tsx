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
  root.render(<AppShell engine={engine} host={host} />);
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
