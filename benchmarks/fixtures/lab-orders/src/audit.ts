export interface AuditEvent {
  name: string;
  fields: Record<string, string | number>;
}

const events: AuditEvent[] = [];

export function record(name: string, fields: Record<string, string | number>): void {
  events.push({ name, fields });
}

export function logOrderCreated(orderId: string): void {
  record("order.created", { orderId });
}

export function logOrderShipped(orderId: string, carrier: string): void {
  record("order.shipped", { orderId, carrier });
}