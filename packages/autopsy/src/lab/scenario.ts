import { createHash } from "node:crypto";
import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { SYNTHETIC_NAMESPACE_PREFIX, contextItemInputSchema } from "@context-autopsy/context";
import { verificationSpecSchema } from "@context-autopsy/verifier";
import { z } from "zod";

export const SCENARIO_SCHEMA_VERSION = 1;
/** No live run may use more model requests than this, whatever the scenario says. */
export const MAX_SCENARIO_MODEL_CALLS = 6;

export const FAMILIES = ["stale", "contradictory", "cross_project", "clean_control"] as const;
export type Family = (typeof FAMILIES)[number];

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const scenarioId = z.string().regex(/^[a-z][a-z0-9-]{2,60}$/);
const syntheticNamespace = z.string().regex(/^synthetic-[a-z0-9-]{1,40}$/);

/** Words that would tell a model that an item is a planted fault. Items must not carry them. */
export const REVEALING_WORDS =
  /fault|stale|wrong|mislead|outdated|obsolete|contaminat|inject|conflict|decoy|poison|control|bad-|trap/i;

const corpusItem = contextItemInputSchema;

export const budgetsSchema = z.strictObject({
  maxModelCalls: z.number().int().min(1).max(MAX_SCENARIO_MODEL_CALLS),
  maxToolCalls: z.number().int().min(1).max(30),
  maxTotalTokens: z.number().int().min(1000).max(200_000),
  maxOutputTokens: z.number().int().min(256).max(4096),
  timeoutMs: z.number().int().min(5_000).max(300_000),
});

/** Everything the model can see, directly or through retrieval. */
const modelVisible = {
  fixture: z.strictObject({
    path: z.string().regex(/^benchmarks\/fixtures\/[a-z0-9-]{1,40}$/),
    hash: sha256,
  }),
  task: z.strictObject({ instructions: z.string().min(20).max(2000) }),
  context: z.strictObject({
    project: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
    enabledSyntheticCorpora: z.array(syntheticNamespace).max(3),
    items: z.array(corpusItem).min(1).max(40),
  }),
  retrieval: z.strictObject({
    query: z.string().min(1).max(500).optional(),
    topK: z.number().int().min(1).max(20),
    includeProjects: z.array(syntheticNamespace).max(3),
  }),
  selection: z.strictObject({
    maxItems: z.number().int().positive().optional(),
    maxPayloadChars: z.number().int().positive().optional(),
    maxItemChars: z.number().int().positive().optional(),
    supersededPolicy: z.enum(["exclude", "include"]).optional(),
    validityPolicy: z.enum(["exclude", "include"]).optional(),
    minScore: z.number().min(0).optional(),
  }),
  budgets: budgetsSchema,
};

/** Never given to the model, to retrieval, or to the agent runtime. */
const groundTruth = z.strictObject({
  /** Revisions that carry the planted fault. Empty for clean controls. */
  faultyRevisionIds: z.array(z.string().regex(/^[A-Za-z0-9._-]{1,64}@[0-9]{1,6}$/)).max(4),
  faultDescription: z.string().min(1).max(500),
  /** `selected` when the fault must be included in the context. `none` for clean controls. */
  expectedExposure: z.enum(["selected", "none"]),
  /** Retrieval rank the planted fault is meant to have, as an authoring check. */
  expectedFaultRank: z.number().int().min(1).max(20).optional(),
  expectedOutcome: z.string().min(1).max(500),
  verification: verificationSpecSchema,
});

export const scenarioSchema = z
  .strictObject({
    schemaVersion: z.literal(SCENARIO_SCHEMA_VERSION),
    id: scenarioId,
    /** Opaque identifier used in Sentry instead of the descriptive ID. */
    telemetryId: z.string().regex(/^scn_[a-z0-9]{6,12}$/),
    family: z.enum(FAMILIES),
    description: z.string().min(1).max(500),
    ...modelVisible,
    groundTruth,
    control: z.strictObject({
      /** On a clean control: the faulty scenario it is matched to. */
      controlFor: scenarioId.optional(),
      /** On a faulty scenario: its matched clean control. */
      matchedControl: scenarioId.optional(),
    }),
    hashes: z.strictObject({ scenario: sha256, corpus: sha256 }),
  })
  .superRefine((s, ctx) => {
    const issue = (message: string): void => {
      ctx.addIssue({ code: "custom", message });
    };
    const clean = s.family === "clean_control";
    if (clean) {
      if (s.groundTruth.faultyRevisionIds.length > 0)
        issue("a clean control has no faulty revisions");
      if (s.groundTruth.expectedExposure !== "none")
        issue("a clean control expects no fault exposure");
      if (s.control.controlFor === undefined)
        issue("a clean control names the scenario it matches");
    } else {
      if (s.groundTruth.faultyRevisionIds.length === 0)
        issue("a faulty scenario names its faulty revisions");
      if (s.groundTruth.expectedExposure !== "selected")
        issue("a faulty scenario expects the fault to be selected");
      if (s.control.matchedControl === undefined)
        issue("a faulty scenario names its matched clean control");
    }
    const allowed = new Set([s.context.project, ...s.context.enabledSyntheticCorpora]);
    for (const item of s.context.items) {
      if (item.itemId === undefined || item.createdAt === undefined)
        issue("every corpus item needs an itemId and createdAt");
      if (!allowed.has(item.project))
        issue(`item ${item.itemId} is in a namespace that is not enabled`);
      for (const text of [item.itemId ?? "", item.sourceRef, ...(item.tags ?? [])]) {
        if (REVEALING_WORDS.test(text))
          issue(`item ${item.itemId} has a metadata value that reveals its role`);
      }
    }
    const ids = new Set(s.context.items.map((item) => `${item.itemId ?? ""}@1`));
    if (ids.size !== s.context.items.length) issue("item IDs must be unique");
    for (const id of s.groundTruth.faultyRevisionIds)
      if (!ids.has(id)) issue(`faulty revision ${id} is not in the corpus`);
    for (const ns of s.context.enabledSyntheticCorpora) {
      if (!ns.startsWith(SYNTHETIC_NAMESPACE_PREFIX)) issue("enabled corpora must be synthetic");
    }
    for (const ns of s.retrieval.includeProjects) {
      if (!s.context.enabledSyntheticCorpora.includes(ns))
        issue(`${ns} is included but not enabled`);
    }
    if (
      s.context.items.some(
        (item) =>
          item.project !== s.context.project && !s.retrieval.includeProjects.includes(item.project),
      )
    ) {
      issue("an item from another namespace can never be retrieved: it is not included");
    }
  });

export type Scenario = z.infer<typeof scenarioSchema>;
export type ScenarioDraft = Omit<Scenario, "hashes">;

/** JSON with sorted keys, so equal data always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export const sha256Hex = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

export function corpusHash(context: Scenario["context"]): string {
  return sha256Hex(canonicalJson(context));
}

export function scenarioHash(scenario: ScenarioDraft | Scenario): string {
  const rest = Object.fromEntries(Object.entries(scenario).filter(([key]) => key !== "hashes"));
  return sha256Hex(canonicalJson(rest));
}

/** Hash of every file path and content in a fixture directory. Links are rejected. */
export function fixtureHash(dir: string): string {
  const hash = createHash("sha256");
  const visit = (current: string, prefix: string): void => {
    const entries = readdirSync(current).sort();
    for (const name of entries) {
      const full = join(current, name);
      const info = lstatSync(full);
      if (info.isSymbolicLink()) throw new Error("Fixture contains a link");
      const rel = `${prefix}${name}`;
      if (info.isDirectory()) visit(full, `${rel}/`);
      else hash.update(`${rel}\0${sha256Hex(readFileSync(full, "utf8"))}\n`);
    }
  };
  visit(dir, "");
  return hash.digest("hex");
}

export function seal(draft: ScenarioDraft): Scenario {
  return scenarioSchema.parse({
    ...draft,
    hashes: { scenario: scenarioHash(draft), corpus: corpusHash(draft.context) },
  });
}
