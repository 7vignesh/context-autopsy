import type { InvestigationDetail } from "@context-autopsy/dashboard-schema";
import { VERDICT_LABEL, VERDICT_TONE, evidenceLabel } from "@/lib/labels";
import { Pill, card } from "../ui";
import { ReplayChanges, SuspectList, basisNote, basisOf, failureText } from "./case-facts";

function Cell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <h2 className="text-[11px] uppercase tracking-[0.06em] text-faint">{title}</h2>
      <div className="mt-1.5 space-y-1.5 text-[13px] text-mute">{children}</div>
    </div>
  );
}

/** The three answers a first-time reader needs, each taken from a recorded field and linked to its section. */
export function CaseSummary({ inv }: { inv: InvestigationDetail }) {
  const f = inv.failure;
  const ev = evidenceLabel(inv.evidenceClass);
  const basis = basisOf(inv);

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
        <p>{failureText(inv)}</p>
        <a href="#failure" className="inline-block text-[12px] text-accent hover:underline">
          Verifier findings
        </a>
      </Cell>
      <Cell title="Suspected context">
        <SuspectList inv={inv} limit={2} />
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
        <ReplayChanges inv={inv} limit={4} />
        {inv.replay.conditions.length === 0 ? null : (
          <p className="text-[12px] text-faint">{basisNote(basis)}</p>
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
