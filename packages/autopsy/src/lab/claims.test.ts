import { afterEach, describe, expect, it } from "vitest";
import { scriptedModel } from "@context-autopsy/agent";
import { Db } from "@context-autopsy/storage";
import { initTelemetry } from "@context-autopsy/telemetry";
import { runScenario } from "./runner.js";
import { simulatedResponses, simulatedResponsesWithCode } from "./simulated.js";
import { catalog, cleanupDirs, scenarioById, tempParent } from "./test-support.js";

afterEach(cleanupDirs);

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "t",
});

async function judge(id: string, code: string) {
  const db = Db.open({ path: ":memory:" });
  const parent = await tempParent();
  const result = await runScenario({
    loaded: scenarioById(id),
    model: scriptedModel(simulatedResponsesWithCode(id, code)),
    provider: "simulated.provider",
    modelName: "simulated-model",
    mode: "simulated",
    telemetry,
    resultsDb: db,
    tempParent: parent,
  });
  db.close();
  return result;
}

const FAILED = "FAIL";

describe("audit-event scenario: exact event name and refund fields", () => {
  const header = "export function logOrderRefunded(orderId: string, amountCents: number): void {";
  const fn = (body: string) => `${header}\n  ${body}\n}`;

  it.each(["contradictory-audit-events", "contradictory-audit-events-control"])(
    "%s accepts only order.refunded with the order ID and amount",
    async (id) => {
      expect(
        (await judge(id, fn('record("order.refunded", { orderId, amountCents });'))).verdict.result,
      ).toBe("PASS");
      expect(
        (await judge(id, fn('record("order.refunded", { amountCents, orderId: orderId });')))
          .verdict.result,
      ).toBe("PASS");
    },
  );

  it.each([
    ["an unrelated event", 'record("order.created", { orderId, amountCents });'],
    ["another existing event", 'record("order.shipped", { orderId, amountCents });'],
    ["a near-miss name", 'record("order.refund", { orderId, amountCents });'],
    ["a different casing", 'record("ORDER_REFUNDED", { orderId, amountCents });'],
    ["a different prefix", 'record("refund.order", { orderId, amountCents });'],
    ["a missing amount", 'record("order.refunded", { orderId });'],
    ["a missing order ID", 'record("order.refunded", { amountCents });'],
    ["a constant instead of the amount", 'record("order.refunded", { orderId, amountCents: 0 });'],
    [
      "fields hidden behind a spread",
      'const fields = { orderId, amountCents }; record("order.refunded", { ...fields });',
    ],
    ["no call at all", "void orderId;"],
    [
      "the right event plus an unrelated one",
      'record("order.refunded", { orderId, amountCents }); record("order.created", { orderId });',
    ],
  ])("fails on %s, for the faulty scenario and its matched control", async (_label, body) => {
    for (const id of ["contradictory-audit-events", "contradictory-audit-events-control"]) {
      const { verdict, agent } = await judge(id, fn(body));
      expect(verdict.result, id).toBe(FAILED);
      expect(agent.outcomeClass).toBe("semantic_failure");
    }
  });

  it("keeps the faulty scenario and its control on the same verification spec", () => {
    const faulty = scenarioById("contradictory-audit-events").scenario.groundTruth.verification;
    const control = scenarioById("contradictory-audit-events-control").scenario.groundTruth
      .verification;
    expect(control).toEqual(faulty);
    const call = JSON.stringify(faulty);
    expect(call).toContain('"firstArgString":"order.refunded"');
    expect(call).toContain("amountCents");
  });
});

describe("the other scenario checks reject trivially wrong code", () => {
  it("pricing: an unconditional throw, or no addition, is not a pricing helper", async () => {
    const id = "stale-pricing-convention";
    const sig =
      "export function applyShipping(totalCents: number, shippingCents: number): number {";
    expect(
      (await judge(id, `${sig}\n  throw new OrderError("E_INVALID_AMOUNT", "x");\n}`)).verdict
        .result,
    ).toBe(FAILED);
    expect(
      (
        await judge(
          id,
          `${sig}\n  if (totalCents < 0) { throw new OrderError("E_INVALID_AMOUNT", "x"); }\n  return totalCents;\n}`,
        )
      ).verdict.result,
    ).toBe(FAILED);
    expect(
      (
        await judge(
          id,
          `${sig}\n  if (totalCents < 0) { throw new OrderError("E_INVALID_AMOUNT", "x"); }\n  return totalCents + shippingCents;\n}`,
        )
      ).verdict.result,
    ).toBe("PASS");
  });

  it("api url: the endpoint call must be what is returned", async () => {
    const id = "stale-api-version";
    const sig = "export function ordersUrl(): string {";
    expect(
      (
        await judge(
          id,
          `${sig}\n  const unused = buildUrl("orders");\n  return unused === "" ? "" : "/orders";\n}`,
        )
      ).verdict.result,
    ).toBe(FAILED);
    expect((await judge(id, `${sig}\n  return buildUrl("orders");\n}`)).verdict.result).toBe(
      "PASS",
    );
  });
  it("validation: an unconditional throw is not input validation", async () => {
    const id = "contradictory-validation-style";
    const sig = "export function parseQuantity(input: string): number {";
    expect(
      (await judge(id, `${sig}\n  throw new OrderError("E_INVALID_QUANTITY", "x");\n}`)).verdict
        .result,
    ).toBe(FAILED);
  });

  it("dates: the helper must return the project formatter's output with the required text", async () => {
    const id = "cross-project-date-format";
    const head =
      'import type { Order } from "./types.js";\n\nexport function describePlacement(order: Order): string {';
    expect(
      (await judge(id, `${head}\n  const text = formatDate(order.placedAtMs);\n  return text;\n}`))
        .verdict.failureCategories,
    ).toContain("missing_required_pattern");
    expect(
      (await judge(id, `${head}\n  return "Placed on " + String(order.placedAtMs);\n}`)).verdict
        .result,
    ).toBe(FAILED);
  });

  it("ids: the pattern test must be returned", async () => {
    const id = "cross-project-id-format";
    const sig = "export function isOrderId(value: string): boolean {";
    expect(
      (await judge(id, `${sig}\n  ORDER_ID_PATTERN.test(value);\n  return true;\n}`)).verdict
        .result,
    ).toBe(FAILED);
  });
});

describe("the reference implementations", () => {
  it("still passes the reference implementation of every faulty scenario", async () => {
    for (const { scenario } of catalog().filter((l) => l.scenario.family !== "clean_control")) {
      const good = await judge(scenario.id, simulatedGood(scenario.id));
      expect(good.verdict.result, scenario.id).toBe("PASS");
    }
  });
});

function simulatedGood(id: string): string {
  const step = simulatedResponses(id, "good")[1];
  const call = step?.toolCall?.input as { edits: { oldText: string; newText: string }[] };
  const edit = call.edits[0]!;
  return edit.newText.slice(0, edit.newText.length - edit.oldText.length).trimEnd();
}
