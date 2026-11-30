/**
 * Procedural translucent anatomical organs for the 3D Body Atlas (ADR-13).
 *
 * Every organ is described as a signed distance field (smooth unions of
 * ellipsoids, round cones and swept tubes) and polygonized ONCE with a
 * narrow-band marching cubes pass. Vertex normals come from the analytic SDF
 * gradient (silky shading, no faceting) and a cheap SDF ambient-occlusion term
 * is baked into vertex colours so lobes, fissures and grooves stay readable
 * through the frosted-glass body shell.
 *
 * World frame (shared with the shell and the camera): floor y = -1.74, body
 * faces +Z, the character's left side is +X, thyroid ~y 1.18, chest ~y 0.78.
 *
 * Safety redlines kept here:
 * - Region codes are only thyroid | respiratory | cardiovascular | digestive |
 *   musculoskeletal. Metabolic indicators are a separate 2D capsule and are
 *   NEVER mapped to an organ (no pancreas is drawn or labelled).
 * - Kidneys, intestines and bladder are decorative context only: they are not
 *   in hitMeshes, carry no region code and get no hotspot.
 * - Pure procedural geometry: zero network requests, zero external assets.
 */
import * as THREE from 'three';
import { triTable } from 'three/examples/jsm/objects/MarchingCubes.js';
import { HUMAN_LANDMARKS } from './humanShell';

export type AnatomicalRegionCode =
  | 'thyroid'
  | 'respiratory'
  | 'cardiovascular'
  | 'digestive'
  | 'musculoskeletal';

export interface OrganMaterialBinding {
  code: AnatomicalRegionCode;
  materials: THREE.MeshPhysicalMaterial[];
  baseColorLight: THREE.Color;
  baseColorDark: THREE.Color;
  emissiveColor: THREE.Color;
  baseOpacity: number;
  activeOpacity: number;
  dimOpacity: number;
  currentOpacity: number;
  currentEmissive: number;
}

export interface OrganAnchorSpec {
  code: AnatomicalRegionCode;
  anchor: [number, number, number];
  normal: [number, number, number];
  focusTarget: [number, number, number];
  focusAzimuth: number;
  focusPolar: number;
  focusDistance: number;
}

type Vec3 = readonly [number, number, number];
type Sdf = (x: number, y: number, z: number) => number;
type TintFn = (x: number, y: number, z: number, out: number[]) => void;

// ---------------------------------------------------------------------------
// Scalar helpers
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Polynomial smooth minimum (organic blend radius k). */
function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** Smooth maximum, used for soft intersections and carving. */
function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

/** Approximate ellipsoid SDF (point given relative to the centre). */
function sdEllipsoid(
  px: number,
  py: number,
  pz: number,
  rx: number,
  ry: number,
  rz: number,
): number {
  const ax = px / rx;
  const ay = py / ry;
  const az = pz / rz;
  const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
  const bx = ax / rx;
  const by = ay / ry;
  const bz = az / rz;
  const k1 = Math.sqrt(bx * bx + by * by + bz * bz);
  if (k1 < 1e-12) return -Math.min(rx, ry, rz);
  return (k0 * (k0 - 1)) / k1;
}

function sdEllipsoidAt(
  x: number,
  y: number,
  z: number,
  c: Vec3,
  r: Vec3,
): number {
  return sdEllipsoid(x - c[0], y - c[1], z - c[2], r[0], r[1], r[2]);
}

// ---------------------------------------------------------------------------
// Round cone + swept tube SDF primitives
// ---------------------------------------------------------------------------

interface RoundCone {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  bax: number;
  bay: number;
  baz: number;
  l2: number;
  rr: number;
  a2: number;
  il2: number;
  r1: number;
  r2: number;
  cx: number;
  cy: number;
  cz: number;
  bound: number;
  degenerate: boolean;
}

function makeRoundCone(a: Vec3, b: Vec3, r1: number, r2: number): RoundCone {
  const bax = b[0] - a[0];
  const bay = b[1] - a[1];
  const baz = b[2] - a[2];
  const l2 = bax * bax + bay * bay + baz * baz;
  const rr = r1 - r2;
  const a2 = l2 - rr * rr;
  return {
    ax: a[0],
    ay: a[1],
    az: a[2],
    bx: b[0],
    by: b[1],
    bz: b[2],
    bax,
    bay,
    baz,
    l2,
    rr,
    a2,
    il2: l2 > 1e-14 ? 1 / l2 : 0,
    r1,
    r2,
    cx: (a[0] + b[0]) * 0.5,
    cy: (a[1] + b[1]) * 0.5,
    cz: (a[2] + b[2]) * 0.5,
    bound: Math.sqrt(l2) * 0.5 + Math.max(r1, r2),
    degenerate: l2 < 1e-12 || a2 <= 1e-12,
  };
}

/** Exact round-cone SDF (Inigo Quilez). */
function sdRoundCone(c: RoundCone, x: number, y: number, z: number): number {
  const pax = x - c.ax;
  const pay = y - c.ay;
  const paz = z - c.az;
  if (c.degenerate) {
    const qx = x - c.bx;
    const qy = y - c.by;
    const qz = z - c.bz;
    return Math.min(
      Math.sqrt(pax * pax + pay * pay + paz * paz) - c.r1,
      Math.sqrt(qx * qx + qy * qy + qz * qz) - c.r2,
    );
  }
  const yv = pax * c.bax + pay * c.bay + paz * c.baz;
  const zv = yv - c.l2;
  const xvx = pax * c.l2 - c.bax * yv;
  const xvy = pay * c.l2 - c.bay * yv;
  const xvz = paz * c.l2 - c.baz * yv;
  const x2 = xvx * xvx + xvy * xvy + xvz * xvz;
  const y2 = yv * yv * c.l2;
  const z2 = zv * zv * c.l2;
  const k = Math.sign(c.rr) * c.rr * c.rr * x2;
  if (Math.sign(zv) * c.a2 * z2 > k) return Math.sqrt(x2 + z2) * c.il2 - c.r2;
  if (Math.sign(yv) * c.a2 * y2 < k) return Math.sqrt(x2 + y2) * c.il2 - c.r1;
  return (Math.sqrt(x2 * c.a2 * c.il2) + yv * c.rr) * c.il2 - c.r1;
}

function makeConeSdf(a: Vec3, b: Vec3, r1: number, r2: number): Sdf {
  const cone = makeRoundCone(a, b, r1, r2);
  return (x, y, z) => sdRoundCone(cone, x, y, z);
}

function sampleControlRadius(radii: readonly number[], t: number): number {
  const n = radii.length;
  if (n === 1) return radii[0]!;
  const f = clamp(t, 0, 1) * (n - 1);
  const i = Math.min(n - 2, Math.floor(f));
  const u = f - i;
  const s = u * u * (3 - 2 * u);
  return radii[i]! + (radii[i + 1]! - radii[i]!) * s;
}

/**
 * Smooth swept tube through Catmull-Rom control points with a smoothly varying
 * radius, represented as a chain of exact round cones with AABB + per-segment
 * bounding-sphere culling.
 */
function makeTubeSdf(
  points: readonly Vec3[],
  radii: readonly number[],
  samples: number,
  radiusMod?: (t: number) => number,
): Sdf {
  const curve = new THREE.CatmullRomCurve3(
    points.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
    false,
    'centripetal',
  );
  const pts: Vec3[] = [];
  const rs: number[] = [];
  const tmp = new THREE.Vector3();
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    curve.getPoint(t, tmp);
    pts.push([tmp.x, tmp.y, tmp.z]);
    rs.push(sampleControlRadius(radii, t) * (radiusMod ? radiusMod(t) : 1));
  }
  const cones: RoundCone[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i]!;
    const r = rs[i]!;
    minX = Math.min(minX, p[0] - r);
    minY = Math.min(minY, p[1] - r);
    minZ = Math.min(minZ, p[2] - r);
    maxX = Math.max(maxX, p[0] + r);
    maxY = Math.max(maxY, p[1] + r);
    maxZ = Math.max(maxZ, p[2] + r);
    if (i < pts.length - 1) {
      cones.push(makeRoundCone(p, pts[i + 1]!, r, rs[i + 1]!));
    }
  }

  // Group consecutive cones into chunks with enclosing bounding spheres
  interface ConeChunk {
    cx: number;
    cy: number;
    cz: number;
    bound: number;
    start: number;
    end: number;
  }
  const chunkSize = 8;
  const chunks: ConeChunk[] = [];
  for (let start = 0; start < cones.length; start += chunkSize) {
    const end = Math.min(cones.length, start + chunkSize);
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = start; i < end; i += 1) {
      cx += cones[i]!.cx;
      cy += cones[i]!.cy;
      cz += cones[i]!.cz;
    }
    const n = end - start;
    cx /= n;
    cy /= n;
    cz /= n;
    let bound = 0;
    for (let i = start; i < end; i += 1) {
      const c = cones[i]!;
      const dist = Math.sqrt((c.cx - cx) ** 2 + (c.cy - cy) ** 2 + (c.cz - cz) ** 2);
      bound = Math.max(bound, dist + c.bound);
    }
    chunks.push({ cx, cy, cz, bound, start, end });
  }
  const chunkLower = new Float64Array(chunks.length);

  const evalChunk = (chunk: ConeChunk, x: number, y: number, z: number, best: number): number => {
    for (let i = chunk.start; i < chunk.end; i += 1) {
      const c = cones[i]!;
      const ex = x - c.cx;
      const ey = y - c.cy;
      const ez = z - c.cz;
      const lower = Math.sqrt(ex * ex + ey * ey + ez * ez) - c.bound;
      if (lower >= best) continue;
      const d = sdRoundCone(c, x, y, z);
      if (d < best) best = d;
    }
    return best;
  };

  return (x, y, z) => {
    const dx = Math.max(minX - x, 0, x - maxX);
    const dy = Math.max(minY - y, 0, y - maxY);
    const dz = Math.max(minZ - z, 0, z - maxZ);
    const boxDist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (boxDist > 0.04) return boxDist;
    let nearest = 0;
    for (let c = 0; c < chunks.length; c += 1) {
      const ch = chunks[c]!;
      const ex = x - ch.cx;
      const ey = y - ch.cy;
      const ez = z - ch.cz;
      const lower = Math.sqrt(ex * ex + ey * ey + ez * ez) - ch.bound;
      chunkLower[c] = lower;
      if (lower < chunkLower[nearest]!) nearest = c;
    }
    let best = evalChunk(chunks[nearest]!, x, y, z, Infinity);
    for (let c = 0; c < chunks.length; c += 1) {
      if (c === nearest || chunkLower[c]! >= best) continue;
      best = evalChunk(chunks[c]!, x, y, z, best);
    }
    return best;
  };
}

/** Wraps an SDF with a cheap bounding-box early-out (returns a lower bound far away). */
function boundSdf(sdf: Sdf, min: Vec3, max: Vec3, margin = 0.04): Sdf {
  return (x, y, z) => {
    const dx = Math.max(min[0] - x, 0, x - max[0]);
    const dy = Math.max(min[1] - y, 0, y - max[1]);
    const dz = Math.max(min[2] - z, 0, z - max[2]);
    const boxDist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (boxDist > margin) return boxDist;
    return sdf(x, y, z);
  };
}

// ---------------------------------------------------------------------------
// Narrow-band marching cubes polygonizer (SDF gradient normals + baked AO)
// ---------------------------------------------------------------------------

interface OrganMeshData {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
}

interface PolygonizeOptions {
  /** Strength of the baked SDF ambient occlusion (0 disables). */
  ao?: number;
  /** Characteristic AO probe distance in world units. */
  aoDistance?: number;
  /** Optional per-vertex colour multiplier (components <= 1). */
  tint?: TintFn;
}

/** Edge -> [corner dx, dy, dz, axis] in Paul Bourke corner order. */
const MC_EDGES: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 0, 0],
  [1, 0, 0, 1],
  [0, 1, 0, 0],
  [0, 0, 0, 1],
  [0, 0, 1, 0],
  [1, 0, 1, 1],
  [0, 1, 1, 0],
  [0, 0, 1, 1],
  [0, 0, 0, 2],
  [1, 0, 0, 2],
  [1, 1, 0, 2],
  [0, 1, 0, 2],
];

const MC_CORNERS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
];

function polygonizeSdf(
  sdf: Sdf,
  min: Vec3,
  max: Vec3,
  cell: number,
  options: PolygonizeOptions = {},
): OrganMeshData {
  const pad = cell * 2;
  const ox = min[0] - pad;
  const oy = min[1] - pad;
  const oz = min[2] - pad;
  const nx = Math.ceil((max[0] - min[0] + pad * 2) / cell) + 1;
  const ny = Math.ceil((max[1] - min[1] + pad * 2) / cell) + 1;
  const nz = Math.ceil((max[2] - min[2] + pad * 2) / cell) + 1;
  const nxy = nx * ny;
  const field = new Float32Array(nx * ny * nz);

  // Coarse pass, then exact evaluation only inside a narrow band near the surface
  const stride = 4;
  const cnx = Math.ceil((nx - 1) / stride) + 1;
  const cny = Math.ceil((ny - 1) / stride) + 1;
  const cnz = Math.ceil((nz - 1) / stride) + 1;
  const coarse = new Float32Array(cnx * cny * cnz);
  const coarseCell = cell * stride;
  for (let k = 0; k < cnz; k += 1) {
    for (let j = 0; j < cny; j += 1) {
      for (let i = 0; i < cnx; i += 1) {
        coarse[i + cnx * (j + cny * k)] = sdf(
          ox + i * coarseCell,
          oy + j * coarseCell,
          oz + k * coarseCell,
        );
      }
    }
  }
  const band = coarseCell * 1.2;
  for (let k = 0; k < nz; k += 1) {
    const ck = Math.min(cnz - 1, Math.round(k / stride));
    const z = oz + k * cell;
    for (let j = 0; j < ny; j += 1) {
      const cj = Math.min(cny - 1, Math.round(j / stride));
      const y = oy + j * cell;
      for (let i = 0; i < nx; i += 1) {
        const ci = Math.min(cnx - 1, Math.round(i / stride));
        const coarseValue = coarse[ci + cnx * (cj + cny * ck)]!;
        field[i + nx * (j + ny * k)] =
          Math.abs(coarseValue) < band ? sdf(ox + i * cell, y, z) : coarseValue;
      }
    }
  }

  const vertexMap = new Map<number, number>();
  const rawPositions: number[] = [];
  const rawIndices: number[] = [];
  const axisStep = [1, nx, nxy] as const;

  const vertexOnEdge = (i: number, j: number, k: number, e: number): number => {
    const def = MC_EDGES[e]!;
    const gi = i + def[0];
    const gj = j + def[1];
    const gk = k + def[2];
    const axis = def[3];
    const g = gi + nx * (gj + ny * gk);
    const key = g * 3 + axis;
    const cached = vertexMap.get(key);
    if (cached !== undefined) return cached;
    const va = field[g]!;
    const vb = field[g + axisStep[axis]!]!;
    const denom = va - vb;
    const t = Math.abs(denom) > 1e-12 ? clamp(va / denom, 0, 1) : 0.5;
    const id = rawPositions.length / 3;
    rawPositions.push(
      ox + (gi + (axis === 0 ? t : 0)) * cell,
      oy + (gj + (axis === 1 ? t : 0)) * cell,
      oz + (gk + (axis === 2 ? t : 0)) * cell,
    );
    vertexMap.set(key, id);
    return id;
  };

  const cornerValues = new Float32Array(8);
  for (let k = 0; k < nz - 1; k += 1) {
    for (let j = 0; j < ny - 1; j += 1) {
      for (let i = 0; i < nx - 1; i += 1) {
        let cubeIndex = 0;
        for (let c = 0; c < 8; c += 1) {
          const cd = MC_CORNERS[c]!;
          const v = field[i + cd[0] + nx * (j + cd[1] + ny * (k + cd[2]))]!;
          cornerValues[c] = v;
          if (v < 0) cubeIndex |= 1 << c;
        }
        if (cubeIndex === 0 || cubeIndex === 255) continue;
        const base = cubeIndex * 16;
        for (let t = 0; t < 15; t += 3) {
          const e0 = triTable[base + t]!;
          if (e0 === -1) break;
          const e1 = triTable[base + t + 1]!;
          const e2 = triTable[base + t + 2]!;
          rawIndices.push(
            vertexOnEdge(i, j, k, e0),
            vertexOnEdge(i, j, k, e1),
            vertexOnEdge(i, j, k, e2),
          );
        }
      }
    }
  }

  const vertexCount = rawPositions.length / 3;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);
  const eps = cell * 0.5;
  const aoStrength = options.ao ?? 0.42;
  const aoDist = options.aoDistance ?? 0.022;
  const aoProbes = [0.45, 1.2] as const;
  const aoWeights = [0.6, 0.4] as const;
  const tintOut = [1, 1, 1];

  for (let v = 0; v < vertexCount; v += 1) {
    let x = rawPositions[v * 3]!;
    let y = rawPositions[v * 3 + 1]!;
    let z = rawPositions[v * 3 + 2]!;
    // Tetrahedral SDF gradient (4 taps)
    const t0 = sdf(x + eps, y - eps, z - eps);
    const t1 = sdf(x - eps, y - eps, z + eps);
    const t2 = sdf(x - eps, y + eps, z - eps);
    const t3 = sdf(x + eps, y + eps, z + eps);
    let gx = t0 - t1 - t2 + t3;
    let gy = -t0 - t1 + t2 + t3;
    let gz = -t0 + t1 - t2 + t3;
    let gl = Math.sqrt(gx * gx + gy * gy + gz * gz);
    if (gl < 1e-12) {
      gx = 0;
      gy = 1;
      gz = 0;
      gl = 1;
    }
    gx /= gl;
    gy /= gl;
    gz /= gl;
    // One Newton step onto the exact iso-surface for a crisper silhouette
    const d = clamp((t0 + t1 + t2 + t3) * 0.25, -cell * 0.5, cell * 0.5);
    x -= gx * d;
    y -= gy * d;
    z -= gz * d;

    positions[v * 3] = x;
    positions[v * 3 + 1] = y;
    positions[v * 3 + 2] = z;
    normals[v * 3] = gx;
    normals[v * 3 + 1] = gy;
    normals[v * 3 + 2] = gz;

    let shade = 1;
    if (aoStrength > 0) {
      let occlusion = 0;
      for (let p = 0; p < aoProbes.length; p += 1) {
        const h = aoProbes[p]! * aoDist;
        const sample = sdf(x + gx * h, y + gy * h, z + gz * h);
        occlusion += (aoWeights[p]! * Math.max(0, h - sample)) / h;
      }
      shade = 1 - aoStrength * clamp(occlusion * 1.6, 0, 1);
    }
    tintOut[0] = 1;
    tintOut[1] = 1;
    tintOut[2] = 1;
    if (options.tint) options.tint(x, y, z, tintOut);
    colors[v * 3] = shade * tintOut[0]!;
    colors[v * 3 + 1] = shade * tintOut[1]!;
    colors[v * 3 + 2] = shade * tintOut[2]!;
  }

  // Consistent outward winding (compare face normal with SDF gradient)
  const triCount = rawIndices.length / 3;
  for (let t = 0; t < triCount; t += 1) {
    const a = rawIndices[t * 3]!;
    const b = rawIndices[t * 3 + 1]!;
    const c = rawIndices[t * 3 + 2]!;
    const abx = positions[b * 3]! - positions[a * 3]!;
    const aby = positions[b * 3 + 1]! - positions[a * 3 + 1]!;
    const abz = positions[b * 3 + 2]! - positions[a * 3 + 2]!;
    const acx = positions[c * 3]! - positions[a * 3]!;
    const acy = positions[c * 3 + 1]! - positions[a * 3 + 1]!;
    const acz = positions[c * 3 + 2]! - positions[a * 3 + 2]!;
    const fx = aby * acz - abz * acy;
    const fy = abz * acx - abx * acz;
    const fz = abx * acy - aby * acx;
    const nxs = normals[a * 3]! + normals[b * 3]! + normals[c * 3]!;
    const nys = normals[a * 3 + 1]! + normals[b * 3 + 1]! + normals[c * 3 + 1]!;
    const nzs = normals[a * 3 + 2]! + normals[b * 3 + 2]! + normals[c * 3 + 2]!;
    if (fx * nxs + fy * nys + fz * nzs < 0) {
      rawIndices[t * 3 + 1] = c;
      rawIndices[t * 3 + 2] = b;
    }
  }

  // Back-to-front triangle order (viewed from +Z) so self-overlapping
  // translucent parts (e.g. the aorta behind the heart) blend predictably.
  const order = new Array<number>(triCount);
  const depth = new Float32Array(triCount);
  for (let t = 0; t < triCount; t += 1) {
    order[t] = t;
    depth[t] =
      positions[rawIndices[t * 3]! * 3 + 2]! +
      positions[rawIndices[t * 3 + 1]! * 3 + 2]! +
      positions[rawIndices[t * 3 + 2]! * 3 + 2]!;
  }
  order.sort((p, q) => depth[p]! - depth[q]!);
  const indices = new Uint32Array(triCount * 3);
  for (let t = 0; t < triCount; t += 1) {
    const src = order[t]!;
    indices[t * 3] = rawIndices[src * 3]!;
    indices[t * 3 + 1] = rawIndices[src * 3 + 1]!;
    indices[t * 3 + 2] = rawIndices[src * 3 + 2]!;
  }

  return { positions, normals, colors, indices };
}

function sdfGradient(sdf: Sdf, x: number, y: number, z: number): Vec3 {
  const e = 0.0015;
  const gx = sdf(x + e, y, z) - sdf(x - e, y, z);
  const gy = sdf(x, y + e, z) - sdf(x, y - e, z);
  const gz = sdf(x, y, z + e) - sdf(x, y, z - e);
  const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
  return [gx / l, gy / l, gz / l];
}

/** March a ray along +/-Z until it touches the SDF surface. */
function raymarchZ(sdf: Sdf, x: number, y: number, fromFront: boolean): Vec3 {
  const dir = fromFront ? -1 : 1;
  let z = fromFront ? 0.6 : -0.6;
  for (let i = 0; i < 600; i += 1) {
    const d = sdf(x, y, z);
    if (d < 0.0004) break;
    z += dir * Math.max(d * 0.85, 0.0006);
    if (Math.abs(z) > 0.7) break;
  }
  return [x, y, z];
}

// ---------------------------------------------------------------------------
// Torso cavity frame (fitted to the glass shell, see bodyAtlas/humanShell.ts)
// ---------------------------------------------------------------------------

interface CavitySection {
  y: number;
  halfX: number;
  frontZ: number;
  backZ: number;
}

/** Inner torso envelope by height (front / back skin z at x = 0), measured from the shell. */
const CAVITY: readonly CavitySection[] = (() => {
  const L = HUMAN_LANDMARKS;
  const levels = [L.crotch, L.hip, L.waist, L.lowerRib, L.chest, L.clavicle, L.neck];
  const out: CavitySection[] = levels.map((lvl) => ({
    y: lvl.y,
    halfX: lvl.halfWidth,
    frontZ: lvl.frontZ,
    backZ: lvl.backZ,
  }));
  const neck = L.neck;
  out.push({ y: neck.y + 0.1, halfX: neck.halfWidth, frontZ: neck.frontZ, backZ: neck.backZ });
  return out.sort((a, b) => a.y - b.y);
})();

function sampleCavity(y: number): CavitySection {
  const n = CAVITY.length;
  const first = CAVITY[0]!;
  const last = CAVITY[n - 1]!;
  if (y <= first.y) return first;
  if (y >= last.y) return last;
  let i = 0;
  while (i < n - 2 && y > CAVITY[i + 1]!.y) i += 1;
  const s0 = CAVITY[Math.max(0, i - 1)]!;
  const s1 = CAVITY[i]!;
  const s2 = CAVITY[i + 1]!;
  const s3 = CAVITY[Math.min(n - 1, i + 2)]!;
  const u = (y - s1.y) / (s2.y - s1.y);
  const cr = (p0: number, p1: number, p2: number, p3: number): number => {
    const u2 = u * u;
    const u3 = u2 * u;
    return (
      0.5 *
      (2 * p1 +
        (-p0 + p2) * u +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
        (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
    );
  };
  return {
    y,
    halfX: cr(s0.halfX, s1.halfX, s2.halfX, s3.halfX),
    frontZ: cr(s0.frontZ, s1.frontZ, s2.frontZ, s3.frontZ),
    backZ: cr(s0.backZ, s1.backZ, s2.backZ, s3.backZ),
  };
}

// ---------------------------------------------------------------------------
// Spine layout (musculoskeletal) derived from the cavity back surface
// ---------------------------------------------------------------------------

/** Unit vertebra: body radius ~0.034 (x) / 0.028 (z); spinous tip offset. */
const VERTEBRA_TIP_LOCAL: Vec3 = [0, -0.027, -0.0795];
const VERTEBRA_BODY_HALF_HEIGHT = 0.016;

interface VertebraLevel {
  y: number;
  s: number;
  depthScale: number;
  spacing: number;
}

const VERTEBRA_LEVELS: readonly VertebraLevel[] = (() => {
  const out: VertebraLevel[] = [];
  for (let i = 0; i < 7; i += 1) {
    out.push({ y: 1.31 - i * 0.034, s: 0.64 + i * 0.022, depthScale: 0.6 + i * 0.03, spacing: 0.034 });
  }
  for (let i = 0; i < 12; i += 1) {
    out.push({ y: 1.07 - i * 0.05, s: 0.86 + i * 0.018, depthScale: 0.86 + i * 0.012, spacing: 0.05 });
  }
  for (let i = 0; i < 5; i += 1) {
    out.push({ y: 0.452 - i * 0.064, s: 1.1 + i * 0.04, depthScale: 0.8 - i * 0.02, spacing: 0.064 });
  }
  return out;
})();

function vertebraDepthScaleAt(y: number): number {
  const n = VERTEBRA_LEVELS.length;
  const first = VERTEBRA_LEVELS[0]!;
  const last = VERTEBRA_LEVELS[n - 1]!;
  if (y >= first.y) return first.depthScale;
  if (y <= last.y) return last.depthScale;
  for (let i = 0; i < n - 1; i += 1) {
    const a = VERTEBRA_LEVELS[i]!;
    const b = VERTEBRA_LEVELS[i + 1]!;
    if (y <= a.y && y >= b.y) {
      const u = (a.y - y) / (a.y - b.y);
      return a.depthScale + (b.depthScale - a.depthScale) * u;
    }
  }
  return last.depthScale;
}

/** Vertebral body centre z: spinous tips keep a safe margin from the back skin. */
function spineCenterZRaw(y: number): number {
  const sec = sampleCavity(y);
  const tipDepth = -VERTEBRA_TIP_LOCAL[2] * vertebraDepthScaleAt(y);
  // Extra margin in the lumbar lordosis hollow between the waist and hip levels
  const z = sec.backZ + 0.04 + 0.03 * Math.exp(-Math.pow((y - 0.28) / 0.09, 2)) + tipDepth;
  const mid = (sec.frontZ + sec.backZ) * 0.5;
  return Math.min(z, mid - 0.02);
}

function spineCenterZ(y: number): number {
  return (
    spineCenterZRaw(y - 0.06) * 0.25 +
    spineCenterZRaw(y) * 0.5 +
    spineCenterZRaw(y + 0.06) * 0.25
  );
}

interface VertebraPlacement {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
  tip: THREE.Vector3;
  s: number;
  spacing: number;
}

function computeVertebraPlacements(): VertebraPlacement[] {
  const up = new THREE.Vector3(0, 1, 0);
  const h = 0.02;
  return VERTEBRA_LEVELS.map((lvl) => {
    const position = new THREE.Vector3(0, lvl.y, spineCenterZ(lvl.y));
    const tangent = new THREE.Vector3(
      0,
      2 * h,
      spineCenterZ(lvl.y + h) - spineCenterZ(lvl.y - h),
    ).normalize();
    const quaternion = new THREE.Quaternion().setFromUnitVectors(up, tangent);
    const sy = (lvl.spacing * 0.7) / (VERTEBRA_BODY_HALF_HEIGHT * 2);
    const scale = new THREE.Vector3(lvl.s, sy, lvl.depthScale);
    const tip = new THREE.Vector3(
      VERTEBRA_TIP_LOCAL[0] * scale.x,
      VERTEBRA_TIP_LOCAL[1] * scale.y,
      VERTEBRA_TIP_LOCAL[2] * scale.z,
    )
      .applyQuaternion(quaternion)
      .add(position);
    return { position, quaternion, scale, tip, s: lvl.s, spacing: lvl.spacing };
  });
}

// ---------------------------------------------------------------------------
// Organ signed distance fields (world coordinates)
// ---------------------------------------------------------------------------

interface OrganSdfSet {
  airway: Sdf;
  thyroid: Sdf;
  heart: Sdf;
  heartBody: Sdf;
  liver: Sdf;
  stomach: Sdf;
  lungRight: Sdf;
  lungLeft: Sdf;
  kidneyRight: Sdf;
  kidneyLeft: Sdf;
  intestine: Sdf;
  bladder: Sdf;
  vertebra: Sdf;
  sacrum: Sdf;
  spineProxy: Sdf;
}

const HEART_BASE: Vec3 = [0.0, 0.845, 0.036];
const HEART_APEX: Vec3 = [0.116, 0.674, 0.1];

function createOrganSdfs(): OrganSdfSet {
  // --- Airway: trachea with cartilage rings + primary bronchi -------------
  const trachea = makeTubeSdf(
    [
      [0, 1.31, 0.03],
      [0, 1.19, 0.025],
      [0, 1.05, -0.006],
      [0, 0.935, -0.035],
    ],
    [0.02, 0.021, 0.021, 0.02],
    24,
  );
  const bronchusRight = makeTubeSdf(
    [
      [0, 0.945, -0.035],
      [-0.058, 0.895, -0.04],
      [-0.105, 0.862, -0.045],
      [-0.135, 0.828, -0.046],
    ],
    [0.017, 0.015, 0.012, 0.0085],
    20,
  );
  const bronchusLeft = makeTubeSdf(
    [
      [0, 0.945, -0.035],
      [0.068, 0.902, -0.043],
      [0.118, 0.872, -0.049],
      [0.145, 0.84, -0.05],
    ],
    [0.016, 0.014, 0.0115, 0.008],
    20,
  );
  const airway: Sdf = (x, y, z) => {
    let d = trachea(x, y, z);
    if (y > 0.96 && y < 1.28 && d < 0.02) {
      const phase = Math.cos(((y - 0.96) / 0.0255) * Math.PI * 2);
      const ring = Math.pow(0.5 + 0.5 * phase, 3);
      // Rings wrap the front and sides; the posterior trachealis stays smooth
      const front = smoothstep(-0.03, 0.0, z - (0.025 + (y - 1.19) * 0.25));
      d -= 0.0026 * ring * (0.35 + 0.65 * front);
    }
    d = smin(d, bronchusRight(x, y, z), 0.012);
    d = smin(d, bronchusLeft(x, y, z), 0.012);
    return d;
  };

  // --- Thyroid: butterfly lobes + isthmus hugging the trachea --------------
  const isthmus = makeConeSdf([-0.027, 1.158, 0.056], [0.027, 1.158, 0.056], 0.0095, 0.0095);
  const thyroid: Sdf = (x, y, z) => {
    let d = Infinity;
    for (const side of [-1, 1] as const) {
      const px = x - side * 0.037;
      const py = y - 1.178;
      const pz = z - 0.042;
      const a = side * 0.24;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const lx = px * ca + py * sa;
      const ly = -px * sa + py * ca;
      const taper = 1 - 0.38 * smoothstep(0.0, 0.042, ly);
      const lobe = sdEllipsoid(lx, ly, pz, 0.02 * taper, 0.044, 0.018 * taper);
      d = smin(d, lobe, 0.01);
    }
    d = smin(d, isthmus(x, y, z), 0.014);
    d = smax(d, -(trachea(x, y, z) - 0.004), 0.008);
    return d;
  };

  // --- Heart: ventricles, atria, auricles, grooves + great vessels -------
  const ventricles = makeRoundCone(HEART_BASE, HEART_APEX, 0.086, 0.024);
  const axisX = HEART_APEX[0] - HEART_BASE[0];
  const axisY = HEART_APEX[1] - HEART_BASE[1];
  const axisZ = HEART_APEX[2] - HEART_BASE[2];
  const axisLen = Math.sqrt(axisX * axisX + axisY * axisY + axisZ * axisZ);
  const ax = axisX / axisLen;
  const ay = axisY / axisLen;
  const az = axisZ / axisLen;
  // Interventricular plane: contains the long axis and the viewing direction
  const ivLen = Math.sqrt(ay * ay + ax * ax);
  const ivx = ay / ivLen;
  const ivy = -ax / ivLen;

  const heartBodyUnit: Sdf = (x, y, z) => {
    let d = sdRoundCone(ventricles, x, y, z);
    d = smin(d, sdEllipsoidAt(x, y, z, [0.05, 0.765, 0.064], [0.088, 0.078, 0.07]), 0.05);
    d = smin(d, sdEllipsoidAt(x, y, z, [0.016, 0.765, 0.097], [0.074, 0.062, 0.042]), 0.035);
    d = smin(d, sdEllipsoidAt(x, y, z, [-0.062, 0.815, 0.045], [0.046, 0.058, 0.048]), 0.03);
    d = smin(d, sdEllipsoidAt(x, y, z, [-0.036, 0.884, 0.083], [0.028, 0.02, 0.022]), 0.02);
    d = smin(d, sdEllipsoidAt(x, y, z, [0.02, 0.862, -0.008], [0.055, 0.036, 0.034]), 0.03);
    d = smin(d, sdEllipsoidAt(x, y, z, [0.088, 0.866, 0.056], [0.028, 0.019, 0.024]), 0.018);

    const px = x - HEART_BASE[0];
    const py = y - HEART_BASE[1];
    const pz = z - HEART_BASE[2];
    const along = px * ax + py * ay + pz * az;
    // Coronary (atrioventricular) sulcus
    d += 0.0048 * Math.exp(-Math.pow((along - 0.047) / 0.0095, 2));
    // Anterior interventricular groove on the sternocostal surface
    const ivDist = px * ivx + py * ivy - 0.012;
    const ivWeight =
      smoothstep(0.045, 0.095, z) *
      smoothstep(0.03, 0.07, along) *
      (1 - smoothstep(0.19, 0.235, along));
    d += 0.0046 * Math.exp(-Math.pow(ivDist / 0.0085, 2)) * ivWeight;
    return d;
  };
  // Slightly enlarged and seated a touch deeper for a prominent, readable heart
  const heartScale = 1.08;
  const heartPivot: Vec3 = [0.03, 0.78, 0.06];
  const heartShiftZ = -0.008;
  const heartBody: Sdf = (x, y, z) =>
    heartBodyUnit(
      heartPivot[0] + (x - heartPivot[0]) / heartScale,
      heartPivot[1] + (y - heartPivot[1]) / heartScale,
      heartPivot[2] + (z - heartShiftZ - heartPivot[2]) / heartScale,
    ) * heartScale;

  const aortaZ = (y: number): number => spineCenterZ(y) + 0.036;
  const aorta = makeTubeSdf(
    [
      [0.0, 0.83, 0.06],
      [-0.008, 0.9, 0.075],
      [0.0, 0.975, 0.076],
      [0.03, 1.03, 0.048],
      [0.066, 1.018, -0.008],
      [0.07, 0.96, Math.max(aortaZ(0.96), -0.075)],
      [0.062, 0.86, Math.max(aortaZ(0.86), -0.08)],
      [0.058, 0.72, Math.max(aortaZ(0.72), -0.08)],
      [0.048, 0.56, Math.max(aortaZ(0.56), -0.08)],
    ],
    [0.029, 0.03, 0.029, 0.027, 0.025, 0.023, 0.021, 0.02, 0.017],
    56,
  );
  const brachiocephalic = makeTubeSdf(
    [
      [0.004, 1.03, 0.064],
      [-0.024, 1.07, 0.05],
      [-0.044, 1.104, 0.046],
    ],
    [0.015, 0.013, 0.0115],
    14,
  );
  const leftCarotid = makeTubeSdf(
    [
      [0.03, 1.04, 0.046],
      [0.035, 1.08, 0.042],
      [0.037, 1.112, 0.042],
    ],
    [0.011, 0.01, 0.0092],
    12,
  );
  const leftSubclavian = makeTubeSdf(
    [
      [0.058, 1.03, 0.012],
      [0.08, 1.066, 0.0],
      [0.11, 1.084, -0.01],
    ],
    [0.011, 0.01, 0.0088],
    12,
  );
  const pulmonaryTrunk = makeTubeSdf(
    [
      [0.03, 0.84, 0.1],
      [0.042, 0.91, 0.096],
      [0.055, 0.955, 0.062],
      [0.06, 0.966, 0.032],
    ],
    [0.026, 0.025, 0.023, 0.02],
    20,
  );
  const leftPulmonary = makeTubeSdf(
    [
      [0.06, 0.966, 0.032],
      [0.1, 0.955, 0.002],
      [0.134, 0.934, -0.02],
    ],
    [0.017, 0.015, 0.012],
    14,
  );
  const rightPulmonary = makeTubeSdf(
    [
      [0.05, 0.962, 0.036],
      [0.0, 0.935, 0.016],
      [-0.06, 0.92, -0.004],
      [-0.11, 0.905, -0.02],
    ],
    [0.016, 0.016, 0.015, 0.0115],
    20,
  );
  const superiorVenaCava = makeTubeSdf(
    [
      [-0.06, 0.83, 0.05],
      [-0.062, 0.92, 0.052],
      [-0.056, 1.03, 0.048],
    ],
    [0.022, 0.021, 0.019],
    16,
  );
  const heart: Sdf = boundSdf((x, y, z) => {
    let d = heartBody(x, y, z);
    d = smin(d, aorta(x, y, z), 0.016);
    d = smin(d, pulmonaryTrunk(x, y, z), 0.014);
    d = smin(d, superiorVenaCava(x, y, z), 0.014);
    d = smin(d, rightPulmonary(x, y, z), 0.01);
    d = smin(d, leftPulmonary(x, y, z), 0.01);
    d = smin(d, brachiocephalic(x, y, z), 0.01);
    d = smin(d, leftCarotid(x, y, z), 0.008);
    d = smin(d, leftSubclavian(x, y, z), 0.008);
    return d;
  }, [-0.14, 0.52, -0.13], [0.2, 1.15, 0.18]);
  // Mediastinal envelope used to carve the lungs (pulmonary arteries and arch
  // branches are allowed to run into the hilum / apex, as in real anatomy)
  const heartCarve: Sdf = boundSdf((x, y, z) => {
    let d = heartBody(x, y, z);
    d = smin(d, aorta(x, y, z), 0.016);
    d = smin(d, pulmonaryTrunk(x, y, z), 0.014);
    d = smin(d, superiorVenaCava(x, y, z), 0.014);
    return d;
  }, [-0.14, 0.52, -0.13], [0.2, 1.15, 0.18]);

  // --- Liver: wedge with dome, left lobe, sharp inferior border ----------
  const liver: Sdf = boundSdf((x, y, z) => {
    // Flatten the anterolateral surface under the costal margin
    const zz = z > 0 ? z * (1 + 0.48 * smoothstep(0.08, 0.21, -x)) : z;
    let d = sdEllipsoidAt(x, y, zz, [-0.107, 0.54, 0.012], [0.106, 0.095, 0.108]);
    d = smin(d, sdEllipsoidAt(x, y, zz, [0.0, 0.576, 0.052], [0.118, 0.044, 0.058]), 0.07);
    const lineY = 0.452 + (x + 0.23) * 0.29 - z * 0.3;
    d = smax(d, (lineY - y) * 0.92, 0.028);
    // Falciform notch between the right and left lobes
    d += 0.0042 * Math.exp(-Math.pow((x + 0.022) / 0.0095, 2)) * smoothstep(0.03, 0.1, z);
    return d;
  }, [-0.255, 0.42, -0.11], [0.13, 0.65, 0.14]);

  // --- Stomach: J-shaped tube + fundus dome, impressed by the liver -------
  const stomachTube = makeTubeSdf(
    [
      [0.04, 0.648, -0.012],
      [0.068, 0.605, -0.012],
      [0.11, 0.578, -0.018],
      [0.14, 0.512, 0.0],
      [0.136, 0.44, 0.022],
      [0.1, 0.386, 0.05],
      [0.048, 0.38, 0.064],
      [0.006, 0.404, 0.06],
      [-0.03, 0.43, 0.05],
      [-0.054, 0.4, 0.04],
      [-0.06, 0.34, 0.034],
    ],
    [0.013, 0.03, 0.05, 0.06, 0.058, 0.046, 0.034, 0.022, 0.019, 0.017, 0.015],
    64,
  );
  const stomach: Sdf = boundSdf((x, y, z) => {
    let d = stomachTube(x, y, z);
    d = smin(d, sdEllipsoidAt(x, y, z, [0.1, 0.585, -0.024], [0.052, 0.044, 0.049]), 0.04);
    if (d < 0.025) d = smax(d, -(liver(x, y, z) - 0.006), 0.012);
    return d;
  }, [-0.09, 0.3, -0.09], [0.22, 0.67, 0.13]);

  // --- Spine proxy (keeps lungs out of the paravertebral gutter) ---------
  const spineProxyTube = makeTubeSdf(
    [1.1, 0.95, 0.8, 0.65, 0.5].map((y) => [0, y, spineCenterZ(y) - 0.02] as Vec3),
    [0.05, 0.054, 0.056, 0.058, 0.058],
    24,
  );
  const spineProxy: Sdf = (x, y, z) => spineProxyTube(x, y, z);

  // --- Lungs: costal convexity, mediastinal flat, diaphragm base, fissures
  const makeLung = (side: -1 | 1): Sdf => {
    const medial = side < 0 ? 0.042 : 0.05;
    const domeY = side < 0 ? 0.47 : 0.458;
    const neighbour = side < 0 ? liver : stomach;
    return (x, y, z) => {
      const u = side * x;
      // Rounded apex with broad upper lobes under the clavicles
      const apexK = smoothstep(0.92, 1.09, y);
      const uu = 0.158 + (u - 0.158) / ((1 - 0.34 * apexK) * (1 - 0.1 * smoothstep(0.8, 0.62, y)));
      // Flatten the anterolateral surface to follow the rib cage curvature
      const lat = smoothstep(0.1, 0.25, u);
      const zz = z > 0 ? z * (1 + lat * (0.34 + 0.14 * smoothstep(0.8, 0.64, y))) : z;
      let d = sdEllipsoid(uu - 0.158, y - 0.83, zz + 0.008, 0.126, 0.258, 0.118);
      d = smin(d, sdEllipsoid(u - 0.155, y - 0.705, zz + 0.014, 0.086, 0.145, 0.126), 0.06);
      d = smax(d, medial - u, 0.026);
      d = smax(d, -sdEllipsoid(u - 0.14, y - domeY, z, 0.17, 0.15, 0.2), 0.03);
      if (d > 0.03) return d;
      d = smax(d, -(heartCarve(x, y, z) - 0.012), 0.022);
      d = smax(d, -(neighbour(x, y, z) - 0.012), 0.022);
      d = smax(d, -(spineProxy(x, y, z) - 0.008), 0.02);
      // Fissures (shallow grooves darkened by the baked AO)
      if (d < 0.02) {
        const oblique =
          side < 0
            ? y - (0.6 + (u - 0.06) * 0.62 - z * 0.75)
            : y - (0.62 + (u - 0.06) * 0.75 - z * 0.8);
        let groove = Math.exp(-Math.pow(oblique / 0.0075, 2));
        if (side < 0) {
          const horizontal = y - (0.842 - z * 0.12);
          groove = Math.max(
            groove,
            Math.exp(-Math.pow(horizontal / 0.0075, 2)) *
              smoothstep(-0.004, 0.03, oblique) *
              smoothstep(0.07, 0.12, u),
          );
        }
        d += 0.0058 * groove;
      }
      return d;
    };
  };
  const lungRight = makeLung(-1);
  const lungLeft = makeLung(1);

  // --- Decorative kidneys (no region, not pickable) ----------------------
  const makeKidney = (side: -1 | 1): Sdf => {
    const cx = side * 0.114;
    const cy = side < 0 ? 0.318 : 0.338;
    const cz = -0.062;
    const a = side * 0.2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const ureter = makeConeSdf([-side * 0.034, -0.012, 0.006], [-side * 0.04, -0.065, 0.012], 0.0065, 0.004);
    return (x, y, z) => {
      const px = x - cx;
      const py = y - cy;
      const pz = z - cz;
      const lx = px * ca + py * sa;
      const ly = -px * sa + py * ca;
      let d = sdEllipsoid(lx, ly, pz, 0.04, 0.071, 0.03);
      d = smax(d, -sdEllipsoid(lx + side * 0.046, ly, pz - 0.006, 0.021, 0.028, 0.028), 0.014);
      d = smin(d, sdEllipsoid(lx + side * 0.03, ly + 0.004, pz - 0.004, 0.014, 0.018, 0.0105), 0.008);
      d = smin(d, ureter(lx, ly, pz), 0.006);
      return d;
    };
  };
  const kidneyRight = makeKidney(-1);
  const kidneyLeft = makeKidney(1);

  // --- Decorative faint intestine hint (colon frame + small bowel) -------
  const colon = makeTubeSdf(
    [
      [-0.15, 0.1, 0.04],
      [-0.165, 0.2, 0.036],
      [-0.168, 0.285, 0.032],
      [-0.12, 0.292, 0.064],
      [-0.03, 0.264, 0.084],
      [0.06, 0.272, 0.08],
      [0.148, 0.302, 0.042],
      [0.172, 0.23, 0.032],
      [0.168, 0.13, 0.036],
      [0.14, 0.07, 0.042],
      [0.07, 0.045, 0.05],
      [0.025, 0.07, 0.046],
    ],
    [0.03, 0.028, 0.027, 0.026, 0.025, 0.025, 0.026, 0.026, 0.025, 0.023, 0.02, 0.018],
    150,
    (t) => 1 + 0.12 * Math.pow(Math.max(0, Math.sin(t * Math.PI * 2 * 26)), 2),
  );
  const smallBowel = makeTubeSdf(
    [
      [-0.1, 0.205, 0.066],
      [0.08, 0.2, 0.072],
      [0.1, 0.16, 0.078],
      [-0.08, 0.154, 0.08],
      [-0.1, 0.112, 0.076],
      [0.09, 0.108, 0.074],
      [0.098, 0.074, 0.068],
      [-0.06, 0.07, 0.062],
      [-0.118, 0.09, 0.05],
    ],
    [0.02, 0.021, 0.021, 0.021, 0.021, 0.021, 0.02, 0.019, 0.019],
    140,
  );
  const intestine: Sdf = (x, y, z) => smin(colon(x, y, z), smallBowel(x, y, z), 0.008);

  const bladder: Sdf = (x, y, z) => {
    let d = sdEllipsoidAt(x, y, z, [0, 0.036, 0.056], [0.05, 0.038, 0.042]);
    d = smax(d, y - 0.062, 0.02);
    return d;
  };

  // --- Unit vertebra (local frame: +Y up, +Z anterior) -------------------
  const pedicles = [-1, 1].map((s) => makeRoundCone([s * 0.013, 0.002, -0.016], [s * 0.013, 0.002, -0.036], 0.0072, 0.0072));
  const laminae = [-1, 1].map((s) => makeRoundCone([s * 0.013, 0.0, -0.036], [0, -0.002, -0.045], 0.0068, 0.0068));
  const transverse = [-1, 1].map((s) => makeRoundCone([s * 0.012, 0.003, -0.031], [s * 0.042, 0.006, -0.041], 0.0074, 0.006));
  const spinous = makeRoundCone([0, -0.002, -0.045], [0, -0.024, -0.073], 0.0078, 0.0064);
  const vertebra: Sdf = (x, y, z) => {
    const q = Math.sqrt((x / 1.25) * (x / 1.25) + z * z) - 0.024;
    const hgt = Math.abs(y) - (VERTEBRA_BODY_HALF_HEIGHT - 0.004);
    const outside = Math.sqrt(Math.max(q, 0) ** 2 + Math.max(hgt, 0) ** 2);
    let d = Math.min(Math.max(q, hgt), 0) + outside - 0.004;
    for (const c of pedicles) d = smin(d, sdRoundCone(c, x, y, z), 0.006);
    for (const c of laminae) d = smin(d, sdRoundCone(c, x, y, z), 0.006);
    for (const c of transverse) d = smin(d, sdRoundCone(c, x, y, z), 0.005);
    d = smin(d, sdRoundCone(spinous, x, y, z), 0.006);
    return d;
  };

  // --- Sacrum + coccyx (flattened, curving back then forward) ------------
  const sacrumTopZ = spineCenterZ(0.15);
  const sacrumStretch = 2.1;
  const sacrumTube = makeTubeSdf(
    [
      [0, 0.15, sacrumTopZ * sacrumStretch],
      [0, 0.1, (sacrumTopZ - 0.02) * sacrumStretch],
      [0, 0.045, (sacrumTopZ - 0.03) * sacrumStretch],
      [0, 0.002, (sacrumTopZ - 0.022) * sacrumStretch],
    ],
    [0.054, 0.04, 0.022, 0.009],
    24,
  );
  const sacrum: Sdf = (x, y, z) => sacrumTube(x, y, z * sacrumStretch) / 1.55;

  return {
    airway,
    thyroid,
    heart,
    heartBody,
    liver,
    stomach,
    lungRight,
    lungLeft,
    kidneyRight,
    kidneyLeft,
    intestine,
    bladder,
    vertebra,
    sacrum,
    spineProxy,
  };
}

let organSdfCache: OrganSdfSet | null = null;
function getOrganSdfs(): OrganSdfSet {
  if (!organSdfCache) organSdfCache = createOrganSdfs();
  return organSdfCache;
}

// ---------------------------------------------------------------------------
// Polygonized geometry cache (built once per page, reused across mounts)
// ---------------------------------------------------------------------------

interface OrganGeometryCache {
  airway: OrganMeshData;
  thyroid: OrganMeshData;
  heart: OrganMeshData;
  liver: OrganMeshData;
  stomach: OrganMeshData;
  lungRight: OrganMeshData;
  lungLeft: OrganMeshData;
  kidneyRight: OrganMeshData;
  kidneyLeft: OrganMeshData;
  intestine: OrganMeshData;
  bladder: OrganMeshData;
  spine: OrganMeshData;
}

let organGeometryCache: OrganGeometryCache | null = null;

function buildOrganGeometryCache(): OrganGeometryCache {
  const s = getOrganSdfs();
  const sacrumTopZ = spineCenterZ(0.15);

  const lungTint = (side: -1 | 1): TintFn => (x, _y, _z, out) => {
    const u = side * x;
    const k = 0.9 + 0.1 * smoothstep(0.08, 0.26, u);
    out[0] = k;
    out[1] = k * 0.985;
    out[2] = k * 0.985;
  };
  const heartTint: TintFn = (x, y, z, out) => {
    // Myocardium a touch deeper than the great vessels
    const body = s.heartBody(x, y, z);
    const k = smoothstep(-0.004, 0.012, body);
    out[0] = 0.95 + 0.05 * k;
    out[1] = 0.86 + 0.14 * k;
    out[2] = 0.87 + 0.13 * k;
  };

  return {
    airway: polygonizeSdf(s.airway, [-0.16, 0.8, -0.075], [0.17, 1.33, 0.065], 0.0048, { ao: 0.34, aoDistance: 0.012 }),
    thyroid: polygonizeSdf(s.thyroid, [-0.075, 1.11, -0.01], [0.075, 1.25, 0.09], 0.0036, { ao: 0.3, aoDistance: 0.012 }),
    heart: polygonizeSdf(s.heart, [-0.13, 0.52, -0.12], [0.19, 1.14, 0.17], 0.0068, { ao: 0.42, aoDistance: 0.02, tint: heartTint }),
    liver: polygonizeSdf(s.liver, [-0.255, 0.42, -0.11], [0.13, 0.65, 0.14], 0.0072, { ao: 0.36, aoDistance: 0.024 }),
    stomach: polygonizeSdf(s.stomach, [-0.085, 0.3, -0.085], [0.215, 0.67, 0.125], 0.007, { ao: 0.32, aoDistance: 0.02 }),
    lungRight: polygonizeSdf(s.lungRight, [-0.29, 0.53, -0.15], [-0.02, 1.1, 0.13], 0.0082, { ao: 0.46, aoDistance: 0.022, tint: lungTint(-1) }),
    lungLeft: polygonizeSdf(s.lungLeft, [0.02, 0.53, -0.15], [0.29, 1.1, 0.13], 0.0082, { ao: 0.46, aoDistance: 0.022, tint: lungTint(1) }),
    kidneyRight: polygonizeSdf(s.kidneyRight, [-0.19, 0.2, -0.11], [-0.04, 0.42, -0.01], 0.0058, { ao: 0.32, aoDistance: 0.014 }),
    kidneyLeft: polygonizeSdf(s.kidneyLeft, [0.04, 0.22, -0.11], [0.19, 0.44, -0.01], 0.0058, { ao: 0.32, aoDistance: 0.014 }),
    intestine: polygonizeSdf(s.intestine, [-0.22, 0.0, -0.01], [0.23, 0.35, 0.13], 0.011, { ao: 0.2, aoDistance: 0.02 }),
    bladder: polygonizeSdf(s.bladder, [-0.07, -0.02, 0.0], [0.07, 0.08, 0.11], 0.0065, { ao: 0.0 }),
    spine: buildSpineMeshData(
      polygonizeSdf(s.vertebra, [-0.056, -0.042, -0.09], [0.056, 0.026, 0.036], 0.0052, { ao: 0.28, aoDistance: 0.008 }),
      polygonizeSdf(s.sacrum, [-0.07, -0.03, sacrumTopZ - 0.1], [0.07, 0.2, sacrumTopZ + 0.05], 0.0065, { ao: 0.2, aoDistance: 0.012 }),
    ),
  };
}

function sphereMeshData(widthSegments: number, heightSegments: number, shade: number): OrganMeshData {
  const sphere = new THREE.SphereGeometry(1, widthSegments, heightSegments);
  const pos = sphere.attributes.position as THREE.BufferAttribute;
  const nor = sphere.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3).fill(shade);
  const index = sphere.index;
  const data: OrganMeshData = {
    positions: new Float32Array(pos.array as ArrayLike<number>),
    normals: new Float32Array(nor.array as ArrayLike<number>),
    colors,
    indices: index ? new Uint32Array(index.array as ArrayLike<number>) : new Uint32Array(0),
  };
  sphere.dispose();
  return data;
}

/** Bakes every vertebra, intervertebral disc and the sacrum into ONE mesh (one draw call). */
function buildSpineMeshData(vertebra: OrganMeshData, sacrum: OrganMeshData): OrganMeshData {
  const disc = sphereMeshData(20, 8, 0.94);
  const parts: { data: OrganMeshData; matrix: THREE.Matrix4 }[] = [];
  const placements = computeVertebraPlacements();
  placements.forEach((p, index) => {
    parts.push({
      data: vertebra,
      matrix: new THREE.Matrix4().compose(p.position, p.quaternion, p.scale),
    });
    const next = placements[index + 1];
    if (next) {
      const s = (p.s + next.s) * 0.5;
      const spacing = (p.spacing + next.spacing) * 0.5;
      parts.push({
        data: disc,
        matrix: new THREE.Matrix4().compose(
          p.position.clone().add(next.position).multiplyScalar(0.5),
          p.quaternion.clone().slerp(next.quaternion, 0.5),
          new THREE.Vector3(0.031 * s, spacing * 0.17, 0.025 * s),
        ),
      });
    }
  });
  parts.push({ data: sacrum, matrix: new THREE.Matrix4() });

  let vertexTotal = 0;
  let indexTotal = 0;
  for (const part of parts) {
    vertexTotal += part.data.positions.length / 3;
    indexTotal += part.data.indices.length;
  }
  const positions = new Float32Array(vertexTotal * 3);
  const normals = new Float32Array(vertexTotal * 3);
  const colors = new Float32Array(vertexTotal * 3);
  const indices = new Uint32Array(indexTotal);
  const v = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  let vOffset = 0;
  let iOffset = 0;
  for (const part of parts) {
    normalMatrix.getNormalMatrix(part.matrix);
    const count = part.data.positions.length / 3;
    for (let i = 0; i < count; i += 1) {
      v.set(part.data.positions[i * 3]!, part.data.positions[i * 3 + 1]!, part.data.positions[i * 3 + 2]!).applyMatrix4(part.matrix);
      positions[(vOffset + i) * 3] = v.x;
      positions[(vOffset + i) * 3 + 1] = v.y;
      positions[(vOffset + i) * 3 + 2] = v.z;
      v.set(part.data.normals[i * 3]!, part.data.normals[i * 3 + 1]!, part.data.normals[i * 3 + 2]!).applyMatrix3(normalMatrix).normalize();
      normals[(vOffset + i) * 3] = v.x;
      normals[(vOffset + i) * 3 + 1] = v.y;
      normals[(vOffset + i) * 3 + 2] = v.z;
      colors[(vOffset + i) * 3] = part.data.colors[i * 3]!;
      colors[(vOffset + i) * 3 + 1] = part.data.colors[i * 3 + 1]!;
      colors[(vOffset + i) * 3 + 2] = part.data.colors[i * 3 + 2]!;
    }
    for (let i = 0; i < part.data.indices.length; i += 1) {
      indices[iOffset + i] = part.data.indices[i]! + vOffset;
    }
    vOffset += count;
    iOffset += part.data.indices.length;
  }
  return { positions, normals, colors, indices };
}

function getOrganGeometryCache(): OrganGeometryCache {
  if (!organGeometryCache) organGeometryCache = buildOrganGeometryCache();
  return organGeometryCache;
}

/**
 * Optional: polygonize the organ meshes ahead of time (e.g. inside
 * requestIdleCallback) so the first `buildAnatomicalOrgans` call is instant.
 * The result is cached for the lifetime of the page.
 */
export function prewarmAnatomicalOrgans(): void {
  getOrganGeometryCache();
}

function toBufferGeometry(data: OrganMeshData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------------------
// Hotspot anchors + camera focus (projected pins sit on the organ surface)
// ---------------------------------------------------------------------------

function surfaceAnchor(
  sdf: Sdf,
  x: number,
  y: number,
  fromFront: boolean,
  lift: number,
  viewBlend: number,
): { anchor: [number, number, number]; normal: [number, number, number] } {
  const hit = raymarchZ(sdf, x, y, fromFront);
  const g = sdfGradient(sdf, hit[0], hit[1], hit[2]);
  const vz = fromFront ? 1 : -1;
  let nx = g[0] * (1 - viewBlend);
  let ny = g[1] * (1 - viewBlend);
  let nz = g[2] * (1 - viewBlend) + vz * viewBlend;
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  nx /= l;
  ny /= l;
  nz /= l;
  const r3 = (v: number): number => Math.round(v * 1000) / 1000;
  return {
    anchor: [r3(hit[0] + g[0] * lift), r3(hit[1] + g[1] * lift), r3(hit[2] + g[2] * lift)],
    normal: [r3(nx), r3(ny), r3(nz)],
  };
}

function computeOrganAnchors(): OrganAnchorSpec[] {
  const s = getOrganSdfs();
  const thyroid = surfaceAnchor(s.thyroid, 0, 1.16, true, 0.006, 0.35);
  const lung = surfaceAnchor(s.lungRight, -0.18, 0.88, true, 0.006, 0.35);
  const heart = surfaceAnchor(s.heart, 0.072, 0.762, true, 0.006, 0.3);
  const liver = surfaceAnchor(s.liver, -0.1, 0.56, true, 0.006, 0.3);

  // Spinous process tip of T9 seen from behind
  const placements = computeVertebraPlacements();
  const t9 = placements[7 + 8]!;
  const r3 = (v: number): number => Math.round(v * 1000) / 1000;
  const spineAnchor: [number, number, number] = [0, r3(t9.tip.y), r3(t9.tip.z - 0.009)];

  return [
    {
      code: 'thyroid',
      anchor: thyroid.anchor,
      normal: thyroid.normal,
      focusTarget: [0, 1.17, 0.04],
      focusAzimuth: 0.06,
      focusPolar: Math.PI * 0.48,
      focusDistance: 2.85,
    },
    {
      code: 'respiratory',
      anchor: lung.anchor,
      normal: lung.normal,
      focusTarget: [-0.02, 0.82, 0.0],
      focusAzimuth: -0.14,
      focusPolar: Math.PI * 0.48,
      focusDistance: 3.45,
    },
    {
      code: 'cardiovascular',
      anchor: heart.anchor,
      normal: heart.normal,
      focusTarget: [0.04, 0.8, 0.05],
      focusAzimuth: 0.2,
      focusPolar: Math.PI * 0.485,
      focusDistance: 3.05,
    },
    {
      code: 'digestive',
      anchor: liver.anchor,
      normal: liver.normal,
      focusTarget: [-0.02, 0.5, 0.03],
      focusAzimuth: -0.1,
      focusPolar: Math.PI * 0.495,
      focusDistance: 3.3,
    },
    {
      code: 'musculoskeletal',
      anchor: spineAnchor,
      normal: [0, 0.02, -0.999],
      focusTarget: [0, 0.62, -0.08],
      // Dorsal 3/4 view so the segmented vertebral column reads clearly
      focusAzimuth: Math.PI - 0.16,
      focusPolar: Math.PI * 0.49,
      focusDistance: 3.7,
    },
  ];
}

export const ORGAN_ANCHORS: readonly OrganAnchorSpec[] = computeOrganAnchors();

// ---------------------------------------------------------------------------
// Materials + public builder
// ---------------------------------------------------------------------------

interface OrganPalette {
  light: string;
  dark: string;
  emissive: string;
}

const PALETTE = {
  lung: { light: '#F4A090', dark: '#EE968A', emissive: '#F07F6E' },
  airway: { light: '#F2B3A3', dark: '#E9A699', emissive: '#EA9888' },
  heart: { light: '#EC7462', dark: '#F07C6C', emissive: '#E0503F' },
  thyroid: { light: '#EE8B78', dark: '#F0907E', emissive: '#E66A58' },
  liver: { light: '#D06A55', dark: '#D97560', emissive: '#C0503C' },
  stomach: { light: '#F5A98E', dark: '#EDA088', emissive: '#EE8A6C' },
  spine: { light: '#BDB2E2', dark: '#B4A9EA', emissive: '#9C8FD8' },
  kidney: { light: '#E58A76', dark: '#E5907E', emissive: '#D86C58' },
  intestine: { light: '#F3BBA8', dark: '#E2A898', emissive: '#EFA28C' },
  bladder: { light: '#F2C0AE', dark: '#E0AC9C', emissive: '#EBA690' },
} as const satisfies Record<string, OrganPalette>;

interface DecorMaterialEntry {
  material: THREE.MeshPhysicalMaterial;
  light: THREE.Color;
  dark: THREE.Color;
}

function createOrganMaterial(
  palette: OrganPalette,
  isDark: boolean,
  opacity: number,
  roughness: number,
  depthWrite = true,
): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(isDark ? palette.dark : palette.light),
    emissive: new THREE.Color(palette.emissive),
    emissiveIntensity: isDark ? 0.15 : 0.1,
    roughness,
    metalness: 0,
    clearcoat: 0.72,
    clearcoatRoughness: 0.24,
    sheen: 0.4,
    sheenRoughness: 0.55,
    sheenColor: new THREE.Color('#FFE6DE'),
    vertexColors: true,
    transparent: true,
    opacity,
    depthWrite,
    side: THREE.FrontSide,
  });
}

/**
 * Makes the vertebral column recede when viewed from the front (it sits behind
 * the organs) while staying fully legible from the back. Pure shader tweak on
 * the material alpha; the caller's opacity animation still multiplies in.
 */
function applyDorsalVisibility(mat: THREE.MeshPhysicalMaterial, frontFactor: number): void {
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      [
        '{',
        '  vec2 organCamXZ = cameraPosition.xz;',
        '  float organFacing = organCamXZ.y / max(length(organCamXZ), 1e-4);',
        `  diffuseColor.a *= mix(1.0, ${frontFactor.toFixed(3)}, smoothstep(-0.25, 0.75, organFacing));`,
        '}',
        '#include <opaque_fragment>',
      ].join('\n'),
    );
  };
  mat.customProgramCacheKey = () => `organ-dorsal-fade-${frontFactor.toFixed(3)}`;
}

/**
 * Re-themes the decorative (non-region) context organs. Region organs are
 * re-themed by the caller through `bindings[].baseColorLight/Dark`.
 */
export function applyOrganDecorTheme(organsRoot: THREE.Object3D, isDark: boolean): void {
  const entries = organsRoot.userData.decorMaterials as DecorMaterialEntry[] | undefined;
  if (!entries) return;
  for (const e of entries) {
    e.material.color.copy(isDark ? e.dark : e.light);
    e.material.emissiveIntensity = isDark ? 0.12 : 0.06;
  }
}

export function buildAnatomicalOrgans(isDark: boolean): {
  organsRoot: THREE.Group;
  hitMeshes: THREE.Mesh[];
  bindings: OrganMaterialBinding[];
} {
  const cache = getOrganGeometryCache();
  const organsRoot = new THREE.Group();
  organsRoot.name = 'anatomical-organs';
  const hitMeshes: THREE.Mesh[] = [];
  const bindings: OrganMaterialBinding[] = [];
  const decorMaterials: DecorMaterialEntry[] = [];

  const addBinding = (
    code: AnatomicalRegionCode,
    material: THREE.MeshPhysicalMaterial,
    palette: OrganPalette,
    baseOpacity: number,
    activeOpacity: number,
    dimOpacity: number,
  ): void => {
    bindings.push({
      code,
      materials: [material],
      baseColorLight: new THREE.Color(palette.light),
      baseColorDark: new THREE.Color(palette.dark),
      emissiveColor: new THREE.Color(palette.emissive),
      baseOpacity,
      activeOpacity,
      dimOpacity,
      currentOpacity: baseOpacity,
      currentEmissive: isDark ? 0.15 : 0.1,
    });
  };

  const addRegionMesh = (
    parent: THREE.Object3D,
    geometry: THREE.BufferGeometry,
    material: THREE.MeshPhysicalMaterial,
    code: AnatomicalRegionCode,
    renderOrder: number,
    name: string,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.renderOrder = renderOrder;
    mesh.userData.regionCode = code;
    parent.add(mesh);
    hitMeshes.push(mesh);
    return mesh;
  };

  const addDecorMesh = (
    parent: THREE.Object3D,
    data: OrganMeshData,
    palette: OrganPalette,
    opacity: number,
    depthWrite: boolean,
    name: string,
  ): void => {
    const material = createOrganMaterial(palette, isDark, opacity, 0.45, depthWrite);
    material.emissiveIntensity = isDark ? 0.12 : 0.06;
    decorMaterials.push({
      material,
      light: new THREE.Color(palette.light),
      dark: new THREE.Color(palette.dark),
    });
    const mesh = new THREE.Mesh(toBufferGeometry(data), material);
    mesh.name = name;
    mesh.renderOrder = 2;
    // Decorative context only: no region code, never pickable
    mesh.userData.decorative = true;
    mesh.raycast = () => undefined;
    parent.add(mesh);
  };

  // 0. Decorative context organs (drawn first, behind everything)
  {
    const group = new THREE.Group();
    group.name = 'organ-decor';
    addDecorMesh(group, cache.kidneyRight, PALETTE.kidney, 0.62, true, 'kidney-right');
    addDecorMesh(group, cache.kidneyLeft, PALETTE.kidney, 0.62, true, 'kidney-left');
    addDecorMesh(group, cache.intestine, PALETTE.intestine, 0.14, false, 'intestine-hint');
    addDecorMesh(group, cache.bladder, PALETTE.bladder, 0.16, false, 'bladder-hint');
    organsRoot.add(group);
  }

  // 1. Musculoskeletal: segmented vertebral column + discs + sacrum (one baked mesh)
  {
    const group = new THREE.Group();
    group.name = 'organ-musculoskeletal';
    const mat = createOrganMaterial(PALETTE.spine, isDark, 0.5, 0.4);
    applyDorsalVisibility(mat, 0.42);
    addRegionMesh(group, toBufferGeometry(cache.spine), mat, 'musculoskeletal', 2, 'spine');
    organsRoot.add(group);
    addBinding('musculoskeletal', mat, PALETTE.spine, 0.5, 0.95, 0.3);
  }

  // 2. Respiratory: lungs (3) + trachea / bronchi (2, visible through the lungs)
  {
    const group = new THREE.Group();
    group.name = 'organ-respiratory';
    const lungMat = createOrganMaterial(PALETTE.lung, isDark, 0.8, 0.42);
    const airwayMat = createOrganMaterial(PALETTE.airway, isDark, 0.86, 0.4);
    addRegionMesh(group, toBufferGeometry(cache.airway), airwayMat, 'respiratory', 2, 'trachea-bronchi');
    addRegionMesh(group, toBufferGeometry(cache.lungRight), lungMat, 'respiratory', 3, 'lung-right');
    addRegionMesh(group, toBufferGeometry(cache.lungLeft), lungMat, 'respiratory', 3, 'lung-left');
    organsRoot.add(group);
    addBinding('respiratory', lungMat, PALETTE.lung, 0.8, 0.95, 0.5);
    addBinding('respiratory', airwayMat, PALETTE.airway, 0.86, 0.97, 0.55);
  }

  // 3. Digestive: liver + stomach / duodenum (4)
  {
    const group = new THREE.Group();
    group.name = 'organ-digestive';
    const liverMat = createOrganMaterial(PALETTE.liver, isDark, 0.92, 0.38);
    const stomachMat = createOrganMaterial(PALETTE.stomach, isDark, 0.88, 0.4);
    addRegionMesh(group, toBufferGeometry(cache.liver), liverMat, 'digestive', 4, 'liver');
    addRegionMesh(group, toBufferGeometry(cache.stomach), stomachMat, 'digestive', 4, 'stomach');
    organsRoot.add(group);
    addBinding('digestive', liverMat, PALETTE.liver, 0.92, 0.98, 0.55);
    addBinding('digestive', stomachMat, PALETTE.stomach, 0.88, 0.97, 0.52);
  }

  // 4. Cardiovascular: heart + aortic arch, branches, pulmonary trunk, SVC (5)
  {
    const group = new THREE.Group();
    group.name = 'organ-cardiovascular';
    const heartMat = createOrganMaterial(PALETTE.heart, isDark, 0.93, 0.34);
    addRegionMesh(group, toBufferGeometry(cache.heart), heartMat, 'cardiovascular', 5, 'heart');
    organsRoot.add(group);
    addBinding('cardiovascular', heartMat, PALETTE.heart, 0.93, 0.99, 0.58);
  }

  // 5. Thyroid (6, in front of the trachea)
  {
    const group = new THREE.Group();
    group.name = 'organ-thyroid';
    const thyroidMat = createOrganMaterial(PALETTE.thyroid, isDark, 0.92, 0.34);
    addRegionMesh(group, toBufferGeometry(cache.thyroid), thyroidMat, 'thyroid', 6, 'thyroid');
    organsRoot.add(group);
    addBinding('thyroid', thyroidMat, PALETTE.thyroid, 0.92, 0.99, 0.56);
  }

  organsRoot.userData.decorMaterials = decorMaterials;
  return { organsRoot, hitMeshes, bindings };
}
