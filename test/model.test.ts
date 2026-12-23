import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ONE, fix, frac, hash, mulfrac } from '../src/model/fixed.ts';
import { fold, hexDistance } from '../src/model/lattice.ts';
import { Reference } from '../src/model/reference.ts';
import { FLAG_ENTERING, packStages, type Kinetics, type SimConfig } from '../src/model/params.ts';
import { configFor, decode, encode } from '../src/model/weather.ts';

const dendrite: Kinetics = { beta: 1.3, alpha: 0.08, theta: 0.025, kappa: 0.003, mu: 0.07, gamma: 0.00005, sigma: 0, gain: 0 };
const config = (over: Partial<SimConfig> = {}, k: Partial<Kinetics> = {}): SimConfig => ({
  radius: 24, stopRadius: 18, maxSteps: 1e9, rho: 0.8, seed: 7,
  stages: [{ at: 0, kinetics: { ...dendrite, ...k }, entry: 1 }], ...over,
});

test('mulfrac is the product to within three units', () => {
  for (const [x, p] of [[fix(0.5), frac(0.07)], [fix(3.2), frac(0.00005)], [12345678, frac(0.999)], [0, frac(0.5)]]) {
    const exact = Number((BigInt(x) * BigInt(p)) >> 32n);
    assert.ok(Math.abs(mulfrac(x, p) - exact) <= 3, `${x} * ${p}`);
  }
});

test('hash is a stable 32-bit value', () => {
  assert.equal(hash(1, 2, 3, 4), hash(1, 2, 3, 4));
  assert.notEqual(hash(1, 2, 3, 4), hash(2, 1, 3, 4));
  assert.ok(hash(5, 0, 9, 1) >= 0 && hash(5, 0, 9, 1) <= 0xffffffff);
});

test('fold maps all twelve images of a site to one wedge site', () => {
  const rotate = ([x, y]: number[]) => [-y, x + y];   // 60 degrees
  const mirror = ([x, y]: number[]) => [x + y, -y];   // across the x axis
  for (const start of [[5, 2], [7, 0], [3, 3], [1, 0], [0, 0]]) {
    let p = start;
    for (let i = 0; i < 6; i++) {
      for (const q of [p, mirror(p)]) {
        const [fx, fy] = fold(q[0], q[1]);
        assert.deepEqual([fx, fy], start, `${q} of ${start}`);
        assert.ok(fx >= fy && fy >= 0);
        assert.equal(hexDistance(fx, fy), hexDistance(q[0], q[1]));
      }
      p = rotate(p);
    }
  }
});

test('one step on a tiny grid matches the rule worked by hand', () => {
  const k = { ...dendrite };
  const ref = new Reference(config({ radius: 2, stopRadius: 2, rho: 0.5 }));
  ref.step();
  const rho = fix(0.5);
  // A neighbour of the seed: every term of the diffusion mean is rho (the seed reflects), so
  // rho arrives. kappa of it freezes, the rest is boundary mass, then mu and gamma melt back.
  const ice = mulfrac(rho, frac(k.kappa)), liquid = rho - ice;
  const melted = mulfrac(liquid, frac(k.mu)), sublimed = mulfrac(ice, frac(k.gamma));
  for (const [x, y] of [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]]) {
    const i = ref.index(x, y);
    assert.equal(ref.a[i], 0);
    assert.equal(ref.b[i], liquid - melted);
    assert.equal(ref.c[i], ice - sublimed);
    assert.equal(ref.d[i], melted + sublimed);
  }
  // A site two steps out has only vapour around it: nothing changes.
  assert.equal(ref.d[ref.index(2, 0)], rho);
  assert.equal(ref.b[ref.index(2, 0)], 0);
  // The seed keeps its mass; its spare slots hold the flags and the step count.
  const o = ref.index(0, 0);
  assert.deepEqual([ref.a[o], ref.b[o], ref.c[o], ref.d[o]], [1, 0, ONE, 1]);
});

test('a site attaches when its boundary mass reaches beta', () => {
  // No melting. Step one brings rho to a neighbour of the seed. In step two its own vapour, the
  // seed and two boundary neighbours count for nothing, three outer neighbours still hold rho:
  // 3 rho / 7 more arrives. With rho = 0.8 that is 0.8, then 1.143: beta = 1.1 is passed in step two.
  const rho = fix(0.8);
  const ref = new Reference(config({ radius: 6, stopRadius: 6, rho: 0.8 }, { beta: 1.1, kappa: 0, mu: 0, gamma: 0, alpha: 0, theta: 0 }));
  ref.run(1);
  assert.equal(ref.a[ref.index(1, 0)], 0);
  assert.equal(ref.b[ref.index(1, 0)], rho);
  ref.run(1);
  assert.equal(ref.a[ref.index(1, 0)], 1 + 2, 'attached during the step with index 1');
  assert.equal(ref.c[ref.index(1, 0)], rho + Math.floor((3 * rho + 3) / 7));
  assert.equal(ref.b[ref.index(1, 0)], 0);
});

test('the crystal keeps its twelve-fold symmetry, with and without noise', () => {
  for (const sigma of [0, 0.0001]) {
    const ref = new Reference(config({}, { sigma }));
    ref.run(400);
    assert.ok(ref.tip() > 6, `grew (tip ${ref.tip()})`);
    ref.each((i, x, y) => {
      const [fx, fy] = fold(x, y);
      const j = ref.index(fx, fy);
      if (fx === 0 && fy === 0) return;
      assert.equal(ref.a[i], ref.a[j]);
      assert.equal(ref.b[i], ref.b[j]);
      assert.equal(ref.c[i], ref.c[j]);
      assert.equal(ref.d[i], ref.d[j]);
    });
  }
});

test('mass is conserved without noise (up to rounding in the diffusion mean)', () => {
  const ref = new Reference(config());
  const before = ref.mass();
  ref.run(300);
  assert.ok(Math.abs(ref.mass() - before) / before < 1e-5, `${before} -> ${ref.mass()}`);
});

test('the same configuration grows the same crystal, another seed a different one', () => {
  const grow = (seed: number) => { const r = new Reference(config({ seed }, { sigma: 0.001 })); r.run(300); return r.wedge(); };
  assert.deepEqual(grow(7), grow(7));
  assert.notDeepEqual(grow(7), grow(8));
});

test('growth stops when the main branch reaches the stop radius', () => {
  const ref = new Reference(config({ radius: 16, stopRadius: 8 }));
  ref.run(3000);
  assert.ok(ref.stopped);
  assert.ok(ref.tip() === 8 || ref.tip() === 9, `tip ${ref.tip()}`);   // one more step runs before the books notice
  assert.equal(ref.steps, ref.a[ref.index(8, 0)], 'two steps after the step of attachment');
  const steps = ref.steps, state = ref.wedge();
  ref.run(50);
  assert.equal(ref.steps, steps);
  assert.deepEqual(ref.wedge(), state);
});

test('a stage begins when the main branch reaches its radius, and its entry scales the vapour once', () => {
  const calm = config({ radius: 20, stopRadius: 20 });
  const stormy = config({ radius: 20, stopRadius: 20, stages: [calm.stages[0], { at: 5, kinetics: { ...dendrite, beta: 2.5 }, entry: 0.5 }] });
  const a = new Reference(calm), b = new Reference(stormy);
  while (!a.a[a.index(5, 0)]) { a.step(); b.step(); }
  // The site attached in the last step. The books notice in the next one, the weather turns in the one after.
  a.step(); b.step();
  assert.equal(b.flags, 1 | FLAG_ENTERING);
  assert.deepEqual(b.wedge().filter((_, i) => i !== 1), a.wedge().filter((_, i) => i !== 1), 'same crystal until the stage begins');
  const far = a.index(-18, 9);
  a.step(); b.step();
  assert.equal(b.flags, 1);
  assert.ok(Math.abs(b.d[far] / a.d[far] - 0.5) < 1e-6, 'vapour halved far from the crystal');
  a.run(200); b.run(200);
  assert.ok(b.tip() < a.tip(), `less vapour and a higher threshold slow the branch (${b.tip()} < ${a.tip()})`);
});

test('a flake code holds the whole weather and gives back the same configuration', () => {
  for (const w of [{ temp: -10, humid: 0, wind: 0, seed: 0 }, { temp: -15, humid: 19, wind: 5, seed: 123456 }, { temp: -20, humid: 31, wind: 7, seed: 2 ** 18 - 1 }]) {
    const code = encode(w);
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{3}-[0-9A-HJKMNP-TV-Z]{3}$/);
    assert.deepEqual(decode(code), w);
    assert.deepEqual(decode(code.toLowerCase().replace('-', ' ')), w, 'forgiving about case and the dash');
    assert.deepEqual(configFor(decode(code)!), configFor(w));
    assert.notDeepEqual(configFor({ ...w, seed: w.seed ^ 1 }), configFor(w));
  }
  assert.equal(decode('ZZZ-ZZZ'), null, 'a temperature outside the table');
  assert.equal(decode('nope'), null);
});

test('every weather gives a valid configuration', () => {
  for (let temp = -10; temp >= -20; temp--) for (const wind of [0, 1, 3, 7]) for (const humid of [0, 31]) for (let seed = 0; seed < 40; seed++) {
    const cfg = configFor({ temp, humid, wind, seed });
    packStages(cfg);   // throws if the stages are out of order or outside the box
    assert.equal(cfg.stages.length, 1 + (wind === 0 ? 0 : wind <= 2 ? 1 : wind <= 5 ? 2 : 3));
    assert.ok(cfg.rho > 0.3 && cfg.rho < 1);
    for (const s of cfg.stages) {
      assert.ok(s.entry >= 0.5 && s.entry <= 1.9);
      assert.ok(s.kinetics.beta > 1 && s.kinetics.mu < 0.2 && s.kinetics.kappa < 0.2);
      assert.ok(s.at < cfg.stopRadius);
    }
  }
});
