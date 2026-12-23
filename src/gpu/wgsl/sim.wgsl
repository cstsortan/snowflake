// The Gravner-Griffeath update on the wedge x >= y >= 0, in unsigned integers.
// One element is one site: (a, b, c, d) = (attachment, boundary mass, crystal mass, vapour).
// A step is two dispatches: diffuse (steps i and ii of the paper), then attach (iii, iv and v).
//
// The seed cell at index 0 never changes in the model, so its unused slots keep the books:
// b = flags (bits 0-1 stage of the weather, 4 stopped, 8 a stage has just begun), d = steps done.

struct Params {
  radius: i32,     // radius of the hexagonal box
  stop: i32,       // growth stops once the site (stop, 0) is attached
  width: i32,      // row length of the state buffers
  seed: u32,
  at: vec4i,       // stage k begins once the site (at[k], 0) is attached; 0 = unused
  // per stage: (beta, alpha, theta, kappa), (mu, gamma, sigma, gain), (gain sign, entry, entry sign, 0)
  stage: array<vec4u, 12>,
}

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> src: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec4u>;

const ONE = 16777216u;   // 1.0 in Q8.24
const NB = array<vec2i, 6>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1), vec2i(1, -1), vec2i(-1, 1));

// Fold a site onto the wedge by the crystal's twelve symmetries.
fn fold(p: vec2i) -> vec2i {
  let z = -p.x - p.y;
  let hi = max(p.x, max(p.y, z));
  let lo = min(p.x, min(p.y, z));
  let mid = -hi - lo;
  if (mid >= 0) { return vec2i(hi, mid); }
  return vec2i(-lo, -mid);
}

fn at(p: vec2i) -> vec4u {
  return src[u32(p.y * P.width + p.x)];
}

// x * p / 2^32 for a 0.32 fraction p; the lowest partial product is dropped.
fn mulfrac(x: u32, p: u32) -> u32 {
  let xh = x >> 16u; let xl = x & 0xffffu; let ph = p >> 16u; let pl = p & 0xffffu;
  return xh * ph + ((xh * pl) >> 16u) + ((xl * ph) >> 16u);
}

fn hash(p: vec2i, t: u32, seed: u32) -> u32 {
  var h = (u32(p.x) * 0x9e3779b1u) ^ (u32(p.y) * 0x85ebca77u) ^ (t * 0xc2b2ae3du) ^ seed;
  h ^= h >> 15u; h *= 0x2c1b3c6du;
  h ^= h >> 12u; h *= 0x297a2d39u;
  h ^= h >> 15u;
  return h;
}

@compute @workgroup_size(8, 8)
fn diffuse(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  if (p.y > p.x || p.x + p.y > P.radius) { return; }      // not a wedge site
  let i = u32(p.y * P.width + p.x);
  let s = src[i];
  let books = src[0];
  if (s.x > 0u || (books.y & 4u) != 0u) { dst[i] = s; return; }
  let kappa = P.stage[(books.y & 3u) * 3u].w;

  // i. Diffusion: the mean of the site and its six neighbours. A neighbour in the crystal,
  // or outside the box, reflects: it counts as the site itself.
  var sum = s.w;
  var attached = 0;
  for (var k = 0; k < 6; k++) {
    let q = fold(p + NB[k]);
    if (q.x + q.y > P.radius) { sum += s.w; continue; }
    let nb = at(q);
    if (nb.x > 0u) { sum += s.w; attached++; } else { sum += nb.w; }
  }
  let vapour = (sum + 3u) / 7u;

  // ii. Freezing, on the boundary: kappa of the vapour becomes ice, the rest boundary mass.
  if (attached > 0) {
    let ice = mulfrac(vapour, kappa);
    dst[i] = vec4u(s.x, s.y + vapour - ice, s.z + ice, 0u);
  } else {
    dst[i] = vec4u(s.x, s.y, s.z, vapour);
  }
}

@compute @workgroup_size(8, 8)
fn attach(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  if (p.y > p.x || p.x + p.y > P.radius) { return; }
  let i = u32(p.y * P.width + p.x);
  let s = src[i];
  let books = src[0];
  if ((books.y & 4u) != 0u) { dst[i] = s; return; }
  let flags = books.y;
  let step = books.w;

  if (i == 0u) {
    // The seed cell keeps the books, from the crystal as it was when the step began.
    var stage = 0u;
    for (var k = 1; k < 4; k++) {
      if (P.at[k] > 0 && at(vec2i(P.at[k], 0)).x > 0u) { stage = u32(k); }
    }
    let stopped = select(0u, 4u, at(vec2i(P.stop, 0)).x > 0u);
    dst[i] = vec4u(s.x, stage | stopped | select(0u, 8u, stage != (flags & 3u)), s.z, step + 1u);
    return;
  }
  if (s.x > 0u) { dst[i] = s; return; }

  let base = (flags & 3u) * 3u;
  let k0 = P.stage[base];
  let k1 = P.stage[base + 1u];
  let k2 = P.stage[base + 2u];

  var attached = 0;
  var nearby = s.w;
  for (var k = 0; k < 6; k++) {
    let q = fold(p + NB[k]);
    if (q.x + q.y > P.radius) { continue; }
    let nb = at(q);
    if (nb.x > 0u) { attached++; } else { nearby += nb.w; }
  }

  var out = s;
  var vapour = s.w;
  if (attached > 0) {
    // iii. Attachment: the threshold depends on how many neighbours are already ice.
    let join = attached >= 4
      || (attached == 3 && (s.y >= ONE || (nearby < k0.z && s.y >= k0.y)))
      || (attached <= 2 && s.y >= k0.x);
    if (join) { dst[i] = vec4u(step + 2u, 0u, s.y + s.z, 0u); return; }
    // iv. Melting: a little boundary mass and unattached ice go back to vapour.
    let melted = mulfrac(s.y, k1.x);
    let sublimed = mulfrac(s.z, k1.y);
    out.y = s.y - melted;
    out.z = s.z - sublimed;
    vapour += melted + sublimed;
  }
  // v. Noise, with the same coin on all twelve images of the site.
  if (k1.z > 0u) {
    let e = mulfrac(vapour, k1.z);
    if ((hash(p, step, P.seed) & 1u) == 1u) { vapour += e; } else { vapour -= e; }
  }
  // Changing weather: a steady drift, and one jump as a stage begins.
  let g = mulfrac(vapour, k1.w);
  if (k2.x == 1u) { vapour -= g; } else { vapour += g; }
  if ((flags & 8u) != 0u) {
    let e = mulfrac(vapour, k2.y);
    if (k2.z == 1u) { vapour -= e; } else { vapour += e; }
  }
  out.w = vapour;
  dst[i] = out;
}

// dst[0] = (cells of the main branch, steps done, flags, 0)
@compute @workgroup_size(1)
fn probe() {
  var tip = 0u;
  for (var i = 1; i <= P.radius; i++) {
    if (at(vec2i(i, 0)).x == 0u) { break; }
    tip = u32(i);
  }
  dst[0] = vec4u(tip, src[0].w, src[0].y, 0u);
}
