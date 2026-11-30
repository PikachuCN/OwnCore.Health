import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Focus,
  Layers,
  Minus,
  MinusCircle,
  MoveHorizontal,
  Plus,
  RotateCcw,
  User,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { BodyAtlasSvg } from '@/components/BodyAtlasSvg';
import { BodyRegionStatusPill, SegmentedTabs } from '@/components/ui';
import type { BodyRegionCard, BodyRegionStatus } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface BodyAtlas3DProps {
  regions: BodyRegionCard[];
  selectedRegionCode: string | null;
  onSelectRegion: (regionCode: string) => void;
  compact?: boolean;
  showLeaderLine?: boolean;
  /**
   * Optional local GLB model URL (for example a self-hosted CC0 human silhouette).
   * Unset by default so startup makes zero network requests and zero 404 logs.
   */
  modelUrl?: string;
}

type CameraPreset = 'front' | 'back' | 'side' | 'custom';
type FocusMode = 'full' | 'focus';
type AnatomicalRegionCode =
  | 'thyroid'
  | 'respiratory'
  | 'cardiovascular'
  | 'digestive'
  | 'musculoskeletal';

interface AnatomicalHotspotSpec {
  code: AnatomicalRegionCode;
  defaultLabel: string;
  anchor: readonly [number, number, number];
  normal: readonly [number, number, number];
  focusTarget: readonly [number, number, number];
  focusDistance: number;
  focusAzimuth: number;
  focusPolar: number;
}

interface OrganMaterialBinding {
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

interface CameraGoal {
  target: THREE.Vector3;
  azimuth: number;
  polar: number;
  distance: number;
}

const ANATOMICAL_HOTSPOTS: readonly AnatomicalHotspotSpec[] = [
  {
    code: 'thyroid',
    defaultLabel: '甲状腺',
    anchor: [0, 1.185, 0.11],
    normal: [0, 0.08, 0.996],
    focusTarget: [0, 1.17, 0.04],
    focusDistance: 2.95,
    focusAzimuth: 0.06,
    focusPolar: Math.PI * 0.48,
  },
  {
    code: 'respiratory',
    defaultLabel: '呼吸系统',
    anchor: [-0.155, 0.84, 0.14],
    normal: [-0.34, 0.06, 0.938],
    focusTarget: [-0.02, 0.79, 0.03],
    focusDistance: 3.45,
    focusAzimuth: -0.14,
    focusPolar: Math.PI * 0.48,
  },
  {
    code: 'cardiovascular',
    defaultLabel: '心血管',
    anchor: [0.105, 0.71, 0.165],
    normal: [0.28, 0.02, 0.96],
    focusTarget: [0.05, 0.73, 0.05],
    focusDistance: 3.05,
    focusAzimuth: 0.22,
    focusPolar: Math.PI * 0.485,
  },
  {
    code: 'digestive',
    defaultLabel: '消化系统',
    anchor: [-0.055, 0.45, 0.175],
    normal: [-0.14, -0.02, 0.99],
    focusTarget: [0, 0.43, 0.05],
    focusDistance: 3.35,
    focusAzimuth: -0.08,
    focusPolar: Math.PI * 0.495,
  },
  {
    code: 'musculoskeletal',
    defaultLabel: '骨骼肌肉',
    anchor: [0, 0.17, -0.145],
    normal: [0, 0.02, -0.999],
    focusTarget: [0, 0.36, -0.07],
    focusDistance: 3.65,
    // Dorsal 3/4 back view automatically highlights the segmented 3D vertebral column
    focusAzimuth: Math.PI - 0.16,
    focusPolar: Math.PI * 0.49,
  },
] as const;

const CAMERA_PRESET_OPTIONS = [
  { value: 'front' as const, label: '正面' },
  { value: 'back' as const, label: '背面' },
  { value: 'side' as const, label: '侧面' },
];

const CAMERA_PRESET_ANGLES: Record<
  Exclude<CameraPreset, 'custom'>,
  { azimuth: number; polar: number }
> = {
  front: { azimuth: 0, polar: Math.PI * 0.485 },
  back: { azimuth: Math.PI, polar: Math.PI * 0.485 },
  side: { azimuth: (65 * Math.PI) / 180, polar: Math.PI * 0.485 },
};

const BASE_FULL_TARGET = new THREE.Vector3(0, -0.14, 0);
const BASE_FULL_DISTANCE = 7.05;
const MIN_CAMERA_DISTANCE = 2.6;
const MAX_CAMERA_DISTANCE = 9.2;
const MIN_ZOOM_PERCENT = 80;
const MAX_ZOOM_PERCENT = 220;
const ZOOM_STEP_PERCENT = 20;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function shortestAngleDelta(from: number, to: number): number {
  const diff = to - from;
  return Math.atan2(Math.sin(diff), Math.cos(diff));
}

function isAnatomicalRegion(code: string | null): code is AnatomicalRegionCode {
  return (
    code === 'thyroid' ||
    code === 'respiratory' ||
    code === 'cardiovascular' ||
    code === 'digestive' ||
    code === 'musculoskeletal'
  );
}

function isAttentionStatus(status: BodyRegionStatus): boolean {
  return (
    status === 'report_abnormal' ||
    status === 'follow_up_needed' ||
    status === 'has_records'
  );
}

function detectWebGLSupport(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }
  try {
    const probe = document.createElement('canvas');
    const gl =
      probe.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      probe.getContext('webgl', { failIfMajorPerformanceCaveat: false });
    if (!gl) return false;
    const loseExt = gl.getExtension('WEBGL_lose_context');
    loseExt?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function readIsDarkMode(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}

interface StatusVisual {
  label: string;
  shortLabel: string;
  strokeVar: string;
  pillAccentClass: string;
  pinRingClass: string;
  pinTextClass: string;
  haloBgClass: string;
}

function getStatusVisual(status: BodyRegionStatus): StatusVisual {
  switch (status) {
    case 'report_abnormal':
      return {
        label: '报告标注异常',
        shortLabel: '报告异常',
        strokeVar: 'var(--destructive)',
        pillAccentClass: 'text-[#f79aa6] dark:text-[#b8384a]',
        pinRingClass: 'border-destructive',
        pinTextClass: 'text-destructive',
        haloBgClass: 'bg-destructive/25',
      };
    case 'follow_up_needed':
      return {
        label: '需复查',
        shortLabel: '需复查',
        strokeVar: 'var(--warning)',
        pillAccentClass: 'text-[#f6c47c] dark:text-[#9d581c]',
        pinRingClass: 'border-warning border-dashed',
        pinTextClass: 'text-warning',
        haloBgClass: 'bg-warning/24',
      };
    case 'has_records':
      return {
        label: '有关联记录',
        shortLabel: '有关联记录',
        strokeVar: 'var(--accent-lavender)',
        pillAccentClass: 'text-[#c4bcfb] dark:text-[#524696]',
        pinRingClass: 'border-accent-lavender',
        pinTextClass: 'text-accent-lavender-fg',
        haloBgClass: 'bg-accent-lavender/22',
      };
    case 'no_data':
    default:
      // Medical safety redline: no_data MUST remain neutral warm gray, NEVER green
      return {
        label: '暂无资料',
        shortLabel: '暂无资料',
        strokeVar: 'var(--nodata-fg)',
        pillAccentClass: 'text-white/75 dark:text-[#68637a]',
        pinRingClass: 'border-nodata-border',
        pinTextClass: 'text-nodata-fg',
        haloBgClass: 'bg-nodata-fg/14',
      };
  }
}

function renderStatusIcon(
  status: BodyRegionStatus,
  className: string,
): JSX.Element {
  switch (status) {
    case 'report_abnormal':
      return <AlertCircle className={className} aria-hidden="true" />;
    case 'follow_up_needed':
      return <CalendarClock className={className} aria-hidden="true" />;
    case 'has_records':
      return <CheckCircle2 className={className} aria-hidden="true" />;
    case 'no_data':
    default:
      return <MinusCircle className={className} aria-hidden="true" />;
  }
}

// --- Smooth Procedural Sculpted Human Geometry Builders ---

interface ProfileStation {
  y: number;
  rx: number;
  rzFront: number;
  rzBack: number;
  zShift: number;
  squircle?: number;
}

function sampleStation(
  stations: readonly ProfileStation[],
  tNorm: number,
): ProfileStation {
  const n = stations.length;
  const clamped = clamp(tNorm, 0, 1);
  const f = clamped * (n - 1);
  const i1 = Math.min(n - 1, Math.floor(f));
  const i0 = Math.max(0, i1 - 1);
  const i2 = Math.min(n - 1, i1 + 1);
  const i3 = Math.min(n - 1, i1 + 2);
  const u = f - i1;

  const s0 = stations[i0]!;
  const s1 = stations[i1]!;
  const s2 = stations[i2]!;
  const s3 = stations[i3]!;

  // Catmull-Rom cubic scalar interpolation for silk-smooth gallery silhouettes
  const catmull = (p0: number, p1: number, p2: number, p3: number): number => {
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
    y: catmull(s0.y, s1.y, s2.y, s3.y),
    rx: Math.max(0.0005, catmull(s0.rx, s1.rx, s2.rx, s3.rx)),
    rzFront: Math.max(
      0.0005,
      catmull(s0.rzFront, s1.rzFront, s2.rzFront, s3.rzFront),
    ),
    rzBack: Math.max(
      0.0005,
      catmull(s0.rzBack, s1.rzBack, s2.rzBack, s3.rzBack),
    ),
    zShift: catmull(s0.zShift, s1.zShift, s2.zShift, s3.zShift),
    squircle: catmull(
      s0.squircle ?? 2,
      s1.squircle ?? 2,
      s2.squircle ?? 2,
      s3.squircle ?? 2,
    ),
  };
}

function createSculptedLoftGeometry(
  stations: readonly ProfileStation[],
  verticalSegments: number,
  radialSegments: number,
  sculptOffset?: (
    y: number,
    theta: number,
    rx: number,
    rz: number,
  ) => { drx: number; drz: number },
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= verticalSegments; i += 1) {
    const v = i / verticalSegments;
    const st = sampleStation(stations, v);
    const sq = clamp(st.squircle ?? 2, 1.85, 2.5);
    const exp = 2 / sq;

    for (let j = 0; j <= radialSegments; j += 1) {
      const u = j / radialSegments;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Gentle superellipse cross-section for authentic organic chest/pelvis breadth
      const sx = Math.sign(cosT) * Math.pow(Math.abs(cosT), exp);
      const sz = Math.sign(sinT) * Math.pow(Math.abs(sinT), exp);

      const baseRz = sinT >= 0 ? st.rzFront : st.rzBack;
      const sculpt = sculptOffset
        ? sculptOffset(st.y, theta, st.rx, baseRz)
        : { drx: 0, drz: 0 };

      const x = (st.rx + sculpt.drx) * sx;
      const z = st.zShift + (baseRz + sculpt.drz) * sz;

      positions.push(x, st.y, z);
      uvs.push(u, v);
    }
  }

  const stride = radialSegments + 1;
  for (let i = 0; i < verticalSegments; i += 1) {
    for (let j = 0; j < radialSegments; j += 1) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = i * stride + (j + 1);
      const d = (i + 1) * stride + (j + 1);
      // Outward CCW winding verified for (+Y) x (+theta -> +Z) = +X
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

interface LimbRadiusSample {
  t: number;
  rx: number;
  rz: number;
}

function sampleLimbRadius(
  samples: readonly LimbRadiusSample[],
  t: number,
): { rx: number; rz: number } {
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  if (t <= first.t) return { rx: first.rx, rz: first.rz };
  if (t >= last.t) return { rx: last.rx, rz: last.rz };
  for (let i = 0; i < samples.length - 1; i += 1) {
    const a = samples[i]!;
    const b = samples[i + 1]!;
    if (t >= a.t && t <= b.t) {
      const span = Math.max(1e-5, b.t - a.t);
      const k = (t - a.t) / span;
      // Smoothstep easing for silky muscular transitions
      const s = k * k * (3 - 2 * k);
      return {
        rx: a.rx + (b.rx - a.rx) * s,
        rz: a.rz + (b.rz - a.rz) * s,
      };
    }
  }
  return { rx: last.rx, rz: last.rz };
}

function createSculptedLimbGeometry(
  curve: THREE.CatmullRomCurve3,
  radiusSamples: readonly LimbRadiusSample[],
  tubularSegments: number,
  radialSegments: number,
  referenceAxis: readonly [number, number, number] = [1, 0, 0],
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const refAxis = new THREE.Vector3(
    referenceAxis[0],
    referenceAxis[1],
    referenceAxis[2],
  ).normalize();
  const tangent = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const center = new THREE.Vector3();

  for (let i = 0; i <= tubularSegments; i += 1) {
    const t = i / tubularSegments;
    curve.getPointAt(t, center);
    curve.getTangentAt(t, tangent).normalize();

    // Twist-free orthogonal frame for predominantly vertical limbs
    binormal.crossVectors(tangent, refAxis);
    if (binormal.lengthSq() < 1e-6) {
      binormal.set(0, 0, 1);
    } else {
      binormal.normalize();
    }
    normal.crossVectors(binormal, tangent).normalize();

    const { rx, rz } = sampleLimbRadius(radiusSamples, t);

    for (let j = 0; j <= radialSegments; j += 1) {
      const u = j / radialSegments;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      const px = center.x + normal.x * (rx * cosT) + binormal.x * (rz * sinT);
      const py = center.y + normal.y * (rx * cosT) + binormal.y * (rz * sinT);
      const pz = center.z + normal.z * (rx * cosT) + binormal.z * (rz * sinT);

      positions.push(px, py, pz);
      uvs.push(u, t);
    }
  }

  const stride = radialSegments + 1;
  for (let i = 0; i < tubularSegments; i += 1) {
    for (let j = 0; j < radialSegments; j += 1) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = i * stride + (j + 1);
      const d = (i + 1) * stride + (j + 1);
      // Outward CCW winding verified for (+B) x (+T) = +N
      indices.push(a, c, b);
      indices.push(c, d, b);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function buildHumanShellGeometries(): THREE.BufferGeometry[] {
  const geometries: THREE.BufferGeometry[] = [];

  // 1. Torso + Pelvis + Neck sculpted organic loft
  const torsoStations: ProfileStation[] = [
    { y: -0.22, rx: 0.001, rzFront: 0.001, rzBack: 0.001, zShift: -0.01, squircle: 2.0 },
    { y: -0.18, rx: 0.19, rzFront: 0.125, rzBack: 0.155, zShift: -0.01, squircle: 2.1 },
    { y: -0.05, rx: 0.315, rzFront: 0.172, rzBack: 0.212, zShift: -0.012, squircle: 2.25 },
    { y: 0.09, rx: 0.298, rzFront: 0.168, rzBack: 0.172, zShift: -0.004, squircle: 2.2 },
    { y: 0.28, rx: 0.252, rzFront: 0.158, rzBack: 0.142, zShift: 0.008, squircle: 2.15 },
    { y: 0.50, rx: 0.282, rzFront: 0.178, rzBack: 0.164, zShift: 0.005, squircle: 2.2 },
    { y: 0.75, rx: 0.335, rzFront: 0.202, rzBack: 0.188, zShift: -0.005, squircle: 2.28 },
    { y: 0.94, rx: 0.365, rzFront: 0.172, rzBack: 0.172, zShift: -0.01, squircle: 2.25 },
    { y: 1.05, rx: 0.245, rzFront: 0.132, rzBack: 0.142, zShift: -0.008, squircle: 2.05 },
    { y: 1.13, rx: 0.122, rzFront: 0.106, rzBack: 0.112, zShift: -0.002, squircle: 2.0 },
    { y: 1.24, rx: 0.102, rzFront: 0.098, rzBack: 0.100, zShift: 0.005, squircle: 2.0 },
    { y: 1.36, rx: 0.096, rzFront: 0.092, rzBack: 0.095, zShift: 0.01, squircle: 2.0 },
    { y: 1.40, rx: 0.001, rzFront: 0.001, rzBack: 0.001, zShift: 0.01, squircle: 2.0 },
  ];

  const torsoGeo = createSculptedLoftGeometry(
    torsoStations,
    72,
    56,
    (y, theta) => {
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      let drz = 0;
      let drx = 0;

      // Delicate anterior pectoral curvature & sternum whisper valley
      if (sinT > 0.1) {
        const chestBand = Math.exp(-Math.pow((y - 0.77) / 0.16, 2));
        const pecDual = Math.pow(Math.sin(2 * theta), 2) * 0.014;
        const sternumValley = -Math.exp(-Math.pow(cosT / 0.24, 2)) * 0.012;
        drz += chestBand * (pecDual + sternumValley) * sinT;
      }

      // Authentic dorsal spinal furrow + subtle scapula fullness on upper back
      if (sinT < -0.1) {
        const backWeight = -sinT;
        const spineBand =
          y > 0.08 && y < 0.98
            ? Math.sin(((y - 0.08) / 0.9) * Math.PI)
            : 0;
        const furrow = -Math.exp(-Math.pow(cosT / 0.2, 2)) * 0.016;
        const scapulaBand = Math.exp(-Math.pow((y - 0.80) / 0.14, 2));
        const scapulaLobe =
          Math.exp(-Math.pow((Math.abs(cosT) - 0.52) / 0.24, 2)) * 0.014;
        drz += (spineBand * furrow + scapulaBand * scapulaLobe) * backWeight;

        // Soft gluteal cleft & fullness on lower pelvis
        const gluteBand = Math.exp(-Math.pow((y + 0.06) / 0.11, 2));
        const gluteCleft = -Math.exp(-Math.pow(cosT / 0.16, 2)) * 0.018;
        const gluteLobe =
          Math.exp(-Math.pow((Math.abs(cosT) - 0.48) / 0.28, 2)) * 0.016;
        drz += gluteBand * (gluteCleft + gluteLobe) * backWeight;
      }

      // Subtle lateral ribcage refinement
      const waistPinch = Math.exp(-Math.pow((y - 0.29) / 0.12, 2)) * 0.005;
      drx -= waistPinch * Math.abs(cosT);

      return { drx, drz };
    },
  );
  geometries.push(torsoGeo);

  // 2. Sculpted Classical Cranium & Gentle Jaw Taper
  const headStations: ProfileStation[] = [
    { y: 1.32, rx: 0.001, rzFront: 0.001, rzBack: 0.001, zShift: 0.036, squircle: 2.0 },
    { y: 1.355, rx: 0.072, rzFront: 0.095, rzBack: 0.055, zShift: 0.028, squircle: 2.0 },
    { y: 1.41, rx: 0.124, rzFront: 0.145, rzBack: 0.112, zShift: 0.018, squircle: 2.05 },
    { y: 1.49, rx: 0.156, rzFront: 0.172, rzBack: 0.162, zShift: 0.010, squircle: 2.05 },
    { y: 1.58, rx: 0.165, rzFront: 0.178, rzBack: 0.194, zShift: 0.002, squircle: 2.02 },
    { y: 1.67, rx: 0.142, rzFront: 0.148, rzBack: 0.174, zShift: -0.006, squircle: 2.0 },
    { y: 1.73, rx: 0.088, rzFront: 0.090, rzBack: 0.108, zShift: -0.008, squircle: 2.0 },
    { y: 1.758, rx: 0.001, rzFront: 0.001, rzBack: 0.001, zShift: -0.008, squircle: 2.0 },
  ];
  geometries.push(createSculptedLoftGeometry(headStations, 36, 48));

  // 3. Left & Right Sculpted Arms (relaxed natural A-pose with soft elbow & hand taper)
  const armRadii: LimbRadiusSample[] = [
    { t: 0.0, rx: 0.075, rz: 0.085 },
    { t: 0.08, rx: 0.108, rz: 0.104 },
    { t: 0.22, rx: 0.092, rz: 0.092 },
    { t: 0.44, rx: 0.078, rz: 0.080 },
    { t: 0.56, rx: 0.070, rz: 0.072 },
    { t: 0.72, rx: 0.062, rz: 0.058 },
    { t: 0.85, rx: 0.044, rz: 0.036 },
    { t: 0.92, rx: 0.032, rz: 0.056 },
    { t: 0.975, rx: 0.022, rz: 0.040 },
    { t: 1.0, rx: 0.001, rz: 0.001 },
  ];

  for (const side of [-1, 1] as const) {
    const armCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.29, 0.955, -0.01),
      new THREE.Vector3(side * 0.395, 0.935, -0.018),
      new THREE.Vector3(side * 0.455, 0.67, -0.024),
      new THREE.Vector3(side * 0.495, 0.42, -0.002),
      new THREE.Vector3(side * 0.538, 0.16, 0.04),
      new THREE.Vector3(side * 0.565, 0.0, 0.065),
      new THREE.Vector3(side * 0.585, -0.13, 0.074),
      new THREE.Vector3(side * 0.592, -0.215, 0.076),
    ]);
    geometries.push(createSculptedLimbGeometry(armCurve, armRadii, 44, 28));
  }

  // 4. Left & Right Sculpted Legs (smooth hip-thigh-knee-calf-ankle silhouette)
  const legRadii: LimbRadiusSample[] = [
    { t: 0.0, rx: 0.125, rz: 0.135 },
    { t: 0.12, rx: 0.140, rz: 0.146 },
    { t: 0.34, rx: 0.118, rz: 0.122 },
    { t: 0.52, rx: 0.088, rz: 0.094 },
    { t: 0.68, rx: 0.093, rz: 0.100 },
    { t: 0.86, rx: 0.062, rz: 0.066 },
    { t: 0.95, rx: 0.054, rz: 0.064 },
    { t: 0.985, rx: 0.036, rz: 0.046 },
    { t: 1.0, rx: 0.001, rz: 0.001 },
  ];

  for (const side of [-1, 1] as const) {
    const legCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.148, 0.03, -0.015),
      new THREE.Vector3(side * 0.175, -0.18, -0.008),
      new THREE.Vector3(side * 0.178, -0.52, 0.014),
      new THREE.Vector3(side * 0.172, -0.86, 0.008),
      new THREE.Vector3(side * 0.168, -1.16, -0.026),
      new THREE.Vector3(side * 0.162, -1.52, -0.008),
      new THREE.Vector3(side * 0.162, -1.68, 0.012),
      new THREE.Vector3(side * 0.162, -1.725, 0.014),
    ]);
    geometries.push(createSculptedLimbGeometry(legCurve, legRadii, 48, 28));
  }

  return geometries;
}

function createDeformedOrganSphere(
  radius: number,
  widthSegs: number,
  heightSegs: number,
  deform: (v: THREE.Vector3) => void,
): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(radius, widthSegs, heightSegs);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 1) {
    v.fromBufferAttribute(pos, i);
    deform(v);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function createFloorShadowTexture(isDark: boolean): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, 4, half, half, half);
    if (isDark) {
      grad.addColorStop(0, 'rgba(156, 146, 232, 0.24)');
      grad.addColorStop(0.42, 'rgba(136, 126, 212, 0.10)');
      grad.addColorStop(0.75, 'rgba(120, 110, 194, 0.03)');
      grad.addColorStop(1, 'rgba(120, 110, 194, 0)');
    } else {
      grad.addColorStop(0, 'rgba(116, 102, 138, 0.20)');
      grad.addColorStop(0.45, 'rgba(142, 128, 166, 0.09)');
      grad.addColorStop(0.78, 'rgba(164, 152, 186, 0.025)');
      grad.addColorStop(1, 'rgba(164, 152, 186, 0)');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function collectMaterialTextures(
  mat: THREE.Material,
  textures: Set<THREE.Texture>,
): void {
  const std = mat as THREE.MeshStandardMaterial;
  if (std.map) textures.add(std.map);
  if (std.normalMap) textures.add(std.normalMap);
  if (std.roughnessMap) textures.add(std.roughnessMap);
  if (std.metalnessMap) textures.add(std.metalnessMap);
  if (std.emissiveMap) textures.add(std.emissiveMap);
  if (std.aoMap) textures.add(std.aoMap);
  if (std.alphaMap) textures.add(std.alphaMap);
  if (std.bumpMap) textures.add(std.bumpMap);
  if (std.lightMap) textures.add(std.lightMap);
}

function disposeObject3D(
  root: THREE.Object3D,
  skipMaterial?: THREE.Material,
): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && mesh.geometry instanceof THREE.BufferGeometry) {
      geometries.add(mesh.geometry);
    }
    if (mesh.material) {
      const matList = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const m of matList) {
        if (m === skipMaterial) continue;
        materials.add(m);
        collectMaterialTextures(m, textures);
      }
    }
  });

  for (const t of textures) t.dispose();
  for (const m of materials) m.dispose();
  for (const g of geometries) g.dispose();
}

/**
 * Optional local GLB human shell loader (only invoked when `modelUrl` is explicitly passed).
 * Keeps offline zero-404 startup intact when `modelUrl` is unset.
 */
export async function loadExternalHumanGlb(
  modelUrl: string,
  shellMaterial: THREE.MeshPhysicalMaterial,
  signal?: AbortSignal,
): Promise<THREE.Group | null> {
  if (!modelUrl) return null;
  const { GLTFLoader } = await import(
    'three/examples/jsm/loaders/GLTFLoader.js'
  );
  if (signal?.aborted) return null;

  return new Promise((resolve) => {
    const loader = new GLTFLoader();
    loader.load(
      modelUrl,
      (gltf) => {
        if (signal?.aborted) {
          disposeObject3D(gltf.scene);
          resolve(null);
          return;
        }
        const wrapper = new THREE.Group();
        const model = gltf.scene;
        const box = new THREE.Box3().setFromObject(model);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        if (size.y > 0.001) {
          const targetHeight = 3.48;
          const uniformScale = targetHeight / size.y;
          model.scale.setScalar(uniformScale);
          model.position.set(
            -center.x * uniformScale,
            -center.y * uniformScale + 0.02,
            -center.z * uniformScale,
          );
        }

        const originalMaterials = new Set<THREE.Material>();
        const originalTextures = new Set<THREE.Texture>();
        model.traverse((node) => {
          if (node instanceof THREE.Mesh) {
            if (node.material) {
              const matList = Array.isArray(node.material)
                ? node.material
                : [node.material];
              for (const m of matList) {
                if (m !== shellMaterial) {
                  originalMaterials.add(m);
                  collectMaterialTextures(m, originalTextures);
                }
              }
            }
            node.material = shellMaterial;
            node.renderOrder = 10;
          }
        });
        for (const t of originalTextures) t.dispose();
        for (const m of originalMaterials) m.dispose();

        wrapper.add(model);
        resolve(wrapper);
      },
      undefined,
      () => {
        resolve(null);
      },
    );
  });
}

// --- Build Translucent Sculpted 3D Anatomical Organs ---

function buildAnatomicalOrgans(isDark: boolean): {
  organsRoot: THREE.Group;
  hitMeshes: THREE.Object3D[];
  bindings: OrganMaterialBinding[];
} {
  const organsRoot = new THREE.Group();
  const hitMeshes: THREE.Object3D[] = [];
  const bindings: OrganMaterialBinding[] = [];

  const registerOrganMesh = (
    mesh: THREE.Mesh,
    code: AnatomicalRegionCode,
    renderOrder: number,
  ) => {
    mesh.userData.regionCode = code;
    mesh.renderOrder = renderOrder;
    hitMeshes.push(mesh);
    return mesh;
  };

  const makeOrganMaterial = (
    lightHex: string,
    darkHex: string,
    emissiveHex: string,
    opacity: number,
    roughness = 0.34,
  ): {
    mat: THREE.MeshPhysicalMaterial;
    lightColor: THREE.Color;
    darkColor: THREE.Color;
    emissiveColor: THREE.Color;
  } => {
    const lightColor = new THREE.Color(lightHex);
    const darkColor = new THREE.Color(darkHex);
    const emissiveColor = new THREE.Color(emissiveHex);
    const mat = new THREE.MeshPhysicalMaterial({
      color: (isDark ? darkColor : lightColor).clone(),
      emissive: emissiveColor.clone(),
      emissiveIntensity: 0.1,
      roughness,
      metalness: 0.02,
      clearcoat: 0.35,
      clearcoatRoughness: 0.35,
      transparent: true,
      opacity,
      depthWrite: true,
    });
    return { mat, lightColor, darkColor, emissiveColor };
  };

  // 1. THYROID (sculpted 3D butterfly lobes + anterior isthmus hugging lower neck)
  {
    const group = new THREE.Group();
    const { mat, lightColor, darkColor, emissiveColor } = makeOrganMaterial(
      '#EC9C90',
      '#DF8F85',
      '#E27E72',
      0.86,
      0.32,
    );

    for (const side of [-1, 1] as const) {
      const lobeGeo = createDeformedOrganSphere(0.036, 22, 18, (v) => {
        v.x *= 0.85;
        v.y *= 1.55;
        v.z *= 0.72;
        // Subtle inward curve hugging trachea
        v.z -= Math.abs(v.x) * 0.25;
        // Slight upper taper
        if (v.y > 0) {
          const k = 1 - (v.y / 0.058) * 0.35;
          v.x *= k;
          v.z *= k;
        }
      });
      const lobe = registerOrganMesh(
        new THREE.Mesh(lobeGeo, mat),
        'thyroid',
        5,
      );
      lobe.position.set(side * 0.04, 1.185, 0.064);
      lobe.rotation.z = side * 0.16;
      lobe.rotation.y = -side * 0.35;
      group.add(lobe);
    }

    const isthmusCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.036, 1.175, 0.066),
      new THREE.Vector3(0, 1.172, 0.078),
      new THREE.Vector3(0.036, 1.175, 0.066),
    ]);
    const isthmus = registerOrganMesh(
      new THREE.Mesh(new THREE.TubeGeometry(isthmusCurve, 18, 0.014, 12, false), mat),
      'thyroid',
      5,
    );
    group.add(isthmus);

    organsRoot.add(group);
    bindings.push({
      code: 'thyroid',
      materials: [mat],
      baseColorLight: lightColor,
      baseColorDark: darkColor,
      emissiveColor,
      baseOpacity: 0.82,
      activeOpacity: 0.97,
      dimOpacity: 0.44,
      currentOpacity: 0.82,
      currentEmissive: 0.1,
    });
  }

  // 2. RESPIRATORY (sculpted left & right 3D lung lobes with cardiac notch + trachea/bronchi)
  {
    const group = new THREE.Group();
    const lungMatPack = makeOrganMaterial(
      '#F3B8AA',
      '#D69A8E',
      '#E89E8E',
      0.76,
      0.38,
    );
    const tracheaMatPack = makeOrganMaterial(
      '#E5CFC8',
      '#9B8EA8',
      '#BFAAC0',
      0.78,
      0.42,
    );

    // Delicate trachea tube + branching primary bronchi
    const tracheaCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 1.24, 0.025),
      new THREE.Vector3(0, 1.07, 0.022),
      new THREE.Vector3(0, 0.93, 0.015),
    ]);
    group.add(
      registerOrganMesh(
        new THREE.Mesh(
          new THREE.TubeGeometry(tracheaCurve, 18, 0.02, 14, false),
          tracheaMatPack.mat,
        ),
        'respiratory',
        3,
      ),
    );

    // Delicate tracheal cartilage rings
    for (let i = 0; i < 6; i += 1) {
      const ring = registerOrganMesh(
        new THREE.Mesh(
          new THREE.TorusGeometry(0.0215, 0.0032, 8, 18),
          tracheaMatPack.mat,
        ),
        'respiratory',
        3,
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(0, 1.16 - i * 0.038, 0.022);
      group.add(ring);
    }

    for (const side of [-1, 1] as const) {
      const bronchusCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.935, 0.015),
        new THREE.Vector3(side * 0.055, 0.89, 0.018),
        new THREE.Vector3(side * 0.105, 0.855, 0.022),
      ]);
      group.add(
        registerOrganMesh(
          new THREE.Mesh(
            new THREE.TubeGeometry(bronchusCurve, 14, 0.013, 10, false),
            tracheaMatPack.mat,
          ),
          'respiratory',
          3,
        ),
      );
    }

    // Anatomical right lung (viewer left, x < 0)
    const rightLungGeo = createDeformedOrganSphere(0.118, 30, 24, (v) => {
      v.x *= 0.82;
      v.y *= 1.56;
      v.z *= 0.92;
      // Narrow smoothly toward upper apex
      if (v.y > 0) {
        const apex = clamp(v.y / 0.184, 0, 1);
        const taper = 1 - apex * apex * 0.56;
        v.x *= taper;
        v.z *= 1 - apex * apex * 0.34;
        v.x += apex * 0.024;
      } else {
        // Gentle diaphragmatic concave base slant
        const base = clamp(-v.y / 0.184, 0, 1);
        v.y += base * 0.022 * (1 - Math.abs(v.x) * 4);
      }
      // Subtle medial flattening against mediastinum
      if (v.x > 0.045) {
        v.x = 0.045 + (v.x - 0.045) * 0.45;
      }
      // Gentle ribcage posterior wrap
      v.z -= Math.pow(Math.max(0, -v.x), 2) * 1.4;
    });
    const rightLung = registerOrganMesh(
      new THREE.Mesh(rightLungGeo, lungMatPack.mat),
      'respiratory',
      3,
    );
    rightLung.position.set(-0.132, 0.79, 0.02);
    group.add(rightLung);

    // Anatomical left lung (viewer right, x > 0) with authentic cardiac notch
    const leftLungGeo = createDeformedOrganSphere(0.114, 30, 24, (v) => {
      v.x *= 0.78;
      v.y *= 1.54;
      v.z *= 0.9;
      if (v.y > 0) {
        const apex = clamp(v.y / 0.178, 0, 1);
        const taper = 1 - apex * apex * 0.56;
        v.x *= taper;
        v.z *= 1 - apex * apex * 0.34;
        v.x -= apex * 0.024;
      } else {
        const base = clamp(-v.y / 0.178, 0, 1);
        v.y += base * 0.02 * (1 - Math.abs(v.x) * 4);
      }
      // Medial flattening + distinct anterior-inferior cardiac notch for the heart
      if (v.x < -0.025) {
        v.x = -0.025 + (v.x + 0.025) * 0.45;
      }
      const notchY = Math.exp(-Math.pow((v.y + 0.065) / 0.095, 2));
      const notchZ = clamp((v.z + 0.04) / 0.14, 0, 1);
      if (v.x < 0.02) {
        v.x += notchY * notchZ * 0.056;
      }
      v.z -= Math.pow(Math.max(0, v.x), 2) * 1.4;
    });
    const leftLung = registerOrganMesh(
      new THREE.Mesh(leftLungGeo, lungMatPack.mat),
      'respiratory',
      3,
    );
    leftLung.position.set(0.132, 0.79, 0.018);
    group.add(leftLung);

    organsRoot.add(group);
    bindings.push({
      code: 'respiratory',
      materials: [lungMatPack.mat],
      baseColorLight: lungMatPack.lightColor,
      baseColorDark: lungMatPack.darkColor,
      emissiveColor: lungMatPack.emissiveColor,
      baseOpacity: 0.72,
      activeOpacity: 0.94,
      dimOpacity: 0.38,
      currentOpacity: 0.72,
      currentEmissive: 0.1,
    });
    bindings.push({
      code: 'respiratory',
      materials: [tracheaMatPack.mat],
      baseColorLight: tracheaMatPack.lightColor,
      baseColorDark: tracheaMatPack.darkColor,
      emissiveColor: tracheaMatPack.emissiveColor,
      baseOpacity: 0.74,
      activeOpacity: 0.95,
      dimOpacity: 0.4,
      currentOpacity: 0.74,
      currentEmissive: 0.08,
    });
  }

  // 3. CARDIOVASCULAR (sculpted 3D anatomical heart tilted left + smooth aortic arch & vena cava)
  {
    const group = new THREE.Group();
    const { mat, lightColor, darkColor, emissiveColor } = makeOrganMaterial(
      '#DF7384',
      '#E0788A',
      '#D9586E',
      0.9,
      0.28,
    );

    const heartGeo = createDeformedOrganSphere(0.088, 30, 24, (v) => {
      v.x *= 0.92;
      v.y *= 1.18;
      v.z *= 0.86;
      // Taper gently downward into the left-pointing cardiac apex
      if (v.y < 0) {
        const apexK = clamp(-v.y / 0.105, 0, 1);
        const narrow = 1 - apexK * 0.52;
        v.x *= narrow;
        v.z *= narrow;
        v.x += apexK * 0.036;
        v.z += apexK * 0.018;
      } else {
        // Soft bi-atrial top fullness
        const topK = clamp(v.y / 0.105, 0, 1);
        v.x *= 1 + topK * 0.08;
      }
    });
    const heartMesh = registerOrganMesh(
      new THREE.Mesh(heartGeo, mat),
      'cardiovascular',
      5,
    );
    heartMesh.position.set(0.056, 0.715, 0.072);
    heartMesh.rotation.set(0.12, -0.22, 0.32);
    group.add(heartMesh);

    // Curved aortic arch rising cleanly and descending posteriorly
    const aortaCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.036, 0.785, 0.068),
      new THREE.Vector3(0.022, 0.865, 0.066),
      new THREE.Vector3(0.055, 0.905, 0.036),
      new THREE.Vector3(0.072, 0.855, -0.018),
      new THREE.Vector3(0.044, 0.68, -0.032),
      new THREE.Vector3(0.02, 0.48, -0.036),
    ]);
    group.add(
      registerOrganMesh(
        new THREE.Mesh(
          new THREE.TubeGeometry(aortaCurve, 34, 0.0175, 14, false),
          mat,
        ),
        'cardiovascular',
        5,
      ),
    );

    // Subtle superior vena cava
    const svcCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.008, 0.785, 0.058),
      new THREE.Vector3(-0.016, 0.875, 0.048),
      new THREE.Vector3(-0.022, 0.94, 0.034),
    ]);
    group.add(
      registerOrganMesh(
        new THREE.Mesh(
          new THREE.TubeGeometry(svcCurve, 16, 0.014, 12, false),
          mat,
        ),
        'cardiovascular',
        5,
      ),
    );

    organsRoot.add(group);
    bindings.push({
      code: 'cardiovascular',
      materials: [mat],
      baseColorLight: lightColor,
      baseColorDark: darkColor,
      emissiveColor,
      baseOpacity: 0.86,
      activeOpacity: 0.98,
      dimOpacity: 0.46,
      currentOpacity: 0.86,
      currentEmissive: 0.12,
    });
  }

  // 4. DIGESTIVE (warm apricot sculpted right-upper liver lobe + curved J-shaped stomach pouch)
  {
    const group = new THREE.Group();
    const liverMatPack = makeOrganMaterial(
      '#E6AD84',
      '#D49772',
      '#DF976B',
      0.84,
      0.34,
    );
    const stomachMatPack = makeOrganMaterial(
      '#F0C29A',
      '#DCAA82',
      '#E8AC7E',
      0.82,
      0.36,
    );

    // Sculpted wedge-dome Liver (anatomical right = viewer left, x < 0)
    const liverGeo = createDeformedOrganSphere(0.115, 28, 22, (v) => {
      v.x *= 1.42;
      v.y *= 0.76;
      v.z *= 0.84;
      // Taper cleanly across midline (+x end narrows into left hepatic lobe)
      const xNorm = clamp((v.x + 0.16) / 0.32, 0, 1);
      const wedge = 1 - Math.pow(xNorm, 1.35) * 0.68;
      v.y *= wedge;
      v.z *= 0.42 + 0.58 * wedge;
      // Gently rise toward medial-superior dome
      v.y += xNorm * 0.048;
      // Subtle concave visceral underside
      if (v.y < 0) {
        v.y *= 0.72;
      }
    });
    const liverMesh = registerOrganMesh(
      new THREE.Mesh(liverGeo, liverMatPack.mat),
      'digestive',
      4,
    );
    liverMesh.position.set(-0.078, 0.515, 0.056);
    liverMesh.rotation.set(0.08, 0.16, 0.12);
    group.add(liverMesh);

    // Curved J-shaped sculpted Stomach pouch (anatomical left = viewer right, x > 0)
    const stomachCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.028, 0.56, 0.032),
      new THREE.Vector3(0.112, 0.51, 0.048),
      new THREE.Vector3(0.145, 0.425, 0.068),
      new THREE.Vector3(0.095, 0.352, 0.072),
      new THREE.Vector3(0.018, 0.372, 0.052),
      new THREE.Vector3(-0.02, 0.388, 0.038),
    ]);
    const stomachRadii: LimbRadiusSample[] = [
      { t: 0.0, rx: 0.001, rz: 0.001 },
      { t: 0.06, rx: 0.022, rz: 0.022 },
      { t: 0.24, rx: 0.056, rz: 0.052 },
      { t: 0.5, rx: 0.068, rz: 0.058 },
      { t: 0.74, rx: 0.048, rz: 0.044 },
      { t: 0.92, rx: 0.024, rz: 0.022 },
      { t: 1.0, rx: 0.001, rz: 0.001 },
    ];
    const stomachMesh = registerOrganMesh(
      new THREE.Mesh(
        createSculptedLimbGeometry(stomachCurve, stomachRadii, 36, 22, [0, 0, 1]),
        stomachMatPack.mat,
      ),
      'digestive',
      4,
    );
    group.add(stomachMesh);

    // Understated subtle lower digestive arch hint
    const colonCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.145, 0.21, 0.046),
      new THREE.Vector3(-0.142, 0.315, 0.064),
      new THREE.Vector3(0, 0.295, 0.078),
      new THREE.Vector3(0.142, 0.32, 0.064),
      new THREE.Vector3(0.142, 0.195, 0.042),
      new THREE.Vector3(0.055, 0.145, 0.03),
    ]);
    const colonMesh = registerOrganMesh(
      new THREE.Mesh(
        new THREE.TubeGeometry(colonCurve, 34, 0.022, 12, false),
        stomachMatPack.mat,
      ),
      'digestive',
      4,
    );
    group.add(colonMesh);

    organsRoot.add(group);
    bindings.push({
      code: 'digestive',
      materials: [liverMatPack.mat],
      baseColorLight: liverMatPack.lightColor,
      baseColorDark: liverMatPack.darkColor,
      emissiveColor: liverMatPack.emissiveColor,
      baseOpacity: 0.8,
      activeOpacity: 0.96,
      dimOpacity: 0.42,
      currentOpacity: 0.8,
      currentEmissive: 0.1,
    });
    bindings.push({
      code: 'digestive',
      materials: [stomachMatPack.mat],
      baseColorLight: stomachMatPack.lightColor,
      baseColorDark: stomachMatPack.darkColor,
      emissiveColor: stomachMatPack.emissiveColor,
      baseOpacity: 0.72,
      activeOpacity: 0.93,
      dimOpacity: 0.36,
      currentOpacity: 0.72,
      currentEmissive: 0.09,
    });
  }

  // 5. MUSCULOSKELETAL (segmented translucent lavender 3D S-curve spine + clavicles + shoulder/hip/knee joint rings)
  {
    const group = new THREE.Group();
    const { mat, lightColor, darkColor, emissiveColor } = makeOrganMaterial(
      '#A99EE6',
      '#ABA0EB',
      '#8E82DC',
      0.78,
      0.34,
    );

    // Authentic anatomical S-curve spinal column (cervical -> thoracic -> lumbar -> sacrum)
    const spineCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 1.28, -0.042),
      new THREE.Vector3(0, 1.08, -0.072),
      new THREE.Vector3(0, 0.78, -0.118),
      new THREE.Vector3(0, 0.46, -0.096),
      new THREE.Vector3(0, 0.22, -0.078),
      new THREE.Vector3(0, -0.02, -0.112),
    ]);

    group.add(
      registerOrganMesh(
        new THREE.Mesh(
          new THREE.TubeGeometry(spineCurve, 36, 0.013, 10, false),
          mat,
        ),
        'musculoskeletal',
        2,
      ),
    );

    const vertebraCount = 17;
    const pt = new THREE.Vector3();
    const tan = new THREE.Vector3();
    const upVec = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i < vertebraCount; i += 1) {
      const t = 0.04 + (i / (vertebraCount - 1)) * 0.88;
      spineCurve.getPointAt(t, pt);
      spineCurve.getTangentAt(t, tan).normalize();

      // Gradually widen from cervical to lumbar vertebrae
      const widthScale = 0.028 + t * 0.024;
      const discGeo = new THREE.CylinderGeometry(
        widthScale,
        widthScale * 1.05,
        0.036,
        16,
      );
      const disc = registerOrganMesh(
        new THREE.Mesh(discGeo, mat),
        'musculoskeletal',
        2,
      );
      disc.position.copy(pt);
      disc.scale.set(1.25, 1, 0.82);
      disc.quaternion.setFromUnitVectors(upVec, tan.clone().negate());
      group.add(disc);

      // Delicate dorsal spinous process nub for unmistakable 3D back relief
      const process = registerOrganMesh(
        new THREE.Mesh(new THREE.SphereGeometry(0.013 + t * 0.005, 10, 8), mat),
        'musculoskeletal',
        2,
      );
      process.position.set(pt.x, pt.y - 0.008, pt.z - widthScale * 0.92);
      process.scale.set(0.75, 0.9, 1.25);
      group.add(process);
    }

    // Sculpted sacral triangle at base of spine
    const sacrumGeo = createDeformedOrganSphere(0.064, 18, 14, (v) => {
      v.x *= 1.25;
      v.y *= 1.15;
      v.z *= 0.48;
      if (v.y < 0) {
        const taper = 1 - clamp(-v.y / 0.074, 0, 1) * 0.72;
        v.x *= taper;
      }
    });
    const sacrum = registerOrganMesh(
      new THREE.Mesh(sacrumGeo, mat),
      'musculoskeletal',
      2,
    );
    sacrum.position.set(0, -0.055, -0.105);
    sacrum.rotation.x = 0.22;
    group.add(sacrum);

    // Delicate bilateral clavicles
    for (const side of [-1, 1] as const) {
      const clavCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.04, 1.025, 0.095),
        new THREE.Vector3(side * 0.18, 1.04, 0.088),
        new THREE.Vector3(side * 0.34, 1.01, 0.018),
      ]);
      group.add(
        registerOrganMesh(
          new THREE.Mesh(
            new THREE.TubeGeometry(clavCurve, 18, 0.011, 10, false),
            mat,
          ),
          'musculoskeletal',
          2,
        ),
      );
    }

    // Delicate translucent joint rings (shoulders, hips, knees) strictly seated inside glass body
    const jointSpecs: Array<{
      pos: [number, number, number];
      radius: number;
      tube: number;
      rot: [number, number, number];
    }> = [
      // Shoulders
      { pos: [-0.365, 0.94, -0.015], radius: 0.068, tube: 0.011, rot: [0.15, Math.PI * 0.42, 0] },
      { pos: [0.365, 0.94, -0.015], radius: 0.068, tube: 0.011, rot: [0.15, -Math.PI * 0.42, 0] },
      // Hips
      { pos: [-0.168, -0.05, -0.008], radius: 0.066, tube: 0.01, rot: [Math.PI * 0.46, 0.18, 0] },
      { pos: [0.168, -0.05, -0.008], radius: 0.066, tube: 0.01, rot: [Math.PI * 0.46, -0.18, 0] },
      // Knees
      { pos: [-0.172, -0.86, 0.008], radius: 0.062, tube: 0.0095, rot: [Math.PI * 0.48, 0, 0] },
      { pos: [0.172, -0.86, 0.008], radius: 0.062, tube: 0.0095, rot: [Math.PI * 0.48, 0, 0] },
    ];

    for (const j of jointSpecs) {
      const torus = registerOrganMesh(
        new THREE.Mesh(new THREE.TorusGeometry(j.radius, j.tube, 12, 28), mat),
        'musculoskeletal',
        2,
      );
      torus.position.set(j.pos[0], j.pos[1], j.pos[2]);
      torus.rotation.set(j.rot[0], j.rot[1], j.rot[2]);
      group.add(torus);

      const core = registerOrganMesh(
        new THREE.Mesh(new THREE.SphereGeometry(j.radius * 0.34, 12, 10), mat),
        'musculoskeletal',
        2,
      );
      core.position.set(j.pos[0], j.pos[1], j.pos[2]);
      group.add(core);
    }

    organsRoot.add(group);
    bindings.push({
      code: 'musculoskeletal',
      materials: [mat],
      baseColorLight: lightColor,
      baseColorDark: darkColor,
      emissiveColor,
      baseOpacity: 0.72,
      activeOpacity: 0.96,
      dimOpacity: 0.38,
      currentOpacity: 0.72,
      currentEmissive: 0.1,
    });
  }

  return { organsRoot, hitMeshes, bindings };
}

export function BodyAtlas3D({
  regions,
  selectedRegionCode,
  onSelectRegion,
  compact = false,
  showLeaderLine = false,
  modelUrl,
}: BodyAtlas3DProps): JSX.Element {
  const [webglUnavailable, setWebglUnavailable] = useState<boolean>(
    () => !detectWebGLSupport(),
  );
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('front');
  const [focusMode, setFocusMode] = useState<FocusMode>('full');
  const [zoomPercent, setZoomPercent] = useState<number>(100);
  const [hoveredCode, setHoveredCode] = useState<AnatomicalRegionCode | null>(
    null,
  );
  const [cursorStyle, setCursorStyle] = useState<
    'grab' | 'grabbing' | 'pointer'
  >('grab');

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const metabolicBtnRef = useRef<HTMLButtonElement | null>(null);

  // Direct DOM refs for 60fps zero-rerender 3D->2D pin projection & leader line
  const hotspotElRefs = useRef<
    Partial<Record<AnatomicalRegionCode, HTMLDivElement | null>>
  >({});
  const leaderGroupRef = useRef<SVGGElement | null>(null);
  const leaderHaloPathRef = useRef<SVGPathElement | null>(null);
  const leaderMainPathRef = useRef<SVGPathElement | null>(null);
  const leaderDotRef = useRef<SVGCircleElement | null>(null);

  // Mutable state bridge read inside requestAnimationFrame without recreating the WebGL scene
  const selectedRegionRef = useRef<string | null>(selectedRegionCode);
  selectedRegionRef.current = selectedRegionCode;

  const hoveredCodeRef = useRef<AnatomicalRegionCode | null>(hoveredCode);
  hoveredCodeRef.current = hoveredCode;

  const onSelectRegionRef = useRef(onSelectRegion);
  onSelectRegionRef.current = onSelectRegion;

  const compactRef = useRef(compact);
  compactRef.current = compact;

  const showLeaderLineRef = useRef(showLeaderLine && !compact);
  showLeaderLineRef.current = showLeaderLine && !compact;

  const regionMap = useMemo(() => {
    const map = new Map<string, BodyRegionCard>();
    for (const card of regions) {
      map.set(card.region_code, card);
    }
    return map;
  }, [regions]);

  const regionMapRef = useRef(regionMap);
  regionMapRef.current = regionMap;

  const attentionCount = useMemo(
    () => regions.filter((r) => isAttentionStatus(r.status)).length,
    [regions],
  );

  const metabolicCard = regionMap.get('metabolic');
  const metabolicStatus: BodyRegionStatus = metabolicCard?.status ?? 'no_data';
  const metabolicLabel = metabolicCard?.region_label || '代谢专区';
  const metabolicSelected = selectedRegionCode === 'metabolic';

  // Camera animation controller bridge (written by UI buttons, read & cleared by RAF)
  const cameraGoalRef = useRef<CameraGoal | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const zoomReportedRef = useRef<number>(100);

  const flyToGoal = useCallback((goal: CameraGoal) => {
    cameraGoalRef.current = {
      target: goal.target.clone(),
      azimuth: goal.azimuth,
      polar: clamp(goal.polar, Math.PI * 0.18, Math.PI * 0.82),
      distance: clamp(goal.distance, MIN_CAMERA_DISTANCE, MAX_CAMERA_DISTANCE),
    };
  }, []);

  const getCurrentSpherical = useCallback((): {
    target: THREE.Vector3;
    azimuth: number;
    polar: number;
    distance: number;
  } => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) {
      return {
        target: BASE_FULL_TARGET.clone(),
        azimuth: 0,
        polar: Math.PI * 0.485,
        distance: BASE_FULL_DISTANCE,
      };
    }
    const offset = camera.position.clone().sub(controls.target);
    const sph = new THREE.Spherical().setFromVector3(offset);
    return {
      target: controls.target.clone(),
      azimuth: sph.theta,
      polar: sph.phi,
      distance: sph.radius,
    };
  }, []);

  const computeFocusGoalForRegion = useCallback(
    (code: string | null): CameraGoal => {
      if (isAnatomicalRegion(code)) {
        const spec = ANATOMICAL_HOTSPOTS.find((h) => h.code === code);
        if (spec) {
          return {
            target: new THREE.Vector3(
              spec.focusTarget[0],
              spec.focusTarget[1],
              spec.focusTarget[2],
            ),
            azimuth: spec.focusAzimuth,
            polar: spec.focusPolar,
            distance: spec.focusDistance,
          };
        }
      }
      // Systemic metabolic or unselected fallback: calm torso overview
      return {
        target: new THREE.Vector3(0, 0.42, 0),
        azimuth: 0,
        polar: Math.PI * 0.485,
        distance: 4.8,
      };
    },
    [],
  );

  // When in "部位聚焦" mode, switching the selected region smoothly flies the camera to that organ
  useEffect(() => {
    if (webglUnavailable) return;
    if (focusMode !== 'focus') return;
    const goal = computeFocusGoalForRegion(selectedRegionCode);
    flyToGoal(goal);
    if (selectedRegionCode === 'musculoskeletal') {
      setCameraPreset('back');
    } else if (isAnatomicalRegion(selectedRegionCode)) {
      setCameraPreset('front');
    }
  }, [
    computeFocusGoalForRegion,
    flyToGoal,
    focusMode,
    selectedRegionCode,
    webglUnavailable,
  ]);

  const handleSelectCameraPreset = useCallback(
    (preset: Exclude<CameraPreset, 'custom'>) => {
      setCameraPreset(preset);
      const angles = CAMERA_PRESET_ANGLES[preset];
      const current = getCurrentSpherical();
      flyToGoal({
        target: current.target,
        azimuth: angles.azimuth,
        polar: angles.polar,
        distance: current.distance,
      });
    },
    [flyToGoal, getCurrentSpherical],
  );

  const handleSelectFullMode = useCallback(() => {
    setFocusMode('full');
    const current = getCurrentSpherical();
    flyToGoal({
      target: BASE_FULL_TARGET,
      azimuth: current.azimuth,
      polar: Math.PI * 0.485,
      distance: BASE_FULL_DISTANCE,
    });
  }, [flyToGoal, getCurrentSpherical]);

  const handleSelectFocusMode = useCallback(() => {
    setFocusMode('focus');
    const goal = computeFocusGoalForRegion(selectedRegionCode);
    flyToGoal(goal);
    if (selectedRegionCode === 'musculoskeletal') {
      setCameraPreset('back');
    }
  }, [computeFocusGoalForRegion, flyToGoal, selectedRegionCode]);

  const handleZoomBy = useCallback(
    (deltaPercent: number) => {
      const current = getCurrentSpherical();
      const baseZoom = Math.round((BASE_FULL_DISTANCE / current.distance) * 100);
      const nextZoom = clamp(
        Math.round((baseZoom + deltaPercent) / 10) * 10,
        MIN_ZOOM_PERCENT,
        MAX_ZOOM_PERCENT,
      );
      const nextDistance = clamp(
        BASE_FULL_DISTANCE / (nextZoom / 100),
        MIN_CAMERA_DISTANCE,
        MAX_CAMERA_DISTANCE,
      );
      flyToGoal({
        target: current.target,
        azimuth: current.azimuth,
        polar: current.polar,
        distance: nextDistance,
      });
    },
    [flyToGoal, getCurrentSpherical],
  );

  const handleReset = useCallback(() => {
    setFocusMode('full');
    setCameraPreset('front');
    flyToGoal({
      target: BASE_FULL_TARGET,
      azimuth: 0,
      polar: Math.PI * 0.485,
      distance: BASE_FULL_DISTANCE,
    });
  }, [flyToGoal]);

  const handleHotspotKeyDown = (
    e: KeyboardEvent<HTMLButtonElement>,
    code: AnatomicalRegionCode,
  ) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectRegion(code);
    }
  };

  // Main Three.js WebGL Scene Lifecycle
  useEffect(() => {
    if (webglUnavailable) return;
    const host = canvasHostRef.current;
    const stage = stageRef.current;
    if (!host || !stage) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglUnavailable(true);
      return;
    }

    const initialDark = readIsDarkMode();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = initialDark ? 1.12 : 1.06;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);

    const domCanvas = renderer.domElement;
    domCanvas.style.width = '100%';
    domCanvas.style.height = '100%';
    domCanvas.style.display = 'block';
    domCanvas.style.touchAction = 'none';
    host.appendChild(domCanvas);

    const scene = new THREE.Scene();

    const initialW = Math.max(host.clientWidth, 1);
    const initialH = Math.max(host.clientHeight, 1);
    renderer.setSize(initialW, initialH, false);

    const camera = new THREE.PerspectiveCamera(
      34,
      initialW / initialH,
      0.1,
      40,
    );
    const initialSph = new THREE.Spherical(
      BASE_FULL_DISTANCE,
      Math.PI * 0.485,
      0,
    );
    camera.position
      .copy(BASE_FULL_TARGET)
      .add(new THREE.Vector3().setFromSpherical(initialSph));
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, domCanvas);
    controls.target.copy(BASE_FULL_TARGET);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minPolarAngle = Math.PI * 0.16;
    controls.maxPolarAngle = Math.PI * 0.84;
    controls.minDistance = MIN_CAMERA_DISTANCE;
    controls.maxDistance = MAX_CAMERA_DISTANCE;
    controls.rotateSpeed = 0.76;
    controls.zoomSpeed = 0.72;
    controls.update();
    controlsRef.current = controls;

    // Studio 3-Point Warm Editorial Lighting
    const hemiLight = new THREE.HemisphereLight(
      initialDark ? 0xe9e4ff : 0xfff9f5,
      initialDark ? 0x2a243c : 0xe3defa,
      initialDark ? 1.18 : 1.38,
    );
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(
      initialDark ? 0xffd8c2 : 0xffe7d8,
      initialDark ? 1.38 : 1.48,
    );
    keyLight.position.set(2.5, 3.6, 3.9);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(
      initialDark ? 0xb8aefa : 0xcfc6f8,
      initialDark ? 1.65 : 1.18,
    );
    rimLight.position.set(-3.2, 2.2, -2.9);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(
      initialDark ? 0xe8a6b8 : 0xfff5f0,
      initialDark ? 0.62 : 0.46,
    );
    fillLight.position.set(2.4, 0.9, -2.2);
    scene.add(fillLight);

    // Subtle Radial Floor Studio Shadow Disc + Hairline Pedestal Ring
    let shadowTexture = createFloorShadowTexture(initialDark);
    const floorShadowMat = new THREE.MeshBasicMaterial({
      map: shadowTexture,
      transparent: true,
      depthWrite: false,
    });
    const floorShadow = new THREE.Mesh(
      new THREE.CircleGeometry(1.05, 48),
      floorShadowMat,
    );
    floorShadow.rotation.x = -Math.PI / 2;
    floorShadow.position.set(0, -1.74, 0);
    floorShadow.renderOrder = 0;
    scene.add(floorShadow);

    const pedestalRingMat = new THREE.MeshBasicMaterial({
      color: initialDark ? 0xa89ef0 : 0xc8bfd8,
      transparent: true,
      opacity: initialDark ? 0.24 : 0.34,
      depthWrite: false,
    });
    const pedestalRing = new THREE.Mesh(
      new THREE.RingGeometry(0.62, 0.634, 64),
      pedestalRingMat,
    );
    pedestalRing.rotation.x = -Math.PI / 2;
    pedestalRing.position.set(0, -1.738, 0);
    pedestalRing.renderOrder = 0;
    scene.add(pedestalRing);

    // Sculpted Organic Human Porcelain-Glass Shell
    const shellGeometries = buildHumanShellGeometries();

    // Inner subtle back-wall volumetric porcelain mist (applied to core torso & head so limb joins stay seamless)
    const shellBackMat = new THREE.MeshStandardMaterial({
      color: initialDark ? 0x3f3756 : 0xf0e3de,
      roughness: 0.65,
      metalness: 0.01,
      transparent: true,
      opacity: initialDark ? 0.14 : 0.11,
      depthWrite: false,
      side: THREE.BackSide,
    });

    // Depth prepass material MUST be transparent:true so Three.js runs it in the transparent pass
    // AFTER internal organs (renderOrder 2..6) and BEFORE shellFrontMat (renderOrder 10),
    // keeping internal 3D organs visible while preventing shoulder/hip/neck overlapping alpha seams.
    const shellDepthPrepassMat = new THREE.MeshBasicMaterial({
      transparent: true,
      colorWrite: false,
      depthWrite: true,
      depthTest: true,
      side: THREE.FrontSide,
    });

    // Front translucent warm porcelain-glass physical surface
    const shellFrontMat = new THREE.MeshPhysicalMaterial({
      color: initialDark ? 0x564d70 : 0xf3e8e3,
      emissive: initialDark ? 0x3c3454 : 0xf7efea,
      emissiveIntensity: initialDark ? 0.2 : 0.06,
      transparent: true,
      opacity: initialDark ? 0.36 : 0.34,
      roughness: initialDark ? 0.22 : 0.24,
      metalness: 0.02,
      clearcoat: initialDark ? 0.52 : 0.45,
      clearcoatRoughness: initialDark ? 0.24 : 0.28,
      sheen: initialDark ? 0.44 : 0.34,
      sheenRoughness: 0.55,
      sheenColor: new THREE.Color(initialDark ? 0xc9c0f4 : 0xfff7f2),
      depthWrite: false,
      depthFunc: THREE.LessEqualDepth,
      side: THREE.FrontSide,
    });

    const proceduralShellGroup = new THREE.Group();
    shellGeometries.forEach((geo, idx) => {
      // Back-wall glass mist on torso & head only (indices 0 & 1) to avoid internal limb seam doubling
      if (idx <= 1) {
        const backMesh = new THREE.Mesh(geo, shellBackMat);
        backMesh.renderOrder = 1;
        proceduralShellGroup.add(backMesh);
      }

      const prepassMesh = new THREE.Mesh(geo, shellDepthPrepassMat);
      prepassMesh.renderOrder = 9;
      proceduralShellGroup.add(prepassMesh);

      const frontMesh = new THREE.Mesh(geo, shellFrontMat);
      frontMesh.renderOrder = 10;
      proceduralShellGroup.add(frontMesh);
    });
    scene.add(proceduralShellGroup);

    // Optional local GLB human model override (only loaded when `modelUrl` is explicitly set)
    let externalModelGroup: THREE.Group | null = null;
    const glbAbort = new AbortController();
    if (modelUrl) {
      void loadExternalHumanGlb(modelUrl, shellFrontMat, glbAbort.signal).then(
        (loaded) => {
          if (!loaded) return;
          if (glbAbort.signal.aborted) {
            disposeObject3D(loaded, shellFrontMat);
            return;
          }
          externalModelGroup = loaded;
          proceduralShellGroup.visible = false;
          scene.add(loaded);
        },
      );
    }

    // Translucent Sculpted 3D Anatomical Organs Inside
    const { organsRoot, hitMeshes, bindings } =
      buildAnatomicalOrgans(initialDark);
    scene.add(organsRoot);

    // Reactive Light / Warm Dark Theme Observer (watches `.dark` class on <html>)
    let isDarkCurrent = initialDark;
    const applyThemePalette = (dark: boolean) => {
      isDarkCurrent = dark;
      renderer.toneMappingExposure = dark ? 1.12 : 1.06;

      hemiLight.color.setHex(dark ? 0xe9e4ff : 0xfff9f5);
      hemiLight.groundColor.setHex(dark ? 0x2a243c : 0xe3defa);
      hemiLight.intensity = dark ? 1.18 : 1.38;

      keyLight.color.setHex(dark ? 0xffd8c2 : 0xffe7d8);
      keyLight.intensity = dark ? 1.38 : 1.48;

      rimLight.color.setHex(dark ? 0xb8aefa : 0xcfc6f8);
      rimLight.intensity = dark ? 1.65 : 1.18;

      fillLight.color.setHex(dark ? 0xe8a6b8 : 0xfff5f0);
      fillLight.intensity = dark ? 0.62 : 0.46;

      shellBackMat.color.setHex(dark ? 0x3f3756 : 0xf0e3de);
      shellBackMat.opacity = dark ? 0.14 : 0.11;

      shellFrontMat.color.setHex(dark ? 0x564d70 : 0xf3e8e3);
      shellFrontMat.emissive.setHex(dark ? 0x3c3454 : 0xf7efea);
      shellFrontMat.emissiveIntensity = dark ? 0.2 : 0.06;
      shellFrontMat.opacity = dark ? 0.36 : 0.34;
      shellFrontMat.roughness = dark ? 0.22 : 0.24;
      shellFrontMat.clearcoat = dark ? 0.52 : 0.45;
      shellFrontMat.clearcoatRoughness = dark ? 0.24 : 0.28;
      shellFrontMat.sheen = dark ? 0.44 : 0.34;
      shellFrontMat.sheenColor.setHex(dark ? 0xc9c0f4 : 0xfff7f2);

      pedestalRingMat.color.setHex(dark ? 0xa89ef0 : 0xc8bfd8);
      pedestalRingMat.opacity = dark ? 0.24 : 0.34;

      const prevTex = shadowTexture;
      shadowTexture = createFloorShadowTexture(dark);
      floorShadowMat.map = shadowTexture;
      floorShadowMat.needsUpdate = true;
      prevTex.dispose();

      for (const b of bindings) {
        const targetColor = dark ? b.baseColorDark : b.baseColorLight;
        for (const m of b.materials) {
          m.color.copy(targetColor);
        }
      }
    };

    const themeObserver = new MutationObserver(() => {
      const nextDark = readIsDarkMode();
      if (nextDark !== isDarkCurrent) {
        applyThemePalette(nextDark);
      }
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });

    // User orbit drag cancels any automated camera fly-to immediately
    const handleControlsStart = () => {
      cameraGoalRef.current = null;
      setCameraPreset('custom');
    };
    controls.addEventListener('start', handleControlsStart);

    // WebGL Context Loss Graceful Fallback
    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setWebglUnavailable(true);
    };
    domCanvas.addEventListener('webglcontextlost', handleContextLost, false);

    // Raycasting for direct organ hover + click selection (discriminating drag vs click)
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let pointerDownPos: { x: number; y: number } | null = null;
    let isDragging = false;
    let canvasHoveredOrgan: AnatomicalRegionCode | null = null;

    const pickOrganAtClient = (
      clientX: number,
      clientY: number,
    ): AnatomicalRegionCode | null => {
      const rect = domCanvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(hitMeshes, false);
      const first = hits[0];
      if (!first) return null;
      const code = first.object.userData.regionCode as unknown;
      return typeof code === 'string' && isAnatomicalRegion(code) ? code : null;
    };

    const handlePointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
      isDragging = true;
      setCursorStyle('grabbing');
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (isDragging) return;
      const hit = pickOrganAtClient(e.clientX, e.clientY);
      if (hit !== canvasHoveredOrgan) {
        canvasHoveredOrgan = hit;
        setHoveredCode(hit);
        setCursorStyle(hit ? 'pointer' : 'grab');
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      const down = pointerDownPos;
      pointerDownPos = null;
      isDragging = false;

      if (down) {
        const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        if (dist < 6) {
          const hit = pickOrganAtClient(e.clientX, e.clientY);
          if (hit) {
            onSelectRegionRef.current(hit);
          }
        }
      }

      const hoverAfter = pickOrganAtClient(e.clientX, e.clientY);
      canvasHoveredOrgan = hoverAfter;
      setHoveredCode(hoverAfter);
      setCursorStyle(hoverAfter ? 'pointer' : 'grab');
    };

    const handlePointerLeave = () => {
      pointerDownPos = null;
      isDragging = false;
      if (canvasHoveredOrgan !== null) {
        canvasHoveredOrgan = null;
        setHoveredCode(null);
      }
      setCursorStyle('grab');
    };

    domCanvas.addEventListener('pointerdown', handlePointerDown);
    domCanvas.addEventListener('pointermove', handlePointerMove);
    domCanvas.addEventListener('pointerup', handlePointerUp);
    domCanvas.addEventListener('pointerleave', handlePointerLeave);

    // Responsive ResizeObserver
    let stageWidth = stage.clientWidth;
    let stageHeight = stage.clientHeight;
    let hostOffsetLeft = host.offsetLeft;
    let hostOffsetTop = host.offsetTop;
    let hostWidth = initialW;
    let hostHeight = initialH;

    const syncViewportMetrics = () => {
      const w = Math.max(host.clientWidth, 1);
      const h = Math.max(host.clientHeight, 1);
      hostWidth = w;
      hostHeight = h;
      stageWidth = Math.max(stage.clientWidth, 1);
      stageHeight = Math.max(stage.clientHeight, 1);
      const stageRect = stage.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      hostOffsetLeft = hostRect.left - stageRect.left;
      hostOffsetTop = hostRect.top - stageRect.top;

      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };

    const resizeObserver = new ResizeObserver(syncViewportMetrics);
    resizeObserver.observe(host);
    resizeObserver.observe(stage);
    syncViewportMetrics();

    // Reusable vectors for zero-GC 60fps animation loop
    const projVec = new THREE.Vector3();
    const anchorVec = new THREE.Vector3();
    const normalVec = new THREE.Vector3();
    const toCamVec = new THREE.Vector3();
    const offsetVec = new THREE.Vector3();
    const currentSph = new THREE.Spherical();
    const projectedCoords: Record<
      AnatomicalRegionCode,
      { x: number; y: number; visible: boolean }
    > = {
      thyroid: { x: 0, y: 0, visible: false },
      respiratory: { x: 0, y: 0, visible: false },
      cardiovascular: { x: 0, y: 0, visible: false },
      digestive: { x: 0, y: 0, visible: false },
      musculoskeletal: { x: 0, y: 0, visible: false },
    };

    let rafId = 0;
    let disposed = false;
    let lastFrameTime = performance.now();

    const animate = (now: number) => {
      if (disposed) return;
      rafId = window.requestAnimationFrame(animate);

      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
      lastFrameTime = now;
      const camAlpha = 1 - Math.exp(-dt * 9.5);
      const organAlpha = 1 - Math.exp(-dt * 8.5);

      // 1. Smooth Frame-Rate-Independent Camera Fly-To Easing (shortest-angle spherical lerp)
      const goal = cameraGoalRef.current;
      if (goal) {
        offsetVec.copy(camera.position).sub(controls.target);
        currentSph.setFromVector3(offsetVec);
        controls.target.lerp(goal.target, camAlpha);

        const dAzimuth = shortestAngleDelta(currentSph.theta, goal.azimuth);
        const dPolar = goal.polar - currentSph.phi;
        const dRadius = goal.distance - currentSph.radius;

        currentSph.theta += dAzimuth * camAlpha;
        currentSph.phi = clamp(
          currentSph.phi + dPolar * camAlpha,
          Math.PI * 0.16,
          Math.PI * 0.84,
        );
        currentSph.radius += dRadius * camAlpha;

        offsetVec.setFromSpherical(currentSph);
        camera.position.copy(controls.target).add(offsetVec);

        if (
          Math.abs(dAzimuth) < 0.005 &&
          Math.abs(dPolar) < 0.005 &&
          Math.abs(dRadius) < 0.015 &&
          controls.target.distanceTo(goal.target) < 0.008
        ) {
          controls.target.copy(goal.target);
          currentSph.set(goal.distance, goal.polar, goal.azimuth);
          offsetVec.setFromSpherical(currentSph);
          camera.position.copy(controls.target).add(offsetVec);
          cameraGoalRef.current = null;
        }
      }

      controls.update();

      // Sync zoom percentage pill only when integer value changes
      const camDist = camera.position.distanceTo(controls.target);
      const nextZoom = clamp(
        Math.round((BASE_FULL_DISTANCE / Math.max(0.5, camDist)) * 100),
        MIN_ZOOM_PERCENT,
        MAX_ZOOM_PERCENT,
      );
      if (Math.abs(nextZoom - zoomReportedRef.current) >= 1) {
        zoomReportedRef.current = nextZoom;
        setZoomPercent(nextZoom);
      }

      // 2. Smooth Organ Emissive Glow & Opacity Emphasis
      const selected = selectedRegionRef.current;
      const hovered = hoveredCodeRef.current;
      const hasAnatomicalSelection = isAnatomicalRegion(selected);

      for (const b of bindings) {
        const isSel = selected === b.code;
        const isHov = hovered === b.code;

        let targetOpacity = b.baseOpacity;
        let targetEmissive = isDarkCurrent ? 0.15 : 0.1;

        if (isSel) {
          targetOpacity = b.activeOpacity;
          targetEmissive = isDarkCurrent ? 0.48 : 0.34;
        } else if (isHov) {
          targetOpacity = Math.min(0.96, b.baseOpacity + 0.14);
          targetEmissive = isDarkCurrent ? 0.34 : 0.24;
        } else if (hasAnatomicalSelection) {
          targetOpacity = Math.max(b.dimOpacity, 0.6);
          targetEmissive = isDarkCurrent ? 0.1 : 0.06;
        }

        b.currentOpacity += (targetOpacity - b.currentOpacity) * organAlpha;
        b.currentEmissive += (targetEmissive - b.currentEmissive) * organAlpha;

        for (const m of b.materials) {
          m.opacity = b.currentOpacity;
          m.emissiveIntensity = b.currentEmissive;
        }
      }

      // 3. Render 3D Scene
      renderer.render(scene, camera);

      // 4. Project 5 Anatomical 3D World Anchors to 2D DOM Refs (zero React re-renders)
      for (const spec of ANATOMICAL_HOTSPOTS) {
        const el = hotspotElRefs.current[spec.code];
        anchorVec.set(spec.anchor[0], spec.anchor[1], spec.anchor[2]);
        normalVec
          .set(spec.normal[0], spec.normal[1], spec.normal[2])
          .normalize();

        projVec.copy(anchorVec).project(camera);
        const px = hostOffsetLeft + (projVec.x * 0.5 + 0.5) * hostWidth;
        const py = hostOffsetTop + (-projVec.y * 0.5 + 0.5) * hostHeight;

        const inFrontOfCamera = projVec.z >= -1 && projVec.z <= 1;
        const insideBounds =
          inFrontOfCamera &&
          px >= hostOffsetLeft + 10 &&
          px <= hostOffsetLeft + hostWidth - 10 &&
          py >= hostOffsetTop + 10 &&
          py <= hostOffsetTop + hostHeight - 10;

        projectedCoords[spec.code] = { x: px, y: py, visible: insideBounds };

        if (!el) continue;

        if (!insideBounds) {
          el.style.opacity = '0';
          el.style.pointerEvents = 'none';
          continue;
        }

        toCamVec.copy(camera.position).sub(anchorVec).normalize();
        const dot = toCamVec.dot(normalVec);
        const isSel = selected === spec.code;
        const isHov = hovered === spec.code;

        let pinOpacity = 1;
        if (!isSel && !isHov && dot < -0.1) {
          // Gently soften pins rotated onto the far side of the translucent torso
          pinOpacity = clamp(0.46 + ((dot + 1) / 0.9) * 0.5, 0.46, 0.94);
        }

        el.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -50%)`;
        el.style.opacity = pinOpacity.toFixed(2);
        el.style.pointerEvents = 'auto';
        const nearMetabolicCorner = !compactRef.current && px < 285 && py < 205;
        el.dataset.pillSide =
          nearMetabolicCorner || px < 164 ? 'right' : 'left';
        el.style.zIndex = isSel
          ? '30'
          : isHov
            ? '26'
            : dot >= 0
              ? '20'
              : '14';
      }

      // 5. Update Smooth Cubic Bezier Leader Line Directly via SVG DOM Refs
      const leaderGroup = leaderGroupRef.current;
      const haloPath = leaderHaloPathRef.current;
      const mainPath = leaderMainPathRef.current;
      const dotCircle = leaderDotRef.current;

      if (leaderGroup && haloPath && mainPath && dotCircle) {
        if (!showLeaderLineRef.current || !selected) {
          leaderGroup.style.opacity = '0';
        } else {
          const card = regionMapRef.current.get(selected);
          const status: BodyRegionStatus = card?.status ?? 'no_data';
          const visual = getStatusVisual(status);
          const strokeColor =
            status === 'no_data'
              ? 'var(--nodata-fg)'
              : visual.strokeVar;

          let sx = 0;
          let sy = 0;
          let ey = 96;
          let d = '';
          let valid = false;

          if (isAnatomicalRegion(selected)) {
            const pt = projectedCoords[selected];
            if (pt.visible) {
              sx = clamp(pt.x + 15, 24, stageWidth - 28);
              sy = clamp(pt.y, 58, stageHeight - 62);
              ey = clamp(sy - 18, 86, Math.min(250, stageHeight * 0.46));
              const span = Math.max(36, stageWidth - sx);
              const cp1x = sx + span * 0.44;
              const cp2x = sx + span * 0.56;
              d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${cp1x.toFixed(1)} ${sy.toFixed(1)}, ${cp2x.toFixed(1)} ${ey.toFixed(1)}, ${stageWidth.toFixed(1)} ${ey.toFixed(1)}`;
              valid = true;
            }
          } else if (selected === 'metabolic') {
            const btn = metabolicBtnRef.current;
            if (btn) {
              const stageRect = stage.getBoundingClientRect();
              const btnRect = btn.getBoundingClientRect();
              sx = btnRect.right - stageRect.left;
              sy = btnRect.top - stageRect.top + btnRect.height * 0.46;
              ey = clamp(sy + 14, 72, 132);
              const cp1x = sx + (stageWidth - sx) * 0.34;
              const cp2x = sx + (stageWidth - sx) * 0.66;
              d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${cp1x.toFixed(1)} ${(sy - 16).toFixed(1)}, ${cp2x.toFixed(1)} ${(ey - 8).toFixed(1)}, ${stageWidth.toFixed(1)} ${ey.toFixed(1)}`;
              valid = true;
            }
          }

          if (valid) {
            leaderGroup.style.opacity = '1';
            haloPath.setAttribute('d', d);
            haloPath.setAttribute('stroke', strokeColor);
            mainPath.setAttribute('d', d);
            mainPath.setAttribute('stroke', strokeColor);
            dotCircle.setAttribute('cx', sx.toFixed(1));
            dotCircle.setAttribute('cy', sy.toFixed(1));
            dotCircle.setAttribute('fill', strokeColor);
          } else {
            leaderGroup.style.opacity = '0';
          }
        }
      }
    };

    rafId = window.requestAnimationFrame(animate);

    return () => {
      disposed = true;
      glbAbort.abort();
      window.cancelAnimationFrame(rafId);
      themeObserver.disconnect();
      resizeObserver.disconnect();
      controls.removeEventListener('start', handleControlsStart);
      domCanvas.removeEventListener('webglcontextlost', handleContextLost);
      domCanvas.removeEventListener('pointerdown', handlePointerDown);
      domCanvas.removeEventListener('pointermove', handlePointerMove);
      domCanvas.removeEventListener('pointerup', handlePointerUp);
      domCanvas.removeEventListener('pointerleave', handlePointerLeave);
      controls.dispose();
      controlsRef.current = null;
      cameraRef.current = null;
      if (externalModelGroup) {
        scene.remove(externalModelGroup);
        disposeObject3D(externalModelGroup);
      }
      disposeObject3D(scene);
      shadowTexture.dispose();
      renderer.dispose();
      if (domCanvas.parentNode === host) {
        host.removeChild(domCanvas);
      }
    };
  }, [modelUrl, webglUnavailable]);

  // Graceful Fallback to 2D Editorial BodyAtlasSvg when WebGL is unavailable or context is lost
  if (webglUnavailable) {
    return (
      <BodyAtlasSvg
        regions={regions}
        selectedRegionCode={selectedRegionCode}
        onSelectRegion={onSelectRegion}
        compact={compact}
        showLeaderLine={showLeaderLine}
      />
    );
  }

  return (
    <div
      ref={stageRef}
      className={cn(
        'relative flex w-full max-w-full flex-col overflow-hidden rounded-[26px] border border-border/85 select-none',
        // Warm Pastel Editorial stage mist (Light + Warm Dark)
        'bg-[radial-gradient(ellipse_at_50%_42%,_rgba(241,238,252,0.56)_0%,_rgba(251,249,252,0.92)_56%,_rgba(247,245,250,0.98)_100%)]',
        'dark:bg-[radial-gradient(ellipse_at_50%_42%,_rgba(140,130,214,0.14)_0%,_rgba(25,23,34,0.95)_58%,_rgba(20,18,28,0.99)_100%)]',
        compact ? 'h-[404px]' : 'h-[560px] xl:h-[590px]',
      )}
    >
      {/* Top Bar: Title + Front/Back/Side 3D Camera Presets + Attention Counter */}
      <div
        className={cn(
          'relative z-20 flex items-center justify-between gap-2',
          compact ? 'px-3 pt-2.5 pb-1' : 'px-4 pt-3.5 pb-1.5',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'font-semibold tracking-[-0.015em] text-foreground whitespace-nowrap',
              compact ? 'text-xs' : 'text-[13px]',
            )}
          >
            身体图谱
          </span>
          <SegmentedTabs<CameraPreset>
            options={CAMERA_PRESET_OPTIONS}
            value={cameraPreset}
            onChange={(next) => {
              if (next === 'front' || next === 'back' || next === 'side') {
                handleSelectCameraPreset(next);
              }
            }}
            ariaLabel="身体图谱三维视角切换"
            size="sm"
            className="bg-card/75 backdrop-blur-xs"
          />
        </div>

        <div
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/85 bg-card/85 font-medium text-foreground shadow-[0_2px_10px_-4px_rgba(28,25,42,0.1)] backdrop-blur-xs tabular-nums',
            compact ? 'px-2.5 py-0.5 text-[11px]' : 'px-3 py-1 text-xs',
          )}
        >
          <span
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              attentionCount > 0 ? 'bg-accent-lavender' : 'bg-nodata-fg',
            )}
            aria-hidden="true"
          />
          <span>{attentionCount} 个关注部位</span>
        </div>
      </div>

      {/* Dedicated Systemic Metabolic Zone Capsule (Medical Safety Redline: NEVER mapped to a single organ) */}
      <div
        className={cn(
          'z-20',
          compact
            ? 'relative mx-3 mt-1.5 mb-0.5'
            : 'absolute top-[58px] left-3.5',
        )}
      >
        <button
          ref={metabolicBtnRef}
          type="button"
          onClick={() => onSelectRegion('metabolic')}
          aria-pressed={metabolicSelected}
          aria-label={`${metabolicLabel}（全身性代谢指标，非单一脏器）：${getStatusVisual(metabolicStatus).label}`}
          className={cn(
            'group text-left transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            compact
              ? 'flex w-full items-center justify-between gap-2 rounded-2xl px-3 py-2'
              : 'flex max-w-[174px] flex-col items-start gap-1.5 rounded-[18px] px-3 py-2.5',
            'border backdrop-blur-md',
            metabolicSelected
              ? 'border-primary/40 bg-card/96 shadow-[0_10px_28px_-12px_rgba(35,30,48,0.28)] ring-2 ring-accent-lavender/35 dark:border-primary/50 dark:bg-card/95'
              : 'border-border/90 bg-card/86 shadow-[0_6px_20px_-10px_rgba(28,25,42,0.12)] hover:border-accent-lavender-border hover:bg-card/96',
          )}
        >
          {compact ? (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={cn(
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-full border',
                    metabolicStatus === 'report_abnormal' &&
                      'border-destructive-border bg-destructive-surface text-destructive',
                    metabolicStatus === 'follow_up_needed' &&
                      'border-warning-border bg-warning-surface text-warning',
                    metabolicStatus === 'has_records' &&
                      'border-accent-lavender-border bg-accent-lavender-soft text-accent-lavender-fg',
                    metabolicStatus === 'no_data' &&
                      'border-nodata-border bg-nodata-bg text-nodata-fg',
                  )}
                >
                  <Layers
                    className="h-3.5 w-3.5 stroke-[1.6]"
                    aria-hidden="true"
                  />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold tracking-[-0.01em] text-foreground">
                    {metabolicLabel}
                  </p>
                  <p className="truncate text-[10px] text-muted-foreground">
                    全身性代谢指标 · 非单一脏器
                  </p>
                </div>
              </div>
              <div className="shrink-0">
                <BodyRegionStatusPill status={metabolicStatus} />
              </div>
            </>
          ) : (
            <>
              <div className="flex w-full items-center gap-1.5">
                <span
                  className={cn(
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-full border',
                    metabolicStatus === 'report_abnormal' &&
                      'border-destructive-border bg-destructive-surface text-destructive',
                    metabolicStatus === 'follow_up_needed' &&
                      'border-warning-border bg-warning-surface text-warning',
                    metabolicStatus === 'has_records' &&
                      'border-accent-lavender-border bg-accent-lavender-soft text-accent-lavender-fg',
                    metabolicStatus === 'no_data' &&
                      'border-nodata-border bg-nodata-bg text-nodata-fg',
                  )}
                >
                  <Layers
                    className="h-3.5 w-3.5 stroke-[1.6]"
                    aria-hidden="true"
                  />
                </span>
                <span className="truncate text-xs font-semibold tracking-[-0.01em] text-foreground">
                  {metabolicLabel}
                </span>
              </div>

              <div className="origin-left scale-[0.92]">
                <BodyRegionStatusPill status={metabolicStatus} />
              </div>

              <p className="text-[10.5px] leading-snug text-muted-foreground">
                全身性代谢指标 · 非单一脏器
              </p>
            </>
          )}
        </button>
      </div>

      {/* Main 3D WebGL Canvas Stage */}
      <div
        ref={canvasHostRef}
        role="region"
        aria-label="三维交互身体图谱，可拖拽旋转 360 度、缩放并点击部位查看档案记录"
        className={cn(
          'relative flex-1 min-h-0 w-full',
          cursorStyle === 'pointer' && 'cursor-pointer',
          cursorStyle === 'grab' && 'cursor-grab',
          cursorStyle === 'grabbing' && 'cursor-grabbing',
        )}
      />

      {/* Crisp SVG Overlay: Smooth Cubic Bezier Leader Line to Right Detail Card */}
      {showLeaderLine && !compact && (
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-15 h-full w-full overflow-visible"
        >
          <g
            ref={leaderGroupRef}
            style={{ opacity: 0, transition: 'opacity 180ms ease' }}
          >
            <path
              ref={leaderHaloPathRef}
              fill="none"
              strokeWidth="4.5"
              strokeLinecap="round"
              opacity="0.14"
            />
            <path
              ref={leaderMainPathRef}
              fill="none"
              strokeWidth="1.5"
              strokeLinecap="round"
              opacity="0.88"
            />
            <circle ref={leaderDotRef} r="2.6" />
          </g>
        </svg>
      )}

      {/* 3D-to-2D Projected Dual-Channel 4-State Hotspot Pins (Zero-Rerender DOM Transform Overlay) */}
      <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
        {ANATOMICAL_HOTSPOTS.map((spot) => {
          const card = regionMap.get(spot.code);
          const status: BodyRegionStatus = card?.status ?? 'no_data';
          const label = card?.region_label || spot.defaultLabel;
          const visual = getStatusVisual(status);
          const selected = selectedRegionCode === spot.code;
          const hovered = hoveredCode === spot.code;
          const showPill = selected || hovered;

          return (
            <div
              key={spot.code}
              ref={(node) => {
                hotspotElRefs.current[spot.code] = node;
              }}
              data-pill-side="left"
              className="group/pin"
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                opacity: 0,
                willChange: 'transform, opacity',
                transition: 'opacity 150ms ease',
              }}
            >
              <div className="relative flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => onSelectRegion(spot.code)}
                  onKeyDown={(e) => handleHotspotKeyDown(e, spot.code)}
                  onMouseEnter={() => setHoveredCode(spot.code)}
                  onMouseLeave={() =>
                    setHoveredCode((curr) =>
                      curr === spot.code ? null : curr,
                    )
                  }
                  onFocus={() => setHoveredCode(spot.code)}
                  onBlur={() =>
                    setHoveredCode((curr) =>
                      curr === spot.code ? null : curr,
                    )
                  }
                  aria-pressed={selected}
                  aria-label={`${label}：${visual.label}`}
                  title={`${label} · ${visual.label}`}
                  className={cn(
                    'group relative flex items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    compact ? 'h-9 w-9' : 'h-8 w-8',
                  )}
                >
                  {/* Soft ambient status halo */}
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute rounded-full transition-all duration-200',
                      visual.haloBgClass,
                      selected
                        ? 'h-8 w-8 scale-105'
                        : hovered
                          ? 'h-7 w-7 scale-100'
                          : status === 'no_data'
                            ? 'h-5 w-5'
                            : 'h-6 w-6',
                    )}
                  />

                  {/* Dual-channel status badge: distinct border/fill + crisp 1.5px Lucide icon */}
                  <span
                    aria-hidden="true"
                    className={cn(
                      'relative flex items-center justify-center rounded-full border-[1.75px] shadow-[0_3px_10px_-3px_rgba(28,25,42,0.22)] transition-all duration-200',
                      selected
                        ? 'h-[22px] w-[22px] border-primary bg-primary text-primary-foreground'
                        : cn(
                            status === 'no_data'
                              ? 'h-[18px] w-[18px]'
                              : 'h-[20px] w-[20px]',
                            'bg-card/95',
                            visual.pinRingClass,
                            visual.pinTextClass,
                          ),
                    )}
                  >
                    {renderStatusIcon(
                      status,
                      cn(
                        'stroke-[1.9]',
                        selected
                          ? cn('h-3 w-3', visual.pillAccentClass)
                          : status === 'no_data'
                            ? 'h-2.5 w-2.5'
                            : 'h-3 w-3',
                      ),
                    )}
                  </span>
                </button>

                {/* Floating Editorial Tag Pill (Dual-Channel Icon + Chinese Region + Chinese Status) */}
                {showPill && (
                  <div
                    aria-hidden="true"
                    className={cn(
                      'pointer-events-none absolute top-1/2 flex -translate-y-1/2 items-center gap-1.5 rounded-full border px-2.5 py-1 whitespace-nowrap shadow-[0_8px_22px_-8px_rgba(28,25,42,0.28)] backdrop-blur-md transition-all duration-150',
                      'group-data-[pill-side=left]/pin:right-[calc(100%+4px)] group-data-[pill-side=right]/pin:left-[calc(100%+4px)]',
                      selected
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-card/95 text-foreground',
                    )}
                  >
                    {renderStatusIcon(
                      status,
                      cn(
                        'h-3 w-3 shrink-0 stroke-[1.85]',
                        selected ? visual.pillAccentClass : visual.pinTextClass,
                      ),
                    )}
                    <span className="text-[11px] font-semibold tracking-[-0.01em]">
                      {label}
                    </span>
                    <span
                      className={cn(
                        'text-[10px] font-medium',
                        selected ? visual.pillAccentClass : visual.pinTextClass,
                      )}
                    >
                      {visual.shortLabel}
                    </span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Bottom Floating Control Toolbar (Full | Focus | - Zoom% + | Reset | Drag Hint) */}
      <div
        className={cn(
          'pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center gap-1.5 px-2',
          compact ? 'bottom-2' : 'bottom-3.5',
        )}
      >
        <div
          role="toolbar"
          aria-label="身体图谱三维视图与缩放控制"
          className={cn(
            'pointer-events-auto inline-flex max-w-full items-center rounded-full border border-border/90 bg-card/92 shadow-[0_8px_24px_-10px_rgba(28,25,42,0.16)] backdrop-blur-md dark:bg-card/90 dark:shadow-[0_10px_28px_-10px_rgba(0,0,0,0.58)]',
            compact ? 'gap-0.5 px-1.5 py-1' : 'gap-1 px-2 py-1',
          )}
        >
          {/* 全身 mode button */}
          <button
            type="button"
            onClick={handleSelectFullMode}
            aria-pressed={focusMode === 'full'}
            className={cn(
              'inline-flex items-center gap-1 rounded-full font-medium whitespace-nowrap transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
              compact ? 'h-7 px-2.5 text-[11px]' : 'h-7 px-3 text-xs',
              focusMode === 'full'
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:bg-surface-subtle hover:text-foreground',
            )}
          >
            <User
              className="h-3.5 w-3.5 shrink-0 stroke-[1.6]"
              aria-hidden="true"
            />
            <span>全身</span>
          </button>

          {/* 部位聚焦 mode button */}
          <button
            type="button"
            onClick={handleSelectFocusMode}
            aria-pressed={focusMode === 'focus'}
            className={cn(
              'inline-flex items-center gap-1 rounded-full font-medium whitespace-nowrap transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
              compact ? 'h-7 px-2.5 text-[11px]' : 'h-7 px-3 text-xs',
              focusMode === 'focus'
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:bg-surface-subtle hover:text-foreground',
            )}
          >
            <Focus
              className="h-3.5 w-3.5 shrink-0 stroke-[1.6]"
              aria-hidden="true"
            />
            <span>{compact ? '部位' : '部位聚焦'}</span>
          </button>

          <span
            className="mx-0.5 h-4 w-px shrink-0 bg-border"
            aria-hidden="true"
          />

          {/* Zoom out */}
          <button
            type="button"
            onClick={() => handleZoomBy(-ZOOM_STEP_PERCENT)}
            disabled={zoomPercent <= MIN_ZOOM_PERCENT}
            aria-label="缩小图谱"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          >
            <Minus className="h-3.5 w-3.5 stroke-[1.7]" aria-hidden="true" />
          </button>

          {/* Zoom percentage readout */}
          <span
            aria-live="polite"
            className={cn(
              'text-center font-medium text-foreground tabular-nums',
              compact ? 'min-w-[36px] text-[11px]' : 'min-w-[42px] text-xs',
            )}
          >
            {zoomPercent}%
          </span>

          {/* Zoom in */}
          <button
            type="button"
            onClick={() => handleZoomBy(ZOOM_STEP_PERCENT)}
            disabled={zoomPercent >= MAX_ZOOM_PERCENT}
            aria-label="放大图谱"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          >
            <Plus className="h-3.5 w-3.5 stroke-[1.7]" aria-hidden="true" />
          </button>

          <span
            className="mx-0.5 h-4 w-px shrink-0 bg-border"
            aria-hidden="true"
          />

          {/* Reset button */}
          <button
            type="button"
            onClick={handleReset}
            aria-label="重置视图"
            title="重置视图"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          >
            <RotateCcw
              className="h-3.5 w-3.5 stroke-[1.65]"
              aria-hidden="true"
            />
          </button>

          {/* Subtle drag-to-orbit hint (desktop inline inside toolbar) */}
          {!compact && (
            <>
              <span
                className="mx-0.5 hidden h-4 w-px shrink-0 bg-border sm:inline-block"
                aria-hidden="true"
              />
              <span className="hidden items-center gap-1 pr-2 pl-1 text-[11px] text-muted-foreground whitespace-nowrap sm:inline-flex">
                <MoveHorizontal
                  className="h-3 w-3 shrink-0 stroke-[1.6]"
                  aria-hidden="true"
                />
                <span>拖拽旋转</span>
              </span>
            </>
          )}
        </div>

        {/* Compact mobile whisper cue */}
        {compact && (
          <span className="inline-flex items-center gap-1 rounded-full bg-card/70 px-2 py-0.5 text-[10px] text-muted-foreground backdrop-blur-xs">
            <MoveHorizontal
              className="h-2.5 w-2.5 shrink-0 stroke-[1.6]"
              aria-hidden="true"
            />
            <span>拖拽旋转</span>
          </span>
        )}
      </div>
    </div>
  );
}
