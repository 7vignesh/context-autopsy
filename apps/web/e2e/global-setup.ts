import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_DATA, LIVE_FIXTURE, SIMULATED_FIXTURE } from "./env";

export default function globalSetup(): void {
  mkdirSync(E2E_DATA, { recursive: true });
  writeFileSync(
    join(E2E_DATA, "unsupported-dataset.json"),
    JSON.stringify({ schemaVersion: 99, kind: "context-autopsy-dashboard-dataset" }),
    "utf8",
  );
  // The screenshot run only reads demo data and does not need the local fixtures.
  if (process.env["CAPTURE_SCREENSHOTS"] === "1") return;
  for (const file of [SIMULATED_FIXTURE.db, LIVE_FIXTURE.db])
    if (!existsSync(file))
      throw new Error(`The local fixture ${file} is missing. Run "pnpm fixture:web" first.`);
}
