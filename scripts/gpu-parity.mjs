// Checks that both GPU paths reproduce the CPU reference bit for bit.
// WebGPU runs in Chromium, WebGL2 in WebKit (the engine of every iPhone browser) and Chromium.
//   npm run test:gpu
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 0 }, logLevel: 'error' });
await server.listen();
const base = server.resolvedUrls.local[0];

const runs = [
  { engine: 'chromium', backend: 'webgpu', launch: () => chromium.launch({ channel: 'chromium', args: ['--enable-unsafe-webgpu', '--enable-gpu', '--use-angle=metal'] }) },
  { engine: 'chromium', backend: 'webgl2', launch: () => chromium.launch({ channel: 'chromium' }) },
  { engine: 'webkit', backend: 'webgl2', launch: () => webkit.launch() },
];

let failed = false;
for (const { engine, backend, launch } of runs) {
  const browser = await launch();
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error(`  page error: ${e.message}`));
  await page.goto(`${base}test/parity.html?backend=${backend}`);
  const result = await page.waitForFunction(() => window.__parity, null, { timeout: 120_000 }).then((h) => h.jsonValue());
  await browser.close();
  console.log(`${engine} ${backend}: ${result.ok ? 'identical to the reference' : 'DIFFERENT'}`);
  if (result.error) console.log(`  ${result.error}`);
  for (const r of result.results ?? []) {
    console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${r.name}: step ${r.steps}, tip ${r.tip}, stage ${r.stage}${r.stopped ? ', stopped' : ''}, ${r.different} of ${r.values} values differ${r.probeOk ? '' : ', probe wrong'}`);
  }
  failed ||= !result.ok;
}
await server.close();
process.exit(failed ? 1 : 0);
