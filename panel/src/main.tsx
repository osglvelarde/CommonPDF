import { createRoot } from "react-dom/client";
import { acrobatHost, webviewApi } from "./bridge";
import { DemoShell } from "./DemoShell";
import { Engine } from "./engine";
import { DemoHost } from "./mockHost";
import { Panel } from "./Panel";
import "./styles.css";

const api = webviewApi();
const root = createRoot(document.getElementById("root")!);

if (api) {
  const engine = new Engine(acrobatHost(api));
  window.addEventListener("error", (e) => api.postMessage(JSON.stringify({ cmd: "log", text: `error: ${e.message}` })));
  root.render(<Panel engine={engine} />);
  engine.start();
} else {
  const host = new DemoHost();
  const engine = new Engine(host);
  (window as unknown as { __demo: unknown }).__demo = { host, engine };
  document.body.classList.add("demo-body");
  root.render(<DemoShell engine={engine} host={host} />);
  engine.start();
}
