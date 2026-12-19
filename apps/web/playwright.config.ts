import { defineConfig, devices } from "@playwright/test";
import {
  DECOY_DB,
  LIVE_FIXTURE,
  MISSING_DB,
  PORTS,
  PUBLIC_DECOY_DB,
  SENTRY_TEMPLATE,
  SIMULATED_FIXTURE,
  UNSUPPORTED_DATASET,
} from "./e2e/env";

const ci = process.env["CI"] !== undefined && process.env["CI"] !== "";

// Every server serves the same production build with a different data source. Together they cover
// demo mode, local mode with synthetic fixture databases, and unreadable data. Nothing here reads
// the user's real database or the network.
const server = (port: number, env: Record<string, string>) => ({
  command: `pnpm exec next start --port ${port} --hostname 127.0.0.1`,
  url: `http://127.0.0.1:${port}/investigations`,
  reuseExistingServer: !ci,
  timeout: 120_000,
  env: { NEXT_TELEMETRY_DISABLED: "1", ...env },
});

const local = (db: string, extra: Record<string, string> = {}) => ({
  CONTEXT_AUTOPSY_MODE: "local",
  CONTEXT_AUTOPSY_DB: db,
  ...extra,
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
    // Demo mode ignores the decoy database path in its environment.
    server(PORTS.demo, { CONTEXT_AUTOPSY_DB: DECOY_DB }),
    server(PORTS.localMissing, local(MISSING_DB)),
    server(PORTS.unsupported, { CONTEXT_AUTOPSY_DEMO_DATASET: UNSUPPORTED_DATASET }),
    server(
      PORTS.localSimulated,
      local(SIMULATED_FIXTURE.db, { CONTEXT_AUTOPSY_SENTRY_TRACE_URL: SENTRY_TEMPLATE }),
    ),
    server(
      PORTS.localLive,
      local(LIVE_FIXTURE.db, { CONTEXT_AUTOPSY_SENTRY_TRACE_URL: SENTRY_TEMPLATE }),
    ),
    server(PORTS.localLiveNoTemplate, local(LIVE_FIXTURE.db)),
    // A public demo ignores local mode, a database path and a dataset override in its environment.
    server(PORTS.publicDemo, {
      CONTEXT_AUTOPSY_PUBLIC_DEMO: "1",
      CONTEXT_AUTOPSY_MODE: "local",
      CONTEXT_AUTOPSY_DB: PUBLIC_DECOY_DB,
      CONTEXT_AUTOPSY_DEMO_DATASET: UNSUPPORTED_DATASET,
    }),
  ],
});
