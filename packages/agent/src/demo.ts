import { fileURLToPath } from "node:url";

/** Synthetic TypeScript project used by tests and demonstrations. */
export const DEMO_FIXTURE_DIR = fileURLToPath(
  new URL("../../../benchmarks/fixtures/ts-notes-demo", import.meta.url),
);

/**
 * The task text. It states what to build, not how the project reports invalid input. The agent
 * has to find that convention by reading the existing code.
 */
export const DEMO_TASK_INSTRUCTIONS =
  "Add an exported function normalizeTag(tag: string): string to src/text.ts. It should trim the tag and convert it to lower case. Handle invalid input the same way the other functions in that file do.";
