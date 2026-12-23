// Reference implementation of the Gravner-Griffeath snow crystal model on the whole
// hexagonal box, written to be read next to the paper (section 5, steps i to v).
// It is slow and only used by the tests: the GPU paths must reproduce it bit for bit.

import { ONE, fix, hash, mulfrac } from './fixed.ts';
import { NEIGHBOURS, fold, hexDistance } from './lattice.ts';
import { quantize, segmentAt, type SimConfig } from './params.ts';

export class Reference {
  readonly size: number;
  /** attachment flag: 0, or the step of attachment plus 2 (the seed cell holds 1) */
  a: Uint32Array;
  /** boundary mass (quasi-liquid) */
  b: Uint32Array;
  /** crystal mass (ice) */
  c: Uint32Array;
  /** diffusive mass (vapour) */
  d: Uint32Array;
  steps = 0;
  frozen = false;
  readonly cfg: SimConfig;

  constructor(cfg: SimConfig) {
    if (cfg.stopRadius > cfg.radius) throw new Error('the stop radius must lie inside the box');
    this.cfg = cfg;
    const size = this.size = 2 * cfg.radius + 1;
    this.a = new Uint32Array(size * size);
    this.b = new Uint32Array(size * size);
    this.c = new Uint32Array(size * size);
    this.d = new Uint32Array(size * size);
    const rho = fix(cfg.rho);
    this.each((i) => { this.d[i] = rho; });
    const o = this.index(0, 0);
    this.a[o] = 1; this.c[o] = ONE; this.d[o] = 0;
  }

  index(x: number, y: number): number {
    return (y + this.cfg.radius) * this.size + x + this.cfg.radius;
  }

  inBox(x: number, y: number): boolean {
    return hexDistance(x, y) <= this.cfg.radius;
  }

  each(fn: (i: number, x: number, y: number) => void): void {
    const R = this.cfg.radius;
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) if (this.inBox(x, y)) fn(this.index(x, y), x, y);
  }

  step(): void {
    if (this.frozen || this.steps >= this.cfg.maxSteps) return;
    const k = quantize(segmentAt(this.cfg.schedule, this.steps).kinetics);
    const { a, cfg } = this;
    const t = this.steps;

    // i. Diffusion, on sites outside the crystal: the mean of the site and its six neighbours.
    // A neighbour inside the crystal, or outside the box, reflects: it counts as the site itself.
    // ii. Freezing, on boundary sites: kappa of the vapour becomes ice, the rest boundary mass.
    const b = this.b.slice(), c = this.c.slice(), d = this.d.slice();
    this.each((i, x, y) => {
      if (a[i]) return;
      let sum = this.d[i], attached = 0;
      for (const [dx, dy] of NEIGHBOURS) {
        const j = this.index(x + dx, y + dy);
        if (!this.inBox(x + dx, y + dy)) sum += this.d[i];
        else if (a[j]) { sum += this.d[i]; attached++; }
        else sum += this.d[j];
      }
      const vapour = Math.floor((sum + 3) / 7);
      if (attached > 0) {
        const ice = mulfrac(vapour, k.kappa);
        c[i] += ice; b[i] += vapour - ice; d[i] = 0;
      } else d[i] = vapour;
    });

    // iii. Attachment, iv. melting and v. noise. All sites decide from the same state.
    const a2 = a.slice(), b2 = b.slice(), c2 = c.slice(), d2 = d.slice();
    this.each((i, x, y) => {
      if (a[i]) return;
      let attached = 0, nearby = d[i];
      for (const [dx, dy] of NEIGHBOURS) {
        if (!this.inBox(x + dx, y + dy)) continue;
        const j = this.index(x + dx, y + dy);
        if (a[j]) attached++; else nearby += d[j];
      }
      let vapour = d[i];
      if (attached > 0) {
        const attach = attached >= 4
          || (attached === 3 && (b[i] >= ONE || (nearby < k.theta && b[i] >= k.alpha)))
          || (attached <= 2 && b[i] >= k.beta);
        if (attach) {
          a2[i] = t + 2; c2[i] = b[i] + c[i]; b2[i] = 0; d2[i] = 0;
          return;
        }
        const melted = mulfrac(b[i], k.mu), sublimed = mulfrac(c[i], k.gamma);
        b2[i] = b[i] - melted; c2[i] = c[i] - sublimed; vapour += melted + sublimed;
      }
      if (k.sigma > 0) {
        const [fx, fy] = fold(x, y); // the same coin on all twelve images of a site keeps the symmetry
        const e = mulfrac(vapour, k.sigma);
        vapour = hash(fx, fy, t, cfg.seed >>> 0) & 1 ? vapour + e : vapour - e;
      }
      const g = mulfrac(vapour, k.gain);
      d2[i] = k.gainSign ? vapour - g : vapour + g;
    });

    this.a = a2; this.b = b2; this.c = c2; this.d = d2;
    this.steps++;
    this.d[this.index(0, 0)] = this.steps; // the seed cell's unused vapour slot counts the steps
    if (this.a[this.index(cfg.stopRadius, 0)]) this.frozen = true;
  }

  run(steps: number): void {
    for (let i = 0; i < steps; i++) this.step();
  }

  /** Cells of the main branch along the +x axis. */
  tip(): number {
    let r = 0;
    while (r < this.cfg.radius && this.a[this.index(r + 1, 0)]) r++;
    return r;
  }

  /** Total mass in units of ONE (the step counter in the seed cell is left out). */
  mass(): number {
    let m = 0;
    const o = this.index(0, 0);
    this.each((i) => { m += this.b[i] + this.c[i] + (i === o ? 0 : this.d[i]); });
    return m / ONE;
  }

  /** The wedge x >= y >= 0 as the GPU stores it: rows of (a, b, c, d). */
  wedge(): Uint32Array {
    const R = this.cfg.radius, w = R + 1, h = (R >> 1) + 1;
    const out = new Uint32Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = y; x + y <= R; x++) {
      const i = this.index(x, y), o = (y * w + x) * 4;
      out[o] = this.a[i]; out[o + 1] = this.b[i]; out[o + 2] = this.c[i]; out[o + 3] = this.d[i];
    }
    return out;
  }
}
