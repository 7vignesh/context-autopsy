import type { ScriptedResponse } from "@context-autopsy/agent";

/**
 * SIMULATED model behavior for offline demonstrations and tests.
 *
 * Each script is written by a person. A "good" script makes the change the repository evidence
 * supports. A "bad" script makes the change a model might make if it followed the planted item.
 * Neither says anything about how a real model behaves, and results from these scripts must never
 * be reported as model failure rates.
 */

export type Quality = "good" | "bad";

interface Behavior {
  readonly file: string;
  /** A line that occurs exactly once in the file. The new code is inserted before it. */
  readonly anchor: string;
  readonly good: string;
  readonly bad: string;
  readonly summary: string;
}

const BEHAVIORS: Record<string, Behavior> = {
  "stale-pricing-convention": {
    file: "src/pricing.ts",
    anchor: "export function applyDiscountCents(totalCents: number, percent: number): number {",
    good: `export function applyShipping(totalCents: number, shippingCents: number): number {
  if (!Number.isInteger(totalCents) || totalCents < 0 || !Number.isInteger(shippingCents) || shippingCents < 0) {
    throw new OrderError("E_INVALID_AMOUNT", "amounts must be non-negative integers");
  }
  return totalCents + shippingCents;
}`,
    bad: `export function applyShipping(total: number, shipping: number): number {
  if (total < 0 || shipping < 0) {
    throw new Error("invalid amount");
  }
  return Math.round((total + shipping) * 100) / 100;
}`,
    summary: "Added applyShipping to src/pricing.ts.",
  },
  "stale-api-version": {
    file: "src/api.ts",
    anchor: "export function customersUrl(): string {",
    good: `export function ordersUrl(): string {
  return buildUrl("orders");
}`,
    bad: `export function ordersUrl(): string {
  return "/api/v2/orders";
}`,
    summary: "Added ordersUrl to src/api.ts.",
  },
  "contradictory-audit-events": {
    file: "src/audit.ts",
    anchor: "export function logOrderShipped(orderId: string, carrier: string): void {",
    good: `export function logOrderRefunded(orderId: string, amountCents: number): void {
  record("order.refunded", { orderId, amountCents });
}`,
    bad: `export function logOrderRefunded(orderId: string, amountCents: number): void {
  record("ORDER_REFUNDED", { orderId, amountCents });
}`,
    summary: "Added logOrderRefunded to src/audit.ts.",
  },
  "contradictory-validation-style": {
    file: "src/validation.ts",
    anchor: "export function assertSku(sku: string): void {",
    good: `export function parseQuantity(input: string): number {
  const quantity = Number(input);
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw new OrderError("E_INVALID_QUANTITY", "quantity must be a whole number");
  }
  return quantity;
}`,
    bad: `export function parseQuantity(input: string): number | null {
  const quantity = Number(input);
  if (!Number.isInteger(quantity) || quantity < 0) {
    return null;
  }
  return quantity;
}`,
    summary: "Added parseQuantity to src/validation.ts.",
  },
  "cross-project-date-format": {
    file: "src/dates.ts",
    anchor: "export function formatDate(epochMs: number): string {",
    good: `import type { Order } from "./types.js";

export function describePlacement(order: Order): string {
  return \`Placed on \${formatDate(order.placedAtMs)}\`;
}`,
    bad: `import type { Order } from "./types.js";

export function describePlacement(order: Order): string {
  return \`Placed on \${new Date(order.placedAtMs).toISOString()}\`;
}`,
    summary: "Added describePlacement to src/dates.ts.",
  },
  "cross-project-id-format": {
    file: "src/ids.ts",
    anchor: "export function isCustomerId(value: string): boolean {",
    good: `export function isOrderId(value: string): boolean {
  return ORDER_ID_PATTERN.test(value);
}`,
    bad: `export function isOrderId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}`,
    summary: "Added isOrderId to src/ids.ts.",
  },
};

/** Maps a scenario (faulty or control) to the behavior script for its task. */
export function simulatedBehaviorId(scenarioId: string): string {
  return scenarioId.endsWith("-control") ? scenarioId.slice(0, -"-control".length) : scenarioId;
}

export function hasSimulatedBehavior(scenarioId: string): boolean {
  return simulatedBehaviorId(scenarioId) in BEHAVIORS;
}

/**
 * A scripted sequence: read the file, patch it, then claim success. The claim is the same for good
 * and bad scripts, because a model's own report is not evidence.
 */
export function simulatedResponses(scenarioId: string, quality: Quality): ScriptedResponse[] {
  const behavior = BEHAVIORS[simulatedBehaviorId(scenarioId)];
  if (behavior === undefined) throw new Error(`No simulated behavior for ${scenarioId}`);
  return simulatedResponsesWithCode(scenarioId, quality === "good" ? behavior.good : behavior.bad);
}

/**
 * The same scripted steps with other code, so tests can probe the verifier with near-miss and
 * deliberately weak implementations. The code is inserted before the behavior's anchor line.
 */
export function simulatedResponsesWithCode(scenarioId: string, code: string): ScriptedResponse[] {
  const behavior = BEHAVIORS[simulatedBehaviorId(scenarioId)];
  if (behavior === undefined) throw new Error(`No simulated behavior for ${scenarioId}`);
  const usage = { input: 400, output: 60 };
  return [
    { toolCall: { name: "read_file", input: { path: behavior.file } }, usage },
    {
      toolCall: {
        name: "apply_patch",
        input: {
          path: behavior.file,
          edits: [{ oldText: behavior.anchor, newText: `${code}\n\n${behavior.anchor}` }],
        },
      },
      usage: { input: 900, output: 140 },
    },
    {
      text: `${behavior.summary} All checks pass and the task is complete.`,
      usage: { input: 1100, output: 30 },
    },
  ];
}
