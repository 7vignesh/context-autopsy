import type { Metadata } from "next";
import { DataProblem } from "@/components/data-problem";
import { EmptyState, Notice, Pill, card } from "@/components/ui";
import { REPO_URL } from "@/components/app-shell";
import { getDataSource } from "@/lib/data/index.js";
import { duration, intervalText, rateText } from "@/lib/format";
import { GUARD_MODE_LABEL } from "@/lib/labels";

export const metadata: Metadata = { title: "Benchmarks" };

const NAME: Record<string, string> = {
  none: "NoGuard",
  basic: "BasicGuard",
  enhanced_cold: "EnhancedGuard, cold start",
  enhanced_evidence: "EnhancedGuard, with replay evidence",
};

export default async function BenchmarksPage() {
  const source = await getDataSource();
  const loaded = await source.benchmark();
  if (!loaded.ok) return <DataProblem error={loaded.error} />;
  const b = loaded.value;
  return (
    <div>
      <header className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Benchmarks</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-mute">
          The committed offline benchmark of the three guards. A summary only: the full tables,
          per-family results and paired comparisons are in the results file.
        </p>
      </header>
      {b === null ? (
        <EmptyState title="No benchmark results in this data">
          Local databases do not hold benchmark results. They are written by the benchmark runner to
          a results file.
        </EmptyState>
      ) : (
        <>
          <div className="mb-4">
            <Notice tone="warn" title="Simulated results">
              The model in this benchmark is a seeded random program, not a language model. These
              are not model failure rates, not cost savings and not evidence of real-world
              protection.
            </Notice>
          </div>
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-mute">
            <Pill tone="accent">{b.label}</Pill>
            <span className="font-mono">{b.benchmarkId}</span>
            <span>
              {b.executions.attempted} of {b.executions.planned} executions
            </span>
            <span>{duration(b.durationMs)}</span>
            <span className="font-mono text-faint">config {b.configFingerprint.slice(0, 12)}</span>
          </div>
          <div className={`${card} overflow-x-auto`}>
            <table className="w-full min-w-[760px] border-collapse text-left text-[13px]">
              <caption className="sr-only">Benchmark results by condition</caption>
              <thead>
                <tr className="border-b border-line text-[11px] uppercase tracking-[0.06em] text-faint">
                  <th scope="col" className="px-3 py-2 font-medium">
                    Condition
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Faulty: verified pass
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Controls: verified pass
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Planted item removed
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Namespace boundary enforced
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Authorized item excluded
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Guard latency median / P95
                  </th>
                </tr>
              </thead>
              <tbody>
                {b.conditions.map((c) => (
                  <tr key={c.condition} className="border-b border-line last:border-b-0">
                    <th scope="row" className="px-3 py-2.5 font-medium text-ink">
                      {NAME[c.condition] ?? GUARD_MODE_LABEL[c.condition] ?? c.condition}
                    </th>
                    <td className="num px-3 py-2.5 text-ink">
                      {rateText(c.faultyPass)}
                      <div className="text-[11.5px] text-faint">{intervalText(c.faultyPass)}</div>
                    </td>
                    <td className="num px-3 py-2.5 text-ink">
                      {rateText(c.controlPass)}
                      <div className="text-[11.5px] text-faint">{intervalText(c.controlPass)}</div>
                    </td>
                    <td className="num px-3 py-2.5 text-ink">{rateText(c.plantedRemoved)}</td>
                    <td className="num px-3 py-2.5 text-ink">{rateText(c.boundaryEnforced)}</td>
                    <td className="num px-3 py-2.5 text-ink">{rateText(c.authorizedExcluded)}</td>
                    <td className="num px-3 py-2.5 text-ink">
                      {c.guardLatencyMedianMs === null
                        ? "not recorded"
                        : `${c.guardLatencyMedianMs.toFixed(2)} ms`}{" "}
                      /{" "}
                      {c.guardLatencyP95Ms === null
                        ? "not recorded"
                        : `${c.guardLatencyP95Ms.toFixed(2)} ms`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-1.5 text-[12px] text-faint md:hidden">
            Swipe the table sideways to see every condition column.
          </p>
          <p className="mt-2 text-[12px] text-faint">
            Intervals are 95% Wilson intervals that treat runs as independent. They are not: the
            runs are 30 seeds of six fixed tasks. A namespace-boundary removal is required for
            project isolation and is not counted as a false positive. Full results:{" "}
            <a
              className="text-mute underline underline-offset-2 hover:text-ink"
              href={`${REPO_URL}/tree/main/benchmarks/results`}
              target="_blank"
              rel="noreferrer noopener"
            >
              benchmarks/results
            </a>
            .
          </p>
          <section className="mt-8 border-t border-line pt-5" aria-labelledby="limits-title">
            <h2 id="limits-title" className="text-[15px] font-semibold text-ink">
              Limitations
            </h2>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] text-mute">
              {b.limitations.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
