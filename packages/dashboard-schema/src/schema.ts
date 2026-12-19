import { z } from "zod";

/**
 * The read-only view models the dashboard shows. They are plain JSON: no function, no date object,
 * no database row. A dataset is produced by `packages/autopsy` from stored evidence and is
 * validated again here, so the browser never receives a shape this file does not describe.
 *
 * Rules the shapes enforce:
 * - A missing measurement is `null`, never zero.
 * - Every rate carries its numerator and denominator.
 * - Text is bounded.
 */

/** Bump when a shape changes. A reader checks it before anything else. */
export const DASHBOARD_SCHEMA_VERSION = 1;

const text = (max: number) => z.string().max(max);
const id = z.string().min(1).max(160);
const count = z.number().int().nonnegative();
const nullableNumber = z.number().finite().nullable();
const isoDate = z.string().max(40);

export const EVIDENCE_MODES = ["simulated", "live", "mixed"] as const;
export const VERDICTS = ["PASS", "FAIL", "INCONCLUSIVE"] as const;
export const INVESTIGATION_STATES = [
  "completed",
  "partial",
  "cancelled",
  "abandoned",
  "running",
] as const;
export const CONDITION_TYPES = ["baseline", "remove", "replace", "add"] as const;
export const SCENARIO_FAMILIES = [
  "stale",
  "contradictory",
  "cross_project",
  "clean_control",
  "unknown",
] as const;

export const rateSchema = z
  .object({
    successes: count,
    total: count,
    /** From 0 to 1. Null when there were no trials. */
    rate: z.number().min(0).max(1).nullable(),
    low: z.number().min(0).max(1).nullable(),
    high: z.number().min(0).max(1).nullable(),
  })
  .strict();
export type RateView = z.infer<typeof rateSchema>;

export const effectSchema = z
  .object({
    effectPp: nullableNumber,
    lowPp: nullableNumber,
    highPp: nullableNumber,
    assessment: text(80),
    wording: text(400),
  })
  .strict();
export type EffectView = z.infer<typeof effectSchema>;

export const countsSchema = z
  .object({
    planned: count,
    attempted: count,
    completed: count,
    conclusive: count,
    pass: count,
    fail: count,
    inconclusive: count,
    incompleteRuns: count,
    infrastructureErrors: count,
    cancelled: count,
    interrupted: count,
    notStarted: count,
  })
  .strict();

export const conditionSchema = z
  .object({
    conditionId: id,
    type: z.enum(CONDITION_TYPES),
    targetRevisionId: id.nullable(),
    counts: countsSchema,
    /** Verified pass among all attempted runs. A run that did not finish counts as not passing. */
    operational: rateSchema,
    /** Verified pass among runs with a conclusive verdict only. */
    semantic: rateSchema,
    usage: z
      .object({
        meanInputTokens: nullableNumber,
        meanOutputTokens: nullableNumber,
        meanLatencyMs: nullableNumber,
        totalModelRequests: count,
      })
      .strict(),
    /** Against the baseline. Null for the baseline itself. */
    operationalEffect: effectSchema.nullable(),
    semanticEffect: effectSchema.nullable(),
    evidence: text(60).nullable(),
    caveats: z.array(text(400)).max(20),
  })
  .strict();
export type ConditionView = z.infer<typeof conditionSchema>;

export const signalSchema = z.object({ kind: text(60), explanation: text(300) }).strict();

export const contextItemSchema = z
  .object({
    revisionId: id,
    itemId: id,
    /** 1-based position in the context the model received. */
    position: z.number().int().positive(),
    revisionNumber: z.number().int().positive(),
    sourceType: text(40),
    sourceRef: text(200),
    project: text(80),
    createdAt: isoDate.nullable(),
    validFrom: isoDate.nullable(),
    validUntil: isoDate.nullable(),
    supersededBy: text(160).nullable(),
    tags: z.array(text(60)).max(20),
    contentHash: z.string().max(64),
    /** Approved synthetic text in demo mode. Bounded and scrubbed in local mode. */
    content: text(1200),
    contentTruncated: z.boolean(),
    suspicion: z
      .object({
        rank: z.number().int().positive(),
        score: z.number().min(0).max(1),
        selectedManually: z.boolean(),
        signals: z.array(signalSchema).max(12),
      })
      .strict()
      .nullable(),
    /** What the replays of this investigation found when this item was changed. */
    replay: z
      .array(
        z
          .object({
            conditionId: id,
            type: z.enum(CONDITION_TYPES),
            evidence: text(60),
          })
          .strict(),
      )
      .max(12),
  })
  .strict();
export type ContextItemView = z.infer<typeof contextItemSchema>;

export const conflictSchema = z
  .object({
    a: id,
    b: id,
    overlap: z.number().min(0).max(1),
    identifiersA: z.array(text(80)).max(12),
    identifiersB: z.array(text(80)).max(12),
  })
  .strict();

export const excludedItemSchema = z
  .object({ revisionId: id, stage: text(40), reason: text(120) })
  .strict();

export const timelineEventSchema = z
  .object({
    id,
    stage: z.enum([
      "retrieval",
      "assembly",
      "model_request",
      "tool",
      "verification",
      "investigation",
    ]),
    label: text(120),
    status: z.enum(["ok", "failed", "info"]),
    startedAt: isoDate.nullable(),
    /** Null means the duration was not recorded. It is never estimated. */
    durationMs: nullableNumber,
    details: z.array(z.object({ label: text(60), value: text(300) }).strict()).max(16),
  })
  .strict();
export type TimelineEventView = z.infer<typeof timelineEventSchema>;

export const checkSchema = z
  .object({
    id,
    type: text(60),
    outcome: text(20),
    category: text(80).nullable(),
    expected: text(400),
    observed: text(400),
  })
  .strict();

export const recommendationSchema = z
  .object({
    type: text(60),
    title: text(160),
    explanation: text(600),
    revisionIds: z.array(id).max(12),
    evidence: z
      .array(z.object({ kind: text(30), summary: text(300), ref: text(160).nullable() }).strict())
      .max(20),
    observedEffect: z
      .object({
        effectPp: z.number().finite(),
        lowPp: z.number().finite(),
        highPp: z.number().finite(),
        conclusivePerSide: count,
      })
      .strict()
      .nullable(),
    limitations: z.array(text(400)).max(12),
    suggestedAction: text(600),
    requiresApproval: z.boolean(),
  })
  .strict();
export type RecommendationView = z.infer<typeof recommendationSchema>;

export const guardDecisionSchema = z
  .object({
    revisionId: id,
    action: z.enum(["allow", "warn", "demote", "exclude"]),
    reasonCode: text(60),
    rule: text(80),
    stage: text(20),
    originalPosition: z.number().int().positive().nullable(),
    finalPosition: z.number().int().positive().nullable(),
    evidence: z
      .array(z.object({ kind: text(30), summary: text(300), ref: text(160).nullable() }).strict())
      .max(20),
  })
  .strict();

export const guardRunSchema = z
  .object({
    mode: z.enum(["none", "basic", "enhanced"]),
    policyName: text(60),
    policyVersion: text(60),
    configHash: z.string().max(64),
    executionMode: z.enum(["simulated", "live"]),
    payloadChanged: z.boolean(),
    reductionPct: nullableNumber,
    latencyMs: nullableNumber,
    evidenceRecords: count,
    evidenceUsed: count,
    evidenceRejected: count,
    counts: z
      .object({ evaluated: count, allowed: count, warned: count, demoted: count, excluded: count })
      .strict(),
    decisions: z.array(guardDecisionSchema).max(60),
    recommendations: z.array(recommendationSchema).max(30),
  })
  .strict();
export type GuardRunView = z.infer<typeof guardRunSchema>;

export const sentrySchema = z
  .object({
    /** The recorded trace ID, shown as text. Present only when one was recorded. */
    traceId: z.string().max(64).nullable(),
    /** Set only for a live trace with a configured, allowed trace URL. Never built for a simulated trace. */
    url: z.string().max(400).nullable(),
    note: text(200),
  })
  .strict();

export const investigationSummarySchema = z
  .object({
    id,
    title: text(200),
    scenarioId: id,
    family: z.enum(SCENARIO_FAMILIES),
    sourceVerdict: z.enum(VERDICTS),
    /** The conclusion the attribution report reached about the replays. Null with no report. */
    evidenceClass: text(60).nullable(),
    evidenceLabel: text(200),
    evidenceMode: z.enum(EVIDENCE_MODES),
    state: z.enum(INVESTIGATION_STATES),
    diagnostic: z.boolean(),
    comparable: z.boolean(),
    replayCount: count,
    plannedRuns: count,
    observedChange: z
      .object({
        conditionId: id,
        type: z.enum(CONDITION_TYPES),
        targetRevisionId: id.nullable(),
        effectPp: nullableNumber,
        lowPp: nullableNumber,
        highPp: nullableNumber,
        /** Which rate the change was measured on. */
        basis: z.enum(["semantic", "operational"]),
      })
      .strict()
      .nullable(),
    executedAt: isoDate,
  })
  .strict();
export type InvestigationSummary = z.infer<typeof investigationSummarySchema>;

export const investigationDetailSchema = investigationSummarySchema
  .extend({
    task: z
      .object({
        /** Null when the text is not stored. The database keeps only a hash of the task. */
        instructions: text(1200).nullable(),
        source: z.enum(["scenario_file", "unavailable"]),
      })
      .strict(),
    failure: z
      .object({
        verdict: z.enum(VERDICTS),
        outcomeClass: text(40).nullable(),
        verifierVersion: text(60),
        checksPassed: count,
        checksFailed: count,
        checksErrored: count,
        checks: z.array(checkSchema).max(40),
        failureCategories: z.array(text(80)).max(20),
        inconclusiveReason: text(300).nullable(),
        /** From the simulated run's report. Null when the run did not record one. */
        agentReport: z
          .object({
            completed: z.boolean(),
            finalResponsePresent: z.boolean(),
            claimedSuccess: z.boolean(),
          })
          .strict()
          .nullable(),
      })
      .strict(),
    timeline: z.array(timelineEventSchema).max(80),
    context: z
      .object({
        /** `unavailable` when the stored snapshot could not be rebuilt and checked. Nothing is guessed. */
        integrity: z.enum(["verified", "unavailable"]),
        note: text(300).nullable(),
        items: z.array(contextItemSchema).max(40),
        excluded: z.array(excludedItemSchema).max(60),
        conflicts: z.array(conflictSchema).max(20),
        ranking: z
          .object({
            insufficient: z.boolean(),
            ambiguousTop: z.boolean(),
            notice: text(400),
          })
          .strict()
          .nullable(),
      })
      .strict(),
    replay: z
      .object({
        baseline: conditionSchema.nullable(),
        conditions: z.array(conditionSchema).max(20),
        headline: text(400).nullable(),
        limitations: z.array(text(400)).max(20),
        requests: z.object({ observed: count, reserved: count, cap: count }).strict().nullable(),
      })
      .strict(),
    guardRuns: z.array(guardRunSchema).max(6),
    technical: z
      .object({
        investigationId: id,
        sourceRunId: id,
        policyVersions: z.array(text(120)).max(8),
        methodVersion: text(120).nullable(),
        seed: text(80),
        repetitions: count,
        perRunRequestCap: count,
        maxTotalRequests: count,
        baselineFidelity: text(40),
        matchedSettings: text(40),
        comparability: z
          .object({ comparable: z.boolean(), differences: z.array(text(300)).max(12) })
          .strict(),
        provider: text(80),
        model: text(80),
        tokens: z
          .object({ input: nullableNumber, output: nullableNumber, requests: count })
          .strict(),
        latency: z.object({ sourceRunMs: nullableNumber, verificationMs: nullableNumber }).strict(),
        caveats: z.array(text(400)).max(20),
        sentry: sentrySchema,
      })
      .strict(),
  })
  .strict();
export type InvestigationDetail = z.infer<typeof investigationDetailSchema>;

export const benchmarkOverviewSchema = z
  .object({
    benchmarkId: text(80),
    label: z.literal("SIMULATED"),
    configFingerprint: z.string().max(64),
    executions: z.object({ planned: count, attempted: count }).strict(),
    durationMs: nullableNumber,
    conditions: z
      .array(
        z
          .object({
            condition: text(40),
            faultyPass: rateSchema,
            controlPass: rateSchema,
            plantedRemoved: rateSchema,
            boundaryEnforced: rateSchema,
            authorizedExcluded: rateSchema,
            guardLatencyMedianMs: nullableNumber,
            guardLatencyP95Ms: nullableNumber,
          })
          .strict(),
      )
      .max(8),
    limitations: z.array(text(500)).max(20),
  })
  .strict();
export type BenchmarkOverview = z.infer<typeof benchmarkOverviewSchema>;

export const datasetSchema = z
  .object({
    schemaVersion: z.literal(DASHBOARD_SCHEMA_VERSION),
    kind: z.literal("context-autopsy-dashboard-dataset"),
    /** Every demonstration dataset is simulated. A local dataset states its own mode per investigation. */
    source: z.enum(["demo", "local"]),
    label: text(40),
    generatedBy: text(200),
    generatedAt: isoDate,
    /** The investigation the dashboard opens with. Null when there is none to feature. */
    featured: id.nullable(),
    investigations: z.array(investigationDetailSchema).max(200),
    benchmark: benchmarkOverviewSchema.nullable(),
  })
  .strict();
export type DashboardDataset = z.infer<typeof datasetSchema>;

export type ParseResult =
  | { readonly ok: true; readonly dataset: DashboardDataset }
  | {
      readonly ok: false;
      readonly reason: "unsupported_version" | "invalid";
      readonly message: string;
    };

/** Checks the version first, so a newer file gets a clear message, then the whole shape. */
export function parseDataset(raw: unknown): ParseResult {
  const version =
    typeof raw === "object" && raw !== null
      ? (raw as { schemaVersion?: unknown }).schemaVersion
      : undefined;
  if (version !== DASHBOARD_SCHEMA_VERSION)
    return {
      ok: false,
      reason: "unsupported_version",
      message: `This dashboard reads dataset schema version ${DASHBOARD_SCHEMA_VERSION}. The data has ${typeof version === "number" ? `version ${version}` : "no version"}.`,
    };
  const parsed = datasetSchema.safeParse(raw);
  if (!parsed.success) {
    const where = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "(root)"))].slice(
      0,
      4,
    );
    return {
      ok: false,
      reason: "invalid",
      message: `The dataset does not match its schema at: ${where.join(", ")}`,
    };
  }
  return { ok: true, dataset: parsed.data };
}
