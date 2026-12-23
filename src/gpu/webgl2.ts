// WebGL2 path: the state lives in two RGBA32UI textures and a step is two draws.
// Integer textures are core WebGL2, so this runs wherever WebGL2 does.

import { fix } from '../model/fixed.ts';
import { wedgeSize } from '../model/lattice.ts';
import { FLAG_STAGE, FLAG_STOPPED, packStages, type SimConfig } from '../model/params.ts';
import type { Backend, Probe, Sim, View } from './backend.ts';
import compositeSource from './glsl/composite.frag.glsl?raw';
import unfoldSource from './glsl/unfold.frag.glsl?raw';
import vertexSource from './glsl/fullscreen.vert.glsl?raw';
import simSource from './glsl/sim.frag.glsl?raw';

type GL = WebGL2RenderingContext;

export function compile(gl: GL, fragment: string, defines = ''): WebGLProgram {
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, `#version 300 es\n${defines}\n${fragment}`]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader failed');
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link failed');
  return program;
}

/** Uniform setters by name, looked up once. */
export function uniforms(gl: GL, program: WebGLProgram) {
  const at = new Map<string, WebGLUniformLocation | null>();
  const loc = (name: string) => {
    if (!at.has(name)) at.set(name, gl.getUniformLocation(program, name));
    return at.get(name)!;
  };
  return {
    i: (name: string, v: number) => gl.uniform1i(loc(name), v),
    u: (name: string, v: number) => gl.uniform1ui(loc(name), v),
    iv: (name: string, v: Int32Array) => gl.uniform1iv(loc(name), v),
    uv4: (name: string, v: Uint32Array) => gl.uniform4uiv(loc(name), v),
    f: (name: string, ...v: number[]) => {
      if (v.length === 1) gl.uniform1f(loc(name), v[0]);
      else if (v.length === 2) gl.uniform2f(loc(name), v[0], v[1]);
      else if (v.length === 3) gl.uniform3f(loc(name), v[0], v[1], v[2]);
      else gl.uniform4f(loc(name), v[0], v[1], v[2], v[3]);
    },
  };
}

export interface WebGL2Sim extends Sim {
  readonly gl: GL;
  /** The texture that holds the current state. */
  readonly state: WebGLTexture;
  readonly cfg: SimConfig;
}

export function createWebGL2Sim(gl: GL): WebGL2Sim {
  const diffuse = compile(gl, simSource, '#define DIFFUSE');
  const attach = compile(gl, simSource, '#define ATTACH');
  const probeProgram = compile(gl, simSource, '#define PROBE');
  const uDiffuse = uniforms(gl, diffuse), uAttach = uniforms(gl, attach), uProbe = uniforms(gl, probeProgram);
  gl.bindVertexArray(gl.createVertexArray());

  const target = (width: number, height: number) => {
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, width, height);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, framebuffer };
  };

  let cfg: SimConfig;
  let width = 0, height = 0;
  let front: ReturnType<typeof target>, back: ReturnType<typeof target>;
  const probeTarget = target(1, 1);
  const probeBuffer = gl.createBuffer()!;
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, probeBuffer);
  gl.bufferData(gl.PIXEL_PACK_BUFFER, 16, gl.STREAM_READ);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  let probeSync: WebGLSync | null = null;
  const noProbe: Probe = { tip: 0, steps: 0, stopped: false, stage: 0 };
  let probe = noProbe;
  let steps = 0;

  const draw = (program: WebGLProgram, from: WebGLTexture, to: WebGLFramebuffer, w: number, h: number) => {
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to);
    gl.viewport(0, 0, w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, from);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  /** Collect an earlier probe if the GPU has finished it. */
  const collectProbe = () => {
    if (!probeSync) return;
    const status = gl.clientWaitSync(probeSync, 0, 0);
    if (status === gl.TIMEOUT_EXPIRED) return;
    gl.deleteSync(probeSync);
    probeSync = null;
    if (status === gl.WAIT_FAILED) return;
    const out = new Uint32Array(4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, probeBuffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    probe = { tip: out[0], steps: out[1], stopped: (out[2] & FLAG_STOPPED) !== 0, stage: out[2] & FLAG_STAGE };
  };

  return {
    gl,
    get state() { return front.texture; },
    get cfg() { return cfg; },
    get steps() { return steps; },
    get probe() { collectProbe(); return probe; },

    reset(next) {
      cfg = next;
      const [w, h] = wedgeSize(cfg.radius);
      if (w !== width || h !== height) {
        if (front) for (const t of [front, back]) { gl.deleteTexture(t.texture); gl.deleteFramebuffer(t.framebuffer); }
        [width, height] = [w, h];
        front = target(w, h);
        back = target(w, h);
      }
      const init = new Uint32Array(w * h * 4);
      const rho = fix(cfg.rho);
      for (let y = 0; y < h; y++) for (let x = y; x + y <= cfg.radius; x++) init[(y * w + x) * 4 + 3] = rho;
      init.set([1, 0, fix(1), 0]);
      gl.bindTexture(gl.TEXTURE_2D, front.texture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA_INTEGER, gl.UNSIGNED_INT, init);
      const { words, at } = packStages(cfg);
      for (const [program, u] of [[diffuse, uDiffuse], [attach, uAttach], [probeProgram, uProbe]] as const) {
        gl.useProgram(program);
        u.i('uRadius', cfg.radius); u.i('uStop', cfg.stopRadius); u.iv('uAt', at); u.uv4('uStage', words); u.u('uSeed', cfg.seed >>> 0);
      }
      steps = 0;
      probe = noProbe;
      if (probeSync) { gl.deleteSync(probeSync); probeSync = null; }
    },

    step(n) {
      n = Math.min(n, cfg.maxSteps - steps);
      gl.disable(gl.BLEND);
      for (let i = 0; i < n; i++) {
        draw(diffuse, front.texture, back.framebuffer, width, height);
        draw(attach, back.texture, front.framebuffer, width, height);
      }
      steps += Math.max(n, 0);
    },

    requestProbe() {
      collectProbe();
      if (probeSync) return;
      draw(probeProgram, front.texture, probeTarget.framebuffer, 1, 1);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, probeBuffer);
      gl.readPixels(0, 0, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      probeSync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
    },

    async readState() {
      const out = new Uint32Array(width * height * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, front.framebuffer);
      gl.readPixels(0, 0, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_INT, out);
      return out;
    },
  };
}

/** The whole WebGL2 path: the simulation, the map of the crystal, and the picture. */
export function createWebGL2(canvas: HTMLCanvasElement, mapSize = 1024): Backend | null {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  const sim = createWebGL2Sim(gl);
  const unfold = compile(gl, unfoldSource), composite = compile(gl, compositeSource);
  const uUnfold = uniforms(gl, unfold), uComposite = uniforms(gl, composite);

  const texture = (levels: number, minFilter: number) => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, mapSize, mapSize);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    return t;
  };
  const levels = Math.log2(mapSize) + 1;
  const surface = texture(levels, gl.LINEAR_MIPMAP_LINEAR), field = texture(levels, gl.LINEAR_MIPMAP_LINEAR);
  const map = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, map);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, surface, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, field, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

  let generation = 0, mapped = '';

  return {
    kind: 'webgl2',
    get steps() { return sim.steps; },
    get probe() { return sim.probe; },
    reset(cfg) { sim.reset(cfg); generation++; },
    step: (n) => sim.step(n),
    requestProbe: () => sim.requestProbe(),
    readState: () => sim.readState(),

    render(view: View) {
      const reveal = Math.min(view.reveal, 0xfffffff0);
      const key = [generation, sim.steps, reveal, view.cells, view.fresh].join();
      gl.disable(gl.BLEND);
      gl.activeTexture(gl.TEXTURE0);
      if (key !== mapped) {
        mapped = key;
        gl.useProgram(unfold);
        uUnfold.i('uRadius', sim.cfg.radius); uUnfold.f('uSize', mapSize); uUnfold.f('uCells', view.cells);
        uUnfold.u('uReveal', reveal); uUnfold.f('uFresh', Math.max(view.fresh, 1)); uUnfold.f('uRho', fix(sim.cfg.rho));
        gl.bindFramebuffer(gl.FRAMEBUFFER, map);
        gl.viewport(0, 0, mapSize, mapSize);
        gl.bindTexture(gl.TEXTURE_2D, sim.state);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        for (const t of [surface, field]) { gl.bindTexture(gl.TEXTURE_2D, t); gl.generateMipmap(gl.TEXTURE_2D); }
      }
      gl.useProgram(composite);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.bindTexture(gl.TEXTURE_2D, surface);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, field);
      gl.activeTexture(gl.TEXTURE0);
      const u = uComposite, { palette } = view;
      u.i('uSurface', 0); u.i('uField', 1);
      u.f('uRes', canvas.width, canvas.height); u.f('uCentre', view.cx, canvas.height - view.cy);
      u.f('uScale', view.scale); u.f('uCells', view.cells); u.f('uRot', view.rotation); u.f('uTime', view.time); u.f('uMist', view.mist); u.f('uCall', view.call);
      u.f('uDeep', ...palette.deep); u.f('uSky', ...palette.sky); u.f('uCold', ...palette.cold); u.f('uWarm', ...palette.warm);
      u.f('uLight', Math.cos(view.light), Math.sin(view.light));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
