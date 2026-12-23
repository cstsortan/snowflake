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

export interface Backend {
  readonly kind: 'webgpu' | 'webgl2';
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

export type BackendKind = Backend['kind'];
