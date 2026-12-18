/**
 * Writes the frozen configuration of the offline benchmark, or checks that the committed one is
 * current. The file is generated, never edited by hand.
 *
 *   pnpm bench:freeze            write benchmarks/configs/offline-v1.1.json
 *   pnpm bench:freeze --check    fail if the committed file is not what the code produces
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FROZEN_CONFIG_PATH,
  buildOfflineConfig,
  fingerprintOf,
  frozenFileText,
} from "../packages/autopsy/src/bench/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const file = join(root, ...FROZEN_CONFIG_PATH);
const config = buildOfflineConfig(root, "full");
const text = frozenFileText(config);
if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(file, "utf8");
  } catch {
    // Missing counts as out of date.
  }
  if (current !== text) {
    console.error(
      "bench:freeze --check failed: the frozen configuration is out of date. Run pnpm bench:freeze.",
    );
    process.exit(1);
  }
  console.log(`Frozen configuration is current. Fingerprint ${fingerprintOf(config)}`);
} else {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
  console.log(`Wrote ${FROZEN_CONFIG_PATH.join("/")}. Fingerprint ${fingerprintOf(config)}`);
}
