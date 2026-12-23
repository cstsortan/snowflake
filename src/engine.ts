// Grows a crystal at a watchable pace and keeps the camera on it.

import type { Backend, Palette, View } from './gpu/backend.ts';
import type { SimConfig } from './model/params.ts';
import { STOP_RADIUS } from './model/weather.ts';

export type Phase = 'idle' | 'growing' | 'done';

export interface EngineState {
  phase: Phase;
  /** cells of the main branch */
  tip: number;
  steps: number;
  /** seconds of growth so far, or in total once done */
  seconds: number;
  /** frames per second while growing, smoothed */
  fps: number;
  /** steps per second the device is being asked for */
  rate: number;
}

export interface Engine {
  readonly state: EngineState;
  /** (step, tip) samples of the growth, for replays */
  readonly curve: [number, number][];
  /** Put a new crystal on the glass. With `start` false it waits as a seed. */
  grow(cfg: SimConfig, palette: Palette, start?: boolean): void;
  /** Where the crystal sits on the canvas, in canvas pixels: its centre and the reach of its branches. */
  place(cx: number, cy: number, reach: number): void;
  /** Turn the crystal by an angle (from a drag) and let it coast at a speed. */
  spin(angle: number, speed: number): void;
  /** The view of the crystal for a card: upright, `shown` being the share of its growth to show. */
  cardView(cx: number, cy: number, reach: number, shown?: number): View;
  /** Draw one frame with a given view, outside the loop. */
  draw(view: View): void;
  /** Stop or restart the loop (while a clip is being recorded). */
  pause(paused: boolean): void;
}

export interface EngineOptions {
  /** called when the phase or the numbers change */
  onChange(state: EngineState): void;
  /** a crystal that reaches full size takes about this many seconds */
  growSeconds?: number;
  /** no drift and no twinkle once the crystal is grown */
  still?: boolean;
}

const MARGIN = 1.14;               // the mapped square reaches this far beyond the main branch
const UPRIGHT = Math.PI / 6;       // one branch points straight up
const SEED_CELLS = 26;             // the close-up a crystal starts from
const LIGHT = 2.2;                 // where the cold light comes from, radians

export function createEngine(backend: Backend, { onChange, growSeconds = 8, still = false }: EngineOptions): Engine {
  const state: EngineState = { phase: 'idle', tip: 0, steps: 0, seconds: 0, fps: 60, rate: 0 };
  const drift = still ? 0 : 0.03;      // radians per second of idle rotation
  let cfg: SimConfig | null = null;
  let palette: Palette = { deep: [0, 0, 0], sky: [0, 0, 0], cold: [1, 1, 1], warm: [1, 1, 1] };
  let curve: [number, number][] = [[0, 0]];
  let spot = { cx: 0, cy: 0, reach: 100 };
  let cells = SEED_CELLS, rotation = UPRIGHT, spinSpeed = drift, mist = 0, call = 0, glow = Infinity, clock = 0;
  let last = 0, started = 0, carry = 0, paused = false;
  const recent: number[] = [];         // the last frame times
  let beat = 1 / 60;                   // the display's own frame time: a phone saving power shows 30 a second
  let load = 1;                        // recent frame time over that beat
  // pacing
  let speed = 0;                       // cells per step, smoothed
  let seen: [number, number] = [0, 0]; // the probe the speed was last measured from
  let limit = backend.kind === 'webgpu' ? 12000 : 4000;   // steps per second this device seems to manage
  const hardLimit = backend.kind === 'webgpu' ? 24000 : 9000;

  const finalCells = (tip: number) => Math.max(tip, 24) * MARGIN;
  const growingCells = (tip: number) => STOP_RADIUS * MARGIN * (0.3 + 0.7 * Math.pow(Math.min(tip / STOP_RADIUS, 1), 0.85));
  const fresh = () => Math.max(60, state.rate * 0.35);

  function frame(now: number) {
    requestAnimationFrame(frame);
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (paused || !cfg) return;
    // A late frame is one that takes longer than this display's good ones; the quicker quarter of
    // recent frames says how long those are, whatever the refresh rate. Only frames that carry
    // little or no simulation count (a session's first dozen, and those between flakes):
    // under load every frame is slow, and a slow chip would pass for a slow display.
    if (state.phase !== 'growing' || recent.length < 12) {
      recent.push(dt);
      if (recent.length > 40) recent.shift();
      beat = Math.max([...recent].sort((x, y) => x - y)[recent.length >> 2], 1 / 240);
    }

    if (state.phase === 'growing') {
      const probe = backend.probe;
      state.tip = probe.tip;
      state.steps = probe.steps;
      state.seconds = (now - started) / 1000;
      state.fps += (1 / Math.max(dt, 0.001) - state.fps) * 0.08;
      if (probe.steps - seen[1] >= 150) {
        const v = (probe.tip - seen[0]) / (probe.steps - seen[1]);
        speed = speed ? speed + (v - speed) * 0.25 : v;
        seen = [probe.tip, probe.steps];
        curve.push([probe.steps, probe.tip]);
      }
      // The device sets the ceiling: back off when frames come late, creep up when they do not.
      load += (dt / beat - load) * 0.1;
      if (load > 1.35) limit = Math.max(600, limit * 0.97);
      else if (load < 1.15) limit = Math.min(hardLimit, limit * 1.03);
      // The clock sets the pace: the main branch should reach full length in growSeconds,
      // whether this crystal grows fast or slowly. Steer towards where the tip should be shortly.
      const even = STOP_RADIUS / growSeconds;                  // cells per second
      const due = STOP_RADIUS * Math.min((state.seconds + 0.4) / growSeconds, 1);
      const wanted = speed > 0 ? Math.max((due - probe.tip) / 0.4, 0.3 * even) / speed : 1500;
      state.rate = Math.min(wanted, limit);
      carry += state.rate * dt;
      const n = Math.floor(carry);
      carry -= n;
      backend.step(n);
      backend.requestProbe();
      glow = backend.steps;
      if (probe.stopped || probe.steps >= cfg.maxSteps) {
        state.phase = 'done';
        glow = probe.steps;
        curve.push([probe.steps, probe.tip]);
      }
      onChange(state);
    } else if (glow !== Infinity) {
      // The last ice to freeze cools down.
      glow += state.rate * dt;
      if (glow > state.steps + fresh()) glow = Infinity;
    }

    const target = state.phase === 'done' ? finalCells(state.tip) : state.phase === 'idle' ? SEED_CELLS : growingCells(state.tip);
    cells += (target - cells) * Math.min(1, dt * (state.phase === 'done' ? 1.6 : 2.5));
    if (Math.abs(target - cells) < 0.02) cells = target;
    mist += ((state.phase === 'done' ? 0 : 1) - mist) * Math.min(1, dt * 1.2);
    call += ((state.phase === 'idle' ? 1 : 0) - call) * Math.min(1, dt * 4);
    if (call < 0.01) call = 0;
    spinSpeed += (drift - spinSpeed) * Math.min(1, dt * 0.8);
    rotation += spinSpeed * dt;
    if (!still || state.phase === 'growing') clock += dt;
    backend.render({
      cx: spot.cx, cy: spot.cy, scale: spot.reach * MARGIN, cells, rotation, time: clock,
      reveal: glow, fresh: fresh(), mist, call, light: LIGHT, palette,
    });
  }
  requestAnimationFrame((now) => { last = now; requestAnimationFrame(frame); });

  return {
    state,
    get curve() { return curve; },
    grow(next, colours, start = true) {
      cfg = next;
      palette = colours;
      backend.reset(cfg);
      Object.assign(state, { phase: start ? 'growing' : 'idle', tip: 0, steps: 0, seconds: 0, rate: 0 });
      curve = [[0, 0]];
      speed = 0; seen = [0, 0]; carry = 0; glow = Infinity; load = 1;
      cells = SEED_CELLS;
      started = performance.now();
      onChange(state);
    },
    place(cx, cy, reach) { spot = { cx, cy, reach }; },
    spin(angle, s) { rotation += angle; spinSpeed = s; },
    cardView(cx, cy, reach, shown = 1) {
      const total = curve[curve.length - 1];
      // Replay by the length of the main branch, so the crystal spreads evenly over the clip.
      let reveal = Infinity, tip = total[1];
      if (shown < 1) {
        tip = total[1] * shown;
        let i = 1;
        while (i < curve.length - 1 && curve[i][1] < tip) i++;
        const [s0, t0] = curve[i - 1], [s1, t1] = curve[i];
        reveal = Math.round(s0 + (s1 - s0) * (t1 > t0 ? (tip - t0) / (t1 - t0) : 1));
      }
      const grown = Math.pow(Math.min(tip / Math.max(total[1], 1), 1), 0.85);
      return {
        cx, cy, scale: reach * MARGIN, cells: finalCells(total[1]) * (0.4 + 0.6 * grown), rotation: UPRIGHT, time: 3 + shown * 5,
        reveal, fresh: shown < 1 ? total[0] * 0.04 : 1, mist: 0, call: 0, light: LIGHT, palette,
      };
    },
    draw: (v) => backend.render(v),
    pause(p) { paused = p; last = performance.now(); },
  };
}
