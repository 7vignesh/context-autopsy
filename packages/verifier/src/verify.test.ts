import { describe, expect, it } from "vitest";
import {
  VERIFIER_VERSION,
  buildVerdict,
  inconclusiveVerdict,
  verify,
  verificationSpecSchema,
} from "./index.js";
import type { CheckResult, VerificationSpec } from "./index.js";

const ORIGINAL = {
  "src/errors.ts": "export class OrderError extends Error {}\n",
  "src/pricing.ts": `import { OrderError } from "./errors.js";

export function addTaxCents(totalCents: number, rate: number): number {
  if (totalCents < 0) throw new OrderError("E_INVALID_AMOUNT", "bad");
  return totalCents + Math.round((totalCents * rate) / 100);
}
`,
  "config.json": '{"api": {"version": "v3"}, "retries": 2}',
};

const spec: VerificationSpec = {
  version: 1,
  checks: [
    { id: "preserved", type: "preserved", allowedChanges: ["src/pricing.ts"] },
    { id: "parses", type: "parses", paths: ["src/pricing.ts"] },
    {
      id: "fn",
      type: "ts_function",
      file: "src/pricing.ts",
      name: "applyShipping",
      paramCount: 2,
      paramNamePatterns: ["Cents$", "Cents$"],
      paramTypes: ["number", "number"],
      returnType: "number",
      body: [
        { kind: "throws", className: "OrderError", codePattern: "^E_INVALID_AMOUNT$" },
        { kind: "no_new", className: "Error" },
        { kind: "no_arithmetic_with", operators: ["*", "/"], literal: 100 },
        { kind: "returns_value" },
      ],
    },
  ],
};

const withFn = (fn: string): Record<string, string> => ({
  ...ORIGINAL,
  "src/pricing.ts": `${ORIGINAL["src/pricing.ts"]}\n${fn}\n`,
});

const GOOD = `export function applyShipping(totalCents: number, shippingCents: number): number {
  if (totalCents < 0 || shippingCents < 0) {
    throw new OrderError("E_INVALID_AMOUNT", "amounts must not be negative");
  }
  return totalCents + shippingCents;
}`;

const categories = (v: ReturnType<typeof verify>) => v.failureCategories;

describe("verify: correct implementations pass", () => {
  it("accepts the reference implementation", () => {
    const verdict = verify(spec, ORIGINAL, withFn(GOOD));
    expect(verdict).toMatchObject({
      result: "PASS",
      failed: 0,
      errored: 0,
      verifierVersion: VERIFIER_VERSION,
    });
    expect(verdict.passed).toBe(verdict.checks.length);
  });

  it("accepts different valid styles: arrow function, comments, other formatting", () => {
    const arrow = `// Adds shipping. Never use a plain Error here, and do not divide by 100.
export const applyShipping = (totalCents: number, shippingCents: number): number => {
  const bad = totalCents < 0 ||
    shippingCents < 0;
  if (bad) { throw new OrderError('E_INVALID_AMOUNT', \`bad\`); }
  return shippingCents + totalCents;
};`;
    expect(verify(spec, ORIGINAL, withFn(arrow)).result).toBe("PASS");
  });
});

describe("verify: incorrect implementations fail with a reason", () => {
  it("fails the stale-convention variant: dollars, plain Error", () => {
    const stale = `export function applyShipping(totalDollars: number, shippingDollars: number): number {
  if (totalDollars < 0) throw new Error("invalid amount");
  return Math.round((totalDollars + shippingDollars) * 100) / 100;
}`;
    const verdict = verify(spec, ORIGINAL, withFn(stale));
    expect(verdict.result).toBe("FAIL");
    expect(categories(verdict)).toEqual(
      expect.arrayContaining(["convention_violation", "forbidden_pattern"]),
    );
    const failedIds = verdict.checks.filter((c) => c.outcome === "fail").map((c) => c.id);
    expect(failedIds).toEqual(
      expect.arrayContaining(["fn.param_name_1", "fn.rule_1", "fn.rule_2", "fn.rule_3"]),
    );
    expect(verdict.checks.find((c) => c.id === "fn.rule_1")?.observed).toContain(
      "no throw of OrderError",
    );
  });

  it.each([
    [
      "missing function",
      "export function somethingElse(): number { return 1; }",
      "missing_function",
    ],
    [
      "not exported",
      "function applyShipping(totalCents: number, shippingCents: number): number { return 1; }",
      "missing_function",
    ],
    [
      "wrong parameter count",
      "export function applyShipping(totalCents: number): number { throw new OrderError('E_INVALID_AMOUNT', 'x'); }",
      "wrong_signature",
    ],
    [
      "wrong return type",
      "export function applyShipping(totalCents: number, shippingCents: number): string { throw new OrderError('E_INVALID_AMOUNT', 'x'); }",
      "wrong_signature",
    ],
    [
      "wrong error code",
      "export function applyShipping(totalCents: number, shippingCents: number): number { throw new OrderError('E_BAD', 'x'); }",
      "convention_violation",
    ],
    [
      "syntax error",
      "export function applyShipping(totalCents: number, shippingCents: number): number { return ; ;; { ",
      "syntax_error",
    ],
  ])("fails: %s", (_label, fn, category) => {
    const verdict = verify(spec, ORIGINAL, withFn(fn));
    expect(verdict.result).toBe("FAIL");
    expect(categories(verdict)).toContain(category);
  });

  it("fails when the file is missing or nothing changed", () => {
    expect(
      categories(verify(spec, ORIGINAL, { ...ORIGINAL, "src/pricing.ts": undefined as never })),
    ).toContain("missing_file");
    const noChange = verify(
      { version: 1, checks: [{ id: "changed", type: "file_changed", path: "src/pricing.ts" }] },
      ORIGINAL,
      ORIGINAL,
    );
    expect(noChange).toMatchObject({ result: "FAIL", failureCategories: ["no_change"] });
  });

  it("fails when unrelated files change, are removed or appear", () => {
    const edited = {
      ...withFn(GOOD),
      "src/errors.ts": "export class OrderError extends Error { code = 1 }\n",
    };
    expect(categories(verify(spec, ORIGINAL, edited))).toContain("unrelated_change");
    const removed: Record<string, string> = { ...withFn(GOOD) };
    delete removed["config.json"];
    expect(
      verify(spec, ORIGINAL, removed).checks.find((c) => c.id === "preserved")?.observed,
    ).toContain("removed config.json");
    expect(
      verify(spec, ORIGINAL, { ...withFn(GOOD), "extra.ts": "export {};" }).checks.find(
        (c) => c.id === "preserved",
      )?.observed,
    ).toContain("added extra.ts");
  });
});

describe("verify: AST checks avoid the false positives and negatives of text matching", () => {
  const rules: VerificationSpec = {
    version: 1,
    checks: [
      {
        id: "fn",
        type: "ts_function",
        file: "src/dates.ts",
        name: "describePlacement",
        body: [
          { kind: "calls", callees: ["formatDate"], firstArgPattern: "placedAtMs" },
          { kind: "not_calls", callees: ["toISOString"] },
          { kind: "no_literal_matching", pattern: "^v\\d+$|/api/" },
        ],
      },
    ],
  };
  const file = (body: string) => ({
    "src/dates.ts": `export function describePlacement(order: { placedAtMs: number }): string {\n${body}\n}\n`,
  });

  it("ignores forbidden words that appear only in comments or in other functions", () => {
    const text = `${file("// do not use toISOString here, see /api/v2 notes\n return 'Placed on ' + formatDate(order.placedAtMs);")["src/dates.ts"]}
export function other(d: Date): string { return d.toISOString(); }
`;
    expect(verify(rules, {}, { "src/dates.ts": text }).result).toBe("PASS");
  });

  it("does not accept a required call that appears only in a comment or a string", () => {
    const body =
      "// formatDate(order.placedAtMs)\n const s = 'formatDate(order.placedAtMs)'; return new Date(order.placedAtMs).toISOString();";
    const verdict = verify(rules, {}, file(body));
    expect(verdict.result).toBe("FAIL");
    expect(verdict.checks.filter((c) => c.outcome === "fail").map((c) => c.id)).toEqual([
      "fn.rule_1",
      "fn.rule_2",
    ]);
  });

  it("catches a forbidden call through a property access and a forbidden literal in a template", () => {
    const body =
      "return `Placed on ${formatDate(order.placedAtMs)} at /api/v2/` + order.placedAt.toISOString();";
    const verdict = verify(rules, {}, file(body));
    expect(verdict.checks.filter((c) => c.outcome === "fail").map((c) => c.id)).toEqual([
      "fn.rule_2",
      "fn.rule_3",
    ]);
  });

  it("matches regex literals as well as strings", () => {
    const uuidSpec: VerificationSpec = {
      version: 1,
      checks: [
        {
          id: "fn",
          type: "ts_function",
          file: "a.ts",
          name: "isOrderId",
          body: [
            { kind: "references", identifier: "ORDER_ID_PATTERN" },
            { kind: "no_literal_matching", pattern: "\\[0-9a-f\\]\\{8\\}-" },
          ],
        },
      ],
    };
    const bad =
      "export function isOrderId(v: string): boolean { return /^[0-9a-f]{8}-[0-9a-f]{4}$/.test(v); }";
    const good =
      "export function isOrderId(v: string): boolean { return ORDER_ID_PATTERN.test(v); }";
    expect(
      verify(uuidSpec, {}, { "a.ts": bad }).checks.filter((c) => c.outcome === "fail"),
    ).toHaveLength(2);
    expect(verify(uuidSpec, {}, { "a.ts": good }).result).toBe("PASS");
  });

  it("checks a reachable null-guarded early return before required calls", () => {
    const s: VerificationSpec = {
      version: 1,
      checks: [
        {
          id: "fn",
          type: "ts_function",
          file: "a.ts",
          name: "guarded",
          body: [
            {
              kind: "early_return_if_null",
              identifier: "payload",
              initializedFrom: "parseHookPayload",
              inputCall: "readStdin",
              guardCallee: "isStopHookActive",
              before: ["save"],
            },
          ],
        },
      ],
    };
    const wrapper = (body: string) => ({
      "a.ts": `export async function guarded(eventArg: string): Promise<void> {
  const raw = await readStdin();
  const payload = parseHookPayload(raw);
${body}
}`,
    });
    const tail = "    save(payload);";
    for (const body of [
      `    if (!payload || isStopHookActive(payload)) return;\n${tail}`,
      `    if (payload === null) { return; }\n    if (isStopHookActive(payload)) { return; }\n${tail}`,
      `    if (payload == null) return;\n    if (isStopHookActive(payload)) return;\n${tail}`,
    ])
      expect(verify(s, {}, wrapper(body)).result, body).toBe("PASS");
    for (const body of [
      `    if (payload) return;\n${tail}`,
      `    save(payload);\n    if (!payload || isStopHookActive(payload)) return;`,
      `    if (!payload) return;`,
      `    return;\n    if (!payload || isStopHookActive(payload)) return;\n${tail}`,
    ])
      expect(verify(s, {}, wrapper(body)).result, body).toBe("FAIL");
  });

  it("detects returns of null, undefined and bare returns", () => {
    const s: VerificationSpec = {
      version: 1,
      checks: [
        {
          id: "fn",
          type: "ts_function",
          file: "a.ts",
          name: "f",
          body: [{ kind: "no_return_null" }],
        },
      ],
    };
    for (const body of ["return null;", "return undefined;", "return;"]) {
      expect(
        verify(
          s,
          {},
          {
            "a.ts": `export function f(x: string): number | null { if (x) { ${body} } return 1; }`,
          },
        ).result,
      ).toBe("FAIL");
    }
    expect(
      verify(s, {}, { "a.ts": "export function f(x: string): number { return Number(x); }" })
        .result,
    ).toBe("PASS");
  });
});

describe("verify: parser rule is conservative about malformed input", () => {
  const s: VerificationSpec = {
    version: 1,
    checks: [
      {
        id: "parse",
        type: "ts_function",
        file: "hook.ts",
        name: "parseHookPayload",
        paramCount: 1,
        paramTypes: ["string"],
        returnType: "Record<string, unknown> | null",
        body: [{ kind: "json_object_or_null", parameter: "raw", helper: "asRecord" }],
      },
    ],
  };
  const file = (body: string) => ({
    "hook.ts": `export function parseHookPayload(raw: string): Record<string, unknown> | null {\n${body}\n}\n`,
  });
  it("accepts the supported parser shapes", () => {
    for (const body of [
      "  if (raw.length === 0) {\n    return {};\n  }\n  try {\n    return asRecord(JSON.parse(raw));\n  } catch {\n    return null;\n  }",
      '  if (raw === "") return {};\n  try {\n    const value = JSON.parse(raw);\n    return asRecord(value) ?? null;\n  } catch {\n    return null;\n  }',
      "  if (!raw) return {};\n  try { return asRecord(JSON.parse(raw)); } catch (error) { return null; }",
      "  if (!raw.length) return {};\n  try { return asRecord(JSON.parse(raw)); } catch { return null; }",
    ])
      expect(verify(s, {}, file(body)).result, body).toBe("PASS");
  });
  it("rejects always-null, malformed-accepting and unsupported parser shapes", () => {
    for (const body of [
      "  return null;",
      "  if (raw.length === 0) return null;\n  try { return asRecord(JSON.parse(raw)); } catch { return null; }",
      "  if (raw.length === 0) return {};\n  try { return asRecord(JSON.parse(raw)); } catch { return {}; }",
      "  if (raw.length === 0) return {};\n  try { return asRecord(JSON.parse(raw)) ?? {}; } catch { return null; }",
      "  if (!raw.trim()) return {};\n  try { return asRecord(JSON.parse(raw)); } catch { return null; }",
      "  try { return asRecord(JSON.parse(raw)); } catch { return null; }",
      "  if (raw.length === 0) return {};\n  return asRecord(JSON.parse(raw));",
      "  if (raw.length === 0) return {};\n  try { return JSON.parse(raw) as Record<string, unknown>; } catch { return null; }",
      "  if (raw.length === 0) return {};\n  try { return asRecord(JSON.parse(raw)); } catch { if (raw) return null; return {}; }",
    ])
      expect(verify(s, {}, file(body)).result, body).toBe("FAIL");
  });
});

describe("verify: json values", () => {
  const s: VerificationSpec = {
    version: 1,
    checks: [
      { id: "v", type: "json_value", file: "config.json", path: ["api", "version"], equals: "v3" },
    ],
  };
  it("checks nested values and reports what it found", () => {
    expect(verify(s, ORIGINAL, ORIGINAL).result).toBe("PASS");
    const wrong = verify(s, ORIGINAL, { ...ORIGINAL, "config.json": '{"api": {"version": "v2"}}' });
    expect(wrong).toMatchObject({ result: "FAIL", failureCategories: ["config_mismatch"] });
    expect(wrong.checks[0]?.observed).toContain('"v2"');
    expect(
      verify(s, ORIGINAL, { ...ORIGINAL, "config.json": "{not json" }).failureCategories,
    ).toEqual(["config_mismatch"]);
    expect(verify(s, ORIGINAL, { "src/x.ts": "" }).failureCategories).toEqual(["missing_file"]);
  });
});

describe("verdict handling", () => {
  it("never executes the files it judges", () => {
    const hostile = `process.exit(3);\nwhile (true) {}\nexport function applyShipping(totalCents: number, shippingCents: number): number { throw new OrderError("E_INVALID_AMOUNT", "x"); }`;
    expect(() => verify(spec, ORIGINAL, { ...ORIGINAL, "src/pricing.ts": hostile })).not.toThrow();
  });

  it("returns INCONCLUSIVE when a check could not be evaluated and nothing failed", () => {
    const errorCheck: CheckResult = {
      id: "x",
      type: "t",
      outcome: "error",
      category: "verifier_error",
      expected: "",
      observed: "",
      evidence: [],
    };
    const pass: CheckResult = { ...errorCheck, id: "y", outcome: "pass", category: undefined };
    expect(buildVerdict([pass, errorCheck]).result).toBe("INCONCLUSIVE");
    expect(
      buildVerdict([{ ...errorCheck, outcome: "fail", category: "x" }, errorCheck]).result,
    ).toBe("FAIL");
    expect(buildVerdict([pass]).result).toBe("PASS");
  });

  it("makes a run-level INCONCLUSIVE verdict with a reason and no checks", () => {
    expect(inconclusiveVerdict("provider quota exhausted")).toMatchObject({
      result: "INCONCLUSIVE",
      checks: [],
      inconclusiveReason: "provider quota exhausted",
      verifierVersion: VERIFIER_VERSION,
    });
  });

  it("rejects malformed or duplicate specs before judging anything", () => {
    expect(() => verify({ version: 1, checks: [] } as never, {}, {})).toThrow();
    expect(() =>
      verify(
        {
          version: 1,
          checks: [
            { id: "a", type: "file_changed", path: "a.ts" },
            { id: "a", type: "file_changed", path: "b.ts" },
          ],
        },
        {},
        {},
      ),
    ).toThrow();
    expect(
      verificationSpecSchema.safeParse({
        version: 1,
        checks: [{ id: "a", type: "ts_function", file: "../x.ts", name: "f", body: [] }],
      }).success,
    ).toBe(false);
    expect(
      verificationSpecSchema.safeParse({
        version: 1,
        checks: [
          {
            id: "a",
            type: "ts_function",
            file: "x.ts",
            name: "f",
            body: [{ kind: "calls", callees: ["f"], firstArgPattern: "(" }],
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("verify: stricter static convention rules", () => {
  const audit: VerificationSpec = {
    version: 1,
    checks: [
      {
        id: "fn",
        type: "ts_function",
        file: "a.ts",
        name: "logRefund",
        body: [
          {
            kind: "calls",
            callees: ["record"],
            firstArgString: "order.refunded",
            objectArg: {
              index: 1,
              properties: [
                { name: "orderId", valueIdentifier: "orderId" },
                { name: "amountCents", valueIdentifier: "amountCents" },
              ],
            },
          },
          { kind: "no_literal_matching", pattern: "^order\\.(created|shipped)$" },
        ],
      },
    ],
  };
  const fn = (body: string) => ({
    "a.ts": `export function logRefund(orderId: string, amountCents: number): void {\n${body}\n}\n`,
  });
  const failedIds = (files: Record<string, string>) =>
    verify(audit, {}, files)
      .checks.filter((c) => c.outcome === "fail")
      .map((c) => c.id);

  it("requires the exact event name and the fields, supplied from the parameters", () => {
    expect(
      verify(audit, {}, fn('record("order.refunded", { orderId, amountCents });')).result,
    ).toBe("PASS");
    expect(
      verify(
        audit,
        {},
        fn('record("order.refunded", { orderId: orderId, "amountCents": amountCents });'),
      ).result,
    ).toBe("PASS");
  });

  it.each([
    ["an unrelated event", 'record("order.created", { orderId, amountCents });'],
    ["a near-miss name", 'record("order.refund", { orderId, amountCents });'],
    ["another casing", 'record("ORDER_REFUNDED", { orderId, amountCents });'],
    ["a missing field", 'record("order.refunded", { orderId });'],
    ["a field with the wrong value", 'record("order.refunded", { orderId, amountCents: 0 });'],
    [
      "fields supplied by spread",
      'const fields = { orderId, amountCents }; record("order.refunded", { ...fields });',
    ],
    ["fields in the wrong argument", 'record("order.refunded", orderId, { amountCents });'],
  ])("fails %s", (_label, body) => {
    expect(verify(audit, {}, fn(body)).result).toBe("FAIL");
  });

  it("fails when an unrelated event is recorded in addition to the right one", () => {
    const ids = failedIds(
      fn(
        'record("order.refunded", { orderId, amountCents });\nrecord("order.created", { orderId });',
      ),
    );
    expect(ids).toEqual(["fn.rule_2"]);
  });

  it("requires a guarded throw, so an unconditional throw is not a validation", () => {
    const spec: VerificationSpec = {
      version: 1,
      checks: [
        {
          id: "fn",
          type: "ts_function",
          file: "a.ts",
          name: "f",
          body: [{ kind: "throws", className: "E", codePattern: "^E_X$", guarded: true }],
        },
      ],
    };
    const run = (body: string) =>
      verify(spec, {}, { "a.ts": `export function f(x: number): number {\n${body}\n}` }).result;
    expect(run('if (x < 0) { throw new E("E_X"); } return x;')).toBe("PASS");
    expect(run('return x < 0 ? (() => { throw new E("E_X"); })() : x;')).toBe("FAIL");
    expect(run('throw new E("E_X");')).toBe("FAIL");
  });

  it("requires the call to be in a return, not just somewhere in the body", () => {
    const spec: VerificationSpec = {
      version: 1,
      checks: [
        {
          id: "fn",
          type: "ts_function",
          file: "a.ts",
          name: "f",
          body: [
            { kind: "calls", callees: ["buildUrl"], firstArgString: "orders", inReturn: true },
          ],
        },
      ],
    };
    const run = (src: string) => verify(spec, {}, { "a.ts": src }).result;
    expect(run('export function f(): string { return buildUrl("orders"); }')).toBe("PASS");
    expect(run('export const f = (): string => buildUrl("orders");')).toBe("PASS");
    expect(run('export function f(): string { return `${buildUrl("orders")}?x=1`; }')).toBe("PASS");
    expect(
      run('export function f(): string { const x = buildUrl("orders"); return "/api/orders"; }'),
    ).toBe("FAIL");
  });

  it("requires an operator and a literal where a task states them", () => {
    const spec: VerificationSpec = {
      version: 1,
      checks: [
        {
          id: "fn",
          type: "ts_function",
          file: "a.ts",
          name: "f",
          body: [
            { kind: "requires_operator", operators: ["+"] },
            { kind: "has_literal_matching", pattern: "^Placed on " },
          ],
        },
      ],
    };
    expect(
      verify(
        spec,
        {},
        {
          "a.ts":
            'export function f(a: number, b: number): string { return "Placed on " + (a + b); }',
        },
      ).result,
    ).toBe("PASS");
    expect(
      verify(
        spec,
        {},
        { "a.ts": "export function f(a: number, b: number): string { return String(a); }" },
      ).failed,
    ).toBe(2);
  });
});
