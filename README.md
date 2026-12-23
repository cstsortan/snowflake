# Snowflake grower

Pick the weather, tap, and watch a snow crystal grow in about eight seconds, computed on your
graphics chip by a model from the scientific literature. No two come out alike. Then share yours
as a picture, a short clip, or a link that grows the same flake on someone else's phone.

**Try it: [snowflake.tsortanidis.app](https://snowflake.tsortanidis.app)**

<p>
  <img src="docs/phone.jpg" alt="The app on a phone: a fern-like snow crystal on dark glass, with sliders for cold, humid and windy" width="270">
  <img src="docs/card.jpg" alt="A story-size share card: the crystal, its name, the weather it was born in, and the date" width="270">
</p>

![Twelve flakes grown at different temperatures and humidities, from plates to ferns](docs/flakes.jpg)

## What it does

- **One tap grows a flake.** It starts as a single cell of ice and blooms outward while the
  camera pulls back.
- **Weather in plain words.** *Cold* (-10 to -20 °C), *Humid* (dry air to thick cloud) and
  *Windy* (still air to a storm) decide what grows: plates, sectored plates, stars, stellar
  dendrites, ferns. *Surprise me* picks for you.
- **Every flake has a name.** A six-character code such as `AYG-16J` holds the weather and a
  seed. The same code grows the same flake, cell for cell, on any device.
- **Sharing.** A 1080 x 1920 story picture or a 1080 x 1080 square, a seven-second clip of the
  growth recorded in the browser (MP4 where the browser can, WebM otherwise, hidden where it
  cannot record), and a link with the code in it.

## The model

The growth rule is the one in

> J. Gravner and D. Griffeath, "Modeling snow crystal growth II: A mesoscopic lattice map with
> plausible dynamics", *Physica D* 237 (2008), 385-404.

Space is a triangular lattice of cells about 5 micrometres across. Each cell holds vapour, or is
ice. One cell in the middle starts as ice, and then five steps repeat:

1. **Diffusion.** Vapour in each cell becomes the average of itself and its six neighbours.
2. **Freezing.** At the edge of the crystal, vapour settles into a thin quasi-liquid layer; a
   small share turns straight to ice.
3. **Attachment.** An edge cell joins the crystal when its layer is thick enough. How thick
   depends on how many of its neighbours are already ice: a cell in a corner needs less than a
   cell on a flat side or at a tip.
4. **Melting.** A little of the layer goes back to vapour.
5. **Noise.** The vapour in each cell is nudged by one part in a hundred thousand.

Six arms appear because the corners of a young hexagonal plate reach further into the vapour
than its sides, collect more, and outrun them. Facets appear because corners fill in more easily
than tips advance. The weather sets the balance.

### What is real, and what is not

Real: diffusion-limited growth, attachment that depends on the local shape of the edge, and a
liquid-like layer on the ice are the accepted explanation of why snow crystals branch and why
they have facets. The ridges and ribs you see in the picture are the model's own crystal mass.
In still air the app uses the paper's rule and its published parameter sets, varied by a few
percent from flake to flake.

Simplified:

- The model is flat. Columns, needles and capped columns cannot appear.
- The symmetry is exact: one twelfth of the flake is computed and mirrored, noise included.
  Real flakes are rougher.
- The paper does not tie its parameters to temperatures. The app lines up eleven of the paper's
  sets along the trend of real snow between -10 and -20 °C (plates at both ends, branching
  stars around -15 °C). That ordering is this app's choice. See `src/model/weather.ts`.
- *Windy* is the paper's stand-in for a crystal on the move: the vapour density rises slowly,
  and the flake passes through one to three other patches of cloud. When it changes cloud the
  app rescales the vapour so that *Humid* keeps its meaning; the paper changes it in smaller steps.
- Sizes in millimetres use the paper's estimate of 5 micrometres per cell.
- The lighting imitates photographs of real crystals taken against coloured back-light. It is
  drawn from the model's thickness; it is not a simulation of optics.

## How it runs

- **One twelfth of a hexagon.** A 385 x 193 grid stands for a hexagonal patch of 443,521 cells.
- **Whole numbers only.** Masses are 8.24 fixed point in unsigned 32-bit integers, and the
  noise is an integer hash. A plain TypeScript reference (`src/model/reference.ts`), the WebGPU
  compute shader and the WebGL2 fragment shader produce the same bits, which is what makes a
  flake's code mean the same thing everywhere. `npm run test:gpu` checks this in Chromium and
  WebKit.
- **WebGPU where it works, WebGL2 elsewhere.** A step is two compute dispatches on WebGPU, or
  two draws into `RGBA32UI` textures on WebGL2. A flake takes 3,000 to 40,000 steps.
- **The picture.** Each frame the wedge is unfolded into a map of thickness and slope with a
  smooth kernel, blurred copies of the map give the shadow and the glow, and one full-screen
  shader bends the backdrop through the ice and lights its slopes from two sides.

Measured on an Apple M1 Pro laptop, in the browsers the tests use:

| Browser | Path | Time to a full flake | Frames per second |
| --- | --- | --- | --- |
| WebKit | WebGPU | 8.3 to 8.4 s | 60 to 61 |
| WebKit | WebGL2 | 8.3 to 8.5 s | 60 to 64 |
| Chromium | WebGPU | 8.3 to 8.5 s | 60 |
| Chromium | WebGL2 | 8.3 to 8.4 s | 60 |

That is five flakes of 6,500 to 33,000 steps on each path, at a phone's screen size. A sixth, a
slow plate that reaches the 40,000-step ceiling before its full size, stopped after 6.0 s on
WebGPU and 7.4 s on WebGL2 (57 to 60 frames per second).

The app paces itself to the device: it aims for eight seconds, learns the display's frame time
from frames that carry no simulation, and lowers its step rate when frames run late, so a slower
chip takes longer instead of stuttering.

## Run it locally

You need Node 22.18 or newer.

```sh
npm install
npm run dev        # then open the address it prints
```

Checks:

```sh
npm test                                   # the model on the CPU: the rule, symmetry, seeds, flake codes
npx playwright install chromium webkit     # once
npm run test:gpu                           # both GPU paths against the CPU, bit for bit
npm run build && npm run check:mobile      # every screen at phone sizes in WebKit: no overflow, 44 px targets
```

Add `?gpu=webgl2` or `?gpu=webgpu` to the address to force a path.

## Where things are

```
src/model/       the rule, its parameters, the weather mapping, flake codes (no browser needed)
src/gpu/         the two GPU paths: simulation and picture, in WGSL and GLSL
src/engine.ts    pacing and camera
src/share.ts     the picture, the clip, the link
src/main.ts      the page
test/            unit tests, and the page that compares GPU with CPU
scripts/         the two browser checks
```

## Putting it on the web

`npm run build` writes a static site to `dist/`. Any static host will do. `wrangler.jsonc`
describes it as Cloudflare Workers static assets, and `public/_headers` sets the caching.

## Credits

The model and all its parameter sets are Gravner and Griffeath's. The app also leans on
C. Reiter's earlier cellular model (*Chaos, Solitons & Fractals* 23, 2005), K. Libbrecht's
"The physics of snow crystals" (*Reports on Progress in Physics* 68, 2005) and U. Nakaya's
*Snow Crystals: Natural and Artificial* (1954) for the picture of what real snow does.
The typeface is Sofia Sans. Licences are in `THIRD_PARTY_NOTICES`.

Made by [Christos Tsortanidis](https://tsortanidis.app). MIT licence.
