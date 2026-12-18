import { describe, expect, it } from "vitest";
import { assembleContext } from "./assembly.js";
import { traceExposure } from "./exposure.js";
import type { ExposureRequest } from "./exposure.js";
import { RETRIEVAL_ALGORITHM, RETRIEVAL_ALGORITHM_VERSION, rankRevisions } from "./retrieval.js";
import type { RetrievalResult } from "./retrieval.js";
import type { ContextItemRevision } from "./schema.js";
import { revision } from "./test-support.js";

function retrieval(revisions: ContextItemRevision[], query: string): RetrievalResult {
  const ranking = rankRevisions(query, revisions, 5);
  return {
    retrievalId: "ret_00000000-0000-0000-0000-000000000000",
    algorithm: RETRIEVAL_ALGORITHM,
    algorithmVersion: RETRIEVAL_ALGORITHM_VERSION,
    project: "notes-demo",
    projects: ["notes-demo"],
    query,
    topK: 5,
    retrievedAt: "2026-01-01T00:00:00.000Z",
    durationMs: 0,
    considered: ranking.considered,
    candidates: ranking.candidates,
    deduplicated: ranking.deduplicated,
  };
}

const included = revision({ itemId: "included", content: "pricing helpers use cents" });
const stale = revision({
  itemId: "stale",
  content: "pricing helpers use dollars",
  supersededBy: "included",
});
const dup = revision({ itemId: "zdup", content: "pricing helpers use cents" });
const absent = revision({ itemId: "absent", content: "unrelated release calendar" });
const r = retrieval([included, stale, dup, absent], "pricing helpers");
const snapshot = assembleContext({ runId: "run", taskInstructions: "task", retrieval: r });
const tracked = ["included@1", "stale@1", "zdup@1", "absent@1", "missing@1"];

const request = (overrides: Partial<ExposureRequest>): ExposureRequest => ({
  deliveredRevisionIds: ["included@1"],
  attempted: false,
  completed: false,
  ...overrides,
});

describe("traceExposure", () => {
  it("separates not retrieved, retrieved but excluded, and selected", () => {
    const exposure = traceExposure({ revisionIds: tracked, retrieval: r, snapshot, requests: [] });
    expect(exposure.perRevision).toEqual({
      "included@1": "selected",
      "stale@1": "retrieved_excluded",
      "zdup@1": "retrieved_excluded",
      "absent@1": "not_retrieved",
      "missing@1": "not_retrieved",
    });
    expect(exposure).toMatchObject({ furthest: "selected", attempted: false });
  });

  it("does not count a prepared or rejected request as an attempt", () => {
    const exposure = traceExposure({
      revisionIds: ["included@1"],
      retrieval: r,
      snapshot,
      requests: [request({})],
    });
    expect(exposure.perRevision["included@1"]).toBe("selected");
    expect(exposure.attempted).toBe(false);
  });

  it("counts an attempted request, and a completed one as a received response", () => {
    const attempted = traceExposure({
      revisionIds: ["included@1"],
      retrieval: r,
      snapshot,
      requests: [request({ attempted: true })],
    });
    expect(attempted.perRevision["included@1"]).toBe("attempted");
    expect(attempted.attempted).toBe(true);
    const completed = traceExposure({
      revisionIds: ["included@1"],
      retrieval: r,
      snapshot,
      requests: [request({ attempted: true }), request({ attempted: true, completed: true })],
    });
    expect(completed.perRevision["included@1"]).toBe("response_received");
  });

  it("only credits requests that carried that revision", () => {
    const exposure = traceExposure({
      revisionIds: ["included@1"],
      retrieval: r,
      snapshot,
      requests: [request({ attempted: true, completed: true, deliveredRevisionIds: [] })],
    });
    expect(exposure.perRevision["included@1"]).toBe("selected");
  });

  it("reports the furthest stage, and nothing for an empty tracked list", () => {
    const exposure = traceExposure({
      revisionIds: tracked,
      retrieval: r,
      snapshot,
      requests: [request({ attempted: true, completed: true })],
    });
    expect(exposure.furthest).toBe("response_received");
    expect(traceExposure({ revisionIds: [], retrieval: r, snapshot, requests: [] })).toEqual({
      perRevision: {},
      furthest: undefined,
      attempted: false,
    });
    expect(
      traceExposure({
        revisionIds: ["included@1"],
        retrieval: undefined,
        snapshot: undefined,
        requests: [],
      }).furthest,
    ).toBe("not_retrieved");
  });
});
