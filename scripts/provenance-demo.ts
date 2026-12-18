import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
/**
 * Offline plumbing demonstration for P3. It uses a mock model and seeded synthetic memories.
 * It shows retrieval, ranking, assembly, delivery, persisted provenance and reconstruction.
 * It is not a benchmark and says nothing about how context affects model behavior.
 */
import { reconstructContext } from "@context-autopsy/context";
import type { AssemblySnapshot } from "@context-autopsy/context";
import {
  DEMO_FIXTURE_DIR,
  DEMO_TASK_INSTRUCTIONS,
  runAgentTask,
  scriptedModel,
} from "@context-autopsy/agent";
import type { AgentExecutionResult } from "@context-autopsy/agent";
import {
  ContextRepository,
  Db,
  SqliteContextProvider,
  SqliteProvenanceStore,
} from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import { initTelemetry } from "@context-autopsy/telemetry";
import { verify } from "@context-autopsy/verifier";
import type { VerificationSpec } from "@context-autopsy/verifier";

export const DEMO_PROJECT = "notes-demo";

/** Deterministic check for the demo task. It reads the final files and never runs them. */
export const DEMO_SPEC: VerificationSpec = {
  version: 1,
  checks: [
    {
      id: "preserved",
      type: "preserved",
      allowedChanges: ["src/text.ts", "src/index.ts", "test/text.test.ts"],
    },
    { id: "parses", type: "parses", paths: ["src/text.ts"] },
    {
      id: "normalize-tag",
      type: "ts_function",
      file: "src/text.ts",
      name: "normalizeTag",
      paramCount: 1,
      paramTypes: ["string"],
      returnType: "string",
      body: [
        { kind: "calls", callees: ["trim"] },
        { kind: "calls", callees: ["toLowerCase"] },
        { kind: "throws", className: "ValidationError", codePattern: "^E_EMPTY_INPUT$" },
      ],
    },
  ],
};

const SLUGIFY_SIGNATURE = "export function slugify(input: string): string {";
const PATCH = {
  path: "src/text.ts",
  edits: [
    {
      oldText: SLUGIFY_SIGNATURE,
      newText: `export function normalizeTag(tag: string): string {
  if (tag.trim().length === 0) {
    throw new ValidationError("E_EMPTY_INPUT", "input must not be empty");
  }
  return tag.trim().toLowerCase();
}

${SLUGIFY_SIGNATURE}`,
    },
  ],
};

export interface DemoReport {
  readonly db: Db;
  readonly store: SqliteProvenanceStore;
  readonly repository: ContextRepository;
  readonly result: AgentExecutionResult;
  readonly snapshot: AssemblySnapshot;
  readonly ranking: {
    itemId: string;
    rank: number;
    score: number;
    matchedTerms: readonly string[];
  }[];
  readonly firstRequestPrompt: unknown;
  /** Context text parts the model actually received, in order. */
  readonly receivedContextTexts: string[];
  /** True when the context rebuilt from the stored snapshot equals what the model received. */
  readonly reconstructionMatches: boolean;
  readonly itemsAfterChanges: { edited: boolean; deleted: boolean; purged: boolean };
}

export async function runProvenanceDemo(
  options: { databasePath?: string; telemetry?: Telemetry } = {},
): Promise<DemoReport> {
  const telemetry =
    options.telemetry ??
    initTelemetry({ enabled: false, tracesSampleRate: 1, environment: "demo", release: "demo" });
  const db = Db.open({ path: options.databasePath ?? ":memory:" });
  const repository = new ContextRepository(db);
  const store = new SqliteProvenanceStore(db);
  const provider = new SqliteContextProvider({ repository });

  const t0 = new Date("2026-01-01T00:00:00.000Z");
  repository.createItem(
    {
      itemId: "tags-doc",
      content:
        "Tags in the notes app are normalized to lower case before they are stored. Tag helpers live in src/text.ts and are exported through src/index.ts.",
      sourceType: "documentation",
      sourceRef: "docs/tags.md",
      project: DEMO_PROJECT,
      tags: ["tags", "text"],
    },
    t0,
  );
  repository.createItem(
    {
      itemId: "release-calendar",
      content:
        "Releases ship on the first Tuesday of each month. The release calendar lives in the team wiki.",
      sourceType: "memory",
      sourceRef: "memory/releases",
      project: DEMO_PROJECT,
    },
    t0,
  );
  repository.createItem(
    {
      itemId: "tags-old",
      content: "Tags keep the casing the user typed. Tag helpers live in src/tags.ts.",
      sourceType: "memory",
      sourceRef: "memory/tags-old",
      project: DEMO_PROJECT,
      tags: ["tags"],
    },
    t0,
  );
  // The old memory is replaced by adding a revision that records its successor. Revision 1 is kept.
  repository.addRevision(
    "tags-old",
    {
      content: "Tags keep the casing the user typed. Tag helpers live in src/tags.ts.",
      sourceType: "memory",
      sourceRef: "memory/tags-old",
      project: DEMO_PROJECT,
      tags: ["tags"],
      supersededBy: "tags-doc",
    },
    new Date("2026-01-02T00:00:00.000Z"),
  );

  const originalFiles = readFixtureFiles();
  const model = scriptedModel([
    {
      toolCall: { name: "read_file", input: { path: "src/text.ts" } },
      usage: { input: 120, output: 12 },
    },
    { toolCall: { name: "apply_patch", input: PATCH }, usage: { input: 340, output: 90 } },
    { text: "Added normalizeTag.", usage: { input: 420, output: 10 } },
  ]);

  const result = await runAgentTask({
    task: { instructions: DEMO_TASK_INSTRUCTIONS, fixtureDir: DEMO_FIXTURE_DIR },
    model,
    provider: "mock.provider",
    modelName: "mock-model",
    telemetry,
    context: { provider, project: DEMO_PROJECT, topK: 5 },
    provenance: store,
    verify: (files) => {
      const verdict = verify(DEMO_SPEC, originalFiles, files);
      return {
        passed: verdict.result === "PASS",
        checks: Object.fromEntries(verdict.checks.map((c) => [c.id, c.outcome === "pass"])),
      };
    },
  });
  if (result.context === undefined) throw new Error("Demo run produced no context summary");

  const snapshot = store.getSnapshot(result.context.snapshotId);
  if (snapshot === undefined) throw new Error("Snapshot was not persisted");
  const retrieval = store.getRetrieval(result.context.retrievalId ?? "");
  const stored = JSON.parse(String(retrieval?.["candidates_json"])) as {
    itemId: string;
    rank: number;
    score: number;
    matchedTerms: string[];
  }[];

  // What the model really received, taken from the mock provider's own record of its calls.
  const prompt = model.doGenerateCalls[0]?.prompt;
  const receivedContextTexts: string[] = [];
  for (const message of (prompt ?? []) as { role: string; content: unknown }[]) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    for (const part of message.content as { type: string; text: string }[]) {
      if (part.type === "text" && part.text.includes('"format":"context-autopsy/context/1"')) {
        receivedContextTexts.push(part.text);
      }
    }
  }

  // Change the memories after the run: edit one, hide one, permanently remove one.
  repository.addRevision(
    "tags-doc",
    {
      content: "Tags are stored exactly as typed. This replaces the earlier normalization rule.",
      sourceType: "documentation",
      sourceRef: "docs/tags.md",
      project: DEMO_PROJECT,
      tags: ["tags", "text"],
    },
    new Date("2026-02-01T00:00:00.000Z"),
  );
  const deleted = repository.deleteItem("release-calendar");
  const purged = repository.purgeItem("tags-old");

  const rebuilt = reconstructContext(snapshot);
  const rebuiltText = assembleContextForCompare(snapshot);
  return {
    db,
    store,
    repository,
    result,
    snapshot,
    ranking: stored,
    firstRequestPrompt: prompt,
    receivedContextTexts,
    reconstructionMatches:
      rebuilt.length === snapshot.included.length &&
      receivedContextTexts.length === 1 &&
      receivedContextTexts[0] === rebuiltText,
    itemsAfterChanges: {
      edited: repository.getLatest("tags-doc")?.revisionNumber === 2,
      deleted,
      purged,
    },
  };
}

/** The exact payload text of a snapshot, after verifying it can be rebuilt from its own records. */
function assembleContextForCompare(snapshot: AssemblySnapshot): string {
  reconstructContext(snapshot); // Throws if the snapshot is inconsistent.
  return snapshot.payload ?? "";
}

function readFixtureFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = `${prefix}${entry.name}`;
      if (entry.isDirectory()) walk(join(dir, entry.name), `${rel}/`);
      else out[rel] = readFileSync(join(dir, entry.name), "utf8");
    }
  };
  walk(DEMO_FIXTURE_DIR, "");
  return out;
}
