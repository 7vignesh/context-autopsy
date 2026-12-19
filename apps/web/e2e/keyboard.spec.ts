import { expect, test } from "@playwright/test";
import { flagship } from "./fixtures";

test.describe("keyboard navigation and focus", () => {
  test("the skip link becomes visible on focus and moves to the main content", async ({ page }) => {
    await page.goto("/investigations", { waitUntil: "networkidle" });
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return null;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        text: el.textContent?.trim() ?? "",
        visible: rect.width > 0 && rect.height > 0,
        outline: `${style.outlineStyle} ${style.outlineWidth}`,
      };
    });
    expect(focused).toEqual({ text: "Skip to content", visible: true, outline: "solid 2px" });
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
  });

  test("the first-time path to the featured case can be followed with the keyboard alone", async ({
    page,
  }) => {
    await page.goto("/investigations", { waitUntil: "networkidle" });
    let reached = false;
    for (let i = 0; i < 40 && !reached; i += 1) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement;
        if (!(el instanceof HTMLElement)) return null;
        return {
          text: el.textContent?.replace(/\s+/g, " ").trim() ?? "",
          href: el.getAttribute("href") ?? "",
          outline: getComputedStyle(el).outlineStyle,
        };
      });
      if (info !== null && info.text === "Open the investigation") {
        expect(info.href).toBe(`/investigations/${flagship.id}`);
        expect(info.outline).toBe("solid");
        reached = true;
        await page.keyboard.press("Enter");
      }
    }
    expect(reached).toBe(true);
    await expect(page).toHaveURL(new RegExp(`/investigations/${flagship.id}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(flagship.title);
  });

  test("a section link lands the heading below the sticky header", async ({ page }) => {
    await page.goto(`/investigations/${flagship.id}`, { waitUntil: "networkidle" });
    const replay = page.locator('nav[aria-label="Sections"] a', { hasText: "Replay" });
    await replay.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#replay$/);
    await expect(page.locator("#replay-title")).toBeVisible();
    const header = await page
      .locator("body > header")
      .evaluate((el) => el.getBoundingClientRect().bottom);
    const title = await page
      .locator("#replay-title")
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(title).toBeGreaterThanOrEqual(header);
    expect(title - header).toBeGreaterThanOrEqual(8);
  });

  test("the evidence drawer takes focus, keeps it while tabbing, and returns it on Escape", async ({
    page,
  }) => {
    await page.goto(`/investigations/${flagship.id}`, { waitUntil: "networkidle" });
    const trigger =
      flagship.replay.conditions[0]?.conditionId === undefined
        ? null
        : page.getByTestId(`condition-${flagship.replay.conditions[0].conditionId}`);
    if (trigger === null) throw new Error("The flagship has no replay condition");
    await trigger.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByTestId("evidence-drawer");
    await expect(drawer).toBeVisible();
    const inside = () =>
      page.evaluate(() => {
        const dialog = document.querySelector('[data-testid="evidence-drawer"]');
        return dialog !== null && dialog.contains(document.activeElement);
      });
    expect(await inside()).toBe(true);
    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.press("Tab");
      expect(await inside()).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});
