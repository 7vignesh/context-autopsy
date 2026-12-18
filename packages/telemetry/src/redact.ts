import { homedir } from "node:os";

/** Placeholder written in place of removed or masked data. */
export const REDACTED = "[redacted]";

const SECRET_PATTERNS: readonly RegExp[] = [
  /AIza[0-9A-Za-z_-]{35}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /https?:\/\/[0-9a-f]{16,}(?::[0-9a-f]*)?@[^\s"'<>]+/gi,
  /([?&](?:key|api[_-]?key|apikey|token|access_token|auth)=)[^&\s"']+/gi,
  /(\b(?:x-goog-api-key|authorization|api-key|x-api-key)\s*[:=]\s*)[^\s,;"']+/gi,
];

const WINDOWS_USER_DIR = /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'<>|]+/gi;
const POSIX_USER_DIR = /(?:\/home|\/Users)\/[^/\s"'<>]+/g;

/** Environment variable names whose values must never appear in outgoing telemetry. */
export const SECRET_ENV_NAMES: readonly string[] = [
  "SENTRY_DSN",
  "OPENAI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
];

export function collectSecretValues(env: Readonly<Record<string, string | undefined>>): string[] {
  const values: string[] = [];
  for (const name of SECRET_ENV_NAMES) {
    const value = env[name]?.trim();
    if (value !== undefined && value.length >= 8) values.push(value);
  }
  return values;
}

type ValueRule = (value: unknown) => boolean;

const matches =
  (pattern: RegExp): ValueRule =>
  (value) =>
    typeof value === "string" && pattern.test(value);
const oneOf =
  (...allowed: string[]): ValueRule =>
  (value) =>
    typeof value === "string" && allowed.includes(value);
const count: ValueRule = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const flag: ValueRule = (value) => typeof value === "boolean";
/** A percentage from 0 to 100. */
const percent: ValueRule = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
/** A signed percentage-point effect: finite and within -100 to 100. */
const signedPercent: ValueRule = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= -100 && value <= 100;

const ID = matches(/^[A-Za-z0-9_-]{1,64}$/);
const NAME = matches(/^[A-Za-z0-9._:/-]{1,100}$/);
const LABEL = matches(/^[a-z0-9_.-]{1,64}$/);
const HEX_ID = matches(/^[0-9a-f]{16,32}$/);
const VERSION = matches(/^[A-Za-z0-9._+-]{1,40}$/);
const RELEASE = matches(/^[A-Za-z0-9._@+:/-]{1,100}$/);
const FAILURE_CLASS = matches(/^[a-z_]{1,40}$/);

/**
 * The complete set of span, log, and metric attributes allowed to leave the process.
 * Each key is listed explicitly with a rule for its value, so a new or unexpected
 * attribute is dropped even if it uses a `sentry.`, `gen_ai.usage.` or `context_autopsy.`
 * prefix. A value that fails its rule is dropped too.
 */
export const ALLOWED_ATTRIBUTES: Readonly<Record<string, ValueRule>> = Object.freeze({
  // Sentry trace structure
  "sentry.op": LABEL,
  "sentry.origin": LABEL,
  "sentry.release": RELEASE,
  "sentry.environment": matches(/^[A-Za-z0-9._-]{1,64}$/),
  "sentry.segment.id": HEX_ID,
  "sentry.segment.name": matches(/^[A-Za-z0-9_.: -]{1,100}$/),
  "sentry.segment.name.source": LABEL,
  "sentry.sample_rate": count,
  "sentry.trace_lifecycle": LABEL,
  "sentry.sdk.name": matches(/^[A-Za-z0-9._-]{1,60}$/),
  "sentry.sdk.version": VERSION,
  "sentry.timestamp.sequence": count,
  // Sentry AI semantic conventions
  "gen_ai.operation.name": LABEL,
  "gen_ai.provider.name": NAME,
  "gen_ai.system": NAME,
  "gen_ai.request.model": NAME,
  "gen_ai.response.model": NAME,
  "gen_ai.request.max_tokens": count,
  "gen_ai.conversation.id": ID,
  "gen_ai.tool.name": matches(/^[A-Za-z0-9_.-]{1,64}$/),
  "gen_ai.tool.call.id": matches(/^[A-Za-z0-9_.:-]{1,100}$/),
  "gen_ai.response.streaming": flag,
  "gen_ai.response.finish_reasons": matches(/^\[("[a-z_-]{1,30}"(,"[a-z_-]{1,30}"){0,4})?\]$/),
  "gen_ai.usage.input_tokens": count,
  "gen_ai.usage.output_tokens": count,
  "gen_ai.usage.total_tokens": count,
  "gen_ai.usage.input_tokens.cached": count,
  "gen_ai.usage.output_tokens.reasoning": count,
  // Vercel AI integration metadata
  "vercel.ai.model.provider": NAME,
  "vercel.ai.operationId": matches(/^[A-Za-z0-9_.]{1,60}$/),
  "vercel.ai.settings.maxRetries": count,
  // Context Autopsy run metadata
  "context_autopsy.run_id": ID,
  "context_autopsy.conversation_id": ID,
  "context_autopsy.scenario": NAME,
  "context_autopsy.provider": NAME,
  "context_autopsy.model": NAME,
  "context_autopsy.outcome": oneOf("success", "failure"),
  "context_autopsy.verification": oneOf("passed", "failed", "not_run"),
  "context_autopsy.failure_class": FAILURE_CLASS,
  "context_autopsy.files_changed": count,
  "context_autopsy.stop_reason": oneOf(
    "completed",
    "model_call_budget",
    "token_budget",
    "tool_budget",
    "output_limit",
    "other",
    "error",
  ),
  "context_autopsy.token_budget_overshoot": flag,
  "context_autopsy.context.candidates": count,
  "context_autopsy.context.included": count,
  "context_autopsy.context.excluded": count,
  "context_autopsy.context.deduplicated": count,
  "context_autopsy.context.assembly_chars": count,
  "context_autopsy.context.retrieval_ms": count,
  "context_autopsy.context.requests_with_context": count,
  // Opaque random IDs only: never content hashes, which can reveal low-entropy data.
  "context_autopsy.context.snapshot_id": matches(/^asm_[0-9a-f-]{36}$/),
  "context_autopsy.context.retrieval_id": matches(/^ret_[0-9a-f-]{36}$/),
  "context_autopsy.lab.family": oneOf("stale", "contradictory", "cross_project", "clean_control"),
  // Opaque scenario identifier assigned in the catalog, not the descriptive scenario name.
  "context_autopsy.lab.scenario_id": matches(/^scn_[a-z0-9]{6,12}$/),
  "context_autopsy.lab.verification": oneOf("PASS", "FAIL", "INCONCLUSIVE"),
  "context_autopsy.lab.checks_passed": count,
  "context_autopsy.lab.checks_failed": count,
  "context_autopsy.lab.verification_ms": count,
  "context_autopsy.lab.failure_category": FAILURE_CLASS,
  "context_autopsy.lab.outcome_class": oneOf(
    "verified_pass",
    "semantic_failure",
    "incomplete_run",
    "infrastructure_error",
  ),
  "context_autopsy.lab.fault_exposure": oneOf(
    "none",
    "not_retrieved",
    "retrieved_excluded",
    "selected",
    "attempted",
    "response_received",
  ),
  "context_autopsy.lab.fault_attempted": flag,
  "context_autopsy.lab.verifier_version": VERSION,
  "context_autopsy.model_calls": count,
  "context_autopsy.tool_calls": count,
  "context_autopsy.usage.known": flag,
  "context_autopsy.usage.input_tokens": count,
  "context_autopsy.usage.output_tokens": count,
  "context_autopsy.usage.total_tokens": count,
  "context_autopsy.cost.estimated_usd": count,
  "context_autopsy.cost.kind": oneOf("estimated"),
  // Context guards. Counts, percentages and fixed labels only: never memory text, revision IDs,
  // correction text, prompts, paths or evidence.
  "context_autopsy.guard.mode": oneOf("none", "basic", "enhanced"),
  "context_autopsy.guard.policy_version": matches(/^[a-z0-9][a-z0-9._@-]{0,39}$/),
  "context_autopsy.guard.items_evaluated": count,
  "context_autopsy.guard.allowed": count,
  "context_autopsy.guard.warned": count,
  "context_autopsy.guard.demoted": count,
  "context_autopsy.guard.excluded": count,
  "context_autopsy.guard.upstream_excluded": count,
  "context_autopsy.guard.conflicts": count,
  "context_autopsy.guard.ambiguities": count,
  "context_autopsy.guard.evidence_available": flag,
  "context_autopsy.guard.evidence_records": count,
  "context_autopsy.guard.payload_reduction_pct": percent,
  "context_autopsy.guard.payload_changed": flag,
  "context_autopsy.guard.latency_ms": count,
  "context_autopsy.guard.recommendations": count,
  // Investigations. Aggregates, opaque IDs and fixed labels only: never memory or correction
  // contents, paths, prompts, patches, tool arguments, hashes or verifier observations.
  "context_autopsy.investigation.id": matches(/^inv_[0-9a-f-]{36}$/),
  "context_autopsy.investigation.phase": oneOf(
    "source_reconstruction",
    "candidate_analysis",
    "intervention_preparation",
    "attribution",
  ),
  "context_autopsy.investigation.state": oneOf("completed", "partial", "cancelled"),
  "context_autopsy.investigation.intervention_type": oneOf("baseline", "remove", "replace", "add"),
  "context_autopsy.investigation.repetition": count,
  "context_autopsy.investigation.run_index": count,
  "context_autopsy.investigation.planned_runs": count,
  "context_autopsy.investigation.attempted_runs": count,
  "context_autopsy.investigation.completed_runs": count,
  "context_autopsy.investigation.conclusive_runs": count,
  "context_autopsy.investigation.inconclusive_runs": count,
  "context_autopsy.investigation.infrastructure_errors": count,
  "context_autopsy.investigation.cancelled_runs": count,
  "context_autopsy.investigation.conditions": count,
  "context_autopsy.investigation.candidates": count,
  "context_autopsy.investigation.candidates_insufficient": flag,
  "context_autopsy.investigation.comparable": flag,
  "context_autopsy.investigation.evidence": oneOf("simulated", "live", "mixed"),
  "context_autopsy.investigation.diagnostic": flag,
  "context_autopsy.investigation.baseline_fidelity": oneOf("passed", "failed", "not_evaluated"),
  "context_autopsy.investigation.matched_settings": oneOf("passed", "failed", "not_evaluated"),
  "context_autopsy.investigation.verdict": oneOf("PASS", "FAIL", "INCONCLUSIVE"),
  "context_autopsy.investigation.outcome_class": oneOf(
    "verified_pass",
    "semantic_failure",
    "incomplete_run",
    "infrastructure_error",
  ),
  "context_autopsy.investigation.effect_pp": signedPercent,
  "context_autopsy.investigation.operational_effect_pp": signedPercent,
  "context_autopsy.investigation.assessment": oneOf(
    "supported_improvement",
    "supported_decline",
    "observed_improvement_uncertain",
    "observed_decline_uncertain",
    "no_difference_observed",
    "insufficient_data",
  ),
  "context_autopsy.investigation.model_requests": count,
  "context_autopsy.investigation.input_tokens": count,
  "context_autopsy.investigation.output_tokens": count,
  "context_autopsy.investigation.duration_ms": count, // Metric and log dimensions
  status: oneOf("success", "failure"),
  verification: oneOf("passed", "failed", "not_run"),
});

/** Run attributes callers may attach. Anything else is rejected before it reaches telemetry. */
export const RUN_ATTRIBUTE_KEYS = ["scenario", "provider", "model"] as const;

export function isValidRunAttribute(key: string, value: unknown): boolean {
  return (RUN_ATTRIBUTE_KEYS as readonly string[]).includes(key) && NAME(value);
}

const SAFE_SPAN_NAME = /^[A-Za-z0-9_.:/ -]{1,120}$/;

export interface Scrubber {
  scrubString(value: string): string;
  /** Keeps only explicitly allowed attributes whose values pass their rule. */
  sanitizeAttributes(attributes: Record<string, unknown>): Record<string, unknown>;
  sanitizeSpanName(name: string): string;
}

export function createScrubber(secretValues: readonly string[] = []): Scrubber {
  const literals = [...new Set(secretValues.filter((v) => v.length >= 8))].sort(
    (a, b) => b.length - a.length,
  );
  const privateDirs = [...new Set([safeHome(), process.cwd()])]
    .filter((dir): dir is string => dir !== undefined && dir.length > 3)
    .sort((a, b) => b.length - a.length);

  function scrubString(value: string): string {
    let out = value;
    for (const secret of literals) out = out.split(secret).join(REDACTED);
    for (const pattern of SECRET_PATTERNS) {
      out = out.replace(pattern, (_match, prefix: unknown) =>
        typeof prefix === "string" ? `${prefix}${REDACTED}` : REDACTED,
      );
    }
    for (const dir of privateDirs) {
      out = out.split(dir).join("<dir>").split(dir.replaceAll("\\", "/")).join("<dir>");
    }
    return out.replace(WINDOWS_USER_DIR, "<user-dir>").replace(POSIX_USER_DIR, "<user-dir>");
  }

  function sanitizeAttributes(attributes: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(attributes)) {
      const rule = Object.hasOwn(ALLOWED_ATTRIBUTES, key) ? ALLOWED_ATTRIBUTES[key] : undefined;
      if (rule === undefined) continue;
      // Streamed spans serialize attributes as { value, type }.
      const typed = raw !== null && typeof raw === "object" && "value" in raw;
      const value: unknown = typed ? (raw as { value: unknown }).value : raw;
      if (!rule(value)) continue;
      const safe = typeof value === "string" ? scrubString(value) : value;
      out[key] = typed ? { ...(raw as object), value: safe } : safe;
    }
    return out;
  }

  function sanitizeSpanName(name: string): string {
    const scrubbed = scrubString(name);
    return SAFE_SPAN_NAME.test(scrubbed) ? scrubbed : "span";
  }

  return { scrubString, sanitizeAttributes, sanitizeSpanName };
}

function safeHome(): string | undefined {
  try {
    return homedir();
  } catch {
    return undefined;
  }
}
