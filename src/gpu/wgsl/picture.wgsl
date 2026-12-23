// The picture, for WebGPU: the same passes as glsl/unfold.frag.glsl and glsl/composite.frag.glsl,
// which carry the explanations. Keep the two in step.

struct Box { radius: i32, stop: i32, width: i32, seed: u32 }      // the head of the simulation's Params
struct Unfold { size: f32, cells: f32, fresh: f32, rho: f32, reveal: u32 }
struct Look {
  res: vec2f, centre: vec2f,
  scale: f32, cells: f32, rot: f32, time: f32,
  deep: vec3f, mist: f32,
  sky: vec3f, mapSize: f32,
  cold: vec3f, call: f32,
  warm: vec3f, pad1: f32,
  light: vec2f,
}

@group(0) @binding(0) var<uniform> P: Box;
@group(0) @binding(1) var<storage, read> state: array<vec4u>;
@group(0) @binding(2) var<uniform> U: Unfold;
@group(0) @binding(3) var larger: texture_2d<f32>;
@group(0) @binding(4) var soft: sampler;
@group(0) @binding(5) var surfaceMap: texture_2d<f32>;
@group(0) @binding(6) var fieldMap: texture_2d<f32>;
@group(0) @binding(7) var<uniform> L: Look;

const ONE = 16777216.0;
const ROW = 0.8660254;
const REACH2 = 1.3333;
const THICKEST = 3.5;
const NB7 = array<vec2i, 7>(vec2i(0, 0), vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1), vec2i(1, -1), vec2i(-1, 1));

@vertex
fn fullscreen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

fn fold(p: vec2i) -> vec2i {
  let z = -p.x - p.y;
  let hi = max(p.x, max(p.y, z));
  let lo = min(p.x, min(p.y, z));
  let mid = -hi - lo;
  if (mid >= 0) { return vec2i(hi, mid); }
  return vec2i(-lo, -mid);
}

struct Maps { @location(0) surface: vec4f, @location(1) field: vec4f }

@fragment
fn unfold(@builtin(position) pos: vec4f) -> Maps {
  let at = (pos.xy / U.size * 2.0 - 1.0) * U.cells;

  let yf = at.y / ROW;
  let xf = at.x - 0.5 * yf;
  let cube = vec3f(xf, yf, -xf - yf);
  var r = round(cube);
  let off = abs(r - cube);
  if (off.x > off.y && off.x > off.z) { r.x = -r.y - r.z; }
  else if (off.y > off.z) { r.y = -r.x - r.z; }
  let centre = vec2i(r.xy);

  var W = 0.0; var H = 0.0; var M = 0.0; var V = 0.0; var B = 0.0; var F = 0.0;
  var dW = vec2f(0.0); var dH = vec2f(0.0);
  for (var k = 0; k < 7; k++) {
    let site = centre + NB7[k];
    let away = at - vec2f(f32(site.x) + 0.5 * f32(site.y), ROW * f32(site.y));
    let q = dot(away, away) / REACH2;
    if (q >= 1.0) { continue; }
    let w = (1.0 - q) * (1.0 - q);
    let dw = -4.0 * (1.0 - q) * away / REACH2;

    let f = fold(site);
    var ice = 0.0; var h = 0.0; var vapour = 1.0; var liquid = 0.0; var fresh = 0.0;
    if (f.x + f.y <= P.radius) {
      let s = state[u32(f.y * P.width + f.x)];
      if (s.x > 0u && s.x <= U.reveal + 2u) {
        ice = 1.0;
        h = f32(s.z) / ONE;
        vapour = 0.0;
        if (f.x != 0 || f.y != 0) { fresh = clamp(1.0 - f32(U.reveal + 2u - s.x) / U.fresh, 0.0, 1.0); }
      } else if (s.x == 0u) {
        vapour = f32(s.w) / U.rho;
        liquid = f32(s.y) / ONE;
      } else {
        vapour = 0.3;
      }
    }
    W += w; H += w * h; M += w * ice; V += w * vapour; B += w * liquid; F += w * fresh;
    dW += dw; dH += dw * h;
  }
  let h = H / W;
  var slope = (dH - h * dW) / W;
  let steep = length(slope);
  slope /= 1.0 + steep;
  var out: Maps;
  out.surface = vec4f(slope * 0.5 + 0.5, h / THICKEST, M / W);
  out.field = vec4f(V / W * 0.8, B / W * 0.5, F / W, steep / (1.0 + steep));
  return out;
}

// One level of a mipmap from the level above it.
@fragment
fn shrink(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return textureSampleLevel(larger, soft, pos.xy * 2.0 / vec2f(textureDimensions(larger)), 0.0);
}

fn hash(p: vec2f) -> f32 {
  var q = fract(vec3f(p.x, p.y, p.x) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn turn(a: f32) -> mat2x2f {
  let c = cos(a);
  let s = sin(a);
  return mat2x2f(c, s, -s, c);
}

fn specks(at: vec2f, size: f32, speed: f32, seed: f32) -> f32 {
  let u = at / size + vec2f(seed, L.time * speed / size);
  let cell = floor(u);
  let f = fract(u) - 0.5;
  let nudge = (vec2f(hash(cell + 1.7), hash(cell + 9.2)) - 0.5) * 0.6;
  let r = mix(0.06, 0.3, pow(hash(cell + 4.4), 2.0));
  let d = length(f - nudge);
  let disc = (1.0 - smoothstep(r * 0.6, r, d)) * (0.55 + 0.45 * smoothstep(r * 0.2, r * 0.95, d));
  return disc * step(0.7, hash(cell + seed)) * (0.25 + 0.75 * hash(cell + 2.3));
}

fn backdrop(p: vec2f) -> vec3f {
  let unit = min(L.res.x, L.res.y);
  let u = (p - L.centre) / unit;
  var col = mix(L.deep, L.sky, exp(-dot(u, u) * 2.2));
  let v = (p - 0.5 * L.res) / unit;
  let a = v - vec2f(-0.5, 0.75);
  let b = v - vec2f(0.55, -0.8);
  col += L.cold * 0.10 * exp(-dot(a, a) * 2.2);
  col += L.warm * 0.07 * exp(-dot(b, b) * 1.8);
  let far = specks(v, 0.21, 0.010, 3.0) * 0.06 + specks(v, 0.11, 0.018, 11.0) * 0.045 + specks(v, 0.05, 0.03, 23.0) * 0.05;
  return col + mix(L.cold, vec3f(1.0), 0.5) * far;
}

@fragment
fn composite(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2f(pos.x, L.res.y - pos.y);                 // y up, as in the GLSL
  let q = turn(-L.rot) * ((p - L.centre) / L.scale);
  let uv = q * 0.5 + 0.5;
  let inside = step(abs(q.x), 1.0) * step(abs(q.y), 1.0);
  let lod = log2(max(1.0, L.mapSize * 0.5 / L.scale));
  let cell = L.scale / L.cells;

  let surface = textureSample(surfaceMap, soft, uv) * inside;
  let field = textureSample(fieldMap, soft, uv) * inside;
  let squeezed = (surface.xy * 2.0 - 1.0) * inside;
  let slope = turn(L.rot) * (squeezed / max(1.0 - length(squeezed), 0.02));
  let coverage = surface.a;
  let edge = fwidth(coverage) + 0.02;
  let ice = smoothstep(0.5 - edge, 0.5 + edge, coverage);
  let thick = surface.b * THICKEST;
  let steep = length(slope);
  var facing = vec2f(0.0);
  if (steep > 1e-4) { facing = -slope / steep; }

  var back = backdrop(p);
  let vapour = mix(1.0, field.r / 0.8, inside);
  back += (L.cold * 0.6 + 0.15) * L.mist * 0.2 * (vapour - 0.5);
  back += mix(L.cold, vec3f(1.0), 0.4) * field.g * L.mist * 0.6;

  let drop = turn(-L.rot) * vec2f(0.022, -0.034);
  let shadow = textureSampleLevel(surfaceMap, soft, uv - drop, lod + 3.0).a;
  back *= 1.0 - 0.42 * shadow;
  let halo = textureSampleLevel(surfaceMap, soft, uv, lod + 5.0).a * inside;
  let bloom = (textureSampleLevel(fieldMap, soft, uv, lod + 2.0).a + textureSampleLevel(fieldMap, soft, uv, lod + 3.5).a) * inside;
  back += L.cold * 0.2 * halo;

  let frost = mix(L.cold, vec3f(1.0), 0.6);
  var body = vec3f(0.0);
  if (ice > 0.0) {
    let bend = cell * 5.0 * (0.3 + thick);
    let through = vec3f(
      backdrop(p - slope * bend * 0.9).r,
      backdrop(p - slope * bend).g,
      backdrop(p - slope * bend * 1.1).b);
    body = through * (1.05 + 0.2 * thick) + frost * 0.035 * thick * thick;

    let steepness = max(steep, field.a / max(1.0 - field.a, 0.05));
    let towards = dot(facing, L.light) * smoothstep(0.0, 0.25, steep);
    let line = smoothstep(0.03, 0.9, steepness);
    let cold = L.cold * pow(max(towards, 0.0), 0.7);
    let warm = L.warm * pow(max(-towards, 0.0), 0.7);
    let across = 1.0 - abs(towards);
    let filters = cold * 1.7 + warm * 1.9 + frost * across * across * 0.9;
    body += filters * line * 1.5;

    let n = normalize(vec3f(-slope * 0.9, 1.0));
    let key = normalize(vec3f(L.light * 0.8, 0.6));
    let halfway = normalize(key + vec3f(0.0, 0.0, 1.0));
    body += vec3f(1.0) * pow(max(dot(n, halfway), 0.0), 90.0) * smoothstep(0.05, 0.3, steep) * 1.1;

    let grain = q * L.cells * 0.55;
    let facet = floor(grain);
    let jitter = vec2f(hash(facet), hash(facet + 7.7)) - 0.5;
    let glintN = normalize(n + vec3f(jitter * 0.9, 0.0));
    let twinkle = pow(0.5 + 0.5 * sin(L.time * (0.6 + 1.5 * hash(facet + 3.1)) + 40.0 * hash(facet + 5.5)), 4.0);
    let spot = 1.0 - smoothstep(0.05, 0.42, length(fract(grain) - 0.5 - jitter * 0.3));
    let glint = pow(max(dot(glintN, halfway), 0.0), 300.0) * twinkle * spot * step(0.72, hash(facet + 1.3));
    body += vec3f(1.0) * glint * 3.5;

    body += frost * field.b * 1.1;
  }

  var col = mix(back, body, ice);
  col += frost * bloom * 0.16 * (1.0 - 0.5 * ice);
  col += frost * field.b * 0.25 * (1.0 - ice);

  if (L.call > 0.0) {
    let h = abs(q) * L.scale / min(L.res.x, L.res.y);
    let d = max(h.y, 0.866 * h.x + 0.5 * h.y);
    for (var k = 0; k < 2; k++) {
      let phase = fract(L.time * 0.3 + 0.5 * f32(k));
      let off = (d - 0.012 - 0.2 * phase) / 0.0028;
      col += frost * exp(-off * off) * (1.0 - phase) * (1.0 - phase) * L.call * 0.55;
    }
  }

  let v = (p - 0.5 * L.res) / L.res;
  col *= 1.0 - 0.7 * dot(v, v);
  col = 1.0 - exp(-col * 1.25);
  col += (hash(p + fract(L.time) * 61.0) - 0.5) / 255.0;
  return vec4f(col, 1.0);
}
