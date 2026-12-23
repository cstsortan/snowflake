// WebGL2 path: the state lives in two RGBA32UI textures and a step is two draws.
// Integer textures are core WebGL2, so this runs wherever WebGL2 does.

import { fix } from '../model/fixed.ts';
import { wedgeSize } from '../model/lattice.ts';
import { quantize, segmentAt, type SimConfig } from '../model/params.ts';
import type { Backend, Probe } from './backend.ts';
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
    f: (name: string, ...v: number[]) => {
      if (v.length === 1) gl.uniform1f(loc(name), v[0]);
      else if (v.length === 2) gl.uniform2f(loc(name), v[0], v[1]);
      else if (v.length === 3) gl.uniform3f(loc(name), v[0], v[1], v[2]);
      else gl.uniform4f(loc(name), v[0], v[1], v[2], v[3]);
    },
  };
}

export interface WebGL2Sim extends Backend {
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
  let probe: Probe = { tip: 0, steps: 0, frozen: false };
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
    probe = { tip: out[0], steps: out[1], frozen: out[2] === 1 };
  };

  return {
    kind: 'webgl2',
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
      steps = 0;
      probe = { tip: 0, steps: 0, frozen: false };
      if (probeSync) { gl.deleteSync(probeSync); probeSync = null; }
    },

    step(n) {
      n = Math.min(n, cfg.maxSteps - steps);
      gl.disable(gl.BLEND);
      while (n > 0) {
        const { kinetics, until } = segmentAt(cfg.schedule, steps);
        const q = quantize(kinetics);
        const run = Math.min(n, until - steps);
        gl.useProgram(diffuse);
        uDiffuse.i('uRadius', cfg.radius); uDiffuse.i('uStop', cfg.stopRadius); uDiffuse.u('uKappa', q.kappa);
        gl.useProgram(attach);
        uAttach.i('uRadius', cfg.radius); uAttach.i('uStop', cfg.stopRadius);
        uAttach.u('uBeta', q.beta); uAttach.u('uAlpha', q.alpha); uAttach.u('uTheta', q.theta);
        uAttach.u('uMu', q.mu); uAttach.u('uGamma', q.gamma); uAttach.u('uSigma', q.sigma);
        uAttach.u('uGain', q.gain); uAttach.u('uGainSign', q.gainSign); uAttach.u('uSeed', cfg.seed >>> 0);
        for (let i = 0; i < run; i++) {
          draw(diffuse, front.texture, back.framebuffer, width, height);
          gl.useProgram(attach);
          uAttach.u('uStep', steps + i);
          draw(attach, back.texture, front.framebuffer, width, height);
        }
        steps += run;
        n -= run;
      }
    },

    requestProbe() {
      collectProbe();
      if (probeSync) return;
      gl.useProgram(probeProgram);
      uProbe.i('uRadius', cfg.radius); uProbe.i('uStop', cfg.stopRadius);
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
