// From the wedge of integers to a picture-ready map of the whole crystal.
// Each map texel looks up the lattice sites around it (folding them onto the wedge), and
// blends them with a smooth kernel, so the surface and its slope are continuous.
//   target 0: (slope x, slope y, thickness, coverage)
//   target 1: (vapour, boundary mass, freshness of the ice, steepness), with mipmaps for the bloom
precision highp float;
precision highp int;
precision highp usampler2D;

uniform usampler2D uState;
uniform int uRadius;       // radius of the hexagonal box
uniform float uSize;       // map size in texels
uniform float uCells;      // cells from the centre of the map to its edge
uniform uint uReveal;      // show ice attached up to this step
uniform float uFresh;      // ice younger than this many steps glows
uniform float uRho;        // initial vapour density, to normalise the vapour
layout(location = 0) out vec4 oSurface;
layout(location = 1) out vec4 oField;

const float ONE = 16777216.0;
const float ROW = 0.8660254;                 // height of a lattice row
const float REACH2 = 1.3333;                 // kernel radius squared: no site beyond the seven can be inside
const float THICKEST = 3.5;                  // crystal mass that maps to 1.0
const ivec2 NB[7] = ivec2[7](ivec2(0, 0), ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1), ivec2(1, -1), ivec2(-1, 1));

ivec2 fold(ivec2 p) {
  int z = -p.x - p.y;
  int hi = max(p.x, max(p.y, z)), lo = min(p.x, min(p.y, z)), mid = -hi - lo;
  return mid >= 0 ? ivec2(hi, mid) : ivec2(-lo, -mid);
}

void main() {
  vec2 P = (gl_FragCoord.xy / uSize * 2.0 - 1.0) * uCells;   // position in the plane, in cells

  // The nearest lattice site, by rounding in cube coordinates.
  float yf = P.y / ROW, xf = P.x - 0.5 * yf;
  vec3 cube = vec3(xf, yf, -xf - yf), r = round(cube), off = abs(r - cube);
  if (off.x > off.y && off.x > off.z) r.x = -r.y - r.z;
  else if (off.y > off.z) r.y = -r.x - r.z;
  ivec2 centre = ivec2(r.xy);

  float W = 0.0, H = 0.0, M = 0.0, V = 0.0, B = 0.0, F = 0.0;
  vec2 dW = vec2(0.0), dH = vec2(0.0);
  for (int k = 0; k < 7; k++) {
    ivec2 site = centre + NB[k];
    vec2 away = P - vec2(float(site.x) + 0.5 * float(site.y), ROW * float(site.y));
    float q = dot(away, away) / REACH2;
    if (q >= 1.0) continue;
    float w = (1.0 - q) * (1.0 - q);
    vec2 dw = -4.0 * (1.0 - q) * away / REACH2;

    ivec2 f = fold(site);
    float ice = 0.0, h = 0.0, vapour = 1.0, liquid = 0.0, fresh = 0.0;
    if (f.x + f.y <= uRadius) {
      uvec4 s = texelFetch(uState, f, 0);
      if (s.x > 0u && s.x <= uReveal + 2u) {
        ice = 1.0;
        h = float(s.z) / ONE;
        vapour = 0.0;
        fresh = f == ivec2(0) ? 0.0 : clamp(1.0 - float(uReveal + 2u - s.x) / uFresh, 0.0, 1.0);
      } else if (s.x == 0u) {
        vapour = float(s.w) / uRho;
        liquid = float(s.y) / ONE;
      } else vapour = 0.3;   // ice that the replay has not reached yet
    }
    W += w; H += w * h; M += w * ice; V += w * vapour; B += w * liquid; F += w * fresh;
    dW += dw; dH += dw * h;
  }
  float h = H / W;
  vec2 slope = (dH - h * dW) / W;                 // gradient of the blended thickness, per cell
  float steep = length(slope);
  slope /= 1.0 + steep;                           // squeeze into the unit disc for 8 bits
  oSurface = vec4(slope * 0.5 + 0.5, h / THICKEST, M / W);
  oField = vec4(V / W * 0.8, B / W * 0.5, F / W, steep / (1.0 + steep));
}
