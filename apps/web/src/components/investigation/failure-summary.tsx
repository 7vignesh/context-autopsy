import { CheckCircle2, XCircle } from "lucide-react";
import type { InvestigationDetail } from "@context-autopsy/dashboard-schema";
import { MODE_LABEL, VERDICT_LABEL, VERDICT_TONE } from "@/lib/labels";
import { Fact, Notice, Pill, Section, card } from "../ui";

const OUTCOME: Record<string, string> = {
  verified_pass: "Verified pass",
  semantic_failure: "Semantic failure: the run finished and the independent check failed",
  incomplete_run: "Incomplete run: it did not finish within its limits",
  infrastructure_error: "Infrastructure or provider error: not a semantic result",
};

export function FailureSummary({ inv }: { inv: InvestigationDetail }) {
  const f = inv.failure;
  const failed = f.checks.filter((c) => c.outcome !== "pass");
  const passed = f.checks.filter((c) => c.outcome === "pass");
  const total = f.checksPassed + f.checksFailed + f.checksErrored;
  return (
    <Section
      id="failure"
      letter="A"
      title="What failed"
      note="The task the agent was given, what it reported, and what an independent verifier found in the final workspace."
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="space-y-4">
          <div>
            <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">
              Task given to the agent
            </h3>
            {inv.task.instructions === null ? (
              <p className="mt-1.5 text-[13px] text-mute">
                The task text is not stored. Only its hash is recorded, so it cannot be shown.
              </p>
            ) : (
              <blockquote className="mt-1.5 border-l-2 border-line-strong pl-3 text-[14px] leading-relaxed text-ink">
                {inv.task.instructions}
              </blockquote>
            )}
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Fact label="Independent verdict">
              <Pill tone={VERDICT_TONE[f.verdict]}>{VERDICT_LABEL[f.verdict]}</Pill>
            </Fact>
            <Fact label="Failed checks">
              <span className="num">
                {f.checksFailed} of {total || f.checks.length}
              </span>
              {f.checksErrored > 0 ? (
                <span className="text-warn"> ({f.checksErrored} could not run)</span>
              ) : null}
            </Fact>
            <Fact label="Agent's own report">
              {f.agentReport === null ? (
                <span className="text-mute">Not recorded</span>
              ) : f.agentReport.claimedSuccess ? (
                "Reported success"
              ) : f.agentReport.finalResponsePresent ? (
                "Did not report success"
              ) : (
                "No final response"
              )}
            </Fact>
            <Fact label="Execution outcome">
              <span className="text-[13px]">
                {f.outcomeClass === null
                  ? "Not recorded"
                  : (OUTCOME[f.outcomeClass] ?? f.outcomeClass)}
              </span>
            </Fact>
            <Fact label="Evidence mode">{MODE_LABEL[inv.evidenceMode]}</Fact>
            <Fact label="Verifier" mono>
              {f.verifierVersion}
            </Fact>
          </dl>

          {f.agentReport?.claimedSuccess === true && f.verdict === "FAIL" ? (
            <Notice tone="warn" title="The agent said it succeeded. The verifier disagrees.">
              The verifier reads the final workspace and does not trust the agent&apos;s own report.
            </Notice>
          ) : null}
          {f.verdict === "INCONCLUSIVE" ? (
            <Notice tone="warn" title="No verdict could be reached">
              {f.inconclusiveReason ?? "The run did not reach verification."}
            </Notice>
          ) : null}
        </div>

        <div>
          <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">
            {failed.length > 0
              ? "What the verifier required, and what it found"
              : "Verifier checks"}
          </h3>
          {f.checks.length === 0 ? (
            <p className="mt-1.5 text-[13px] text-mute">
              No check results were recorded for this run.
            </p>
          ) : (
            <ul className="mt-2 space-y-2">
              {failed.map((c) => (
                <li key={c.id} className={`${card} p-3`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <XCircle size={14} className="shrink-0 text-fail" aria-hidden="true" />
                    <span className="font-mono text-[12px] text-ink">{c.id}</span>
                    <Pill tone={c.outcome === "fail" ? "fail" : "warn"}>{c.outcome}</Pill>
                    {c.category === null ? null : (
                      <span className="text-[12px] text-faint">{c.category}</span>
                    )}
                  </div>
                  <dl className="mt-2 grid gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-[84px_1fr]">
                    <dt className="text-faint">Required</dt>
                    <dd className="text-ink">{c.expected === "" ? "Not recorded" : c.expected}</dd>
                    <dt className="text-faint">Found</dt>
                    <dd className="text-ink">{c.observed === "" ? "Not recorded" : c.observed}</dd>
                  </dl>
                </li>
              ))}
            </ul>
          )}
          {passed.length > 0 ? (
            <details className="mt-2 text-[13px]">
              <summary className="cursor-pointer text-mute hover:text-ink">
                {passed.length} check{passed.length === 1 ? "" : "s"} passed
              </summary>
              <ul className="mt-1.5 space-y-1">
                {passed.map((c) => (
                  <li key={c.id} className="flex items-center gap-2 text-mute">
                    <CheckCircle2 size={13} className="shrink-0 text-ok" aria-hidden="true" />
                    <span className="font-mono text-[12px]">{c.id}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      </div>
    </Section>
  );
}
