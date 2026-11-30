/**
 * humanShell.ts - procedural translucent human shell for the 3D body atlas (ADR-13).
 *
 * The silhouette is an athletic adult anatomical figure described as a signed
 * distance field (SDF): ellipsoids and rounded cones combined with polynomial
 * smooth-union (smin) plus a few shallow smooth-subtractions for relief
 * (navel, spinal furrow, eye sockets).
 * The field is polygonized ONCE with a sparse two-level naive surface-nets
 * extractor into a single seamless indexed mesh (no joints, no overlapping
 * parts, no internal faces). Vertices are projected onto the iso-surface with
 * one Newton step and receive analytic-quality SDF gradient normals.
 * The raw typed arrays are cached at module level; every buildHumanShell()
 * call only wraps them in a new BufferGeometry, so React StrictMode double
 * mounts cost nothing.
 *
 * World frame (shared with organs and camera): floor y = -1.74, body faces +Z,
 * the character's left side is +X, head top ~1.755, thyroid ~1.18,
 * chest (heart) center ~0.78.
 *
 * Material: frosted milky glass with a warm skin tint, Fresnel rim (edges
 * whiter and more opaque, body center nearly clear so organs read), soft
 * sheen and no hard specular hotspots. The front shell renders after the
 * organs (renderOrder 10, depthWrite false, transparent). A faint back-wall
 * layer (BackSide) renders before the organs (renderOrder 1) because it is
 * geometrically behind them. No opaque depth prepass is used anywhere.
 *
 * Zero network, zero external assets.
 */
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------

/** Torso cross-section at one height: half-width along X, front and back surface Z at x = 0. */
export interface HumanShellTorsoLevel {
  y: number;
  halfWidth: number;
  frontZ: number;
  backZ: number;
}

export interface HumanShellLandmarks {
  floorY: number;
  headTopY: number;
  chinY: number;
  /** Outer X of the deltoid (shoulder breadth half-width, arms included). */
  shoulderX: number;
  /** Height used for the shoulderX measurement. */
  shoulderY: number;
  neck: HumanShellTorsoLevel;
  clavicle: HumanShellTorsoLevel;
  /** Nipple line. */
  chest: HumanShellTorsoLevel;
  lowerRib: HumanShellTorsoLevel;
  /** Navel line. */
  waist: HumanShellTorsoLevel;
  /** Pelvis / iliac crest to greater trochanter. */
  hip: HumanShellTorsoLevel;
  /** Perineum level, halfWidth is the outer extent of both thighs. */
  crotch: HumanShellTorsoLevel;
}

export interface HumanShellHandle {
  group: THREE.Group;
  applyTheme(dark: boolean): void;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// SDF primitives
// ---------------------------------------------------------------------------

type V3 = readonly [number, number, number];

const FLOOR_Y = -1.74;

const MASK_TORSO = 1;
const MASK_HEAD = 2;
const MASK_ARM = 4;
const MASK_LEG = 8;
const MASK_ALL = MASK_TORSO | MASK_HEAD | MASK_ARM | MASK_LEG;

class Prim {
  /** 0 = ellipsoid, 1 = rounded cone. */
  kind = 0;
  /** Smooth subtraction instead of smooth union. */
  sub = false;
  k = 0.04;
  mask = MASK_TORSO;
  // ellipsoid
  cx = 0;
  cy = 0;
  cz = 0;
  rotated = false;
  m00 = 1;
  m01 = 0;
  m02 = 0;
  m10 = 0;
  m11 = 1;
  m12 = 0;
  m20 = 0;
  m21 = 0;
  m22 = 1;
  irx = 1;
  iry = 1;
  irz = 1;
  irx2 = 1;
  iry2 = 1;
  irz2 = 1;
  rmin = 0;
  // rounded cone
  ax = 0;
  ay = 0;
  az = 0;
  bax = 0;
  bay = 0;
  baz = 0;
  l2 = 1;
  rr = 0;
  a2 = 1;
  il2 = 1;
  r1 = 0;
  r2 = 0;
  // bounding sphere
  bx = 0;
  by = 0;
  bz = 0;
  br = 0;
  // axis-aligned bounds (ellipsoids)
  minx = 0;
  miny = 0;
  minz = 0;
  maxx = 0;
  maxy = 0;
  maxz = 0;
}

/** Conservative lower bound of the Euclidean distance from (x, y, z) to the primitive surface. */
function primLowerBound(p: Prim, x: number, y: number, z: number): number {
  if (p.kind === 1) {
    const pax = x - p.ax;
    const pay = y - p.ay;
    const paz = z - p.az;
    let t = (pax * p.bax + pay * p.bay + paz * p.baz) * p.il2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.hypot(pax - p.bax * t, pay - p.bay * t, paz - p.baz * t) - (p.r1 > p.r2 ? p.r1 : p.r2);
  }
  const dx = Math.max(p.minx - x, 0, x - p.maxx);
  const dy = Math.max(p.miny - y, 0, y - p.maxy);
  const dz = Math.max(p.minz - z, 0, z - p.maxz);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function updateEllipsoidBounds(p: Prim, r: V3): void {
  const ex = Math.hypot(p.m00 * r[0], p.m10 * r[1], p.m20 * r[2]);
  const ey = Math.hypot(p.m01 * r[0], p.m11 * r[1], p.m21 * r[2]);
  const ez = Math.hypot(p.m02 * r[0], p.m12 * r[1], p.m22 * r[2]);
  p.minx = p.cx - ex;
  p.maxx = p.cx + ex;
  p.miny = p.cy - ey;
  p.maxy = p.cy + ey;
  p.minz = p.cz - ez;
  p.maxz = p.cz + ez;
}

function primDist(p: Prim, x: number, y: number, z: number): number {
  if (p.kind === 0) {
    let dx = x - p.cx;
    let dy = y - p.cy;
    let dz = z - p.cz;
    if (p.rotated) {
      const lx = p.m00 * dx + p.m01 * dy + p.m02 * dz;
      const ly = p.m10 * dx + p.m11 * dy + p.m12 * dz;
      const lz = p.m20 * dx + p.m21 * dy + p.m22 * dz;
      dx = lx;
      dy = ly;
      dz = lz;
    }
    const ax = dx * p.irx;
    const ay = dy * p.iry;
    const az = dz * p.irz;
    const bx = dx * p.irx2;
    const by = dy * p.iry2;
    const bz = dz * p.irz2;
    const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
    const k1 = Math.sqrt(bx * bx + by * by + bz * bz);
    if (k1 < 1e-12) return -p.rmin;
    return (k0 * (k0 - 1)) / k1;
  }
  // Rounded cone (Inigo Quilez exact formulation), r1 at a, r2 at b.
  const pax = x - p.ax;
  const pay = y - p.ay;
  const paz = z - p.az;
  const yy = pax * p.bax + pay * p.bay + paz * p.baz;
  const zz = yy - p.l2;
  const xvx = pax * p.l2 - p.bax * yy;
  const xvy = pay * p.l2 - p.bay * yy;
  const xvz = paz * p.l2 - p.baz * yy;
  const x2 = xvx * xvx + xvy * xvy + xvz * xvz;
  const y2 = yy * yy * p.l2;
  const z2 = zz * zz * p.l2;
  const kk = Math.sign(p.rr) * p.rr * p.rr * x2;
  if (Math.sign(zz) * p.a2 * z2 > kk) return Math.sqrt(x2 + z2) * p.il2 - p.r2;
  if (Math.sign(yy) * p.a2 * y2 < kk) return Math.sqrt(x2 + y2) * p.il2 - p.r1;
  return (Math.sqrt(x2 * p.a2 * p.il2) + yy * p.rr) * p.il2 - p.r1;
}

function combine(d: number, p: Prim, b: number): number {
  const k = p.k;
  if (!p.sub) {
    const h = k - Math.abs(d - b);
    return (d < b ? d : b) - (h > 0 ? (h * h * 0.25) / k : 0);
  }
  const nb = -b;
  const h = k - Math.abs(d - nb);
  return (d > nb ? d : nb) + (h > 0 ? (h * h * 0.25) / k : 0);
}

function clipFloor(d: number, y: number): number {
  const f = FLOOR_Y - y;
  const kf = 0.012;
  const h = kf - Math.abs(d - f);
  return (d > f ? d : f) + (h > 0 ? (h * h * 0.25) / kf : 0);
}

// ---------------------------------------------------------------------------
// Figure definition
// ---------------------------------------------------------------------------

function norm3(v: V3): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross3(a: V3, b: V3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function add3(a: V3, b: V3, s = 1): [number, number, number] {
  return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
}

function lerp3(a: V3, b: V3, t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

class FigureBuilder {
  readonly prims: Prim[] = [];

  ellipsoid(mask: number, c: V3, r: V3, k: number, sub = false): Prim {
    const p = new Prim();
    p.kind = 0;
    p.mask = mask;
    p.k = k;
    p.sub = sub;
    p.cx = c[0];
    p.cy = c[1];
    p.cz = c[2];
    p.irx = 1 / r[0];
    p.iry = 1 / r[1];
    p.irz = 1 / r[2];
    p.irx2 = 1 / (r[0] * r[0]);
    p.iry2 = 1 / (r[1] * r[1]);
    p.irz2 = 1 / (r[2] * r[2]);
    p.rmin = Math.min(r[0], r[1], r[2]);
    p.bx = c[0];
    p.by = c[1];
    p.bz = c[2];
    p.br = Math.max(r[0], r[1], r[2]);
    updateEllipsoidBounds(p, r);
    this.prims.push(p);
    return p;
  }

  /**
   * Oriented ellipsoid: radii r = [across, along, depth]; `along` is the long
   * axis direction, `depthHint` is projected orthogonal to it for the depth axis.
   */
  oriented(mask: number, c: V3, along: V3, depthHint: V3, r: V3, k: number, sub = false): Prim {
    const p = this.ellipsoid(mask, c, r, k, sub);
    const uy = norm3(along);
    const hd = dot3(depthHint, uy);
    const uz = norm3([depthHint[0] - uy[0] * hd, depthHint[1] - uy[1] * hd, depthHint[2] - uy[2] * hd]);
    const ux = cross3(uy, uz);
    p.rotated = true;
    p.m00 = ux[0];
    p.m01 = ux[1];
    p.m02 = ux[2];
    p.m10 = uy[0];
    p.m11 = uy[1];
    p.m12 = uy[2];
    p.m20 = uz[0];
    p.m21 = uz[1];
    p.m22 = uz[2];
    updateEllipsoidBounds(p, r);
    return p;
  }

  cone(mask: number, a: V3, b: V3, r1: number, r2: number, k: number, sub = false): Prim {
    const p = new Prim();
    p.kind = 1;
    p.mask = mask;
    p.k = k;
    p.sub = sub;
    p.ax = a[0];
    p.ay = a[1];
    p.az = a[2];
    p.bax = b[0] - a[0];
    p.bay = b[1] - a[1];
    p.baz = b[2] - a[2];
    p.l2 = p.bax * p.bax + p.bay * p.bay + p.baz * p.baz;
    p.rr = r1 - r2;
    p.a2 = p.l2 - p.rr * p.rr;
    p.il2 = 1 / p.l2;
    p.r1 = r1;
    p.r2 = r2;
    p.bx = (a[0] + b[0]) * 0.5;
    p.by = (a[1] + b[1]) * 0.5;
    p.bz = (a[2] + b[2]) * 0.5;
    p.br = Math.sqrt(p.l2) * 0.5 + Math.max(r1, r2);
    this.prims.push(p);
    return p;
  }

  field(x: number, y: number, z: number, mask: number): number {
    let d = 1e9;
    for (const p of this.prims) {
      if ((p.mask & mask) === 0) continue;
      d = combine(d, p, primDist(p, x, y, z));
    }
    return clipFloor(d, y);
  }

  /** First surface hit marching from `from` along unit `dir` (used for landmarks and relief placement). */
  surfaceAlong(from: V3, dir: V3, maxLen: number, mask: number): number {
    let t = 0;
    let prev = this.field(from[0], from[1], from[2], mask);
    if (prev <= 0) return 0;
    while (t < maxLen) {
      // Conservative sphere tracing (the ellipsoid field is only an approximate distance).
      const t2 = t + Math.max(prev * 0.6, 0.002);
      const v = this.field(from[0] + dir[0] * t2, from[1] + dir[1] * t2, from[2] + dir[2] * t2, mask);
      if (v <= 0) {
        let lo = t;
        let hi = t2;
        for (let i = 0; i < 18; i++) {
          const m = (lo + hi) * 0.5;
          const vm = this.field(from[0] + dir[0] * m, from[1] + dir[1] * m, from[2] + dir[2] * m, mask);
          if (vm > 0) lo = m;
          else hi = m;
        }
        return (lo + hi) * 0.5;
      }
      prev = v;
      t = t2;
    }
    return prev > 0 ? maxLen : 0;
  }

  frontZ(x: number, y: number, mask: number): number {
    return 0.7 - this.surfaceAlong([x, y, 0.7], [0, 0, -1], 1.4, mask);
  }

  backZ(x: number, y: number, mask: number): number {
    return -0.7 + this.surfaceAlong([x, y, -0.7], [0, 0, 1], 1.4, mask);
  }

  halfWidth(y: number, z: number, mask: number): number {
    return 0.95 - this.surfaceAlong([0.95, y, z], [-1, 0, 0], 0.95, mask);
  }
}

function buildFigure(): FigureBuilder {
  const f = new FigureBuilder();
  const T = MASK_TORSO;
  const H = MASK_HEAD;
  const A = MASK_ARM;
  const L = MASK_LEG;
  const sides = [-1, 1] as const;

  // --- Torso core -----------------------------------------------------------
  // Rib cage volume.
  f.ellipsoid(T, [0, 0.8, -0.012], [0.305, 0.33, 0.198], 0.05);
  // Shoulder girdle bridge between neck base and acromions.
  f.ellipsoid(T, [0, 1.012, -0.028], [0.28, 0.108, 0.14], 0.08);
  for (const s of sides) {
    // Pectoralis major.
    f.ellipsoid(T, [s * 0.13, 0.875, 0.09], [0.148, 0.104, 0.118], 0.07);
    // Pectoral fold into the axilla / front deltoid.
    f.cone(A, [s * 0.18, 0.93, 0.085], [s * 0.37, 0.965, 0.035], 0.064, 0.054, 0.06);
    // Trapezius slope from the neck to the acromion.
    f.cone(T, [s * 0.055, 1.215, -0.05], [s * 0.34, 1.07, -0.04], 0.056, 0.05, 0.08);
    // Acromion fill so the deltoid flows into the trapezius and clavicle.
    f.ellipsoid(T, [s * 0.335, 1.035, -0.012], [0.095, 0.065, 0.095], 0.07);
    // Deltoid cap.
    f.ellipsoid(A, [s * 0.405, 0.975, -0.006], [0.088, 0.152, 0.104], 0.07);
    // Latissimus dorsi (V taper).
    f.ellipsoid(T, [s * 0.18, 0.74, -0.06], [0.128, 0.23, 0.12], 0.07);
    // Scapula fullness.
    f.ellipsoid(T, [s * 0.122, 0.875, -0.15], [0.095, 0.12, 0.05], 0.07);
    // External oblique / iliac crest flank.
    f.ellipsoid(T, [s * 0.155, 0.31, -0.004], [0.085, 0.15, 0.12], 0.08);
  }
  // Abdomen.
  f.ellipsoid(T, [0, 0.47, -0.006], [0.225, 0.285, 0.165], 0.09);
  // Rectus abdominis band.
  f.ellipsoid(T, [0, 0.5, 0.085], [0.118, 0.28, 0.085], 0.06);
  // Pelvis.
  f.ellipsoid(T, [0, 0.14, -0.016], [0.262, 0.172, 0.165], 0.08);
  // Lower abdomen / pubic mound.
  f.ellipsoid(T, [0, 0.06, 0.066], [0.13, 0.1, 0.088], 0.06);
  f.ellipsoid(T, [0, -0.045, 0.1], [0.056, 0.068, 0.05], 0.045);
  for (const s of sides) {
    // Gluteus maximus.
    f.ellipsoid(T, [s * 0.102, 0.055, -0.085], [0.13, 0.152, 0.128], 0.06);
  }

  // --- Neck -----------------------------------------------------------------
  f.cone(T, [0, 1.08, -0.026], [0, 1.4, 0.004], 0.11, 0.093, 0.08);
  for (const s of sides) {
    // Sternocleidomastoid.
    f.cone(T, [s * 0.072, 1.405, -0.03], [s * 0.024, 1.13, 0.062], 0.023, 0.022, 0.04);
  }
  // Clavicles sit just under the skin as a soft ridge.
  const clavZ = f.frontZ(0.12, 1.105, T);
  for (const s of sides) {
    f.cone(T, [s * 0.035, 1.1, clavZ - 0.022], [s * 0.3, 1.112, clavZ - 0.07], 0.02, 0.018, 0.05);
  }

  // --- Head -----------------------------------------------------------------
  f.ellipsoid(H, [0, 1.585, -0.012], [0.142, 0.17, 0.168], 0.05);
  f.ellipsoid(H, [0, 1.47, 0.04], [0.118, 0.15, 0.135], 0.06);
  f.ellipsoid(H, [0, 1.4, 0.04], [0.104, 0.064, 0.115], 0.05);
  f.ellipsoid(H, [0, 1.36, 0.124], [0.04, 0.03, 0.035], 0.03);
  f.ellipsoid(H, [0, 1.575, 0.128], [0.1, 0.03, 0.045], 0.04);
  f.cone(H, [0, 1.55, 0.168], [0, 1.483, 0.192], 0.013, 0.021, 0.02);
  for (const s of sides) {
    f.ellipsoid(H, [s * 0.084, 1.4, -0.01], [0.036, 0.042, 0.05], 0.04);
    f.ellipsoid(H, [s * 0.08, 1.505, 0.108], [0.04, 0.03, 0.04], 0.03);
    // Ear.
    f.ellipsoid(H, [s * 0.142, 1.505, -0.016], [0.02, 0.052, 0.035], 0.015);
  }

  // --- Arms (relaxed, ~13 deg away from the torso, mild supination) ---------
  const deg = Math.PI / 180;
  for (const s of sides) {
    const shoulder: V3 = [s * 0.405, 1.02, -0.022];
    const upperDir = norm3([s * Math.sin(13 * deg), -Math.cos(13 * deg), -0.02]);
    const elbow = add3(shoulder, upperDir, 0.6);
    const foreDir = norm3([s * Math.sin(15.5 * deg), -Math.cos(15.5 * deg), 0.09]);
    const wrist = add3(elbow, foreDir, 0.5);
    const fwd: V3 = [0, 0, 1];

    f.cone(A, shoulder, elbow, 0.082, 0.057, 0.05);
    // Biceps and triceps.
    f.oriented(A, add3(lerp3(shoulder, elbow, 0.52), [-s * 0.004, 0, 0.03]), upperDir, fwd, [0.06, 0.17, 0.06], 0.045);
    f.oriented(A, add3(lerp3(shoulder, elbow, 0.42), [s * 0.006, 0, -0.03]), upperDir, fwd, [0.064, 0.19, 0.058], 0.045);
    f.ellipsoid(A, elbow, [0.05, 0.05, 0.05], 0.03);

    // Hand frame: thumb axis w points forward-outward, palm normal n medial-forward.
    const sup = 35 * deg;
    const d = foreDir;
    const w0: V3 = [s * Math.sin(sup), 0, Math.cos(sup)];
    const wd = dot3(w0, d);
    const w = norm3([w0[0] - d[0] * wd, w0[1] - d[1] * wd, w0[2] - d[2] * wd]);
    const n = norm3(cross3(s > 0 ? d : w, s > 0 ? w : d));

    f.cone(A, elbow, wrist, 0.056, 0.034, 0.04);
    f.oriented(A, lerp3(elbow, wrist, 0.28), d, n, [0.064, 0.17, 0.054], 0.045);
    f.oriented(A, wrist, d, n, [0.04, 0.04, 0.026], 0.03);

    // Palm, finger mass curled slightly toward the palm, thumb.
    f.oriented(A, add3(wrist, d, 0.088), d, n, [0.056, 0.082, 0.026], 0.03);
    const fingerDir = norm3(add3(d, n, 0.22));
    f.oriented(A, add3(add3(wrist, d, 0.222), n, 0.01), fingerDir, n, [0.05, 0.102, 0.02], 0.03);
    const thumbA = add3(add3(add3(wrist, d, 0.035), w, 0.034), n, 0.012);
    const thumbB = add3(add3(add3(wrist, d, 0.15), w, 0.066), n, 0.032);
    f.cone(A, thumbA, thumbB, 0.022, 0.0145, 0.02);
  }

  // --- Legs -----------------------------------------------------------------
  for (const s of sides) {
    const hip: V3 = [s * 0.15, 0.02, -0.005];
    const knee: V3 = [s * 0.14, -0.86, 0.025];
    const ankle: V3 = [s * 0.125, -1.6, -0.035];
    const thighDir = norm3([knee[0] - hip[0], knee[1] - hip[1], knee[2] - hip[2]]);
    const calfDir = norm3([ankle[0] - knee[0], ankle[1] - knee[1], ankle[2] - knee[2]]);
    const fwd: V3 = [0, 0, 1];

    f.cone(L, hip, knee, 0.135, 0.076, 0.08);
    // Quadriceps, vastus medialis, hamstrings, outer hip.
    f.oriented(L, add3(lerp3(hip, knee, 0.45), [s * 0.01, 0, 0.032]), thighDir, fwd, [0.108, 0.36, 0.1], 0.07);
    f.ellipsoid(L, [s * 0.1, -0.72, 0.058], [0.06, 0.09, 0.06], 0.04);
    f.oriented(L, add3(lerp3(hip, knee, 0.45), [0, 0, -0.04]), thighDir, fwd, [0.1, 0.3, 0.095], 0.06);
    f.ellipsoid(L, [s * 0.232, -0.04, 0.0], [0.07, 0.16, 0.1], 0.06);
    // Knee and patella.
    f.ellipsoid(L, add3(knee, [0, 0, 0.008]), [0.056, 0.066, 0.058], 0.03);
    f.ellipsoid(L, [s * 0.185, -0.6, 0.03], [0.06, 0.17, 0.07], 0.06);
    f.ellipsoid(L, add3(knee, [0, 0.012, 0.056]), [0.034, 0.04, 0.02], 0.03);
    // Lower leg and calf heads.
    f.cone(L, knee, ankle, 0.07, 0.04, 0.035);
    f.oriented(L, [s * 0.122, -1.06, -0.045], calfDir, fwd, [0.06, 0.17, 0.062], 0.06);
    f.oriented(L, [s * 0.164, -1.02, -0.035], calfDir, fwd, [0.05, 0.14, 0.055], 0.06);
    // Ankle, heel, foot, toes (slight outward yaw).
    f.ellipsoid(L, ankle, [0.048, 0.05, 0.045], 0.03);
    f.ellipsoid(L, [s * 0.125, -1.695, -0.075], [0.042, 0.045, 0.05], 0.04);
    const yaw = 8 * deg;
    const footDir: V3 = [s * Math.sin(yaw), 0, Math.cos(yaw)];
    f.oriented(L, [s * 0.14, -1.705, 0.12], footDir, [0, 1, 0], [0.052, 0.17, 0.04], 0.05);
    f.cone(L, ankle, [s * 0.15, -1.7, 0.2], 0.045, 0.03, 0.04);
    f.oriented(L, [s * 0.152, -1.722, 0.27], footDir, [0, 1, 0], [0.05, 0.05, 0.022], 0.03);
  }

  // --- Shallow relief carving, placed on the measured surface ---------------
  const torsoMask = T;
  const navelY = 0.38;
  const navelZ = f.frontZ(0, navelY, torsoMask);
  const spineZ = f.backZ(0, 0.64, torsoMask);
  const eyeZ = f.frontZ(0.05, 1.535, H);

  f.ellipsoid(T, [0, navelY, navelZ + 0.02 - 0.012], [0.016, 0.02, 0.02], 0.012, true);
  // Spinal furrow: one long shallow trough (a single primitive avoids double carving at joints).
  f.ellipsoid(T, [0, 0.64, spineZ - 0.04 + 0.007], [0.034, 0.44, 0.04], 0.04, true);
  for (const s of sides) {
    f.ellipsoid(H, [s * 0.05, 1.537, eyeZ + 0.024], [0.032, 0.022, 0.03], 0.025, true);
  }
  return f;
}

const FIGURE = buildFigure();

function measureLevel(y: number, mask: number): HumanShellTorsoLevel {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return {
    y,
    halfWidth: r(FIGURE.halfWidth(y, 0, mask)),
    frontZ: r(FIGURE.frontZ(0, y, mask)),
    backZ: r(FIGURE.backZ(0, y, mask)),
  };
}

function measureLandmarks(): HumanShellLandmarks {
  const upper = MASK_TORSO | MASK_HEAD;
  const lower = MASK_TORSO | MASK_LEG;
  const headTopY = 2.0 - FIGURE.surfaceAlong([0, 2.0, -0.01], [0, -1, 0], 1.0, MASK_HEAD);
  const shoulderY = 0.98;
  return {
    floorY: FLOOR_Y,
    headTopY: Math.round(headTopY * 1000) / 1000,
    chinY: 1.33,
    shoulderX: Math.round(FIGURE.halfWidth(shoulderY, -0.01, MASK_ALL) * 1000) / 1000,
    shoulderY,
    neck: measureLevel(1.24, upper),
    clavicle: measureLevel(1.1, upper),
    chest: measureLevel(0.86, MASK_TORSO),
    lowerRib: measureLevel(0.6, MASK_TORSO),
    waist: measureLevel(0.38, MASK_TORSO),
    hip: measureLevel(0.14, lower),
    crotch: measureLevel(-0.02, lower),
  };
}

/** Measured from the same SDF the mesh is extracted from (torso levels exclude the arms). */
export const HUMAN_LANDMARKS: HumanShellLandmarks = measureLandmarks();

// ---------------------------------------------------------------------------
// Sparse two-level surface nets polygonizer
// ---------------------------------------------------------------------------

interface ShellMeshData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  triangles: number;
  vertices: number;
  generationMs: number;
  phasesMs: number[];
  cellSize: number;
}

/** Grid cell size: desktop ~90k triangles; touch-first (Android) devices ~65k triangles. */
const CELL_DESKTOP = 0.0135;
const CELL_TOUCH = 0.0158;

function pickCellSize(): number {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      if (window.matchMedia('(pointer: coarse)').matches) return CELL_TOUCH;
    }
  } catch {
    // fall through to the desktop resolution
  }
  return CELL_DESKTOP;
}
const BLOCK = 4;
const BOUNDS_MIN: V3 = [-0.86, -1.765, -0.3];
const BOUNDS_MAX: V3 = [0.86, 1.8, 0.42];

const CORNER_OFFSETS: ReadonlyArray<V3> = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [1, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [0, 1, 1],
  [1, 1, 1],
];
const EDGES: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

let cachedMesh: ShellMeshData | null = null;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function polygonize(cell: number): ShellMeshData {
  const t0 = nowMs();
  const prims = FIGURE.prims;
  const h = cell;
  const B = BLOCK;
  const nbx = Math.ceil((BOUNDS_MAX[0] - BOUNDS_MIN[0]) / (h * B));
  const nby = Math.ceil((BOUNDS_MAX[1] - BOUNDS_MIN[1]) / (h * B));
  const nbz = Math.ceil((BOUNDS_MAX[2] - BOUNDS_MIN[2]) / (h * B));
  const nx = nbx * B;
  const ny = nby * B;
  const nz = nbz * B;
  const px = nx + 1;
  const py = ny + 1;
  const pz = nz + 1;
  const ox = BOUNDS_MIN[0];
  const oy = BOUNDS_MIN[1];
  const oz = BOUNDS_MIN[2];

  const field = new Float32Array(px * py * pz).fill(1);
  const evaluated = new Uint8Array(px * py * pz);
  const blockCount = nbx * nby * nbz;
  const blockState = new Int8Array(blockCount);
  const blockStart = new Int32Array(blockCount);
  const blockEnd = new Int32Array(blockCount);
  let candList = new Int32Array(1 << 18);
  let candLen = 0;

  const half = (B * h) / 2;
  const hd = Math.sqrt(3) * half;
  const band = 2 * h;
  const cullMargin = 0.03;

  const evalList = (x: number, y: number, z: number, s: number, e: number): number => {
    let d = 1e9;
    for (let i = s; i < e; i++) {
      const p = prims[candList[i]!]!;
      d = combine(d, p, primDist(p, x, y, z));
    }
    return clipFloor(d, y);
  };

  // Pass 1: classify blocks and collect per-block candidate primitives.
  // Super blocks (SB x SB x SB blocks) pre-filter the primitive list.
  const SB = 4;
  const sbHalf = half * SB;
  const sbHd = Math.sqrt(3) * sbHalf;
  const sbCand = new Int32Array(prims.length);
  for (let sk = 0; sk < nbz; sk += SB) {
    for (let sj = 0; sj < nby; sj += SB) {
      for (let si = 0; si < nbx; si += SB) {
        const scx = ox + si * B * h + sbHalf;
        const scy = oy + sj * B * h + sbHalf;
        const scz = oz + sk * B * h + sbHalf;
        let sbLen = 0;
        for (let pi = 0; pi < prims.length; pi++) {
          const p = prims[pi]!;
          if (primLowerBound(p, scx, scy, scz) - sbHd < band + p.k + cullMargin) sbCand[sbLen++] = pi;
        }
        for (let bk = sk; bk < Math.min(sk + SB, nbz); bk++) {
          for (let bj = sj; bj < Math.min(sj + SB, nby); bj++) {
            for (let bi = si; bi < Math.min(si + SB, nbx); bi++) {
              const b = bi + nbx * (bj + nby * bk);
              const cx = ox + bi * B * h + half;
              const cy = oy + bj * B * h + half;
              const cz = oz + bk * B * h + half;
              const s = candLen;
              blockStart[b] = s;
              if (candLen + sbLen > candList.length) {
                const nl = new Int32Array(candList.length * 2);
                nl.set(candList);
                candList = nl;
              }
              for (let q = 0; q < sbLen; q++) {
                const pi = sbCand[q]!;
                const p = prims[pi]!;
                if (primLowerBound(p, cx, cy, cz) - hd < band + p.k + cullMargin) candList[candLen++] = pi;
              }
              const e = candLen;
              blockEnd[b] = e;
              if (e === s) {
                blockState[b] = 1;
                continue;
              }
              const dc = evalList(cx, cy, cz, s, e);
              const lim = hd * 1.2 + h * 0.5;
              blockState[b] = dc > lim ? 1 : dc < -lim ? -1 : 0;
            }
          }
        }
      }
    }
  }

  const tPass1 = nowMs();
  // Pass 2: fill solid interior blocks, then evaluate surface blocks exactly.
  for (let bk = 0; bk < nbz; bk++) {
    for (let bj = 0; bj < nby; bj++) {
      for (let bi = 0; bi < nbx; bi++) {
        const b = bi + nbx * (bj + nby * bk);
        if (blockState[b] !== -1) continue;
        for (let k = bk * B; k <= bk * B + B; k++) {
          for (let j = bj * B; j <= bj * B + B; j++) {
            let idx = bi * B + px * (j + py * k);
            for (let i = 0; i <= B; i++, idx++) field[idx] = -1;
          }
        }
      }
    }
  }
  for (let bk = 0; bk < nbz; bk++) {
    for (let bj = 0; bj < nby; bj++) {
      for (let bi = 0; bi < nbx; bi++) {
        const b = bi + nbx * (bj + nby * bk);
        if (blockState[b] !== 0) continue;
        const s = blockStart[b]!;
        const e = blockEnd[b]!;
        for (let k = bk * B; k <= bk * B + B; k++) {
          const z = oz + k * h;
          for (let j = bj * B; j <= bj * B + B; j++) {
            const y = oy + j * h;
            let idx = bi * B + px * (j + py * k);
            for (let i = bi * B; i <= bi * B + B; i++, idx++) {
              if (evaluated[idx]) continue;
              evaluated[idx] = 1;
              field[idx] = evalList(ox + i * h, y, z, s, e);
            }
          }
        }
      }
    }
  }

  const tPass2 = nowMs();
  // Pass 3: one vertex per sign-changing cell.
  const cellVert = new Int32Array(nx * ny * nz).fill(-1);
  let vPos = new Float32Array(65536 * 3);
  let vCell = new Int32Array(65536);
  let vCount = 0;
  const cornerIdx = new Int32Array(8);
  for (let c = 0; c < 8; c++) {
    const o = CORNER_OFFSETS[c]!;
    cornerIdx[c] = o[0] + px * (o[1] + py * o[2]);
  }
  const vals = new Float64Array(8);
  for (let bk = 0; bk < nbz; bk++) {
    for (let bj = 0; bj < nby; bj++) {
      for (let bi = 0; bi < nbx; bi++) {
        if (blockState[bi + nbx * (bj + nby * bk)] !== 0) continue;
        for (let k = bk * B; k < bk * B + B; k++) {
          for (let j = bj * B; j < bj * B + B; j++) {
            for (let i = bi * B; i < bi * B + B; i++) {
              const base = i + px * (j + py * k);
              let mask = 0;
              for (let c = 0; c < 8; c++) {
                const v = field[base + cornerIdx[c]!]!;
                vals[c] = v;
                if (v < 0) mask |= 1 << c;
              }
              if (mask === 0 || mask === 255) continue;
              let sx = 0;
              let sy = 0;
              let sz = 0;
              let cnt = 0;
              for (let e = 0; e < 12; e++) {
                const ed = EDGES[e]!;
                const a = ed[0];
                const bb = ed[1];
                const va = vals[a]!;
                const vb = vals[bb]!;
                if (va < 0 === vb < 0) continue;
                const t = va / (va - vb);
                const oa = CORNER_OFFSETS[a]!;
                const ob = CORNER_OFFSETS[bb]!;
                sx += oa[0] + (ob[0] - oa[0]) * t;
                sy += oa[1] + (ob[1] - oa[1]) * t;
                sz += oa[2] + (ob[2] - oa[2]) * t;
                cnt++;
              }
              if (vCount * 3 + 3 > vPos.length) {
                const np = new Float32Array(vPos.length * 2);
                np.set(vPos);
                vPos = np;
                const nc = new Int32Array(vCell.length * 2);
                nc.set(vCell);
                vCell = nc;
              }
              vPos[vCount * 3] = ox + (i + sx / cnt) * h;
              vPos[vCount * 3 + 1] = oy + (j + sy / cnt) * h;
              vPos[vCount * 3 + 2] = oz + (k + sz / cnt) * h;
              vCell[vCount] = bi + nbx * (bj + nby * bk);
              cellVert[i + nx * (j + ny * k)] = vCount;
              vCount++;
            }
          }
        }
      }
    }
  }

  const tPass3 = nowMs();
  // Pass 4: project vertices onto the surface (one Newton step) and take SDF gradient normals.
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const eps = h * 0.3;
  for (let v = 0; v < vCount; v++) {
    const s = blockStart[vCell[v]!]!;
    const e = blockEnd[vCell[v]!]!;
    let x = vPos[v * 3]!;
    let y = vPos[v * 3 + 1]!;
    let z = vPos[v * 3 + 2]!;
    // Tetrahedral sampling: 4 evaluations give both the value and the gradient.
    const f1 = evalList(x + eps, y - eps, z - eps, s, e);
    const f2 = evalList(x - eps, y - eps, z + eps, s, e);
    const f3 = evalList(x - eps, y + eps, z - eps, s, e);
    const f4 = evalList(x + eps, y + eps, z + eps, s, e);
    const d0 = (f1 + f2 + f3 + f4) * 0.25;
    let gx = f1 - f2 - f3 + f4;
    let gy = -f1 - f2 + f3 + f4;
    let gz = -f1 + f2 - f3 + f4;
    const gl = Math.sqrt(gx * gx + gy * gy + gz * gz);
    if (gl > 1e-9) {
      gx /= gl;
      gy /= gl;
      gz /= gl;
      // gradient magnitude per unit length is gl / (4 eps)
      const slope = gl / (4 * eps);
      let step = d0 / Math.max(slope, 0.25);
      const maxStep = h * 0.75;
      if (step > maxStep) step = maxStep;
      else if (step < -maxStep) step = -maxStep;
      x -= gx * step;
      y -= gy * step;
      z -= gz * step;
    } else {
      gy = 1;
    }
    positions[v * 3] = x;
    positions[v * 3 + 1] = y;
    positions[v * 3 + 2] = z;
    normals[v * 3] = gx;
    normals[v * 3 + 1] = gy;
    normals[v * 3 + 2] = gz;
  }

  const tPass4 = nowMs();
  // Pass 5: quads across every sign-changing grid edge, oriented outward.
  let idxBuf = new Uint32Array(vCount * 6 + 6);
  let iCount = 0;
  const pushQuad = (a: number, b: number, c: number, d: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (iCount + 6 > idxBuf.length) {
      const ni = new Uint32Array(idxBuf.length * 2);
      ni.set(idxBuf);
      idxBuf = ni;
    }
    // Orientation from the face normal versus the averaged SDF normals.
    const ax = positions[a * 3]!;
    const ay = positions[a * 3 + 1]!;
    const az = positions[a * 3 + 2]!;
    const e1x = positions[b * 3]! - ax;
    const e1y = positions[b * 3 + 1]! - ay;
    const e1z = positions[b * 3 + 2]! - az;
    const e2x = positions[c * 3]! - ax;
    const e2y = positions[c * 3 + 1]! - ay;
    const e2z = positions[c * 3 + 2]! - az;
    const fnx = e1y * e2z - e1z * e2y;
    const fny = e1z * e2x - e1x * e2z;
    const fnz = e1x * e2y - e1y * e2x;
    const anx = normals[a * 3]! + normals[b * 3]! + normals[c * 3]! + normals[d * 3]!;
    const any = normals[a * 3 + 1]! + normals[b * 3 + 1]! + normals[c * 3 + 1]! + normals[d * 3 + 1]!;
    const anz = normals[a * 3 + 2]! + normals[b * 3 + 2]! + normals[c * 3 + 2]! + normals[d * 3 + 2]!;
    let q0 = a;
    let q1 = b;
    let q2 = c;
    let q3 = d;
    if (fnx * anx + fny * any + fnz * anz < 0) {
      q1 = d;
      q3 = b;
    }
    // Split along the shorter diagonal.
    const d02 =
      (positions[q0 * 3]! - positions[q2 * 3]!) ** 2 +
      (positions[q0 * 3 + 1]! - positions[q2 * 3 + 1]!) ** 2 +
      (positions[q0 * 3 + 2]! - positions[q2 * 3 + 2]!) ** 2;
    const d13 =
      (positions[q1 * 3]! - positions[q3 * 3]!) ** 2 +
      (positions[q1 * 3 + 1]! - positions[q3 * 3 + 1]!) ** 2 +
      (positions[q1 * 3 + 2]! - positions[q3 * 3 + 2]!) ** 2;
    if (d02 <= d13) {
      idxBuf[iCount++] = q0;
      idxBuf[iCount++] = q1;
      idxBuf[iCount++] = q2;
      idxBuf[iCount++] = q0;
      idxBuf[iCount++] = q2;
      idxBuf[iCount++] = q3;
    } else {
      idxBuf[iCount++] = q0;
      idxBuf[iCount++] = q1;
      idxBuf[iCount++] = q3;
      idxBuf[iCount++] = q1;
      idxBuf[iCount++] = q2;
      idxBuf[iCount++] = q3;
    }
  };
  const cv = (i: number, j: number, k: number) => cellVert[i + nx * (j + ny * k)]!;
  for (let k = 1; k < nz; k++) {
    for (let j = 1; j < ny; j++) {
      for (let i = 1; i < nx; i++) {
        const self = cellVert[i + nx * (j + ny * k)]!;
        if (self < 0) continue;
        const p0 = i + px * (j + py * k);
        const in0 = field[p0]! < 0;
        if (in0 !== field[p0 + 1]! < 0) {
          pushQuad(self, cv(i, j - 1, k), cv(i, j - 1, k - 1), cv(i, j, k - 1));
        }
        if (in0 !== field[p0 + px]! < 0) {
          pushQuad(self, cv(i - 1, j, k), cv(i - 1, j, k - 1), cv(i, j, k - 1));
        }
        if (in0 !== field[p0 + px * py]! < 0) {
          pushQuad(self, cv(i - 1, j, k), cv(i - 1, j - 1, k), cv(i, j - 1, k));
        }
      }
    }
  }

  const indices = idxBuf.slice(0, iCount);
  return {
    positions,
    normals,
    indices,
    triangles: iCount / 3,
    vertices: vCount,
    generationMs: Math.round((nowMs() - t0) * 10) / 10,
    cellSize: cell,
    phasesMs: [tPass1 - t0, tPass2 - tPass1, tPass3 - tPass2, tPass4 - tPass3, nowMs() - tPass4].map((v) => Math.round(v)),
  };
}

function getShellMesh(): ShellMeshData {
  if (!cachedMesh) cachedMesh = polygonize(pickCellSize());
  return cachedMesh;
}

// ---------------------------------------------------------------------------
// Frosted Fresnel glass material
// ---------------------------------------------------------------------------

interface ShellPalette {
  tint: number;
  shade: number;
  rim: number;
  sheen: number;
  centerAlpha: number;
  edgeAlpha: number;
  rimPower: number;
  sheenStrength: number;
  backTint: number;
  backCenterAlpha: number;
  backEdgeAlpha: number;
  contour: number;
  contourStrength: number;
  /** Thin deeper line just inside the rim. */
  line: number;
  lineStrength: number;
}

const LIGHT_PALETTE: ShellPalette = {
  tint: 0xecc9c0,
  shade: 0xdcb2a9,
  rim: 0xfff8f6,
  sheen: 0xffffff,
  centerAlpha: 0.2,
  edgeAlpha: 0.66,
  rimPower: 1.9,
  sheenStrength: 0.16,
  backTint: 0xebc2b9,
  backCenterAlpha: 0.07,
  backEdgeAlpha: 0.2,
  contour: 0xffffff,
  contourStrength: 0.95,
  line: 0xb68c86,
  lineStrength: 0.6,
};

const DARK_PALETTE: ShellPalette = {
  tint: 0x5a4d72,
  shade: 0x2c2440,
  rim: 0xd2c6ff,
  sheen: 0xe6deff,
  centerAlpha: 0.1,
  edgeAlpha: 0.6,
  rimPower: 2.1,
  sheenStrength: 0.12,
  backTint: 0x3a3150,
  backCenterAlpha: 0.07,
  backEdgeAlpha: 0.2,
  contour: 0xb9a9ff,
  contourStrength: 0.35,
  line: 0x2c2440,
  lineStrength: 0,
};

const SHELL_VERTEX = /* glsl */ `
varying vec3 vNormalV;
varying vec3 vViewPos;
void main() {
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mvPosition.xyz;
  vNormalV = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const SHELL_FRAGMENT = /* glsl */ `
uniform vec3 uTint;
uniform vec3 uShade;
uniform vec3 uRim;
uniform vec3 uSheen;
uniform float uCenterAlpha;
uniform float uEdgeAlpha;
uniform float uRimPower;
uniform float uSheenStrength;
uniform vec3 uContour;
uniform float uContourStrength;
uniform vec3 uLine;
uniform float uLineStrength;
varying vec3 vNormalV;
varying vec3 vViewPos;
void main() {
  vec3 N = normalize(vNormalV);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(-vViewPos);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - ndv, uRimPower);
  // Camera-relative soft studio light: key upper-front-right, fill left, sky dome.
  vec3 keyDir = normalize(vec3(0.45, 0.65, 0.62));
  vec3 fillDir = normalize(vec3(-0.6, 0.15, 0.55));
  float key = dot(N, keyDir) * 0.5 + 0.5;
  float fill = dot(N, fillDir) * 0.5 + 0.5;
  float sky = N.y * 0.5 + 0.5;
  float lit = clamp(0.58 * key + 0.22 * fill + 0.2 * sky, 0.0, 1.0);
  vec3 col = mix(uShade, uTint, smoothstep(0.15, 0.95, lit));
  // Broad satin sheen, deliberately wide so no hard hotspot appears.
  vec3 Hh = normalize(keyDir + V);
  float sheen = pow(clamp(dot(N, Hh), 0.0, 1.0), 14.0) * uSheenStrength;
  // Milky frosted band toward the silhouette, a thin deeper line just inside the rim
  // (keeps the edge legible on light grounds), then the bright rim at the very edge.
  col = mix(col, uRim, smoothstep(0.05, 0.7, fres));
  float innerLine = smoothstep(0.3, 0.55, fres) * (1.0 - smoothstep(0.62, 0.86, fres));
  col = mix(col, uLine, innerLine * uLineStrength);
  col = mix(col, uContour, smoothstep(0.66, 1.0, fres) * uContourStrength);
  col += uSheen * sheen;
  float alpha = mix(uCenterAlpha, uEdgeAlpha, fres) + sheen * 0.35;
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  #include <colorspace_fragment>
}
`;

function createShellMaterial(back: boolean, palette: ShellPalette): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTint: { value: new THREE.Color() },
      uShade: { value: new THREE.Color() },
      uRim: { value: new THREE.Color() },
      uSheen: { value: new THREE.Color() },
      uCenterAlpha: { value: 0 },
      uEdgeAlpha: { value: 0 },
      uRimPower: { value: 2 },
      uSheenStrength: { value: 0 },
      uContour: { value: new THREE.Color() },
      uContourStrength: { value: 0 },
      uLine: { value: new THREE.Color() },
      uLineStrength: { value: 0 },
    },
    vertexShader: SHELL_VERTEX,
    fragmentShader: SHELL_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: back ? THREE.BackSide : THREE.FrontSide,
    toneMapped: false,
  });
  mat.name = back ? 'HumanShellBackWall' : 'HumanShellFrontGlass';
  applyPalette(mat, back, palette);
  return mat;
}

function applyPalette(mat: THREE.ShaderMaterial, back: boolean, p: ShellPalette): void {
  const u = mat.uniforms;
  (u.uTint!.value as THREE.Color).setHex(back ? p.backTint : p.tint);
  (u.uShade!.value as THREE.Color).setHex(back ? p.backTint : p.shade);
  (u.uRim!.value as THREE.Color).setHex(p.rim);
  (u.uSheen!.value as THREE.Color).setHex(p.sheen);
  u.uCenterAlpha!.value = back ? p.backCenterAlpha : p.centerAlpha;
  u.uEdgeAlpha!.value = back ? p.backEdgeAlpha : p.edgeAlpha;
  u.uRimPower!.value = p.rimPower;
  u.uSheenStrength!.value = back ? 0 : p.sheenStrength;
  (u.uContour!.value as THREE.Color).setHex(p.contour);
  u.uContourStrength!.value = back ? p.contourStrength * 0.5 : p.contourStrength;
  (u.uLine!.value as THREE.Color).setHex(p.line);
  u.uLineStrength!.value = back ? 0 : p.lineStrength;
}

// ---------------------------------------------------------------------------
// Public builder
// ---------------------------------------------------------------------------

/**
 * Build the translucent human shell.
 * group.userData.shellStats = { triangles, vertices, generationMs, cached }.
 * Render orders: back wall 1 (before organs 2..6), front glass 10 (after organs).
 * Both meshes ignore raycasts so they never block organ picking.
 */
export function buildHumanShell(isDark: boolean): HumanShellHandle {
  const wasCached = cachedMesh !== null;
  const data = getShellMesh();

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const palette = isDark ? DARK_PALETTE : LIGHT_PALETTE;
  const backMat = createShellMaterial(true, palette);
  const frontMat = createShellMaterial(false, palette);

  const backMesh = new THREE.Mesh(geometry, backMat);
  backMesh.name = 'HumanShellBack';
  backMesh.renderOrder = 1;
  const frontMesh = new THREE.Mesh(geometry, frontMat);
  frontMesh.name = 'HumanShellFront';
  frontMesh.renderOrder = 10;
  // The shell never intercepts organ / hotspot picking.
  const noRaycast: THREE.Mesh['raycast'] = () => undefined;
  backMesh.raycast = noRaycast;
  frontMesh.raycast = noRaycast;

  const group = new THREE.Group();
  group.name = 'HumanShell';
  group.add(backMesh);
  group.add(frontMesh);
  group.userData.shellStats = {
    triangles: data.triangles,
    vertices: data.vertices,
    generationMs: data.generationMs,
    phasesMs: data.phasesMs,
    cellSize: data.cellSize,
    cached: wasCached,
  };

  let disposed = false;
  return {
    group,
    applyTheme(dark: boolean) {
      if (disposed) return;
      const p = dark ? DARK_PALETTE : LIGHT_PALETTE;
      applyPalette(backMat, true, p);
      applyPalette(frontMat, false, p);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      group.remove(backMesh);
      group.remove(frontMesh);
      group.removeFromParent();
      geometry.dispose();
      backMat.dispose();
      frontMat.dispose();
    },
  };
}
