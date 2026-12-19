import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { reconstructContext } from "@context-autopsy/context";
import type { GuardDecision, RemediationSuggestion } from "@context-autopsy/context";
import type {
  ConditionView,
  ContextItemView,
  EffectView,
  GuardRunView,
  InvestigationDetail,
  RateView,
  RecommendationView,
  TimelineEventView,
} from "@context-autopsy/dashboard-schema";
import {
  SqliteGuardStore,
  SqliteInvestigationStore,
  SqliteLabStore,
  SqliteProvenanceStore,
} from "@context-autopsy/storage";
import type { Db, StoredInvestigation } from "@context-autopsy/storage";
import { verifyStoredReport } from "../replay/persist.js";
import type {
  AttributionReport,
  ConditionReport,
  EffectReport,
  InterventionReport,
  RateReport,
} from "../replay/report.js";
import { evidenceKind } from "../replay/report.js";
import { detectConflicts } from "../replay/suspicion.js";
import type { AgentReport } from "../lab/report.js";

/**
 * Turns stored evidence into the dashboard's view models. It only reads. It never runs an
 * investigation, a model or a migration, and it returns bounded, plain values: no database row,
 * no path, no environment value. Anything it cannot establish from the records is `null` and
 * says so. It is the only place that decides what the browser may see.
 */

export interface ReadModelOptions {
  /**
   * `approved`: text comes from sealed synthetic scenarios and is shown as it is (demo data).
   * `scrubbed`: text comes from a local database, so it is clipped and has secret-shaped values
   * and paths replaced.
   */
  readonly contentPolicy: "approved" | "scrubbed";
  /** Repository root, used to look up the task text of a sealed scenario. Optional. */
  readonly root?: string;
  /** Reports the generating run recorded for a source run. Absent for a plain database. */
  readonly agentReports?: ReadonlyMap<string, AgentReport>;
  /** Titles chosen by the data generator, by investigation ID. */
  readonly titles?: ReadonlyMap<string, string>;
  /**
   * A template for a link to a recorded live trace, such as `https://example.sentry.io/trace/{traceId}/`.
   * It must be https. A link is built only for a live trace.
   */
  readonly sentryTraceUrlTemplate?: string;
}

type Policy = ReadModelOptions["contentPolicy"];

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
const asString = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const asNumber = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const SECRET_SHAPES: readonly RegExp[] = [
  /https:\/\/[0-9a-f]{16,}@\S+/gi,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /\bghp_[A-Za-z0-9]{20,}/g,
  /[A-Za-z]:\\[^\s"']+/g,
  /(?:\/Users|\/home)\/[^\s"']+/g,
];

/** Clips text and, for local data, replaces secret-shaped values and paths. */
export function clip(
  value: string,
  max: number,
  policy: Policy,
): { text: string; truncated: boolean } {
  let out = value;
  if (policy === "scrubbed")
    for (const shape of SECRET_SHAPES) out = out.replace(shape, "[removed]");
  const truncated = out.length > max;
  return { text: truncated ? `${out.slice(0, max - 1)}\u2026` : out, truncated };
}

const rateView = (r: RateReport): RateView => ({
  successes: r.successes,
  total: r.total,
  rate: r.rate ?? null,
  low: r.intervalLow ?? null,
  high: r.intervalHigh ?? null,
});

const effectView = (e: EffectReport): EffectView => ({
  effectPp: e.effectPp ?? null,
  lowPp: e.intervalLowPp ?? null,
  highPp: e.intervalHighPp ?? null,
  assessment: e.assessment,
  wording: e.wording,
});

function conditionView(c: ConditionReport | InterventionReport, policy: Policy): ConditionView {
  const iv = "operational" in c ? c : undefined;
  return {
    conditionId: c.conditionId,
    type: c.interventionType,
    targetRevisionId: c.targetRevisionId ?? null,
    counts: {
      planned: c.counts.planned,
      attempted: c.counts.attempted,
      completed: c.counts.completed,
      conclusive: c.counts.conclusive,
      pass: c.counts.pass,
      fail: c.counts.fail,
      inconclusive: c.counts.inconclusive,
      incompleteRuns: c.counts.incompleteRuns,
      infrastructureErrors: c.counts.infrastructureErrors,
      cancelled: c.counts.cancelled,
      interrupted: c.counts.interrupted,
      notStarted: c.counts.notStarted,
    },
    operational: rateView(c.operationalPassRate),
    semantic: rateView(c.conclusivePassRate),
    usage: {
      meanInputTokens: c.usage.meanInputTokens ?? null,
      meanOutputTokens: c.usage.meanOutputTokens ?? null,
      meanLatencyMs: c.usage.meanLatencyMs ?? null,
      totalModelRequests: c.usage.totalModelRequests,
    },
    operationalEffect: iv === undefined ? null : effectView(iv.operational),
    semanticEffect: iv === undefined ? null : effectView(iv.semantic),
    evidence: iv?.evidence ?? null,
    caveats: (iv?.caveats ?? []).map((t) => clip(t, 400, policy).text),
  };
}

function humanize(scenarioId: string): string {
  const words = scenarioId.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function familyOf(
  scenarioId: string,
  stored: "stale" | "contradictory" | "cross_project" | "clean_control" | undefined,
): InvestigationDetail["family"] {
  if (stored !== undefined) return stored;
  if (scenarioId.endsWith("-control")) return "clean_control";
  if (scenarioId.startsWith("stale-")) return "stale";
  if (scenarioId.startsWith("contradictory-")) return "contradictory";
  if (scenarioId.startsWith("cross-project-")) return "cross_project";
  return "unknown";
}

/** The task text of a sealed scenario, only if its hash matches the one the investigation recorded. */
function taskFor(
  stored: StoredInvestigation,
  options: ReadModelOptions,
): InvestigationDetail["task"] {
  if (options.root !== undefined && /^[a-z0-9-]+$/.test(stored.scenarioId)) {
    const file = join(options.root, "benchmarks", "scenarios", `${stored.scenarioId}.json`);
    if (existsSync(file)) {
      try {
        const scenario = JSON.parse(readFileSync(file, "utf8")) as {
          task?: { instructions?: unknown };
        };
        const text = scenario.task?.instructions;
        if (typeof text === "string" && sha256(text) === stored.taskHash)
          return {
            instructions: clip(text, 1200, options.contentPolicy).text,
            source: "scenario_file",
          };
      } catch {
        // Fall through: the text is simply not available.
      }
    }
  }
  return { instructions: null, source: "unavailable" };
}

const spanMs = (from: string | null, to: string | null): number | null => {
  if (from === null || to === null) return null;
  const d = Date.parse(to) - Date.parse(from);
  return Number.isFinite(d) && d >= 0 ? d : null;
};

function parseJson<T>(value: unknown): T | undefined {
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return undefined;
  }
}

interface RevisionMeta {
  readonly revisionNumber: number;
  readonly project: string;
  readonly createdAt: string | null;
  readonly validFrom: string | null;
  readonly validUntil: string | null;
  readonly supersededBy: string | null;
  readonly tags: string[];
}

/** Metadata of the revisions that were retrieved for a run, from the stored retrieval record. */
function revisionMetadata(db: Db, runId: string): Map<string, RevisionMeta> {
  const out = new Map<string, RevisionMeta>();
  const row = db.get("SELECT candidates_json FROM retrievals WHERE run_id = ? LIMIT 1", [runId]);
  const candidates = parseJson<{ revision?: Record<string, unknown> }[]>(row?.["candidates_json"]);
  for (const c of candidates ?? []) {
    const r = c.revision;
    if (r === undefined || typeof r["revisionId"] !== "string") continue;
    out.set(r["revisionId"], {
      revisionNumber: Number(r["revisionNumber"] ?? 1),
      project: String(r["project"] ?? ""),
      createdAt: asString(r["createdAt"]),
      validFrom: asString(r["validFrom"]),
      validUntil: asString(r["validUntil"]),
      supersededBy: asString(r["supersededBy"]),
      tags: Array.isArray(r["tags"]) ? (r["tags"] as unknown[]).map(String) : [],
    });
  }
  return out;
}

function recommendationView(r: RemediationSuggestion, policy: Policy): RecommendationView {
  return {
    type: r.type,
    title: clip(r.title, 160, policy).text,
    explanation: clip(r.explanation, 600, policy).text,
    revisionIds: [...r.revisionIds],
    evidence: r.evidence.map((e) => ({
      kind: e.kind,
      summary: clip(e.summary, 300, policy).text,
      ref: e.ref ?? null,
    })),
    observedEffect: r.observedEffect === undefined ? null : { ...r.observedEffect },
    limitations: r.limitations.map((l) => clip(l, 400, policy).text),
    suggestedAction: clip(r.suggestedAction, 600, policy).text,
    requiresApproval: r.requiresApproval,
  };
}

function decisionView(d: GuardDecision, policy: Policy): GuardRunView["decisions"][number] {
  return {
    revisionId: d.revisionId,
    action: d.action,
    reasonCode: d.reasonCode,
    rule: d.rule,
    stage: d.stage,
    originalPosition: d.originalPosition ?? null,
    finalPosition: d.finalPosition ?? null,
    evidence: d.evidence.map((e) => ({
      kind: e.kind,
      summary: clip(e.summary, 300, policy).text,
      ref: e.ref ?? null,
    })),
  };
}

/** Guard executions recorded on exactly the context this investigation started from. */
function guardRunsFor(db: Db, stored: StoredInvestigation, policy: Policy): GuardRunView[] {
  if (stored.sourcePayloadHash === undefined || db.schemaVersion() < 6) return [];
  const store = new SqliteGuardStore(db);
  const latest = new Map<string, GuardRunView>();
  for (const listed of store.listByInput(stored.sourcePayloadHash)) {
    const g = store.get(listed.executionId);
    if (g === undefined) continue;
    latest.set(g.mode, {
      mode: g.mode as GuardRunView["mode"],
      policyName: g.policyName,
      policyVersion: g.policyVersion,
      configHash: g.configHash,
      executionMode: g.executionMode,
      payloadChanged: g.summary.payloadChanged,
      reductionPct: asNumber(g.summary.reductionPct),
      latencyMs: asNumber(g.summary.latencyMs),
      evidenceRecords: g.summary.evidenceRecords,
      evidenceUsed: g.summary.evidenceUsed,
      evidenceRejected: g.summary.evidenceRejected,
      counts: {
        evaluated: g.summary.evaluated,
        allowed: g.summary.allowed,
        warned: g.summary.warned,
        demoted: g.summary.demoted,
        excluded: g.summary.excluded,
      },
      decisions: g.decisions.map((d) => decisionView(d, policy)),
      recommendations: g.recommendations.map((r) => recommendationView(r, policy)),
    });
  }
  const order = ["none", "basic", "enhanced"];
  return [...latest.values()].sort((a, b) => order.indexOf(a.mode) - order.indexOf(b.mode));
}

/** A link only for a live trace, a valid trace ID and an https template. Never for a simulated run. */
export function buildTraceUrl(
  template: string | undefined,
  traceId: string | null,
  mode: string,
): string | null {
  if (mode !== "live" || template === undefined || traceId === null) return null;
  if (!/^[0-9a-f]{32}$/.test(traceId)) return null;
  if (!template.startsWith("https://") || !template.includes("{traceId}")) return null;
  try {
    const url = new URL(template.replace("{traceId}", traceId));
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

const ATTEMPTED = ["completed", "cancelled", "failed_to_run", "interrupted"];

/** Reads one investigation. Returns undefined when it does not exist. */
export function readInvestigation(
  db: Db,
  investigationId: string,
  options: ReadModelOptions,
): InvestigationDetail | undefined {
  const policy = options.contentPolicy;
  const stored = new SqliteInvestigationStore(db).get(investigationId);
  if (stored === undefined) return undefined;
  const provenance = new SqliteProvenanceStore(db);
  const execution = new SqliteLabStore(db).getExecutionByRun(stored.sourceRunId);

  // The attribution report is used only if it can be rebuilt exactly from the stored rows.
  const reportOk = stored.report !== undefined && verifyStoredReport(stored).reproducible;
  const report = reportOk ? (stored.report?.body as AttributionReport) : undefined;
  const caveats: string[] = [];
  if (stored.report !== undefined && !reportOk)
    caveats.push(
      "The stored attribution report could not be rebuilt from its rows, so its numbers are not shown.",
    );
  if (stored.report === undefined) caveats.push("This investigation has no attribution report.");
  for (const l of report?.limitations ?? []) caveats.push(clip(l, 400, policy).text);

  const targetMode = String(
    (stored.target as { mode?: string } | undefined)?.mode ?? stored.sourceMode,
  );
  const mode = report?.evidence.kind ?? evidenceKind(stored.sourceMode, targetMode);

  const baseline = report?.baseline === undefined ? null : conditionView(report.baseline, policy);
  const conditions = (report?.interventions ?? []).map((i) => conditionView(i, policy));
  const attempted = stored.runs.filter((r) => ATTEMPTED.includes(r.status)).length;

  // The change to show in a list: the largest improvement if any intervention improved the
  // outcome, otherwise the largest drop. It is measured on the semantic rate when it exists.
  let observed: InvestigationDetail["observedChange"] = null;
  for (const i of report?.interventions ?? []) {
    const basis = i.semantic.effectPp !== undefined ? "semantic" : "operational";
    const e = basis === "semantic" ? i.semantic : i.operational;
    if (e.effectPp === undefined) continue;
    const better =
      observed === null ||
      (e.effectPp > 0 && (observed.effectPp ?? 0) <= 0) ||
      (e.effectPp > 0 && (observed.effectPp ?? 0) > 0 && e.effectPp > (observed.effectPp ?? 0)) ||
      (e.effectPp <= 0 && (observed.effectPp ?? 0) <= 0 && e.effectPp < (observed.effectPp ?? 0));
    if (better)
      observed = {
        conditionId: i.conditionId,
        type: i.interventionType,
        targetRevisionId: i.targetRevisionId ?? null,
        effectPp: e.effectPp,
        lowPp: e.intervalLowPp ?? null,
        highPp: e.intervalHighPp ?? null,
        basis,
      };
  }
  // Context, rebuilt from the stored snapshot and checked against its hashes.
  const meta = revisionMetadata(db, stored.sourceRunId);
  const snapshot = provenance.getSnapshot(stored.sourceSnapshotId);
  let integrity: "verified" | "unavailable" = "unavailable";
  let note: string | null = "The stored context snapshot was not found.";
  let items: ContextItemView[] = [];
  let conflicts: InvestigationDetail["context"]["conflicts"] = [];
  if (snapshot !== undefined) {
    try {
      const rebuilt = reconstructContext(snapshot);
      const ranked = new Map((report?.candidates?.ranked ?? []).map((c) => [c.revisionId, c]));
      items = rebuilt.map((r, index) => {
        const entry = snapshot.included[index];
        const m = meta.get(r.revisionId);
        const c = clip(r.content, 1200, policy);
        const rank = ranked.get(r.revisionId);
        return {
          revisionId: r.revisionId,
          itemId: entry?.itemId ?? r.revisionId.split("@")[0] ?? r.revisionId,
          position: entry?.position ?? index + 1,
          revisionNumber: m?.revisionNumber ?? Number(r.revisionId.split("@")[1] ?? 1),
          sourceType: r.sourceType,
          sourceRef: clip(r.sourceRef, 200, policy).text,
          project: m?.project ?? "",
          createdAt: m?.createdAt ?? null,
          validFrom: m?.validFrom ?? null,
          validUntil: m?.validUntil ?? null,
          supersededBy: m?.supersededBy ?? null,
          tags: m?.tags ?? [],
          contentHash: r.contentHash.slice(0, 16),
          content: c.text,
          contentTruncated: c.truncated,
          suspicion:
            rank === undefined
              ? null
              : {
                  rank: rank.rank,
                  score: rank.score,
                  selectedManually: rank.selectedManually,
                  signals: rank.signals.map((s) => ({
                    kind: s.kind,
                    explanation: clip(s.explanation, 300, policy).text,
                  })),
                },
          replay: (report?.interventions ?? [])
            .filter((i) => i.targetRevisionId === r.revisionId)
            .map((i) => ({
              conditionId: i.conditionId,
              type: i.interventionType,
              evidence: i.evidence,
            })),
        };
      });
      conflicts = detectConflicts(
        rebuilt.map((r) => ({ revisionId: r.revisionId, content: r.content })),
      ).map((p) => ({
        a: p.a,
        b: p.b,
        overlap: Math.round(p.overlap * 1000) / 1000,
        identifiersA: [...p.identifiersA].slice(0, 12),
        identifiersB: [...p.identifiersB].slice(0, 12),
      }));
      integrity = "verified";
      note = null;
    } catch {
      note = "The stored context could not be rebuilt and verified, so it is not shown.";
    }
  }

  const run = provenance.getRun(stored.sourceRunId);
  const requests = provenance.listRequests(stored.sourceRunId);
  const tools = provenance.listToolExecutions(stored.sourceRunId);
  const retrievalRow = db.get(
    "SELECT retrieved_at, duration_ms, considered, top_k, project FROM retrievals WHERE run_id = ? LIMIT 1",
    [stored.sourceRunId],
  );
  const verdict = execution?.verdict;

  // The timeline holds only what was recorded. A missing duration stays missing.
  const timeline: TimelineEventView[] = [];
  if (retrievalRow !== undefined)
    timeline.push({
      id: "retrieval",
      stage: "retrieval",
      label: "Retrieval",
      status: "ok",
      startedAt: asString(retrievalRow["retrieved_at"]),
      durationMs: asNumber(retrievalRow["duration_ms"]),
      details: [
        { label: "Candidates considered", value: String(retrievalRow["considered"]) },
        { label: "Top K", value: String(retrievalRow["top_k"]) },
        { label: "Namespace", value: String(retrievalRow["project"]) },
      ],
    });
  if (snapshot !== undefined)
    timeline.push({
      id: "assembly",
      stage: "assembly",
      label: "Context assembly",
      status: "ok",
      startedAt: snapshot.createdAt,
      durationMs: null,
      details: [
        { label: "Items selected", value: String(snapshot.included.length) },
        { label: "Items left out", value: String(snapshot.excluded.length) },
        { label: "Payload characters", value: String(snapshot.payloadChars) },
      ],
    });
  for (const r of requests) {
    timeline.push({
      id: `request-${r.requestIndex}`,
      stage: "model_request",
      label: `Model request ${r.requestIndex}`,
      status: r.status === "completed" ? "ok" : r.status === "failed" ? "failed" : "info",
      startedAt: r.attemptedAt ?? r.preparedAt,
      durationMs: spanMs(r.attemptedAt ?? null, r.finishedAt ?? null),
      details: [
        { label: "Status", value: r.status },
        {
          label: "Context delivered",
          value:
            r.deliveredRevisionIds.length > 0 ? `${r.deliveredRevisionIds.length} items` : "none",
        },
        {
          label: "Input tokens",
          value: r.inputTokens === undefined ? "not reported" : String(r.inputTokens),
        },
        {
          label: "Output tokens",
          value: r.outputTokens === undefined ? "not reported" : String(r.outputTokens),
        },
        ...(r.failureClass === undefined
          ? []
          : [{ label: "Failure class", value: r.failureClass }]),
      ],
    });
    for (const t of tools.filter((x) => x.requestId === r.requestId))
      timeline.push({
        id: `tool-${t.callIndex}`,
        stage: "tool",
        label: `Tool: ${t.toolName}`,
        status: t.status === "success" ? "ok" : "failed",
        startedAt: null,
        durationMs: t.durationMs,
        details: [
          { label: "Status", value: t.status },
          ...(t.errorCode === undefined ? [] : [{ label: "Error code", value: t.errorCode }]),
          ...Object.entries(t.summary)
            .slice(0, 6)
            .map(([k, v]) => ({
              label: clip(k, 60, policy).text,
              value: clip(String(v), 300, policy).text,
            })),
        ],
      });
  }
  if (verdict !== undefined)
    timeline.push({
      id: "verification",
      stage: "verification",
      label: "Independent verification",
      status: verdict.result === "PASS" ? "ok" : verdict.result === "FAIL" ? "failed" : "info",
      startedAt: verdict.createdAt,
      durationMs: verdict.verificationMs ?? null,
      details: [
        { label: "Result", value: verdict.result },
        { label: "Checks passed", value: String(verdict.passed) },
        { label: "Checks failed", value: String(verdict.failed) },
      ],
    });
  timeline.push({
    id: "investigation",
    stage: "investigation",
    label: "Counterfactual investigation",
    status: stored.state === "completed" ? "ok" : "info",
    startedAt: stored.createdAt,
    durationMs: spanMs(stored.createdAt, stored.finishedAt ?? null),
    details: [
      { label: "State", value: stored.state },
      { label: "Planned runs", value: String(stored.plannedRuns) },
      { label: "Runs attempted", value: String(attempted) },
    ],
  });

  const checks = Array.isArray(verdict?.checks)
    ? (verdict?.checks as {
        id: string;
        type: string;
        outcome: string;
        category?: string;
        expected?: string;
        observed?: string;
      }[])
    : [];
  const guards = guardRunsFor(db, stored, policy);
  // The investigation is one trace. Fall back to the source run only for records without one.
  const traceId = stored.traceId ?? asString(run?.["trace_id"]) ?? null;
  const sentryUrl = buildTraceUrl(options.sentryTraceUrlTemplate, traceId, mode);
  const tokenSum = (pick: "inputTokens" | "outputTokens"): number | null =>
    requests.reduce<number | null>(
      (sum, r) => (r[pick] === undefined ? sum : (sum ?? 0) + (r[pick] as number)),
      null,
    );

  return {
    id: stored.investigationId,
    title: options.titles?.get(stored.investigationId) ?? humanize(stored.scenarioId),
    scenarioId: stored.scenarioId,
    family: familyOf(stored.scenarioId, execution?.family),
    sourceVerdict: stored.sourceResult,
    evidenceClass: report?.conclusion ?? null,
    evidenceLabel: clip(report?.headline ?? "No attribution report is available.", 200, policy)
      .text,
    evidenceMode: mode,
    state: stored.state,
    diagnostic: stored.diagnostic,
    comparable: stored.comparable,
    replayCount: attempted,
    plannedRuns: stored.plannedRuns,
    observedChange: observed,
    executedAt: stored.createdAt,
    task: taskFor(stored, options),
    failure: {
      verdict: stored.sourceResult,
      outcomeClass: execution?.outcomeClass ?? null,
      verifierVersion: stored.verifierVersion,
      checksPassed: verdict?.passed ?? 0,
      checksFailed: verdict?.failed ?? 0,
      checksErrored: verdict?.errored ?? 0,
      checks: checks.map((c) => ({
        id: c.id,
        type: c.type,
        outcome: c.outcome,
        category: c.category ?? null,
        expected: clip(c.expected ?? "", 400, policy).text,
        observed: clip(c.observed ?? "", 400, policy).text,
      })),
      failureCategories: [...(verdict?.failureCategories ?? [])],
      inconclusiveReason: verdict?.inconclusiveReason ?? null,
      agentReport: options.agentReports?.get(stored.sourceRunId) ?? null,
    },
    timeline,
    context: {
      integrity,
      note,
      items,
      excluded: (snapshot?.excluded ?? []).map((e) => ({
        revisionId: e.revisionId,
        stage: "assembly",
        reason: e.reason,
      })),
      conflicts,
      ranking:
        report?.candidates === undefined
          ? null
          : {
              insufficient: report.candidates.insufficient,
              ambiguousTop: report.candidates.ambiguousTop,
              notice: clip(report.candidates.notice, 400, policy).text,
            },
    },
    replay: {
      baseline,
      conditions,
      headline: report === undefined ? null : clip(report.headline, 400, policy).text,
      limitations: (report?.limitations ?? []).map((l) => clip(l, 400, policy).text),
      requests: report === undefined ? null : { ...report.requests },
    },
    guardRuns: guards,
    technical: {
      investigationId: stored.investigationId,
      sourceRunId: stored.sourceRunId,
      policyVersions: [
        ...new Set([
          ...(report === undefined ? [] : [report.methodVersion]),
          ...guards.map((g) => `${g.policyName}@${g.policyVersion}`),
        ]),
      ],
      methodVersion: report?.methodVersion ?? stored.report?.methodVersion ?? null,
      seed: stored.seed,
      repetitions: stored.repetitions,
      perRunRequestCap: stored.perRunRequestCap,
      maxTotalRequests: stored.maxTotalRequests,
      baselineFidelity: stored.baselineFidelity ?? "not_evaluated",
      matchedSettings: stored.matchedSettings ?? "not_evaluated",
      comparability: {
        comparable: stored.comparable,
        differences: (report?.comparability.differences ?? []).map(
          (d) => clip(d, 300, policy).text,
        ),
      },
      provider: stored.sourceProvider,
      model: stored.sourceModel,
      tokens: {
        input: tokenSum("inputTokens"),
        output: tokenSum("outputTokens"),
        requests: requests.length,
      },
      latency: {
        sourceRunMs: spanMs(asString(run?.["started_at"]), asString(run?.["finished_at"])),
        verificationMs: verdict?.verificationMs ?? null,
      },
      caveats,
      sentry: {
        traceId,
        url: sentryUrl,
        note:
          sentryUrl !== null
            ? "A trace link was built from the configured trace URL."
            : mode === "live"
              ? "No trace URL is configured, so no link is shown."
              : "A simulated run sends no trace, so there is nothing to open.",
      },
    },
  };
}

/** Every investigation in the database, newest first. */
export function readInvestigations(db: Db, options: ReadModelOptions): InvestigationDetail[] {
  return new SqliteInvestigationStore(db)
    .list()
    .map((s) => readInvestigation(db, s.investigationId, options))
    .filter((d): d is InvestigationDetail => d !== undefined)
    .sort((a, b) => (a.executedAt < b.executedAt ? 1 : a.executedAt > b.executedAt ? -1 : 0));
}
