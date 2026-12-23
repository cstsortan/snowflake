// The colours of a flake's backdrop and lights: always a winter night, tinted by its weather.

import type { Palette, Rgb } from './gpu/backend.ts';
import { HUMID_MAX, TEMP_MAX, TEMP_MIN, bitsOf, rng, type Weather } from './model/weather.ts';

function hsl(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

export function paletteFor(w: Weather): Palette {
  const cold = (TEMP_MAX - w.temp) / (TEMP_MAX - TEMP_MIN);   // 0 at -10, 1 at -20
  const random = rng(bitsOf(w) ^ 0x1ce);
  const hue = 200 + 32 * cold + 10 * (random() - 0.5);        // teal night when mild, indigo when bitter
  return {
    deep: hsl(hue + 8, 0.72, 0.045),
    sky: hsl(hue, 0.7, 0.15 + 0.05 * (w.humid / HUMID_MAX)),
    cold: hsl(hue - 20, 1, 0.72),
    warm: hsl(372 - 44 * cold + 14 * (random() - 0.5), 1, 0.76),   // amber rose when mild, magenta when bitter
  };
}
