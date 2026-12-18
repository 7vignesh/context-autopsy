import type { Db } from "@context-autopsy/storage";
import { createHash } from "node:crypto";
import { SqliteInvestigationStore } from "@context-autopsy/storage";
import { verifyStoredReport } from "../replay/persist.js";
import type { AttributionReport } from "../replay/report.js";
import { wilson } from "../replay/stats.js";

/**
 * One replay result about one intervention, as the enhanced guard sees it. It is plain data read
 * from a stored investigation. It is checked before use: the guard decides whether it counts.
 */
export interface InterventionEvidence {
  readonly investigationId: string;
  readonly conditionId: string;
  /**
   * Identifies the experiment that produced this result. Two simulated investigations with the same
   * source run, seed, settings and target are one deterministic experiment run twice, not two
   * independent confirmations. Undefined means the investigation ID alone identifies it.
   */
  readonly experimentKey?: string | undefined;
  readonly interventionType: "remove" | "replace" | "add";
  /** The revision that was removed or replaced. Undefined for an addition. */
  readonly targetRevisionId: string | undefined;
  /** Hash of the content that was removed or replaced, to catch a revision that has changed. */
  readonly targetContentHash: string | undefined;
  /** The namespace the investigated run worked in. */
  readonly project: string | undefined;
  readonly taskHash: string;
  /** `verified` if the stored report could be rebuilt from its rows. */
  readonly integrity: "verified" | "tampered" | "no_report";
  readonly state: string;
  readonly comparable: boolean;
  readonly baselineFidelity: string;
  readonly matchedSettings: string;
  readonly diagnostic: boolean;
  readonly evidenceKind: "simulated" | "live" | "mixed";
  /** How many interventions the investigation compared with its baseline. */
  readonly conditionsCompared: number;
  readonly baseline: { readonly pass: number; readonly fail: number };
  readonly intervention: { readonly pass: number; readonly fail: number };
  /** The classification the report itself reached. */
  readonly reportedEvidence: string;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null)
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

/** Acklam's approximation of the standard normal quantile. Accurate to about 1e-9. */
export function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError("p must be between 0 and 1");
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2,
    -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const low = 0.02425;
  const at = (arr: number[], i: number): number => arr[i] as number;
  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((at(c, 0) * q + at(c, 1)) * q + at(c, 2)) * q + at(c, 3)) * q + at(c, 4)) * q +
        at(c, 5)) /
      ((((at(d, 0) * q + at(d, 1)) * q + at(d, 2)) * q + at(d, 3)) * q + 1)
    );
  }
  if (p > 1 - low) return -normalQuantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return (
    ((((((at(a, 0) * r + at(a, 1)) * r + at(a, 2)) * r + at(a, 3)) * r + at(a, 4)) * r + at(a, 5)) *
      q) /
    (((((at(b, 0) * r + at(b, 1)) * r + at(b, 2)) * r + at(b, 3)) * r + at(b, 4)) * r + 1)
  );
}

/** The z value for a family of `k` comparisons at one overall confidence, Bonferroni corrected. */
export function familyZ(confidence: number, k: number): number {
  const comparisons = Math.max(1, Math.floor(k));
  return normalQuantile(1 - (1 - confidence) / (2 * comparisons));
}

export interface AdjustedEffect {
  /** Intervention minus baseline pass rate among conclusive runs, in percentage points. */
  readonly effectPp: number;
  readonly lowPp: number;
  readonly highPp: number;
  readonly conclusivePerSide: number;
  readonly comparisons: number;
}

/**
 * The semantic effect of one intervention, with an interval that is widened when the investigation
 * compared several interventions with one baseline (a Bonferroni correction on the Wilson-based
 * Newcombe interval). Returns undefined when either side has no conclusive run.
 */
export function adjustedEffect(
  e: InterventionEvidence,
  confidence: number,
): AdjustedEffect | undefined {
  const nB = e.baseline.pass + e.baseline.fail;
  const nI = e.intervention.pass + e.intervention.fail;
  if (nB === 0 || nI === 0) return undefined;
  const z = familyZ(confidence, e.conditionsCompared);
  const pB = e.baseline.pass / nB;
  const pI = e.intervention.pass / nI;
  const wB = wilson(e.baseline.pass, nB, z);
  const wI = wilson(e.intervention.pass, nI, z);
  if (wB === undefined || wI === undefined) return undefined;
  const d = pI - pB;
  const low = d - Math.sqrt((pI - wI.low) ** 2 + (wB.high - pB) ** 2);
  const high = d + Math.sqrt((wI.high - pI) ** 2 + (pB - wB.low) ** 2);
  return {
    effectPp: d * 100,
    lowPp: low * 100,
    highPp: high * 100,
    conclusivePerSide: Math.min(nB, nI),
    comparisons: Math.max(1, Math.floor(e.conditionsCompared)),
  };
}

/**
 * Reads every stored investigation and turns its replace, remove and add results into evidence
 * records. A report that cannot be rebuilt from its stored rows is marked `tampered` and its
 * numbers are not used. Nothing is written.
 */
export function loadGuardEvidence(db: Db): InterventionEvidence[] {
  const store = new SqliteInvestigationStore(db);
  const out: InterventionEvidence[] = [];
  for (const { investigationId } of store.list()) {
    const stored = store.get(investigationId);
    if (stored === undefined) continue;
    const projectRow = db.get("SELECT project FROM retrievals WHERE run_id = ? LIMIT 1", [
      stored.sourceRunId,
    ]);
    const project = projectRow === undefined ? undefined : String(projectRow["project"]);
    const verified = stored.report !== undefined && verifyStoredReport(stored).reproducible;
    const report = verified ? (stored.report?.body as AttributionReport) : undefined;
    for (const condition of stored.conditions) {
      if (condition.kind === "baseline") continue;
      const manifest = condition.manifest as
        { contentHashes?: { removed?: string }; targetRevisionId?: string } | undefined;
      const spec = condition.spec as { revisionId?: string } | undefined;
      const row = report?.interventions.find((i) => i.conditionId === condition.conditionId);
      const base = {
        investigationId,
        conditionId: condition.conditionId,
        experimentKey:
          stored.sourceMode === "simulated"
            ? createHash("sha256")
                .update(
                  canonical({
                    sourceRunId: stored.sourceRunId,
                    sourceSnapshotId: stored.sourceSnapshotId,
                    fixtureHash: stored.fixtureHash,
                    taskHash: stored.taskHash,
                    seed: stored.seed,
                    repetitions: stored.repetitions,
                    budgets: stored.budgets,
                    target: stored.target,
                    kind: condition.kind,
                    removed: manifest?.contentHashes?.removed,
                    spec: condition.spec,
                  }),
                )
                .digest("hex")
            : undefined,
        interventionType: condition.kind,
        targetRevisionId:
          condition.kind === "add" ? undefined : (manifest?.targetRevisionId ?? spec?.revisionId),
        targetContentHash: manifest?.contentHashes?.removed,
        project,
        taskHash: stored.taskHash,
        state: stored.state,
        comparable: stored.comparable,
        baselineFidelity: stored.baselineFidelity ?? "not_evaluated",
        matchedSettings: stored.matchedSettings ?? "not_evaluated",
        diagnostic: stored.diagnostic,
      } as const;
      if (report === undefined || row === undefined || report.baseline === undefined) {
        out.push({
          ...base,
          integrity: stored.report === undefined ? "no_report" : "tampered",
          evidenceKind: "mixed",
          conditionsCompared: 0,
          baseline: { pass: 0, fail: 0 },
          intervention: { pass: 0, fail: 0 },
          reportedEvidence: "unknown",
        });
        continue;
      }
      out.push({
        ...base,
        integrity: "verified",
        evidenceKind: report.evidence.kind,
        conditionsCompared: report.interventions.length,
        baseline: { pass: report.baseline.counts.pass, fail: report.baseline.counts.fail },
        intervention: { pass: row.counts.pass, fail: row.counts.fail },
        reportedEvidence: row.evidence,
      });
    }
  }
  return out;
}
