import type { SimConfig } from '../model/params.ts';

/** What the simulation reports back, a few frames late. */
export interface Probe {
  /** cells of the main branch, from the centre */
  tip: number;
  /** steps done */
  steps: number;
  /** growth has reached the stop radius */
  stopped: boolean;
  /** stage of the weather the crystal is in */
  stage: number;
}

export interface Sim {
  /** Start a new crystal. */
  reset(cfg: SimConfig): void;
  /** Queue up to n steps; fewer when the step limit is near. */
  step(n: number): void;
  /** Steps queued since the last reset. */
  readonly steps: number;
  /** Ask for a fresh probe; the answer arrives in `probe` some frames later. */
  requestProbe(): void;
  readonly probe: Probe;
  /** The wedge as rows of (a, b, c, d), for tests. */
  readState(): Promise<Uint32Array>;
}

export type Rgb = [number, number, number];

/** The backdrop at its edge and behind the crystal, and the two coloured lights. */
export interface Palette { deep: Rgb; sky: Rgb; cold: Rgb; warm: Rgb }

/** How to draw one frame. Pixels are those of the canvas, y down. */
export interface View {
  /** centre of the crystal */
  cx: number;
  cy: number;
  /** pixels from the centre to the edge of the mapped square */
  scale: number;
  /** cells from the centre to the edge of the mapped square */
  cells: number;
  /** rotation of the crystal, radians */
  rotation: number;
  /** seconds, for the glints and the drifting specks */
  time: number;
  /** show ice attached up to this step (Infinity: all of it) */
  reveal: number;
  /** ice younger than this many steps glows */
  fresh: number;
  /** how much of the vapour to show, 0 to 1 */
  mist: number;
  /** how strongly a waiting seed calls for a tap, 0 to 1 */
  call: number;
  /** direction the cold light comes from, radians; the warm light is opposite */
  light: number;
  palette: Palette;
}

export interface Backend extends Sim {
  readonly kind: 'webgpu' | 'webgl2';
  /** Draw the crystal to the canvas at its current size. */
  render(view: View): void;
  /** Settles if the graphics device goes away (WebGPU; WebGL2 has its own event on the canvas). */
  readonly lost?: Promise<unknown>;
}
