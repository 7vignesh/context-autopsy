import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { InvestigationDetail } from "@context-autopsy/dashboard-schema";
import { dateText } from "@/lib/format";
import {
  FAMILY_LABEL,
  MODE_LABEL,
  STATE_LABEL,
  VERDICT_LABEL,
  VERDICT_TONE,
  evidenceLabel,
} from "@/lib/labels";
import { Mono, Pill } from "../ui";
import { CaseSummary } from "./case-summary";

export const SECTIONS = [
  { id: "failure", letter: "A", label: "Failure" },
  { id: "timeline", letter: "B", label: "Timeline" },
  { id: "context", letter: "C", label: "Context" },
  { id: "replay", letter: "D", label: "Replay" },
  { id: "recommendation", letter: "E", label: "Recommendation" },
  { id: "technical", letter: "F", label: "Technical" },
] as const;

/** Who, what and how sure: the labels that must not be missed, then a jump bar to the sections. */
export function CaseHeader({ inv }: { inv: InvestigationDetail }) {
  const ev = evidenceLabel(inv.evidenceClass);
  return (
    <header>
      <nav aria-label="Breadcrumb" className="mb-2 flex items-center gap-1 text-[12px] text-faint">
        <Link href="/investigations" className="hover:text-ink">
          Investigations
        </Link>
        <ChevronRight size={12} aria-hidden="true" />
        <span className="truncate text-mute">{inv.title}</span>
      </nav>
      <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-ink">
        {inv.title}
      </h1>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Pill tone={VERDICT_TONE[inv.sourceVerdict]}>
            Source: {VERDICT_LABEL[inv.sourceVerdict]}
          </Pill>
          <Pill tone={ev.tone}>Replays: {ev.text}</Pill>
          <Pill
            tone={inv.evidenceMode === "simulated" ? "accent" : "neutral"}
            title={
              inv.evidenceMode === "simulated"
                ? "The model was a seeded simulation. This is not a real model result."
                : undefined
            }
          >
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
        <p className="flex flex-wrap items-center gap-x-3 text-[12px] text-mute">
          <Mono>{inv.scenarioId}</Mono>
          <span>{FAMILY_LABEL[inv.family]}</span>
          <span className="num">{dateText(inv.executedAt)}</span>
        </p>
      </div>
      <CaseSummary inv={inv} />
      <nav
        aria-label="Sections"
        className="-mx-1 mt-5 flex gap-1 overflow-x-auto border-b border-line pb-px"
      >
        {SECTIONS.map((s) => (
          <a
            key={s.id}
            href={`#${s.id}`}
            className="flex items-baseline gap-1.5 whitespace-nowrap rounded px-2 py-1.5 text-[13px] text-mute hover:text-ink"
          >
            <span className="font-mono text-[11px] text-faint" aria-hidden="true">
              {s.letter}
            </span>
            {s.label}
          </a>
        ))}
      </nav>
    </header>
  );
}
