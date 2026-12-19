"use client";

import clsx from "clsx";
import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { TimelineEventView } from "@context-autopsy/dashboard-schema";
import { dateText, duration } from "@/lib/format";
import { STAGE_LABEL } from "@/lib/labels";
import { Notice, Section, card } from "../ui";

const DOT: Record<TimelineEventView["status"], string> = {
  ok: "bg-ok",
  failed: "bg-fail",
  info: "bg-faint",
};
const STATUS_WORD: Record<TimelineEventView["status"], string> = {
  ok: "succeeded",
  failed: "failed",
  info: "recorded",
};

/**
 * The recorded stages of the source run, then the investigation. Only recorded values appear: a
 * stage with no recorded duration says so, and the bars compare recorded durations of the source
 * run only. The investigation row is not drawn to scale because it spans many replays.
 */
export function Timeline({ events }: { events: readonly TimelineEventView[] }) {
  const [selected, setSelected] = useState(events[0]?.id ?? "");
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const current = events.find((e) => e.id === selected) ?? events[0];
  const scaled = events.filter((e) => e.stage !== "investigation" && e.durationMs !== null);
  const longest = Math.max(1, ...scaled.map((e) => e.durationMs ?? 0));
  const missing = events.filter((e) => e.durationMs === null).length;

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const next =
      event.key === "ArrowDown"
        ? index + 1
        : event.key === "ArrowUp"
          ? index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? events.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    const target = Math.min(events.length - 1, Math.max(0, next));
    rows.current[target]?.focus();
  };

  return (
    <Section
      id="timeline"
      letter="B"
      title="What happened, in order"
      note="The stages that were recorded for the original run, and the investigation that followed. Select a stage for its details."
    >
      {events.length === 0 ? (
        <Notice title="No execution stages were recorded">
          This investigation has no stored run history, so there is nothing to show here.
        </Notice>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <ol
            className={`${card} divide-y divide-line overflow-hidden`}
            aria-label="Execution stages"
          >
            {events.map((e, index) => {
              const isSelected = e.id === current?.id;
              const share =
                e.durationMs === null || e.stage === "investigation"
                  ? null
                  : (e.durationMs / longest) * 100;
              return (
                <li key={e.id}>
                  <button
                    ref={(el) => {
                      rows.current[index] = el;
                    }}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${e.label}, ${STATUS_WORD[e.status]}, duration ${duration(e.durationMs)}`}
                    onClick={() => setSelected(e.id)}
                    onKeyDown={(ev) => onKey(ev, index)}
                    className={clsx(
                      "grid w-full grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2 text-left",
                      isSelected ? "bg-raised" : "hover:bg-raised/60",
                    )}
                  >
                    <span
                      className={clsx("size-2 rounded-full", DOT[e.status])}
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] text-ink">{e.label}</span>
                      <span className="mt-1 block h-1 w-full rounded-sm bg-line" aria-hidden="true">
                        {share === null ? null : (
                          <span
                            className="block h-1 rounded-sm bg-accent/70"
                            style={{ width: `${Math.max(2, share)}%` }}
                          />
                        )}
                      </span>
                    </span>
                    <span
                      className={clsx(
                        "num w-[88px] text-right text-[12px]",
                        e.durationMs === null ? "text-faint" : "text-mute",
                      )}
                    >
                      {e.durationMs === null ? "not recorded" : duration(e.durationMs)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>

          {current === undefined ? null : (
            <div
              role="region"
              aria-label={`Details of ${current.label}`}
              aria-live="polite"
              className={`${card} p-4`}
              data-testid="timeline-detail"
            >
              <p className="text-[11px] uppercase tracking-[0.06em] text-faint">
                {STAGE_LABEL[current.stage] ?? current.stage}
              </p>
              <h3 className="mt-0.5 text-[15px] font-semibold text-ink">{current.label}</h3>
              <dl className="mt-3 grid grid-cols-[132px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
                <dt className="text-faint">Duration</dt>
                <dd className="num text-ink">{duration(current.durationMs)}</dd>
                <dt className="text-faint">Recorded at</dt>
                <dd className="num text-ink">
                  {current.startedAt === null ? "not recorded" : dateText(current.startedAt)}
                </dd>
                {current.details.map((d) => (
                  <div key={d.label} className="contents">
                    <dt className="text-faint">{d.label}</dt>
                    <dd className="break-words text-ink">{d.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>
      )}
      {missing > 0 ? (
        <p className="mt-2 text-[12px] text-faint">
          {missing} stage{missing === 1 ? " has" : "s have"} no recorded duration. None is
          estimated. Bars compare recorded durations of the source run only.
        </p>
      ) : null}
    </Section>
  );
}
