// Fixed-point arithmetic. The CPU reference and both GPU paths use these exact formulas,
// in unsigned 32-bit integers, so every device computes the same bits and a seed grows
// the same flake everywhere.

/** 1.0 as a mass: masses are unsigned Q8.24. */
export const ONE = 1 << 24;

/** A real mass as Q8.24. */
export const fix = (v: number): number => Math.round(v * ONE) >>> 0;

/** A real rate in [0, 1) as a 0.32 fraction. */
export const frac = (v: number): number => Math.min(0xffffffff, Math.round(v * 2 ** 32)) >>> 0;

/** x * p / 2^32 for a u32 x and a 0.32 fraction p. The lowest partial product is dropped. */
export function mulfrac(x: number, p: number): number {
  const xh = x >>> 16, xl = x & 0xffff, ph = p >>> 16, pl = p & 0xffff;
  return (xh * ph + ((xh * pl) >>> 16) + ((xl * ph) >>> 16)) >>> 0;
}

/** Integer hash of a site, a step and a seed: the coin for the noise step. */
export function hash(x: number, y: number, t: number, seed: number): number {
  let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77) ^ Math.imul(t, 0xc2b2ae3d) ^ seed;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12; h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}
