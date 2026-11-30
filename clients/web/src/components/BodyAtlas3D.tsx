import {
  AlertCircle,
  Clock,
  FileText,
  Focus,
  Layers,
  Minus,
  MinusCircle,
  Plus,
  RotateCcw,
  Scan,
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
import {
  ORGAN_ANCHORS,
  applyOrganDecorTheme,
  buildAnatomicalOrgans,
  type AnatomicalRegionCode,
} from '@/components/bodyAtlas/anatomicalOrgans';
import {
  HUMAN_LANDMARKS,
  buildHumanShell,
} from '@/components/bodyAtlas/humanShell';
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
type FocusMode = 'upper' | 'full' | 'focus';

interface CameraGoal {
  target: THREE.Vector3;
  azimuth: number;
  polar: number;
  distance: number;
}

// Fallback Chinese labels when the API card omits `region_label`
const REGION_DEFAULT_LABELS: Record<AnatomicalRegionCode, string> = {
  thyroid: '甲状腺',
  respiratory: '呼吸系统',
  cardiovascular: '心血管',
  digestive: '消化系统',
  musculoskeletal: '骨骼肌肉',
};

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

// Full-body baseline (100% zoom) and default upper-body portrait framing (~172% zoom,
// head through upper thighs so internal organs and torso silhouette are large and clear).
const CAMERA_FOV_DEG = 32;
const BODY_TOP_Y = HUMAN_LANDMARKS.headTopY;
const BODY_FLOOR_Y = HUMAN_LANDMARKS.floorY;
const FULL_BODY_FILL_RATIO = 0.9;
const FULL_VIEW_POLAR = Math.PI * 0.485;
const BASE_FULL_TARGET = new THREE.Vector3(
  0,
  (BODY_TOP_Y + BODY_FLOOR_Y) / 2 - 0.02,
  0,
);
const BASE_FULL_DISTANCE =
  (BODY_TOP_Y - BODY_FLOOR_Y) /
  (FULL_BODY_FILL_RATIO *
    2 *
    Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV_DEG / 2)));

const UPPER_TOP_Y = BODY_TOP_Y + 0.05;
const UPPER_BOTTOM_Y = HUMAN_LANDMARKS.crotch.y - 0.3;
const UPPER_BODY_FILL_RATIO = 0.94;
const BASE_UPPER_TARGET = new THREE.Vector3(
  0,
  (UPPER_TOP_Y + UPPER_BOTTOM_Y) / 2 - 0.02,
  0,
);
const BASE_UPPER_DISTANCE =
  (UPPER_TOP_Y - UPPER_BOTTOM_Y) /
  (UPPER_BODY_FILL_RATIO *
    2 *
    Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV_DEG / 2)));

const MIN_ZOOM_PERCENT = 80;
const MAX_ZOOM_PERCENT = 280;
const ZOOM_STEP_PERCENT = 20;
const PILL_EDGE_CLEARANCE = 172;
const BASE_UPPER_ZOOM_PERCENT = Math.min(
  MAX_ZOOM_PERCENT,
  Math.max(
    MIN_ZOOM_PERCENT,
    Math.round((BASE_FULL_DISTANCE / BASE_UPPER_DISTANCE) * 100),
  ),
);

interface StudioLightingPalette {
  exposure: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  key: number;
  keyIntensity: number;
  fill: number;
  fillIntensity: number;
  rim: number;
  rimIntensity: number;
}

// Soft, even, low-contrast studio wash (Light: neutral cool-gray studio; Dark: warm deep plum)
const STUDIO_LIGHTING: Record<'light' | 'dark', StudioLightingPalette> = {
  light: {
    exposure: 1.0,
    hemiSky: 0xffffff,
    hemiGround: 0xe7e4ec,
    hemiIntensity: 1.85,
    key: 0xfffaf6,
    keyIntensity: 0.85,
    fill: 0xf4f2ff,
    fillIntensity: 0.5,
    rim: 0xffffff,
    rimIntensity: 0.6,
  },
  dark: {
    exposure: 1.05,
    hemiSky: 0xf1ecff,
    hemiGround: 0x2e2640,
    hemiIntensity: 1.55,
    key: 0xffe9de,
    keyIntensity: 0.8,
    fill: 0xd9d0ff,
    fillIntensity: 0.45,
    rim: 0xcfc4ff,
    rimIntensity: 0.75,
  },
};
const MIN_CAMERA_DISTANCE = BASE_FULL_DISTANCE / (MAX_ZOOM_PERCENT / 100);
const MAX_CAMERA_DISTANCE = BASE_FULL_DISTANCE / (MIN_ZOOM_PERCENT / 100);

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
  /** Icon / status-text colour on neutral card or halo surfaces */
  textClass: string;
  /** Tinted icon chip inside the tooltip pill (surface + border + icon colour) */
  chipClass: string;
  /** Border tint of the selected tooltip pill */
  pillBorderClass: string;
  /** Ring tint around the selected pin halo */
  haloRingClass: string;
}

function getStatusVisual(status: BodyRegionStatus): StatusVisual {
  switch (status) {
    case 'report_abnormal':
      return {
        label: '报告标注异常',
        shortLabel: '报告异常',
        strokeVar: 'var(--destructive)',
        textClass: 'text-destructive',
        chipClass:
          'border-destructive-border bg-destructive-surface text-destructive',
        pillBorderClass: 'border-destructive-border',
        haloRingClass: 'ring-destructive/55',
      };
    case 'follow_up_needed':
      return {
        label: '需复查',
        shortLabel: '需复查',
        strokeVar: 'var(--warning)',
        textClass: 'text-warning',
        chipClass: 'border-warning-border bg-warning-surface text-warning',
        pillBorderClass: 'border-warning-border',
        haloRingClass: 'ring-warning/55',
      };
    case 'has_records':
      return {
        label: '有关联记录',
        shortLabel: '有记录',
        strokeVar: 'var(--accent-lavender)',
        textClass: 'text-accent-lavender-fg',
        chipClass:
          'border-accent-lavender-border bg-accent-lavender-soft text-accent-lavender-fg',
        pillBorderClass: 'border-accent-lavender-border',
        haloRingClass: 'ring-accent-lavender/60',
      };
    case 'no_data':
    default:
      // Medical safety redline: no_data MUST remain neutral warm gray, NEVER green
      return {
        label: '暂无资料',
        shortLabel: '暂无资料',
        strokeVar: 'var(--nodata-fg)',
        textClass: 'text-nodata-fg',
        chipClass: 'border-nodata-border bg-nodata-bg text-nodata-fg',
        pillBorderClass: 'border-nodata-border',
        haloRingClass: 'ring-nodata-fg/45',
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
      return <Clock className={className} aria-hidden="true" />;
    case 'has_records':
      return <FileText className={className} aria-hidden="true" />;
    case 'no_data':
    default:
      return <MinusCircle className={className} aria-hidden="true" />;
  }
}

function createFloorShadowTexture(isDark: boolean): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, 2, half, half, half);
    if (isDark) {
      grad.addColorStop(0, 'rgba(8, 6, 14, 0.42)');
      grad.addColorStop(0.38, 'rgba(10, 8, 18, 0.22)');
      grad.addColorStop(0.72, 'rgba(12, 10, 20, 0.06)');
      grad.addColorStop(1, 'rgba(12, 10, 20, 0)');
    } else {
      grad.addColorStop(0, 'rgba(70, 66, 84, 0.22)');
      grad.addColorStop(0.38, 'rgba(90, 86, 104, 0.11)');
      grad.addColorStop(0.72, 'rgba(110, 106, 124, 0.03)');
      grad.addColorStop(1, 'rgba(110, 106, 124, 0)');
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
  shellMaterial: THREE.Material,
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
  const [focusMode, setFocusMode] = useState<FocusMode>('upper');
  const [zoomPercent, setZoomPercent] = useState<number>(
    BASE_UPPER_ZOOM_PERCENT,
  );
  const [hoveredCode, setHoveredCode] = useState<AnatomicalRegionCode | null>(
    null,
  );
  const [cursorStyle, setCursorStyle] = useState<
    'grab' | 'grabbing' | 'pointer'
  >('grab');

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);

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
  const zoomReportedRef = useRef<number>(BASE_UPPER_ZOOM_PERCENT);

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
        target: BASE_UPPER_TARGET.clone(),
        azimuth: 0,
        polar: FULL_VIEW_POLAR,
        distance: BASE_UPPER_DISTANCE,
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
        const spec = ORGAN_ANCHORS.find((h) => h.code === code);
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
      // Systemic metabolic or unselected fallback: calm upper-body overview
      return {
        target: BASE_UPPER_TARGET.clone(),
        azimuth: 0,
        polar: FULL_VIEW_POLAR,
        distance: BASE_UPPER_DISTANCE,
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

  const handleSelectUpperMode = useCallback(() => {
    setFocusMode('upper');
    const current = getCurrentSpherical();
    flyToGoal({
      target: BASE_UPPER_TARGET,
      azimuth: current.azimuth,
      polar: FULL_VIEW_POLAR,
      distance: BASE_UPPER_DISTANCE,
    });
  }, [flyToGoal, getCurrentSpherical]);

  const handleSelectFullMode = useCallback(() => {
    setFocusMode('full');
    const current = getCurrentSpherical();
    flyToGoal({
      target: BASE_FULL_TARGET,
      azimuth: current.azimuth,
      polar: FULL_VIEW_POLAR,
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
    setFocusMode('upper');
    setCameraPreset('front');
    flyToGoal({
      target: BASE_UPPER_TARGET,
      azimuth: 0,
      polar: FULL_VIEW_POLAR,
      distance: BASE_UPPER_DISTANCE,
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
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1;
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
      CAMERA_FOV_DEG,
      initialW / initialH,
      0.1,
      40,
    );
    const initialSph = new THREE.Spherical(
      BASE_UPPER_DISTANCE,
      FULL_VIEW_POLAR,
      0,
    );
    camera.position
      .copy(BASE_UPPER_TARGET)
      .add(new THREE.Vector3().setFromSpherical(initialSph));
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, domCanvas);
    controls.target.copy(BASE_UPPER_TARGET);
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

    // Soft, even studio lighting: a dominant hemisphere wash plus three gentle,
    // low-intensity directional lights (no cast shadows, no harsh specular hotspots).
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0xffffff, 1);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1);
    keyLight.position.set(1.6, 3.4, 5.2);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xffffff, 1);
    fillLight.position.set(-3.6, 1.2, 3.4);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffffff, 1);
    rimLight.position.set(-1.8, 2.6, -4.6);
    scene.add(rimLight);

    const applyStudioLights = (dark: boolean) => {
      const p = dark ? STUDIO_LIGHTING.dark : STUDIO_LIGHTING.light;
      renderer.toneMappingExposure = p.exposure;
      hemiLight.color.setHex(p.hemiSky);
      hemiLight.groundColor.setHex(p.hemiGround);
      hemiLight.intensity = p.hemiIntensity;
      keyLight.color.setHex(p.key);
      keyLight.intensity = p.keyIntensity;
      fillLight.color.setHex(p.fill);
      fillLight.intensity = p.fillIntensity;
      rimLight.color.setHex(p.rim);
      rimLight.intensity = p.rimIntensity;
    };
    applyStudioLights(initialDark);

    // Subtle soft elliptical floor contact shadow (no pedestal ring)
    let shadowTexture = createFloorShadowTexture(initialDark);
    const floorShadowMat = new THREE.MeshBasicMaterial({
      map: shadowTexture,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    const floorShadow = new THREE.Mesh(
      new THREE.CircleGeometry(1, 48),
      floorShadowMat,
    );
    floorShadow.rotation.x = -Math.PI / 2;
    floorShadow.scale.set(0.82, 0.46, 1);
    floorShadow.position.set(0, BODY_FLOOR_Y - 0.004, 0.02);
    floorShadow.renderOrder = 0;
    scene.add(floorShadow);

    // Seamless frosted-glass athletic human shell (SDF surface-nets mesh, Fresnel glass shader).
    // Render orders: back wall 1 (before organs 2..6), front glass 10 (after organs). No depth prepass.
    const shell = buildHumanShell(initialDark);
    scene.add(shell.group);

    // Optional local GLB human model override (only loaded when `modelUrl` is explicitly set).
    // The GLB reuses the procedural shell's front glass material so the look stays consistent.
    let externalModelGroup: THREE.Group | null = null;
    const glbAbort = new AbortController();
    const shellFrontMesh = shell.group.getObjectByName('HumanShellFront');
    const shellGlassMaterial =
      shellFrontMesh instanceof THREE.Mesh &&
      shellFrontMesh.material instanceof THREE.Material
        ? shellFrontMesh.material
        : null;
    if (modelUrl && shellGlassMaterial) {
      void loadExternalHumanGlb(
        modelUrl,
        shellGlassMaterial,
        glbAbort.signal,
      ).then((loaded) => {
        if (!loaded) return;
        if (glbAbort.signal.aborted) {
          disposeObject3D(loaded, shellGlassMaterial);
          return;
        }
        externalModelGroup = loaded;
        shell.group.visible = false;
        scene.add(loaded);
      });
    }

    // Large vivid translucent anatomical organs inside the glass body
    const { organsRoot, hitMeshes, bindings } =
      buildAnatomicalOrgans(initialDark);
    scene.add(organsRoot);

    // Reactive Light / Warm Dark Theme Observer (watches `.dark` class on <html>)
    let isDarkCurrent = initialDark;
    const applyThemePalette = (dark: boolean) => {
      isDarkCurrent = dark;
      applyStudioLights(dark);
      shell.applyTheme(dark);
      applyOrganDecorTheme(organsRoot, dark);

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
          targetOpacity = Math.min(b.activeOpacity, b.baseOpacity + 0.14);
          targetEmissive = isDarkCurrent ? 0.34 : 0.24;
        } else if (hasAnatomicalSelection) {
          // Unselected organs soften to their authored dim level (never brighter than base)
          targetOpacity = Math.min(b.baseOpacity, b.dimOpacity);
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
      for (const spec of ORGAN_ANCHORS) {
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
        // Selected pill sits left of the pin (the leader line exits to the right);
        // hover pills open outward from the body midline; both stay inside the stage.
        let pillSide: 'left' | 'right' =
          isSel || px <= stageWidth / 2 ? 'left' : 'right';
        if (pillSide === 'left' && px < PILL_EDGE_CLEARANCE) pillSide = 'right';
        if (pillSide === 'right' && px > stageWidth - PILL_EDGE_CLEARANCE) {
          pillSide = 'left';
        }
        el.dataset.pillSide = pillSide;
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
          }
          // The systemic 代谢专区 capsule draws no leader line: a line from the
          // lower-left capsule to the detail card would have to cross the body.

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
        disposeObject3D(externalModelGroup, shellGlassMaterial ?? undefined);
      }
      // Shell owns its geometry + both glass materials; detach before the generic sweep
      shell.dispose();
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
        // Calm studio mist: light cool-gray radial (Light) / warm deep-plum radial (Dark)
        'bg-[radial-gradient(ellipse_90%_75%_at_50%_40%,#e9e8ec_0%,#dad9df_50%,#c9c8cf_100%)]',
        'dark:bg-[radial-gradient(ellipse_88%_72%_at_50%_40%,rgba(122,106,172,0.26)_0%,rgba(38,32,54,0.97)_50%,rgba(22,19,31,1)_100%)]',
        compact ? 'h-auto' : 'h-full min-h-[560px]',
      )}
    >
      {/* Top Bar: Title + Front/Back/Side 3D Camera Presets + Attention Counter */}
      <div
        className={cn(
          'relative z-20 flex items-center justify-between gap-2',
          compact ? 'px-3 pt-2.5 pb-1' : 'px-4 pt-3 pb-1',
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
            ? 'relative mx-3 mt-1 mb-0.5'
            : // Upper-left open space beside the head: clear of arms/hands in 上半身 view and clear of thyroid pins
              'absolute top-[52px] left-3.5',
        )}
      >
        <button
          type="button"
          onClick={() => onSelectRegion('metabolic')}
          aria-pressed={metabolicSelected}
          aria-label={`${metabolicLabel}（全身性代谢指标，非单一脏器）：${getStatusVisual(metabolicStatus).label}`}
          className={cn(
            'group text-left transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            compact
              ? 'flex w-full items-center justify-between gap-2 rounded-2xl px-3 py-1.5'
              : 'flex max-w-[158px] flex-col items-start gap-1 rounded-[16px] px-2.5 py-2',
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
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border',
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
                    className="h-3 w-3 stroke-[1.6]"
                    aria-hidden="true"
                  />
                </span>
                <span className="truncate text-[11.5px] font-semibold tracking-[-0.01em] text-foreground">
                  {metabolicLabel}
                </span>
              </div>

              <div className="origin-left scale-[0.88]">
                <BodyRegionStatusPill status={metabolicStatus} />
              </div>

              <p className="text-[10px] leading-tight text-muted-foreground">
                全身指标 · 非单一脏器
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
          // Desktop: canvas spans the whole stage so the upper-body portrait fills the hero frame;
          // compact: canvas sits below the in-flow metabolic capsule.
          compact
            ? 'relative z-0 h-[min(50vh,380px)] min-h-[300px] w-full shrink-0'
            : 'absolute inset-0 z-0 h-full w-full',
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
        {ORGAN_ANCHORS.map((spot) => {
          const card = regionMap.get(spot.code);
          const status: BodyRegionStatus = card?.status ?? 'no_data';
          const label = card?.region_label || REGION_DEFAULT_LABELS[spot.code];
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
                    compact ? 'h-10 w-10' : 'h-9 w-9',
                  )}
                >
                  {/* Soft frosted halo ring (white in Light, deep plum glass in Dark) */}
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute rounded-full border backdrop-blur-[3px] transition-all duration-200',
                      'border-white/95 bg-white/72 shadow-[0_0_0_5px_rgba(255,255,255,0.32),0_4px_14px_-4px_rgba(35,30,48,0.28)]',
                      'dark:border-white/25 dark:bg-[#2a2438]/82 dark:shadow-[0_0_0_5px_rgba(255,255,255,0.07),0_4px_14px_-4px_rgba(0,0,0,0.6)]',
                      selected
                        ? cn('h-[26px] w-[26px] ring-2', visual.haloRingClass)
                        : hovered
                          ? 'h-[24px] w-[24px]'
                          : 'h-[22px] w-[22px]',
                    )}
                  />

                  {selected ? (
                    // Selected: solid dark centre dot (reference style) + status ring on the halo
                    <span
                      aria-hidden="true"
                      className="relative h-[10px] w-[10px] rounded-full bg-[#231E30] shadow-[0_1px_3px_rgba(35,30,48,0.35)] dark:bg-[#F4F0FF]"
                    />
                  ) : (
                    // Idle: dual-channel status glyph (1.5px Lucide icon) inside the halo
                    renderStatusIcon(
                      status,
                      cn('relative h-3 w-3 stroke-[1.5]', visual.textClass),
                    )
                  )}
                </button>

                {/* Tooltip pill: tinted status icon chip + Chinese region label + Chinese status text */}
                {showPill && (
                  <div
                    aria-hidden="true"
                    className={cn(
                      'pointer-events-none absolute top-1/2 flex -translate-y-1/2 items-center gap-1.5 rounded-full border bg-card/95 py-[3px] pr-3 pl-[3px] whitespace-nowrap backdrop-blur-md transition-all duration-150',
                      'group-data-[pill-side=left]/pin:right-[calc(100%+2px)] group-data-[pill-side=right]/pin:left-[calc(100%+2px)]',
                      selected
                        ? cn(
                            visual.pillBorderClass,
                            'shadow-[0_10px_26px_-10px_rgba(35,30,48,0.38)] dark:shadow-[0_10px_26px_-8px_rgba(0,0,0,0.7)]',
                          )
                        : 'border-border/90 shadow-[0_6px_18px_-8px_rgba(35,30,48,0.26)] dark:shadow-[0_6px_18px_-8px_rgba(0,0,0,0.6)]',
                    )}
                  >
                    <span
                      className={cn(
                        'flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border',
                        visual.chipClass,
                      )}
                    >
                      {renderStatusIcon(status, 'h-3 w-3 stroke-[1.5]')}
                    </span>
                    <span className="text-[12px] font-semibold tracking-[-0.01em] text-foreground">
                      {label}
                    </span>
                    <span
                      className={cn('text-[11px] font-medium', visual.textClass)}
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

      {/* Bottom Floating Control Toolbar (Upper | Full | Focus | - Zoom% + | Reset) */}
      <div
        className={cn(
          'pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center gap-1.5 px-2',
          compact ? 'bottom-2' : 'bottom-3',
        )}
      >
        <div
          role="toolbar"
          aria-label="身体图谱三维视图与缩放控制"
          className={cn(
            'pointer-events-auto inline-flex max-w-full items-center rounded-full border border-border/90 bg-card/92 shadow-[0_8px_24px_-10px_rgba(28,25,42,0.16)] backdrop-blur-md dark:bg-card/90 dark:shadow-[0_10px_28px_-10px_rgba(0,0,0,0.58)]',
            compact ? 'gap-0.5 px-1.5 py-1' : 'gap-1 px-1.5 py-1',
          )}
        >
          {/* 上半身 default mode button */}
          <button
            type="button"
            onClick={handleSelectUpperMode}
            aria-pressed={focusMode === 'upper'}
            className={cn(
              'inline-flex items-center gap-1 rounded-full font-medium whitespace-nowrap transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
              compact ? 'h-7 px-2 text-[11px]' : 'h-7 px-2.5 text-xs',
              focusMode === 'upper'
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:bg-surface-subtle hover:text-foreground',
            )}
          >
            <Scan
              className="h-3.5 w-3.5 shrink-0 stroke-[1.6]"
              aria-hidden="true"
            />
            <span>上半身</span>
          </button>

          {/* 全身 mode button */}
          <button
            type="button"
            onClick={handleSelectFullMode}
            aria-pressed={focusMode === 'full'}
            className={cn(
              'inline-flex items-center gap-1 rounded-full font-medium whitespace-nowrap transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
              compact ? 'h-7 px-2 text-[11px]' : 'h-7 px-2.5 text-xs',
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
              compact ? 'h-7 px-2 text-[11px]' : 'h-7 px-2.5 text-xs',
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
              compact ? 'min-w-[34px] text-[11px]' : 'min-w-[40px] text-xs',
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
            title="重置视图（返回上半身正面）"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          >
            <RotateCcw
              className="h-3.5 w-3.5 stroke-[1.65]"
              aria-hidden="true"
            />
          </button>
        </div>
      </div>
    </div>
  );
}
