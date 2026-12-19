import { ExternalLink } from "lucide-react";
import type { InvestigationDetail } from "@context-autopsy/dashboard-schema";
import { count, duration } from "@/lib/format";
import { Fact, Section, card } from "../ui";

const CHECK: Record<string, string> = {
  passed: "Passed",
  failed: "Failed",
  not_evaluated: "Not evaluated",
};

export function TechnicalDetails({ inv }: { inv: InvestigationDetail }) {
  const t = inv.technical;
  return (
    <Section
      id="technical"
      letter="F"
      title="Technical details"
      note="For reproducing and auditing this investigation."
    >
      <details className={`${card} group`} data-testid="technical-details">
        <summary className="cursor-pointer select-none px-4 py-2.5 text-[13px] text-mute hover:text-ink">
          Show configuration, methodology and evidence caveats
        </summary>
        <div className="space-y-5 border-t border-line px-4 py-4">
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
            <Fact label="Investigation ID" mono>
              {t.investigationId}
            </Fact>
            <Fact label="Source run ID" mono>
              {t.sourceRunId}
            </Fact>
            <Fact label="Policy and method versions" mono>
              {t.policyVersions.length === 0 ? "none recorded" : t.policyVersions.join(", ")}
            </Fact>
            <Fact label="Statistical method" mono>
              {t.methodVersion ?? "not recorded"}
            </Fact>
            <Fact label="Seed and repetitions">
              <span className="num">
                {t.seed}, {t.repetitions} per condition
              </span>
            </Fact>
            <Fact label="Request limits">
              <span className="num">
                {t.perRunRequestCap} per run, {t.maxTotalRequests} in total
              </span>
            </Fact>
            <Fact label="Comparable settings">{CHECK[t.matchedSettings] ?? t.matchedSettings}</Fact>
            <Fact label="Baseline fidelity">{CHECK[t.baselineFidelity] ?? t.baselineFidelity}</Fact>
            <Fact label="Comparability with source">
              {t.comparability.comparable ? "Comparable" : "Not comparable"}
            </Fact>
            <Fact label="Provider and model" mono>
              {t.provider} / {t.model}
            </Fact>
            <Fact label="Tokens of the source run">
              <span className="num">
                {t.tokens.input === null ? "input not reported" : `${count(t.tokens.input)} in`},{" "}
                {t.tokens.output === null ? "output not reported" : `${count(t.tokens.output)} out`}
                , {t.tokens.requests} requests
              </span>
            </Fact>
            <Fact label="Latency of the source run">
              <span className="num">
                {duration(t.latency.sourceRunMs)}, verification {duration(t.latency.verificationMs)}
              </span>
            </Fact>
          </dl>

          {t.comparability.differences.length === 0 ? null : (
            <div>
              <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">
                Differences from the source run
              </h3>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-[13px] text-mute">
                {t.comparability.differences.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">Evidence caveats</h3>
            {t.caveats.length === 0 ? (
              <p className="mt-1 text-[13px] text-mute">None recorded.</p>
            ) : (
              <ul className="mt-1 list-disc space-y-1 pl-5 text-[13px] text-mute">
                {t.caveats.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">Sentry</h3>
            <p className="mt-1 text-[13px] text-mute">
              {t.sentry.traceId === null ? (
                "No trace ID was recorded."
              ) : (
                <span className="font-mono text-[12px] text-ink">{t.sentry.traceId}</span>
              )}{" "}
              {t.sentry.note}
            </p>
            {t.sentry.url === null ? null : (
              <a
                href={t.sentry.url}
                target="_blank"
                rel="noreferrer noopener"
                className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-line-strong px-2.5 py-1.5 text-[13px] text-ink hover:border-faint"
              >
                Open in Sentry <ExternalLink size={13} aria-hidden="true" />
              </a>
            )}
          </div>
        </div>
      </details>
    </Section>
  );
}
