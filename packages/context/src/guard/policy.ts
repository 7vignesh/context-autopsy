import { createHash } from "node:crypto";
import { z } from "zod";
import { ContextError } from "../errors.js";
import { PROJECT_PATTERN } from "../schema.js";
import { GUARD_MODES } from "./types.js";
import type { GuardMode } from "./types.js";

/**
 * Bump when a rule, a default or a threshold changes meaning. A stored guard execution names the
 * version and the hash of the exact configuration, so a decision can always be traced to its rules.
 */
export const GUARD_POLICY_VERSION = "guard-policy@1";

const softAction = z.enum(["exclude", "warn"]);
const REVISION_ID = /^[A-Za-z0-9._-]{1,64}@[0-9]{1,6}$/;

export const guardPolicySchema = z.strictObject({
  version: z.literal(GUARD_POLICY_VERSION),
  mode: z.enum(GUARD_MODES),
  basic: z.strictObject({
    /** What to do with a delivered revision that its own metadata marks as superseded. */
    superseded: softAction,
    /** What to do with a delivered revision whose validity window has ended. */
    expired: softAction,
    /** What to do with a delivered revision whose validity window has not started. */
    notYetValid: softAction,
    /** What to do with a second delivered revision with exactly the same content. */
    duplicate: softAction,
    /** What to do with inconsistent metadata (a revision ID that does not match its item, ...). */
    invalidMetadata: softAction,
    /** Namespaces allowed besides the task's own. Empty by default: other namespaces are excluded. */
    additionalAllowedProjects: z.array(z.string().regex(PROJECT_PATTERN)).max(5),
    /**
     * Revisions the operator explicitly allows despite a soft rule. An override never applies to a
     * security boundary: another namespace, or content that does not match its hash.
     */
    allowRevisions: z.array(z.string().regex(REVISION_ID)).max(50),
  }),
  enhanced: z.strictObject({
    evidence: z.strictObject({
      /** Conclusive runs needed on each side of a comparison before it counts. */
      minConclusivePerSide: z.number().int().min(3).max(1000),
      /** Smallest effect, in percentage points, that can justify an intervention. */
      minEffectPp: z.number().min(1).max(100),
      /** Investigations that must agree before replay evidence can exclude or demote an item. */
      minSupportingInvestigations: z.number().int().min(1).max(20),
      /** Valid investigations that may disagree. Any more and the evidence is conflicting. */
      maxContradictingInvestigations: z.number().int().min(0).max(20),
      /** `task` uses evidence measured on the same task. `project` also accepts other tasks, as a warning only. */
      scope: z.enum(["task", "project"]),
      /** What supported evidence against an item does. */
      action: z.enum(["exclude", "demote"]),
      /** Confidence of the whole family of comparisons in one investigation, before the correction. */
      familyConfidence: z.number().min(0.8).max(0.999),
    }),
  }),
});
export type GuardPolicy = z.infer<typeof guardPolicySchema>;

export const POLICY_NAMES: Readonly<Record<GuardMode, string>> = Object.freeze({
  none: "no-guard",
  basic: "basic-guard",
  enhanced: "enhanced-guard",
});

export function defaultPolicy(mode: GuardMode): GuardPolicy {
  return {
    version: GUARD_POLICY_VERSION,
    mode,
    basic: {
      superseded: "exclude",
      expired: "exclude",
      notYetValid: "exclude",
      duplicate: "exclude",
      invalidMetadata: "warn",
      additionalAllowedProjects: [],
      allowRevisions: [],
    },
    enhanced: {
      evidence: {
        minConclusivePerSide: 10,
        minEffectPp: 20,
        minSupportingInvestigations: 2,
        maxContradictingInvestigations: 0,
        scope: "task",
        action: "exclude",
        familyConfidence: 0.95,
      },
    },
  };
}

type Partials<T> = { [K in keyof T]?: T[K] extends readonly unknown[] ? T[K] : Partial<T[K]> };
export interface PolicyOverrides {
  readonly basic?: Partial<GuardPolicy["basic"]>;
  readonly enhanced?: { readonly evidence?: Partial<GuardPolicy["enhanced"]["evidence"]> };
}
void (undefined as unknown as Partials<GuardPolicy>);

/** The default policy for a mode with explicit overrides, validated. Unknown keys are rejected. */
export function resolvePolicy(mode: GuardMode, overrides: PolicyOverrides = {}): GuardPolicy {
  const base = defaultPolicy(mode);
  const candidate = {
    ...base,
    basic: { ...base.basic, ...overrides.basic },
    enhanced: { evidence: { ...base.enhanced.evidence, ...overrides.enhanced?.evidence } },
  };
  const parsed = guardPolicySchema.safeParse(candidate);
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "(policy)"))];
    throw new ContextError("invalid_input", `Invalid guard policy: ${paths.join(", ")}`);
  }
  const policy = parsed.data;
  if (new Set(policy.basic.allowRevisions).size !== policy.basic.allowRevisions.length)
    throw new ContextError("invalid_input", "Invalid guard policy: duplicate override revisions");
  return deepFreeze(policy);
}

function deepFreeze<T extends object>(value: T): Readonly<T> {
  for (const inner of Object.values(value)) {
    if (typeof inner === "object" && inner !== null && !Object.isFrozen(inner)) deepFreeze(inner);
  }
  return Object.freeze(value);
}

/** JSON with sorted keys, so equal configurations always hash the same. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** The hash of the exact configuration. It identifies a policy in stored records. */
export function policyConfigHash(policy: GuardPolicy): string {
  return createHash("sha256").update(stableJson(policy)).digest("hex");
}
