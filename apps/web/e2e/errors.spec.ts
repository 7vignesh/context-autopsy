import { expect, test } from "@playwright/test";
import { PORTS, urlFor } from "./env";
import { expectNothingPrivate } from "./fixtures";

test.describe("missing and unreadable data", () => {
  test("an unknown or malformed investigation ID shows a not-found page", async ({ page }) => {
    const clientErrors: string[] = [];
    page.on("pageerror", (error) => clientErrors.push(error.message));
    await page.goto("/investigations/inv_00000000-0000-4000-a000-000000000000");
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    await page.goto("/investigations/..%2F..%2Fetc%2Fpasswd");
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    expect(clientErrors).toEqual([]);
  });

  test("local mode without a database says so and reveals no path", async ({ page }) => {
    await page.goto(urlFor(PORTS.localMissing, "/investigations"));
    await expect(page.getByText("The local database was not found.")).toBeVisible();
    await expect(page.getByText("Local database").first()).toBeVisible();
    await expect(page.locator("body")).not.toContainText("does-not-exist.db");
    await expectNothingPrivate(page);
  });

  test("a dataset with an unsupported schema version is refused with a clear message", async ({
    page,
  }) => {
    await page.goto(urlFor(PORTS.unsupported, "/investigations"));
    await expect(
      page.getByText("This data uses a schema version the dashboard does not read"),
    ).toBeVisible();
    await expect(page.locator("main")).toContainText("version 99");
    await page.goto(urlFor(PORTS.unsupported, "/benchmarks"));
    await expect(page.locator("main")).toContainText("version 99");
  });
});
