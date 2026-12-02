import { defineConfig } from "@playwright/test";

// Uses the Edge that comes with Windows and a throwaway data folder, so your own decks are never touched.
export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  use: { baseURL: "http://127.0.0.1:8199", channel: "msedge", viewport: { width: 1440, height: 900 }, screenshot: "only-on-failure" },
  webServer: {
    command: "node --disable-warning=ExperimentalWarning e2e/server.ts",
    url: "http://127.0.0.1:8199/api/status",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
