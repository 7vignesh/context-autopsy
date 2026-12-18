"use client";

import clsx from "clsx";
import { useState } from "react";
import type { InvestigationDetail, ContextItemView } from "@context-autopsy/dashboard-schema";
import { dateText, DASH } from "@/lib/format";
import { highlightParts } from "@/lib/highlight";
import { CONDITION_LABEL, evidenceLabel } from "@/lib/labels";
import { Mono, Notice, Pill, Section, card } from "../ui";

type Context = InvestigationDetail["context"];

function Score({ item }: { item: ContextItemView }) {
  const s = item.suspicion;
  if (s === null) return <span className="text-[12px] text-faint">not scored</span>;
  return (
    <span
      className="flex items-center gap-2"
      title="Rule-based suspicion score from 0 to 1. A hypothesis, not a finding."
    >
      <span className="h-1.5 w-16 rounded-sm bg-line" aria-hidden="true">
        <span
          className="block h-1.5 rounded-sm bg-accent"
          style={{ width: `${Math.round(s.score * 100)}%` }}
        />
      </span>
      <span className="num text-[12px] text-ink">{s.score.toFixed(2)}</span>
      <span className="text-[12px] text-faint">rank {s.rank}</span>
    </span>
  );
}

function Highlighted({ text, identifiers }: { text: string; identifiers: readonly string[] }) {
  return (
    <>
      {highlightParts(text, identifiers).map((p, i) =>
        p.hit ? (
          <mark key={i} className="ident">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

function ItemPanel({
  item,
  identifiers,
}: {
  item: ContextItemView;
  identifiers: readonly string[];
}) {
  return (
    <div className={`${card} min-w-0 p-3.5`} data-testid="compare-panel">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[13px] text-ink">{item.revisionId}</span>
        <Pill>{item.sourceType}</Pill>
        {item.supersededBy === null ? null : (
          <Pill tone="warn">superseded by {item.supersededBy}</Pill>
        )}
      </div>
      <p className="mt-2.5 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-ink">
        <Highlighted text={item.content} identifiers={identifiers} />
        {item.contentTruncated ? <span className="text-faint"> (shortened)</span> : null}
      </p>
      <dl className="mt-3 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1 border-t border-line pt-2.5 text-[12px]">
        <dt className="text-faint">Position</dt>
        <dd className="num text-ink">{item.position} in the delivered context</dd>
        <dt className="text-faint">Source</dt>
        <dd className="break-all font-mono text-mute">
          {item.sourceRef === "" ? DASH : item.sourceRef}
        </dd>
        <dt className="text-faint">Namespace</dt>
        <dd className="text-ink">{item.project === "" ? DASH : item.project}</dd>
        <dt className="text-faint">Revision</dt>
        <dd className="num text-ink">
          {item.revisionNumber}, created {dateText(item.createdAt)}
        </dd>
        <dt className="text-faint">Valid</dt>
        <dd className="text-ink">
          {item.validFrom === null && item.validUntil === null
            ? "No window set"
            : `${dateText(item.validFrom)} to ${dateText(item.validUntil)}`}
        </dd>
        <dt className="text-faint">Content hash</dt>
        <dd className="font-mono text-mute">{item.contentHash}</dd>
      </dl>
      {item.suspicion === null ? null : (
        <div className="mt-2.5 border-t border-line pt-2.5">
          <p className="text-[11px] uppercase tracking-[0.06em] text-faint">Why it is suspected</p>
          <ul className="mt-1 space-y-1 text-[12.5px] text-mute">
            {item.suspicion.signals.length === 0 ? (
              <li>No rule fired. It was selected by an operator.</li>
            ) : (
              item.suspicion.signals.map((s, i) => (
                <li key={i}>
                  <span className="font-mono text-[11px] text-faint">{s.kind}</span> {s.explanation}
                </li>
              ))
            )}
          </ul>
        </div>
      )}
      {item.replay.length === 0 ? null : (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-line pt-2.5">
          <span className="text-[11px] uppercase tracking-[0.06em] text-faint">
            Replay evidence
          </span>
          {item.replay.map((r) => {
            const e = evidenceLabel(r.evidence);
            return (
              <Pill key={r.conditionId} tone={e.tone}>
                {CONDITION_LABEL[r.type] ?? r.type}: {e.text}
              </Pill>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ContextEvidence({ context }: { context: Context }) {
  const { items, conflicts, excluded, ranking } = context;
  const first = conflicts[0];
  const [chosen, setChosen] = useState<string[]>(first === undefined ? [] : [first.a, first.b]);

  const toggle = (id: string): void =>
    setChosen((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].slice(-2),
    );

  const picked = chosen
    .map((id) => items.find((i) => i.revisionId === id))
    .filter((i): i is ContextItemView => i !== undefined);
  const pair =
    picked.length === 2
      ? conflicts.find(
          (c) =>
            (c.a === picked[0]?.revisionId && c.b === picked[1]?.revisionId) ||
            (c.b === picked[0]?.revisionId && c.a === picked[1]?.revisionId),
        )
      : undefined;
  const identifiersFor = (item: ContextItemView): readonly string[] => {
    if (pair === undefined) return [];
    return item.revisionId === pair.a ? pair.identifiersA : pair.identifiersB;
  };

  const scored = items
    .filter((i) => i.suspicion !== null)
    .sort((a, b) => (b.suspicion?.score ?? 0) - (a.suspicion?.score ?? 0));
  const top = scored[0]?.suspicion?.score;
  const second = scored[1]?.suspicion?.score;
  const close = top !== undefined && second !== undefined && top - second <= 0.1;

  return (
    <Section
      id="context"
      letter="C"
      title="What the agent was given"
      note="The context items that were selected for the model, in the order they were delivered. Suspicion scores come from simple rules and are hypotheses to test, not findings."
    >
      {context.integrity === "unavailable" ? (
        <Notice tone="warn" title="The delivered context is not shown">
          {context.note ?? "The stored context could not be verified."}
        </Notice>
      ) : items.length === 0 ? (
        <Notice title="No context was delivered">The run received no retrieved context.</Notice>
      ) : (
        <>
          {ranking?.ambiguousTop === true || close ? (
            <div className="mb-3">
              <Notice tone="warn" title="The ranking cannot separate the top suspects">
                {ranking?.ambiguousTop === true
                  ? "The two best candidates have the same score, so their order is arbitrary. "
                  : "The two best candidates score within 0.10 of each other. "}
                Use the replay results below, which test each item directly.
              </Notice>
            </div>
          ) : null}
          <ul className={`${card} divide-y divide-line`} aria-label="Delivered context items">
            {items.map((item) => {
              const on = chosen.includes(item.revisionId);
              return (
                <li
                  key={item.revisionId}
                  className={clsx(
                    "grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 px-3 py-2.5 sm:grid-cols-[auto_minmax(0,1fr)_auto]",
                    on && "bg-raised",
                  )}
                >
                  <input
                    id={`compare-${item.revisionId}`}
                    type="checkbox"
                    checked={on}
                    onChange={() => toggle(item.revisionId)}
                    className="mt-1 size-4 accent-[var(--color-accent)]"
                  />
                  <label htmlFor={`compare-${item.revisionId}`} className="min-w-0 cursor-pointer">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="num font-mono text-[11px] text-faint">#{item.position}</span>
                      <span className="font-mono text-[13px] text-ink">{item.revisionId}</span>
                      <Pill>{item.sourceType}</Pill>
                      <span className="text-[12px] text-faint">
                        {item.project === "" ? "" : item.project}
                      </span>
                      {item.replay.map((r) => {
                        const e = evidenceLabel(r.evidence);
                        return (
                          <Pill key={r.conditionId} tone={e.tone}>
                            {CONDITION_LABEL[r.type] ?? r.type}: {e.text}
                          </Pill>
                        );
                      })}
                    </span>
                    <span className="mt-0.5 line-clamp-1 block text-[12.5px] text-mute">
                      {item.content}
                    </span>
                    <span className="sr-only"> Select to compare</span>
                  </label>
                  <div className="col-start-2 mt-1.5 sm:col-start-3 sm:row-start-1 sm:mt-0 sm:self-center">
                    <Score item={item} />
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="mt-1.5 text-[12px] text-faint">
            Tick up to two items to compare them side by side.
          </p>

          <div className="mt-4" aria-live="polite">
            {picked.length === 0 ? null : (
              <>
                {pair === undefined ? null : (
                  <p className="mb-2 text-[13px] text-mute" data-testid="conflict-summary">
                    These two name different identifiers for the same topic:{" "}
                    <Mono className="text-ink">{pair.identifiersA.join(", ") || DASH}</Mono> against{" "}
                    <Mono className="text-ink">{pair.identifiersB.join(", ") || DASH}</Mono>. The
                    text alone does not say which one is right.
                  </p>
                )}
                <div className={clsx("grid gap-3", picked.length === 2 && "md:grid-cols-2")}>
                  {picked.map((item) => (
                    <ItemPanel
                      key={item.revisionId}
                      item={item}
                      identifiers={identifiersFor(item)}
                    />
                  ))}
                </div>
              </>
            )}
          </div>

          {excluded.length === 0 ? null : (
            <details className="mt-4 text-[13px]">
              <summary className="cursor-pointer text-mute hover:text-ink">
                {excluded.length} item{excluded.length === 1 ? " was" : "s were"} retrieved but left
                out before delivery
              </summary>
              <ul className="mt-1.5 space-y-1">
                {excluded.map((e) => (
                  <li key={e.revisionId} className="flex flex-wrap gap-2 text-mute">
                    <span className="font-mono text-[12px] text-ink">{e.revisionId}</span>
                    <span>{e.reason.replaceAll("_", " ")}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </Section>
  );
}
