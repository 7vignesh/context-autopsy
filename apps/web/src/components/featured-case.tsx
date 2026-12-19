import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { InvestigationDetail } from "@context-autopsy/dashboard-schema";
import { DASH } from "@/lib/format";
import { MODE_LABEL, STATE_LABEL, VERDICT_LABEL, VERDICT_TONE, evidenceLabel } from "@/lib/labels";
import {
  ReplayChanges,
  SuspectList,
  basisNote,
  basisOf,
  failureText,
} from "./investigation/case-facts";
import { Mono, Pill, card } from "./ui";

/**
 * The direct path to the case a first-time visitor should open first. Every statement is built
 * from recorded fields of the investigation; nothing is written for the occasion.
 */
export function FeaturedCase({
  inv,
  total,
  mode,
}: {
  inv: InvestigationDetail;
  total: number;
  mode: "demo" | "local";
}) {
  const ev = evidenceLabel(inv.evidenceClass);
  const basis = basisOf(inv);
  const conflict = inv.context.conflicts[0];
  return (
    <section
      aria-labelledby="featured-case-title"
      data-testid="featured-case"
      className={`${card} mt-5`}
    >
      <p className="border-b border-line px-4 py-2 text-[11px] font-medium uppercase tracking-[0.06em] text-accent">
        {mode === "demo"
          ? "Start here · Featured investigation"
          : "Start here · Most recent investigation"}
      </p>
      <div className="px-4 py-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h2
              id="featured-case-title"
              className="text-[19px] font-semibold leading-tight tracking-tight text-ink"
            >
              <Link
                href={`/investigations/${inv.id}`}
                className="underline-offset-4 hover:underline"
              >
                {inv.title}
              </Link>
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Pill tone={VERDICT_TONE[inv.sourceVerdict]}>
                Source: {VERDICT_LABEL[inv.sourceVerdict]}
              </Pill>
              <Pill tone={ev.tone}>Replays: {ev.text}</Pill>
              <Pill tone={inv.evidenceMode === "simulated" ? "accent" : "neutral"}>
                {MODE_LABEL[inv.evidenceMode]}
              </Pill>
              {inv.state !== "completed" ? <Pill tone="warn">{STATE_LABEL[inv.state]}</Pill> : null}
              {inv.diagnostic ? (
                <Pill tone="warn" title="The source run was not an established failure">
                  Diagnostic
                </Pill>
              ) : null}
              {!inv.comparable ? (
                <Pill tone="warn" title="The replay settings differ from the source run">
                  Non-comparable
                </Pill>
              ) : null}
            </div>
          </div>
          <Link
            href={`/investigations/${inv.id}`}
            className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-accent/50 bg-accent-dim px-3.5 text-[13px] font-medium text-ink transition-colors hover:border-accent sm:w-auto"
          >
            Open the investigation <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div>

        <div className="mt-4 grid gap-4 border-t border-line pt-3 md:grid-cols-[0.9fr_1fr_1.5fr] md:gap-6">
          <div className="min-w-0">
            <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">What failed</h3>
            <p className="mt-1 text-[13px] text-mute">{failureText(inv)}</p>
          </div>
          <div className="min-w-0">
            <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">
              Suspicious context
            </h3>
            <div className="mt-1 space-y-1 text-[13px] text-mute">
              {conflict === undefined ? (
                <SuspectList inv={inv} limit={2} />
              ) : (
                <p>
                  <Mono className="text-ink">{conflict.a}</Mono> and{" "}
                  <Mono className="text-ink">{conflict.b}</Mono> disagree on the identifier for the
                  same topic:{" "}
                  <Mono className="text-ink">{conflict.identifiersA.join(", ") || DASH}</Mono>{" "}
                  against{" "}
                  <Mono className="text-ink">{conflict.identifiersB.join(", ") || DASH}</Mono>. The
                  text alone does not say which one is right.
                </p>
              )}
            </div>
          </div>
          <div className="min-w-0">
            <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">
              What the replays observed
            </h3>
            <div className="mt-1 space-y-1.5 text-[13px] text-mute">
              <p className="text-[12px] text-faint">
                {inv.replayCount} of {inv.plannedRuns} planned runs attempted
              </p>
              <ReplayChanges inv={inv} limit={2} />
              <p className="text-[12px] text-faint">{basisNote(basis)}</p>
              {inv.replay.headline === null ? null : (
                <p className="text-[12px] text-faint">{inv.replay.headline}</p>
              )}
            </div>
          </div>
        </div>

        <p className="mt-3 border-t border-line pt-3 text-[12px] text-faint">
          <a href="#all" className="text-accent hover:underline">
            Browse all {total} investigations
          </a>{" "}
          below. An observed change is evidence, not proof of cause.
        </p>
      </div>
    </section>
  );
}
