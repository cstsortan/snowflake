// The Gravner-Griffeath update on the wedge x >= y >= 0, in unsigned integers.
// One texel is one site: (a, b, c, d) = (attachment, boundary mass, crystal mass, vapour).
// A step is two draws: DIFFUSE (steps i and ii of the paper), then ATTACH (iii, iv and v).
// PROBE measures the main branch. The #version line and one #define are added in front.
//
// The seed cell at (0, 0) never changes in the model, so its unused slots keep the books:
// b = flags (bits 0-1 stage of the weather, 4 stopped, 8 a stage has just begun), d = steps done.
precision highp float;
precision highp int;
precision highp usampler2D;

uniform usampler2D uState;
uniform int uRadius;       // radius of the hexagonal box
uniform int uStop;         // growth stops once the site (uStop, 0) is attached
uniform int uAt[4];        // stage k begins once the site (uAt[k], 0) is attached; 0 = unused
uniform uvec4 uStage[12];  // per stage: (beta, alpha, theta, kappa), (mu, gamma, sigma, gain), (gain sign, entry, entry sign, 0)
uniform uint uSeed;
out uvec4 o;

const uint ONE = 16777216u;   // 1.0 in Q8.24
const ivec2 NB[6] = ivec2[6](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1), ivec2(1, -1), ivec2(-1, 1));

// Fold a site onto the wedge by the crystal's twelve symmetries.
ivec2 fold(ivec2 p) {
  int z = -p.x - p.y;
  int hi = max(p.x, max(p.y, z)), lo = min(p.x, min(p.y, z)), mid = -hi - lo;
  return mid >= 0 ? ivec2(hi, mid) : ivec2(-lo, -mid);
}

// x * p / 2^32 for a 0.32 fraction p; the lowest partial product is dropped.
uint mulfrac(uint x, uint p) {
  uint xh = x >> 16, xl = x & 0xffffu, ph = p >> 16, pl = p & 0xffffu;
  return xh * ph + ((xh * pl) >> 16) + ((xl * ph) >> 16);
}

uint hash(ivec2 p, uint t, uint seed) {
  uint h = (uint(p.x) * 0x9e3779b1u) ^ (uint(p.y) * 0x85ebca77u) ^ (t * 0xc2b2ae3du) ^ seed;
  h ^= h >> 15; h *= 0x2c1b3c6du;
  h ^= h >> 12; h *= 0x297a2d39u;
  h ^= h >> 15;
  return h;
}

#ifdef DIFFUSE
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  o = uvec4(0u);
  if (p.y > p.x || p.x + p.y > uRadius) return;          // not a wedge site
  uvec4 s = texelFetch(uState, p, 0);
  uvec4 books = texelFetch(uState, ivec2(0), 0);
  o = s;
  if (s.x > 0u || (books.y & 4u) != 0u) return;
  uint kappa = uStage[int(books.y & 3u) * 3].w;

  // i. Diffusion: the mean of the site and its six neighbours. A neighbour in the crystal,
  // or outside the box, reflects: it counts as the site itself.
  uint sum = s.w;
  int attached = 0;
  for (int k = 0; k < 6; k++) {
    ivec2 q = fold(p + NB[k]);
    if (q.x + q.y > uRadius) { sum += s.w; continue; }
    uvec4 nb = texelFetch(uState, q, 0);
    if (nb.x > 0u) { sum += s.w; attached++; } else sum += nb.w;
  }
  uint vapour = (sum + 3u) / 7u;

  // ii. Freezing, on the boundary: kappa of the vapour becomes ice, the rest boundary mass.
  if (attached > 0) {
    uint ice = mulfrac(vapour, kappa);
    o.y = s.y + vapour - ice;
    o.z = s.z + ice;
    o.w = 0u;
  } else o.w = vapour;
}
#endif

#ifdef ATTACH
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  o = uvec4(0u);
  if (p.y > p.x || p.x + p.y > uRadius) return;
  uvec4 s = texelFetch(uState, p, 0);
  uvec4 books = texelFetch(uState, ivec2(0), 0);
  o = s;
  if ((books.y & 4u) != 0u) return;
  uint flags = books.y, step = books.w;

  if (p == ivec2(0)) {
    // The seed cell keeps the books, from the crystal as it was when the step began.
    uint stage = 0u;
    for (int k = 1; k < 4; k++) if (uAt[k] > 0 && texelFetch(uState, ivec2(uAt[k], 0), 0).x > 0u) stage = uint(k);
    uint stopped = texelFetch(uState, ivec2(uStop, 0), 0).x > 0u ? 4u : 0u;
    o.y = stage | stopped | (stage != (flags & 3u) ? 8u : 0u);
    o.w = step + 1u;
    return;
  }
  if (s.x > 0u) return;

  int base = int(flags & 3u) * 3;
  uvec4 k0 = uStage[base], k1 = uStage[base + 1], k2 = uStage[base + 2];

  int attached = 0;
  uint nearby = s.w;
  for (int k = 0; k < 6; k++) {
    ivec2 q = fold(p + NB[k]);
    if (q.x + q.y > uRadius) continue;
    uvec4 nb = texelFetch(uState, q, 0);
    if (nb.x > 0u) attached++; else nearby += nb.w;
  }

  uint vapour = s.w;
  if (attached > 0) {
    // iii. Attachment: the threshold depends on how many neighbours are already ice.
    bool attach = attached >= 4
      || (attached == 3 && (s.y >= ONE || (nearby < k0.z && s.y >= k0.y)))
      || (attached <= 2 && s.y >= k0.x);
    if (attach) { o = uvec4(step + 2u, 0u, s.y + s.z, 0u); return; }
    // iv. Melting: a little boundary mass and unattached ice go back to vapour.
    uint melted = mulfrac(s.y, k1.x), sublimed = mulfrac(s.z, k1.y);
    o.y = s.y - melted;
    o.z = s.z - sublimed;
    vapour += melted + sublimed;
  }
  // v. Noise, with the same coin on all twelve images of the site.
  if (k1.z > 0u) {
    uint e = mulfrac(vapour, k1.z);
    vapour = (hash(p, step, uSeed) & 1u) == 1u ? vapour + e : vapour - e;
  }
  // Changing weather: a steady drift, and one jump as a stage begins.
  uint g = mulfrac(vapour, k1.w);
  vapour = k2.x == 1u ? vapour - g : vapour + g;
  if ((flags & 8u) != 0u) {
    uint e = mulfrac(vapour, k2.y);
    vapour = k2.z == 1u ? vapour - e : vapour + e;
  }
  o.w = vapour;
}
#endif

#ifdef PROBE
// One texel: (cells of the main branch, steps done, flags, 0).
void main() {
  uint tip = 0u;
  for (int i = 1; i <= uRadius; i++) {
    if (texelFetch(uState, ivec2(i, 0), 0).x == 0u) break;
    tip = uint(i);
  }
  uvec4 books = texelFetch(uState, ivec2(0), 0);
  o = uvec4(tip, books.w, books.y, 0u);
}
#endif
