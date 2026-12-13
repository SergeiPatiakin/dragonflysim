// The stick layer's shared math (docs/writeup.md §7.1): every input source produces a
// target u per axis in [-1, 1]; a slew limiter turns it into a stick value x; expo shapes x into y.

export const AXES = ["throttle", "yaw", "pitch", "roll"] as const;
export type Axis = (typeof AXES)[number];
/** One value per Mode 2 axis, each in [-1, 1]. +throttle = up, +yaw = right, +pitch = forward, +roll = right. */
export type Sticks = Record<Axis, number>;

export const zeroSticks = (): Sticks => ({ throttle: 0, yaw: 0, pitch: 0, roll: 0 });

export const clamp1 = (v: number): number => Math.max(-1, Math.min(1, v));

/**
 * One step of dx/dt = k·sgn(u − x): k = aIn moving away from centre, aOut moving toward it
 * (releases and reversals). The step is clamped so x lands exactly on u instead of chattering.
 */
export function slew(x: number, u: number, aIn: number, aOut: number, dt: number): number {
  const d = u - x;
  const k = Math.sign(d) * x >= 0 ? aIn : aOut;
  const step = k * dt;
  return x + Math.max(-step, Math.min(step, d));
}

/** "Expo" (an RC name; the curve is a cubic blend): slope 1 − e at centre, y(±1) = ±1. */
export const expo = (x: number, e: number): number => (1 - e) * x + e * x * x * x;
