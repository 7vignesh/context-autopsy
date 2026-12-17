import { describe, expect, it } from "vitest";
import { estimateCostUsd, normalizeUsage, sumUsage } from "./usage.js";

describe("usage normalization", () => {
  it("keeps provider-reported values", () => {
    expect(normalizeUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 15 })).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });
  });

  it("derives a total only when both parts are known", () => {
    expect(normalizeUsage({ inputTokens: 10, outputTokens: 5 }).totalTokens).toBe(15);
    expect(normalizeUsage({ inputTokens: 10 }).totalTokens).toBeUndefined();
  });

  it("reports missing metadata as unknown, never zero", () => {
    expect(normalizeUsage(undefined)).toEqual({
      inputTokens: undefined,
      outputTokens: undefined,
      totalTokens: undefined,
    });
    expect(
      normalizeUsage({ inputTokens: Number.NaN, outputTokens: -1 }).inputTokens,
    ).toBeUndefined();
    expect(
      normalizeUsage({ inputTokens: Number.NaN, outputTokens: -1 }).outputTokens,
    ).toBeUndefined();
  });

  it("sums known values and makes the aggregate unknown if any call is unknown", () => {
    const a = normalizeUsage({ inputTokens: 10, outputTokens: 5 });
    const b = normalizeUsage({ inputTokens: 20, outputTokens: 4 });
    expect(sumUsage([a, b])).toEqual({ inputTokens: 30, outputTokens: 9, totalTokens: 39 });
    expect(sumUsage([a, normalizeUsage(undefined)]).inputTokens).toBeUndefined();
    expect(sumUsage([]).inputTokens).toBeUndefined();
  });

  it("estimates cost only with a price table and known tokens", () => {
    const usage = normalizeUsage({ inputTokens: 1_000_000, outputTokens: 500_000 });
    expect(
      estimateCostUsd(usage, { inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 2 }),
    ).toBe(2);
    expect(estimateCostUsd(usage, undefined)).toBeUndefined();
    expect(
      estimateCostUsd(normalizeUsage(undefined), {
        inputUsdPerMillionTokens: 1,
        outputUsdPerMillionTokens: 2,
      }),
    ).toBeUndefined();
  });
});
