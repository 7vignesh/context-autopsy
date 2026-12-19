import type {
  BenchmarkOverview,
  InvestigationDetail,
  InvestigationSummary,
} from "@context-autopsy/dashboard-schema";

/** Why data could not be shown. The message is safe to display. */
export interface Failure {
  readonly kind: "unsupported_version" | "invalid" | "unavailable" | "not_found";
  readonly message: string;
}
export type Loaded<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Failure };

export interface SourceInfo {
  readonly mode: "demo" | "local";
  /** What the data is, in words. A demonstration dataset is always labelled SIMULATED. */
  readonly label: string;
  readonly generatedAt: string | null;
  readonly note: string;
}

/**
 * Everything the pages read. It is read-only and offers no query language: a page can ask for a
 * list, one investigation by ID, or the benchmark overview. Nothing else reaches the browser.
 */
export interface DataSource {
  info(): SourceInfo;
  list(): Promise<Loaded<InvestigationSummary[]>>;
  get(id: string): Promise<Loaded<InvestigationDetail>>;
  featuredId(): Promise<Loaded<string | null>>;
  benchmark(): Promise<Loaded<BenchmarkOverview | null>>;
  /** Investigations that have guard runs, for the guard analysis page. */
  withGuards(): Promise<Loaded<InvestigationDetail[]>>;
}
