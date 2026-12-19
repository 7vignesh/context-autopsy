"use client";

import * as Dialog from "@radix-ui/react-dialog";
import clsx from "clsx";
import { X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type {
  ConditionView,
  EffectView,
  InvestigationDetail,
  RateView,
} from "@context-autopsy/dashboard-schema";
import { count, intervalText, percent, pp, ppInterval, rateText } from "@/lib/format";
import { CONDITION_LABEL, evidenceLabel } from "@/lib/labels";
import { effectAxis, position, ratePosition } from "@/lib/scales";
import type { Axis } from "@/lib/scales";
import { Notice, Pill, Section, card } from "../ui";

type Basis = "operational" | "semantic";

const BASIS: Record<Basis, { label: string; help: string }> = {
  operational: {
    label: "Operational pass rate",
    help: "Verified passes among every attempted run. A run that did not finish, or that hit a provider error, counts as not passing.",
  },
  semantic: {
    label: "Semantic pass rate",
    help: "Verified passes among runs that reached a conclusive verdict only. Runs that did not finish are left out, so the denominator is smaller.",
  },
};

const rateOf = (c: ConditionView, basis: Basis): RateView =>
  basis === "operational" ? c.operational : c.semantic;
const effectOf = (c: ConditionView, basis: Basis): EffectView | null =>
  basis === "operational" ? c.operationalEffect : c.semanticEffect;

function conditionName(c: ConditionView): string {
  if (c.type === "baseline") return CONDITION_LABEL["baseline"] ?? "Baseline";
  if (c.type === "add") return "Add an operator-supplied item";
  return `${CONDITION_LABEL[c.type] ?? c.type} ${c.targetRevisionId ?? ""}`.trim();
}

/** Grid lines at 0, 50 and 100 percent behind a track. */
function Grid() {
  return (
    <>
      {[0, 50, 100].map((p) => (
        <span
          key={p}
          className="absolute inset-y-0 w-px bg-line"
          style={{ left: `${p}%` }}
          aria-hidden="true"
        />
      ))}
    </>
  );
}

function RateTrack({ rate, baseline }: { rate: RateView; baseline: RateView | null }) {
  const baseRate = baseline?.rate ?? null;
  return (
    <div
      className="relative h-6"
      role="img"
      aria-label={
        rate.rate === null
          ? "No conclusive runs"
          : `Pass rate ${percent(rate.rate)}, interval ${intervalText(rate)}`
      }
    >
      <Grid />
      {rate.rate === null ? (
        <span className="absolute inset-y-0 left-2 flex items-center text-[11px] text-faint">
          no conclusive runs
        </span>
      ) : (
        <>
          <span
            className="absolute left-0 top-1/2 h-2 -translate-y-1/2 rounded-r-sm bg-accent/80"
            style={{ width: `${ratePosition(rate.rate)}%` }}
          />
          {rate.low !== null && rate.high !== null ? (
            <>
              <span
                className="absolute top-1/2 h-px bg-ink"
                style={{
                  left: `${ratePosition(rate.low)}%`,
                  width: `${ratePosition(rate.high) - ratePosition(rate.low)}%`,
                }}
              />
              {[rate.low, rate.high].map((v, i) => (
                <span
                  key={i}
                  className="absolute top-1/2 h-2.5 w-px -translate-y-1/2 bg-ink"
                  style={{ left: `${ratePosition(v)}%` }}
                />
              ))}
            </>
          ) : null}
        </>
      )}
      {baseRate === null ? null : (
        <span
          className="absolute inset-y-0 w-px border-l border-dashed border-warn/70"
          style={{ left: `${ratePosition(baseRate)}%` }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

function EffectTrack({ effect, axis }: { effect: EffectView | null; axis: Axis }) {
  const zero = position(0, axis);
  if (effect === null)
    return (
      <div className="relative h-6" aria-hidden="true">
        <span className="absolute inset-y-0 w-px bg-line-strong" style={{ left: `${zero}%` }} />
        <span className="absolute inset-y-0 left-2 flex items-center text-[11px] text-faint">
          reference
        </span>
      </div>
    );
  const v = effect.effectPp;
  const lo = effect.lowPp;
  const hi = effect.highPp;
  const decisive = lo !== null && hi !== null && (lo > 0 || hi < 0);
  const color = !decisive ? "bg-mute" : (v ?? 0) > 0 ? "bg-ok" : "bg-fail";
  return (
    <div
      className="relative h-6"
      role="img"
      aria-label={
        v === null ? "Effect not estimable" : `Effect ${pp(v)}, interval ${ppInterval(lo, hi)}`
      }
    >
      {axis.ticks.map((t) => (
        <span
          key={t}
          className={clsx("absolute inset-y-0 w-px", t === 0 ? "bg-line-strong" : "bg-line")}
          style={{ left: `${position(t, axis)}%` }}
          aria-hidden="true"
        />
      ))}
      {v === null ? (
        <span className="absolute inset-y-0 left-2 flex items-center text-[11px] text-faint">
          not estimable
        </span>
      ) : (
        <>
          {lo !== null && hi !== null ? (
            <span
              className={clsx("absolute top-1/2 h-px", color)}
              style={{
                left: `${position(lo, axis)}%`,
                width: `${position(hi, axis) - position(lo, axis)}%`,
              }}
            />
          ) : null}
          <span
            className={clsx(
              "absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45",
              color,
            )}
            style={{ left: `${position(v, axis)}%` }}
          />
        </>
      )}
    </div>
  );
}

function AxisLabels({ ticks }: { ticks: readonly { at: number; text: string }[] }) {
  return (
    <div className="relative h-4 text-[10.5px] text-faint" aria-hidden="true">
      {ticks.map((t) => (
        <span
          key={t.at}
          className={clsx(
            "num absolute top-0",
            t.at === 0 ? "" : t.at === 100 ? "-translate-x-full" : "-translate-x-1/2",
          )}
          style={{ left: `${t.at}%` }}
        >
          {t.text}
        </span>
      ))}
    </div>
  );
}

function Drawer({
  condition,
  baseline,
  basis,
  evidenceMode,
  onClose,
}: {
  condition: ConditionView | null;
  baseline: ConditionView | null;
  basis: Basis;
  evidenceMode: InvestigationDetail["evidenceMode"];
  onClose: () => void;
}) {
  const c = condition;
  const ev = c?.evidence === null || c === null ? null : evidenceLabel(c.evidence);
  return (
    <Dialog.Root open={c !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[460px] flex-col border-l border-line-strong bg-surface shadow-2xl [animation:drawer-in_160ms_ease-out]"
          aria-describedby="drawer-description"
          data-testid="evidence-drawer"
        >
          {c === null ? null : (
            <>
              <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
                <div className="min-w-0">
                  <p className="text-[11px] uppercase tracking-[0.06em] text-faint">
                    Replay condition
                  </p>
                  <Dialog.Title className="mt-0.5 break-words text-[16px] font-semibold text-ink">
                    {conditionName(c)}
                  </Dialog.Title>
                  <Dialog.Description
                    id="drawer-description"
                    className="mt-1 text-[12.5px] text-mute"
                  >
                    {c.type === "baseline"
                      ? "Fresh runs with the context unchanged. Every intervention is compared with these."
                      : "Fresh runs with this one change to the original context, compared with the baseline runs of the same investigation."}
                  </Dialog.Description>
                </div>
                <Dialog.Close
                  className="rounded p-2 text-mute hover:bg-raised hover:text-ink"
                  aria-label="Close evidence"
                >
                  <X size={16} aria-hidden="true" />
                </Dialog.Close>
              </header>
              <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-[13px]">
                {ev === null ? null : (
                  <p>
                    <Pill tone={ev.tone}>{ev.text}</Pill>
                  </p>
                )}

                <section aria-label="Pass rates">
                  <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">
                    Pass rates, with 95% intervals
                  </h3>
                  <table className="mt-2 w-full text-left">
                    <tbody className="divide-y divide-line">
                      {(["operational", "semantic"] as const).map((b) => {
                        const r = rateOf(c, b);
                        const e = effectOf(c, b);
                        return (
                          <tr key={b} className={clsx(b === basis && "bg-raised/60")}>
                            <th scope="row" className="py-2 pr-3 font-normal text-mute">
                              {BASIS[b].label}
                              {b === basis ? (
                                <span className="ml-1 text-faint">(shown)</span>
                              ) : null}
                            </th>
                            <td className="num py-2 text-ink">
                              {rateText(r)}
                              <div className="text-[12px] text-faint">{intervalText(r)}</div>
                              {e === null ? null : (
                                <div className="text-[12px] text-mute">
                                  {pp(e.effectPp)}{" "}
                                  <span className="text-faint">
                                    {ppInterval(e.lowPp, e.highPp)}
                                  </span>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </section>

                <section aria-label="Runs">
                  <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">
                    Runs in this condition
                  </h3>
                  <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
                    {(
                      [
                        ["Planned", c.counts.planned],
                        ["Attempted", c.counts.attempted],
                        ["Conclusive verdict", c.counts.conclusive],
                        ["Verified pass", c.counts.pass],
                        ["Verified fail", c.counts.fail],
                        ["Inconclusive", c.counts.inconclusive],
                        ["Did not finish", c.counts.incompleteRuns],
                        ["Provider or infrastructure error", c.counts.infrastructureErrors],
                        ["Cancelled", c.counts.cancelled],
                        ["Interrupted", c.counts.interrupted],
                        ["Never started", c.counts.notStarted],
                      ] as const
                    ).map(([label, n]) => (
                      <div key={label} className="contents">
                        <dt className="text-mute">{label}</dt>
                        <dd className="num text-right text-ink">{count(n)}</dd>
                      </div>
                    ))}
                  </dl>
                </section>

                {(() => {
                  const e = effectOf(c, basis);
                  return e === null ? null : (
                    <section aria-label="What was observed">
                      <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">
                        What was observed ({BASIS[basis].label.toLowerCase()})
                      </h3>
                      <p className="mt-1.5 text-ink">{e.wording}</p>
                      <p className="mt-1 text-[12px] text-faint">
                        Assessment: {e.assessment.replaceAll("_", " ")}
                      </p>
                    </section>
                  );
                })()}

                {c.caveats.length === 0 ? null : (
                  <section aria-label="Caveats">
                    <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">Caveats</h3>
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-mute">
                      {c.caveats.map((t, i) => (
                        <li key={i}>{t}</li>
                      ))}
                    </ul>
                  </section>
                )}

                <section aria-label="Cost">
                  <h3 className="text-[11px] uppercase tracking-[0.06em] text-faint">
                    Usage (mean per run)
                  </h3>
                  {evidenceMode === "live" ? null : (
                    <p className="mt-1 text-[12px] text-warn">
                      {evidenceMode === "simulated"
                        ? "Simulated runs: tokens and latency were produced by the seeded test model, not a real provider, and are not a cost measurement."
                        : "Mixed evidence: some runs used the simulated test model, so these averages are not a real usage measurement."}
                    </p>
                  )}
                  <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
                    <dt className="text-mute">Model requests in total</dt>
                    <dd className="num text-right text-ink">{count(c.usage.totalModelRequests)}</dd>
                    <dt className="text-mute">Input tokens</dt>
                    <dd className="num text-right text-ink">
                      {c.usage.meanInputTokens === null
                        ? "not reported"
                        : c.usage.meanInputTokens.toFixed(0)}
                    </dd>
                    <dt className="text-mute">Output tokens</dt>
                    <dd className="num text-right text-ink">
                      {c.usage.meanOutputTokens === null
                        ? "not reported"
                        : c.usage.meanOutputTokens.toFixed(0)}
                    </dd>
                    <dt className="text-mute">Latency</dt>
                    <dd className="num text-right text-ink">
                      {c.usage.meanLatencyMs === null
                        ? "not reported"
                        : `${c.usage.meanLatencyMs.toFixed(0)} ms`}
                    </dd>
                  </dl>
                </section>

                {c.type !== "baseline" && baseline !== null ? (
                  <p className="text-[12px] text-faint">
                    Compared with the baseline of this investigation:{" "}
                    {rateText(rateOf(baseline, basis))}.
                  </p>
                ) : null}
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ReplayComparison({
  replay,
  investigationId,
  seed,
  repetitions,
  evidenceMode,
}: {
  replay: InvestigationDetail["replay"];
  investigationId: string;
  seed: string;
  repetitions: number;
  evidenceMode: InvestigationDetail["evidenceMode"];
}) {
  const [basis, setBasis] = useState<Basis>("operational");
  const [openId, setOpenId] = useState<string | null>(null);
  // Radix has no Dialog.Trigger here, so the row that opened the drawer gets focus back explicitly.
  const lastTrigger = useRef<HTMLButtonElement | null>(null);
  const closeDrawer = (): void => {
    setOpenId(null);
    const trigger = lastTrigger.current;
    if (trigger !== null) window.setTimeout(() => trigger.focus(), 0);
  };
  const baseline = replay.baseline;
  const all = useMemo(
    () => [...(baseline === null ? [] : [baseline]), ...replay.conditions],
    [baseline, replay.conditions],
  );
  const axis = useMemo(
    () =>
      effectAxis(
        replay.conditions.flatMap((c) => {
          const e = effectOf(c, basis);
          return e === null ? [] : [e.effectPp, e.lowPp, e.highPp];
        }),
      ),
    [replay.conditions, basis],
  );
  const open = all.find((c) => c.conditionId === openId) ?? null;

  const groups: { title: string; rows: ConditionView[] }[] = [
    { title: "Original baseline", rows: baseline === null ? [] : [baseline] },
    { title: "Removal", rows: replay.conditions.filter((c) => c.type === "remove") },
    { title: "Replacement", rows: replay.conditions.filter((c) => c.type === "replace") },
    { title: "Addition", rows: replay.conditions.filter((c) => c.type === "add") },
  ].filter((g) => g.rows.length > 0);

  const gridCols = "lg:grid-cols-[minmax(0,1.15fr)_minmax(0,2fr)_minmax(0,2fr)_minmax(0,1.05fr)]";

  return (
    <Section
      id="replay"
      letter="D"
      title="What happened when the context changed"
      note="Each condition re-ran the task several times with one change to the original context. The comparison is against the baseline runs of this same investigation."
      actions={
        <div
          role="group"
          aria-label="Pass rate basis"
          className="flex rounded-md border border-line-strong p-0.5 text-[12px]"
        >
          {(["operational", "semantic"] as const).map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={basis === b}
              onClick={() => setBasis(b)}
              className={clsx(
                "rounded px-2.5 py-1 transition-colors",
                basis === b ? "bg-accent-dim text-ink" : "text-mute hover:text-ink",
              )}
            >
              {b === "operational" ? "Operational" : "Semantic"}
            </button>
          ))}
        </div>
      }
    >
      {all.length === 0 ? (
        <Notice tone="warn" title="No replay results are available">
          This investigation has no attribution report that could be verified, so no comparison is
          shown.
        </Notice>
      ) : (
        <>
          <p className="mb-1 text-[13px] text-mute" data-testid="basis-help">
            <strong className="font-medium text-ink">{BASIS[basis].label}.</strong>{" "}
            {BASIS[basis].help}
          </p>
          <p className="mb-3 text-[12px] text-faint">
            One investigation: <span className="font-mono">{investigationId.slice(0, 12)}</span>,
            seed {seed}, {repetitions} fresh runs per condition. Results of different investigations
            are never combined.
          </p>

          <div className={`${card} overflow-hidden`}>
            <div
              className={clsx(
                "hidden items-end gap-x-4 border-b border-line px-3 py-2 lg:grid",
                gridCols,
              )}
            >
              <span className="text-[11px] uppercase tracking-[0.06em] text-faint">Condition</span>
              <div>
                <span className="text-[11px] uppercase tracking-[0.06em] text-faint">
                  Pass rate, 0 to 100%
                </span>
                <AxisLabels
                  ticks={[
                    { at: 0, text: "0%" },
                    { at: 50, text: "50%" },
                    { at: 100, text: "100%" },
                  ]}
                />
              </div>
              <div>
                <span className="text-[11px] uppercase tracking-[0.06em] text-faint">
                  Change from baseline (pp)
                </span>
                <AxisLabels
                  ticks={axis.ticks.map((t) => ({
                    at: position(t, axis),
                    text: t > 0 ? `+${t}` : t < 0 ? `\u2212${Math.abs(t)}` : "0",
                  }))}
                />
              </div>
              <span className="text-[11px] uppercase tracking-[0.06em] text-faint">Runs</span>
            </div>
            {groups.map((g) => (
              <div key={g.title}>
                <h3 className="border-b border-line bg-raised/50 px-3 py-1 text-[11px] font-medium uppercase tracking-[0.06em] text-mute">
                  {g.title}
                </h3>
                <ul>
                  {g.rows.map((c) => {
                    const r = rateOf(c, basis);
                    const e = effectOf(c, basis);
                    const ev = c.evidence === null ? null : evidenceLabel(c.evidence);
                    return (
                      <li key={c.conditionId} className="border-b border-line last:border-b-0">
                        <button
                          type="button"
                          onClick={(event) => {
                            lastTrigger.current = event.currentTarget;
                            setOpenId(c.conditionId);
                          }}
                          aria-label={`Inspect evidence for ${conditionName(c)}`}
                          data-testid={`condition-${c.conditionId}`}
                          className={clsx(
                            "grid w-full gap-x-4 gap-y-1.5 px-3 py-2.5 text-left hover:bg-raised/60",
                            "grid-cols-1",
                            gridCols,
                            openId === c.conditionId && "bg-raised",
                          )}
                        >
                          <span className="min-w-0">
                            <span className="block break-words text-[13px] font-medium text-ink">
                              {conditionName(c)}
                            </span>
                            {ev === null ? null : (
                              <span className="mt-1 inline-block">
                                <Pill tone={ev.tone}>{ev.text}</Pill>
                              </span>
                            )}
                          </span>
                          <span className="block">
                            <span className="mb-0.5 block text-[10.5px] uppercase tracking-[0.06em] text-faint lg:hidden">
                              Pass rate
                            </span>
                            <RateTrack
                              rate={r}
                              baseline={
                                c.type === "baseline"
                                  ? null
                                  : baseline === null
                                    ? null
                                    : rateOf(baseline, basis)
                              }
                            />
                          </span>
                          <span className="block">
                            <span className="mb-0.5 block text-[10.5px] uppercase tracking-[0.06em] text-faint lg:hidden">
                              Change from baseline
                            </span>
                            <EffectTrack effect={e} axis={axis} />
                          </span>
                          <span className="num min-w-0 text-[12px] leading-snug text-mute">
                            <span className="block text-[13px] text-ink">{rateText(r)}</span>
                            <span className="block">
                              n={c.counts.attempted}, {c.counts.inconclusive} inconclusive
                            </span>
                            {e === null ? null : (
                              <span className="block text-ink">
                                {pp(e.effectPp)}{" "}
                                <span className="text-faint">
                                  {e.effectPp === null ? "" : ppInterval(e.lowPp, e.highPp)}
                                </span>
                              </span>
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-faint">
            Bars show the pass rate and its 95% interval. The dashed line marks the baseline.
            Diamonds show the change from baseline in percentage points with its interval, around a
            zero line. A grey diamond means the interval includes zero.
          </p>
          {replay.limitations.length === 0 ? null : (
            <details className="mt-3 text-[13px]">
              <summary className="cursor-pointer text-mute hover:text-ink">
                Why this is weaker than it looks
              </summary>
              <ul className="mt-1.5 list-disc space-y-1 pl-5 text-mute">
                {replay.limitations.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <Drawer
        condition={open}
        baseline={baseline}
        basis={basis}
        evidenceMode={evidenceMode}
        onClose={closeDrawer}
      />
    </Section>
  );
}
