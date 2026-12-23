// The Gravner-Griffeath update on the wedge x >= y >= 0, in unsigned integers.
// One texel is one site: (a, b, c, d) = (attachment, boundary mass, crystal mass, vapour).
// A step is two draws: DIFFUSE (steps i and ii of the paper), then ATTACH (iii, iv and v).
// PROBE measures the main branch. The #version line and one #define are added in front.
precision highp float;
precision highp int;
precision highp usampler2D;

uniform usampler2D uState;
uniform int uRadius;   // radius of the hexagonal box
uniform int uStop;     // growth stops once the site (uStop, 0) is attached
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
uniform uint uKappa;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  o = uvec4(0u);
  if (p.y > p.x || p.x + p.y > uRadius) return;          // not a wedge site
  uvec4 s = texelFetch(uState, p, 0);
  o = s;
  if (s.x > 0u || texelFetch(uState, ivec2(uStop, 0), 0).x > 0u) return;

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
    uint ice = mulfrac(vapour, uKappa);
    o.y = s.y + vapour - ice;
    o.z = s.z + ice;
    o.w = 0u;
  } else o.w = vapour;
}
#endif

#ifdef ATTACH
uniform uint uBeta, uAlpha, uTheta, uMu, uGamma, uSigma, uGain, uGainSign, uSeed, uStep;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  o = uvec4(0u);
  if (p.y > p.x || p.x + p.y > uRadius) return;
  uvec4 s = texelFetch(uState, p, 0);
  o = s;
  if (texelFetch(uState, ivec2(uStop, 0), 0).x > 0u) return;
  if (p == ivec2(0)) { o.w = uStep + 1u; return; }       // the seed cell's vapour slot counts steps
  if (s.x > 0u) return;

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
      || (attached == 3 && (s.y >= ONE || (nearby < uTheta && s.y >= uAlpha)))
      || (attached <= 2 && s.y >= uBeta);
    if (attach) { o = uvec4(uStep + 2u, 0u, s.y + s.z, 0u); return; }
    // iv. Melting: a little boundary mass and unattached ice go back to vapour.
    uint melted = mulfrac(s.y, uMu), sublimed = mulfrac(s.z, uGamma);
    o.y = s.y - melted;
    o.z = s.z - sublimed;
    vapour += melted + sublimed;
  }
  // v. Noise, with the same coin on all twelve images of the site.
  if (uSigma > 0u) {
    uint e = mulfrac(vapour, uSigma);
    vapour = (hash(p, uStep, uSeed) & 1u) == 1u ? vapour + e : vapour - e;
  }
  // Changing weather: all vapour grows or shrinks a little.
  uint g = mulfrac(vapour, uGain);
  o.w = uGainSign == 1u ? vapour - g : vapour + g;
}
#endif

#ifdef PROBE
// One texel: (cells of the main branch, steps done, 1 when growth has stopped, 0).
void main() {
  uint tip = 0u;
  for (int i = 1; i <= uRadius; i++) {
    if (texelFetch(uState, ivec2(i, 0), 0).x == 0u) break;
    tip = uint(i);
  }
  o = uvec4(tip, texelFetch(uState, ivec2(0), 0).w, texelFetch(uState, ivec2(uStop, 0), 0).x > 0u ? 1u : 0u, 0u);
}
#endif
