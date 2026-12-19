import type { Metadata } from "next";
import Link from "next/link";
import { DataProblem } from "@/components/data-problem";
import { EmptyState, Mono, Notice, Pill, card } from "@/components/ui";
import { getDataSource } from "@/lib/data/index.js";
import { duration } from "@/lib/format";
import { ACTION_LABEL, ACTION_TONE, GUARD_MODE_LABEL, MODE_LABEL } from "@/lib/labels";

export const metadata: Metadata = { title: "Guard analysis" };

export default async function GuardsPage() {
  const source = await getDataSource();
  const loaded = await source.withGuards();
  if (!loaded.ok) return <DataProblem error={loaded.error} />;
  const rows = loaded.value;
  return (
    <div>
      <header className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Guard analysis</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-mute">
          What each guard decided on the context of an investigated run. Guards run after retrieval
          and before the model request. They only remove or reorder items, and they never edit a
          memory.
        </p>
      </header>
      {rows.length === 0 ? (
        <EmptyState title="No guard runs recorded">
          A guard analysis appears here when NoGuard, BasicGuard or EnhancedGuard has been run on
          the same context that was investigated.
        </EmptyState>
      ) : (
        <div className="space-y-8">
          {rows.map((inv) => {
            const revisions = [
              ...new Set(inv.guardRuns.flatMap((g) => g.decisions.map((d) => d.revisionId))),
            ];
            return (
              <section key={inv.id} aria-labelledby={`g-${inv.id}`}>
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                  <h2 id={`g-${inv.id}`} className="text-[15px] font-semibold text-ink">
                    <Link
                      href={`/investigations/${inv.id}`}
                      className="underline-offset-2 hover:underline"
                    >
                      {inv.title}
                    </Link>
                  </h2>
                  <span className="flex items-center gap-2 text-[12px] text-mute">
                    <Pill tone={inv.evidenceMode === "simulated" ? "accent" : "neutral"}>
                      {MODE_LABEL[inv.evidenceMode]}
                    </Pill>
                    <Mono>{inv.scenarioId}</Mono>
                  </span>
                </div>
                <div className={`${card} overflow-x-auto`}>
                  <table className="w-full min-w-[640px] border-collapse text-left text-[13px]">
                    <caption className="sr-only">Guard decisions for {inv.title}</caption>
                    <thead>
                      <tr className="border-b border-line text-[11px] uppercase tracking-[0.06em] text-faint">
                        <th scope="col" className="px-3 py-2 font-medium">
                          Context item
                        </th>
                        {inv.guardRuns.map((g) => (
                          <th key={g.mode} scope="col" className="px-3 py-2 font-medium">
                            {GUARD_MODE_LABEL[g.mode] ?? g.mode}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {revisions.map((rev) => (
                        <tr key={rev} className="border-b border-line align-top">
                          <th
                            scope="row"
                            className="px-3 py-2.5 font-mono text-[12px] font-normal text-ink"
                          >
                            {rev}
                          </th>
                          {inv.guardRuns.map((g) => {
                            const d = g.decisions.find((x) => x.revisionId === rev);
                            return (
                              <td key={g.mode} className="px-3 py-2.5">
                                {d === undefined ? (
                                  <span className="text-faint">not evaluated</span>
                                ) : (
                                  <>
                                    <Pill tone={ACTION_TONE[d.action] ?? "neutral"}>
                                      {ACTION_LABEL[d.action] ?? d.action}
                                    </Pill>
                                    <div className="mt-1 font-mono text-[11.5px] text-faint">
                                      {d.reasonCode}
                                    </div>
                                  </>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                      <tr className="text-[12px] text-mute">
                        <th scope="row" className="px-3 py-2.5 font-normal">
                          Context changed
                        </th>
                        {inv.guardRuns.map((g) => (
                          <td key={g.mode} className="num px-3 py-2.5">
                            {g.payloadChanged
                              ? `Yes, ${g.reductionPct === null ? "size not recorded" : `${g.reductionPct.toFixed(1)}% smaller`}`
                              : "No, identical"}
                          </td>
                        ))}
                      </tr>
                      <tr className="text-[12px] text-mute">
                        <th scope="row" className="px-3 py-2.5 font-normal">
                          Replay evidence used
                        </th>
                        {inv.guardRuns.map((g) => (
                          <td key={g.mode} className="num px-3 py-2.5">
                            {g.evidenceUsed} of {g.evidenceRecords}
                            {g.evidenceRejected > 0 ? `, ${g.evidenceRejected} set aside` : ""}
                          </td>
                        ))}
                      </tr>
                      <tr className="text-[12px] text-mute">
                        <th scope="row" className="px-3 py-2.5 font-normal">
                          Guard time
                        </th>
                        {inv.guardRuns.map((g) => (
                          <td key={g.mode} className="num px-3 py-2.5">
                            {duration(g.latencyMs)}
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="mt-1.5 text-[12px] text-faint md:hidden">
                  Swipe the table sideways to see every guard column.
                </p>
              </section>
            );
          })}
          <Notice title="How to read this">
            An item that is excluded was removed from what the model received. A warning leaves it
            in. EnhancedGuard excludes on replay evidence only when repeated, independent
            investigations agree.
          </Notice>
        </div>
      )}
    </div>
  );
}
