import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Focus,
  Layers,
  Minus,
  MinusCircle,
  Plus,
  RotateCcw,
  User,
} from 'lucide-react';
import { useId, useMemo, useState, type JSX, type KeyboardEvent } from 'react';
import { BodyRegionStatusPill, SegmentedTabs } from '@/components/ui';
import type { BodyRegionCard, BodyRegionStatus } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface BodyAtlasSvgProps {
  regions: BodyRegionCard[];
  selectedRegionCode: string | null;
  onSelectRegion: (regionCode: string) => void;
  compact?: boolean;
  showLeaderLine?: boolean;
}

type ViewSide = 'front' | 'back';
type FocusMode = 'full' | 'focus';
type AnatomicalRegionCode =
  | 'thyroid'
  | 'respiratory'
  | 'cardiovascular'
  | 'digestive'
  | 'musculoskeletal';

interface HotspotSpec {
  code: AnatomicalRegionCode;
  defaultLabel: string;
  front: { x: number; y: number; focusX: number; focusY: number };
  back: { x: number; y: number; focusX: number; focusY: number };
  backHint: string;
}

const ANATOMICAL_HOTSPOTS: readonly HotspotSpec[] = [
  {
    code: 'thyroid',
    defaultLabel: '甲状腺',
    front: { x: 200, y: 152, focusX: 200, focusY: 162 },
    back: { x: 200, y: 150, focusX: 200, focusY: 160 },
    backHint: '颈部投影',
  },
  {
    code: 'respiratory',
    defaultLabel: '呼吸系统',
    front: { x: 173, y: 209, focusX: 196, focusY: 214 },
    back: { x: 173, y: 206, focusX: 196, focusY: 214 },
    backHint: '上背肺区',
  },
  {
    code: 'cardiovascular',
    defaultLabel: '心血管',
    front: { x: 212, y: 226, focusX: 206, focusY: 226 },
    back: { x: 225, y: 216, focusX: 206, focusY: 220 },
    backHint: '胸背投影',
  },
  {
    code: 'digestive',
    defaultLabel: '消化系统',
    front: { x: 194, y: 286, focusX: 198, focusY: 286 },
    back: { x: 176, y: 294, focusX: 194, focusY: 288 },
    backHint: '腰腹投影',
  },
  {
    code: 'musculoskeletal',
    defaultLabel: '骨骼肌肉',
    front: { x: 254, y: 184, focusX: 216, focusY: 224 },
    back: { x: 200, y: 262, focusX: 200, focusY: 256 },
    backHint: '脊柱腰背',
  },
] as const;

const VIEW_SIDE_OPTIONS = [
  { value: 'front' as const, label: '正面' },
  { value: 'back' as const, label: '背面' },
];

const MIN_ZOOM = 80;
const MAX_ZOOM = 180;
const ZOOM_STEP = 20;
const VIEWBOX_CENTER_X = 200;
const VIEWBOX_CENTER_Y = 288;

// 100% original symmetric human contour centered at x = 200 (y = 66..528)
const HUMAN_SILHOUETTE_PATH = [
  'M 200 66',
  'C 217 66, 226 79, 225 96',
  'C 228 98, 228 107, 224 111',
  'C 222 120, 217 126, 212 129',
  'C 212 137, 213 145, 217 152',
  'C 226 159, 246 162, 258 170',
  'C 267 176, 272 188, 275 202',
  'C 279 224, 285 248, 291 272',
  'C 297 294, 303 316, 308 336',
  'C 314 346, 319 358, 318 368',
  'C 317 375, 313 381, 308 381',
  'C 303 381, 299 374, 298 366',
  'C 296 368, 292 367, 291 362',
  'C 291 354, 294 346, 295 338',
  'C 289 316, 281 292, 274 272',
  'C 267 252, 259 230, 253 212',
  'C 252 228, 249 246, 246 262',
  'C 243 276, 242 288, 244 300',
  'C 247 316, 253 332, 253 352',
  'C 253 380, 248 416, 244 448',
  'C 246 472, 244 498, 237 528',
  'L 218 528',
  'C 217 498, 217 472, 215 448',
  'C 213 418, 209 384, 204 362',
  'C 202 358, 198 358, 196 362',
  'C 191 384, 187 418, 185 448',
  'C 183 472, 183 498, 182 528',
  'L 163 528',
  'C 156 498, 154 472, 156 448',
  'C 152 416, 147 380, 147 352',
  'C 147 332, 153 316, 156 300',
  'C 158 288, 157 276, 154 262',
  'C 151 246, 148 228, 147 212',
  'C 141 230, 133 252, 126 272',
  'C 119 292, 111 316, 105 338',
  'C 106 346, 109 354, 109 362',
  'C 108 367, 104 368, 102 366',
  'C 101 374, 97 381, 92 381',
  'C 87 381, 83 375, 82 368',
  'C 81 358, 86 346, 92 336',
  'C 97 316, 103 294, 109 272',
  'C 115 248, 121 224, 125 202',
  'C 128 188, 133 176, 142 170',
  'C 154 162, 174 159, 183 152',
  'C 187 145, 188 137, 188 129',
  'C 183 126, 178 120, 176 111',
  'C 172 107, 172 98, 175 96',
  'C 174 79, 183 66, 200 66 Z',
].join(' ');

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isAttentionStatus(status: BodyRegionStatus): boolean {
  return (
    status === 'report_abnormal' ||
    status === 'follow_up_needed' ||
    status === 'has_records'
  );
}

interface StatusVisual {
  label: string;
  shortLabel: string;
  stroke: string;
  fill: string;
  pillAccent: string;
  surface: string;
  border: string;
  ringOpacity: number;
}

function getStatusVisual(status: BodyRegionStatus): StatusVisual {
  switch (status) {
    case 'report_abnormal':
      return {
        label: '报告标注异常',
        shortLabel: '报告异常',
        stroke: 'var(--destructive)',
        fill: 'var(--destructive)',
        pillAccent: 'var(--atlas-pill-abnormal)',
        surface: 'var(--destructive-surface)',
        border: 'var(--destructive-border)',
        ringOpacity: 0.24,
      };
    case 'follow_up_needed':
      return {
        label: '需复查',
        shortLabel: '需复查',
        stroke: 'var(--warning)',
        fill: 'var(--warning)',
        pillAccent: 'var(--atlas-pill-warning)',
        surface: 'var(--warning-surface)',
        border: 'var(--warning-border)',
        ringOpacity: 0.24,
      };
    case 'has_records':
      return {
        label: '有关联记录',
        shortLabel: '有关联记录',
        stroke: 'var(--accent-lavender)',
        fill: 'var(--accent-lavender)',
        pillAccent: 'var(--atlas-pill-lavender)',
        surface: 'var(--accent-lavender-soft)',
        border: 'var(--accent-lavender-border)',
        ringOpacity: 0.22,
      };
    case 'no_data':
    default:
      // Medical safety redline: no_data MUST remain neutral warm gray, NEVER green
      return {
        label: '暂无资料',
        shortLabel: '暂无资料',
        stroke: 'var(--nodata-fg)',
        fill: 'var(--nodata-fg)',
        pillAccent: 'var(--atlas-pill-nodata)',
        surface: 'var(--nodata-bg)',
        border: 'var(--nodata-border)',
        ringOpacity: 0.14,
      };
  }
}

function renderStatusSvgIcon(
  status: BodyRegionStatus,
  x: number,
  y: number,
  color: string,
): JSX.Element {
  const iconProps = {
    x,
    y,
    width: 13,
    height: 13,
    strokeWidth: 1.85,
    color,
    'aria-hidden': true as const,
  };
  switch (status) {
    case 'report_abnormal':
      return <AlertCircle {...iconProps} />;
    case 'follow_up_needed':
      return <CalendarClock {...iconProps} />;
    case 'has_records':
      return <CheckCircle2 {...iconProps} />;
    case 'no_data':
    default:
      return <MinusCircle {...iconProps} />;
  }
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

const SPINE_SEGMENTS = [
  { y: 142, w: 7, h: 4.5 },
  { y: 150, w: 8, h: 4.5 },
  { y: 159, w: 9, h: 5 },
  { y: 168, w: 10, h: 5.5 },
  { y: 178, w: 10.5, h: 5.5 },
  { y: 188, w: 11, h: 6 },
  { y: 199, w: 11.5, h: 6 },
  { y: 210, w: 12, h: 6.5 },
  { y: 221, w: 12.5, h: 6.5 },
  { y: 233, w: 13, h: 7 },
  { y: 245, w: 13.5, h: 7 },
  { y: 257, w: 14.5, h: 7.5 },
  { y: 270, w: 15.5, h: 8 },
  { y: 283, w: 16.5, h: 8 },
  { y: 296, w: 17.5, h: 8.5 },
  { y: 310, w: 16, h: 8 },
] as const;

export function BodyAtlasSvg({
  regions,
  selectedRegionCode,
  onSelectRegion,
  compact = false,
  showLeaderLine = false,
}: BodyAtlasSvgProps): JSX.Element {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [viewSide, setViewSide] = useState<ViewSide>('front');
  const [focusMode, setFocusMode] = useState<FocusMode>('full');
  const [zoomPercent, setZoomPercent] = useState<number>(100);
  const [hoveredCode, setHoveredCode] = useState<AnatomicalRegionCode | null>(
    null,
  );

  const regionMap = useMemo(() => {
    const map = new Map<string, BodyRegionCard>();
    for (const card of regions) {
      map.set(card.region_code, card);
    }
    return map;
  }, [regions]);

  const attentionCount = useMemo(
    () => regions.filter((r) => isAttentionStatus(r.status)).length,
    [regions],
  );

  const metabolicCard = regionMap.get('metabolic');
  const metabolicStatus: BodyRegionStatus = metabolicCard?.status ?? 'no_data';
  const metabolicLabel = metabolicCard?.region_label || '代谢专区';
  const metabolicSelected = selectedRegionCode === 'metabolic';

  const activeAnatomicalSpec = useMemo(() => {
    if (!isAnatomicalRegion(selectedRegionCode)) return null;
    return (
      ANATOMICAL_HOTSPOTS.find((item) => item.code === selectedRegionCode) ??
      null
    );
  }, [selectedRegionCode]);

  const scale = zoomPercent / 100;

  // Compute gentle pan offset in SVG user units when in "部位聚焦" mode
  const { panX, panY } = useMemo(() => {
    if (focusMode !== 'focus') {
      return { panX: 0, panY: 0 };
    }
    const target = activeAnatomicalSpec
      ? viewSide === 'front'
        ? {
            x: activeAnatomicalSpec.front.focusX,
            y: activeAnatomicalSpec.front.focusY,
          }
        : {
            x: activeAnatomicalSpec.back.focusX,
            y: activeAnatomicalSpec.back.focusY,
          }
      : { x: 200, y: 244 };

    const rawPanX = -scale * (target.x - VIEWBOX_CENTER_X);
    const rawPanY = -20 - scale * (target.y - VIEWBOX_CENTER_Y);
    return {
      panX: clamp(rawPanX, -92, 92),
      panY: clamp(rawPanY, -148, 148),
    };
  }, [activeAnatomicalSpec, focusMode, scale, viewSide]);

  const projectPoint = (x: number, y: number): { x: number; y: number } => ({
    x: VIEWBOX_CENTER_X + panX + scale * (x - VIEWBOX_CENTER_X),
    y: VIEWBOX_CENTER_Y + panY + scale * (y - VIEWBOX_CENTER_Y),
  });

  const handleSelectFullMode = () => {
    setFocusMode('full');
    setZoomPercent(100);
  };

  const handleSelectFocusMode = () => {
    setFocusMode('focus');
    setZoomPercent((prev) => (prev < 140 ? 140 : prev));
  };

  const handleZoomOut = () => {
    setZoomPercent((prev) => Math.max(MIN_ZOOM, prev - ZOOM_STEP));
  };

  const handleZoomIn = () => {
    setZoomPercent((prev) => Math.min(MAX_ZOOM, prev + ZOOM_STEP));
  };

  const handleReset = () => {
    setFocusMode('full');
    setZoomPercent(100);
  };

  const handleHotspotKeyDown = (
    e: KeyboardEvent<SVGGElement>,
    code: AnatomicalRegionCode,
  ) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectRegion(code);
    }
  };

  // Hover preview spec (only when hovering a different hotspot from the selected one)
  const hoverPreviewSpec = useMemo(() => {
    if (!hoveredCode || hoveredCode === selectedRegionCode) return null;
    return (
      ANATOMICAL_HOTSPOTS.find((item) => item.code === hoveredCode) ?? null
    );
  }, [hoveredCode, selectedRegionCode]);

  // Compute leader line path in outer SVG coordinate space
  const leaderGeometry = useMemo(() => {
    if (!showLeaderLine || compact) return null;

    if (activeAnatomicalSpec) {
      const anchor =
        viewSide === 'front'
          ? activeAnatomicalSpec.front
          : activeAnatomicalSpec.back;
      const pt = projectPoint(anchor.x, anchor.y);
      const status =
        regionMap.get(activeAnatomicalSpec.code)?.status ?? 'no_data';
      const visual = getStatusVisual(status);
      const sx = clamp(pt.x + 11, 60, 355);
      const sy = clamp(pt.y, 68, 470);
      const ey = clamp(sy - 18, 86, 224);
      const cp1x = Math.min(sx + 54, 344);
      const cp2x = Math.max(sx + 36, 304);
      return {
        startX: sx,
        startY: sy,
        color:
          status === 'no_data' ? 'var(--atlas-leader-neutral)' : visual.stroke,
        d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${cp1x.toFixed(1)} ${sy.toFixed(1)}, ${cp2x.toFixed(1)} ${ey.toFixed(1)}, 378 ${ey.toFixed(1)} L 640 ${ey.toFixed(1)}`,
      };
    }

    if (metabolicSelected) {
      const visual = getStatusVisual(metabolicStatus);
      // Anchors flush on the right edge of the top-left metabolic capsule and arches cleanly above the crown
      const sx = 144;
      const sy = 64;
      const ey = 84;
      return {
        startX: sx,
        startY: sy,
        color:
          metabolicStatus === 'no_data'
            ? 'var(--atlas-leader-neutral)'
            : visual.stroke,
        d: `M ${sx} ${sy} C 198 44, 294 48, 378 ${ey} L 640 ${ey}`,
      };
    }

    return null;
  }, [
    activeAnatomicalSpec,
    compact,
    metabolicSelected,
    metabolicStatus,
    panX,
    panY,
    regionMap,
    scale,
    showLeaderLine,
    viewSide,
  ]);

  // Gradient & filter IDs scoped to this instance
  const idBodyGrad = `${uid}-body-grad`;
  const idBodyMask = `${uid}-body-mask`;
  const idFadeGrad = `${uid}-fade-grad`;
  const idHaloGrad = `${uid}-halo-grad`;
  const idThyroidGrad = `${uid}-thyroid-grad`;
  const idLungGrad = `${uid}-lung-grad`;
  const idHeartGrad = `${uid}-heart-grad`;
  const idLiverGrad = `${uid}-liver-grad`;
  const idStomachGrad = `${uid}-stomach-grad`;
  const idJointGrad = `${uid}-joint-grad`;
  const idKidneyGrad = `${uid}-kidney-grad`;

  const isSelected = (code: AnatomicalRegionCode) =>
    selectedRegionCode === code;

  const organOpacity = (
    code: AnatomicalRegionCode,
    base: number,
    active: number,
  ): number => {
    if (isSelected(code) || hoveredCode === code) return active;
    if (selectedRegionCode && selectedRegionCode !== 'metabolic') {
      return Math.max(0.28, base - 0.14);
    }
    return base;
  };

  const hitRadius = compact ? 24 : 19;

  return (
    <div
      className={cn(
        'relative flex w-full max-w-full flex-col overflow-hidden rounded-[26px] border border-border/85 select-none',
        // Warm Pastel Editorial stage mist (Light + Warm Dark)
        'bg-[radial-gradient(ellipse_at_50%_42%,_rgba(241,238,252,0.52)_0%,_rgba(251,249,252,0.92)_56%,_rgba(247,245,250,0.98)_100%)]',
        'dark:bg-[radial-gradient(ellipse_at_50%_42%,_rgba(140,130,214,0.13)_0%,_rgba(25,23,34,0.95)_58%,_rgba(20,18,28,0.99)_100%)]',
        // Scoped Warm Pastel Editorial SVG tokens (Light + .dark)
        '[--atlas-body-top:#f6f1ef] [--atlas-body-mid:#efe6e2] [--atlas-body-bot:#e9dcd6]',
        '[--atlas-body-stroke:#d8c9c3] [--atlas-body-rim:rgba(255,255,255,0.72)] [--atlas-contour:rgba(164,142,135,0.3)]',
        '[--atlas-halo:rgba(235,222,226,0.55)] [--atlas-leader-neutral:#9c94a8]',
        '[--atlas-thyroid-a:#f4bdb1] [--atlas-thyroid-b:#e39389] [--atlas-thyroid-stroke:#cf7b73]',
        '[--atlas-lung-a:#f8d4c8] [--atlas-lung-b:#ecb0a1] [--atlas-lung-stroke:#d99587]',
        '[--atlas-trachea:#e8cfc8] [--atlas-trachea-stroke:#cfaea6]',
        '[--atlas-heart-a:#ea9da4] [--atlas-heart-b:#d47482] [--atlas-heart-stroke:#be6070]',
        '[--atlas-liver-a:#edc0a2] [--atlas-liver-b:#dc9d7b] [--atlas-liver-stroke:#c68564]',
        '[--atlas-stomach-a:#f6d4b7] [--atlas-stomach-b:#eab892] [--atlas-stomach-stroke:#d39c76]',
        '[--atlas-joint-a:#cfc9f4] [--atlas-joint-b:#a89ee2] [--atlas-joint-stroke:#8c82d6]',
        '[--atlas-kidney-a:#f0c4b3] [--atlas-kidney-b:#de9f8f] [--atlas-kidney-stroke:#c78778]',
        '[--atlas-pill-bg:#231e30] [--atlas-pill-fg:#ffffff] [--atlas-pill-muted:rgba(255,255,255,0.78)]',
        '[--atlas-pill-abnormal:#f79aa6] [--atlas-pill-warning:#f6c47c] [--atlas-pill-lavender:#c4bcfb] [--atlas-pill-nodata:rgba(255,255,255,0.72)]',
        '[--atlas-pill-hover-bg:rgba(255,255,255,0.95)] [--atlas-pill-hover-fg:#1c1926] [--atlas-pill-hover-border:#e6e3ef]',
        // Warm plum-slate dark mode overrides
        'dark:[--atlas-body-top:#342e44] dark:[--atlas-body-mid:#2c273b] dark:[--atlas-body-bot:#242032]',
        'dark:[--atlas-body-stroke:#524968] dark:[--atlas-body-rim:rgba(240,234,255,0.14)] dark:[--atlas-contour:rgba(192,182,216,0.22)]',
        'dark:[--atlas-halo:rgba(140,130,214,0.14)] dark:[--atlas-leader-neutral:#8f88a6]',
        'dark:[--atlas-thyroid-a:#cc837e] dark:[--atlas-thyroid-b:#a9605d] dark:[--atlas-thyroid-stroke:#df9892]',
        'dark:[--atlas-lung-a:#b88078] dark:[--atlas-lung-b:#925f5a] dark:[--atlas-lung-stroke:#d29990]',
        'dark:[--atlas-trachea:#736478] dark:[--atlas-trachea-stroke:#9a8aa3]',
        'dark:[--atlas-heart-a:#ca7482] dark:[--atlas-heart-b:#a25160] dark:[--atlas-heart-stroke:#e28d9b]',
        'dark:[--atlas-liver-a:#be8769] dark:[--atlas-liver-b:#98654c] dark:[--atlas-liver-stroke:#d69e80]',
        'dark:[--atlas-stomach-a:#c79875] dark:[--atlas-stomach-b:#a37455] dark:[--atlas-stomach-stroke:#ddb08e]',
        'dark:[--atlas-joint-a:#9c93dc] dark:[--atlas-joint-b:#766cb8] dark:[--atlas-joint-stroke:#b6aef2]',
        'dark:[--atlas-kidney-a:#b98377] dark:[--atlas-kidney-b:#946258] dark:[--atlas-kidney-stroke:#cf998d]',
        'dark:[--atlas-pill-bg:#f5f3fa] dark:[--atlas-pill-fg:#191722] dark:[--atlas-pill-muted:rgba(25,23,34,0.72)]',
        'dark:[--atlas-pill-abnormal:#b8384a] dark:[--atlas-pill-warning:#9d581c] dark:[--atlas-pill-lavender:#524696] dark:[--atlas-pill-nodata:#68637a]',
        'dark:[--atlas-pill-hover-bg:rgba(28,25,38,0.95)] dark:[--atlas-pill-hover-fg:#f5f3fa] dark:[--atlas-pill-hover-border:rgba(240,236,255,0.16)]',
        compact ? 'h-[404px]' : 'h-[560px] xl:h-[590px]',
      )}
    >
      {/* Top Bar: Title + Front/Back Toggle + Attention Counter */}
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
          <SegmentedTabs
            options={VIEW_SIDE_OPTIONS}
            value={viewSide}
            onChange={setViewSide}
            ariaLabel="身体图谱正背面切换"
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
                  <Layers className="h-3.5 w-3.5 stroke-[1.6]" aria-hidden="true" />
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
                  <Layers className="h-3.5 w-3.5 stroke-[1.6]" aria-hidden="true" />
                </span>
                <span className="truncate text-xs font-semibold tracking-[-0.01em] text-foreground">
                  {metabolicLabel}
                </span>
              </div>

              <div className="scale-[0.92] origin-left">
                <BodyRegionStatusPill status={metabolicStatus} />
              </div>

              <p className="text-[10.5px] leading-snug text-muted-foreground">
                全身性代谢指标 · 非单一脏器
              </p>
            </>
          )}
        </button>
      </div>

      {/* Main Interactive Body Atlas SVG Canvas */}
      <div className="relative flex-1 min-h-0 w-full">
        <svg
          viewBox="0 34 400 508"
          preserveAspectRatio="xMidYMid meet"
          overflow="visible"
          role="img"
          aria-label={`身体图谱（${viewSide === 'front' ? '正面' : '背面'}视图），点击身体部位或代谢专区查看记录`}
          className="h-full w-full"
        >
          <defs>
            {/* Luminous translucent alabaster/blush body gradient */}
            <linearGradient id={idBodyGrad} x1="0.5" y1="0" x2="0.5" y2="1">
              <stop
                offset="0%"
                style={{ stopColor: 'var(--atlas-body-top)', stopOpacity: 0.96 }}
              />
              <stop
                offset="48%"
                style={{ stopColor: 'var(--atlas-body-mid)', stopOpacity: 0.94 }}
              />
              <stop
                offset="86%"
                style={{ stopColor: 'var(--atlas-body-bot)', stopOpacity: 0.88 }}
              />
              <stop
                offset="100%"
                style={{ stopColor: 'var(--atlas-body-bot)', stopOpacity: 0.4 }}
              />
            </linearGradient>

            {/* Graceful bottom ankle fade mask */}
            <linearGradient
              id={idFadeGrad}
              gradientUnits="userSpaceOnUse"
              x1="0"
              y1="66"
              x2="0"
              y2="528"
            >
              <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
              <stop offset="88%" stopColor="#ffffff" stopOpacity="1" />
              <stop offset="96%" stopColor="#ffffff" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </linearGradient>
            <mask id={idBodyMask}>
              <rect x="0" y="0" width="400" height="560" fill={`url(#${idFadeGrad})`} />
            </mask>

            {/* Soft pastel halo behind figure */}
            <radialGradient id={idHaloGrad} cx="50%" cy="44%" r="44%">
              <stop
                offset="0%"
                style={{ stopColor: 'var(--atlas-halo)', stopOpacity: 0.9 }}
              />
              <stop
                offset="100%"
                style={{ stopColor: 'var(--atlas-halo)', stopOpacity: 0 }}
              />
            </radialGradient>

            {/* Pastel editorial organ gradients */}
            <linearGradient id={idThyroidGrad} x1="0.5" y1="0" x2="0.5" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--atlas-thyroid-a)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--atlas-thyroid-b)' }} />
            </linearGradient>
            <linearGradient id={idLungGrad} x1="0.3" y1="0" x2="0.7" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--atlas-lung-a)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--atlas-lung-b)' }} />
            </linearGradient>
            <linearGradient id={idHeartGrad} x1="0.2" y1="0" x2="0.8" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--atlas-heart-a)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--atlas-heart-b)' }} />
            </linearGradient>
            <linearGradient id={idLiverGrad} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--atlas-liver-a)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--atlas-liver-b)' }} />
            </linearGradient>
            <linearGradient id={idStomachGrad} x1="0.2" y1="0" x2="0.8" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--atlas-stomach-a)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--atlas-stomach-b)' }} />
            </linearGradient>
            <linearGradient id={idJointGrad} x1="0.5" y1="0" x2="0.5" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--atlas-joint-a)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--atlas-joint-b)' }} />
            </linearGradient>
            <linearGradient id={idKidneyGrad} x1="0.3" y1="0" x2="0.7" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--atlas-kidney-a)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--atlas-kidney-b)' }} />
            </linearGradient>
          </defs>

          {/* Zoomable & Pannable Anatomical Body Group */}
          <g
            className="transition-transform duration-300 ease-out"
            style={{
              transform: `translate(${panX}px, ${panY}px) scale(${scale})`,
              transformOrigin: `${VIEWBOX_CENTER_X}px ${VIEWBOX_CENTER_Y}px`,
              transformBox: 'view-box',
            }}
          >
            {/* Subtle serene ambient halo */}
            <ellipse
              cx="200"
              cy="258"
              rx="124"
              ry="178"
              fill={`url(#${idHaloGrad})`}
            />

            {/* Human Silhouette Layer with Gentle Ankle Fade */}
            <g mask={`url(#${idBodyMask})`}>
              <path
                d={HUMAN_SILHOUETTE_PATH}
                fill={`url(#${idBodyGrad})`}
                stroke="var(--atlas-body-stroke)"
                strokeWidth="1.25"
                strokeLinejoin="round"
              />
              {/* Soft inner porcelain rim glow */}
              <path
                d={HUMAN_SILHOUETTE_PATH}
                fill="none"
                stroke="var(--atlas-body-rim)"
                strokeWidth="2.2"
                strokeLinejoin="round"
                opacity="0.65"
                style={{
                  transform: 'translate(0px, 0.6px) scale(0.992)',
                  transformOrigin: '200px 288px',
                  transformBox: 'view-box',
                }}
              />

              {/* Subtle sculptural anatomical surface lines */}
              {viewSide === 'front' ? (
                <g
                  fill="none"
                  stroke="var(--atlas-contour)"
                  strokeLinecap="round"
                  strokeWidth="1"
                >
                  {/* Soft jawline / chin curve */}
                  <path d="M 188 127 Q 200 134 212 127" />
                  {/* Delicate collarbones */}
                  <path d="M 157 173 Q 178 167 195 174" />
                  <path d="M 243 173 Q 222 167 205 174" />
                  {/* Whisper sternum & navel */}
                  <path d="M 200 178 L 200 238" strokeOpacity="0.45" />
                  <circle
                    cx="200"
                    cy="306"
                    r="1.8"
                    fill="var(--atlas-contour)"
                    stroke="none"
                    opacity="0.6"
                  />
                  {/* Soft pectoral / ribcage hint */}
                  <path d="M 164 228 Q 178 235 193 230" strokeOpacity="0.45" />
                  <path d="M 236 228 Q 222 235 207 230" strokeOpacity="0.45" />
                  {/* Subtle knee cap arcs */}
                  <path d="M 166 444 Q 173 439 180 444" strokeOpacity="0.55" />
                  <path d="M 220 444 Q 227 439 234 444" strokeOpacity="0.55" />
                </g>
              ) : (
                <g
                  fill="none"
                  stroke="var(--atlas-contour)"
                  strokeLinecap="round"
                  strokeWidth="1"
                >
                  {/* Back occiput contour */}
                  <path d="M 183 118 Q 200 124 217 118" />
                  {/* Soft shoulder blades (scapulae) */}
                  <path d="M 160 186 C 158 206, 168 228, 184 224 C 188 210, 185 194, 174 184" />
                  <path d="M 240 186 C 242 206, 232 228, 216 224 C 212 210, 215 194, 226 184" />
                  {/* Subtle gluteal fold contour */}
                  <path d="M 160 352 Q 178 362 195 354" strokeOpacity="0.6" />
                  <path d="M 240 352 Q 222 362 205 354" strokeOpacity="0.6" />
                  {/* Subtle back of knees */}
                  <path d="M 164 448 Q 172 446 180 448" strokeOpacity="0.45" />
                  <path d="M 220 448 Q 228 446 236 448" strokeOpacity="0.45" />
                </g>
              )}
            </g>

            {/* Translucent Soft-Pastel Anatomical Organ Layers */}
            {viewSide === 'front' ? (
              <g className="transition-opacity duration-300">
                {/* 1. Musculoskeletal subtle lavender joint markers (clavicle, shoulders, hips, knees) */}
                <g
                  opacity={organOpacity('musculoskeletal', 0.52, 0.9)}
                  className="transition-opacity duration-200"
                >
                  {/* Clavicle soft lavender arcs */}
                  <path
                    d="M 157 173 Q 178 166 194 173"
                    fill="none"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    opacity="0.55"
                  />
                  <path
                    d="M 243 173 Q 222 166 206 173"
                    fill="none"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    opacity="0.55"
                  />
                  {/* Shoulder joint contours */}
                  <circle
                    cx="146"
                    cy="184"
                    r="11"
                    fill={`url(#${idJointGrad})`}
                    fillOpacity="0.34"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="1"
                    strokeDasharray="3 2.5"
                  />
                  <circle
                    cx="254"
                    cy="184"
                    r="11"
                    fill={`url(#${idJointGrad})`}
                    fillOpacity="0.42"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="1.1"
                    strokeDasharray="3 2.5"
                  />
                  {/* Hip joint gentle rings */}
                  <ellipse
                    cx="166"
                    cy="342"
                    rx="11"
                    ry="9"
                    fill={`url(#${idJointGrad})`}
                    fillOpacity="0.28"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="0.95"
                    strokeDasharray="2.5 2.5"
                  />
                  <ellipse
                    cx="234"
                    cy="342"
                    rx="11"
                    ry="9"
                    fill={`url(#${idJointGrad})`}
                    fillOpacity="0.28"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="0.95"
                    strokeDasharray="2.5 2.5"
                  />
                  {/* Knee joint gentle rings */}
                  <ellipse
                    cx="172"
                    cy="446"
                    rx="10.5"
                    ry="8"
                    fill={`url(#${idJointGrad})`}
                    fillOpacity="0.3"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="0.95"
                  />
                  <ellipse
                    cx="228"
                    cy="446"
                    rx="10.5"
                    ry="8"
                    fill={`url(#${idJointGrad})`}
                    fillOpacity="0.3"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="0.95"
                  />
                </g>

                {/* 2. Respiratory: subtle trachea + bronchi + translucent rose-peach lungs */}
                <g
                  opacity={organOpacity('respiratory', 0.66, 0.94)}
                  className="transition-opacity duration-200"
                >
                  {/* Trachea & primary bronchi */}
                  <path
                    d="M 196.8 148 L 196.8 190 L 182 204 M 203.2 148 L 203.2 190 L 218 204"
                    fill="none"
                    stroke="var(--atlas-trachea-stroke)"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity="0.72"
                  />
                  <rect
                    x="197.2"
                    y="150"
                    width="5.6"
                    height="40"
                    rx="2.6"
                    fill="var(--atlas-trachea)"
                    opacity="0.7"
                  />
                  {[161, 167, 173, 179, 185].map((ry) => (
                    <line
                      key={ry}
                      x1="197.4"
                      y1={ry}
                      x2="202.6"
                      y2={ry}
                      stroke="var(--atlas-trachea-stroke)"
                      strokeWidth="0.9"
                      opacity="0.65"
                    />
                  ))}

                  {/* Viewer's left lung (anatomical right lung) */}
                  <path
                    d="M 192 186 C 190 176, 182 173, 175 180 C 165 190, 158 212, 158 236 C 158 247, 163 251, 172 250 C 180 249, 188 247, 193 249 C 195 236, 195 206, 192 186 Z"
                    fill={`url(#${idLungGrad})`}
                    stroke="var(--atlas-lung-stroke)"
                    strokeWidth="1.05"
                  />
                  {/* Delicate fissure hints on right lung */}
                  <path
                    d="M 161 218 Q 176 215 191 221"
                    fill="none"
                    stroke="var(--atlas-lung-stroke)"
                    strokeWidth="0.8"
                    opacity="0.4"
                  />
                  <path
                    d="M 164 238 Q 178 228 192 222"
                    fill="none"
                    stroke="var(--atlas-lung-stroke)"
                    strokeWidth="0.8"
                    opacity="0.32"
                  />

                  {/* Viewer's right lung (anatomical left lung with authentic cardiac notch) */}
                  <path
                    d="M 208 186 C 210 176, 218 173, 225 180 C 235 190, 242 212, 242 236 C 242 247, 237 251, 228 250 C 221 249, 217 247, 214 246 C 218 236, 216 225, 208 218 C 205 207, 206 194, 208 186 Z"
                    fill={`url(#${idLungGrad})`}
                    stroke="var(--atlas-lung-stroke)"
                    strokeWidth="1.05"
                  />
                  <path
                    d="M 239 224 Q 225 220 214 226"
                    fill="none"
                    stroke="var(--atlas-lung-stroke)"
                    strokeWidth="0.8"
                    opacity="0.36"
                  />
                </g>

                {/* 3. Thyroid: delicate soft coral-blush butterfly at lower neck */}
                <g
                  opacity={organOpacity('thyroid', 0.78, 0.98)}
                  className="transition-opacity duration-200"
                >
                  <path
                    d="M 200 150 C 197 147, 193 143, 190 146 C 187 149, 188 158, 193 159 C 196 159, 198 155, 200 155 C 202 155, 204 159, 207 159 C 212 158, 213 149, 210 146 C 207 143, 203 147, 200 150 Z"
                    fill={`url(#${idThyroidGrad})`}
                    stroke="var(--atlas-thyroid-stroke)"
                    strokeWidth="1"
                    strokeLinejoin="round"
                  />
                </g>

                {/* 4. Cardiovascular: muted coral-rose heart tucked slightly left (viewer right) */}
                <g
                  opacity={organOpacity('cardiovascular', 0.78, 0.98)}
                  className="transition-opacity duration-200"
                >
                  {/* Subtle superior vena cava & aortic arch */}
                  <path
                    d="M 197.5 201 L 198.5 213"
                    fill="none"
                    stroke="var(--atlas-heart-stroke)"
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    opacity="0.55"
                  />
                  <path
                    d="M 202 209 C 201 198, 210 195, 214 202 C 216 206, 215 211, 214 214"
                    fill="none"
                    stroke="var(--atlas-heart-stroke)"
                    strokeWidth="3.8"
                    strokeLinecap="round"
                    opacity="0.68"
                  />
                  {/* Heart silhouette */}
                  <path
                    d="M 205 208 C 197 209, 193 218, 196 228 C 199 237, 208 245, 216 246 C 221 246, 223 239, 222 229 C 221 218, 215 209, 205 208 Z"
                    fill={`url(#${idHeartGrad})`}
                    stroke="var(--atlas-heart-stroke)"
                    strokeWidth="1.05"
                  />
                  {/* Soft glossy editorial highlight */}
                  <path
                    d="M 201 218 C 199 223, 201 229, 205 233"
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    opacity="0.35"
                  />
                </g>

                {/* 5. Digestive: gentle warm apricot liver & stomach in upper abdomen */}
                <g
                  opacity={organOpacity('digestive', 0.68, 0.95)}
                  className="transition-opacity duration-200"
                >
                  {/* Liver (anatomical right = viewer left) */}
                  <path
                    d="M 161 266 C 161 255, 174 251, 190 253 C 202 254, 212 257, 212 262 C 212 267, 202 273, 190 278 C 179 283, 168 288, 163 284 C 160 280, 161 273, 161 266 Z"
                    fill={`url(#${idLiverGrad})`}
                    stroke="var(--atlas-liver-stroke)"
                    strokeWidth="1"
                    strokeLinejoin="round"
                  />
                  {/* Stomach (anatomical left = viewer right) */}
                  <path
                    d="M 205 258 C 214 254, 228 258, 234 270 C 239 281, 234 297, 221 301 C 208 304, 198 296, 194 291 C 192 288, 195 284, 199 285 C 205 287, 211 288, 216 284 C 220 280, 217 270, 209 268 C 204 267, 201 262, 205 258 Z"
                    fill={`url(#${idStomachGrad})`}
                    stroke="var(--atlas-stomach-stroke)"
                    strokeWidth="1"
                    strokeLinejoin="round"
                  />
                  {/* Understated lower digestive contour hint */}
                  <path
                    d="M 173 305 C 169 313, 172 326, 182 329 C 193 332, 207 332, 218 329 C 228 326, 231 313, 227 305"
                    fill="none"
                    stroke="var(--atlas-stomach-stroke)"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    strokeDasharray="4 3"
                    opacity="0.42"
                  />
                </g>
              </g>
            ) : (
              /* Back View ("背面") Anatomical Layers */
              <g className="transition-opacity duration-300">
                {/* Upper back respiratory projection */}
                <g
                  opacity={organOpacity('respiratory', 0.48, 0.84)}
                  className="transition-opacity duration-200"
                >
                  <path
                    d="M 192 186 C 189 176, 181 174, 174 181 C 165 190, 159 212, 160 236 C 161 246, 168 249, 177 248 C 184 247, 190 245, 193 247 Z"
                    fill={`url(#${idLungGrad})`}
                    stroke="var(--atlas-lung-stroke)"
                    strokeWidth="0.95"
                  />
                  <path
                    d="M 208 186 C 211 176, 219 174, 226 181 C 235 190, 241 212, 240 236 C 239 246, 232 249, 223 248 C 216 247, 210 245, 207 247 Z"
                    fill={`url(#${idLungGrad})`}
                    stroke="var(--atlas-lung-stroke)"
                    strokeWidth="0.95"
                  />
                </g>

                {/* Subtle kidney / lumbar anatomical reference contours */}
                <g
                  opacity={organOpacity('digestive', 0.56, 0.88)}
                  className="transition-opacity duration-200"
                >
                  {/* Left kidney (viewer left, slightly higher) */}
                  <path
                    d="M 184 268 C 175 266, 169 275, 171 286 C 172 294, 179 299, 185 296 C 189 294, 189 288, 186 284 C 184 281, 188 275, 187 271 C 186 269, 185 268, 184 268 Z"
                    fill={`url(#${idKidneyGrad})`}
                    stroke="var(--atlas-kidney-stroke)"
                    strokeWidth="0.95"
                  />
                  {/* Right kidney (viewer right, slightly lower) */}
                  <path
                    d="M 216 273 C 225 271, 231 280, 229 291 C 228 299, 221 304, 215 301 C 211 299, 211 293, 214 289 C 216 286, 212 280, 213 276 C 214 274, 215 273, 216 273 Z"
                    fill={`url(#${idKidneyGrad})`}
                    stroke="var(--atlas-kidney-stroke)"
                    strokeWidth="0.95"
                  />
                </g>

                {/* Delicate translucent spine column + sacral base ("musculoskeletal" 脊柱/腰背) */}
                <g
                  opacity={organOpacity('musculoskeletal', 0.72, 0.96)}
                  className="transition-opacity duration-200"
                >
                  {/* Central spinal axis */}
                  <line
                    x1="200"
                    y1="138"
                    x2="200"
                    y2="334"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="1.2"
                    strokeDasharray="2 3"
                    opacity="0.55"
                  />
                  {SPINE_SEGMENTS.map((seg) => (
                    <rect
                      key={seg.y}
                      x={200 - seg.w / 2}
                      y={seg.y}
                      width={seg.w}
                      height={seg.h}
                      rx={seg.h / 2}
                      fill={`url(#${idJointGrad})`}
                      stroke="var(--atlas-joint-stroke)"
                      strokeWidth="0.85"
                    />
                  ))}
                  {/* Soft sacral / lumbar triangle */}
                  <path
                    d="M 190 322 L 210 322 L 203 340 Q 200 344 197 340 Z"
                    fill={`url(#${idJointGrad})`}
                    fillOpacity="0.65"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="0.9"
                    strokeLinejoin="round"
                  />
                  {/* Subtle scapula lavender outlines */}
                  <path
                    d="M 163 189 C 161 206, 170 223, 183 220"
                    fill="none"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    opacity="0.45"
                  />
                  <path
                    d="M 237 189 C 239 206, 230 223, 217 220"
                    fill="none"
                    stroke="var(--atlas-joint-stroke)"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    opacity="0.45"
                  />
                </g>
              </g>
            )}

            {/* 4-State Dual-Channel Interactive Hotspots */}
            {ANATOMICAL_HOTSPOTS.map((spot) => {
              const card = regionMap.get(spot.code);
              const status: BodyRegionStatus = card?.status ?? 'no_data';
              const label = card?.region_label || spot.defaultLabel;
              const visual = getStatusVisual(status);
              const selected = selectedRegionCode === spot.code;
              const hovered = hoveredCode === spot.code;
              const coord = viewSide === 'front' ? spot.front : spot.back;

              return (
                <g
                  key={spot.code}
                  role="button"
                  tabIndex={0}
                  aria-pressed={selected}
                  aria-label={`${label}${viewSide === 'back' ? `（${spot.backHint}）` : ''}：${visual.label}`}
                  onClick={() => onSelectRegion(spot.code)}
                  onKeyDown={(e) => handleHotspotKeyDown(e, spot.code)}
                  onMouseEnter={() => setHoveredCode(spot.code)}
                  onMouseLeave={() =>
                    setHoveredCode((curr) => (curr === spot.code ? null : curr))
                  }
                  onFocus={() => setHoveredCode(spot.code)}
                  onBlur={() =>
                    setHoveredCode((curr) => (curr === spot.code ? null : curr))
                  }
                  className="cursor-pointer outline-none"
                >
                  <title>
                    {label} · {visual.label}
                  </title>

                  {/* Large invisible touch/click target (mobile friendly) */}
                  <circle
                    cx={coord.x}
                    cy={coord.y}
                    r={hitRadius}
                    fill="transparent"
                  />

                  {/* Outer ambient status halo */}
                  <circle
                    cx={coord.x}
                    cy={coord.y}
                    r={selected ? 14.5 : hovered ? 12.5 : status === 'no_data' ? 8.5 : 11}
                    fill={visual.fill}
                    fillOpacity={selected ? 0.24 : hovered ? 0.2 : visual.ringOpacity}
                    className="transition-all duration-200"
                  />

                  {/* Status-distinctive middle ring (shape cue + color cue) */}
                  <circle
                    cx={coord.x}
                    cy={coord.y}
                    r={selected ? 8.8 : status === 'no_data' ? 5.6 : 7.2}
                    fill={selected ? 'var(--atlas-pill-bg)' : 'var(--card)'}
                    stroke={selected ? 'var(--atlas-pill-bg)' : visual.stroke}
                    strokeWidth={selected ? 2 : 1.7}
                    strokeDasharray={
                      !selected && status === 'follow_up_needed'
                        ? '3 1.8'
                        : undefined
                    }
                    className="transition-all duration-200"
                  />

                  {/* Inner status core & non-color micro-indicator */}
                  {status === 'report_abnormal' ? (
                    selected ? (
                      <circle
                        cx={coord.x}
                        cy={coord.y}
                        r={3.2}
                        fill={visual.pillAccent}
                      />
                    ) : (
                      <g aria-hidden="true">
                        <line
                          x1={coord.x}
                          y1={coord.y - 3.1}
                          x2={coord.x}
                          y2={coord.y + 0.5}
                          stroke={visual.stroke}
                          strokeWidth="1.6"
                          strokeLinecap="round"
                        />
                        <circle
                          cx={coord.x}
                          cy={coord.y + 2.7}
                          r="0.95"
                          fill={visual.fill}
                        />
                      </g>
                    )
                  ) : status === 'follow_up_needed' ? (
                    <circle
                      cx={coord.x}
                      cy={coord.y}
                      r={selected ? 3.2 : 2.8}
                      fill={selected ? visual.pillAccent : visual.fill}
                    />
                  ) : status === 'has_records' ? (
                    <circle
                      cx={coord.x}
                      cy={coord.y}
                      r={selected ? 3.2 : 2.7}
                      fill={selected ? visual.pillAccent : visual.fill}
                    />
                  ) : (
                    /* no_data: quiet warm neutral gray dot, NEVER green */
                    <circle
                      cx={coord.x}
                      cy={coord.y}
                      r={selected ? 2.8 : 2.1}
                      fill={selected ? visual.pillAccent : visual.fill}
                      opacity={selected ? 0.9 : 0.72}
                    />
                  )}
                </g>
              );
            })}
          </g>

          {/* Unscaled Crisp Overlay: Smooth Cubic Bezier Leader Line */}
          {leaderGeometry && (
            <g className="pointer-events-none">
              {/* Soft halo under-stroke */}
              <path
                d={leaderGeometry.d}
                fill="none"
                stroke={leaderGeometry.color}
                strokeWidth="4.5"
                strokeLinecap="round"
                opacity="0.14"
              />
              {/* Delicate primary editorial Bezier curve */}
              <path
                d={leaderGeometry.d}
                fill="none"
                stroke={leaderGeometry.color}
                strokeWidth="1.5"
                strokeLinecap="round"
                opacity="0.88"
              />
              {/* Fine anchor dot on leader start */}
              <circle
                cx={leaderGeometry.startX}
                cy={leaderGeometry.startY}
                r="2.4"
                fill={leaderGeometry.color}
              />
            </g>
          )}

          {/* Unscaled Crisp Overlay: Floating Hotspot Tag Pills (Selected + Hover Preview, Dual-Channel Icon + Label) */}
          {[
            ...(hoverPreviewSpec
              ? [{ spec: hoverPreviewSpec, selected: false }]
              : []),
            ...(activeAnatomicalSpec
              ? [{ spec: activeAnatomicalSpec, selected: true }]
              : []),
          ].map(({ spec, selected }) => {
            const card = regionMap.get(spec.code);
            const status: BodyRegionStatus = card?.status ?? 'no_data';
            const visual = getStatusVisual(status);
            const coord = viewSide === 'front' ? spec.front : spec.back;
            const projected = projectPoint(coord.x, coord.y);
            const regionLabel = card?.region_label || spec.defaultLabel;
            const statusTag = visual.shortLabel;
            const pillWidth = Math.max(
              124,
              regionLabel.length * 12 + statusTag.length * 10 + 52,
            );
            const pillHeight = 30;
            // Place cleanly to the left of the hotspot so leader line sweeps unobstructed right
            const rawX = projected.x - pillWidth - 15;
            const pillX = clamp(rawX, 10, 400 - pillWidth - 10);
            const pillY = clamp(projected.y - pillHeight / 2, 46, 488);
            const iconColor = selected ? visual.pillAccent : visual.stroke;

            return (
              <g
                key={`${spec.code}-${selected ? 'selected' : 'hover'}`}
                className="pointer-events-none transition-transform duration-300 ease-out"
                style={{
                  transform: `translate(${pillX}px, ${pillY}px)`,
                }}
              >
                {/* Soft ambient pill shadow */}
                <rect
                  x="0"
                  y="2"
                  width={pillWidth}
                  height={pillHeight}
                  rx={pillHeight / 2}
                  fill="#1c1926"
                  opacity={selected ? 0.16 : 0.08}
                />
                {/* Pill container */}
                <rect
                  x="0"
                  y="0"
                  width={pillWidth}
                  height={pillHeight}
                  rx={pillHeight / 2}
                  fill={
                    selected
                      ? 'var(--atlas-pill-bg)'
                      : 'var(--atlas-pill-hover-bg)'
                  }
                  stroke={
                    selected
                      ? 'var(--atlas-pill-bg)'
                      : 'var(--atlas-pill-hover-border)'
                  }
                  strokeWidth="1"
                />
                {/* Dual-channel status icon inside pill */}
                {renderStatusSvgIcon(status, 10, 8.5, iconColor)}
                {/* Region name */}
                <text
                  x="28"
                  y="19"
                  fontSize="11.5"
                  fontWeight="600"
                  fill={
                    selected
                      ? 'var(--atlas-pill-fg)'
                      : 'var(--atlas-pill-hover-fg)'
                  }
                >
                  {regionLabel}
                </text>
                {/* Explicit Chinese status label (never color-only) */}
                <text
                  x={pillWidth - 11}
                  y="18.8"
                  textAnchor="end"
                  fontSize="9.8"
                  fontWeight="500"
                  fill={selected ? visual.pillAccent : visual.stroke}
                >
                  {statusTag}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Bottom Floating Control Pill Bar (Full | Focus | - 100% + | Reset) */}
      <div
        className={cn(
          'pointer-events-none absolute inset-x-0 z-20 flex justify-center px-2',
          compact ? 'bottom-2.5' : 'bottom-3.5',
        )}
      >
        <div
          role="toolbar"
          aria-label="身体图谱视图与缩放控制"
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
            <User className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" aria-hidden="true" />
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
            <Focus className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" aria-hidden="true" />
            <span>{compact ? '部位' : '部位聚焦'}</span>
          </button>

          <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden="true" />

          {/* Zoom out */}
          <button
            type="button"
            onClick={handleZoomOut}
            disabled={zoomPercent <= MIN_ZOOM}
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
            onClick={handleZoomIn}
            disabled={zoomPercent >= MAX_ZOOM}
            aria-label="放大图谱"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          >
            <Plus className="h-3.5 w-3.5 stroke-[1.7]" aria-hidden="true" />
          </button>

          <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden="true" />

          {/* Reset button */}
          <button
            type="button"
            onClick={handleReset}
            aria-label="重置视图"
            title="重置视图"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          >
            <RotateCcw className="h-3.5 w-3.5 stroke-[1.65]" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
