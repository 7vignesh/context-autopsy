"use client";

import clsx from "clsx";
import { Search, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import type { InvestigationSummary } from "@context-autopsy/dashboard-schema";
import { dateText, pp, ppInterval } from "@/lib/format";
import {
  CONDITION_LABEL,
  FAMILY_LABEL,
  MODE_LABEL,
  STATE_LABEL,
  VERDICT_LABEL,
  VERDICT_TONE,
  evidenceLabel,
} from "@/lib/labels";
import { EmptyState, Mono, Pill } from "./ui";

type VerdictKey = InvestigationSummary["sourceVerdict"];
type ModeKey = InvestigationSummary["evidenceMode"];
type StatusKey = "completed" | "partial";
type SortKey = "newest" | "oldest" | "improvement" | "replays" | "title";

const VERDICTS: VerdictKey[] = ["FAIL", "PASS", "INCONCLUSIVE"];
const MODES: ModeKey[] = ["simulated", "live", "mixed"];
const STATUSES: { key: StatusKey; label: string }[] = [
  { key: "completed", label: "Completed" },
  { key: "partial", label: "Partial or interrupted" },
];
const SORTS: { key: SortKey; label: string }[] = [
  { key: "newest", label: "Newest first" },
  { key: "oldest", label: "Oldest first" },
  { key: "improvement", label: "Largest observed improvement" },
  { key: "replays", label: "Most replays" },
  { key: "title", label: "Title" },
];

const statusOf = (i: InvestigationSummary): StatusKey =>
  i.state === "completed" ? "completed" : "partial";

function toggle<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

function Chip({
  pressed,
  onClick,
  children,
  count,
}: {
  pressed: boolean;
  onClick: () => void;
  children: React.ReactNode;
  count: number;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={clsx(
        "inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[12px] transition-colors",
        pressed
          ? "border-accent/60 bg-accent-dim text-ink"
          : "border-line-strong text-mute hover:border-faint hover:text-ink",
      )}
    >
      {children}
      <span className={clsx("num", count === 0 ? "text-faint" : "text-mute")}>{count}</span>
    </button>
  );
}

function DateCell({ iso }: { iso: string }) {
  const [day, time] = dateText(iso).split(" ");
  return (
    <>
      <span className="block whitespace-nowrap">{day}</span>
      {time === undefined ? null : (
        <span className="block whitespace-nowrap text-faint">{time} UTC</span>
      )}
    </>
  );
}

function ObservedChange({ row }: { row: InvestigationSummary }) {
  const c = row.observedChange;
  if (c === null || row.evidenceClass === "insufficient_evidence")
    return (
      <span className="text-faint">
        {row.evidenceClass === "insufficient_evidence"
          ? "No usable replay result"
          : "Not available"}
      </span>
    );
  return (
    <span className="block">
      <span className="num font-medium text-ink">{pp(c.effectPp)}</span>
      <span className="ml-1 text-faint">{ppInterval(c.lowPp, c.highPp)}</span>
      <span className="mt-0.5 block text-[12px] text-mute">
        {CONDITION_LABEL[c.type] ?? c.type}
        {c.targetRevisionId === null ? "" : ` ${c.targetRevisionId}`}, {c.basis}
      </span>
    </span>
  );
}

export function InvestigationList({ rows }: { rows: readonly InvestigationSummary[] }) {
  const [query, setQuery] = useState("");
  const [verdicts, setVerdicts] = useState<ReadonlySet<VerdictKey>>(new Set());
  const [modes, setModes] = useState<ReadonlySet<ModeKey>>(new Set());
  const [statuses, setStatuses] = useState<ReadonlySet<StatusKey>>(new Set());
  const [sort, setSort] = useState<SortKey>("newest");

  const counts = useMemo(
    () => ({
      verdict: Object.fromEntries(
        VERDICTS.map((v) => [v, rows.filter((r) => r.sourceVerdict === v).length]),
      ),
      mode: Object.fromEntries(
        MODES.map((m) => [m, rows.filter((r) => r.evidenceMode === m).length]),
      ),
      status: Object.fromEntries(
        STATUSES.map((s) => [s.key, rows.filter((r) => statusOf(r) === s.key).length]),
      ),
    }),
    [rows],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = rows.filter((r) => {
      if (verdicts.size > 0 && !verdicts.has(r.sourceVerdict)) return false;
      if (modes.size > 0 && !modes.has(r.evidenceMode)) return false;
      if (statuses.size > 0 && !statuses.has(statusOf(r))) return false;
      if (q === "") return true;
      return [
        r.title,
        r.scenarioId,
        r.id,
        FAMILY_LABEL[r.family],
        evidenceLabel(r.evidenceClass).text,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
    const effect = (r: InvestigationSummary): number =>
      r.observedChange?.effectPp ?? Number.NEGATIVE_INFINITY;
    return [...filtered].sort((a, b) => {
      switch (sort) {
        case "oldest":
          return a.executedAt < b.executedAt ? -1 : a.executedAt > b.executedAt ? 1 : 0;
        case "improvement":
          return effect(b) - effect(a);
        case "replays":
          return b.replayCount - a.replayCount;
        case "title":
          return a.title.localeCompare(b.title);
        default:
          return a.executedAt < b.executedAt ? 1 : a.executedAt > b.executedAt ? -1 : 0;
      }
    });
  }, [rows, query, verdicts, modes, statuses, sort]);

  const active = query !== "" || verdicts.size + modes.size + statuses.size > 0;
  const clear = (): void => {
    setQuery("");
    setVerdicts(new Set());
    setModes(new Set());
    setStatuses(new Set());
  };

  return (
    <div>
      <div className="flex flex-col gap-3 border-b border-line pb-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative min-w-[220px] flex-1 sm:max-w-sm">
            <span className="sr-only">Search investigations</span>
            <Search
              size={15}
              className="pointer-events-none absolute left-2.5 top-2.5 text-faint"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search title, scenario or ID"
              className="h-9 w-full rounded-md border border-line-strong bg-surface pl-8 pr-3 text-[13px] text-ink placeholder:text-faint"
            />
          </label>
          <label className="flex items-center gap-2 text-[12px] text-mute">
            Sort
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              className="h-9 rounded-md border border-line-strong bg-surface px-2 text-[13px] text-ink"
            >
              {SORTS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          {active ? (
            <button
              type="button"
              onClick={clear}
              className="inline-flex h-9 items-center gap-1 rounded-md px-2 text-[12px] text-mute hover:text-ink"
            >
              <X size={14} aria-hidden="true" /> Clear filters
            </button>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2" role="group" aria-label="Filters">
          <fieldset className="flex flex-wrap items-center gap-1.5">
            <legend className="sr-only">Source verdict</legend>
            {VERDICTS.map((v) => (
              <Chip
                key={v}
                pressed={verdicts.has(v)}
                onClick={() => setVerdicts(toggle(verdicts, v))}
                count={counts.verdict[v] ?? 0}
              >
                {VERDICT_LABEL[v]}
              </Chip>
            ))}
          </fieldset>
          <fieldset className="flex flex-wrap items-center gap-1.5">
            <legend className="sr-only">Evidence mode</legend>
            {MODES.map((m) => (
              <Chip
                key={m}
                pressed={modes.has(m)}
                onClick={() => setModes(toggle(modes, m))}
                count={counts.mode[m] ?? 0}
              >
                {MODE_LABEL[m]}
              </Chip>
            ))}
          </fieldset>
          <fieldset className="flex flex-wrap items-center gap-1.5">
            <legend className="sr-only">Investigation status</legend>
            {STATUSES.map((s) => (
              <Chip
                key={s.key}
                pressed={statuses.has(s.key)}
                onClick={() => setStatuses(toggle(statuses, s.key))}
                count={counts.status[s.key] ?? 0}
              >
                {s.label}
              </Chip>
            ))}
          </fieldset>
        </div>
      </div>

      <p className="py-3 text-[12px] text-faint" aria-live="polite" data-testid="result-count">
        {shown.length} of {rows.length} investigations
      </p>

      {rows.length === 0 ? (
        <EmptyState title="No investigations recorded">
          An investigation appears here after a failed run has been replayed with its context
          changed.
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState
          title="No investigation matches"
          action={
            <button
              type="button"
              onClick={clear}
              className="rounded-md border border-line-strong px-3 py-1.5 text-[13px] text-ink hover:border-faint"
            >
              Clear filters
            </button>
          }
        >
          Try a shorter search, or remove a filter. A filter with a count of zero has no
          investigations in this data.
        </EmptyState>
      ) : (
        <>
          <div className="hidden md:block">
            <table className="w-full table-fixed border-collapse text-left text-[13px]">
              <caption className="sr-only">Investigations</caption>
              <thead>
                <tr className="border-b border-line text-[11px] uppercase tracking-[0.06em] text-faint">
                  <th scope="col" className="w-[34%] pb-2 pr-3 font-medium">
                    Investigation
                  </th>
                  <th scope="col" className="w-[13%] pb-2 pr-3 font-medium">
                    Source verdict
                  </th>
                  <th scope="col" className="w-[17%] pb-2 pr-3 font-medium">
                    Evidence
                  </th>
                  <th scope="col" className="w-[8%] pb-2 pr-3 font-medium">
                    Replays
                  </th>
                  <th scope="col" className="w-[17%] pb-2 pr-3 font-medium">
                    Observed change
                  </th>
                  <th scope="col" className="w-[11%] pb-2 font-medium">
                    Executed
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const ev = evidenceLabel(r.evidenceClass);
                  return (
                    <tr key={r.id} className="border-b border-line align-top hover:bg-surface/60">
                      <td className="py-3 pr-3">
                        <Link
                          href={`/investigations/${r.id}`}
                          className="font-medium text-ink underline-offset-2 hover:underline"
                        >
                          {r.title}
                        </Link>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px]">
                          <Mono>{r.scenarioId}</Mono>
                          <span className="text-faint">{FAMILY_LABEL[r.family]}</span>
                        </div>
                      </td>
                      <td className="py-3 pr-3">
                        <Pill tone={VERDICT_TONE[r.sourceVerdict]}>
                          {VERDICT_LABEL[r.sourceVerdict]}
                        </Pill>
                        {r.diagnostic ? (
                          <div className="mt-1">
                            <Pill tone="warn" title="The source run was not an established failure">
                              Diagnostic
                            </Pill>
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 pr-3">
                        <div className="flex flex-col items-start gap-1">
                          <Pill tone={ev.tone}>{ev.text}</Pill>
                          <span className="flex flex-wrap gap-1">
                            <Pill tone={r.evidenceMode === "simulated" ? "accent" : "neutral"}>
                              {MODE_LABEL[r.evidenceMode]}
                            </Pill>
                            {r.state !== "completed" ? (
                              <Pill tone="warn">{STATE_LABEL[r.state]}</Pill>
                            ) : null}
                          </span>
                        </div>
                      </td>
                      <td className="num py-3 pr-3">
                        {r.replayCount}
                        <span className="text-faint"> / {r.plannedRuns}</span>
                      </td>
                      <td className="py-3 pr-3">
                        <ObservedChange row={r} />
                      </td>
                      <td className="num py-3 text-[12px] text-mute">
                        <DateCell iso={r.executedAt} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="md:hidden" aria-label="Investigations">
            {shown.map((r) => {
              const ev = evidenceLabel(r.evidenceClass);
              return (
                <li key={r.id} className="border-b border-line py-3.5">
                  <Link href={`/investigations/${r.id}`} className="block font-medium text-ink">
                    {r.title}
                  </Link>
                  <div className="mt-0.5 flex flex-wrap gap-x-2 text-[12px]">
                    <Mono className="break-all">{r.scenarioId}</Mono>
                    <span className="text-faint">{FAMILY_LABEL[r.family]}</span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Pill tone={VERDICT_TONE[r.sourceVerdict]}>
                      {VERDICT_LABEL[r.sourceVerdict]}
                    </Pill>
                    <Pill tone={ev.tone}>{ev.text}</Pill>
                    <Pill tone={r.evidenceMode === "simulated" ? "accent" : "neutral"}>
                      {MODE_LABEL[r.evidenceMode]}
                    </Pill>
                    {r.state !== "completed" ? (
                      <Pill tone="warn">{STATE_LABEL[r.state]}</Pill>
                    ) : null}
                    {r.diagnostic ? <Pill tone="warn">Diagnostic</Pill> : null}
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[12px]">
                    <div>
                      <dt className="text-faint">Replays</dt>
                      <dd className="num text-ink">
                        {r.replayCount} / {r.plannedRuns}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-faint">Executed</dt>
                      <dd className="num text-ink">{dateText(r.executedAt)}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-faint">Observed change</dt>
                      <dd className="text-ink">
                        <ObservedChange row={r} />
                      </dd>
                    </div>
                  </dl>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
