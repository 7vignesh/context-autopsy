export const ORDER_ID_PATTERN = /^ord_[0-9]{8}$/;
export const CUSTOMER_ID_PATTERN = /^cus_[0-9]{6}$/;

export function isCustomerId(value: string): boolean {
  return CUSTOMER_ID_PATTERN.test(value);
}