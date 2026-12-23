// The picture: a crystal of ice on dark glass, lit from behind through two coloured filters
// (Rheinberg illumination, the way snow crystals are photographed). Flat ice stays clear and
// bends the backdrop; every slope catches one of the two colours, depending on where it faces.
precision highp float;

uniform sampler2D uSurface;   // (slope x, slope y, thickness, coverage), with mipmaps
uniform sampler2D uField;     // (vapour, boundary mass, freshness, steepness), with mipmaps
uniform vec2 uRes;            // target size in pixels
uniform vec2 uCentre;         // centre of the crystal in pixels, y up
uniform float uScale;         // pixels from the centre to the edge of the map
uniform float uCells;         // cells from the centre to the edge of the map
uniform float uRot;           // rotation of the crystal
uniform float uTime;          // seconds
uniform float uMist;          // how much of the vapour to show, 0 to 1
uniform float uCall;          // how strongly the waiting seed calls for a tap, 0 to 1
uniform vec3 uDeep, uSky, uCold, uWarm;   // backdrop edge and centre, the two filters
uniform vec2 uLight;          // where the cold light comes from (unit vector); the warm one is opposite
out vec4 o;

const float THICKEST = 3.5;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

// Out-of-focus specks far behind the glass, drifting down.
float specks(vec2 u, float size, float speed, float seed) {
  u = u / size + vec2(seed, uTime * speed / size);
  vec2 cell = floor(u), f = fract(u) - 0.5;
  vec2 at = (vec2(hash(cell + 1.7), hash(cell + 9.2)) - 0.5) * 0.6;
  float r = mix(0.06, 0.3, pow(hash(cell + 4.4), 2.0));
  float d = length(f - at);
  float disc = (1.0 - smoothstep(r * 0.6, r, d)) * (0.55 + 0.45 * smoothstep(r * 0.2, r * 0.95, d));
  return disc * step(0.7, hash(cell + seed)) * (0.25 + 0.75 * hash(cell + 2.3));
}

// The backdrop at a pixel: light pooled behind the crystal, falling off to deep night.
vec3 backdrop(vec2 p) {
  float unit = min(uRes.x, uRes.y);
  vec2 u = (p - uCentre) / unit;
  vec3 col = mix(uDeep, uSky, exp(-dot(u, u) * 2.2));
  vec2 v = (p - 0.5 * uRes) / unit;
  vec2 a = v - vec2(-0.5, 0.75), b = v - vec2(0.55, -0.8);
  col += uCold * 0.10 * exp(-dot(a, a) * 2.2);
  col += uWarm * 0.07 * exp(-dot(b, b) * 1.8);
  float far = specks(v, 0.21, 0.010, 3.0) * 0.06 + specks(v, 0.11, 0.018, 11.0) * 0.045 + specks(v, 0.05, 0.03, 23.0) * 0.05;
  return col + mix(uCold, vec3(1.0), 0.5) * far;
}

void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 q = turn(-uRot) * ((p - uCentre) / uScale);     // map square is -1..1
  vec2 uv = q * 0.5 + 0.5;
  float inside = step(abs(q.x), 1.0) * step(abs(q.y), 1.0);
  float lod = log2(max(1.0, float(textureSize(uSurface, 0).x) * 0.5 / uScale));
  float cell = uScale / uCells;                         // pixels per cell

  vec4 surface = texture(uSurface, uv) * inside;
  vec4 field = texture(uField, uv) * inside;
  vec2 squeezed = (surface.xy * 2.0 - 1.0) * inside;
  vec2 slope = turn(uRot) * (squeezed / max(1.0 - length(squeezed), 0.02));   // thickness per cell, screen frame
  float coverage = surface.a;
  float edge = fwidth(coverage) + 0.02;
  float ice = smoothstep(0.5 - edge, 0.5 + edge, coverage);
  float thick = surface.b * THICKEST;
  float steep = length(slope);
  vec2 facing = steep > 1e-4 ? -slope / steep : vec2(0.0);                    // downhill: where the facet looks

  // Backdrop, with the vapour as a faint mist that thins towards the crystal.
  vec3 back = backdrop(p);
  float vapour = mix(1.0, field.r / 0.8, inside);
  back += (uCold * 0.6 + 0.15) * uMist * 0.2 * (vapour - 0.5);
  back += mix(uCold, vec3(1.0), 0.4) * field.g * uMist * 0.6;                // quasi-liquid at the edge

  // A shadow on the glass and light scattered around the crystal, from blurred copies of the map.
  vec2 drop = turn(-uRot) * vec2(0.022, -0.034);
  float shadow = textureLod(uSurface, uv - drop, lod + 3.0).a;
  back *= 1.0 - 0.42 * shadow;
  float halo = textureLod(uSurface, uv, lod + 5.0).a * inside;
  float bloom = (textureLod(uField, uv, lod + 2.0).a + textureLod(uField, uv, lod + 3.5).a) * inside;
  back += uCold * 0.2 * halo;

  vec3 frost = mix(uCold, vec3(1.0), 0.6);
  vec3 body = vec3(0.0);
  if (ice > 0.0) {
    // Through the ice: the backdrop, bent by the slope. Three bends make a little colour fringe.
    float bend = cell * 5.0 * (0.3 + thick);
    vec3 through = vec3(
      backdrop(p - slope * bend * 0.9).r,
      backdrop(p - slope * bend).g,
      backdrop(p - slope * bend * 1.1).b);
    body = through * (1.05 + 0.2 * thick) + frost * 0.035 * thick * thick;

    // The two filters. A facet takes the colour of the light it faces, the steeper the brighter.
    // How steep comes from the unsigned channel: it survives when two edges share a pixel.
    float steepness = max(steep, field.a / max(1.0 - field.a, 0.05));
    float towards = dot(facing, uLight) * smoothstep(0.0, 0.25, steep);
    float line = smoothstep(0.03, 0.9, steepness);
    vec3 cold = uCold * pow(max(towards, 0.0), 0.7);
    vec3 warm = uWarm * pow(max(-towards, 0.0), 0.7);
    float across = 1.0 - abs(towards);
    vec3 filters = cold * 1.7 + warm * 1.9 + frost * across * across * 0.9;
    body += filters * line * 1.5;

    // White where a slope mirrors the cold light.
    vec3 n = normalize(vec3(-slope * 0.9, 1.0));
    vec3 key = normalize(vec3(uLight * 0.8, 0.6));
    vec3 halfway = normalize(key + vec3(0.0, 0.0, 1.0));
    body += vec3(1.0) * pow(max(dot(n, halfway), 0.0), 90.0) * smoothstep(0.05, 0.3, steep) * 1.1;

    // Glints from facets too small to see, each with its own rhythm.
    vec2 grain = q * uCells * 0.55;
    vec2 facet = floor(grain);
    vec2 jitter = vec2(hash(facet), hash(facet + 7.7)) - 0.5;
    vec3 glintN = normalize(n + vec3(jitter * 0.9, 0.0));
    float twinkle = pow(0.5 + 0.5 * sin(uTime * (0.6 + 1.5 * hash(facet + 3.1)) + 40.0 * hash(facet + 5.5)), 4.0);
    float spot = 1.0 - smoothstep(0.05, 0.42, length(fract(grain) - 0.5 - jitter * 0.3));
    float glint = pow(max(dot(glintN, halfway), 0.0), 300.0) * twinkle * spot * step(0.72, hash(facet + 1.3));
    body += vec3(1.0) * glint * 3.5;

    // Ice that has just frozen still glows.
    body += frost * field.b * 1.1;
  }

  vec3 col = mix(back, body, ice);
  col += frost * bloom * 0.16 * (1.0 - 0.5 * ice);          // light bleeding off the bright ridges
  col += frost * field.b * 0.25 * (1.0 - ice);

  // While the seed waits, six-sided ripples spread from it.
  if (uCall > 0.0) {
    vec2 h = abs(q) * uScale / min(uRes.x, uRes.y);
    float d = max(h.y, 0.866 * h.x + 0.5 * h.y);
    for (int k = 0; k < 2; k++) {
      float phase = fract(uTime * 0.3 + 0.5 * float(k));
      float off = (d - 0.012 - 0.2 * phase) / 0.0028;
      col += frost * exp(-off * off) * (1.0 - phase) * (1.0 - phase) * uCall * 0.55;
    }
  }

  // Vignette, a soft shoulder, and a little grain against banding.
  vec2 v = (p - 0.5 * uRes) / uRes;
  col *= 1.0 - 0.7 * dot(v, v);
  col = 1.0 - exp(-col * 1.25);
  col += (hash(p + fract(uTime) * 61.0) - 0.5) / 255.0;
  o = vec4(col, 1.0);
}
