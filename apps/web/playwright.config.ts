import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { E2E_DATA, PORTS } from "./e2e/env";

const ci = process.env["CI"] !== undefined && process.env["CI"] !== "";

// All three servers serve the same production build with different data sources. They read only
// committed demonstration data or files the global setup writes, never a local database.
const server = (port: number, env: Record<string, string>) => ({
  command: `pnpm exec next start --port ${port}`,
  url: `http://127.0.0.1:${port}/investigations`,
  reuseExistingServer: !ci,
  timeout: 120_000,
  env: { NEXT_TELEMETRY_DISABLED: "1", ...env },
});

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.spec.ts",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: true,
  forbidOnly: ci,
  retries: 0,
  ...(ci ? { workers: 2 } : {}),
  reporter: ci ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${PORTS.demo}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    { name: "mobile", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } },
  ],
  webServer: [
    server(PORTS.demo, {}),
    server(PORTS.localMissing, {
      CONTEXT_AUTOPSY_MODE: "local",
      CONTEXT_AUTOPSY_DB: join(E2E_DATA, "does-not-exist.db"),
    }),
    server(PORTS.unsupported, {
      CONTEXT_AUTOPSY_DEMO_DATASET: join(E2E_DATA, "unsupported-dataset.json"),
    }),
  ],
});
