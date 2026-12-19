import { expect, test } from "@playwright/test";
import { pp } from "../src/lib/format";
import { dataset, expectNothingPrivate, flagship } from "./fixtures";

test.describe("the featured investigation", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(new RegExp(`/investigations/${flagship.id}$`));
  });

  test("states what failed, what was suspected and what the replays observed at the top", async ({
    page,
  }) => {
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(flagship.title);
    await expect(page.locator("body > header")).toContainText(/Demo data\s*·\s*SIMULATED/);

    const summary = page.getByTestId("case-summary");
    await expect(summary).toBeInViewport();
    const f = flagship.failure;
    const checks = f.checksPassed + f.checksFailed + f.checksErrored;
    await expect(summary).toContainText(`${f.checksFailed} of ${checks} verifier checks failed`);

    const suspects = flagship.context.items
      .filter((i) => i.suspicion !== null)
      .sort((a, b) => (a.suspicion?.rank ?? 0) - (b.suspicion?.rank ?? 0))
      .slice(0, 2);
    for (const s of suspects) await expect(summary).toContainText(s.revisionId);

    await expect(summary).toContainText(
      `${flagship.replayCount} of ${flagship.plannedRuns} planned runs attempted`,
    );
    for (const c of flagship.replay.conditions.slice(0, 4))
      await expect(summary).toContainText(pp(c.semanticEffect?.effectPp));
    await expect(summary).not.toContainText(/\bcaused\b/i);
    await expectNothingPrivate(page);
  });

  test("shows the details of a selected execution stage", async ({ page }) => {
    const stage = flagship.timeline[2];
    if (stage === undefined) throw new Error("The flagship has too few stages");
    const button = page.getByRole("button", { name: new RegExp(`^${stage.label},`) });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("timeline-detail")).toContainText(stage.label);
  });

  test("compares two delivered context items and names their conflicting identifiers", async ({
    page,
  }) => {
    const conflict = flagship.context.conflicts[0];
    if (conflict === undefined) throw new Error("The flagship records no conflict");
    const summary = page.getByTestId("conflict-summary");
    await expect(summary).toBeVisible();
    for (const id of [...conflict.identifiersA, ...conflict.identifiersB])
      await expect(summary).toContainText(id);
    await expect(page.getByTestId("compare-panel")).toHaveCount(2);

    await page.locator(`label[for="compare-${conflict.b}"]`).click();
    await expect(summary).toBeHidden();
    await expect(page.getByTestId("compare-panel")).toHaveCount(1);
  });

  test("switches the pass rate basis and opens the evidence for one condition", async ({
    page,
  }) => {
    const basis = page.getByRole("group", { name: "Pass rate basis" });
    const semantic = basis.getByRole("button", { name: "Semantic" });
    await semantic.click();
    await expect(semantic).toHaveAttribute("aria-pressed", "true");

    const condition = flagship.replay.conditions[0];
    if (condition === undefined) throw new Error("The flagship has no replay condition");
    await page.getByTestId(`condition-${condition.conditionId}`).click();
    const drawer = page.getByTestId("evidence-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText(
      `${condition.semantic.successes}/${condition.semantic.total}`,
    );
    await expect(drawer).toContainText("Simulated runs: tokens and latency were produced");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  });

  test("links to no Sentry trace for simulated evidence", async ({ page }) => {
    await page.getByTestId("technical-details").locator("summary").click();
    await expect(page.getByTestId("technical-details")).toContainText(
      flagship.technical.sentry.note,
    );
    await expect(page.locator('a[href*="sentry"]')).toHaveCount(0);
    expect(dataset.investigations.every((i) => i.technical.sentry.url === null)).toBe(true);
  });
});
