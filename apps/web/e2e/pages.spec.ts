import { expect, test } from "@playwright/test";
import { pp, rateText } from "../src/lib/format";
import { byTitle, dataset, expectNothingPrivate, flagship } from "./fixtures";

const total = dataset.investigations.length;
const diagnostic = byTitle("Diagnostic replay of a passing run");

test.describe("the investigation list", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/investigations", { waitUntil: "networkidle" });
  });

  test("opens with a direct, self-contained path to the featured case", async ({ page }) => {
    const featured = page.getByTestId("featured-case");
    await expect(featured).toBeVisible();
    await expect(featured).toBeInViewport();
    await expect(featured).toContainText("Start here · Featured investigation");
    await expect(featured.getByRole("heading", { name: flagship.title })).toBeVisible();
    await expect(featured).toContainText("Source: Verified failure");
    await expect(featured).toContainText("Replays: Conflicting evidence");
    await expect(featured).toContainText("Simulated");

    const conflict = flagship.context.conflicts[0];
    if (conflict === undefined) throw new Error("The flagship has no recorded conflict");
    for (const id of [conflict.a, conflict.b, ...conflict.identifiersA, ...conflict.identifiersB])
      await expect(featured).toContainText(id);

    const basis = flagship.observedChange?.basis ?? "semantic";
    for (const c of flagship.replay.conditions.slice(0, 2)) {
      const effect = basis === "semantic" ? c.semanticEffect : c.operationalEffect;
      await expect(featured).toContainText(pp(effect?.effectPp));
      const total = basis === "semantic" ? c.semantic.total : c.operational.total;
      await expect(featured).toContainText(`n = ${total}`);
    }
    await expect(featured).toContainText(
      `${flagship.replayCount} of ${flagship.plannedRuns} planned runs attempted`,
    );
    await expect(featured).toContainText("evidence, not proof of cause");
    await expect(featured).not.toContainText(/\bcaused\b/i);

    const browse = featured.getByRole("link", { name: `Browse all ${total} investigations` });
    await expect(browse).toHaveAttribute("href", "#all");
    await expect(page.getByRole("heading", { name: "All investigations" })).toBeVisible();
    await featured.getByRole("link", { name: /Open the investigation/ }).click();
    await expect(page).toHaveURL(new RegExp(`/investigations/${flagship.id}$`));
  });

  test("lists every investigation and filters by verdict and search", async ({ page }) => {
    const count = page.getByTestId("result-count");
    await expect(count).toHaveText(`${total} of ${total} investigations`);

    const passes = dataset.investigations.filter((i) => i.sourceVerdict === "PASS").length;
    await page.getByRole("button", { name: /^Verified pass/ }).click();
    await expect(count).toHaveText(`${passes} of ${total} investigations`);
    await expect(
      page.getByRole("link", { name: diagnostic.title }).filter({ visible: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Clear filters" }).first().click();
    await page.getByPlaceholder("Search title, scenario or ID").fill("no-such-investigation");
    await expect(page.getByText("No investigation matches")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).first().click();
    await expect(count).toHaveText(`${total} of ${total} investigations`);
  });

  test("opens an investigation from its row", async ({ page }) => {
    await page.getByRole("link", { name: diagnostic.title }).filter({ visible: true }).click();
    await expect(page).toHaveURL(new RegExp(`/investigations/${diagnostic.id}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(diagnostic.title);
    await expect(page.getByTestId("case-summary")).toContainText("diagnostic");
    await expectNothingPrivate(page);
  });
});

test.describe("the benchmark page", () => {
  test("shows the committed SIMULATED results with every numerator and denominator", async ({
    page,
  }) => {
    const bench = dataset.benchmark;
    if (bench === null) throw new Error("The demo dataset has no benchmark");
    await page.goto("/benchmarks");
    await expect(page.getByText("Simulated results")).toBeVisible();
    await expect(page.getByText(bench.label, { exact: true }).first()).toBeVisible();
    await expect(page.locator("main")).toContainText(
      `${bench.executions.attempted} of ${bench.executions.planned} executions`,
    );
    for (const row of bench.conditions)
      for (const r of [row.faultyPass, row.controlPass, row.plantedRemoved])
        await expect(page.locator("main")).toContainText(rateText(r));
    await expectNothingPrivate(page);
  });
});

test.describe("the guard analysis page", () => {
  test("shows each guard's decision for every investigation that has guard runs", async ({
    page,
  }) => {
    const guarded = dataset.investigations.filter((i) => i.guardRuns.length > 0);
    await page.goto("/guards");
    for (const inv of guarded)
      await expect(page.getByRole("heading", { name: inv.title })).toBeVisible();
    await expect(page.getByText("Excluded", { exact: true }).first()).toBeVisible();
    await expectNothingPrivate(page);
  });
});
