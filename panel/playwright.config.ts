import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  reporter: "list",
  use: { browserName: "chromium", headless: true },
});
