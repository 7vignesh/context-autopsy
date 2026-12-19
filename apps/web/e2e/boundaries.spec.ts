import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { DECOY_DB, PORTS, PUBLIC_DECOY_DB, SIMULATED_FIXTURE, urlFor } from "./env";
import { flagship } from "./fixtures";

test.describe("public demo deployment configuration", () => {
  test("serves only the committed SIMULATED dataset even with local mode set in the environment", async ({
    page,
  }) => {
    expect(existsSync(PUBLIC_DECOY_DB)).toBe(false);
    // The server has CONTEXT_AUTOPSY_MODE=local, a database path and an invalid dataset override.
    // CONTEXT_AUTOPSY_PUBLIC_DEMO=1 must win over all of them.
    await page.goto(urlFor(PORTS.publicDemo, "/investigations"), { waitUntil: "networkidle" });
    const header = page.locator("body > header");
    await expect(header).toContainText(/Demo data\s*·\s*SIMULATED/);
    await expect(page.getByTestId("featured-case")).toContainText(flagship.title);
    await expect(page.locator("main")).not.toContainText("version 99");
    await expect(page.locator("main")).not.toContainText("Local database");

    await page.goto(urlFor(PORTS.publicDemo, `/investigations/${flagship.id}`), {
      waitUntil: "networkidle",
    });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(flagship.title);
    await page.goto(urlFor(PORTS.publicDemo, "/benchmarks"), { waitUntil: "networkidle" });
    await expect(page.locator("main")).toContainText("SIMULATED");
    await expect(page.locator("main")).not.toContainText("No benchmark results");
    await page.goto(urlFor(PORTS.publicDemo, "/guards"), { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Guard analysis" })).toBeVisible();

    expect(existsSync(PUBLIC_DECOY_DB)).toBe(false);
    expect(existsSync(`${PUBLIC_DECOY_DB}-wal`)).toBe(false);
    expect(existsSync(DECOY_DB)).toBe(false);
  });
});

test.describe("demo mode boundaries", () => {
  test("needs no database and never opens the database path present in its environment", async ({
    page,
  }) => {
    expect(existsSync(DECOY_DB)).toBe(false);
    const query = encodeURIComponent(DECOY_DB);
    await page.goto(`/investigations?db=${query}&CONTEXT_AUTOPSY_DB=${query}&mode=local`, {
      waitUntil: "networkidle",
    });
    const header = page.locator("body > header");
    await expect(header).toContainText(/Demo data\s*·\s*SIMULATED/);
    await expect(page.getByTestId("featured-case")).toContainText(flagship.title);
    await expect(page.locator("html")).not.toContainText(DECOY_DB);
    await page.goto("/investigations", { waitUntil: "networkidle" });
    await expect(page.getByTestId("result-count")).toContainText("investigations");
    expect(existsSync(DECOY_DB)).toBe(false);
    expect(existsSync(`${DECOY_DB}-wal`)).toBe(false);
  });
});

test.describe("client bundles", () => {
  test("ship no database path, dataset content, database driver or credential shape", () => {
    const root = join(import.meta.dirname, "..", ".next", "static");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith(".js")) files.push(path);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(0);
    const text = files.map((f) => readFileSync(f, "utf8")).join("\n");

    const canaries = [
      "ORDER_REFUNDED",
      "order.refunded",
      "mem-u02@1",
      "order_refunded",
      "logOrderRefunded",
      "Audit event names",
      "Contradictory audit events",
      "demo-dataset",
      "local-simulated.db",
      "local-live.db",
      "must-not-be-opened.db",
      "does-not-exist.db",
      "sentry.example.test",
      "CONTEXT_AUTOPSY_DB",
      "CONTEXT_AUTOPSY_MODE",
      "CONTEXT_AUTOPSY_SENTRY_TRACE_URL",
      "node:sqlite",
      "DatabaseSync",
      ".context-autopsy",
      "apps/web/data",
    ];
    for (const canary of canaries)
      expect(text.includes(canary), `client bundles contain ${canary}`).toBe(false);

    for (const pattern of [
      /[A-Za-z]:\\(?!\\)/,
      /\/Users\/|\/home\/[a-z]/,
      /AppData/,
      /https:\/\/[0-9a-f]{16,}@/i,
      /\bsk-[A-Za-z0-9_-]{20,}/,
      /\bAIza[0-9A-Za-z_-]{35}\b/,
      /OPENAI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|SENTRY_DSN|SENTRY_AUTH_TOKEN/,
    ])
      expect(pattern.test(text), `client bundles match ${String(pattern)}`).toBe(false);
  });

  test("the shipped demonstration dataset contains only this SYNTHETIC data", () => {
    const path = join(import.meta.dirname, "..", "data", "demo-dataset.json");
    const text = readFileSync(path, "utf8");
    expect(text).not.toMatch(/[A-Za-z]:\\(?!\\)|AppData|\.context-autopsy/);
    expect(text).not.toContain("local-simulated");
    expect(text).not.toContain("sentry.example.test");
    expect(text).not.toMatch(/https:\/\/[0-9a-f]{16,}@/i);
    expect(SIMULATED_FIXTURE.db).not.toBe(path);
  });
});
