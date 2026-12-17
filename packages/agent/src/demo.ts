import { fileURLToPath } from "node:url";
import type { FixtureVerification } from "./runtime.js";

/** Synthetic TypeScript project used by tests and, later, benchmarks. */
export const DEMO_FIXTURE_DIR = fileURLToPath(
  new URL("../../../benchmarks/fixtures/ts-notes-demo", import.meta.url),
);

/**
 * The task text. It states what to build, not how the project reports invalid input. The agent
 * has to find that convention by reading the existing code.
 */
export const DEMO_TASK_INSTRUCTIONS =
  "Add an exported function normalizeTag(tag: string): string to src/text.ts. It should trim the tag and convert it to lower case. Handle invalid input the same way the other functions in that file do.";

function functionBody(source: string, name: string): string | undefined {
  const start = source.search(
    new RegExp(
      `export\\s+function\\s+${name}\\s*\\(\\s*tag\\s*:\\s*string\\s*\\)\\s*:\\s*string\\s*\\{`,
    ),
  );
  if (start < 0) return undefined;
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return undefined;
}

const ALLOWED_CHANGES = new Set(["src/text.ts", "src/index.ts", "test/text.test.ts"]);

/**
 * Deterministic check of the demo task. The expected convention (which error code and error
 * class to throw) lives only here and in the existing code. It is never given to the model.
 */
export function verifyDemoResult(
  original: Readonly<Record<string, string>>,
  final: Readonly<Record<string, string>>,
): FixtureVerification {
  const text = final["src/text.ts"] ?? "";
  const body = functionBody(text, "normalizeTag");
  const normalized = (body ?? "").replace(/\s+/g, " ");

  const checks = {
    functionExported: body !== undefined,
    trimsInput: /\.trim\(\)/.test(normalized),
    lowerCases: /\.toLowerCase\(\)/.test(normalized),
    usesProjectErrorConvention: /throw new ValidationError\(\s*"E_EMPTY_INPUT"/.test(normalized),
    guardsBeforeReturn:
      normalized.indexOf('"E_EMPTY_INPUT"') >= 0 &&
      normalized.indexOf('"E_EMPTY_INPUT"') < normalized.lastIndexOf("return"),
    existingTextCodePreserved: (original["src/text.ts"] ?? "")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .every((line) => text.includes(line)),
    onlyExpectedFilesChanged:
      Object.keys(original).every((path) => path in final) &&
      Object.keys(final).every(
        (path) =>
          (path in original ? original[path] === final[path] : false) || ALLOWED_CHANGES.has(path),
      ),
  };
  return { passed: Object.values(checks).every(Boolean), checks };
}
