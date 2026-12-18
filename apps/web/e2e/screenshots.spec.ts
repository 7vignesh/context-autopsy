import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { flagship } from "./fixtures";

/**
 * Review screenshots, off by default. Regenerate them into docs/screenshots/p8a with:
 *   CAPTURE_SCREENSHOTS=1 pnpm --filter @context-autopsy/web exec playwright test screenshots
 */
const out = join(import.meta.dirname, "..", "..", "..", "docs", "screenshots", "p8a");
const enabled = process.env["CAPTURE_SCREENSHOTS"] === "1";

async function shoot(page: Page, name: string): Promise<void> {
  const size = String(test.info().project.use.viewport?.width ?? 0);
  await page.screenshot({ path: join(out, `${name}-${size}.png`), animations: "disabled" });
}

test.describe("review screenshots", () => {
  test.skip(!enabled, "Set CAPTURE_SCREENSHOTS=1 to capture screenshots");

  test.beforeAll(() => {
    mkdirSync(out, { recursive: true });
  });

  test("captures every page", async ({ page }) => {
    await page.goto(`/investigations/${flagship.id}`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("case-summary")).toBeInViewport();
    await shoot(page, "investigation-top");

    await page.goto("/investigations", { waitUntil: "networkidle" });
    await shoot(page, "investigations-list");

    await page.goto("/benchmarks", { waitUntil: "networkidle" });
    await shoot(page, "benchmarks");

    await page.goto("/guards", { waitUntil: "networkidle" });
    await shoot(page, "guard-analysis");

    await page.goto(`/investigations/${flagship.id}`, { waitUntil: "networkidle" });
    await page.locator("#replay").scrollIntoViewIfNeeded();
    await page.getByTestId("condition-remove-mem-u02").click();
    await expect(page.getByTestId("evidence-drawer")).toBeVisible();
    await page.waitForTimeout(400);
    await shoot(page, "replay-evidence");
  });
});
