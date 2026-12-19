/** Formatting helpers. A missing value is shown as a dash and never as zero. */

export const DASH = "\u2014";

export function percent(rate: number | null | undefined, digits = 1): string {
  return rate === null || rate === undefined ? DASH : `${(rate * 100).toFixed(digits)}%`;
}

/** `65.0% (13/20)`. The numerator and denominator are always shown. */
export function rateText(r: { successes: number; total: number; rate: number | null }): string {
  return r.rate === null || r.total === 0
    ? `${DASH} (0/0)`
    : `${percent(r.rate)} (${r.successes}/${r.total})`;
}

export function intervalText(r: { low: number | null; high: number | null }): string {
  return r.low === null || r.high === null ? DASH : `${percent(r.low, 0)} to ${percent(r.high, 0)}`;
}

/** `+35.0 pp`, with an explicit sign so a drop is not mistaken for a gain. */
export function pp(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined) return DASH;
  const sign = value > 0 ? "+" : value < 0 ? "\u2212" : "";
  return `${sign}${Math.abs(value).toFixed(digits)} pp`;
}

export function ppInterval(low: number | null, high: number | null): string {
  if (low === null || high === null) return DASH;
  const f = (v: number): string => `${v < 0 ? "\u2212" : ""}${Math.abs(v).toFixed(1)}`;
  return `${f(low)} to ${f(high)} pp`;
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "not recorded";
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

export function count(n: number | null | undefined): string {
  return n === null || n === undefined ? DASH : n.toLocaleString("en-US");
}

/** A fixed, locale-independent date so server and browser agree. */
export function dateText(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return DASH;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return DASH;
  const d = new Date(t);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

export function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 12)}\u2026` : id;
}
