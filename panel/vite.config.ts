import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: { target: "es2021", outDir: "dist", emptyOutDir: true },
  test: { globals: true, environment: "node", include: ["tests/**/*.test.ts"] },
});
