import { fix, frac } from './fixed.ts';

/**
 * Attachment kinetics, in the notation of Gravner and Griffeath (2008), section 5.
 * The vapour density rho is part of the configuration: it only sets the initial field.
 */
export interface Kinetics {
  /** boundary mass a tip or flat edge needs to attach (anisotropy, > 1) */
  beta: number;
  /** boundary mass a concave site needs when nearby vapour is below theta (knife edge) */
  alpha: number;
  /** vapour in the neighbourhood below which the alpha threshold applies */
  theta: number;
  /** share of arriving vapour that freezes directly */
  kappa: number;
  /** share of boundary mass that melts back to vapour each step */
  mu: number;
  /** share of unattached ice that melts back to vapour each step */
  gamma: number;
  /** noise: vapour at each site goes up or down by this proportion each step */
  sigma: number;
  /** changing weather: all vapour grows (+) or shrinks (-) by this proportion each step */
  gain: number;
}

/** A stretch of steps with constant kinetics, starting at step `from`. */
export interface Segment { from: number; kinetics: Kinetics }

export interface SimConfig {
  /** radius of the hexagonal box of vapour, in cells */
  radius: number;
  /** growth stops when the main branch reaches this many cells from the centre */
  stopRadius: number;
  /** growth also stops after this many steps */
  maxSteps: number;
  /** initial vapour density */
  rho: number;
  /** seed of the noise coin */
  seed: number;
  /** kinetics over time; the first segment starts at step 0 */
  schedule: Segment[];
}

/** Kinetics as the integers the update rule works in. */
export interface QKinetics {
  beta: number; alpha: number; theta: number;
  kappa: number; mu: number; gamma: number; sigma: number;
  gain: number; gainSign: number;
}

export const quantize = (k: Kinetics): QKinetics => ({
  beta: fix(k.beta), alpha: fix(k.alpha), theta: fix(k.theta),
  kappa: frac(k.kappa), mu: frac(k.mu), gamma: frac(k.gamma), sigma: frac(k.sigma),
  gain: frac(Math.abs(k.gain)), gainSign: k.gain < 0 ? 1 : 0,
});

/** The segment in force at a step, and the step at which the next one starts. */
export function segmentAt(schedule: Segment[], step: number): { kinetics: Kinetics; until: number } {
  let i = 0;
  while (i + 1 < schedule.length && schedule[i + 1].from <= step) i++;
  return { kinetics: schedule[i].kinetics, until: i + 1 < schedule.length ? schedule[i + 1].from : Infinity };
}
