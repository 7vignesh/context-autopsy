import { describe, expect, it } from "vitest";
import { addTaxCents, applyDiscountCents } from "../src/pricing.js";

describe("pricing", () => {
  it("adds tax to a total in cents", () => {
    expect(addTaxCents(1000, 10)).toBe(1100);
  });

  it("applies a discount to a total in cents", () => {
    expect(applyDiscountCents(1000, 25)).toBe(750);
  });

  it("rejects invalid amounts", () => {
    expect(() => addTaxCents(-1, 10)).toThrow("totalCents must be a non-negative integer");
  });
});