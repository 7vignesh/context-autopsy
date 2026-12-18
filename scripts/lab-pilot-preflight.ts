export const CONFIRM_FLAG = "--confirm-live";

export interface PilotArgs {
  readonly scenario: string | undefined;
  readonly confirmLive: boolean;
}

export function parsePilotArgs(argv: readonly string[]): PilotArgs {
  const index = argv.indexOf("--scenario");
  const value = index >= 0 ? argv[index + 1] : undefined;
  return {
    scenario: value !== undefined && !value.startsWith("--") ? value : undefined,
    confirmLive: argv.includes(CONFIRM_FLAG),
  };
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
  const issues: string[] = [];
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
