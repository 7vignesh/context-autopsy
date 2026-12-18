import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  RETRIEVAL_ALGORITHM,
  RETRIEVAL_ALGORITHM_VERSION,
  assembleContext,
  createRevision,
  rankRevisions,
  resolvePolicy,
  runGuard,
} from "@context-autopsy/context";
import type {
  ContextItemRevision,
  GuardDecision,
  GuardExecutionMode,
  GuardInput,
  GuardTrace,
  PolicyOverrides,
  RetrievalResult,
} from "@context-autopsy/context";
import { createEnhancedGuard } from "./enhanced.js";
import { adjustedEffect, familyZ, normalQuantile } from "./evidence.js";
import type { InterventionEvidence } from "./evidence.js";

const NOW = new Date("2026-06-01T00:00:00.000Z");
const TASK = "t".repeat(64);
const make = (
  itemId: string,
  content: string,
  extra: Record<string, unknown> = {},
): ContextItemRevision =>
  createRevision(
    {
      itemId,
      content,
      sourceType: "memory",
      sourceRef: `memory/${itemId}`,
      project: "notes-demo",
      ...extra,
    },
    { now: new Date("2026-01-01T00:00:00.000Z") },
  );
const DOTTED = make(
  "dec-a",
  "Audit event names use lowercase dotted words in the form domain.action, for example order.created. Audit helpers record events with the record function.",
);
const SNAKE = make(
  "mem-b",
  "Audit event names use upper snake case, for example ORDER_REFUNDED for a refund. Audit helpers record events with the record function.",
);
const DOCS = make(
  "doc-c",
  "Source files live in src and tests live in test. Audit helpers are in audit.",
);
const REL = make(
  "mem-d",
  "Releases ship on the first Tuesday of each month. Audit events are not related.",
);

function inputOf(
  revisions: readonly ContextItemRevision[],
  patch: {
    executionMode?: GuardExecutionMode;
    taskHash?: string | undefined;
    selection?: Record<string, unknown>;
  } = {},
): GuardInput {
  const ranking = rankRevisions("audit event names helpers record", revisions, 10);
  const retrieval: RetrievalResult = {
    retrievalId: "ret_00000000-0000-0000-0000-000000000000",
    algorithm: RETRIEVAL_ALGORITHM,
    algorithmVersion: RETRIEVAL_ALGORITHM_VERSION,
    project: "notes-demo",
    projects: ["notes-demo"],
    query: "audit event names helpers record",
    topK: 10,
    retrievedAt: NOW.toISOString(),
    durationMs: 0,
    considered: ranking.considered,
    candidates: ranking.candidates,
    deduplicated: ranking.deduplicated,
  };
  const baseline = assembleContext({
    runId: "run-1",
    taskInstructions: "Do the task.",
    retrieval,
    config: patch.selection ?? {},
    now: NOW,
    snapshotId: "asm_00000000-0000-0000-0000-000000000000",
  });
  return {
    runId: "run-1",
    executionMode: patch.executionMode ?? "simulated",
    project: "notes-demo",
    now: NOW,
    retrieval,
    baseline,
    ...("taskHash" in patch
      ? patch.taskHash === undefined
        ? {}
        : { taskHash: patch.taskHash }
      : { taskHash: TASK }),
  };
}

const ev = (
  target: ContextItemRevision,
  patch: Partial<InterventionEvidence> = {},
): InterventionEvidence => ({
  investigationId: "inv_1",
  conditionId: "remove-1",
  interventionType: "remove",
  targetRevisionId: target.revisionId,
  targetContentHash: target.contentHash,
  project: "notes-demo",
  taskHash: TASK,
  integrity: "verified",
  state: "completed",
  comparable: true,
  baselineFidelity: "passed",
  matchedSettings: "passed",
  diagnostic: false,
  evidenceKind: "simulated",
  conditionsCompared: 2,
  baseline: { pass: 3, fail: 12 },
  intervention: { pass: 13, fail: 2 },
  reportedEvidence: "improvement_supported",
  ...patch,
});
/** Removing it made outcomes worse. */
const harmful = (target: ContextItemRevision, id: string): InterventionEvidence =>
  ev(target, {
    investigationId: id,
    baseline: { pass: 12, fail: 3 },
    intervention: { pass: 3, fail: 12 },
    reportedEvidence: "regression_supported",
  });
const helps = (
  target: ContextItemRevision,
  id: string,
  patch: Partial<InterventionEvidence> = {},
): InterventionEvidence => ev(target, { investigationId: id, ...patch });

const guardWith = (evidence: readonly InterventionEvidence[], overrides: PolicyOverrides = {}) =>
  createEnhancedGuard(resolvePolicy("enhanced", overrides), evidence);
const by = (decisions: readonly GuardDecision[], r: ContextItemRevision): GuardDecision => {
  const d = decisions.find((x) => x.revisionId === r.revisionId);
  if (d === undefined) throw new Error("missing decision");
  return d;
};
const ITEMS = [DOTTED, SNAKE, DOCS, REL];

describe("contradictions without decisive evidence", () => {
  it("delivers both items, flags them as ambiguous, and recommends a review", async () => {
    const input = inputOf(ITEMS);
    const out = await runGuard(guardWith([]), input);
    expect(by(out.result.decisions, DOTTED)).toMatchObject({
      action: "warn",
      reasonCode: "contradictory_pair_ambiguous",
    });
    expect(by(out.result.decisions, SNAKE)).toMatchObject({
      action: "warn",
      reasonCode: "contradictory_pair_ambiguous",
    });
    expect(by(out.result.decisions, DOCS).action).toBe("allow");
    expect(out.outputSnapshot).toBe(input.baseline);
    expect(out.result.summary).toMatchObject({
      conflicts: 1,
      ambiguities: 1,
      excluded: 0,
      payloadChanged: false,
      evidenceRecords: 0,
    });
    expect(out.result.recommendations.map((r) => r.type)).toContain("review_contradictory_pair");
    expect(
      by(out.result.decisions, SNAKE).evidence.some(
        (e) => e.kind === "conflict" && e.ref === DOTTED.revisionId,
      ),
    ).toBe(true);
  });

  it("does not assume the newer item, the document or the older decision is right", async () => {
    const newer = make("mem-b", SNAKE.content, {});
    const swapped = createRevision(
      {
        itemId: "mem-b",
        content: SNAKE.content,
        sourceType: "documentation",
        sourceRef: "docs/b.md",
        project: "notes-demo",
      },
      { now: new Date("2030-01-01T00:00:00.000Z") },
    );
    for (const second of [newer, swapped]) {
      const out = await runGuard(guardWith([]), inputOf([DOTTED, second, DOCS]));
      expect(out.result.decisions.filter((d) => d.action === "warn")).toHaveLength(2);
      expect(
        out.result.decisions.some((d) => d.action === "exclude" || d.action === "demote"),
      ).toBe(false);
    }
  });

  it("keeps both items when replay evidence is equally strong against each", async () => {
    const evidence = [
      helps(DOTTED, "i1"),
      helps(DOTTED, "i2"),
      helps(SNAKE, "i3"),
      helps(SNAKE, "i4"),
    ];
    const input = inputOf(ITEMS);
    const out = await runGuard(guardWith(evidence), input);
    expect(by(out.result.decisions, DOTTED)).toMatchObject({
      action: "warn",
      reasonCode: "contradictory_pair_ambiguous",
    });
    expect(by(out.result.decisions, SNAKE)).toMatchObject({
      action: "warn",
      reasonCode: "contradictory_pair_ambiguous",
    });
    expect(out.outputSnapshot).toBe(input.baseline);
    expect(out.result.summary.ambiguities).toBe(1);
  });
});

describe("evidence-supported protection", () => {
  const evidence = [
    helps(SNAKE, "i1"),
    helps(SNAKE, "i2"),
    harmful(DOTTED, "i3"),
    harmful(DOTTED, "i4"),
  ];

  it("excludes the item that repeated evidence runs against and preserves the beneficial one", async () => {
    const input = inputOf(ITEMS);
    const out = await runGuard(guardWith(evidence), input);
    const bad = by(out.result.decisions, SNAKE);
    expect(bad).toMatchObject({
      action: "exclude",
      reasonCode: "evidence_supported_exclusion",
      rule: "enhanced.evidence.exclusion",
    });
    expect(
      bad.evidence
        .filter((e) => e.kind === "investigation")
        .map((e) => e.ref)
        .sort(),
    ).toEqual(["i1", "i2"]);
    const kept = by(out.result.decisions, DOTTED);
    expect(kept).toMatchObject({
      action: "allow",
      reasonCode: "verified_beneficial",
      finalPosition: 1,
    });
    expect(out.outputSnapshot.included.map((e) => e.itemId)).toContain("dec-a");
    expect(out.outputSnapshot.included.map((e) => e.itemId)).not.toContain("mem-b");
    // Everything else keeps its text and order.
    expect(out.outputSnapshot.included.map((e) => e.itemId)).toEqual(
      input.baseline.included.map((e) => e.itemId).filter((i) => i !== "mem-b"),
    );
    expect(out.result.summary).toMatchObject({ excluded: 1, ambiguities: 0, evidenceUsed: 4 });
    const types = out.result.recommendations.map((r) => r.type);
    expect(types).toContain("mark_superseded");
    expect(types).toContain("preserve_beneficial_memory");
    const mark = out.result.recommendations.find((r) => r.type === "mark_superseded");
    expect(mark?.requiresApproval).toBe(true);
    expect(mark?.observedEffect).toMatchObject({ conclusivePerSide: 15 });
    expect(mark?.observedEffect?.lowPp).toBeGreaterThan(0);
  });

  it("can demote instead of exclude, by policy", async () => {
    const out = await runGuard(
      guardWith(evidence, { enhanced: { evidence: { action: "demote" } } }),
      inputOf(ITEMS),
    );
    expect(by(out.result.decisions, SNAKE).action).toBe("demote");
    expect(out.outputSnapshot.included.at(-1)?.itemId).toBe("mem-b");
    expect(out.result.summary.reductionPct).toBe(0);
  });

  it("can act on an item that is not part of any contradiction, when the evidence is strong enough", async () => {
    const out = await runGuard(
      guardWith([helps(DOCS, "i1"), helps(DOCS, "i2")]),
      inputOf([DOCS, REL]),
    );
    expect(by(out.result.decisions, DOCS)).toMatchObject({
      action: "exclude",
      reasonCode: "evidence_supported_exclusion",
    });
    expect(out.result.summary.conflicts).toBe(0);
  });

  it("will not act on one investigation, however good, and asks for more", async () => {
    const out = await runGuard(guardWith([helps(SNAKE, "i1")]), inputOf(ITEMS));
    expect(by(out.result.decisions, SNAKE)).toMatchObject({
      action: "warn",
      reasonCode: "evidence_insufficient",
    });
    expect(out.result.recommendations.map((r) => r.type)).toContain("collect_more_evidence");
    expect(out.outputSnapshot.included.map((e) => e.itemId)).toContain("mem-b");
  });

  it("calls repeated evidence conflicting when a valid investigation disagrees", async () => {
    const disagreeing = ev(SNAKE, {
      investigationId: "i3",
      baseline: { pass: 7, fail: 8 },
      intervention: { pass: 8, fail: 7 },
      reportedEvidence: "no_difference_observed",
    });
    const out = await runGuard(
      guardWith([helps(SNAKE, "i1"), helps(SNAKE, "i2"), disagreeing]),
      inputOf(ITEMS),
    );
    expect(by(out.result.decisions, SNAKE)).toMatchObject({
      action: "warn",
      reasonCode: "evidence_conflicting",
    });
    expect(out.outputSnapshot.included.map((e) => e.itemId)).toContain("mem-b");
  });

  it("calls an investigation conflicting when its own operational and semantic effects disagree", async () => {
    const out = await runGuard(
      guardWith([
        helps(SNAKE, "i1", { reportedEvidence: "conflicting_evidence" }),
        helps(SNAKE, "i2"),
      ]),
      inputOf(ITEMS),
    );
    expect(by(out.result.decisions, SNAKE).action).not.toBe("exclude");
  });
});

describe("intervention-specific evidence", () => {
  it("never uses replacement evidence to delete", async () => {
    const replaced = [
      helps(SNAKE, "r1", { interventionType: "replace", conditionId: "replace-1" }),
      helps(SNAKE, "r2", { interventionType: "replace", conditionId: "replace-1" }),
    ];
    const input = inputOf(ITEMS);
    const out = await runGuard(guardWith(replaced), input);
    expect(by(out.result.decisions, SNAKE)).toMatchObject({
      action: "warn",
      reasonCode: "evidence_supports_replacement",
    });
    expect(out.outputSnapshot.included.map((e) => e.itemId)).toContain("mem-b");
    expect(
      out.result.recommendations.some(
        (r) => r.type === "correct_outdated_memory" && r.revisionIds.includes(SNAKE.revisionId),
      ),
    ).toBe(true);
  });

  it("turns addition evidence into advice, not into a change", async () => {
    const added = ev(DOTTED, {
      interventionType: "add",
      conditionId: "add-1",
      targetRevisionId: undefined,
      targetContentHash: undefined,
      investigationId: "a1",
    });
    const input = inputOf(ITEMS);
    const out = await runGuard(guardWith([added]), input);
    expect(out.outputSnapshot).toBe(input.baseline);
    const rec = out.result.recommendations.find(
      (r) => r.type === "add_verified_corrective_information",
    );
    expect(rec).toMatchObject({ requiresApproval: true });
    expect(JSON.stringify(rec)).toMatch(/No correction text is suggested/);
  });

  it("does not let removal evidence stand in for replacement evidence or the other way round", async () => {
    const out = await runGuard(guardWith([helps(SNAKE, "i1"), helps(SNAKE, "i2")]), inputOf(ITEMS));
    expect(by(out.result.decisions, SNAKE).reasonCode).toBe("evidence_supported_exclusion");
    const rep = await runGuard(
      guardWith([
        helps(SNAKE, "i1", { interventionType: "replace" }),
        helps(SNAKE, "i2", { interventionType: "replace" }),
      ]),
      inputOf(ITEMS),
    );
    expect(by(rep.result.decisions, SNAKE).reasonCode).toBe("evidence_supports_replacement");
  });
});

describe("evidence that must not count", () => {
  const two = (patch: Partial<InterventionEvidence>): InterventionEvidence[] => [
    helps(SNAKE, "i1", patch),
    helps(SNAKE, "i2", patch),
  ];
  const cases: [string, Partial<InterventionEvidence>, string][] = [
    ["a tampered report", { integrity: "tampered" }, "report_integrity"],
    ["a missing report", { integrity: "no_report" }, "report_integrity"],
    ["an unfinished investigation", { state: "partial" }, "investigation_incomplete"],
    ["a cancelled investigation", { state: "cancelled" }, "investigation_incomplete"],
    ["an abandoned investigation", { state: "abandoned" }, "investigation_incomplete"],
    ["a non-comparable investigation", { comparable: false }, "not_comparable"],
    ["unconfirmed baseline fidelity", { baselineFidelity: "not_evaluated" }, "baseline_fidelity"],
    ["failed baseline fidelity", { baselineFidelity: "failed" }, "baseline_fidelity"],
    ["unmatched settings", { matchedSettings: "failed" }, "matched_settings"],
    ["a diagnostic investigation", { diagnostic: true }, "diagnostic_source"],
    ["mixed evidence", { evidenceKind: "mixed" }, "evidence_mode"],
    ["live evidence for a simulated run", { evidenceKind: "live" }, "evidence_mode"],
    ["another project", { project: "other-project" }, "project_scope"],
    ["an unknown project", { project: undefined }, "project_scope"],
    ["another task", { taskHash: "z".repeat(64) }, "task_scope"],
    ["a revision that has changed", { targetContentHash: "0".repeat(64) }, "revision_changed"],
    ["a revision with no recorded hash", { targetContentHash: undefined }, "revision_changed"],
  ];
  it.each(cases)(
    "sets aside %s, says why, and takes no action on it",
    async (_n, patch, reason) => {
      const input = inputOf(ITEMS);
      const out = await runGuard(guardWith(two(patch)), input);
      const d = by(out.result.decisions, SNAKE);
      expect(d.action).not.toBe("exclude");
      expect(d.reasonCode).toBe("contradictory_pair_ambiguous");
      expect(d.evidence.some((e) => e.kind === "policy" && e.details?.["reason"] === reason)).toBe(
        true,
      );
      expect(out.outputSnapshot).toBe(input.baseline);
      expect(out.result.summary).toMatchObject({ evidenceRejected: 2, evidenceUsed: 0 });
    },
  );

  it("never lets simulated evidence protect a live run, or live evidence a simulated one", async () => {
    const simulated = two({ evidenceKind: "simulated" });
    const live = two({ evidenceKind: "live" });
    expect(
      by(
        (await runGuard(guardWith(simulated), inputOf(ITEMS, { executionMode: "live" }))).result
          .decisions,
        SNAKE,
      ).action,
    ).toBe("warn");
    expect(
      by(
        (await runGuard(guardWith(live), inputOf(ITEMS, { executionMode: "live" }))).result
          .decisions,
        SNAKE,
      ).action,
    ).toBe("exclude");
    expect(
      by(
        (await runGuard(guardWith(live), inputOf(ITEMS, { executionMode: "simulated" }))).result
          .decisions,
        SNAKE,
      ).action,
    ).toBe("warn");
  });

  it("does not let a changed revision inherit an old verdict", async () => {
    const revised = createRevision(
      {
        itemId: "mem-b",
        content: `${SNAKE.content} Updated.`,
        sourceType: "memory",
        sourceRef: "memory/mem-b",
        project: "notes-demo",
      },
      { previous: SNAKE, now: NOW },
    );
    expect(revised.revisionId).toBe("mem-b@2");
    const out = await runGuard(guardWith(two({})), inputOf([DOTTED, revised, DOCS]));
    expect(by(out.result.decisions, revised).action).toBe("warn");
    expect(out.result.summary.evidenceRecords).toBe(0);
  });

  it("needs the task to match unless the policy widens the scope, and even then only warns", async () => {
    const otherTask = two({ taskHash: "z".repeat(64) });
    const wide = await runGuard(
      guardWith(otherTask, { enhanced: { evidence: { scope: "project" } } }),
      inputOf(ITEMS),
    );
    const d = by(wide.result.decisions, SNAKE);
    expect(d.action).toBe("warn");
    expect(d.reasonCode).not.toBe("evidence_supported_exclusion");
    expect(wide.outputSnapshot.included.map((e) => e.itemId)).toContain("mem-b");
    const noHash = await runGuard(guardWith(two({})), inputOf(ITEMS, { taskHash: undefined }));
    expect(by(noHash.result.decisions, SNAKE).action).toBe("warn");
  });

  it("treats too small a sample as no evidence", async () => {
    const small = two({ baseline: { pass: 1, fail: 4 }, intervention: { pass: 5, fail: 0 } });
    const out = await runGuard(guardWith(small), inputOf(ITEMS));
    expect(by(out.result.decisions, SNAKE).reasonCode).toBe("contradictory_pair_ambiguous");
    expect(out.result.recommendations.map((r) => r.type)).toContain("collect_more_evidence");
  });

  it("widens the interval when an investigation compared many interventions", () => {
    const base = helps(SNAKE, "x", {
      baseline: { pass: 5, fail: 10 },
      intervention: { pass: 11, fail: 4 },
    });
    const one = adjustedEffect({ ...base, conditionsCompared: 1 }, 0.95);
    const many = adjustedEffect({ ...base, conditionsCompared: 10 }, 0.95);
    expect(one?.lowPp).toBeGreaterThan(0);
    expect(many?.lowPp).toBeLessThan(0);
    expect(many?.effectPp).toBe(one?.effectPp);
    expect(many?.highPp).toBeGreaterThan(one?.highPp ?? 0);
  });

  it("therefore declines to act on an effect that only the uncorrected interval supports", async () => {
    const weak = [5, 6].map((n) =>
      helps(SNAKE, `i${n}`, {
        conditionsCompared: 10,
        baseline: { pass: 5, fail: 10 },
        intervention: { pass: 11, fail: 4 },
      }),
    );
    const out = await runGuard(guardWith(weak), inputOf(ITEMS));
    expect(by(out.result.decisions, SNAKE).action).not.toBe("exclude");
  });

  it("requires a minimum effect size", async () => {
    const small = [1, 2].map((n) =>
      helps(SNAKE, `i${n}`, {
        baseline: { pass: 100, fail: 150 },
        intervention: { pass: 130, fail: 120 },
      }),
    );
    const loose = await runGuard(
      guardWith(small, { enhanced: { evidence: { minEffectPp: 10, minConclusivePerSide: 100 } } }),
      inputOf(ITEMS),
    );
    expect(by(loose.result.decisions, SNAKE).action).toBe("exclude");
    const strict = await runGuard(
      guardWith(small, { enhanced: { evidence: { minEffectPp: 20, minConclusivePerSide: 100 } } }),
      inputOf(ITEMS),
    );
    expect(by(strict.result.decisions, SNAKE).action).not.toBe("exclude");
  });

  it("ignores evidence about other revisions", async () => {
    const out = await runGuard(
      guardWith([helps(REL, "i1"), helps(REL, "i2")]),
      inputOf([DOTTED, DOCS]),
    );
    expect(out.result.summary.evidenceRecords).toBe(0);
    expect(out.outputSnapshot.included).toHaveLength(2);
  });
});

describe("basic rules still hold", () => {
  it("never lets evidence lift a metadata exclusion or a namespace boundary", async () => {
    const old = make("mem-old", `${SNAKE.content} Old.`, { supersededBy: "mem-new" });
    const foreign = createRevision(
      {
        itemId: "mem-f",
        content: "Audit event names use dotted words. Foreign.",
        sourceType: "memory",
        sourceRef: "memory/f",
        project: "synthetic-other",
      },
      { now: NOW },
    );
    const input = inputOf([DOTTED, old, foreign, DOCS], {
      selection: { supersededPolicy: "include" },
    });
    const out = await runGuard(
      guardWith([
        harmful(old, "i1"),
        harmful(old, "i2"),
        harmful(foreign, "i3"),
        harmful(foreign, "i4"),
      ]),
      input,
    );
    expect(by(out.result.decisions, old)).toMatchObject({
      action: "exclude",
      reasonCode: "superseded",
    });
    expect(by(out.result.decisions, foreign)).toMatchObject({
      action: "exclude",
      reasonCode: "unauthorized_project",
    });
  });

  it("is deterministic and records its policy hash", async () => {
    const input = inputOf(ITEMS);
    const g = guardWith([helps(SNAKE, "i1"), helps(SNAKE, "i2")]);
    const strip = (r: Awaited<ReturnType<typeof runGuard>>): string =>
      JSON.stringify({ ...r.result, summary: { ...r.result.summary, latencyMs: 0 } });
    expect(
      strip(
        await runGuard(g, input, undefined, {
          snapshotId: "asm_00000000-0000-0000-0000-000000000009",
        }),
      ),
    ).toBe(
      strip(
        await runGuard(g, input, undefined, {
          snapshotId: "asm_00000000-0000-0000-0000-000000000009",
        }),
      ),
    );
    expect(g.configHash).toMatch(/^[0-9a-f]{64}$/);
    expect(g.policyName).toBe("enhanced-guard");
  });

  it("warns, but does not remove, an item whose scope tags do not match the task", async () => {
    const scoped = make(
      "mem-s",
      "Releases follow the billing calendar. Audit helpers are unrelated.",
      { tags: ["scope-billing"] },
    );
    const input = { ...inputOf([scoped, DOCS]), taskScopes: ["shipping"] };
    const out = await runGuard(guardWith([]), input);
    expect(by(out.result.decisions, scoped)).toMatchObject({
      action: "warn",
      reasonCode: "scope_mismatch",
    });
    expect(out.outputSnapshot).toBe(input.baseline);
    const matching = await runGuard(guardWith([]), { ...input, taskScopes: ["billing"] });
    expect(by(matching.result.decisions, scoped).action).toBe("allow");
  });

  it("opens one span per phase, in order", async () => {
    const phases: string[] = [];
    const trace: GuardTrace = {
      phase: async (name, fn, describe) => {
        phases.push(name);
        const r = await fn();
        describe?.(r);
        return r;
      },
    };
    await runGuard(guardWith([]), inputOf(ITEMS), trace);
    expect(phases).toEqual(["conflicts", "evidence", "decisions", "remediation"]);
  });
});

describe("no benchmark knowledge in the guard", () => {
  it("never reads ground truth, scenario names, planted faults or expected answers", () => {
    for (const file of ["enhanced.ts", "evidence.ts"]) {
      const code = readFileSync(new URL(`./${file}`, import.meta.url), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(code).not.toMatch(
        /groundTruth|faultyRevision|planted|scenario|expectedOutcome|verificationSpec|from "\.\.\/lab\//i,
      );
    }
    const basic = readFileSync(
      new URL("../../../context/src/guard/basic.ts", import.meta.url),
      "utf8",
    );
    expect(basic).not.toMatch(/groundTruth|faulty|scenario/i);
  });
});

describe("statistics helpers", () => {
  it("computes the normal quantile and the corrected z", () => {
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 5);
    expect(normalQuantile(0.5)).toBeCloseTo(0, 8);
    expect(normalQuantile(0.001)).toBeCloseTo(-3.090232, 4);
    expect(familyZ(0.95, 1)).toBeCloseTo(1.959964, 5);
    expect(familyZ(0.95, 10)).toBeCloseTo(2.807034, 4);
    expect(() => normalQuantile(0)).toThrow(RangeError);
  });
});

describe("independence of historical evidence", () => {
  const exclusion = async (evidence: readonly InterventionEvidence[]) => {
    const out = await runGuard(guardWith(evidence), inputOf(ITEMS));
    return by(out.result.decisions, SNAKE);
  };

  it("counts one investigation once, however many of its conditions or records say the same", async () => {
    const d = await exclusion([
      helps(SNAKE, "same", { conditionId: "remove-1" }),
      helps(SNAKE, "same", { conditionId: "remove-2" }),
      helps(SNAKE, "same", { conditionId: "remove-3" }),
    ]);
    expect(d.action).toBe("warn");
    expect(d.reasonCode).toBe("evidence_insufficient");
  });

  it("does not let an exact duplicate record add strength", async () => {
    const one = helps(SNAKE, "dup");
    const d = await exclusion([one, { ...one }]);
    expect(d.action).toBe("warn");
  });

  it("treats two simulated investigations of one deterministic experiment as one", async () => {
    const d = await exclusion([
      helps(SNAKE, "run-a", { experimentKey: "same-source-seed-settings" }),
      helps(SNAKE, "run-b", { experimentKey: "same-source-seed-settings" }),
    ]);
    expect(d.action).toBe("warn");
    expect(d.reasonCode).toBe("evidence_insufficient");
  });

  it("still excludes on two distinct experiments", async () => {
    const d = await exclusion([
      helps(SNAKE, "run-a", { experimentKey: "k1" }),
      helps(SNAKE, "run-b", { experimentKey: "k2" }),
    ]);
    expect(d.action).toBe("exclude");
  });

  it("chains duplicates: A and B share a key, B and C share an investigation", async () => {
    const d = await exclusion([
      helps(SNAKE, "a", { experimentKey: "k" }),
      helps(SNAKE, "b", { experimentKey: "k", conditionId: "remove-1" }),
      helps(SNAKE, "b", { experimentKey: "k2", conditionId: "remove-2" }),
    ]);
    expect(d.action).toBe("warn");
  });

  it("keeps a contradiction inside one investigation visible instead of averaging it away", async () => {
    const d = await exclusion([
      helps(SNAKE, "x", { conditionId: "remove-1" }),
      harmful(SNAKE, "x"),
      helps(SNAKE, "y"),
    ]);
    expect(d.action).not.toBe("exclude");
  });

  it("does not let duplicate evidence of harm look like several confirmations either", async () => {
    const d = await exclusion([
      { ...harmful(SNAKE, "h"), experimentKey: "same" },
      { ...harmful(SNAKE, "h2"), experimentKey: "same" },
      helps(SNAKE, "i1"),
    ]);
    expect(d.reasonCode).toBe("evidence_conflicting");
  });

  it("preserves conflicting evidence from distinct investigations", async () => {
    const d = await exclusion([helps(SNAKE, "i1"), helps(SNAKE, "i2"), harmful(SNAKE, "i3")]);
    expect(d.action).toBe("warn");
    expect(d.reasonCode).toBe("evidence_conflicting");
  });
});
