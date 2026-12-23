// Walks through every screen of the built app at phone sizes in real WebKit, and at desktop size
// in Chromium. On each screen: nothing overflows, every control is big enough to tap, no text is
// tiny. The pictures and clips that leave the app are saved and measured. A screenshot is kept of
// every screen.
//
//   npm run build && npm run check:mobile [-- <output folder>]

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, devices, webkit } from 'playwright';
import { preview } from 'vite';

const out = resolve(process.argv[2] ?? 'mobile-check-out');
mkdirSync(out, { recursive: true });

const phone = (width, height) => ({ ...devices['iPhone 14'], viewport: { width, height }, screen: { width, height } });
const PROFILES = [
  { name: 'iphone-14', engine: webkit, context: devices['iPhone 14'], extras: true },
  { name: 'iphone-14-webgl2', engine: webkit, context: devices['iPhone 14'], query: 'gpu=webgl2' },
  { name: '360x780', engine: webkit, context: phone(360, 780) },
  { name: '430x932', engine: webkit, context: phone(430, 932) },
  { name: 'landscape-844x390', engine: webkit, context: phone(844, 390) },
  {
    name: 'desktop-1440', engine: chromium, context: { viewport: { width: 1440, height: 900 } }, extras: true,
    launch: { channel: 'chromium', args: ['--enable-unsafe-webgpu', '--enable-gpu', '--use-angle=metal'] },
  },
];
const only = process.env.ONLY?.split(',');

/** Runs in the page: what is wrong with the screen as it stands. */
function audit() {
  const problems = [];
  const vw = innerWidth, vh = innerHeight;
  const dialog = document.querySelector('dialog[open]');
  const name = (el) => `<${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}> "${(el.textContent ?? '').trim().slice(0, 24)}"`;
  if (document.documentElement.scrollWidth > vw) problems.push(`the page is ${document.documentElement.scrollWidth}px wide in a ${vw}px window`);
  if (document.documentElement.scrollHeight > vh) problems.push(`the page is ${document.documentElement.scrollHeight}px tall in a ${vh}px window`);
  if (dialog) {
    const r = dialog.getBoundingClientRect();
    if (dialog.scrollWidth > dialog.clientWidth + 1) problems.push('the sheet scrolls sideways');
    if (r.left < -0.5 || r.right > vw + 0.5 || r.top < -0.5 || r.bottom > vh + 0.5) problems.push('the sheet reaches outside the window');
  }
  for (const el of (dialog ?? document.body).querySelectorAll('*')) {
    const style = getComputedStyle(el), r = el.getBoundingClientRect();
    if (style.visibility === 'hidden' || style.display === 'none' || !r.width || !r.height) continue;
    if (el.id === 'sky' || el.closest('.visually-hidden, [hidden], noscript') || (!dialog && el.closest('dialog'))) continue;
    if (r.left < -0.5 || r.right > vw + 0.5) problems.push(`${name(el)} sticks out sideways (${Math.round(r.left)} to ${Math.round(r.right)})`);
    if (!dialog && (r.top < -0.5 || r.bottom > vh + 0.5)) problems.push(`${name(el)} sticks out of the window (${Math.round(r.top)} to ${Math.round(r.bottom)})`);
    if (el.matches('button, output, label, .name, h2, .shape span') && el.scrollWidth > el.clientWidth + 1) problems.push(`${name(el)} does not fit its box`);
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (ownText && parseFloat(style.fontSize) < 15) problems.push(`${name(el)} is set in ${style.fontSize}`);
    if (el.matches('button, input, .shape label') && (r.width < 44 || r.height < 44)) problems.push(`${name(el)} is ${Math.round(r.width)} by ${Math.round(r.height)}, too small to tap`);
  }
  if (!dialog && !document.querySelector('.weather').hidden) {
    // The label and the weather must not run into each other, nor the name into its button.
    const box = (s) => document.querySelector(s).getBoundingClientRect();
    const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    for (const [a, b] of [['#name', '#how'], ['#born', '.dial'], ['#size', '.dial'], ['#name', '.dial']]) {
      if (box(a).width && hit(box(a), box(b))) problems.push(`${a} runs into ${b}`);
    }
  }
  return problems;
}

/** Runs in the page: is the card a picture of a flake with its label, and not a blank? */
function cardLooksRight() {
  const card = document.getElementById('card'), ctx = card.getContext('2d');
  const share = (x, y, w, h, level) => {
    const d = ctx.getImageData(Math.round(x * card.width), Math.round(y * card.height), Math.round(w * card.width), Math.round(h * card.height)).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > level * 3) n++;
    return n / (d.length / 4);
  };
  const story = card.height > card.width;
  // How wide the ice is: the share of pixel columns, above the type, that have bright pixels in them.
  const rows = Math.round((story ? 0.66 : 0.78) * card.height), d = ctx.getImageData(0, 0, card.width, rows).data;
  let columns = 0;
  for (let x = 0; x < card.width; x += 4) {
    let n = 0;
    for (let y = 0; y < rows; y += 4) { const i = 4 * (y * card.width + x); if (d[i] + d[i + 1] + d[i + 2] > 360) n++; }
    if (n >= 3) columns++;
  }
  return {
    span: columns / (card.width / 4),
    size: `${card.width}x${card.height}`,
    flake: share(0.2, story ? 0.25 : 0.15, 0.6, story ? 0.3 : 0.5, 120),      // bright ice in the middle
    label: share(0.05, story ? 0.68 : 0.8, 0.9, story ? 0.12 : 0.17, 200),     // near-white type below it
    corner: share(0, 0, 0.08, 0.05, 120),                                       // night in the corner
  };
}

/** Width and height of a JPEG, from its frame header. */
function jpegSize(bytes) {
  for (let i = 2; i < bytes.length - 8;) {
    if (bytes[i] !== 0xff) throw new Error('not a JPEG');
    const marker = bytes[i + 1], length = bytes.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)];
    i += 2 + length;
  }
  throw new Error('no frame header');
}

const server = await preview({ preview: { port: 0 }, logLevel: 'error' });
const base = server.resolvedUrls.local[0];
const failures = [], timings = [], files = [];

for (const profile of PROFILES) {
  if (only && !only.includes(profile.name)) continue;
  const browser = await profile.engine.launch(profile.launch);
  const context = await browser.newContext({ ...profile.context, acceptDownloads: true });
  await context.route(/umami/, (route) => route.abort());          // a check is not a visit
  // A stand-in for the phone's share sheet that keeps what it is handed. With ?noshare the
  // browser has no share sheet at all, and with ?nogpu no graphics.
  await context.addInitScript(() => {
    const flag = (name) => new URLSearchParams(location.search).has(name);
    window.__shared = [];
    const set = (key, value) => Object.defineProperty(navigator, key, { value, configurable: true });
    set('canShare', flag('noshare') ? undefined : (data) => !!data);
    set('share', flag('noshare') ? undefined : async (data) => { window.__shared.push(data); });
    set('maxTouchPoints', flag('noshare') ? 0 : 5);
    if (flag('nogpu')) { set('gpu', undefined); HTMLCanvasElement.prototype.getContext = () => null; }
  });
  const fail = (screen, problem) => { failures.push(`${profile.name} / ${screen}: ${problem}`); };
  const say = (text) => console.log(`${profile.name}: ${text}`);

  const open = async (query) => {
    const page = await context.newPage();
    // Without graphics the app says so on the page and stops itself with this one error.
    page.on('pageerror', (e) => { if (!(/nogpu/.test(query ?? '') && /no WebGPU and no WebGL2/.test(e.message))) fail('page', `error: ${e.message}`); });
    page.on('console', (m) => { if (m.type() === 'error' && !/ERR_FAILED|blocked|Failed to load resource/.test(m.text())) fail('console', m.text()); });
    await page.goto(`${base}?${[profile.query, query].filter(Boolean).join('&')}`);
    await page.evaluate(() => document.fonts.ready);
    return page;
  };
  const shot = async (page, screen) => {
    await page.screenshot({ path: join(out, `${profile.name}--${screen}.png`) });
    for (const problem of await page.evaluate(audit)) fail(screen, problem);
  };
  const grown = async (page, screen) => {
    await page.waitForFunction(() => window.snowflake.engine.state.phase === 'done', null, { timeout: 90_000 });
    const [kind, s] = await page.evaluate(() => [window.snowflake.kind, window.snowflake.engine.state]);
    timings.push(`${profile.name.padEnd(18)} ${screen.padEnd(16)} ${kind.padEnd(7)} ${s.seconds.toFixed(1).padStart(5)} s  ${String(Math.round(s.fps)).padStart(3)} fps  ${String(s.steps).padStart(6)} steps`);
    await page.waitForTimeout(1200);
    await shot(page, screen);
  };
  /** Take the last thing handed to the stand-in share sheet out of the page. */
  const takeShared = async (page) => page.evaluate(async () => {
    const data = window.__shared.pop();
    if (!data) return null;
    const file = data.files?.[0];
    if (!file) return { url: data.url, text: data.text };
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { name: file.name, type: file.type, base64: btoa(binary) };
  });
  const keep = (screen, name, bytes, type) => {
    const path = join(out, `${profile.name}--${name}`);
    writeFileSync(path, bytes);
    let note = `${type}, ${Math.round(bytes.length / 1024)} KB`;
    if (/\.jpg$/.test(name)) {
      const [w, h] = jpegSize(bytes), want = /story/.test(name) ? [1080, 1920] : [1080, 1080];
      note += `, ${w}x${h}`;
      if (w !== want[0] || h !== want[1]) fail(screen, `${name} is ${w}x${h}, not ${want.join('x')}`);
      if (bytes.length < 60_000 || bytes.length > 4_000_000) fail(screen, `${name} is ${bytes.length} bytes`);
    } else if (bytes.length < 100_000) fail(screen, `${name} is only ${bytes.length} bytes`);
    files.push(`${profile.name}--${name}: ${note}`);
  };
  const sharePicture = async (page, shape) => {
    if (shape === 'square') await page.locator('.shape label', { hasText: 'Square' }).click();
    await page.waitForFunction((tall) => { const c = document.getElementById('card'); return (c.height > c.width) === tall && c.width === 1080; }, shape === 'story');
    await page.waitForTimeout(500);
    const look = await page.evaluate(cardLooksRight);
    if (look.flake < 0.03 || look.label < 0.004 || look.corner > 0.02) fail(`share-${shape}`, `the card looks wrong: ${JSON.stringify(look)}`);
    await shot(page, `share-${shape}`);
    return look;
  };

  // 1. From the start screen to a grown flake, by a tap on the sky.
  let page = await open('');
  await page.waitForFunction(() => window.snowflake);
  await page.waitForTimeout(600);
  await shot(page, 'start');
  const { width, height } = page.viewportSize();
  if (profile.context.hasTouch) await page.touchscreen.tap(width * 0.3, height * 0.45);
  else await page.mouse.click(width * 0.3, height * 0.45);
  await page.waitForTimeout(2500);
  await shot(page, 'growing');
  await grown(page, 'grown');
  const first = await page.textContent('#name');
  if (!/^Flake [0-9A-Z]{3}-[0-9A-Z]{3}$/.test(first)) fail('grown', `the name is "${first}"`);
  if (!page.url().includes(`f=${first.slice(6)}`)) fail('grown', `the address does not name the flake: ${page.url()}`);

  // 2. Change the weather with the keyboard; then let it surprise us.
  await page.focus('#cold');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await grown(page, 'weather-changed');
  if (await page.textContent('#cold-out') !== '\u221219 \u00b0C') fail('weather-changed', `cold reads "${await page.textContent('#cold-out')}"`);
  if (await page.textContent('#name') === first) fail('weather-changed', 'the flake kept its name');
  await page.click('#surprise');
  await grown(page, 'surprise');

  // 3. The share sheet: both pictures, the clip, the link.
  await page.click('#share');
  for (const shape of ['story', 'square']) {
    await sharePicture(page, shape);
    await page.click('#share-image');
    await page.waitForFunction(() => window.__shared.length > 0, null, { timeout: 5000 }).catch(() => fail(`share-${shape}`, 'nothing reached the share sheet'));
    const shared = await takeShared(page);
    if (shared?.base64) keep(`share-${shape}`, shared.name.replace(/^flake-[^-]+-[^-]+/, 'picture'), Buffer.from(shared.base64, 'base64'), shared.type);
  }
  if (await page.isVisible('#share-clip')) {
    await page.click('#share-clip');
    await page.waitForTimeout(2900);
    const midway = (await page.evaluate(cardLooksRight)).span;
    await shot(page, 'share-clip-recording');
    const ready = await page.waitForFunction(() => /^(Share|Save) clip$/.test(document.getElementById('share-clip').textContent) || document.getElementById('share-clip').hidden, null, { timeout: 30_000 }).then(() => true, () => false);
    await shot(page, 'share-clip-ready');
    const whole = (await page.evaluate(cardLooksRight)).span;
    if (!(midway > 0.03 && midway < 0.85 * whole)) fail('share-clip', `the clip does not show the flake growing: the ice is ${midway.toFixed(2)} of the picture wide halfway and ${whole.toFixed(2)} at the end`);
    if (!ready || !await page.isVisible('#share-clip')) say(`clip: recording failed here, and the app said: "${await page.textContent('#share-note')}"`);
    else {
      await page.click('#share-clip');
      await page.waitForFunction(() => window.__shared.length > 0, null, { timeout: 5000 }).catch(() => fail('share-clip', 'nothing reached the share sheet'));
      const shared = await takeShared(page);
      if (shared?.base64) keep('share-clip', shared.name.replace(/^flake-[^.]+/, 'clip'), Buffer.from(shared.base64, 'base64'), shared.type);
    }
  } else say('clip: this browser cannot record one, so the button is hidden');
  await page.click('#share-link');
  await page.waitForTimeout(300);
  const link = await takeShared(page);
  if (!link?.url || !/\?f=[0-9A-Z]{3}-[0-9A-Z]{3}$/.test(link.url)) fail('share-link', `the link is ${JSON.stringify(link)}`);
  await page.click('#share-sheet [data-close]');

  // 4. How it works, top and bottom.
  await page.click('#how');
  await page.waitForTimeout(500);
  await shot(page, 'how-top');
  await page.evaluate(() => { const d = document.getElementById('how-sheet'); d.scrollTop = d.scrollHeight; });
  await page.waitForTimeout(200);
  await shot(page, 'how-end');
  await page.keyboard.press('Escape');
  if (await page.isVisible('#how-sheet')) fail('how-end', 'Escape did not close the sheet');
  await page.close();

  if (profile.extras) {
    // 5. A shared link grows its flake at once, and the same flake every time.
    const code = 'AYG-16J';
    page = await open(`f=${code}&noshare`);
    await page.waitForFunction(() => window.snowflake);
    await grown(page, 'shared-link');
    const steps = await page.evaluate(() => window.snowflake.engine.state.steps);
    if (await page.textContent('#name') !== `Flake ${code}`) fail('shared-link', 'the wrong flake grew');
    if (steps !== 7267) fail('shared-link', `Flake ${code} took ${steps} steps here and 7267 elsewhere`);

    // 6. No share sheet in this browser: pictures and clips are saved, the link is copied.
    await page.click('#share');
    for (const shape of ['story', 'square']) {
      await sharePicture(page, shape);
      if (await page.textContent('#share-image') !== 'Save picture') fail(`save-${shape}`, 'the button does not say Save picture');
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#share-image')]);
      const path = join(out, `${profile.name}--saved-${shape}.jpg`);
      await download.saveAs(path);
      keep(`save-${shape}`, `saved-${shape}.jpg`, (await import('node:fs')).readFileSync(path), download.suggestedFilename());
      if (shape === 'story') await shot(page, 'save-story-saved');
    }
    await page.click('#share-link');
    await page.waitForTimeout(400);
    await shot(page, 'save-link-copied');
    if (!/copied|\?f=/.test(await page.textContent('#share-note'))) fail('save-link-copied', `after Copy link the note says "${await page.textContent('#share-note')}"`);
    await page.close();

    // 7. No graphics at all: the page says so.
    page = await open('nogpu');
    await page.waitForSelector('#unsupported:not([hidden])');
    await shot(page, 'unsupported');
    await page.close();
  }
  await browser.close();
  say('done');
}
await server.close();

console.log(`\nTime to a full flake\n${timings.join('\n')}`);
console.log(`\nFiles that left the app\n${files.join('\n')}`);
console.log(`\nScreenshots and files are in ${out}`);
if (failures.length) {
  console.error(`\n${failures.length} problems\n${failures.join('\n')}`);
  process.exit(1);
}
console.log('\nNo overflow, no small targets, no tiny text, on any screen.');
