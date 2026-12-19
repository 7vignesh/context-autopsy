import type { ConditionView, InvestigationDetail } from "@context-autopsy/dashboard-schema";
import { DASH, pp, ppInterval } from "@/lib/format";
import { CONDITION_LABEL, evidenceLabel } from "@/lib/labels";
import type { Tone } from "@/lib/labels";
import { Mono } from "../ui";

export type Basis = "semantic" | "operational";

/** The basis the recorded observed change is measured on, used consistently across summaries. */
export function basisOf(inv: InvestigationDetail): Basis {
  return inv.observedChange?.basis ?? "semantic";
}

/** One sentence about the verifier outcome, built only from recorded fields. */
export function failureText(inv: InvestigationDetail): string {
  const f = inv.failure;
  const checks = f.checksPassed + f.checksFailed + f.checksErrored;
  const count =
    f.verdict === "INCONCLUSIVE" && f.inconclusiveReason !== null
      ? f.inconclusiveReason
      : `${f.checksFailed} of ${checks} verifier checks failed${f.checksErrored > 0 ? `, ${f.checksErrored} errored` : ""}.`;
  const reported =
    f.agentReport?.claimedSuccess === true && f.verdict === "FAIL"
      ? " The agent reported success."
      : "";
  const diagnostic = inv.diagnostic
    ? " The source run was not a failure, so the replays are diagnostic."
    : "";
  return `${count}${reported}${diagnostic}`;
}

export function basisNote(basis: Basis): string {
  return basis === "semantic"
    ? "Change from the baseline in percentage points, with its interval, on the semantic pass rate (conclusive runs only)."
    : "Change from the baseline in percentage points, with its interval, on the operational pass rate (all attempted runs).";
}

/** Identifiers of two conflicting delivered items, or null when the context recorded no conflict. */
export function conflictLine(inv: InvestigationDetail): string | null {
  const conflict = inv.context.conflicts[0];
  if (conflict === undefined) return null;
  const a = conflict.identifiersA.join(", ") || DASH;
  const b = conflict.identifiersB.join(", ") || DASH;
  return `${conflict.a} and ${conflict.b} disagree on different identifiers for the same topic: ${a} against ${b}.`;
}

const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-ink",
  fail: "text-fail",
  warn: "text-warn",
  ok: "text-ok",
  accent: "text-accent",
};

/** One replay condition: the change in pass rate against the baseline, its interval, sample sizes and label. */
export function ChangeLine({
  c,
  baseline,
  basis,
}: {
  c: ConditionView;
  baseline: ConditionView | null;
  basis: Basis;
}) {
  const effect = basis === "semantic" ? c.semanticEffect : c.operationalEffect;
  const n = (basis === "semantic" ? c.semantic : c.operational).total;
  const n0 =
    baseline === null
      ? null
      : (basis === "semantic" ? baseline.semantic : baseline.operational).total;
  const ev = evidenceLabel(c.evidence);
  return (
    <li>
      <span className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-ink">
          {CONDITION_LABEL[c.type] ?? c.type}{" "}
          {c.targetRevisionId === null ? (
            "an operator-supplied item"
          ) : (
            <Mono className="text-ink">{c.targetRevisionId}</Mono>
          )}
        </span>
        <span className={`num shrink-0 font-medium ${TONE_TEXT[ev.tone]}`}>
          {pp(effect?.effectPp)}
        </span>
      </span>
      <span className="num block text-[12px] text-faint">
        {ppInterval(effect?.lowPp ?? null, effect?.highPp ?? null)} · n = {n}
        {n0 === null ? "" : ` vs ${n0} baseline`} · {ev.text}
      </span>
    </li>
  );
}

/** The highest-ranked rule-based suspects, with the reminder that a score is not a finding. */
export function SuspectList({ inv, limit }: { inv: InvestigationDetail; limit: number }) {
  const suspects = inv.context.items
    .filter((i) => i.suspicion !== null)
    .sort((a, b) => (a.suspicion?.rank ?? 0) - (b.suspicion?.rank ?? 0))
    .slice(0, limit);
  if (suspects.length === 0) return <p>No delivered item was scored.</p>;
  return (
    <>
      <ul className="space-y-1">
        {suspects.map((s) => (
          <li key={s.revisionId} className="flex items-baseline gap-2">
            <Mono className="text-ink">{s.revisionId}</Mono>
            <span className="num text-[12px] text-faint">
              score {s.suspicion?.score.toFixed(2)}, rank {s.suspicion?.rank}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-[12px] text-faint">
        {inv.context.ranking?.insufficient === true
          ? "The rules barely separate the items. A score is a hypothesis, not a finding."
          : "A score is a hypothesis from simple rules, not a finding."}
      </p>
    </>
  );
}

/** Replay conditions with their observed change, in recorded order. */
export function ReplayChanges({ inv, limit }: { inv: InvestigationDetail; limit: number }) {
  const basis = basisOf(inv);
  const conditions = inv.replay.conditions.slice(0, limit);
  if (conditions.length === 0) return <p>No replay condition was recorded.</p>;
  return (
    <ul className="space-y-2">
      {conditions.map((c) => (
        <ChangeLine key={c.conditionId} c={c} baseline={inv.replay.baseline} basis={basis} />
      ))}
    </ul>
  );
}
