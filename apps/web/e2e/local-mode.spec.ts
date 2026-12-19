import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { DECOY_DB, LIVE_FIXTURE, PORTS, SENTRY_TEMPLATE, SIMULATED_FIXTURE, urlFor } from "./env";
import { expectNothingPrivate } from "./fixtures";

interface FixtureManifest {
  kind: "simulated" | "live";
  database: string;
  databaseSha256: string;
  investigationId: string;
  title: string;
  scenarioId: string;
  evidenceMode: "simulated" | "live" | "mixed";
  evidenceClass: string | null;
  sourceVerdict: "PASS" | "FAIL" | "INCONCLUSIVE";
  state: string;
  diagnostic: boolean;
  comparable: boolean;
  replayCount: number;
  plannedRuns: number;
  provider: string;
  model: string;
  traceId: string | null;
  checksFailed: number;
  checksPassed: number;
  checksErrored: number;
  revisionIds: string[];
  conditions: {
    conditionId: string;
    type: string;
    targetRevisionId: string | null;
    semantic: { successes: number; total: number; rate: number | null };
    evidence: string | null;
  }[];
}

const manifest = (file: string): FixtureManifest =>
  JSON.parse(readFileSync(file, "utf8")) as FixtureManifest;
const simulated = manifest(SIMULATED_FIXTURE.manifest);
const live = manifest(LIVE_FIXTURE.manifest);

const digest = (file: string): string =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/** A read-only open must leave the database byte-identical and create no journal or WAL side file. */
function snapshot(file: string): { hash: string; sidecars: string[] } {
  return {
    hash: digest(file),
    sidecars: [`${file}-wal`, `${file}-shm`, `${file}-journal`].filter((f) => existsSync(f)),
  };
}

function expectUnchanged(file: string, before: { hash: string; sidecars: string[] }): void {
  expect(digest(file)).toBe(before.hash);
  expect([`${file}-wal`, `${file}-shm`, `${file}-journal`].filter((f) => existsSync(f))).toEqual(
    before.sidecars,
  );
}

async function openTechnicalDetails(page: Page): Promise<void> {
  const details = page.getByTestId("technical-details");
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open)))
    await details.locator("summary").click();
  await expect(details).toBeVisible();
}

test.describe("local mode with a synthetic fixture database", () => {
  test("a SIMULATED investigation renders its recorded details and is never linked to Sentry", async ({
    page,
  }) => {
    const before = snapshot(SIMULATED_FIXTURE.db);
    await page.goto(urlFor(PORTS.localSimulated, "/investigations"), { waitUntil: "networkidle" });
    const header = page.locator("body > header");
    await expect(header).toContainText(/Local database\s*·\s*read-only/);
    await expect(header).not.toContainText("SIMULATED");

    const featured = page.getByTestId("featured-case");
    await expect(featured).toBeVisible();
    await expect(featured).toContainText(simulated.title);
    await expect(featured).toContainText("Source: Verified failure");
    await expect(featured).toContainText("Simulated");
    await expect(featured).not.toContainText("Diagnostic");
    await featured.getByRole("link", { name: /Open the investigation/ }).click();

    await expect(page).toHaveURL(new RegExp(`/investigations/${simulated.investigationId}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(simulated.title);
    const caseHeader = page.locator("article > header");
    await expect(caseHeader).toContainText("Source: Verified failure");
    await expect(caseHeader).toContainText("Simulated");
    await expect(caseHeader).not.toContainText("Live");

    const checks = simulated.checksFailed + simulated.checksPassed + simulated.checksErrored;
    const summary = page.getByTestId("case-summary");
    await expect(summary).toContainText(
      `${simulated.checksFailed} of ${checks} verifier checks failed`,
    );
    await expect(summary).toContainText(
      `${simulated.replayCount} of ${simulated.plannedRuns} planned runs attempted`,
    );

    const items = page.getByRole("list", { name: "Delivered context items" });
    for (const revision of simulated.revisionIds) await expect(items).toContainText(revision);

    const condition = simulated.conditions[0];
    if (condition === undefined) throw new Error("The fixture has no condition");
    await page.getByTestId(`condition-${condition.conditionId}`).click();
    const drawer = page.getByTestId("evidence-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText(
      `${condition.semantic.successes}/${condition.semantic.total}`,
    );
    await expect(drawer).toContainText("Simulated runs: tokens and latency were produced");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    await openTechnicalDetails(page);
    const technical = page.getByTestId("technical-details");
    await expect(technical).toContainText("No trace ID was recorded.");
    await expect(technical).toContainText(
      "A simulated run sends no trace, so there is nothing to open.",
    );
    await expect(technical).not.toContainText("A trace link was built");
    await expect(page.locator('a[href*="sentry"]')).toHaveCount(0);
    await expect(technical).toContainText(simulated.provider);
    await expectNothingPrivate(page);
    expectUnchanged(SIMULATED_FIXTURE.db, before);
  });

  test("benchmark and guard pages state honestly what a local database does not hold", async ({
    page,
  }) => {
    const before = snapshot(SIMULATED_FIXTURE.db);
    await page.goto(urlFor(PORTS.localSimulated, "/benchmarks"), { waitUntil: "networkidle" });
    await expect(page.getByText("No benchmark results in this data")).toBeVisible();
    await expect(page.locator("main")).not.toContainText("SIMULATED");
    await page.goto(urlFor(PORTS.localSimulated, "/guards"), { waitUntil: "networkidle" });
    await expect(page.getByText("No guard runs recorded")).toBeVisible();
    expectUnchanged(SIMULATED_FIXTURE.db, before);
  });

  test("a LIVE investigation carries a trace link built from stored evidence and configuration", async ({
    page,
  }) => {
    const before = snapshot(LIVE_FIXTURE.db);
    if (live.traceId === null) throw new Error("The live fixture has no trace ID");
    await page.goto(urlFor(PORTS.localLive, "/investigations"), { waitUntil: "networkidle" });
    const featured = page.getByTestId("featured-case");
    await expect(featured).toContainText(live.title);
    await expect(featured).toContainText("Live");
    await expect(featured).not.toContainText("Simulated");
    await featured.getByRole("link", { name: /Open the investigation/ }).click();

    await expect(page).toHaveURL(new RegExp(`/investigations/${live.investigationId}$`));
    await expect(page.locator("article > header")).toContainText("Live");
    await expect(page.locator("article > header")).not.toContainText("Simulated");

    const condition = live.conditions[0];
    if (condition === undefined) throw new Error("The live fixture has no condition");
    await page.getByTestId(`condition-${condition.conditionId}`).click();
    const drawer = page.getByTestId("evidence-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer).not.toContainText("Simulated runs");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    await openTechnicalDetails(page);
    const technical = page.getByTestId("technical-details");
    await expect(technical).toContainText(live.traceId);
    await expect(technical).toContainText("A trace link was built from the configured trace URL.");
    const link = page.getByRole("link", { name: "Open in Sentry" });
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute("href", SENTRY_TEMPLATE.replace("{traceId}", live.traceId));
    await expect(link).toHaveAttribute("rel", "noreferrer noopener");
    await expect(link).toHaveAttribute("target", "_blank");
    await expectNothingPrivate(page);
    expectUnchanged(LIVE_FIXTURE.db, before);
  });

  test("a live trace gets no link when no trace URL is configured", async ({ page }) => {
    if (live.traceId === null) throw new Error("The live fixture has no trace ID");
    await page.goto(urlFor(PORTS.localLiveNoTemplate, `/investigations/${live.investigationId}`), {
      waitUntil: "networkidle",
    });
    await openTechnicalDetails(page);
    const technical = page.getByTestId("technical-details");
    await expect(technical).toContainText(live.traceId);
    await expect(technical).toContainText("No trace URL is configured, so no link is shown.");
    await expect(page.getByRole("link", { name: "Open in Sentry" })).toHaveCount(0);
    await expect(page.locator('a[href*="sentry"]')).toHaveCount(0);
  });

  test("the database comes only from the server environment, never from a request", async ({
    page,
  }) => {
    const beforeSim = snapshot(SIMULATED_FIXTURE.db);
    const beforeLive = snapshot(LIVE_FIXTURE.db);
    const query = encodeURIComponent(LIVE_FIXTURE.db);
    await page.goto(
      urlFor(
        PORTS.localSimulated,
        `/investigations?db=${query}&CONTEXT_AUTOPSY_DB=${query}&mode=local`,
      ),
      { waitUntil: "networkidle" },
    );
    await expect(page.getByTestId("featured-case")).toContainText(simulated.title);
    await expect(page.getByTestId("featured-case")).not.toContainText(live.title);

    // An investigation that exists only in the other database is not reachable here.
    await page.goto(urlFor(PORTS.localSimulated, `/investigations/${live.investigationId}`));
    await expect(page.getByText("Page not found")).toBeVisible();
    await page.goto(urlFor(PORTS.localSimulated, "/investigations/..%2F..%2Fetc%2Fpasswd"));
    await expect(page.getByText("Page not found")).toBeVisible();

    expectUnchanged(SIMULATED_FIXTURE.db, beforeSim);
    expectUnchanged(LIVE_FIXTURE.db, beforeLive);
    expect(existsSync(DECOY_DB)).toBe(false);
  });
});
