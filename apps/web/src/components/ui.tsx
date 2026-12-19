import clsx from "clsx";
import { AlertTriangle, Info } from "lucide-react";
import type { ReactNode } from "react";
import type { Tone } from "@/lib/labels";

const TONES: Record<Tone, string> = {
  neutral: "border-line-strong text-mute",
  fail: "border-fail/40 bg-fail-dim/60 text-fail",
  warn: "border-warn/40 bg-warn-dim/60 text-warn",
  ok: "border-ok/40 bg-ok-dim/60 text-ok",
  accent: "border-accent/40 bg-accent-dim/70 text-accent",
};

/** A compact status label. The text carries the meaning. Color only supports it. */
export function Pill({
  tone = "neutral",
  children,
  title,
  className,
}: {
  tone?: Tone;
  children: ReactNode;
  title?: string | undefined;
  className?: string | undefined;
}) {
  return (
    <span
      title={title}
      className={clsx(
        "inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-px text-[11px] font-medium leading-[18px]",
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={clsx("font-mono text-[12px] text-mute", className)}>{children}</span>;
}

export function Section({
  id,
  letter,
  title,
  note,
  actions,
  children,
}: {
  id: string;
  letter?: string;
  title: string;
  note?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="mt-9 scroll-mt-28 border-t border-line pt-5 first-of-type:mt-2 first-of-type:border-t-0 sm:scroll-mt-20"
    >
      <header className="mb-4 flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h2
            id={`${id}-title`}
            className="flex items-baseline gap-2 text-[15px] font-semibold text-ink"
          >
            {letter === undefined ? null : (
              <span className="font-mono text-[11px] font-normal text-faint" aria-hidden="true">
                {letter}
              </span>
            )}
            {title}
          </h2>
          {note === undefined ? null : (
            <p className="mt-1 max-w-2xl text-[13px] text-mute">{note}</p>
          )}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

export function Notice({
  tone = "neutral",
  title,
  children,
}: {
  tone?: Tone;
  title?: string;
  children: ReactNode;
}) {
  const Icon = tone === "warn" || tone === "fail" ? AlertTriangle : Info;
  return (
    <div
      role={tone === "fail" ? "alert" : "note"}
      className={clsx("flex gap-2.5 rounded-md border px-3 py-2.5 text-[13px]", TONES[tone])}
    >
      <Icon size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 text-ink">
        {title === undefined ? null : <p className="font-medium">{title}</p>}
        <div className="text-mute [&_strong]:text-ink">{children}</div>
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
  headingLevel = 2,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  headingLevel?: 1 | 2;
}) {
  const Heading = headingLevel === 1 ? "h1" : "h2";
  return (
    <div className="rounded-md border border-dashed border-line-strong px-6 py-10 text-center">
      <Heading className="text-[14px] font-medium text-ink">{title}</Heading>
      {children === undefined ? null : (
        <div className="mx-auto mt-1 max-w-md text-[13px] text-mute">{children}</div>
      )}
      {action === undefined ? null : <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

/** A label above a value, with a visible fallback for a missing value. */
export function Fact({
  label,
  children,
  mono,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] uppercase tracking-[0.06em] text-faint">{label}</dt>
      <dd
        className={clsx("mt-0.5 break-words text-[13px] text-ink", mono && "font-mono text-[12px]")}
      >
        {children}
      </dd>
    </div>
  );
}

export const card = "rounded-md border border-line bg-surface";
