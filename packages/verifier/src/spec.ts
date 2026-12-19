import { z } from "zod";

/** Bump when check semantics change, so stored verdicts say which rules judged them. */
export const VERIFIER_VERSION = "1.0.0";

const checkId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const path = z
  .string()
  .regex(/^[A-Za-z0-9._@+-]+(\/[A-Za-z0-9._@+-]+)*$/)
  .max(200)
  .refine((value) => value.split("/").every((segment) => segment !== "." && segment !== ".."), {
    message: "no . or .. segments",
  });
const regexSource = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (source) => {
      try {
        new RegExp(source);
        return true;
      } catch {
        return false;
      }
    },
    { message: "must be a valid regular expression" },
  );
const identifier = z.string().regex(/^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/);
const category = z
  .string()
  .regex(/^[a-z_]{1,40}$/)
  .optional();

/** Rules applied to the body of one function. */
export const bodyRuleSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("calls"),
    callees: z.array(identifier).min(1).max(8),
    firstArgString: z.string().max(100).optional(),
    firstArgPattern: regexSource.optional(),
    /** The call must be inside a return statement (or be a concise arrow body). */
    inReturn: z.boolean().optional(),
    /** The argument at `index` must be an object literal that supplies these properties. */
    objectArg: z
      .strictObject({
        index: z.number().int().min(0).max(5),
        properties: z
          .array(z.strictObject({ name: identifier, valueIdentifier: identifier }))
          .min(1)
          .max(8),
      })
      .optional(),
    category,
  }),
  z.strictObject({
    kind: z.literal("not_calls"),
    callees: z.array(identifier).min(1).max(8),
    category,
  }),
  z.strictObject({
    kind: z.literal("throws"),
    className: identifier,
    codePattern: regexSource,
    /** The throw must be inside an if, conditional or switch, so it is not unconditional. */
    guarded: z.boolean().optional(),
    category,
  }),
  z.strictObject({ kind: z.literal("no_new"), className: identifier, category }),
  z.strictObject({ kind: z.literal("references"), identifier, category }),
  z.strictObject({ kind: z.literal("no_literal_matching"), pattern: regexSource, category }),
  z.strictObject({
    kind: z.literal("no_arithmetic_with"),
    operators: z.array(z.enum(["*", "/", "+", "-"])).min(1),
    literal: z.number(),
    category,
  }),
  z.strictObject({ kind: z.literal("no_return_null"), category }),
  z.strictObject({
    kind: z.literal("early_return_if_null"),
    /** Local variable that must be declared from the parser call and tested for null. */
    identifier,
    /** Callee that must initialize the guarded variable on a reachable path. */
    initializedFrom: identifier,
    /** Callee whose result must reach the parsed variable (for example, the stdin reader). */
    inputCall: identifier.optional(),
    /** Callee tested in the guard condition alongside the null check (for example, a stop guard). */
    guardCallee: identifier,
    /** Calls that must run only after the guarded early return on the reachable path. */
    before: z.array(identifier).min(1).max(8),
    category,
  }),
  z.strictObject({
    kind: z.literal("json_object_or_null"),
    /** Parameter holding the raw input text. */
    parameter: identifier,
    /** Helper that returns a record for JSON objects and null for every other value. */
    helper: identifier,
    category,
  }),
  z.strictObject({
    kind: z.literal("requires_operator"),
    operators: z.array(z.enum(["*", "/", "+", "-"])).min(1),
    category,
  }),
  z.strictObject({ kind: z.literal("has_literal_matching"), pattern: regexSource, category }),
  z.strictObject({ kind: z.literal("returns_value"), category }),
]);
export type BodyRule = z.infer<typeof bodyRuleSchema>;

export const checkSchema = z.discriminatedUnion("type", [
  z.strictObject({
    id: checkId,
    type: z.literal("preserved"),
    allowedChanges: z.array(path).max(20),
    allowedNewFiles: z.array(path).max(20).optional(),
  }),
  z.strictObject({ id: checkId, type: z.literal("file_changed"), path }),
  z.strictObject({ id: checkId, type: z.literal("parses"), paths: z.array(path).min(1).max(20) }),
  z.strictObject({
    id: checkId,
    type: z.literal("ts_function"),
    file: path,
    name: identifier,
    paramCount: z.number().int().min(0).max(8).optional(),
    paramNamePatterns: z.array(regexSource).max(8).optional(),
    paramTypes: z.array(z.string().max(60)).max(8).optional(),
    returnType: z.string().max(60).optional(),
    body: z.array(bodyRuleSchema).max(20),
  }),
  z.strictObject({
    id: checkId,
    type: z.literal("json_value"),
    file: path,
    path: z
      .array(z.union([z.string().max(60), z.number().int().min(0)]))
      .min(1)
      .max(8),
    equals: z.union([z.string().max(200), z.number(), z.boolean(), z.null()]),
  }),
]);
export type Check = z.infer<typeof checkSchema>;

/** Declarative, deterministic rules. Nothing in a spec is ever executed as code. */
export const verificationSpecSchema = z
  .strictObject({ version: z.literal(1), checks: z.array(checkSchema).min(1).max(40) })
  .refine((spec) => new Set(spec.checks.map((c) => c.id)).size === spec.checks.length, {
    message: "check IDs must be unique",
  });
export type VerificationSpec = z.infer<typeof verificationSpecSchema>;

export type CheckOutcome = "pass" | "fail" | "error";

export interface EvidenceRef {
  readonly file: string;
  readonly line?: number;
}

export interface CheckResult {
  readonly id: string;
  readonly type: string;
  readonly outcome: CheckOutcome;
  /** Short, stable label for why a check failed. Empty for passing checks. */
  readonly category: string | undefined;
  /** Local-only descriptions of what was required and what was found. */
  readonly expected: string;
  readonly observed: string;
  readonly evidence: readonly EvidenceRef[];
}

export type Result = "PASS" | "FAIL" | "INCONCLUSIVE";

export interface Verdict {
  readonly verifierVersion: string;
  readonly result: Result;
  readonly checks: readonly CheckResult[];
  readonly passed: number;
  readonly failed: number;
  readonly errored: number;
  /** Distinct failure categories, in the order they were first seen. */
  readonly failureCategories: readonly string[];
  /** Set only for INCONCLUSIVE verdicts that were not produced by running checks. */
  readonly inconclusiveReason: string | undefined;
}
