// What leaves the page: a picture, a short clip of the growth, and a link that regrows the flake.

import type { Engine } from './engine.ts';
import { CELL_MM, bornLine, encode, flakeName, type Weather } from './model/weather.ts';

export type Shape = 'story' | 'square';
export const SITE = 'snowflake.tsortanidis.app';
export const PICTURE: Record<Shape, [number, number]> = { story: [1080, 1920], square: [1080, 1080] };
export const CLIP: Record<Shape, [number, number]> = { story: [720, 1280], square: [720, 720] };
const CLIP_WAIT = 0.4, CLIP_GROW = 5, CLIP_HOLD = 1.6;
export const CLIP_SECONDS = CLIP_WAIT + CLIP_GROW + CLIP_HOLD;

export const linkFor = (w: Weather) => `${location.origin}${location.pathname}?f=${encode(w)}`;
export const sizeLine = (tip: number) => `${(2 * tip * CELL_MM).toFixed(1)} mm across`;
const today = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

const FROST = '234 246 255';
const DISPLAY = '"Sofia Sans Extra Condensed", "Sofia Sans", sans-serif', TEXT = '"Sofia Sans", system-ui, sans-serif';
export const fontsReady = () => Promise.all([document.fonts.load(`300 100px ${DISPLAY}`), document.fonts.load(`400 40px ${TEXT}`), document.fonts.load(`500 40px ${TEXT}`)]);

/**
 * Paint a card: the crystal as the GPU draws it, then its label.
 * The sky canvas is resized to the card; the caller puts it back.
 */
export function paintCard(card: HTMLCanvasElement, sky: HTMLCanvasElement, engine: Engine, w: Weather, shown = 1) {
  const ctx = card.getContext('2d')!;
  const W = card.width, H = card.height, k = W / 1080, story = H > W;
  if (sky.width !== W || sky.height !== H) { sky.width = W; sky.height = H; }
  engine.draw(engine.cardView(W / 2, H * (story ? 0.392 : 0.4), W * (story ? 0.45 : 0.345), shown));
  ctx.drawImage(sky, 0, 0);

  const line = (text: string, font: string, size: number, x: number, y: number, alpha = 1, align: CanvasTextAlign = 'left', room = 936) => {
    ctx.font = `${font.replace('$', String(size * k))}`;
    const wide = ctx.measureText(text).width;
    if (wide > room * k) ctx.font = `${font.replace('$', String(size * k * room * k / wide))}`;
    ctx.fillStyle = `rgb(${FROST} / ${alpha})`;
    ctx.textAlign = align;
    ctx.fillText(text, x * k, y * k);
  };
  const tip = engine.curve[engine.curve.length - 1][1];
  const facts = `${sizeLine(tip)}, grown on ${today()}`;
  if (story) {
    // Kept clear of the top and bottom of the frame, where story apps put their own controls.
    line(flakeName(w), `300 $px ${DISPLAY}`, 168, 72, 1404);
    line(bornLine(w), `400 $px ${TEXT}`, 45, 74, 1472, 0.92);
    line(facts, `400 $px ${TEXT}`, 45, 74, 1530, 0.7);
    line(`Grow yours at ${SITE}`, `500 $px ${TEXT}`, 36, 74, 1612, 0.7);
  } else {
    line(flakeName(w), `300 $px ${DISPLAY}`, 128, 56, 938);
    line(bornLine(w), `400 $px ${TEXT}`, 37, 58, 990, 0.92, 'left', 960);
    line(facts, `400 $px ${TEXT}`, 31, 58, 1036, 0.7, 'left', 590);
    line(SITE, `500 $px ${TEXT}`, 31, 1022, 1036, 0.7, 'right', 350);
  }
}

/** The container this browser can record a canvas into, MP4 first, or null if it cannot. */
export function clipType(): string | null {
  if (typeof MediaRecorder === 'undefined' || !('captureStream' in HTMLCanvasElement.prototype)) return null;
  const types = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  return types.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

/**
 * Record the card canvas while `paint` replays the growth on it, in real time.
 * `paint` gets the share of the growth to show; `cancelled` is asked every frame.
 */
export function recordClip(card: HTMLCanvasElement, type: string, paint: (shown: number) => void, onSecond: (left: number) => void, cancelled: () => boolean): Promise<Blob | null> {
  paint(0);
  const stream = card.captureStream(30);
  const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
  const parts: Blob[] = [];
  recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  return new Promise((resolve, reject) => {
    let stopped = false;
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      resolve(stopped ? null : new Blob(parts, { type: type.split(';')[0] }));
    };
    recorder.onerror = () => reject(new Error('recording failed'));
    recorder.start();
    const from = performance.now();
    let left = -1;
    const tick = (now: number) => {
      const t = (now - from) / 1000;
      if (cancelled()) { stopped = true; recorder.stop(); return; }
      paint(Math.min(Math.max((t - CLIP_WAIT) / CLIP_GROW, 0), 1));
      const seconds = Math.max(0, Math.ceil(CLIP_SECONDS - t));
      if (seconds !== left) onSecond(left = seconds);
      if (t < CLIP_SECONDS) requestAnimationFrame(tick);
      else recorder.stop();
    };
    requestAnimationFrame(tick);
  });
}

/** Hand a file to the phone's share sheet, or save it where there is none. */
export async function deliver(file: File, share: boolean): Promise<'shared' | 'saved' | 'cancelled'> {
  if (share && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return 'cancelled';
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  return 'saved';
}
