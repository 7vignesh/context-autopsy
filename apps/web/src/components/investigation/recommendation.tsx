import { ShieldCheck, UserCheck } from "lucide-react";
import Link from "next/link";
import type { InvestigationDetail, RecommendationView } from "@context-autopsy/dashboard-schema";
import { ppInterval, pp } from "@/lib/format";
import { GUARD_MODE_LABEL } from "@/lib/labels";
import { Notice, Pill, Section, card } from "../ui";

/**
 * Advisory remediation, exactly as the guard stored it. The dashboard never writes a
 * recommendation of its own and never changes a memory.
 */
export function Recommendation({ inv }: { inv: InvestigationDetail }) {
  // Prefer the evidence-aware guard, then any guard that produced advice.
  const ordered = [...inv.guardRuns].sort((a, b) =>
    a.mode === "enhanced" ? -1 : b.mode === "enhanced" ? 1 : 0,
  );
  const source = ordered.find((g) => g.recommendations.length > 0);
  return (
    <Section
      id="recommendation"
      letter="E"
      title="What a developer could do"
      note="Advice produced by the context guard from the stored evidence. It is advisory: nothing here edits, supersedes or deletes a memory."
    >
      {source === undefined ? (
        <Notice title="No recommendation is stored for this investigation">
          Recommendations come from a guard analysis of this context. None was recorded, so none is
          shown. The replay results above are the evidence available.
        </Notice>
      ) : (
        <>
          <p className="mb-3 text-[12px] text-faint">
            From {GUARD_MODE_LABEL[source.mode] ?? source.mode} ({source.policyName}@
            {source.policyVersion}).{" "}
            <Link href="/guards" className="text-mute underline underline-offset-2 hover:text-ink">
              Compare the guards
            </Link>
          </p>
          <ul className="space-y-3">
            {source.recommendations.map((r: RecommendationView, i: number) => (
              <li key={`${r.type}-${i}`} className={`${card} p-4`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h3 className="text-[14px] font-semibold text-ink">{r.title}</h3>
                  {r.requiresApproval ? (
                    <Pill tone="warn">
                      <UserCheck size={12} aria-hidden="true" /> Needs a person&apos;s approval
                    </Pill>
                  ) : (
                    <Pill>
                      <ShieldCheck size={12} aria-hidden="true" /> No change to any memory
                    </Pill>
                  )}
                </div>
                <p className="mt-1.5 text-[13px] text-mute">{r.explanation}</p>
                <div className="mt-3 rounded border border-line bg-bg/40 p-3">
                  <p className="text-[11px] uppercase tracking-[0.06em] text-faint">
                    Recommended action
                  </p>
                  <p className="mt-0.5 text-[13.5px] text-ink">{r.suggestedAction}</p>
                </div>
                <div className="mt-3 grid gap-4 md:grid-cols-2">
                  <div>
                    <p className="text-[11px] uppercase tracking-[0.06em] text-faint">
                      Supporting evidence
                    </p>
                    <ul className="mt-1 space-y-1 text-[13px] text-mute">
                      {r.evidence.length === 0 ? <li>None recorded.</li> : null}
                      {r.evidence.map((e, j) => (
                        <li key={j}>{e.summary}</li>
                      ))}
                      {r.observedEffect === null ? null : (
                        <li className="text-ink">
                          Observed effect{" "}
                          <span className="num">{pp(r.observedEffect.effectPp)}</span>{" "}
                          <span className="text-faint">
                            {ppInterval(r.observedEffect.lowPp, r.observedEffect.highPp)},{" "}
                            {r.observedEffect.conclusivePerSide} conclusive runs per side
                          </span>
                        </li>
                      )}
                    </ul>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-[0.06em] text-faint">
                      Limitations
                    </p>
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-[13px] text-mute">
                      {r.limitations.length === 0 ? <li>None recorded.</li> : null}
                      {r.limitations.map((l, j) => (
                        <li key={j}>{l}</li>
                      ))}
                    </ul>
                  </div>
                </div>
                {r.revisionIds.length === 0 ? null : (
                  <p className="mt-3 font-mono text-[12px] text-faint">
                    {r.revisionIds.join(", ")}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}
