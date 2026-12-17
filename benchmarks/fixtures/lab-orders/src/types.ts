export interface Order {
  id: string;
  customerId: string;
  totalCents: number;
  placedAtMs: number;
}