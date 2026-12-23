// WebGPU path: the state lives in two storage buffers and a step is two compute dispatches,
// so hundreds of steps fit in one frame.

import { fix } from '../model/fixed.ts';
import { wedgeSize } from '../model/lattice.ts';
import { FLAG_STAGE, FLAG_STOPPED, packStages, type SimConfig } from '../model/params.ts';
import type { Backend, Probe, Sim } from './backend.ts';
import pictureSource from './wgsl/picture.wgsl?raw';
import simSource from './wgsl/sim.wgsl?raw';

export interface WebGPUSim extends Sim {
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

  const params = device.createBuffer({ size: 224, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const probeOut = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const probeRead = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  let probePending = false;
  const noProbe: Probe = { tip: 0, steps: 0, stopped: false, stage: 0 };
  let probe = noProbe;

  let cfg: SimConfig;
  let width = 0, height = 0, steps = 0, generation = 0;
  let front: GPUBuffer | undefined, back: GPUBuffer | undefined;
  let forth: GPUBindGroup, backAgain: GPUBindGroup, probeGroup: GPUBindGroup;

  const group = (src: GPUBuffer, dst: GPUBuffer) => device.createBindGroup({
    layout,
    entries: [{ binding: 0, resource: { buffer: params } }, { binding: 1, resource: { buffer: src } }, { binding: 2, resource: { buffer: dst } }],
  });

  return {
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
      const { words, at } = packStages(cfg);
      const p = new Uint32Array(56);
      new Int32Array(p.buffer).set([cfg.radius, cfg.stopRadius, w]);
      p[3] = cfg.seed >>> 0;
      new Int32Array(p.buffer).set(at, 4);
      p.set(words, 8);
      device.queue.writeBuffer(params, 0, p);
      steps = 0;
      generation++;
      probe = noProbe;
    },

    step(n) {
      n = Math.min(n, cfg.maxSteps - steps);
      if (n <= 0) return;
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      const gx = Math.ceil(width / 8), gy = Math.ceil(height / 8);
      for (let i = 0; i < n; i++) {
        pass.setPipeline(diffuse); pass.setBindGroup(0, forth); pass.dispatchWorkgroups(gx, gy);
        pass.setPipeline(attach); pass.setBindGroup(0, backAgain); pass.dispatchWorkgroups(gx, gy);
      }
      pass.end();
      device.queue.submit([encoder.finish()]);
      steps += n;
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
        if (asked === generation) probe = { tip: out[0], steps: out[1], stopped: (out[2] & FLAG_STOPPED) !== 0, stage: out[2] & FLAG_STAGE };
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

/** The whole WebGPU path: the simulation, the map of the crystal, and the picture. */
export async function createWebGPU(canvas: HTMLCanvasElement, mapSize = 1024): Promise<Backend | null> {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter?.requestDevice();
  if (!device) return null;

  // Everything is built before the canvas is touched: a canvas that has given out a WebGPU
  // context cannot fall back to WebGL2.
  device.pushErrorScope('validation');
  const sim = createWebGPUSim(device);
  const module = device.createShaderModule({ code: pictureSource });
  const format = navigator.gpu.getPreferredCanvasFormat();
  const pipeline = (entryPoint: string, formats: GPUTextureFormat[]) => device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'fullscreen' },
    fragment: { module, entryPoint, targets: formats.map((f) => ({ format: f })) },
  });
  const unfold = pipeline('unfold', ['rgba8unorm', 'rgba8unorm']), shrink = pipeline('shrink', ['rgba8unorm']), composite = pipeline('composite', [format]);

  const LEVELS = 9;       // as blurred as the halo ever asks for
  const map = () => device.createTexture({
    size: [mapSize, mapSize], format: 'rgba8unorm', mipLevelCount: LEVELS,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const surface = map(), field = map();
  const level = (t: GPUTexture, i: number) => t.createView({ baseMipLevel: i, mipLevelCount: 1 });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
  const chain = [surface, field].flatMap((t) => Array.from({ length: LEVELS - 1 }, (_, i) => ({
    target: level(t, i + 1),
    group: device.createBindGroup({ layout: shrink.getBindGroupLayout(0), entries: [{ binding: 3, resource: level(t, i) }, { binding: 4, resource: sampler }] }),
  })));
  const unfoldParams = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const look = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const compositeGroup = device.createBindGroup({
    layout: composite.getBindGroupLayout(0),
    entries: [{ binding: 4, resource: sampler }, { binding: 5, resource: surface.createView() }, { binding: 6, resource: field.createView() }, { binding: 7, resource: { buffer: look } }],
  });
  const error = await device.popErrorScope();
  if (error) { device.destroy(); throw new Error(error.message); }

  const context = canvas.getContext('webgpu');
  if (!context) { device.destroy(); return null; }
  context.configure({ device, format, alphaMode: 'opaque' });

  let unfoldGroup: GPUBindGroup, unfolded: GPUBuffer | null = null;
  let generation = 0, mapped = '';
  const draw = (encoder: GPUCommandEncoder, views: GPUTextureView[], pipe: GPURenderPipeline, group: GPUBindGroup) => {
    const pass = encoder.beginRenderPass({ colorAttachments: views.map((view) => ({ view, loadOp: 'clear', storeOp: 'store' })) });
    pass.setPipeline(pipe);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
  };
  const top = [level(surface, 0), level(field, 0)];

  return {
    kind: 'webgpu',
    lost: device.lost,
    get steps() { return sim.steps; },
    get probe() { return sim.probe; },
    reset(cfg) { sim.reset(cfg); generation++; },
    step: (n) => sim.step(n),
    requestProbe: () => sim.requestProbe(),
    readState: () => sim.readState(),

    render(view) {
      const encoder = device.createCommandEncoder();
      const reveal = Math.min(view.reveal, 0xfffffff0);
      const key = [generation, sim.steps, reveal, view.cells, view.fresh].join();
      if (key !== mapped) {
        mapped = key;
        if (unfolded !== sim.state) {
          unfolded = sim.state;
          unfoldGroup = device.createBindGroup({
            layout: unfold.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: sim.params } }, { binding: 1, resource: { buffer: sim.state } }, { binding: 2, resource: { buffer: unfoldParams } }],
          });
        }
        const u = new ArrayBuffer(32);
        new Float32Array(u).set([mapSize, view.cells, Math.max(view.fresh, 1), fix(sim.cfg.rho)]);
        new Uint32Array(u)[4] = reveal;
        device.queue.writeBuffer(unfoldParams, 0, u);
        draw(encoder, top, unfold, unfoldGroup);
        for (const { target, group } of chain) draw(encoder, [target], shrink, group);
      }
      const { palette } = view;
      device.queue.writeBuffer(look, 0, new Float32Array([
        canvas.width, canvas.height, view.cx, canvas.height - view.cy,
        view.scale, view.cells, view.rotation, view.time,
        ...palette.deep, view.mist,
        ...palette.sky, mapSize,
        ...palette.cold, view.call,
        ...palette.warm, 0,
        Math.cos(view.light), Math.sin(view.light), 0, 0,
      ]));
      draw(encoder, [context.getCurrentTexture().createView()], composite, compositeGroup);
      device.queue.submit([encoder.finish()]);
    },
  };
}
