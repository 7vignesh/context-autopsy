import { expect, test } from "@playwright/test";

test.describe("narrow viewport regressions", () => {
  test("the primary navigation fits a 320px viewport without horizontal clipping", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/investigations", { waitUntil: "networkidle" });
    const nav = page.locator('nav[aria-label="Primary"]').filter({ visible: true }).first();
    const metrics = await nav.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return {
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        box: { left: box.left, right: box.right },
        items: [...el.querySelectorAll("a")].map((link) => {
          const rect = link.getBoundingClientRect();
          return {
            text: link.textContent?.trim() ?? "",
            left: rect.left,
            right: rect.right,
            width: rect.width,
          };
        }),
      };
    });
    expect(metrics.items.map((item) => item.text)).toEqual([
      "Investigations",
      "Benchmarks",
      "Guard analysis",
    ]);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
    for (const item of metrics.items) {
      expect(item.width).toBeGreaterThan(0);
      expect(item.left).toBeGreaterThanOrEqual(metrics.box.left - 1);
      expect(item.right).toBeLessThanOrEqual(metrics.box.right + 1);
    }
  });
});
