export const DEFAULT_RELEASE = "context-autopsy@0.1.0-p1";

export interface TelemetryConfig {
  /** False when no DSN is configured. Disabled telemetry never contacts Sentry. */
  readonly enabled: boolean;
  readonly dsn?: string;
  readonly tracesSampleRate: number;
  readonly environment: string;
  readonly release: string;
}

export class TelemetryConfigError extends Error {
  readonly issues: readonly string[];
  constructor(issues: readonly string[]) {
    super(`Invalid telemetry configuration: ${issues.join("; ")}`);
    this.name = "TelemetryConfigError";
    this.issues = issues;
  }
}

export type Env = Readonly<Record<string, string | undefined>>;

function blank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

function isValidDsn(dsn: string): boolean {
  try {
    const url = new URL(dsn);
    return (url.protocol === "https:" || url.protocol === "http:") && url.username !== "";
  } catch {
    return false;
  }
}

/**
 * Reads and validates Sentry settings. Error messages name variables and never echo values,
 * because the DSN is treated as a secret.
 */
export function loadTelemetryConfig(env: Env): TelemetryConfig {
  const issues: string[] = [];

  const dsn = blank(env["SENTRY_DSN"]);
  if (dsn !== undefined) {
    if (!isValidDsn(dsn)) issues.push("SENTRY_DSN is not a valid DSN URL");
  }

  let tracesSampleRate = 1.0;
  const rawRate = blank(env["SENTRY_TRACES_SAMPLE_RATE"]);
  if (rawRate !== undefined) {
    const parsed = Number(rawRate);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
      issues.push("SENTRY_TRACES_SAMPLE_RATE must be a number between 0 and 1");
    } else {
      tracesSampleRate = parsed;
    }
  }

  const environment = blank(env["SENTRY_ENVIRONMENT"]) ?? "development";
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(environment)) {
    issues.push("SENTRY_ENVIRONMENT may only contain letters, digits, '.', '_' and '-' (max 64)");
  }

  const release = blank(env["SENTRY_RELEASE"]) ?? DEFAULT_RELEASE;

  if (issues.length > 0) throw new TelemetryConfigError(issues);

  return {
    enabled: dsn !== undefined,
    ...(dsn !== undefined ? { dsn } : {}),
    tracesSampleRate,
    environment,
    release,
  };
}
