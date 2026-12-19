import { afterEach, describe, expect, it } from "vitest";
import { quotaError, scriptedModel } from "@context-autopsy/agent";
import { SqliteProvenanceStore } from "@context-autopsy/storage";
import { runScenario } from "../lab/runner.js";
import { runReplay } from "./replay-run.js";
import type { ReplayRunOptions } from "./replay-run.js";
import { ReplayError, compareWithSource, loadHistoricalSource, sameBudgets } from "./source.js";
import { simulatedResponses } from "../lab/simulated.js";
import {
  MODEL,
  PROVIDER,
  cleanupDirs,
  makeSource,
  scenarioById,
  SCENARIO_ID,
  targetFor,
  telemetry,
  tempParent,
} from "./test-support.js";
import type { SourceFixture } from "./test-support.js";

afterEach(cleanupDirs);

const SOURCE_TABLES = [
  ["agent_runs", "run_id"],
  ["assembly_snapshots", "run_id"],
  ["model_requests", "run_id"],
  ["tool_executions", "run_id"],
  ["lab_executions", "run_id"],
] as const;

/** Every stored row of the source run, as text, to prove that a replay leaves it untouched. */
function sourceRows(fx: SourceFixture): string {
  const runId = fx.run.agent.runId;
  const parts: string[] = SOURCE_TABLES.map(([table, column]) =>
    JSON.stringify(fx.db.all(`SELECT * FROM ${table} WHERE ${column} = ?`, [runId])),
  );
  parts.push(
    JSON.stringify(
      fx.db.all(
        "SELECT v.* FROM verdicts v JOIN lab_executions e ON e.execution_id = v.execution_id WHERE e.run_id = ?",
        [runId],
      ),
    ),
  );
  return parts.join("\n");
}

async function replay(
  fx: SourceFixture,
  spec: ReplayRunOptions["spec"],
  script = simulatedResponses(SCENARIO_ID, "good"),
  extra: Partial<ReplayRunOptions> = {},
) {
  const model = scriptedModel(script);
  const parent = await tempParent();
  const result = await runReplay({
    loaded: fx.loaded,
    source: fx.loadedSource.source,
    spec,
    model,
    target: fx.target,
    telemetry,
    resultsDb: fx.db,
    tempParent: parent,
    ...extra,
  });
  return { result, model, parent };
}

const promptText = (model: ReturnType<typeof scriptedModel>): string =>
  JSON.stringify(model.doGenerateCalls[0]?.prompt);

describe("loading a historical source", () => {
  it("rebuilds the delivered context from the stored snapshot and labels it comparable", async () => {
    const fx = await makeSource();
    const { source, comparability } = fx.loadedSource;
    expect(comparability).toEqual({ comparable: true, differences: [] });
    expect(source.runId).toBe(fx.run.agent.runId);
    expect(source.sourceResult).toBe("FAIL");
    expect(source.diagnostic).toBe(false);
    expect(source.items.map((i) => i.revisionId)).toEqual(
      source.snapshot.included.map((e) => e.revisionId),
    );
    expect(source.items.map((i) => i.revisionId)).toContain("mem-u02@1");
  });

  it("rejects an unknown run", async () => {
    const fx = await makeSource();
    expect(() =>
      loadHistoricalSource({
        resultsDb: fx.db,
        loaded: fx.loaded,
        runId: "nope",
        target: fx.target,
      }),
    ).toThrowError(expect.objectContaining({ code: "source_not_found" }) as Error);
  });

  it("rejects a different scenario hash and a different fixture hash", async () => {
    const fx = await makeSource();
    const other = structuredClone(fx.loaded);
    (other.scenario.hashes as { scenario: string }).scenario = "a".repeat(64);
    const load = (loaded: typeof fx.loaded) => () =>
      loadHistoricalSource({
        resultsDb: fx.db,
        loaded,
        runId: fx.run.agent.runId,
        target: fx.target,
      });
    expect(load(other)).toThrowError(
      expect.objectContaining({ code: "scenario_mismatch" }) as Error,
    );
    const fixture = structuredClone(fx.loaded);
    (fixture.scenario.fixture as { hash: string }).hash = "b".repeat(64);
    expect(load(fixture)).toThrowError(
      expect.objectContaining({ code: "fixture_mismatch" }) as Error,
    );
    // A different scenario entirely.
    expect(load(scenarioById("stale-api-version"))).toThrowError(ReplayError);
  });

  describe("corrupted evidence is rejected", () => {
    const tamper = async (edit: (fx: SourceFixture) => void) => {
      const fx = await makeSource();
      // The snapshot table is immutable by trigger. The test removes that guard to corrupt it.
      fx.db.run("DROP TRIGGER assembly_snapshots_immutable");
      edit(fx);
      return () =>
        loadHistoricalSource({
          resultsDb: fx.db,
          loaded: fx.loaded,
          runId: fx.run.agent.runId,
          target: fx.target,
        });
    };
    const corrupted = expect.objectContaining({ code: "evidence_corrupted" }) as Error;

    it("payload text edited", async () => {
      const load = await tamper((fx) =>
        fx.db.run("UPDATE assembly_snapshots SET payload = payload || ' ' WHERE run_id = ?", [
          fx.run.agent.runId,
        ]),
      );
      expect(load).toThrowError(corrupted);
    });

    it("payload and hash both edited, but the request hash disagrees", async () => {
      const load = await tamper((fx) => {
        const edited = "{}";
        const hash = "c".repeat(64);
        fx.db.run("UPDATE assembly_snapshots SET payload = ?, payload_hash = ? WHERE run_id = ?", [
          edited,
          hash,
          fx.run.agent.runId,
        ]);
      });
      expect(load).toThrowError(corrupted);
    });

    it("an item hash edited in the included list", async () => {
      const load = await tamper((fx) => {
        const row = fx.db.get("SELECT included_json FROM assembly_snapshots WHERE run_id = ?", [
          fx.run.agent.runId,
        ]);
        const list = JSON.parse(String(row?.["included_json"])) as { contentHash: string }[];
        list[0]!.contentHash = "d".repeat(64);
        fx.db.run("UPDATE assembly_snapshots SET included_json = ? WHERE run_id = ?", [
          JSON.stringify(list),
          fx.run.agent.runId,
        ]);
      });
      expect(load).toThrowError(corrupted);
    });

    it("invalid recorded budgets", async () => {
      const fx = await makeSource();
      fx.db.run("DROP TRIGGER IF EXISTS lab_executions_immutable");
      fx.db.run("UPDATE lab_executions SET budgets_json = '{}' WHERE run_id = ?", [
        fx.run.agent.runId,
      ]);
      expect(() =>
        loadHistoricalSource({
          resultsDb: fx.db,
          loaded: fx.loaded,
          runId: fx.run.agent.runId,
          target: fx.target,
        }),
      ).toThrowError(corrupted);
    });
  });

  it("records the operator write scope and refuses to replay a scoped run as unrestricted or comparable", async () => {
    const fx = await makeSource();
    for (const writeScope of [["src/audit.ts"], []] as const) {
      const scoped = await runScenario({
        loaded: fx.loaded,
        model: scriptedModel(simulatedResponses(SCENARIO_ID, "good")),
        provider: PROVIDER,
        modelName: MODEL,
        mode: "simulated",
        telemetry,
        resultsDb: fx.db,
        tempParent: await tempParent(),
        writeScope,
      });
      expect(scoped.stored?.writeScope).toEqual(writeScope);
      let message = "";
      try {
        loadHistoricalSource({
          resultsDb: fx.db,
          loaded: fx.loaded,
          runId: scoped.agent.runId,
          target: fx.target,
        });
      } catch (error) {
        expect(error).toMatchObject({ code: "incompatible" });
        message = (error as Error).message;
      }
      expect(message).toMatch(/operator-defined write scope/);
      expect(message).toMatch(/not implemented/);
      expect(message).toMatch(/will not be replayed as an unrestricted or comparable run/);
    }

    const source = fx.loadedSource.source;
    expect(source.writeScope).toBeUndefined();
    const scopedSource = { ...source, writeScope: ["src/audit.ts"] };
    const comparison = compareWithSource(scopedSource, fx.target);
    expect(comparison.comparable).toBe(false);
    expect(comparison.differences.join(" ")).toMatch(/write scope.*not implemented.*unrestricted/);
    const runsBefore = fx.db.all("SELECT run_id FROM agent_runs").length;
    await expect(
      runReplay({
        loaded: fx.loaded,
        source: scopedSource,
        spec: { type: "baseline" },
        model: scriptedModel(simulatedResponses(SCENARIO_ID, "good")),
        target: fx.target,
        telemetry,
        resultsDb: fx.db,
        tempParent: await tempParent(),
      }),
    ).rejects.toMatchObject({ code: "incompatible" });
    expect(fx.db.all("SELECT run_id FROM agent_runs").length).toBe(runsBefore);
  });

  it("labels, but does not reject, a different model, mode, budget or verifier version", async () => {
    const fx = await makeSource();
    const { source } = fx.loadedSource;
    const target = fx.target;
    expect(compareWithSource(source, { ...target, modelName: "other" }).differences).toEqual([
      "model differs from the source run",
    ]);
    expect(compareWithSource(source, { ...target, provider: "other" }).comparable).toBe(false);
    expect(compareWithSource(source, { ...target, mode: "live" }).comparable).toBe(false);
    expect(
      compareWithSource(source, { ...target, budgets: { ...target.budgets, maxToolCalls: 3 } })
        .comparable,
    ).toBe(false);
    expect(
      compareWithSource({ ...source, verifierVersion: "0.0.1" }, target).differences[0],
    ).toMatch(/verifier version/);
    const loaded = loadHistoricalSource({
      resultsDb: fx.db,
      loaded: fx.loaded,
      runId: source.runId,
      target: { ...target, modelName: "other" },
    });
    expect(loaded.comparability.comparable).toBe(false);
  });

  it("treats an inconclusive source as diagnostic, not as a semantic failure", async () => {
    const fx = await makeSource([{ error: quotaError() }]);
    const { source } = fx.loadedSource;
    expect(source.sourceResult).toBe("INCONCLUSIVE");
    expect(source.diagnostic).toBe(true);
    expect(source.snapshot.payload).toBeDefined();
  });
});

describe("replaying from a recorded snapshot", () => {
  it("delivers the baseline payload byte for byte, with no retrieval", async () => {
    const fx = await makeSource();
    const source = fx.loadedSource.source;
    // The memory the original run retrieved from no longer exists in this scenario object.
    const changed = structuredClone(fx.loaded);
    changed.scenario.context.items.splice(0, changed.scenario.context.items.length, {
      content: "Entirely different current memory.",
      createdAt: "2026-05-01T00:00:00.000Z",
      itemId: "doc-new",
      project: "lab-orders",
      sourceRef: "docs/new.md",
      sourceType: "documentation",
    });
    const { result, model } = await replay({ ...fx, loaded: changed }, { type: "baseline" });
    expect(result.intervention.snapshot.payload).toBe(source.snapshot.payload);
    expect(result.intervention.snapshot.payloadHash).toBe(source.snapshot.payloadHash);
    const payloadJson = JSON.stringify(source.snapshot.payload).slice(1, -1);
    expect(promptText(model)).toContain(payloadJson);
    expect(promptText(model)).not.toContain("Entirely different current memory");
    const requests = new SqliteProvenanceStore(fx.db).listRequests(result.runId);
    expect(requests[0]?.contextPayloadHash).toBe(source.snapshot.payloadHash);
    expect(requests[0]?.deliveredRevisionIds).toEqual(
      source.snapshot.included.map((e) => e.revisionId),
    );
    expect(result.run.agent.context?.retrievalId).toBeUndefined();
    expect(result.run.agent.context?.candidates).toBe(0);
  });

  it("runs each replay with a new run, a new conversation and a fresh workspace", async () => {
    const fx = await makeSource();
    const before = sourceRows(fx);
    const a = await replay(fx, { type: "baseline" });
    const b = await replay(fx, { type: "baseline" });
    const ids = new Set([
      fx.run.agent.runId,
      a.result.runId,
      b.result.runId,
      fx.run.agent.conversationId,
      a.result.conversationId,
      b.result.conversationId,
    ]);
    expect(ids.size).toBe(6);
    expect(a.result.run.agent.workspaceCleanedUp).toBe(true);
    expect((await import("node:fs/promises").then((m) => m.readdir(a.parent))).length).toBe(0);
    // A bad patch from replay A cannot leak into replay B: B starts from the pristine fixture.
    expect(b.result.run.originalFiles).toEqual(fx.run.originalFiles);
    expect(sourceRows(fx)).toBe(before);
  });

  it("does not pass ground-truth fault IDs to the replay or store them", async () => {
    const fx = await makeSource();
    const { result } = await replay(fx, { type: "baseline" });
    expect(result.run.stored?.faultyRevisionIds).toEqual([]);
    expect(result.run.stored?.faultExposure).toBe("none");
    expect(result.run.agent.exposure).toBeUndefined();
  });

  it("remove keeps the order of the other items and backfills nothing", async () => {
    const fx = await makeSource();
    const source = fx.loadedSource.source;
    const ids = source.snapshot.included.map((e) => e.revisionId);
    const before = sourceRows(fx);
    const { result, model } = await replay(fx, { type: "remove", revisionId: "mem-u02@1" });
    const store = new SqliteProvenanceStore(fx.db);
    expect(store.listRequests(result.runId)[0]?.deliveredRevisionIds).toEqual(
      ids.filter((id) => id !== "mem-u02@1"),
    );
    expect(result.intervention.manifest.type).toBe("remove");
    expect(result.intervention.manifest.originalSnapshotId).toBe(source.snapshot.snapshotId);
    expect(promptText(model)).not.toContain("upper snake case");
    expect(result.run.verdict.result).toBe("PASS");
    expect(sourceRows(fx)).toBe(before);
  });

  it("replace and add deliver the explicit items and are recorded with their manifests", async () => {
    const fx = await makeSource();
    const item = {
      itemId: "doc-r01",
      content: "Audit event names use lowercase dotted words such as order.refunded.",
      sourceType: "documentation" as const,
      sourceRef: "docs/audit-names.md",
    };
    const replaced = await replay(fx, {
      type: "replace",
      revisionId: "mem-u02@1",
      replacement: item,
    });
    const ids = fx.loadedSource.source.snapshot.included.map((e) => e.revisionId);
    const at = ids.indexOf("mem-u02@1");
    const store = new SqliteProvenanceStore(fx.db);
    const delivered = store.listRequests(replaced.result.runId)[0]?.deliveredRevisionIds ?? [];
    expect(delivered[at]).toBe("doc-r01@1");
    expect(delivered.filter((_, i) => i !== at)).toEqual(ids.filter((_, i) => i !== at));
    expect(replaced.result.intervention.manifest.replacementRevisionId).toBe("doc-r01@1");

    const added = await replay(fx, {
      type: "add",
      item: { ...item, itemId: "doc-r02", content: item.content + " Names never use upper case." },
    });
    const deliveredAdd = store.listRequests(added.result.runId)[0]?.deliveredRevisionIds ?? [];
    expect(deliveredAdd).toEqual([...ids, "doc-r02@1"]);
    expect(added.result.intervention.manifest.addedRevisionId).toBe("doc-r02@1");
    expect(added.result.intervention.snapshot.included.at(-1)?.origin).toBe("intervention");
  });

  it("rejects an invalid intervention before any run is recorded", async () => {
    const fx = await makeSource();
    const runsBefore = fx.db.all("SELECT run_id FROM agent_runs").length;
    await expect(replay(fx, { type: "remove", revisionId: "not-there@1" })).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(fx.db.all("SELECT run_id FROM agent_runs").length).toBe(runsBefore);
  });

  it("rejects a tampered source snapshot passed straight to a replay", async () => {
    const fx = await makeSource();
    const source = fx.loadedSource.source;
    const tampered = {
      ...source,
      snapshot: { ...source.snapshot, payload: `${source.snapshot.payload ?? ""} ` },
    };
    await expect(
      runReplay({
        loaded: fx.loaded,
        source: tampered,
        spec: { type: "baseline" },
        model: scriptedModel([{ text: "x" }]),
        target: fx.target,
        telemetry,
        resultsDb: fx.db,
      }),
    ).rejects.toMatchObject({ code: "evidence_corrupted" });
  });

  it("refuses to reuse the source run ID", async () => {
    const fx = await makeSource();
    await expect(
      replay(fx, { type: "baseline" }, undefined, { runId: fx.run.agent.runId }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("uses the same effective budgets as the source", async () => {
    const fx = await makeSource();
    const { result } = await replay(fx, { type: "baseline" });
    expect(result.run.effectiveBudgets).toEqual(fx.loadedSource.source.budgets);
    expect(PROVIDER).toBe(result.run.agent.provider);
    expect(MODEL).toBe(result.run.agent.model);
    expect(targetFor(fx.loaded).budgets.maxModelCalls).toBeLessThanOrEqual(6);
  });
});

describe("every request that carried the snapshot is checked", () => {
  const corrupted = expect.objectContaining({ code: "evidence_corrupted" }) as Error;
  /** Edits the stored request rows. The guard triggers are removed first, as in the other tamper tests. */
  async function tamperRequest(index: number, edit: string, value: string | null) {
    const fx = await makeSource();
    for (const row of fx.db.all(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='model_requests'",
    ))
      fx.db.run(`DROP TRIGGER ${String(row["name"])}`);
    const rows = fx.db.all(
      "SELECT request_id FROM model_requests WHERE run_id = ? ORDER BY request_index",
      [fx.run.agent.runId],
    );
    expect(rows.length).toBeGreaterThan(1);
    fx.db.run(`UPDATE model_requests SET ${edit} = ? WHERE request_id = ?`, [
      value,
      String(rows[index]?.["request_id"]),
    ]);
    return () =>
      loadHistoricalSource({
        resultsDb: fx.db,
        loaded: fx.loaded,
        runId: fx.run.agent.runId,
        target: fx.target,
      });
  }

  it("rejects a payload hash that differs on a later request", async () => {
    expect(await tamperRequest(1, "context_payload_hash", "e".repeat(64))).toThrowError(corrupted);
    expect(await tamperRequest(2, "context_payload_hash", null)).toThrowError(corrupted);
  });

  it("rejects a later request that points at a different snapshot", async () => {
    const fx = await makeSource();
    const other = await makeSource();
    // Borrow a real snapshot row from a second database so that the foreign key holds.
    for (const row of fx.db.all(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='model_requests'",
    ))
      fx.db.run(`DROP TRIGGER ${String(row["name"])}`);
    const copy = other.db.get("SELECT * FROM assembly_snapshots", [])!;
    fx.db.run(
      "INSERT INTO agent_runs (run_id, conversation_id, provider, model, started_at, status) VALUES ('x', 'c', 'p', 'm', 'now', 'completed')",
    );
    fx.db.run(
      "INSERT INTO assembly_snapshots (snapshot_id, run_id, retrieval_id, format_version, created_at, config_json, included_json, excluded_json, payload, payload_hash, payload_chars) VALUES ('asm_other', 'x', NULL, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        Number(copy["format_version"]),
        String(copy["created_at"]),
        String(copy["config_json"]),
        String(copy["included_json"]),
        String(copy["excluded_json"]),
        String(copy["payload"]),
        String(copy["payload_hash"]),
        Number(copy["payload_chars"]),
      ],
    );
    const second = fx.db.all(
      "SELECT request_id FROM model_requests WHERE run_id = ? ORDER BY request_index",
      [fx.run.agent.runId],
    )[1];
    fx.db.run("UPDATE model_requests SET snapshot_id = 'asm_other' WHERE request_id = ?", [
      String(second?.["request_id"]),
    ]);
    expect(() =>
      loadHistoricalSource({
        resultsDb: fx.db,
        loaded: fx.loaded,
        runId: fx.run.agent.runId,
        target: fx.target,
      }),
    ).toThrowError(corrupted);
  });

  it("rejects a later request whose delivered items differ", async () => {
    expect(await tamperRequest(1, "delivered_revision_ids_json", '["only@1"]')).toThrowError(
      corrupted,
    );
  });

  it("rejects an attempted request that carries no snapshot while others do", async () => {
    expect(await tamperRequest(2, "snapshot_id", null)).toThrowError(corrupted);
  });
});

describe("sameBudgets", () => {
  const base = {
    maxModelCalls: 6,
    maxToolCalls: 14,
    maxTotalTokens: 60000,
    maxOutputTokens: 2048,
    timeoutMs: 120000,
  };
  it("compares every field, whatever the key order", () => {
    expect(
      sameBudgets(base, {
        timeoutMs: 120000,
        maxOutputTokens: 2048,
        maxTotalTokens: 60000,
        maxToolCalls: 14,
        maxModelCalls: 6,
      }),
    ).toBe(true);
    for (const key of Object.keys(base) as (keyof typeof base)[])
      expect(sameBudgets(base, { ...base, [key]: base[key] + 1 })).toBe(false);
  });
});
