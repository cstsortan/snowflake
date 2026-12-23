import { createEngine, type EngineState } from './engine.ts';
import { createBackend } from './gpu/index.ts';
import { paletteFor } from './look.ts';
import { wedgeSize } from './model/lattice.ts';
import { BOX_RADIUS, TEMP_MAX, bornLine, configFor, decode, encode, flakeName, humidWord, randomSeed, randomWeather, windWord, type Weather } from './model/weather.ts';
import { CLIP, CLIP_SECONDS, PICTURE, clipType, deliver, fontsReady, linkFor, paintCard, recordClip, sizeLine, type Shape } from './share.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const track = (name: string, data?: Record<string, string | number>) => (window as { umami?: { track(n: string, d?: object): void } }).umami?.track(name, data);
const query = new URLSearchParams(location.search);
// A phone or a tablet has a share sheet worth using; on a desk, a file and a copied link serve better.
const touch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
const canShare = touch && typeof navigator.share === 'function';
const count = (n: number) => n.toLocaleString('en-GB');

const sky = $<HTMLCanvasElement>('sky');
// Two device pixels per CSS pixel is plenty for ice and keeps phones cool; ?dpr=3 asks for more.
const dpr = Math.min(devicePixelRatio || 1, Number(query.get('dpr')) || 2);
const backend = await createBackend(sky, Math.min(innerWidth, innerHeight) * dpr >= 1300 ? 2048 : 1024, query.get('gpu'));
if (!backend) {
  $('unsupported').hidden = false;
  document.querySelector<HTMLElement>('.weather')!.hidden = true;     // the title and How it works stay
  throw new Error('no WebGPU and no WebGL2');
}

// A lost graphics context (a phone does this to tabs in the background) takes the crystal with it.
// The address always names the flake on screen, so loading the page again grows it back.
// Shortcut: reload instead of rebuilding the GPU state. Rebuild in place if reloads ever show up as a complaint.
let lost = false;
const recover = () => {
  if (!lost || document.hidden || Date.now() - Number(sessionStorage.getItem('recovered') ?? 0) < 20_000) return;
  sessionStorage.setItem('recovered', String(Date.now()));
  location.reload();
};
sky.addEventListener('webglcontextlost', () => { lost = true; recover(); });
backend.lost?.then(() => { lost = true; recover(); });
document.addEventListener('visibilitychange', recover);

// The flake on screen

const shared = decode(query.get('f') ?? '');
let weather: Weather = shared ?? { temp: -15, humid: 15, wind: 2, seed: randomSeed() };

const nameEl = $('name'), bornEl = $('born'), sizeEl = $('size'), statusEl = $('status');
const shareButton = $<HTMLButtonElement>('share');
const controls = { cold: $<HTMLInputElement>('cold'), humid: $<HTMLInputElement>('humid'), windy: $<HTMLInputElement>('windy') };

function onChange(state: EngineState) {
  shareButton.disabled = state.phase !== 'done';
  if (state.phase === 'idle') return;
  const text = state.phase === 'growing'
    ? (state.tip > 3 ? `${sizeLine(state.tip).replace(' across', '')} and growing` : 'A seed of ice')
    : `${sizeLine(state.tip)}, grown in ${count(state.steps)} steps`;
  if (sizeEl.textContent !== text) sizeEl.textContent = text;
  if (state.phase === 'done') {
    statusEl.textContent = `${flakeName(weather)} has grown, ${sizeLine(state.tip)}.`;
    track('flake-grown', { temp: weather.temp, humid: weather.humid, wind: weather.wind, seconds: Math.round(state.seconds), gpu: backend!.kind });
  }
}

const engine = createEngine(backend, {
  onChange,
  growSeconds: Number(query.get('s')) || undefined,
  still: matchMedia('(prefers-reduced-motion: reduce)').matches,
});

function showControls() {
  controls.cold.value = String(TEMP_MAX - weather.temp);
  controls.humid.value = String(weather.humid);
  controls.windy.value = String(weather.wind);
  const words = { cold: `\u2212${Math.abs(weather.temp)} \u00b0C`, humid: humidWord(weather.humid), windy: windWord(weather.wind) };
  for (const key of ['cold', 'humid', 'windy'] as const) {
    $(`${key}-out`).textContent = words[key];
    controls[key].setAttribute('aria-valuetext', words[key]);
  }
}

function grow(start = true) {
  engine.grow(configFor(weather), paletteFor(weather), start);
  showControls();
  if (!start) return;
  nameEl.textContent = flakeName(weather);
  bornEl.textContent = bornLine(weather);
  statusEl.textContent = `${flakeName(weather)} is growing.`;
  document.title = `${flakeName(weather)}: Snowflake grower`;
  query.set('f', encode(weather));
  history.replaceState(null, '', `?${query}`);
}

const readControls = () => { weather = { ...weather, temp: TEMP_MAX - Number(controls.cold.value), humid: Number(controls.humid.value), wind: Number(controls.windy.value) }; };
for (const [key, input] of Object.entries(controls)) {
  input.addEventListener('input', () => { readControls(); showControls(); });
  // Same seed, new weather: what changes on screen is the weather's doing.
  input.addEventListener('change', () => { readControls(); grow(); track('weather-changed', { control: key }); });
}
$('surprise').addEventListener('click', () => { weather = randomWeather(); grow(); track('weather-changed', { control: 'surprise' }); });
$('grow').addEventListener('click', () => {
  if (engine.state.phase !== 'idle') weather = { ...weather, seed: randomSeed() };
  grow();
});

// The sky: a tap starts the first flake, a drag turns the crystal.

const labelEl = document.querySelector<HTMLElement>('.label')!, weatherEl = document.querySelector<HTMLElement>('.weather')!;
let centre = { x: 0, y: 0 };
function fit() {
  sky.width = Math.round(innerWidth * dpr);
  sky.height = Math.round(innerHeight * dpr);
  const panel = weatherEl.getBoundingClientRect(), label = labelEl.getBoundingClientRect();
  const beside = panel.left > 40;                              // the weather stands on the right
  const right = beside ? panel.left + 30 : innerWidth;
  const top = beside ? (label.left < panel.left ? label.bottom * 0.4 : 0) : label.bottom - 4;
  const bottom = beside ? innerHeight : panel.top + 30;
  centre = { x: right / 2, y: (top + bottom) / 2 };
  const reach = Math.max(70, Math.min(right / 2 - 8, (bottom - top) / 2 - (beside ? 16 : 4)));
  engine.place(centre.x * dpr, centre.y * dpr, reach * dpr);
}
addEventListener('resize', fit);
document.fonts.ready.then(fit);

let drag: { angle: number; time: number; speed: number; moved: number; x: number; y: number } | null = null;
const angleOf = (e: PointerEvent) => Math.atan2(e.clientY - centre.y, e.clientX - centre.x);
sky.addEventListener('pointerdown', (e) => {
  drag = { angle: angleOf(e), time: e.timeStamp, speed: 0, moved: 0, x: e.clientX, y: e.clientY };
  sky.setPointerCapture(e.pointerId);
});
sky.addEventListener('pointermove', (e) => {
  if (!drag) return;
  drag.moved = Math.max(drag.moved, Math.hypot(e.clientX - drag.x, e.clientY - drag.y));
  if (drag.moved < 8) return;
  const angle = angleOf(e);
  const turned = Math.atan2(Math.sin(angle - drag.angle), Math.cos(angle - drag.angle));
  const dt = Math.max((e.timeStamp - drag.time) / 1000, 0.004);
  drag.speed += (-turned / dt - drag.speed) * 0.4;
  engine.spin(-turned, 0);
  drag.angle = angle;
  drag.time = e.timeStamp;
});
sky.addEventListener('pointerup', (e) => {
  if (!drag) return;
  if (drag.moved < 8) { if (engine.state.phase === 'idle') grow(); }
  else engine.spin(0, e.timeStamp - drag.time < 80 ? Math.max(-5, Math.min(5, drag.speed)) : 0);
  drag = null;
});
sky.addEventListener('pointercancel', () => { drag = null; });

// Sheets

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', (e) => { if (e.target === dialog || (e.target as HTMLElement).closest('[data-close]')) dialog.close(); });
}
$('how').addEventListener('click', () => {
  const [w, h] = wedgeSize(BOX_RADIUS), cells = 3 * BOX_RADIUS * (BOX_RADIUS + 1) + 1, state = engine.state;
  $('how-live').textContent = `Your device does this with ${backend.kind === 'webgpu' ? 'WebGPU' : 'WebGL 2'}: a ${w} by ${h} grid stands for a hexagon of ${count(cells)} cells.`
    + (state.phase === 'done' ? ` ${flakeName(weather)} took ${count(state.steps)} steps and ${state.seconds.toFixed(1)} seconds.` : '');
  $<HTMLDialogElement>('how-sheet').showModal();
});

const sheet = $<HTMLDialogElement>('share-sheet'), card = $<HTMLCanvasElement>('card'), note = $('share-note');
const imageButton = $<HTMLButtonElement>('share-image'), clipButton = $<HTMLButtonElement>('share-clip'), linkButton = $<HTMLButtonElement>('share-link');
const shapes = [...sheet.querySelectorAll<HTMLInputElement>('input[name=shape]')];
const shape = () => shapes.find((s) => s.checked)!.value as Shape;
const canShareFiles = canShare && !!navigator.canShare?.({ files: [new File([''], 'flake.jpg', { type: 'image/jpeg' })] });
const verb = canShareFiles ? 'Share' : 'Save';
const type = clipType();
let picture: Promise<File> | null = null, clip: File | null = null, recording = false;

/** Borrow the sky canvas at another size, then give it back. */
function withSky<T>(work: () => T): T {
  const keep = [sky.width, sky.height];
  try { return work(); } finally { [sky.width, sky.height] = keep; }
}

async function prepare() {
  clip = null;
  imageButton.textContent = `${verb} picture`;
  clipButton.textContent = 'Record clip';
  clipButton.hidden = !type;
  linkButton.textContent = canShare ? 'Share link' : 'Copy link';
  note.textContent = '';
  await fontsReady();
  [card.width, card.height] = PICTURE[shape()];
  withSky(() => paintCard(card, sky, engine, weather));
  const name = `flake-${encode(weather)}-${shape()}.jpg`;
  picture = new Promise((resolve) => card.toBlob((blob) => resolve(new File([blob!], name, { type: 'image/jpeg' })), 'image/jpeg', 0.92));
}

shareButton.addEventListener('click', () => { sheet.showModal(); prepare(); });
for (const s of shapes) s.addEventListener('change', prepare);

async function send(file: File, event: string) {
  const how = await deliver(file, canShareFiles);
  if (how === 'cancelled') return;
  note.textContent = how === 'saved' ? `Saved as ${file.name}.` : '';
  track(event, { shape: shape(), how });
}

imageButton.addEventListener('click', async () => { if (picture && !recording) send(await picture, 'share-image'); });

clipButton.addEventListener('click', async () => {
  if (recording) return;
  if (clip) return send(clip, 'share-clip');
  recording = true;
  for (const el of [imageButton, linkButton, ...shapes]) el.disabled = true;
  engine.pause(true);
  sky.style.visibility = 'hidden';
  [card.width, card.height] = CLIP[shape()];
  let blob: Blob | null = null;
  try {
    blob = await recordClip(card, type!, (shown) => paintCard(card, sky, engine, weather, shown),
      (left) => { clipButton.textContent = `Recording, ${left} s`; }, () => !sheet.open);
  } catch { /* told below */ }
  sky.style.visibility = '';
  fit();                                   // the sky canvas was borrowed at the clip's size
  engine.pause(false);
  recording = false;
  for (const el of [imageButton, linkButton, ...shapes]) el.disabled = false;
  if (!sheet.open) return;
  if (!blob || blob.size < 10_000) {
    clipButton.hidden = true;
    note.textContent = 'This browser could not record the clip. The picture and the link still work.';
    return;
  }
  const mp4 = blob.type.includes('mp4');
  clip = new File([blob], `flake-${encode(weather)}.${mp4 ? 'mp4' : 'webm'}`, { type: blob.type });
  clipButton.textContent = `${verb} clip`;
  note.textContent = `Clip ready: ${Math.round(CLIP_SECONDS)} seconds of ${flakeName(weather)} growing.`;
});

linkButton.addEventListener('click', async () => {
  const url = linkFor(weather);
  if (canShare) {
    try {
      await navigator.share({ title: flakeName(weather), text: `${flakeName(weather)}, ${bornLine(weather)}. Watch it grow, then grow yours.`, url });
      track('share-link', { how: 'shared' });
    } catch { /* closed without sharing */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    note.textContent = 'Link copied. Whoever opens it watches this flake grow, then grows their own.';
  } catch {
    note.textContent = url;
  }
  track('share-link', { how: 'copied' });
});

// Start: a shared flake grows at once, otherwise a seed waits for a tap.

fit();
if (shared) {
  grow();
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (!navigation || navigation.type === 'navigate') track('opened-shared-link', { flake: encode(weather) });   // not a reload, not the back button
} else {
  grow(false);
  bornEl.textContent = `${touch ? 'Tap' : 'Click'} the sky to grow a snow crystal.`;
  sizeEl.textContent = 'Pick the weather first, or let it surprise you.';
}

Object.assign(window, { snowflake: { engine, kind: backend.kind } });
