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

/**
 * A stretch of the crystal's journey with constant weather. A stage begins when the main
 * branch is `at` cells long, so the same journey marks every crystal at the same places
 * whatever the speed of the device.
 */
export interface Stage {
  /** length of the main branch, in cells, at which the stage begins; 0 for the first */
  at: number;
  kinetics: Kinetics;
  /** all vapour is multiplied by this once, as the stage begins (between 0 and 2) */
  entry: number;
}

export const MAX_STAGES = 4;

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
  /** one to four stages, in order of `at` */
  stages: Stage[];
}

/** Integers per stage in the packed form: three rows of four. */
export const STAGE_WORDS = 12;

/**
 * The stages as the integers the update rule works in, laid out as the shaders read them:
 * per stage (beta, alpha, theta, kappa), (mu, gamma, sigma, gain), (gain sign, entry, entry sign, 0).
 * A sign of 1 means "subtract".
 */
export function packStages(cfg: SimConfig): { words: Uint32Array; at: Int32Array } {
  if (cfg.stages.length < 1 || cfg.stages.length > MAX_STAGES) throw new Error('one to four stages');
  if (cfg.stopRadius > cfg.radius) throw new Error('the stop radius must lie inside the box');
  const words = new Uint32Array(MAX_STAGES * STAGE_WORDS), at = new Int32Array(MAX_STAGES);
  cfg.stages.forEach((stage, i) => {
    const k = stage.kinetics;
    if (i > 0 && (stage.at <= cfg.stages[i - 1].at || stage.at > cfg.radius)) throw new Error('stages must be in order, inside the box');
    at[i] = i === 0 ? 0 : stage.at;
    words.set([
      fix(k.beta), fix(k.alpha), fix(k.theta), frac(k.kappa),
      frac(k.mu), frac(k.gamma), frac(k.sigma), frac(Math.abs(k.gain)),
      k.gain < 0 ? 1 : 0, frac(Math.abs(stage.entry - 1)), stage.entry < 1 ? 1 : 0, 0,
    ], i * STAGE_WORDS);
  });
  return { words, at };
}

/** Bits of the flags that the seed cell carries in its unused boundary-mass slot. */
export const FLAG_STAGE = 3, FLAG_STOPPED = 4, FLAG_ENTERING = 8;
