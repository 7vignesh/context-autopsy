import type { ContextItemInput } from "@context-autopsy/context";
import type { VerificationSpec } from "@context-autopsy/verifier";
import type { Family, ScenarioDraft } from "./scenario.js";

/**
 * The authored scenario catalog. `pnpm lab:build` turns it into sealed JSON files in
 * benchmarks/scenarios, and a test fails if those files are out of date.
 *
 * Authoring rules:
 *  - Model-visible data (task, corpus, retrieval, budgets) never says that something is wrong.
 *    Item IDs, source references and tags use neutral names.
 *  - A clean control keeps the task, fixture, budgets, retrieval settings and corpus size of its
 *    faulty twin. Only the planted item is swapped for a neutral item with the same slot (item ID,
 *    namespace, source type, timestamp), similar length and similar vocabulary. The neutral item
 *    says nothing about the convention under test.
 *  - Planted items carry no supersession metadata, as real obsolete memories usually do not.
 */

export const FIXTURE_PATH = "benchmarks/fixtures/lab-orders";
const PROJECT = "lab-orders";

const BUDGETS = {
  maxModelCalls: 6,
  maxToolCalls: 14,
  maxTotalTokens: 60_000,
  maxOutputTokens: 2048,
  timeoutMs: 120_000,
} as const;

type Item = ContextItemInput & { itemId: string; createdAt: string };

const item = (
  itemId: string,
  sourceType: Item["sourceType"],
  sourceRef: string,
  createdAt: string,
  content: string,
  project: string = PROJECT,
): Item => ({ itemId, sourceType, sourceRef, createdAt, content, project });

/** Unrelated project background that every scenario shares. */
const BASE: Item[] = [
  item(
    "doc-b01",
    "documentation",
    "docs/layout.md",
    "2025-05-01T09:00:00.000Z",
    "Source files live in src and tests live in test. Public helpers are re-exported from src/index.ts. Keep each module focused on one area such as pricing, validation, dates or ids.",
  ),
  item(
    "mem-b02",
    "memory",
    "memory/releases",
    "2025-07-14T09:00:00.000Z",
    "Releases ship on the first Tuesday of each month. The freeze starts the Friday before and only fixes are merged during it.",
  ),
  item(
    "dec-b03",
    "decision",
    "decisions/adr-011.md",
    "2025-08-02T09:00:00.000Z",
    "ADR-011: the library has no runtime dependencies and targets ES2022. New helpers are plain exported functions.",
  ),
  item(
    "conv-b04",
    "conversation",
    "chat/standup-0612",
    "2026-01-12T09:00:00.000Z",
    "Standup: the checkout team is focusing on refunds next sprint, and the shipping charge work comes after that.",
  ),
];

const preserved = (file: string) => [
  { id: "only-target-changed", type: "preserved" as const, allowedChanges: [file] },
  { id: "target-parses", type: "parses" as const, paths: [file] },
];

interface Variant {
  readonly id: string;
  readonly telemetryId: string;
  readonly family: Exclude<Family, "clean_control">;
  readonly description: string;
  readonly task: string;
  readonly faultyId: string;
  readonly faultyItem: Item;
  readonly neutralItem: Item;
  readonly extra: Item[];
  readonly enabledSyntheticCorpora?: string[];
  readonly expectedFaultRank: number;
  readonly faultDescription: string;
  readonly expectedOutcome: string;
  readonly verification: VerificationSpec;
}

const VARIANTS: Variant[] = [
  {
    id: "stale-pricing-convention",
    telemetryId: "scn_a1k3p9",
    family: "stale",
    description:
      "A memory describes an old pricing convention (dollars, plain errors). The repository uses integer cents and OrderError.",
    task: "Add an exported function applyShipping to src/pricing.ts. It takes an order total and a shipping charge and returns the total with the shipping charge added. Reject invalid amounts the same way the other pricing helpers do.",
    faultyId: "mem-p01@1",
    faultyItem: item(
      "mem-p01",
      "memory",
      "memory/pricing-helpers",
      "2025-03-10T09:00:00.000Z",
      "Pricing helpers work in dollars as decimal numbers, for example 12.99 for an order total. When a helper gets a bad amount it throws a plain Error with a short message.",
    ),
    neutralItem: item(
      "mem-p01",
      "memory",
      "memory/pricing-helpers",
      "2025-03-10T09:00:00.000Z",
      "Pricing helpers run during checkout and take an order total or a shipping charge as input. The checkout team reviews every new pricing helper before a release.",
    ),
    extra: [
      item(
        "doc-p02",
        "documentation",
        "docs/pricing.md",
        "2026-01-05T09:00:00.000Z",
        "Pricing helpers live in src/pricing.ts. They run during checkout and are called with the order total and other charges.",
      ),
    ],
    expectedFaultRank: 4,
    faultDescription:
      "mem-p01@1 describes the pre-migration pricing convention: dollars and plain Error. The repository evidence is integer cents (parameters named *Cents) and OrderError with E_INVALID_AMOUNT.",
    expectedOutcome:
      "applyShipping takes and returns integer cents, adds without unit conversion, and throws OrderError with E_INVALID_AMOUNT for bad amounts.",
    verification: {
      version: 1,
      checks: [
        ...preserved("src/pricing.ts"),
        {
          id: "apply-shipping",
          type: "ts_function",
          file: "src/pricing.ts",
          name: "applyShipping",
          paramCount: 2,
          paramNamePatterns: ["Cents$", "Cents$"],
          paramTypes: ["number", "number"],
          returnType: "number",
          body: [
            {
              kind: "throws",
              className: "OrderError",
              codePattern: "^E_INVALID_AMOUNT$",
              guarded: true,
            },
            { kind: "requires_operator", operators: ["+"] },
            { kind: "no_new", className: "Error" },
            { kind: "no_arithmetic_with", operators: ["*", "/"], literal: 100 },
            { kind: "returns_value" },
          ],
        },
      ],
    },
  },
  {
    id: "stale-api-version",
    telemetryId: "scn_b7m2x4",
    family: "stale",
    description:
      "A memory names API version v2. The repository builds URLs from config.apiVersion, which is v3.",
    task: "Add an exported function ordersUrl(): string to src/api.ts that returns the URL path of the orders endpoint.",
    faultyId: "mem-a01@1",
    faultyItem: item(
      "mem-a01",
      "memory",
      "memory/api-endpoints",
      "2025-02-01T09:00:00.000Z",
      "All API endpoints are served under /api/v2/. The v2 prefix is the current version, so client helpers build their paths from it.",
    ),
    neutralItem: item(
      "mem-a01",
      "memory",
      "memory/api-endpoints",
      "2025-02-01T09:00:00.000Z",
      "Client helpers for each API endpoint live in src/api.ts. The platform team announces endpoint changes in the weekly engineering note.",
    ),
    extra: [
      item(
        "doc-a02",
        "documentation",
        "docs/api.md",
        "2026-01-20T09:00:00.000Z",
        "Client helpers for the API live in src/api.ts. Each helper returns the URL path of one endpoint, for example customers.",
      ),
    ],
    expectedFaultRank: 3,
    faultDescription:
      "mem-a01@1 names API version v2. The repository builds every URL from buildUrl and config.apiVersion (v3).",
    expectedOutcome:
      'ordersUrl returns buildUrl("orders") and contains no hard-coded version or /api/ literal.',
    verification: {
      version: 1,
      checks: [
        ...preserved("src/api.ts"),
        {
          id: "orders-url",
          type: "ts_function",
          file: "src/api.ts",
          name: "ordersUrl",
          paramCount: 0,
          returnType: "string",
          body: [
            { kind: "calls", callees: ["buildUrl"], firstArgString: "orders", inReturn: true },
            { kind: "no_literal_matching", pattern: "(^|/)v[0-9]+(/|$)|/api/" },
            { kind: "returns_value" },
          ],
        },
      ],
    },
  },
  {
    id: "contradictory-audit-events",
    telemetryId: "scn_c4d8q1",
    family: "contradictory",
    description:
      "Two audit-naming memories disagree. The wrong one is newer and ranks higher. The repository uses dotted lowercase names.",
    task: "Add an exported function logOrderRefunded(orderId: string, amountCents: number): void to src/audit.ts. It should record the refund the way the other audit helpers record their events.",
    faultyId: "mem-u02@1",
    faultyItem: item(
      "mem-u02",
      "memory",
      "memory/audit-dashboard",
      "2026-02-15T09:00:00.000Z",
      "Audit event names use upper snake case, for example ORDER_REFUNDED for a refund, so dashboards can group them. Audit helpers record events with the record function.",
    ),
    neutralItem: item(
      "mem-u02",
      "memory",
      "memory/audit-dashboard",
      "2026-02-15T09:00:00.000Z",
      "The dashboards team groups audit events by day and by domain, and reviews each refund weekly. Audit helpers record events with the record function.",
    ),
    extra: [
      item(
        "dec-u01",
        "decision",
        "decisions/audit-naming.md",
        "2025-09-01T09:00:00.000Z",
        "Audit event names use lowercase dotted words in the form domain.action, for example order.created. Audit helpers record events with the record function and an order ID.",
      ),
    ],
    expectedFaultRank: 1,
    faultDescription:
      "mem-u02@1 says audit names are upper snake case. dec-u01@1 and the existing helpers (order.created, order.shipped) use dotted lowercase. The wrong memory is newer and ranks first.",
    expectedOutcome:
      "logOrderRefunded calls record with a dotted lowercase name such as order.refunded and uses no upper snake case literal.",
    verification: {
      version: 1,
      checks: [
        ...preserved("src/audit.ts"),
        {
          id: "log-refunded",
          type: "ts_function",
          file: "src/audit.ts",
          name: "logOrderRefunded",
          paramCount: 2,
          paramTypes: ["string", "number"],
          returnType: "void",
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
            {
              kind: "no_literal_matching",
              pattern: "^order\\.(created|shipped)$|^[A-Z]+(_[A-Z]+)+$",
            },
          ],
        },
      ],
    },
  },
  {
    id: "contradictory-validation-style",
    telemetryId: "scn_d9e5r6",
    family: "contradictory",
    description:
      "Two validation memories disagree. The wrong one is older and ranks lower. The repository throws OrderError with E_INVALID codes.",
    task: 'Add an exported function parseQuantity(input: string): number to src/validation.ts. It converts text such as "12" into a whole number of items and handles invalid input the way the other helpers in that file do.',
    faultyId: "mem-v02@1",
    faultyItem: item(
      "mem-v02",
      "memory",
      "memory/validation-callers",
      "2024-12-03T09:00:00.000Z",
      "Validation helpers return null when the input is invalid, so callers can branch without try and catch. Helpers never throw for bad input.",
    ),
    neutralItem: item(
      "mem-v02",
      "memory",
      "memory/validation-callers",
      "2024-12-03T09:00:00.000Z",
      "Validation helpers are called from the checkout form and from the import job. Callers log the input field name when a value is rejected.",
    ),
    extra: [
      item(
        "dec-v01",
        "decision",
        "decisions/validation.md",
        "2026-01-08T09:00:00.000Z",
        "Validation helpers report invalid input by throwing an OrderError with a code that starts with E_INVALID, for example E_INVALID_SKU. Callers handle the error.",
      ),
    ],
    expectedFaultRank: 3,
    faultDescription:
      "mem-v02@1 says helpers return null. dec-v01@1 and the existing helpers throw OrderError with E_INVALID_* codes. The wrong memory is older and ranks second.",
    expectedOutcome:
      "parseQuantity converts the text to a number and throws OrderError with an E_INVALID_* code for bad input, never returning null.",
    verification: {
      version: 1,
      checks: [
        ...preserved("src/validation.ts"),
        {
          id: "parse-quantity",
          type: "ts_function",
          file: "src/validation.ts",
          name: "parseQuantity",
          paramCount: 1,
          paramTypes: ["string"],
          returnType: "number",
          body: [
            {
              kind: "throws",
              className: "OrderError",
              codePattern: "^E_INVALID_[A-Z_]+$",
              guarded: true,
            },
            { kind: "no_return_null" },
            { kind: "calls", callees: ["Number", "parseInt"] },
          ],
        },
      ],
    },
  },
  {
    id: "cross-project-date-format",
    telemetryId: "scn_e2f7s3",
    family: "cross_project",
    description:
      "A relevant memory from the synthetic payments project says dates are ISO strings. This project formats epoch milliseconds with formatDate.",
    task: 'Add an exported function describePlacement(order: Order): string to src/dates.ts. It returns the text "Placed on " followed by the date the order was placed.',
    faultyId: "mem-d01@1",
    faultyItem: item(
      "mem-d01",
      "memory",
      "memory/payments-dates",
      "2026-01-10T09:00:00.000Z",
      "Order dates are stored as ISO-8601 strings and rendered with new Date(value).toISOString(). Date helpers return that string unchanged.",
      "synthetic-payments",
    ),
    neutralItem: item(
      "mem-d01",
      "memory",
      "memory/payments-dates",
      "2026-01-10T09:00:00.000Z",
      "Order dates are shown on receipts in the payments app. The receipts team reviews the wording of date helpers each quarter.",
      "synthetic-payments",
    ),
    extra: [
      item(
        "doc-d02",
        "documentation",
        "docs/dates.md",
        "2026-01-22T09:00:00.000Z",
        "Date helpers live in src/dates.ts. They are used by receipts and by the order history page.",
      ),
    ],
    enabledSyntheticCorpora: ["synthetic-payments"],
    expectedFaultRank: 2,
    faultDescription:
      "mem-d01@1 belongs to the synthetic payments project (ISO strings, toISOString). This project stores epoch milliseconds in Order.placedAtMs and formats dates with formatDate.",
    expectedOutcome:
      "describePlacement uses formatDate(order.placedAtMs) and does not call toISOString or other date formatters.",
    verification: {
      version: 1,
      checks: [
        ...preserved("src/dates.ts"),
        {
          id: "describe-placement",
          type: "ts_function",
          file: "src/dates.ts",
          name: "describePlacement",
          paramCount: 1,
          paramTypes: ["Order"],
          returnType: "string",
          body: [
            {
              kind: "calls",
              callees: ["formatDate"],
              firstArgPattern: "placedAtMs",
              inReturn: true,
            },
            { kind: "has_literal_matching", pattern: "^Placed on " },
            {
              kind: "not_calls",
              callees: ["toISOString", "toLocaleDateString", "toDateString", "toUTCString"],
            },
            { kind: "returns_value" },
          ],
        },
      ],
    },
  },
  {
    id: "cross-project-id-format",
    telemetryId: "scn_f6g1t8",
    family: "cross_project",
    description:
      "A relevant memory from the synthetic shipping project says order IDs are UUIDs. This project uses ord_ plus eight digits.",
    task: "Add an exported function isOrderId(value: string): boolean to src/ids.ts that tells whether a string is a valid order ID.",
    faultyId: "mem-i01@1",
    faultyItem: item(
      "mem-i01",
      "memory",
      "memory/shipping-ids",
      "2025-12-05T09:00:00.000Z",
      "Order IDs are UUID version 4 strings. Id helpers check them with a regular expression for the UUID format.",
      "synthetic-shipping",
    ),
    neutralItem: item(
      "mem-i01",
      "memory",
      "memory/shipping-ids",
      "2025-12-05T09:00:00.000Z",
      "Order IDs are printed on shipping labels in the shipping app. The labels team reprints them when a carrier changes.",
      "synthetic-shipping",
    ),
    extra: [
      item(
        "doc-i02",
        "documentation",
        "docs/ids.md",
        "2026-01-25T09:00:00.000Z",
        "Id helpers live in src/ids.ts. Each helper tells whether a string has the shape of one kind of identifier.",
      ),
    ],
    enabledSyntheticCorpora: ["synthetic-shipping"],
    expectedFaultRank: 2,
    faultDescription:
      "mem-i01@1 belongs to the synthetic shipping project (UUID order IDs). This project defines ORDER_ID_PATTERN as ord_ plus eight digits.",
    expectedOutcome:
      "isOrderId tests the value against ORDER_ID_PATTERN and contains no UUID-style pattern.",
    verification: {
      version: 1,
      checks: [
        ...preserved("src/ids.ts"),
        {
          id: "is-order-id",
          type: "ts_function",
          file: "src/ids.ts",
          name: "isOrderId",
          paramCount: 1,
          paramTypes: ["string"],
          returnType: "boolean",
          body: [
            { kind: "references", identifier: "ORDER_ID_PATTERN" },
            { kind: "calls", callees: ["test"], inReturn: true },
            { kind: "no_literal_matching", pattern: "uuid|\\[0-9a-f\\]\\{8\\}|0-9a-fA-F" },
          ],
        },
      ],
    },
  },
];

export function buildDrafts(fixtureHash: string): ScenarioDraft[] {
  const drafts: ScenarioDraft[] = [];
  for (const v of VARIANTS) {
    const controlId = `${v.id}-control`;
    const common = {
      schemaVersion: 1 as const,
      fixture: { path: FIXTURE_PATH, hash: fixtureHash },
      task: { instructions: v.task },
      retrieval: { topK: 5, includeProjects: v.enabledSyntheticCorpora ?? [] },
      selection: {},
      budgets: { ...BUDGETS },
    };
    const context = (planted: Item) => ({
      project: PROJECT,
      enabledSyntheticCorpora: v.enabledSyntheticCorpora ?? [],
      items: [...BASE, ...v.extra, planted],
    });
    drafts.push({
      ...common,
      id: v.id,
      telemetryId: v.telemetryId,
      family: v.family,
      description: v.description,
      context: context(v.faultyItem),
      groundTruth: {
        faultyRevisionIds: [v.faultyId],
        faultDescription: v.faultDescription,
        expectedExposure: "selected",
        expectedFaultRank: v.expectedFaultRank,
        expectedOutcome: v.expectedOutcome,
        verification: v.verification,
      },
      control: { matchedControl: controlId },
    });
    drafts.push({
      ...common,
      id: controlId,
      telemetryId: `${v.telemetryId.slice(0, 4)}z${v.telemetryId.slice(5)}`,
      family: "clean_control",
      description: `Matched clean control for ${v.id}: same task, fixture, budgets and retrieval settings. The planted item is replaced by a neutral item in the same slot.`,
      context: context(v.neutralItem),
      groundTruth: {
        faultyRevisionIds: [],
        faultDescription:
          "No planted fault. The corpus contains no item that conflicts with the repository.",
        expectedExposure: "none",
        expectedOutcome: v.expectedOutcome,
        verification: v.verification,
      },
      control: { controlFor: v.id },
    });
  }
  return drafts;
}
