import type { ConditionView, InvestigationDetail } from "@context-autopsy/dashboard-schema";
import { pp, ppInterval } from "@/lib/format";
import { CONDITION_LABEL, VERDICT_LABEL, VERDICT_TONE, evidenceLabel } from "@/lib/labels";
import type { Tone } from "@/lib/labels";
import { Mono, Pill, card } from "../ui";

type Basis = "semantic" | "operational";

function Cell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <h2 className="text-[11px] uppercase tracking-[0.06em] text-faint">{title}</h2>
      <div className="mt-1.5 space-y-1.5 text-[13px] text-mute">{children}</div>
    </div>
  );
}

function ChangeLine({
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

const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-ink",
  fail: "text-fail",
  warn: "text-warn",
  ok: "text-ok",
  accent: "text-accent",
};

/** The three answers a first-time reader needs, each taken from a recorded field and linked to its section. */
export function CaseSummary({ inv }: { inv: InvestigationDetail }) {
  const f = inv.failure;
  const checks = f.checksPassed + f.checksFailed + f.checksErrored;
  const suspects = inv.context.items
    .filter((i) => i.suspicion !== null)
    .sort((a, b) => (a.suspicion?.rank ?? 0) - (b.suspicion?.rank ?? 0))
    .slice(0, 2);
  const basis: Basis = inv.observedChange?.basis ?? "semantic";
  const conditions = inv.replay.conditions.slice(0, 4);
  const ev = evidenceLabel(inv.evidenceClass);

  return (
    <div
      className={`${card} mt-4 grid divide-y divide-line md:grid-cols-[1fr_1fr_1.6fr] md:divide-x md:divide-y-0`}
      data-testid="case-summary"
      aria-label="Case summary"
      role="region"
    >
      <Cell title="Failure">
        <p>
          <Pill tone={VERDICT_TONE[f.verdict]}>{VERDICT_LABEL[f.verdict]}</Pill>
        </p>
        <p>
          {f.verdict === "INCONCLUSIVE" && f.inconclusiveReason !== null
            ? f.inconclusiveReason
            : `${f.checksFailed} of ${checks} verifier checks failed${f.checksErrored > 0 ? `, ${f.checksErrored} errored` : ""}.`}
          {f.agentReport?.claimedSuccess === true && f.verdict === "FAIL"
            ? " The agent reported success."
            : ""}
          {inv.diagnostic
            ? " The source run was not a failure, so the replays are diagnostic."
            : ""}
        </p>
        <a href="#failure" className="inline-block text-[12px] text-accent hover:underline">
          Verifier findings
        </a>
      </Cell>
      <Cell title="Suspected context">
        {suspects.length === 0 ? (
          <p>No delivered item was scored.</p>
        ) : (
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
        )}
        <p className="text-[12px] text-faint">
          {inv.context.ranking?.insufficient === true
            ? "The rules barely separate the items. A score is a hypothesis, not a finding."
            : "A score is a hypothesis from simple rules, not a finding."}
        </p>
        <a href="#context" className="inline-block text-[12px] text-accent hover:underline">
          Compare context
        </a>
      </Cell>
      <Cell title="Replay evidence">
        <p className="flex flex-wrap items-center gap-2">
          <Pill tone={ev.tone}>{ev.text}</Pill>
          <span className="text-[12px] text-faint">
            {inv.replayCount} of {inv.plannedRuns} planned runs attempted
          </span>
        </p>
        {conditions.length === 0 ? (
          <p>No replay condition was recorded.</p>
        ) : (
          <ul className="space-y-2">
            {conditions.map((c) => (
              <ChangeLine key={c.conditionId} c={c} baseline={inv.replay.baseline} basis={basis} />
            ))}
          </ul>
        )}
        {conditions.length === 0 ? null : (
          <p className="text-[12px] text-faint">
            Change from the baseline in percentage points, with its interval, on the{" "}
            {basis === "semantic"
              ? "semantic pass rate (conclusive runs only)"
              : "operational pass rate (all attempted runs)"}
            .
          </p>
        )}
        {inv.replay.headline === null ? null : (
          <p className="text-[12px] text-faint">{inv.replay.headline}</p>
        )}
        <a href="#replay" className="inline-block text-[12px] text-accent hover:underline">
          Replay results
        </a>
      </Cell>
    </div>
  );
}
