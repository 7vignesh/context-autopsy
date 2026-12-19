export const CONFIRM_FLAG = "--confirm-live";

export interface PilotArgs {
  readonly scenario: string | undefined;
  readonly confirmLive: boolean;
  /** An isolated database for this run. The default is the shared local database. */
  readonly db: string | undefined;
  /** Operator-defined workspace-relative files the model may create or modify. Empty: default. */
  readonly writeScope: readonly string[];
  /** Problems with the command line itself. Any problem stops the command. */
  readonly problems: readonly string[];
}

/** Strict parsing: an unknown flag, a repeated flag or a missing value is an error, never a guess. */
export function parsePilotArgs(argv: readonly string[]): PilotArgs {
  const problems: string[] = [];
  const seen = new Set<string>();
  let scenario: string | undefined;
  let db: string | undefined;
  const writeScope: string[] = [];
  let confirmLive = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === CONFIRM_FLAG) {
      if (seen.has(arg)) problems.push(`${arg} may be given only once`);
      seen.add(arg);
      confirmLive = true;
    } else if (arg === "--scenario" || arg === "--db" || arg === "--write-scope") {
      if (arg !== "--write-scope" && seen.has(arg)) problems.push(`${arg} may be given only once`);
      seen.add(arg);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) problems.push(`${arg} needs a value`);
      else {
        i += 1;
        if (arg === "--scenario") scenario = value;
        else if (arg === "--db") db = value;
        else writeScope.push(value);
      }
    } else problems.push(`unknown option "${arg.slice(0, 40)}"`);
  }
  return { scenario, confirmLive, db, writeScope, problems };
}

export interface PilotChecks {
  readonly args: PilotArgs;
  readonly scenarioIds: readonly string[];
  readonly sentryEnabled: boolean;
  /** Issues from validating the model configuration. */
  readonly llmIssues: readonly string[];
  readonly provider: string | undefined;
}

/**
 * Everything that must be true before the pilot may make a model request. An empty list is the
 * only case in which it proceeds. There is no fallback to another provider or model.
 */
export function pilotPreflightIssues(checks: PilotChecks): string[] {
  const issues: string[] = [...checks.args.problems];
  if (checks.args.scenario === undefined)
    issues.push("--scenario <id> is required: the pilot runs exactly one scenario");
  else if (!checks.scenarioIds.includes(checks.args.scenario))
    issues.push("unknown scenario ID (see benchmarks/scenarios)");
  if (!checks.args.confirmLive)
    issues.push(`${CONFIRM_FLAG} is required: this command calls the live Gemini API`);
  if (!checks.sentryEnabled) issues.push("SENTRY_DSN is required: the pilot must be traced");
  issues.push(...checks.llmIssues);
  if (checks.provider !== undefined && checks.provider !== "google") {
    issues.push(
      `LLM_PROVIDER must be google for the pilot (got "${checks.provider.slice(0, 20)}"); there is no provider fallback`,
    );
  }
  return issues;
}
