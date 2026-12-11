import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function veraPdfDevBridge() {
  return {
    name: "verapdf-dev-bridge",
    configureServer(server: { middlewares: { use: (path: string, handler: (req: any, res: any, next: () => void) => void) => void } }) {
      server.middlewares.use("/__verapdf", async (req, res, next) => {
        if (req.method !== "POST") return next();
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { bytes?: string; profiles?: string[] };
          if (!body.bytes) throw new Error("PDF bytes are missing");
          const profiles = (body.profiles ?? ["ua1", "ua2"]).filter((profile) => profile === "ua1" || profile === "ua2");
          const root = resolve(process.cwd(), "..");
          const executable = join(root, "third_party", "verapdf", "verapdf.exe");
          const temp = await mkdtemp(join(tmpdir(), "commonpdf-verapdf-"));
          const input = join(temp, "document.pdf");
          await writeFile(input, Buffer.from(body.bytes, "base64"));
          const reports: Record<string, string> = {};
          try {
            for (const profile of profiles) reports[profile] = await new Promise<string>((resolveReport, reject) => {
              execFile(executable, ["--format", "xml", "--flavour", profile, input], { maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
                if (stdout) reports[profile] = stdout;
                if (error && !stdout) reject(new Error(error.message));
                else resolveReport(stdout);
              });
            });
          } finally {
            await rm(temp, { recursive: true, force: true });
          }
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ reports }));
        } catch (error) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), veraPdfDevBridge(), viteSingleFile()],
  build: { target: "es2022", outDir: "dist", emptyOutDir: true },
  test: { globals: true, environment: "node", include: ["tests/**/*.test.ts"] },
});
