export interface NormalizedUsage {
  /** Undefined means the provider did not report the value. It is never defaulted to zero. */
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly totalTokens: number | undefined;
}

export interface RawUsage {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly totalTokens?: number | undefined;
}

function valid(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function normalizeUsage(raw: RawUsage | undefined): NormalizedUsage {
  const inputTokens = valid(raw?.inputTokens) ? raw.inputTokens : undefined;
  const outputTokens = valid(raw?.outputTokens) ? raw.outputTokens : undefined;
  const reportedTotal = valid(raw?.totalTokens) ? raw.totalTokens : undefined;
  const totalTokens =
    reportedTotal ??
    (inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens + outputTokens
      : undefined);
  return { inputTokens, outputTokens, totalTokens };
}

/**
 * Sums per-call usage. If any call lacks a value, the aggregate for that field is unknown
 * rather than a partial sum.
 */
export function sumUsage(items: readonly NormalizedUsage[]): NormalizedUsage {
  if (items.length === 0) {
    return { inputTokens: undefined, outputTokens: undefined, totalTokens: undefined };
  }
  const total = (pick: (u: NormalizedUsage) => number | undefined): number | undefined => {
    let sum = 0;
    for (const item of items) {
      const value = pick(item);
      if (value === undefined) return undefined;
      sum += value;
    }
    return sum;
  };
  return {
    inputTokens: total((u) => u.inputTokens),
    outputTokens: total((u) => u.outputTokens),
    totalTokens: total((u) => u.totalTokens),
  };
}

export interface PriceTable {
  readonly inputUsdPerMillionTokens: number;
  readonly outputUsdPerMillionTokens: number;
}

/**
 * Returns an estimate, or undefined when tokens or prices are unknown.
 * The result is an estimate from a caller-supplied table, not a billed amount.
 */
export function estimateCostUsd(
  usage: NormalizedUsage,
  prices: PriceTable | undefined,
): number | undefined {
  if (prices === undefined || usage.inputTokens === undefined || usage.outputTokens === undefined) {
    return undefined;
  }
  return (
    (usage.inputTokens * prices.inputUsdPerMillionTokens +
      usage.outputTokens * prices.outputUsdPerMillionTokens) /
    1_000_000
  );
}
