// WebGPU path: the state lives in two storage buffers and a step is two compute dispatches,
// so hundreds of steps fit in one frame.

import { fix } from '../model/fixed.ts';
import { wedgeSize } from '../model/lattice.ts';
import { quantize, segmentAt, type SimConfig } from '../model/params.ts';
import type { Backend, Probe } from './backend.ts';
import simSource from './wgsl/sim.wgsl?raw';

export interface WebGPUSim extends Backend {
  readonly device: GPUDevice;
  /** The buffer that holds the current state. */
  readonly state: GPUBuffer;
  readonly params: GPUBuffer;
  readonly cfg: SimConfig;
}

export function createWebGPUSim(device: GPUDevice): WebGPUSim {
  const module = device.createShaderModule({ code: simSource });
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const pipeline = (entryPoint: string) => device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint } });
  const diffuse = pipeline('diffuse'), attach = pipeline('attach'), probePipeline = pipeline('probe');

  const params = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const probeOut = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const probeRead = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  let probePending = false;
  let probe: Probe = { tip: 0, steps: 0, frozen: false };

  let cfg: SimConfig;
  let width = 0, height = 0, steps = 0, generation = 0;
  let front: GPUBuffer | undefined, back: GPUBuffer | undefined;
  let forth: GPUBindGroup, backAgain: GPUBindGroup, probeGroup: GPUBindGroup;

  const group = (src: GPUBuffer, dst: GPUBuffer) => device.createBindGroup({
    layout,
    entries: [{ binding: 0, resource: { buffer: params } }, { binding: 1, resource: { buffer: src } }, { binding: 2, resource: { buffer: dst } }],
  });

  return {
    kind: 'webgpu',
    device,
    params,
    get state() { return front!; },
    get cfg() { return cfg; },
    get steps() { return steps; },
    get probe() { return probe; },

    reset(next) {
      cfg = next;
      const [w, h] = wedgeSize(cfg.radius);
      if (w !== width || h !== height) {
        front?.destroy(); back?.destroy();
        [width, height] = [w, h];
        const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
        front = device.createBuffer({ size: w * h * 16, usage });
        back = device.createBuffer({ size: w * h * 16, usage });
        forth = group(front, back);
        backAgain = group(back, front);
        probeGroup = group(front, probeOut);
      }
      const init = new Uint32Array(w * h * 4);
      const rho = fix(cfg.rho);
      for (let y = 0; y < h; y++) for (let x = y; x + y <= cfg.radius; x++) init[(y * w + x) * 4 + 3] = rho;
      init.set([1, 0, fix(1), 0]);
      device.queue.writeBuffer(front!, 0, init);
      device.queue.writeBuffer(back!, 0, new Uint32Array(w * h * 4));
      steps = 0;
      generation++;
      probe = { tip: 0, steps: 0, frozen: false };
    },

    step(n) {
      n = Math.min(n, cfg.maxSteps - steps);
      while (n > 0) {
        const { kinetics, until } = segmentAt(cfg.schedule, steps);
        const q = quantize(kinetics);
        const run = Math.min(n, until - steps);
        const p = new Uint32Array(16);
        new Int32Array(p.buffer).set([cfg.radius, cfg.stopRadius, width]);
        p.set([cfg.seed >>> 0, q.beta, q.alpha, q.theta, q.kappa, q.mu, q.gamma, q.sigma, q.gain, q.gainSign], 3);
        device.queue.writeBuffer(params, 0, p);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        const gx = Math.ceil(width / 8), gy = Math.ceil(height / 8);
        for (let i = 0; i < run; i++) {
          pass.setPipeline(diffuse); pass.setBindGroup(0, forth); pass.dispatchWorkgroups(gx, gy);
          pass.setPipeline(attach); pass.setBindGroup(0, backAgain); pass.dispatchWorkgroups(gx, gy);
        }
        pass.end();
        device.queue.submit([encoder.finish()]);
        steps += run;
        n -= run;
      }
    },

    requestProbe() {
      if (probePending) return;
      probePending = true;
      const asked = generation;
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(probePipeline); pass.setBindGroup(0, probeGroup); pass.dispatchWorkgroups(1);
      pass.end();
      encoder.copyBufferToBuffer(probeOut, 0, probeRead, 0, 16);
      device.queue.submit([encoder.finish()]);
      probeRead.mapAsync(GPUMapMode.READ).then(() => {
        const out = new Uint32Array(probeRead.getMappedRange().slice(0));
        probeRead.unmap();
        probePending = false;
        if (asked === generation) probe = { tip: out[0], steps: out[1], frozen: out[2] === 1 };
      }, () => { probePending = false; });
    },

    async readState() {
      const size = width * height * 16;
      const read = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(front!, 0, read, 0, size);
      device.queue.submit([encoder.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const out = new Uint32Array(read.getMappedRange().slice(0));
      read.destroy();
      return out;
    },
  };
}
