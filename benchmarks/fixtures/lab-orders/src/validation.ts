import { OrderError } from "./errors.js";

export function assertCurrency(code: string): void {
  if (!/^[A-Z]{3}$/.test(code)) {
    throw new OrderError("E_INVALID_CURRENCY", "currency must be a three-letter code");
  }
}

export function assertSku(sku: string): void {
  if (!/^[A-Z0-9-]{4,20}$/.test(sku)) {
    throw new OrderError("E_INVALID_SKU", "sku is malformed");
  }
}