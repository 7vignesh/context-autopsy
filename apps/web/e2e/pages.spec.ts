import { expect, test } from "@playwright/test";
import { rateText } from "../src/lib/format";
import { byTitle, dataset, expectNothingPrivate } from "./fixtures";

const total = dataset.investigations.length;
const diagnostic = byTitle("Diagnostic replay of a passing run");

test.describe("the investigation list", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/investigations", { waitUntil: "networkidle" });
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
