// From three plain weather controls and a seed to a full configuration of the model.
//
// What is from the paper: every parameter set below is one that Gravner and Griffeath
// publish for a figure (appendix), and the ways the weather changes along a journey are
// theirs (section 6): vapour that slowly rises with motion, and sudden changes.
// What is ours: which set sits at which temperature. The paper does not tie its parameters
// to degrees. We ordered the sets to follow the trend of the Nakaya diagram between -10 and
// -20 C: plates at both ends, branching stars and ferns in the middle.

import type { Kinetics, SimConfig, Stage } from './params.ts';

export interface Weather {
  /** degrees Celsius, a whole number from -10 (index 0) to -20 (index 10) */
  temp: number;
  /** 0 (dry) to 31 (thick cloud) */
  humid: number;
  /** 0 (calm) to 7 (stormy) */
  wind: number;
  /** 18 bits that tell one crystal from the next in the same weather */
  seed: number;
}

export const TEMP_MIN = -20, TEMP_MAX = -10, HUMID_MAX = 31, WIND_MAX = 7, SEED_BITS = 18;

/** Radius of the box of vapour, and the length at which a main branch stops growing, in cells. */
export const BOX_RADIUS = 384, STOP_RADIUS = 256, MAX_STEPS = 40000;

/** A site of the model stands for about 5 micrometres (paper, section 5). */
export const CELL_MM = 0.005;

interface Climate { name: string; figure: string; kinetics: Omit<Kinetics, 'sigma' | 'gain'>; rho: [dry: number, humid: number] }

const K = (beta: number, alpha: number, theta: number, kappa: number, mu: number, gamma: number) => ({ beta, alpha, theta, kappa, mu, gamma });

/** One published parameter set per degree, from -10 C down to -20 C. */
export const CLIMATES: Climate[] = [
  { name: 'ribbed plate', figure: '14', kinetics: K(1.09, 0.02, 0.09, 0.003, 0.12, 0.000001), rho: [0.37, 0.5] },
  { name: 'plate-ended star', figure: '13 middle', kinetics: K(1.09, 0.01, 0.0745, 0.0001, 0.14, 0.00001), rho: [0.37, 0.5] },
  { name: 'plate with dendrite ends', figure: '13 right', kinetics: K(1.06, 0.35, 0.112, 0.001, 0.14, 0.0006), rho: [0.36, 0.5] },
  { name: 'broad branches', figure: '9', kinetics: K(1.3, 0.08, 0.025, 0.003, 0.07, 0.00005), rho: [0.42, 0.6] },
  { name: 'stellar plate to dendrite', figure: '12', kinetics: K(1.4, 0.1, 0.005, 0.001, 0.06, 0.001), rho: [0.44, 0.66] },
  { name: 'stellar dendrite', figure: '2', kinetics: K(1.6, 0.21, 0.0205, 0.07, 0.015, 0.00005), rho: [0.5, 0.8] },
  { name: 'fern', figure: '11', kinetics: K(1.6, 0.4, 0.025, 0.05, 0.015, 0.0005), rho: [0.5, 0.8] },
  { name: 'faceted dendrite', figure: '17', kinetics: K(2, 0.08, 0.011, 0.1, 0.01, 0.00005), rho: [0.5, 0.8] },
  { name: 'simple star', figure: '13 left', kinetics: K(1.75, 0.2, 0.026, 0.15, 0.015, 0.0001), rho: [0.54, 0.8] },
  { name: 'sectored branches', figure: '10', kinetics: K(2.4, 0.004, 0.001, 0.05, 0.015, 0.0001), rho: [0.62, 0.92] },
  { name: 'sectored plate', figure: '10', kinetics: K(2.8, 0.006, 0.004, 0.05, 0.015, 0.0001), rho: [0.74, 0.98] },
];

/** Small deterministic generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const climateAt = (temp: number) => CLIMATES[clamp(TEMP_MAX - Math.round(temp), 0, CLIMATES.length - 1)];
const rhoAt = (temp: number, humid: number) => {
  const [dry, wet] = climateAt(temp).rho;
  return dry + (wet - dry) * clamp(humid / HUMID_MAX, 0, 1);
};

/** All 30 bits of a weather as one number: the identity of a crystal. */
export const bitsOf = (w: Weather): number =>
  ((TEMP_MAX - w.temp) * 2 ** 26) + (w.humid * 2 ** 21) + (w.wind * 2 ** 18) + w.seed;

/**
 * The journey of one crystal. Calm air is one stage of constant weather, as in most of the
 * paper's figures. Wind adds a slow rise of vapour (the paper's stand-in for motion) and
 * carries the crystal through one to three other patches of cloud, a few degrees and some
 * humidity away, each beginning when the main branch has reached a certain length.
 */
export function configFor(w: Weather): SimConfig {
  const random = rng(bitsOf(w) ^ 0x5f0f1a4e);
  const gust = w.wind / WIND_MAX;
  const kineticsAt = (temp: number): Kinetics => {
    const k = climateAt(temp).kinetics;
    // No two patches of cloud are quite alike: a few percent on the anisotropy and the melting.
    return {
      ...k,
      beta: 1 + (k.beta - 1) * (0.94 + 0.12 * random()),
      mu: k.mu * (0.92 + 0.16 * random()),
      kappa: k.kappa * (0.9 + 0.2 * random()),
      sigma: 0.00001,
      gain: 0.00003 * gust,
    };
  };

  const rho = rhoAt(w.temp, w.humid) * (0.99 + 0.02 * random());
  const stages: Stage[] = [{ at: 0, kinetics: kineticsAt(w.temp), entry: 1 }];
  const extra = w.wind === 0 ? 0 : w.wind <= 2 ? 1 : w.wind <= 5 ? 2 : 3;
  let temp = w.temp, humid = w.humid, before = rhoAt(temp, humid);
  for (let i = 0; i < extra; i++) {
    // Stage boundaries fall in equal bands of the final radius, never close to each other.
    const band = (0.72 - 0.16) / extra;
    const at = Math.round(STOP_RADIUS * (0.16 + band * (i + 0.15 + 0.7 * random())));
    const reach = 1 + Math.round(gust * 2);
    temp = clamp(temp + (random() < 0.5 ? -1 : 1) * (1 + Math.floor(random() * reach)), TEMP_MIN, TEMP_MAX);
    humid = clamp(humid + (random() * 2 - 1) * 12 * gust, 0, HUMID_MAX);
    const now = rhoAt(temp, humid);
    stages.push({ at, kinetics: kineticsAt(temp), entry: clamp(now / before, 0.5, 1.9) });
    before = now;
  }
  return { radius: BOX_RADIUS, stopRadius: STOP_RADIUS, maxSteps: MAX_STEPS, rho, seed: bitsOf(w) >>> 0, stages };
}

// --- names ---------------------------------------------------------------------------------

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // Crockford base 32: no I, L, O or U

/** Six characters that hold the whole weather, written as 7Q2-K4M. */
export function encode(w: Weather): string {
  let bits = bitsOf(w), out = '';
  for (let i = 0; i < 6; i++) { out = ALPHABET[bits % 32] + out; bits = Math.floor(bits / 32); }
  return `${out.slice(0, 3)}-${out.slice(3)}`;
}

export function decode(code: string): Weather | null {
  const clean = code.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (clean.length !== 6) return null;
  let bits = 0;
  for (const ch of clean) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    bits = bits * 32 + v;
  }
  const tempIndex = Math.floor(bits / 2 ** 26);
  if (tempIndex >= CLIMATES.length) return null;
  return { temp: TEMP_MAX - tempIndex, humid: Math.floor(bits / 2 ** 21) % 32, wind: Math.floor(bits / 2 ** 18) % 8, seed: bits % 2 ** 18 };
}

export const randomSeed = (): number => Math.floor(Math.random() * 2 ** SEED_BITS);

export const randomWeather = (): Weather => ({
  temp: TEMP_MAX - Math.floor(Math.random() * CLIMATES.length),
  humid: Math.floor(Math.random() * (HUMID_MAX + 1)),
  wind: Math.floor(Math.random() ** 1.5 * (WIND_MAX + 1)),
  seed: randomSeed(),
});

export const HUMID_WORDS = ['dry air', 'thin cloud', 'cloud', 'thick cloud'];
export const WIND_WORDS = ['still air', 'a breeze', 'gusts', 'a storm'];
export const humidWord = (humid: number) => HUMID_WORDS[Math.min(3, Math.floor(humid / 8))];
export const windWord = (wind: number) => WIND_WORDS[wind === 0 ? 0 : wind <= 2 ? 1 : wind <= 5 ? 2 : 3];

/** "Flake 7Q2-K4M, born at -15 °C" (with a true minus sign). */
export const flakeName = (w: Weather): string => `Flake ${encode(w)}`;
export const bornLine = (w: Weather): string => `born at \u2212${Math.abs(w.temp)} \u00b0C in ${humidWord(w.humid)} and ${windWord(w.wind)}`;
