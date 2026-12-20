import {
  applyBodyRule,
  describeRule,
  findExportedFunction,
  normalizeType,
  parseSource,
  syntaxErrors,
} from "./ast.js";
import { VERIFIER_VERSION, verificationSpecSchema } from "./spec.js";
import type { BodyRule, Check, CheckResult, Result, Verdict, VerificationSpec } from "./spec.js";

export type Files = Readonly<Record<string, string>>;

const DEFAULT_CATEGORY: Record<BodyRule["kind"], string> = {
  calls: "missing_required_pattern",
  not_calls: "forbidden_pattern",
  throws: "convention_violation",
  no_new: "convention_violation",
  references: "missing_required_pattern",
  no_literal_matching: "forbidden_pattern",
  no_arithmetic_with: "forbidden_pattern",
  no_return_null: "convention_violation",
  early_return_if_null: "missing_required_pattern",
  json_object_or_null: "missing_required_pattern",
  requires_operator: "missing_required_pattern",
  has_literal_matching: "missing_required_pattern",
  returns_value: "convention_violation",
};

function result(
  check: Pick<Check, "id" | "type">,
  ok: boolean,
  category: string,
  expected: string,
  observed: string,
  evidence: CheckResult["evidence"] = [],
): CheckResult {
  return {
    id: check.id,
    type: check.type,
    outcome: ok ? "pass" : "fail",
    category: ok ? undefined : category,
    expected,
    observed,
    evidence,
  };
}

function errored(
  check: Pick<Check, "id" | "type">,
  expected: string,
  observed: string,
): CheckResult {
  return {
    id: check.id,
    type: check.type,
    outcome: "error",
    category: "verifier_error",
    expected,
    observed,
    evidence: [],
  };
}

function evaluate(check: Check, original: Files, final: Files): CheckResult[] {
  switch (check.type) {
    case "preserved": {
      const allowed = new Set([...check.allowedChanges, ...(check.allowedNewFiles ?? [])]);
      const problems: string[] = [];
      for (const [path, text] of Object.entries(original)) {
        if (!(path in final)) problems.push(`removed ${path}`);
        else if (final[path] !== text && !allowed.has(path)) problems.push(`changed ${path}`);
      }
      for (const path of Object.keys(final))
        if (!(path in original) && !allowed.has(path)) problems.push(`added ${path}`);
      return [
        result(
          check,
          problems.length === 0,
          "unrelated_change",
          `only ${[...allowed].join(", ") || "nothing"} may change`,
          problems.length === 0 ? "no other file changed" : problems.join("; "),
          problems.map((p) => ({ file: p.split(" ")[1] ?? "" })),
        ),
      ];
    }
    case "file_changed": {
      const changed = check.path in final && final[check.path] !== original[check.path];
      return [
        result(
          check,
          changed,
          "no_change",
          `${check.path} is modified`,
          changed ? "modified" : check.path in final ? "unchanged" : "missing",
          [{ file: check.path }],
        ),
      ];
    }
    case "parses": {
      return check.paths.map((file, index) => {
        const id = check.paths.length === 1 ? check.id : `${check.id}.${index + 1}`;
        const text = final[file];
        if (text === undefined)
          return result(
            { id, type: check.type },
            false,
            "missing_file",
            `${file} exists and parses`,
            "file is missing",
            [{ file }],
          );
        const errors = syntaxErrors(file, text);
        return result(
          { id, type: check.type },
          errors.length === 0,
          "syntax_error",
          `${file} has no syntax errors`,
          errors.length === 0
            ? "no syntax errors"
            : `${errors.length} syntax error(s), first at line ${errors[0]?.line ?? 0}`,
          errors.slice(0, 3).map((e) => ({ file, line: e.line })),
        );
      });
    }
    case "json_value": {
      const text = final[check.file];
      const expected = `${check.file}:${check.path.join(".")} equals ${JSON.stringify(check.equals)}`;
      if (text === undefined)
        return [
          result(check, false, "missing_file", expected, "file is missing", [{ file: check.file }]),
        ];
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        return [
          result(check, false, "config_mismatch", expected, "file is not valid JSON", [
            { file: check.file },
          ]),
        ];
      }
      for (const key of check.path) {
        value =
          typeof value === "object" && value !== null
            ? (value as Record<string | number, unknown>)[key]
            : undefined;
      }
      const ok = value === check.equals;
      return [
        result(
          check,
          ok,
          "config_mismatch",
          expected,
          ok ? "matches" : `found ${JSON.stringify(value) ?? "nothing"}`,
          [{ file: check.file }],
        ),
      ];
    }
    case "ts_function": {
      const text = final[check.file];
      const expectedBase = `exported function ${check.name} in ${check.file}`;
      if (text === undefined)
        return [
          result(check, false, "missing_file", expectedBase, "file is missing", [
            { file: check.file },
          ]),
        ];
      const source = parseSource(check.file, text);
      const found = findExportedFunction(source, check.name);
      if (found === undefined)
        return [
          result(
            { id: `${check.id}.exists`, type: check.type },
            false,
            "missing_function",
            expectedBase,
            "not found or not exported",
            [{ file: check.file }],
          ),
        ];

      const out: CheckResult[] = [
        result({ id: `${check.id}.exists`, type: check.type }, true, "", expectedBase, "found"),
      ];
      if (check.paramCount !== undefined) {
        const ok = found.params.length === check.paramCount;
        out.push(
          result(
            { id: `${check.id}.param_count`, type: check.type },
            ok,
            "wrong_signature",
            `${check.paramCount} parameter(s)`,
            `${found.params.length} parameter(s)`,
            [{ file: check.file }],
          ),
        );
      }
      for (const [i, pattern] of (check.paramNamePatterns ?? []).entries()) {
        const name = found.params[i]?.name.getText(source) ?? "(missing)";
        out.push(
          result(
            { id: `${check.id}.param_name_${i + 1}`, type: check.type },
            new RegExp(pattern).test(name),
            "convention_violation",
            `parameter ${i + 1} name matches /${pattern}/`,
            `named "${name}"`,
            [{ file: check.file }],
          ),
        );
      }
      for (const [i, type] of (check.paramTypes ?? []).entries()) {
        const observed = normalizeType(found.params[i]?.type?.getText(source));
        out.push(
          result(
            { id: `${check.id}.param_type_${i + 1}`, type: check.type },
            observed === normalizeType(type),
            "wrong_signature",
            `parameter ${i + 1} has type ${type}`,
            observed === "" ? "no type" : observed,
            [{ file: check.file }],
          ),
        );
      }
      if (check.returnType !== undefined) {
        const observed = normalizeType(found.node.type?.getText(source));
        out.push(
          result(
            { id: `${check.id}.return_type`, type: check.type },
            observed === normalizeType(check.returnType),
            "wrong_signature",
            `returns ${check.returnType}`,
            observed === "" ? "no return type" : observed,
            [{ file: check.file }],
          ),
        );
      }
      for (const [i, rule] of check.body.entries()) {
        const outcome = applyBodyRule(rule, found.body, source, check.file);
        out.push({
          id: `${check.id}.rule_${i + 1}`,
          type: check.type,
          outcome: outcome.ok ? "pass" : "fail",
          category: outcome.ok ? undefined : (rule.category ?? DEFAULT_CATEGORY[rule.kind]),
          expected: outcome.expected,
          observed: outcome.observed,
          evidence: outcome.evidence,
        });
      }
      return out;
    }
  }
}

/**
 * Judges a final workspace against a spec. It only parses text. It never runs, imports or
 * evaluates model-produced code. The agent's own message is not an input.
 *
 * Result: FAIL if any check failed. Otherwise INCONCLUSIVE if any check could not be evaluated.
 * Otherwise PASS.
 */
export function verify(specInput: VerificationSpec, original: Files, final: Files): Verdict {
  const spec = verificationSpecSchema.parse(specInput);
  const checks: CheckResult[] = [];
  for (const check of spec.checks) {
    try {
      checks.push(...evaluate(check, original, final));
    } catch (error) {
      checks.push(
        errored(
          check,
          "check can be evaluated",
          error instanceof Error ? error.name : "unknown error",
        ),
      );
    }
  }
  return buildVerdict(checks);
}

/** Combines check results into a verdict. */
export function buildVerdict(checks: readonly CheckResult[]): Verdict {
  const failed = checks.filter((c) => c.outcome === "fail").length;
  const errors = checks.filter((c) => c.outcome === "error").length;
  const overall: Result = failed > 0 ? "FAIL" : errors > 0 ? "INCONCLUSIVE" : "PASS";
  return {
    verifierVersion: VERIFIER_VERSION,
    result: overall,
    checks,
    passed: checks.filter((c) => c.outcome === "pass").length,
    failed,
    errored: errors,
    failureCategories: [
      ...new Set(
        checks.flatMap((c) =>
          c.outcome !== "pass" && c.category !== undefined ? [c.category] : [],
        ),
      ),
    ],
    inconclusiveReason: undefined,
  };
}

/** A verdict for a run that never produced a workspace to judge (budget, timeout, provider error). */
export function inconclusiveVerdict(reason: string): Verdict {
  return {
    verifierVersion: VERIFIER_VERSION,
    result: "INCONCLUSIVE",
    checks: [],
    passed: 0,
    failed: 0,
    errored: 0,
    failureCategories: [],
    inconclusiveReason: reason,
  };
}

export { describeRule };
