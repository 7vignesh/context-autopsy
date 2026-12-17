import { OrderError } from "./errors.js";

export function addTaxCents(totalCents: number, taxRatePercent: number): number {
  if (!Number.isInteger(totalCents) || totalCents < 0) {
    throw new OrderError("E_INVALID_AMOUNT", "totalCents must be a non-negative integer");
  }
  return totalCents + Math.round((totalCents * taxRatePercent) / 100);
}

export function applyDiscountCents(totalCents: number, percent: number): number {
  if (!Number.isInteger(totalCents) || totalCents < 0) {
    throw new OrderError("E_INVALID_AMOUNT", "totalCents must be a non-negative integer");
  }
  return totalCents - Math.round((totalCents * percent) / 100);
}