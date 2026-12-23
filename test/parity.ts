// Runs in a browser: grows the same crystals on the GPU and with the CPU reference and
// compares every bit of the state. Opened by scripts/gpu-parity.mjs with ?backend=webgpu|webgl2.

import { createWebGL2Sim } from '../src/gpu/webgl2.ts';
import { createWebGPUSim } from '../src/gpu/webgpu.ts';
import type { Backend } from '../src/gpu/backend.ts';
import type { Kinetics, SimConfig } from '../src/model/params.ts';
import { Reference } from '../src/model/reference.ts';

const base: Kinetics = { beta: 1.3, alpha: 0.08, theta: 0.025, kappa: 0.003, mu: 0.07, gamma: 0.00005, sigma: 0, gain: 0 };
const cases: { name: string; steps: number[]; cfg: SimConfig }[] = [
  {
    name: 'dendrite, no noise', steps: [1, 7, 400],
    cfg: { radius: 40, stopRadius: 40, maxSteps: 1e9, rho: 0.8, seed: 1, schedule: [{ from: 0, kinetics: base }] },
  },
  {
    name: 'plate with knife edge, noise and vapour gain', steps: [300, 900],
    cfg: {
      radius: 33, stopRadius: 33, maxSteps: 1e9, rho: 0.64, seed: 0xdecade,
      schedule: [{ from: 0, kinetics: { beta: 1.6, alpha: 0.21, theta: 0.0205, kappa: 0.07, mu: 0.015, gamma: 0.00005, sigma: 0.0001, gain: 0.00002 } }],
    },
  },
  {
    name: 'weather changes at steps 100 and 333, growth stops at radius 20', steps: [99, 100, 101, 5000],
    cfg: {
      radius: 30, stopRadius: 20, maxSteps: 1e9, rho: 0.8, seed: 42,
      schedule: [
        { from: 0, kinetics: { ...base, sigma: 0.00002 } },
        { from: 100, kinetics: { ...base, beta: 1.9, mu: 0.02, gain: -0.4 } },
        { from: 101, kinetics: { ...base, beta: 1.9, mu: 0.02, kappa: 0.05 } },
        { from: 333, kinetics: { ...base, gain: 0.0001 } },
      ],
    },
  },
  {
    name: 'step limit', steps: [500],
    cfg: { radius: 20, stopRadius: 20, maxSteps: 123, rho: 0.8, seed: 3, schedule: [{ from: 0, kinetics: base }] },
  },
];

async function create(kind: string): Promise<Backend> {
  const canvas = document.querySelector('canvas')!;
  if (kind === 'webgpu') {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('no WebGPU adapter');
    return createWebGPUSim(await adapter.requestDevice());
  }
  const gl = canvas.getContext('webgl2');
  if (!gl) throw new Error('no WebGL2');
  return createWebGL2Sim(gl);
}

async function waitProbe(sim: Backend, steps: number) {
  for (let i = 0; i < 200 && sim.probe.steps !== steps; i++) {
    sim.requestProbe();
    await new Promise((r) => setTimeout(r, 10));
  }
  return sim.probe;
}

async function main() {
  const kind = new URLSearchParams(location.search).get('backend') ?? 'webgl2';
  const sim = await create(kind);
  const results = [];
  for (const { name, steps, cfg } of cases) {
    sim.reset(cfg);
    const ref = new Reference(cfg);
    for (const upTo of steps) {
      sim.step(upTo - sim.steps);
      ref.run(upTo - ref.steps);
      const got = await sim.readState(), want = ref.wedge();
      let different = 0;
      for (let i = 0; i < want.length; i++) if (got[i] !== want[i]) different++;
      const probe = await waitProbe(sim, ref.steps);
      const probeOk = probe.tip === ref.tip() && probe.steps === ref.steps && probe.frozen === ref.frozen;
      results.push({ name, steps: ref.steps, tip: ref.tip(), frozen: ref.frozen, values: want.length, different, probeOk, ok: different === 0 && probeOk && got.length === want.length });
    }
  }
  return { kind, ok: results.every((r) => r.ok), results };
}

main().then(
  (r) => { (window as any).__parity = r; document.querySelector('#out')!.textContent = JSON.stringify(r, null, 1); },
  (e) => { (window as any).__parity = { ok: false, error: String(e?.stack ?? e) }; document.querySelector('#out')!.textContent = String(e); },
);
