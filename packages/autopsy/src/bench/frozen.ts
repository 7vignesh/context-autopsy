import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lab/scenario.js";
import {
  BenchConfigError,
  FROZEN_CONFIG_PATH,
  buildOfflineConfig,
  fingerprintOf,
} from "./config.js";
import type { BenchConfig, FrozenFile } from "./config.js";

/**
 * Checks a frozen file against what the current scenario files, guard code and constants produce.
 * A stale file means something the benchmark depends on changed after the freeze: run
 * `pnpm bench:freeze` and review the change.
 */
export function verifyFrozen(parsed: FrozenFile, root: string): BenchConfig {
  if (fingerprintOf(parsed.config) !== parsed.fingerprint)
    throw new BenchConfigError(
      "The frozen configuration was edited: its fingerprint does not match.",
    );
  const current = buildOfflineConfig(root, parsed.config.kind);
  if (canonicalJson(current) !== canonicalJson(parsed.config))
    throw new BenchConfigError(
      "The frozen configuration is out of date: a scenario, fixture, guard policy or declared constant changed after it was frozen. Review the change, then run pnpm bench:freeze.",
    );
  return parsed.config;
}

/** Reads the committed, frozen configuration and refuses to continue unless it is current. */
export function loadFrozenConfig(root: string): BenchConfig {
  const file = join(root, ...FROZEN_CONFIG_PATH);
  let parsed: FrozenFile;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as FrozenFile;
  } catch {
    throw new BenchConfigError(
      `The frozen configuration ${FROZEN_CONFIG_PATH.join("/")} is missing or not valid JSON. Run pnpm bench:freeze.`,
    );
  }
  return verifyFrozen(parsed, root);
}
