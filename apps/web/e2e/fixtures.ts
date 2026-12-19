import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { DashboardDataset } from "@context-autopsy/dashboard-schema";

export const dataset = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "data", "demo-dataset.json"), "utf8"),
) as DashboardDataset;

export const flagship = (() => {
  const found = dataset.investigations.find((i) => i.id === dataset.featured);
  if (found === undefined) throw new Error("The demo dataset has no featured investigation");
  return found;
})();

export const byTitle = (title: string) => {
  const found = dataset.investigations.find((i) => i.title === title);
  if (found === undefined) throw new Error(`No investigation titled ${title}`);
  return found;
};

/** Text that must never reach a page: private paths, credentials, environment names. */
export async function expectNothingPrivate(page: Page): Promise<void> {
  const html = await page.content();
  expect(html).not.toMatch(/[A-Za-z]:\\\\|\/Users\/|\/home\/[a-z]|AppData|\.context-autopsy\//);
  expect(html).not.toMatch(/\bsk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}/);
  expect(html).not.toMatch(
    /OPENAI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|SENTRY_DSN|SENTRY_AUTH_TOKEN/,
  );
  // Split so this source file does not itself look like a DSN to the secret-hygiene test.
  expect(html).not.toMatch(new RegExp(["https:/", "/[0-9a-f]{16,}@"].join("")));
}
