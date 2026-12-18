import { randomUUID } from "node:crypto";
import type { AssemblySnapshot } from "../assembly.js";
import { ContextError } from "../errors.js";
import { applyGuard, withFinalPositions } from "./apply.js";
import { GUARD_ACTIONS } from "./types.js";
import type {
  ContextGuard,
  GuardDecision,
  GuardEvaluation,
  GuardExecutionRecord,
  GuardInput,
  GuardResult,
  GuardSummary,
  GuardTrace,
} from "./types.js";

export interface GuardOutcome {
  readonly result: GuardResult;
  /** What the earlier stages selected. */
  readonly inputSnapshot: AssemblySnapshot;
  /** What is delivered. The same object as the input when the guard changed nothing. */
  readonly outputSnapshot: AssemblySnapshot;
}

function checkEvaluation(input: GuardInput, evaluation: GuardEvaluation): void {
  const delivered = new Set(input.baseline.included.map((e) => e.revisionId));
  const seen = new Set<string>();
  for (const d of evaluation.decisions) {
    if (!delivered.has(d.revisionId) || seen.has(d.revisionId) || !GUARD_ACTIONS.includes(d.action))
      throw new ContextError("invalid_input", "A guard returned an invalid decision");
    seen.add(d.revisionId);
  }
  if (seen.size !== delivered.size)
    throw new ContextError("invalid_input", "A guard must decide on every delivered item");
}

/**
 * Runs a guard on one run's selected context, applies its decisions and measures the result.
 * It only ever shrinks or reorders what was selected, and reports what it changed.
 */
export async function runGuard(
  guard: ContextGuard,
  input: GuardInput,
  trace?: GuardTrace,
  options: { snapshotId?: string } = {},
): Promise<GuardOutcome> {
  const started = performance.now();
  const evaluation = await guard.evaluate(input, trace);
  checkEvaluation(input, evaluation);
  const outputSnapshot = applyGuard(input.baseline, evaluation.decisions, {
    runId: input.runId,
    now: input.now,
    ...(options.snapshotId !== undefined ? { snapshotId: options.snapshotId } : {}),
  });
  const decisions = withFinalPositions(evaluation.decisions, outputSnapshot);
  const count = (action: GuardDecision["action"]): number =>
    decisions.filter((d) => d.action === action).length;
  const original = input.baseline.payloadChars;
  const final = outputSnapshot.payloadChars;
  const summary: GuardSummary = {
    mode: guard.mode,
    retrieved:
      (input.retrieval?.candidates.length ?? 0) + (input.retrieval?.deduplicated.length ?? 0),
    evaluated: decisions.length,
    allowed: count("allow"),
    warned: count("warn"),
    demoted: count("demote"),
    excluded: count("exclude"),
    upstreamExcluded: evaluation.upstream.length,
    conflicts: evaluation.conflicts,
    ambiguities: evaluation.ambiguities,
    evidenceRecords: evaluation.evidenceRecords,
    evidenceUsed: evaluation.evidenceUsed,
    evidenceRejected: evaluation.evidenceRejected,
    originalPayloadChars: original,
    finalPayloadChars: final,
    reductionPct: original === 0 ? 0 : Math.round(((original - final) / original) * 1000) / 10,
    payloadChanged: outputSnapshot !== input.baseline,
    allContextExcluded: input.baseline.included.length > 0 && outputSnapshot.included.length === 0,
    latencyMs: Math.round((performance.now() - started) * 100) / 100,
    recommendations: evaluation.recommendations.length,
  };
  return {
    inputSnapshot: input.baseline,
    outputSnapshot,
    result: {
      ...evaluation,
      decisions,
      mode: guard.mode,
      policyName: guard.policyName,
      policyVersion: guard.policyVersion,
      configHash: guard.configHash,
      summary,
    },
  };
}

/** The record that is stored for one guarded run. */
export function toExecutionRecord(
  outcome: GuardOutcome,
  guard: ContextGuard,
  input: GuardInput,
): GuardExecutionRecord {
  const { result } = outcome;
  return {
    executionId: `gex_${randomUUID()}`,
    runId: input.runId,
    mode: result.mode,
    executionMode: input.executionMode,
    policyName: result.policyName,
    policyVersion: result.policyVersion,
    configHash: result.configHash,
    config: guard.config,
    retrievalId: input.baseline.retrievalId,
    inputSnapshotId: outcome.inputSnapshot.snapshotId,
    inputPayloadHash: outcome.inputSnapshot.payloadHash,
    outputSnapshotId: outcome.outputSnapshot.snapshotId,
    outputPayloadHash: outcome.outputSnapshot.payloadHash,
    decisions: result.decisions,
    upstream: result.upstream,
    summary: result.summary,
    recommendations: result.recommendations,
    createdAt: input.now.toISOString(),
  };
}
