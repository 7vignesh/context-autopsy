export const CONFIRM_FLAG = "--confirm-live";
export const MAX_CANDIDATES = 5;
export const MAX_REPETITIONS = 50;

export type InterventionKind = "remove" | "replace" | "add";

export interface ReplayArgs {
  readonly db: string | undefined;
  /** Copy the source database here first, then write the live results to the copy. */
  readonly outDb: string | undefined;
  readonly run: string | undefined;
  readonly candidates: readonly string[];
  readonly intervention: InterventionKind;
  readonly replacementFile: string | undefined;
  readonly addFile: string | undefined;
  readonly itemId: string | undefined;
  readonly repetitions: number;
  readonly repetitionsGiven: boolean;
  readonly seed: string;
  readonly maxTotalRequests: number | undefined;
  readonly confirmLive: boolean;
  readonly list: boolean;
}

export interface ParsedArgs {
  readonly args: ReplayArgs;
  /** Problems with the command line itself. Any problem stops the command. */
  readonly errors: readonly string[];
}

const VALUE_FLAGS = new Set([
  "--db",
  "--out-db",
  "--run",
  "--candidate",
  "--intervention",
  "--replacement-file",
  "--add-file",
  "--item-id",
  "--repetitions",
  "--seed",
  "--max-total-requests",
]);
const BOOLEAN_FLAGS = new Set([CONFIRM_FLAG, "--list"]);

function wholeNumber(text: string): number | undefined {
  return /^[0-9]{1,9}$/.test(text) ? Number(text) : undefined;
}

/** Strict parsing: an unknown flag, a missing value or a malformed number is an error, never a guess. */
export function parseReplayArgs(argv: readonly string[]): ParsedArgs {
  const errors: string[] = [];
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i] ?? "";
    if (BOOLEAN_FLAGS.has(flag)) flags.add(flag);
    else if (VALUE_FLAGS.has(flag)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) errors.push(`${flag} needs a value`);
      else {
        values.set(flag, [...(values.get(flag) ?? []), value]);
        i += 1;
      }
    } else errors.push(`unknown option "${flag.slice(0, 40)}"`);
  }
  const one = (flag: string): string | undefined => {
    const all = values.get(flag) ?? [];
    if (all.length > 1) errors.push(`${flag} may be given only once`);
    return all[0];
  };
  const intervention = one("--intervention") ?? "remove";
  if (!["remove", "replace", "add"].includes(intervention))
    errors.push("--intervention must be remove, replace or add");
  const repText = one("--repetitions");
  const repetitions = repText === undefined ? 3 : (wholeNumber(repText) ?? Number.NaN);
  if (
    repText !== undefined &&
    (Number.isNaN(repetitions) || repetitions < 1 || repetitions > MAX_REPETITIONS)
  )
    errors.push(`--repetitions must be a whole number from 1 to ${MAX_REPETITIONS}`);
  const maxText = one("--max-total-requests");
  const maxTotalRequests = maxText === undefined ? undefined : wholeNumber(maxText);
  if (maxText !== undefined && (maxTotalRequests === undefined || maxTotalRequests < 1))
    errors.push("--max-total-requests must be a whole number of at least 1");
  const candidates = values.get("--candidate") ?? [];
  if (candidates.length > MAX_CANDIDATES)
    errors.push(`at most ${MAX_CANDIDATES} --candidate values`);
  if (new Set(candidates).size !== candidates.length)
    errors.push("--candidate values must be different");
  for (const c of candidates)
    if (!/^[A-Za-z0-9._-]{1,64}@[0-9]{1,6}$/.test(c))
      errors.push(`--candidate "${c.slice(0, 30)}" is not a revision ID such as item-1@1`);
  const args: ReplayArgs = {
    db: one("--db"),
    outDb: one("--out-db"),
    run: one("--run"),
    candidates,
    intervention: (["remove", "replace", "add"].includes(intervention)
      ? intervention
      : "remove") as InterventionKind,
    replacementFile: one("--replacement-file"),
    addFile: one("--add-file"),
    itemId: one("--item-id"),
    repetitions: Number.isNaN(repetitions) ? 3 : repetitions,
    repetitionsGiven: repText !== undefined,
    seed: one("--seed") ?? "1",
    maxTotalRequests: maxTotalRequests,
    confirmLive: flags.has(CONFIRM_FLAG),
    list: flags.has("--list"),
  };
  if (!args.list) {
    if (args.run === undefined)
      errors.push("--run <run ID> is required: name the historical run to replay");
    if (args.intervention === "replace") {
      if (candidates.length === 0)
        errors.push("--intervention replace needs at least one --candidate");
      if (args.replacementFile === undefined)
        errors.push("--intervention replace needs --replacement-file");
    }
    if (args.intervention === "add") {
      if (args.addFile === undefined) errors.push("--intervention add needs --add-file");
      if (args.itemId === undefined) errors.push("--intervention add needs --item-id");
      if (candidates.length > 0) errors.push("--candidate does not apply to --intervention add");
    }
    if (args.intervention !== "replace" && args.replacementFile !== undefined)
      errors.push("--replacement-file only applies to --intervention replace");
    if (args.intervention !== "add" && (args.addFile !== undefined || args.itemId !== undefined))
      errors.push("--add-file and --item-id only apply to --intervention add");
    if (args.seed.length === 0 || args.seed.length > 64)
      errors.push("--seed must be 1 to 64 characters");
  }
  return { args, errors };
}

export interface LiveChecks {
  readonly args: ReplayArgs;
  readonly sentryEnabled: boolean;
  /** Problems with the model configuration. */
  readonly llmIssues: readonly string[];
  readonly provider: string | undefined;
  /** Provider and model that would be used for the replays. Undefined if not configured. */
  readonly configured: { readonly provider: string; readonly model: string } | undefined;
  readonly source: { readonly provider: string; readonly model: string; readonly mode: string };
  /** Differences between the source run and the replay settings. */
  readonly differences: readonly string[];
  /** Configured limits that are stricter than the source run's. They are never ignored. */
  readonly stricter?: readonly string[];
}

/**
 * Everything that must be true before any live model request. An empty list is the only case in
 * which the command may proceed. There is no fallback to another provider or model and no retry.
 */
export function liveIssues(checks: LiveChecks): string[] {
  const issues: string[] = [];
  const { args } = checks;
  if (!args.confirmLive)
    issues.push(`${CONFIRM_FLAG} is required: this command would call the live Gemini API`);
  if (args.maxTotalRequests === undefined)
    issues.push(
      "--max-total-requests <n> is required for a live run: the investigation-wide request ceiling",
    );
  if (args.intervention !== "add" && args.candidates.length === 0)
    issues.push("--candidate <revision> is required for a live run: name what to test");
  if (!checks.sentryEnabled)
    issues.push("SENTRY_DSN is required: a live investigation must be traced");
  issues.push(...checks.llmIssues);
  if (checks.provider !== undefined && checks.provider !== "google")
    issues.push(
      `LLM_PROVIDER must be google (got "${checks.provider.slice(0, 20)}"); there is no provider fallback`,
    );
  if (checks.source.mode !== "live")
    issues.push(
      `the source run was ${checks.source.mode}: a live replay of it would be mixed evidence and is not comparable`,
    );
  if (
    checks.configured !== undefined &&
    (checks.configured.provider !== checks.source.provider ||
      checks.configured.model !== checks.source.model)
  )
    issues.push(
      "the configured provider and model differ from the source run: replays would not be comparable",
    );
  for (const s of checks.stricter ?? []) issues.push(s);
  for (const d of checks.differences)
    if (!issues.some((i) => i.includes(d))) issues.push(`not comparable: ${d}`);
  return issues;
}

/** The limits a live replay would use: the source run's, lowered (never raised) by the configuration. */
export function liveBudgets(
  source: Readonly<
    Record<
      "maxModelCalls" | "maxToolCalls" | "maxTotalTokens" | "maxOutputTokens" | "timeoutMs",
      number
    >
  >,
  configured: { readonly maxOutputTokens: number; readonly timeoutMs: number },
): {
  readonly budgets: typeof source;
  readonly stricter: readonly string[];
} {
  const stricter: string[] = [];
  if (configured.maxOutputTokens < source.maxOutputTokens)
    stricter.push(
      `the configured output token limit (${configured.maxOutputTokens}) is below the source run's (${source.maxOutputTokens}): the replays would not be comparable`,
    );
  if (configured.timeoutMs < source.timeoutMs)
    stricter.push(
      `the configured timeout (${configured.timeoutMs} ms) is below the source run's (${source.timeoutMs} ms): the replays would not be comparable`,
    );
  return {
    budgets: {
      ...source,
      maxOutputTokens: Math.min(source.maxOutputTokens, configured.maxOutputTokens),
      timeoutMs: Math.min(source.timeoutMs, configured.timeoutMs),
    },
    stricter,
  };
}

const SAFE_ARGUMENT = /^[A-Za-z0-9_@%+=:,./-]+$/;

/**
 * Quotes one argument so that PowerShell, bash and Git Bash read it back unchanged: as is when it
 * is plainly safe, otherwise in single quotes. A value with a single quote or a control character
 * cannot be quoted for all of them, so it is refused instead of being guessed at.
 */
export function shellQuote(value: string): string {
  if (SAFE_ARGUMENT.test(value)) return value;
  // eslint-disable-next-line no-control-regex
  if (value === "" || value.includes("'") || /[\u0000-\u001f]/.test(value))
    throw new Error("This value cannot be quoted safely for every shell");
  return `'${value}'`;
}

/** Windows paths use forward slashes in the printed command: every shell and Node accept them. */
export function portablePath(path: string, platform: string = process.platform): string {
  return platform === "win32" ? path.replaceAll("\\", "/") : path;
}

export interface LiveCommandParts {
  readonly run: string;
  readonly db: string | undefined;
  readonly outDb: string | undefined;
  readonly intervention: InterventionKind;
  readonly candidates: readonly string[];
  readonly replacementFile: string | undefined;
  readonly addFile: string | undefined;
  readonly itemId: string | undefined;
  readonly repetitions: number;
  readonly seed: string;
  readonly maxTotalRequests: number;
}

/**
 * The command that repeats a dry run live. It carries every setting that shaped the plan, so
 * parsing it gives back the same plan. Returns undefined, with the reason, if a value cannot be
 * quoted safely.
 */
export function buildLiveCommand(
  parts: LiveCommandParts,
  platform: string = process.platform,
): { command: string } | { problem: string } {
  const flags: [string, string | undefined][] = [
    ["--db", parts.db === undefined ? undefined : portablePath(parts.db, platform)],
    ["--run", parts.run],
    ["--intervention", parts.intervention],
    ...parts.candidates.map((c): [string, string] => ["--candidate", c]),
    [
      "--replacement-file",
      parts.replacementFile === undefined
        ? undefined
        : portablePath(parts.replacementFile, platform),
    ],
    ["--add-file", parts.addFile === undefined ? undefined : portablePath(parts.addFile, platform)],
    ["--item-id", parts.itemId],
    ["--repetitions", String(parts.repetitions)],
    ["--seed", parts.seed],
    ["--max-total-requests", String(parts.maxTotalRequests)],
    ["--out-db", parts.outDb === undefined ? undefined : portablePath(parts.outDb, platform)],
  ];
  try {
    const text = flags
      .flatMap(([flag, value]) => (value === undefined ? [] : [`${flag} ${shellQuote(value)}`]))
      .join(" ");
    return { command: `pnpm lab:replay ${text} ${CONFIRM_FLAG}` };
  } catch {
    return {
      problem:
        "A path or value contains a character that cannot be quoted safely for every shell. Write the command by hand with the same options.",
    };
  }
}
