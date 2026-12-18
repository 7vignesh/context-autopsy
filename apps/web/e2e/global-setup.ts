import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_DATA } from "./env";

export default function globalSetup(): void {
  mkdirSync(E2E_DATA, { recursive: true });
  writeFileSync(
    join(E2E_DATA, "unsupported-dataset.json"),
    JSON.stringify({ schemaVersion: 99, kind: "context-autopsy-dashboard-dataset" }),
    "utf8",
  );
}
