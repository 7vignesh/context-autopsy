import { describe, expect, it } from "vitest";
import { assembleContext, reconstructContext } from "../assembly.js";
import type { AssemblySnapshot, SelectionConfig } from "../assembly.js";
import { ContextError } from "../errors.js";
import { RETRIEVAL_ALGORITHM, RETRIEVAL_ALGORITHM_VERSION, rankRevisions } from "../retrieval.js";
import type { RetrievalResult } from "../retrieval.js";
import type { ContextItemRevision } from "../schema.js";
import { revision } from "../test-support.js";
import { applyGuard } from "./apply.js";
import { createBasicGuard, createNoGuard } from "./basic.js";
import { defaultPolicy, policyConfigHash, resolvePolicy } from "./policy.js";
import { suggestRemediation } from "./remediation.js";
import { runGuard } from "./run.js";
import type { ContextGuard, GuardDecision, GuardInput } from "./types.js";

const NOW = new Date("2026-06-01T00:00:00.000Z");
const LAX: Partial<SelectionConfig> = { supersededPolicy: "include", validityPolicy: "include" };

function retrievalOf(
  revisions: readonly ContextItemRevision[],
  project = "notes-demo",
): RetrievalResult {
  const ranking = rankRevisions("tag helpers", revisions, 10);
  return {
    retrievalId: "ret_00000000-0000-0000-0000-000000000000",
    algorithm: RETRIEVAL_ALGORITHM,
    algorithmVersion: RETRIEVAL_ALGORITHM_VERSION,
    project,
    projects: [project],
    query: "tag helpers",
    topK: 10,
    retrievedAt: NOW.toISOString(),
    durationMs: 0,
    considered: ranking.considered,
    candidates: ranking.candidates,
    deduplicated: ranking.deduplicated,
  };
}

function inputOf(
  revisions: readonly ContextItemRevision[],
  options: { selection?: Partial<SelectionConfig>; retrieval?: RetrievalResult; now?: Date } = {},
): GuardInput {
  const retrieval = options.retrieval ?? retrievalOf(revisions);
  const baseline: AssemblySnapshot = assembleContext({
    runId: "run-1",
    taskInstructions: "Do the task.",
    retrieval,
    config: options.selection ?? {},
    now: options.now ?? NOW,
    snapshotId: "asm_00000000-0000-0000-0000-000000000000",
  });
  return {
    runId: "run-1",
    executionMode: "simulated",
    project: "notes-demo",
    now: options.now ?? NOW,
    retrieval,
    baseline,
  };
}

const basic = (overrides = {}): ContextGuard => createBasicGuard(resolvePolicy("basic", overrides));
const rev = (itemId: string, extra: Record<string, unknown> = {}): ContextItemRevision =>
  revision({
    itemId,
    content: `Tag helpers for ${itemId} live in text.ts and handle tags.`,
    ...extra,
  });
const decisionFor = (decisions: readonly GuardDecision[], id: string): GuardDecision => {
  const d = decisions.find((x) => x.revisionId === id);
  if (d === undefined) throw new Error(`no decision for ${id}`);
  return d;
};

describe("NoGuard", () => {
  it("allows everything and returns the baseline itself, byte for byte", async () => {
    const input = inputOf([rev("a"), rev("b"), rev("c")]);
    const out = await runGuard(createNoGuard(resolvePolicy("none")), input);
    expect(out.outputSnapshot).toBe(input.baseline);
    expect(out.outputSnapshot.payload).toBe(input.baseline.payload);
    expect(out.result.decisions.map((d) => [d.action, d.reasonCode])).toEqual(
      Array(3).fill(["allow", "guard_disabled"]),
    );
    expect(out.result.summary).toMatchObject({
      mode: "none",
      payloadChanged: false,
      reductionPct: 0,
      recommendations: 0,
    });
  });
});

describe("BasicGuard on a clean context", () => {
  it("changes nothing and says there is nothing to act on", async () => {
    const input = inputOf([rev("a"), rev("b"), rev("c")]);
    const out = await runGuard(basic(), input);
    expect(out.outputSnapshot).toBe(input.baseline);
    expect(
      out.result.decisions.every((d) => d.action === "allow" && d.reasonCode === "no_concern"),
    ).toBe(true);
    expect(out.result.summary.payloadChanged).toBe(false);
    expect(out.result.recommendations.map((r) => r.type)).toEqual(["no_action"]);
    expect(out.result.decisions.map((d) => [d.originalPosition, d.finalPosition])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });

  it("never excludes an item for its age alone", async () => {
    const old = revision(
      { itemId: "ancient", content: "Tag helpers for ancient live in text.ts." },
      new Date("2001-01-01T00:00:00.000Z"),
    );
    const input = inputOf([old, rev("b")]);
    const out = await runGuard(basic(), input);
    expect(decisionFor(out.result.decisions, "ancient@1").action).toBe("allow");
    expect(out.outputSnapshot).toBe(input.baseline);
  });
});

describe("BasicGuard rules", () => {
  it("excludes an explicitly superseded revision that the pipeline still delivered, and keeps the rest in order", async () => {
    const input = inputOf([rev("a"), rev("old", { supersededBy: "new" }), rev("c")], {
      selection: LAX,
    });
    expect(input.baseline.included.map((e) => e.itemId).sort()).toEqual(["a", "c", "old"]);
    const out = await runGuard(basic(), input);
    const d = decisionFor(out.result.decisions, "old@1");
    expect(d).toMatchObject({
      action: "exclude",
      reasonCode: "superseded",
      rule: "basic.superseded",
      stage: "guard",
      overrideUsed: false,
      finalPosition: undefined,
    });
    expect(d.evidence[0]).toMatchObject({ kind: "metadata", ref: "new" });
    // The other items keep their text and relative order.
    const before = input.baseline.included.map((e) => e.revisionId).filter((r) => r !== "old@1");
    expect(out.outputSnapshot.included.map((e) => e.revisionId)).toEqual(before);
    expect(out.outputSnapshot.included.map((e) => e.position)).toEqual([1, 2]);
    expect(
      out.outputSnapshot.excluded.some((e) => e.revisionId === "old@1" && e.reason === "guard"),
    ).toBe(true);
    expect(out.result.summary).toMatchObject({ excluded: 1, allowed: 2, payloadChanged: true });
    expect(out.result.summary.reductionPct).toBeGreaterThan(0);
    reconstructContext(out.outputSnapshot);
  });

  it("does not pretend to detect what the pipeline already excluded, and records which stage did", async () => {
    const dup = revision({ itemId: "dup", content: rev("a").content });
    const input = inputOf([rev("a"), rev("old", { supersededBy: "new" }), dup, rev("c")]);
    const out = await runGuard(basic(), input);
    const stages = Object.fromEntries(
      out.result.upstream.map((u) => [u.itemId, [u.stage, u.reason]]),
    );
    expect(stages["old"]).toEqual(["assembly", "superseded"]);
    expect(
      Object.values(stages).some(
        ([stage, reason]) => stage === "retrieval" && reason === "duplicate",
      ),
    ).toBe(true);
    expect(out.result.decisions.some((d) => d.itemId === "old")).toBe(false);
    expect(out.result.summary.upstreamExcluded).toBe(out.result.upstream.length);
    expect(out.outputSnapshot).toBe(input.baseline);
  });

  it("applies the expiry and validity boundaries exactly", async () => {
    const at = (ms: number): string => new Date(NOW.getTime() + ms).toISOString();
    const items = [
      rev("expires-now", { validUntil: at(0) }),
      rev("expired", { validUntil: at(-1) }),
      rev("starts-now", { validFrom: at(0) }),
      rev("starts-later", { validFrom: at(1) }),
    ];
    const out = await runGuard(basic(), inputOf(items, { selection: LAX }));
    const by = (id: string) => decisionFor(out.result.decisions, `${id}@1`);
    expect(by("expires-now").action).toBe("allow");
    expect(by("expired")).toMatchObject({ action: "exclude", reasonCode: "expired" });
    expect(by("starts-now").action).toBe("allow");
    expect(by("starts-later")).toMatchObject({ action: "exclude", reasonCode: "not_yet_valid" });
  });

  it("excludes another namespace as a hard boundary that no override can lift", async () => {
    const foreign = revision({
      itemId: "foreign",
      project: "synthetic-other",
      content: "Tag helpers for foreign live in text.ts.",
    });
    const items = [rev("a"), foreign];
    const retrieval = retrievalOf(items);
    const input = inputOf(items, { retrieval });
    expect(input.baseline.included.map((e) => e.itemId)).toContain("foreign");
    const plain = await runGuard(basic(), input);
    expect(decisionFor(plain.result.decisions, "foreign@1")).toMatchObject({
      action: "exclude",
      reasonCode: "unauthorized_project",
      overrideRejected: false,
    });
    const overridden = await runGuard(basic({ basic: { allowRevisions: ["foreign@1"] } }), input);
    expect(decisionFor(overridden.result.decisions, "foreign@1")).toMatchObject({
      action: "exclude",
      overrideUsed: false,
      overrideRejected: true,
    });
    expect(overridden.outputSnapshot.included.map((e) => e.itemId)).not.toContain("foreign");
    // Only an explicit namespace list in the policy opens the boundary.
    const listed = await runGuard(
      basic({ basic: { additionalAllowedProjects: ["synthetic-other"] } }),
      input,
    );
    expect(decisionFor(listed.result.decisions, "foreign@1").action).toBe("allow");
  });

  it("treats content that does not match its hash as a hard exclusion", async () => {
    const good = rev("a");
    const items = [good, rev("b")];
    const retrieval = retrievalOf(items);
    const input = inputOf(items, { retrieval });
    const forged: RetrievalResult = {
      ...retrieval,
      candidates: retrieval.candidates.map((c) =>
        c.revision.revisionId === "a@1"
          ? { ...c, revision: { ...c.revision, content: "Something else entirely." } }
          : c,
      ),
    };
    const out = await runGuard(basic({ basic: { allowRevisions: ["a@1"] } }), {
      ...input,
      retrieval: forged,
    });
    expect(decisionFor(out.result.decisions, "a@1")).toMatchObject({
      action: "exclude",
      reasonCode: "content_hash_mismatch",
      overrideRejected: true,
    });
  });

  it("lets an explicit override allow a soft rule, and says so", async () => {
    const input = inputOf([rev("a"), rev("old", { supersededBy: "new" })], { selection: LAX });
    const out = await runGuard(basic({ basic: { allowRevisions: ["old@1"] } }), input);
    expect(decisionFor(out.result.decisions, "old@1")).toMatchObject({
      action: "allow",
      reasonCode: "override_allowed",
      overrideUsed: true,
    });
    expect(out.outputSnapshot).toBe(input.baseline);
    expect(out.result.recommendations.some((r) => r.title.includes("override"))).toBe(true);
  });

  it("flags exact duplicates that reach the guard", async () => {
    const a = rev("a");
    const copy = revision({ itemId: "copy", content: a.content });
    const items = [a, copy, rev("c")];
    const retrieval = retrievalOf([a, rev("c")]);
    const merged: RetrievalResult = {
      ...retrieval,
      candidates: [
        ...retrieval.candidates,
        { revision: copy, rank: retrieval.candidates.length + 1, score: 1, matchedTerms: [] },
      ],
    };
    void items;
    const input = inputOf([], { retrieval: merged });
    const out = await runGuard(basic(), input);
    expect(decisionFor(out.result.decisions, "copy@1")).toMatchObject({
      action: "exclude",
      reasonCode: "duplicate_content",
    });
    expect(decisionFor(out.result.decisions, "copy@1").evidence[0]?.ref).toBe("a@1");
    expect(decisionFor(out.result.decisions, "a@1").action).toBe("allow");
  });

  it("warns, without changing the payload, about inconsistent metadata and unknown records", async () => {
    const selfSuperseded = rev("loop", { supersededBy: "loop" });
    const input = inputOf([selfSuperseded, rev("b")], { selection: LAX });
    const out = await runGuard(basic({ basic: { superseded: "warn" } }), input);
    expect(decisionFor(out.result.decisions, "loop@1")).toMatchObject({
      action: "warn",
      reasonCode: "invalid_metadata",
    });
    expect(out.outputSnapshot).toBe(input.baseline);
    const noRecord = await runGuard(basic(), { ...input, retrieval: undefined });
    expect(
      noRecord.result.decisions.every(
        (d) => d.action === "warn" && d.reasonCode === "invalid_metadata",
      ),
    ).toBe(true);
    expect(noRecord.outputSnapshot).toBe(input.baseline);
  });

  it("reports the strictest of several rules and every piece of evidence", async () => {
    const input = inputOf(
      [
        rev("a"),
        rev("x", { supersededBy: "y", validUntil: new Date(NOW.getTime() - 5).toISOString() }),
      ],
      { selection: LAX },
    );
    const out = await runGuard(basic(), input);
    const d = decisionFor(out.result.decisions, "x@1");
    expect(d).toMatchObject({ action: "exclude", reasonCode: "superseded" });
    expect(d.evidence.map((e) => e.summary).join(" ")).toMatch(/superseded.*validity window/);
  });

  it("can be told to warn instead of exclude", async () => {
    const input = inputOf([rev("a"), rev("old", { supersededBy: "new" })], { selection: LAX });
    const out = await runGuard(basic({ basic: { superseded: "warn" } }), input);
    expect(decisionFor(out.result.decisions, "old@1")).toMatchObject({
      action: "warn",
      reasonCode: "superseded",
    });
    expect(out.outputSnapshot).toBe(input.baseline);
  });

  it("is deterministic and never touches its input", async () => {
    const items = [rev("a"), rev("old", { supersededBy: "new" }), rev("c")];
    const input = inputOf(items, { selection: LAX });
    const frozen = JSON.stringify(input);
    const a = await runGuard(basic(), input, undefined, {
      snapshotId: "asm_00000000-0000-0000-0000-000000000001",
    });
    const b = await runGuard(basic(), input, undefined, {
      snapshotId: "asm_00000000-0000-0000-0000-000000000001",
    });
    const strip = (r: { result: { summary: { latencyMs: number } } }): string =>
      JSON.stringify({ ...r.result, summary: { ...r.result.summary, latencyMs: 0 } });
    expect(strip(a)).toBe(strip(b));
    expect(JSON.stringify(input)).toBe(frozen);
    expect(a.result.configHash).toBe(policyConfigHash(resolvePolicy("basic")));
  });
});

describe("applyGuard", () => {
  const exclude = (id: string, itemId: string, pos: number): GuardDecision => ({
    revisionId: id,
    itemId,
    action: "exclude",
    reasonCode: "superseded",
    rule: "t",
    stage: "guard",
    evidence: [],
    policyVersion: "t",
    originalPosition: pos,
    finalPosition: undefined,
    overrideUsed: false,
    overrideRejected: false,
  });
  const allow = (id: string, itemId: string, pos: number): GuardDecision => ({
    ...exclude(id, itemId, pos),
    action: "allow",
    reasonCode: "no_concern",
  });

  it("never backfills an item that a budget left out", () => {
    const items = [rev("a"), rev("b"), rev("c")];
    const input = inputOf(items, { selection: { maxItems: 2 } });
    expect(input.baseline.included).toHaveLength(2);
    const [first, second] = input.baseline.included;
    const out = applyGuard(input.baseline, [
      exclude(first!.revisionId, first!.itemId, 1),
      allow(second!.revisionId, second!.itemId, 2),
    ]);
    expect(out.included.map((e) => e.revisionId)).toEqual([second!.revisionId]);
    expect(out.excluded.filter((e) => e.reason === "max_items")).toHaveLength(1);
  });

  it("keeps every hard limit and can only shrink the payload", () => {
    const input = inputOf([rev("a"), rev("b"), rev("c")], { selection: { maxPayloadChars: 1500 } });
    const decisions = input.baseline.included.map((e, i) =>
      i === 0 ? exclude(e.revisionId, e.itemId, 1) : allow(e.revisionId, e.itemId, i + 1),
    );
    const out = applyGuard(input.baseline, decisions);
    expect(out.payloadChars).toBeLessThan(input.baseline.payloadChars);
    expect(out.payloadChars).toBeLessThanOrEqual(input.baseline.config.maxPayloadChars);
  });

  it("demotes to the end and keeps the rest in order; demoting the last item changes nothing", () => {
    const input = inputOf([rev("a"), rev("b"), rev("c")]);
    const ids = input.baseline.included.map((e) => e.revisionId);
    const dem = (i: number): GuardDecision[] =>
      input.baseline.included.map((e, k) => ({
        ...allow(e.revisionId, e.itemId, k + 1),
        action: k === i ? ("demote" as const) : ("allow" as const),
      }));
    const moved = applyGuard(input.baseline, dem(0));
    expect(moved.included.map((e) => e.revisionId)).toEqual([ids[1], ids[2], ids[0]]);
    expect(moved.payloadChars).toBe(input.baseline.payloadChars);
    const last = applyGuard(input.baseline, dem(2));
    expect(last).toBe(input.baseline);
  });

  it("reports when all optional context is excluded, and sends no context", async () => {
    const input = inputOf([rev("a", { supersededBy: "z" }), rev("b", { supersededBy: "z" })], {
      selection: LAX,
    });
    const out = await runGuard(basic(), input);
    expect(out.outputSnapshot.payload).toBeUndefined();
    expect(out.result.summary).toMatchObject({
      allContextExcluded: true,
      finalPayloadChars: 0,
      reductionPct: 100,
    });
  });

  it("rejects a tampered baseline, a missing decision and a decision for an item that was not delivered", () => {
    const input = inputOf([rev("a"), rev("b")]);
    const tampered = { ...input.baseline, payload: `${input.baseline.payload ?? ""} ` };
    const all = input.baseline.included.map((e, i) => allow(e.revisionId, e.itemId, i + 1));
    expect(() => applyGuard(tampered, all)).toThrow(ContextError);
    expect(() => applyGuard(input.baseline, all.slice(1))).toThrow(/no guard decision/);
    expect(() => applyGuard(input.baseline, [...all, allow("ghost@1", "ghost", 9)])).toThrow(
      /not delivered/,
    );
  });

  it("a guard that skips an item or invents one is rejected by the runner", async () => {
    const input = inputOf([rev("a"), rev("b")]);
    const skipping: ContextGuard = {
      ...createNoGuard(resolvePolicy("none")),
      evaluate: () => ({
        decisions: [],
        upstream: [],
        recommendations: [],
        conflicts: 0,
        ambiguities: 0,
        evidenceRecords: 0,
        evidenceUsed: 0,
        evidenceRejected: 0,
      }),
    };
    await expect(runGuard(skipping, input)).rejects.toThrow(/every delivered item/);
  });
});

describe("policy", () => {
  it("has explicit, versioned defaults and a stable configuration hash", () => {
    const p = defaultPolicy("enhanced");
    expect(p.version).toBe("guard-policy@1");
    expect(p.basic).toMatchObject({
      superseded: "exclude",
      expired: "exclude",
      notYetValid: "exclude",
      additionalAllowedProjects: [],
    });
    expect(p.enhanced.evidence).toMatchObject({
      minConclusivePerSide: 10,
      minEffectPp: 20,
      minSupportingInvestigations: 2,
      maxContradictingInvestigations: 0,
      scope: "task",
    });
    expect(policyConfigHash(resolvePolicy("enhanced"))).toBe(
      policyConfigHash(resolvePolicy("enhanced")),
    );
    expect(policyConfigHash(resolvePolicy("enhanced"))).not.toBe(
      policyConfigHash(resolvePolicy("basic")),
    );
    expect(
      policyConfigHash(resolvePolicy("enhanced", { enhanced: { evidence: { minEffectPp: 25 } } })),
    ).not.toBe(policyConfigHash(resolvePolicy("enhanced")));
  });

  it.each([
    ["an unknown rule", { basic: { surprise: "exclude" } }],
    ["a bad action", { basic: { superseded: "delete" } }],
    ["a threshold out of range", { enhanced: { evidence: { minConclusivePerSide: 1 } } }],
    ["a fractional count", { enhanced: { evidence: { minSupportingInvestigations: 1.5 } } }],
    ["a malformed namespace", { basic: { additionalAllowedProjects: ["Not Valid!"] } }],
    ["a malformed override", { basic: { allowRevisions: ["no-revision-number"] } }],
    ["duplicate overrides", { basic: { allowRevisions: ["a@1", "a@1"] } }],
    ["a confidence below 80%", { enhanced: { evidence: { familyConfidence: 0.5 } } }],
  ])("rejects %s", (_n, overrides) => {
    expect(() => resolvePolicy("enhanced", overrides as never)).toThrow(ContextError);
  });

  it("is frozen, so a guard cannot change its own rules", () => {
    const p = resolvePolicy("basic");
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.basic)).toBe(true);
  });
});

describe("remediation", () => {
  const mk = (
    reasonCode: GuardDecision["reasonCode"],
    extra: Partial<GuardDecision> = {},
  ): GuardDecision => ({
    revisionId: "m@1",
    itemId: "m",
    action: "exclude",
    reasonCode,
    rule: "t",
    stage: "guard",
    evidence: [],
    policyVersion: "t",
    originalPosition: 1,
    finalPosition: undefined,
    overrideUsed: false,
    overrideRejected: false,
    ...extra,
  });

  it.each([
    ["superseded", "correct_outdated_memory", true],
    ["expired", "correct_outdated_memory", true],
    ["unauthorized_project", "restrict_to_project", true],
    ["evidence_supported_exclusion", "mark_superseded", true],
    ["evidence_supports_replacement", "correct_outdated_memory", true],
    ["verified_beneficial", "preserve_beneficial_memory", false],
    ["evidence_insufficient", "collect_more_evidence", false],
    ["evidence_conflicting", "collect_more_evidence", false],
    ["duplicate_content", "review_suspicious_memory", false],
  ] as const)("%s becomes %s (approval %s)", (reason, type, approval) => {
    const [s] = suggestRemediation([mk(reason)]);
    expect(s).toMatchObject({ type, requiresApproval: approval, revisionIds: ["m@1"] });
    expect(s?.explanation.length).toBeGreaterThan(20);
    expect(s?.suggestedAction.length).toBeGreaterThan(10);
    expect(s?.limitations.length).toBeGreaterThan(0);
  });

  it("makes one suggestion for a contradictory pair, not two", () => {
    const pair = (id: string, other: string): GuardDecision =>
      mk("contradictory_pair_ambiguous", {
        revisionId: id,
        action: "warn",
        evidence: [{ kind: "conflict", summary: "x", ref: other }],
      });
    const out = suggestRemediation([pair("a@1", "b@1"), pair("b@1", "a@1")]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      type: "review_contradictory_pair",
      revisionIds: ["a@1", "b@1"],
      requiresApproval: true,
    });
  });

  it("carries the observed effect and its interval from replay evidence", () => {
    const [s] = suggestRemediation([
      mk("evidence_supported_exclusion", {
        evidence: [
          {
            kind: "investigation",
            summary: "s",
            ref: "inv_1",
            details: { effectPp: 40, lowPp: 12, highPp: 60, conclusivePerSide: 14 },
          },
        ],
      }),
    ]);
    expect(s?.observedEffect).toEqual({
      effectPp: 40,
      lowPp: 12,
      highPp: 60,
      conclusivePerSide: 14,
    });
  });

  it("says nothing needs doing when there is no finding, and never writes correction text", () => {
    expect(suggestRemediation([mk("no_concern", { action: "allow" })]).map((s) => s.type)).toEqual([
      "no_action",
    ]);
    const all = suggestRemediation(
      [
        mk("superseded"),
        mk("evidence_supports_replacement"),
        mk("contradictory_pair_ambiguous", {
          evidence: [{ kind: "conflict", summary: "x", ref: "z@1" }],
        }),
      ],
      {
        additions: [{ kind: "investigation", summary: "adding helped", ref: "inv_2" }],
      },
    );
    expect(all.some((s) => s.type === "add_verified_corrective_information")).toBe(true);
    const text = JSON.stringify(all);
    expect(text).toMatch(/No correction text is suggested/);
    for (const s of all) expect(s.requiresApproval || s.type === "no_action").toBe(true);
  });
});

describe("concurrency", () => {
  it("keeps parallel runs independent when they share a guard", async () => {
    const guard = basic();
    const inputs = [1, 2, 3, 4].map((n) =>
      inputOf([rev(`a${n}`), rev(`old${n}`, { supersededBy: "z" })], { selection: LAX }),
    );
    const results = await Promise.all(inputs.map((i) => runGuard(guard, i)));
    results.forEach((r, i) => {
      expect(r.result.decisions.map((d) => d.itemId).sort()).toEqual(
        [`a${i + 1}`, `old${i + 1}`].sort(),
      );
      expect(r.result.summary.excluded).toBe(1);
    });
  });
});
