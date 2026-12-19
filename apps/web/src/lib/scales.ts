/** Scales for the replay chart. Kept apart from the markup so they can be tested. */

export interface Axis {
  readonly min: number;
  readonly max: number;
  readonly ticks: readonly number[];
}

const STEPS = [10, 20, 25, 50, 75, 100];

/** A symmetric axis around zero that contains every value, so zero is always the middle reference. */
export function effectAxis(values: readonly (number | null)[]): Axis {
  const largest = Math.max(0, ...values.map((v) => (v === null ? 0 : Math.abs(v))));
  const half = STEPS.find((s) => s >= largest) ?? Math.ceil(largest / 10) * 10;
  return { min: -half, max: half, ticks: [-half, -half / 2, 0, half / 2, half] };
}

/** Position of a value on an axis, 0 to 100, clamped. */
export function position(value: number, axis: Axis): number {
  const p = ((value - axis.min) / (axis.max - axis.min)) * 100;
  return Math.min(100, Math.max(0, p));
}

/** Position of a rate (0 to 1) on a 0 to 100 percent axis. */
export function ratePosition(rate: number): number {
  return Math.min(100, Math.max(0, rate * 100));
}
