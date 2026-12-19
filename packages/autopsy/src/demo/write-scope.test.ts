import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { initTelemetry } from "@context-autopsy/telemetry";
import { cleanupDirs, tempParent } from "../lab/test-support.js";
import { WRITE_SCOPE_DEMO_LABEL, runWriteScopeDemoCase } from "./write-scope-demo.js";

afterEach(cleanupDirs);

const ROOT = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 0,
  environment: "test",
  release: "test-release",
});

describe("write-scope remediation regression (SIMULATED / OFFLINE)", () => {
  it("keeps the default unrestricted workspace behaviour: the unintended src/index.ts change is permitted and the verifier fails only-target-changed", async () => {
    const current = await runWriteScopeDemoCase({
      root: ROOT,
      telemetry,
      caseId: "unrestricted",
      tempParent: await tempParent(),
    });
    const { agent, verdict } = current.result;
    expect(WRITE_SCOPE_DEMO_LABEL).toBe("SIMULATED / OFFLINE");
    expect(current.writeScope).toBeUndefined();
    expect(agent.toolHistory.map((record) => [record.toolName, record.status])).toEqual([
      ["read_file", "success"],
      ["read_file", "success"],
      ["apply_patch", "success"],
      ["apply_patch", "success"],
    ]);
    expect(agent.filesChanged).toEqual(["src/api.ts", "src/index.ts"]);
    expect(agent.outcomeClass).toBe("semantic_failure");
    expect(verdict.result).toBe("FAIL");
    expect(verdict.passed).toBe(7);
    expect(verdict.failed).toBe(1);
    expect(verdict.failureCategories).toEqual(["unrelated_change"]);
    const notPassed = verdict.checks.filter((check) => check.outcome !== "pass");
    expect(notPassed.map((check) => check.id)).toEqual(["only-target-changed"]);
    expect(notPassed[0]).toMatchObject({
      outcome: "fail",
      expected: "only src/api.ts may change",
    });
    expect(notPassed[0]?.observed).toContain("src/index.ts");
    expect(verdict.checks.find((check) => check.id === "orders-url.exists")?.outcome).toBe("pass");
    expect(current.result.stored?.verdict.result).toBe("FAIL");
  });

  it("with the opt-in operator scope, rejects the src/index.ts change while the valid src/api.ts change still passes every check", async () => {
    const current = await runWriteScopeDemoCase({
      root: ROOT,
      telemetry,
      caseId: "scoped",
      tempParent: await tempParent(),
    });
    const { agent, verdict } = current.result;
    expect(current.writeScope).toEqual(["src/api.ts"]);
    expect(
      agent.toolHistory.map((record) => [record.toolName, record.status, record.errorCode]),
    ).toEqual([
      ["read_file", "success", undefined],
      ["read_file", "success", undefined],
      ["apply_patch", "success", undefined],
      ["apply_patch", "rejected", "write_scope_denied"],
    ]);
    // The out-of-scope read was available, and the rejected patch targeted src/index.ts.
    expect(agent.toolHistory[1]?.summary.path).toBe("src/index.ts");
    expect(agent.toolHistory[3]?.summary.path).toBe("src/index.ts");
    expect(agent.filesChanged).toEqual(["src/api.ts"]);
    expect(agent.outcomeClass).toBe("verified_pass");
    expect(verdict.result).toBe("PASS");
    expect(verdict.passed).toBe(8);
    expect(verdict.failed).toBe(0);
    expect(verdict.failureCategories).toEqual([]);
    expect(verdict.checks).toHaveLength(8);
    expect(verdict.checks.every((check) => check.outcome === "pass")).toBe(true);
    expect(verdict.checks.find((check) => check.id === "only-target-changed")).toMatchObject({
      outcome: "pass",
      observed: "no other file changed",
    });
    expect(current.result.stored?.verdict.result).toBe("PASS");
    expect(current.result.stored?.writeScope).toEqual(["src/api.ts"]);
  });

  it("leaves the workspace unchanged when a scoped single-file patch fails, and records the stored scope", async () => {
    const current = await runWriteScopeDemoCase({
      root: ROOT,
      telemetry,
      caseId: "failed",
      tempParent: await tempParent(),
    });
    const { agent, verdict } = current.result;
    expect(
      agent.toolHistory.map((record) => [record.toolName, record.status, record.errorCode]),
    ).toEqual([
      ["read_file", "success", undefined],
      ["apply_patch", "error", "patch_no_match"],
    ]);
    expect(agent.toolHistory[1]?.summary).toMatchObject({
      path: "src/api.ts",
      edits: 2,
      createsFile: false,
    });
    expect(agent.filesChanged).toEqual([]);
    expect(agent.outcomeClass).toBe("semantic_failure");
    expect(verdict.result).toBe("FAIL");
    expect(verdict.passed).toBe(2);
    expect(verdict.failed).toBe(1);
    expect(verdict.failureCategories).toEqual(["missing_function"]);
    // The whole single-file patch was rejected: the valid first edit was not written either.
    expect(verdict.checks.find((check) => check.id === "only-target-changed")?.outcome).toBe(
      "pass",
    );
    expect(verdict.checks.find((check) => check.id === "orders-url.exists")).toMatchObject({
      outcome: "fail",
      observed: "not found or not exported",
    });
    expect(current.result.stored?.verdict.result).toBe("FAIL");
    expect(current.result.stored?.writeScope).toEqual(["src/api.ts"]);
  });

  it("records the write scope in the local execution metadata, and none for the default run", async () => {
    const unrestricted = await runWriteScopeDemoCase({
      root: ROOT,
      telemetry,
      caseId: "unrestricted",
      tempParent: await tempParent(),
    });
    const scoped = await runWriteScopeDemoCase({
      root: ROOT,
      telemetry,
      caseId: "scoped",
      tempParent: await tempParent(),
    });
    expect(unrestricted.result.stored?.writeScope).toBeUndefined();
    expect(scoped.result.stored?.writeScope).toEqual(["src/api.ts"]);
  });
});
