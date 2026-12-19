/**
 * Opt-in, experiment-specific pacing at the model-request boundary. A pacer is shared across
 * every run of an experiment, so the limit holds across the whole experiment, not only within
 * one run. It is never enabled by default and it never retries or drops a request.
 */
export const DEFAULT_PACING_WINDOW_MS = 60_000;

export interface RequestPacerOptions {
  /** Target maximum number of request starts in the rolling window. At least 1. */
  readonly maxRequestsPerMinute: number;
  /** Rolling window length. Defaults to 60000 ms. */
  readonly windowMs?: number;
  /** Injectable clock in milliseconds, for offline tests. Defaults to Date.now. */
  readonly now?: () => number;
  /** Injectable wait, for offline tests. Defaults to a setTimeout that observes the signal. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface PacingAcquisition {
  /** Deliberate wait before the request was allowed to start. */
  readonly waitMs: number;
  readonly startedAt: number;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason ?? new Error("aborted"));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Smoothly spaces request starts by at least `ceil(windowMs / maxRequestsPerMinute)` ms. That
 * guarantees at most `maxRequestsPerMinute` starts in any rolling `windowMs` window. Acquisitions
 * are serialized, so concurrent callers keep their order and cannot both claim the same slot.
 */
export class RequestPacer {
  readonly maxRequestsPerMinute: number;
  readonly windowMs: number;
  readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private lastStart: number | undefined;
  private tail: Promise<void> = Promise.resolve();
  private readonly startsList: number[] = [];

  constructor(options: RequestPacerOptions) {
    const windowMs = options.windowMs ?? DEFAULT_PACING_WINDOW_MS;
    if (
      !Number.isSafeInteger(options.maxRequestsPerMinute) ||
      options.maxRequestsPerMinute < 1 ||
      options.maxRequestsPerMinute > 100_000
    ) {
      throw new Error("maxRequestsPerMinute must be a positive whole number");
    }
    if (!Number.isSafeInteger(windowMs) || windowMs < 1) {
      throw new Error("windowMs must be a positive whole number");
    }
    this.maxRequestsPerMinute = options.maxRequestsPerMinute;
    this.windowMs = windowMs;
    this.minIntervalMs = Math.ceil(windowMs / options.maxRequestsPerMinute);
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  /** Start timestamps of requests admitted so far, in clock order. Read-only copy. */
  get starts(): readonly number[] {
    return [...this.startsList];
  }

  /**
   * Waits for a request slot and records the start. Throws without reserving a slot if the signal
   * is aborted before the request starts.
   */
  acquire(signal?: AbortSignal): Promise<PacingAcquisition> {
    const run = this.tail.then(() => this.acquireNow(signal));
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async acquireNow(signal?: AbortSignal): Promise<PacingAcquisition> {
    const aborted = (): boolean => signal !== undefined && signal.aborted;
    if (aborted()) throw signal?.reason ?? new Error("aborted");
    const first = this.now();
    const earliest = this.lastStart === undefined ? first : this.lastStart + this.minIntervalMs;
    const target = Math.max(first, earliest);
    let remaining = target - first;
    while (remaining > 0) {
      await this.sleep(remaining, signal);
      if (aborted()) throw signal?.reason ?? new Error("aborted");
      remaining = target - this.now();
    }
    const startedAt = this.now();
    this.lastStart = startedAt;
    this.startsList.push(startedAt);
    return { waitMs: startedAt - first, startedAt };
  }
}

export interface PacingCheckOptions {
  readonly maxRequestsPerMinute: number;
  readonly windowMs?: number;
  /** Minimum spacing to enforce. Defaults to ceil(windowMs / maxRequestsPerMinute). */
  readonly minIntervalMs?: number;
}

export interface PacingCheck {
  readonly requests: number;
  readonly minSpacingMs: number | undefined;
  /** Largest number of starts in any rolling window of length windowMs. */
  readonly maxInWindow: number;
  readonly maxRequestsPerMinute: number;
  readonly windowMs: number;
  readonly ok: boolean;
}

/** Measures recorded request starts against the pacing limit. Pure; no clock or I/O. */
export function checkPacing(starts: readonly number[], options: PacingCheckOptions): PacingCheck {
  const windowMs = options.windowMs ?? DEFAULT_PACING_WINDOW_MS;
  const requiredSpacing =
    options.minIntervalMs ?? Math.ceil(windowMs / options.maxRequestsPerMinute);
  const sorted = [...starts].sort((a, b) => a - b);
  let maxInWindow = 0;
  let left = 0;
  for (let right = 0; right < sorted.length; right += 1) {
    while ((sorted[right] ?? 0) - (sorted[left] ?? 0) >= windowMs) left += 1;
    maxInWindow = Math.max(maxInWindow, right - left + 1);
  }
  let minSpacingMs: number | undefined;
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = (sorted[i] ?? 0) - (sorted[i - 1] ?? 0);
    minSpacingMs = minSpacingMs === undefined ? gap : Math.min(minSpacingMs, gap);
  }
  return {
    requests: sorted.length,
    minSpacingMs,
    maxInWindow,
    maxRequestsPerMinute: options.maxRequestsPerMinute,
    windowMs,
    ok:
      maxInWindow <= options.maxRequestsPerMinute &&
      (minSpacingMs === undefined || minSpacingMs >= requiredSpacing),
  };
}
