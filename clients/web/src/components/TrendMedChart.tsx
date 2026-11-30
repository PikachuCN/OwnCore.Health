import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDownCircle,
  CheckCircle2,
  Clock,
  Info,
  MinusCircle,
  Pill,
  Slash,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Card,
  EmptyState,
  InnerCard,
  SectionHeader,
  StatusPill,
} from '@/components/ui';
import {
  abnormalFlagLabel,
  bodyRegionLabel,
  contextTagLabel,
  formatDateTime,
  formatShortDate,
  parseRefRange,
} from '@/lib/format';
import {
  classifyBloodPressure,
  humanDeviceLabel,
} from '@/lib/metricPresets';
import type {
  ContextTag,
  MedicationMarker,
  MetricPoint,
  MetricSeries,
} from '@/lib/types';
import { cn } from '@/lib/utils';

type DisplayTrack =
  | {
      kind: 'single';
      key: string;
      metricName: string;
      unitRaw: string;
      sourceDevice: string;
      deviceLabel: string;
      bodyRegion: string;
      countLabel: string;
      series: MetricSeries;
    }
  | {
      kind: 'bp_pair';
      key: string;
      metricName: string;
      unitRaw: string;
      sourceDevice: string;
      deviceLabel: string;
      bodyRegion: string;
      countLabel: string;
      systolic: MetricSeries;
      diastolic: MetricSeries;
    };

interface PairedBpReading {
  id: string;
  ts: number;
  sampledAt: string;
  sampledTz: string;
  contextTag: ContextTag;
  sys?: { point: MetricPoint; val: number };
  dia?: { point: MetricPoint; val: number };
}

type Selection =
  | { kind: 'point'; point: MetricPoint }
  | { kind: 'bp_reading'; reading: PairedBpReading }
  | { kind: 'marker'; marker: MedicationMarker };

interface ChartLayout {
  viewW: number;
  viewH: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  plotBottom: number;
  adherenceY: number;
  axisY: number;
  xTickCount: number;
  fontSize: number;
}

interface CubicSegment {
  p0: { x: number; y: number };
  cp1: { x: number; y: number };
  cp2: { x: number; y: number };
  p1: { x: number; y: number };
}

function computeChartLayout(containerWidth: number): ChartLayout {
  if (containerWidth > 0 && containerWidth < 520) {
    return {
      viewW: 360,
      viewH: 244,
      padLeft: 44,
      padRight: 18,
      padTop: 22,
      plotBottom: 174,
      adherenceY: 202,
      axisY: 228,
      xTickCount: 3,
      fontSize: 10.5,
    };
  }
  return {
    viewW: 720,
    viewH: 278,
    padLeft: 54,
    padRight: 24,
    padTop: 24,
    plotBottom: 198,
    adherenceY: 230,
    axisY: 258,
    xTickCount: 4,
    fontSize: 10.5,
  };
}

function isAbnormalFlag(flag: MetricPoint['abnormal_flag']): boolean {
  return (
    flag === 'high' ||
    flag === 'low' ||
    flag === 'critical' ||
    flag === 'abnormal'
  );
}

function markerTypeLabel(type: MedicationMarker['event_type']): string {
  switch (type) {
    case 'plan_started':
      return '起用用药计划';
    case 'plan_stopped':
      return '停用用药计划';
    case 'dose_taken':
      return '已服药打卡';
    case 'dose_backfilled':
      return '补记服药';
    case 'dose_skipped':
      return '跳过服药';
    case 'dose_unknown':
    default:
      return '未知（未打卡）';
  }
}

function normalizeUnit(unit?: string | null): string {
  return (unit ?? '').trim().toLowerCase().replace(/\s+/g, '');
}

/**
 * Compute Fritsch-Carlson monotone cubic Hermite segments for smooth curves
 * without overshooting actual clinical measurements.
 */
function computeMonotoneSegments(
  pts: { x: number; y: number }[],
): CubicSegment[] {
  const n = pts.length;
  if (n < 2) return [];
  if (n === 2) {
    const p0 = pts[0]!;
    const p1 = pts[1]!;
    return [
      {
        p0,
        cp1: { x: p0.x + (p1.x - p0.x) / 3, y: p0.y + (p1.y - p0.y) / 3 },
        cp2: { x: p1.x - (p1.x - p0.x) / 3, y: p1.y - (p1.y - p0.y) / 3 },
        p1,
      },
    ];
  }

  const dx: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const deltaX = pts[i + 1]!.x - pts[i]!.x;
    dx.push(deltaX);
    slopes.push(deltaX > 0.001 ? (pts[i + 1]!.y - pts[i]!.y) / deltaX : 0);
  }

  const tangents: number[] = new Array<number>(n).fill(0);
  tangents[0] = slopes[0] ?? 0;
  tangents[n - 1] = slopes[n - 2] ?? 0;

  for (let i = 1; i < n - 1; i += 1) {
    const sPrev = slopes[i - 1] ?? 0;
    const sNext = slopes[i] ?? 0;
    if (sPrev * sNext <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (sPrev + sNext) / 2;
    }
  }

  for (let i = 0; i < n - 1; i += 1) {
    const s = slopes[i] ?? 0;
    if (Math.abs(s) < 1e-6) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const alpha = (tangents[i] ?? 0) / s;
    const beta = (tangents[i + 1] ?? 0) / s;
    const mag = Math.hypot(alpha, beta);
    if (mag > 3) {
      const scale = 3 / mag;
      tangents[i] = scale * alpha * s;
      tangents[i + 1] = scale * beta * s;
    }
  }

  const segs: CubicSegment[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    const stepX = dx[i] ?? 0;
    const cp1 = {
      x: p0.x + stepX / 3,
      y: p0.y + ((tangents[i] ?? 0) * stepX) / 3,
    };
    const cp2 = {
      x: p1.x - stepX / 3,
      y: p1.y - ((tangents[i + 1] ?? 0) * stepX) / 3,
    };
    segs.push({ p0, cp1, cp2, p1 });
  }
  return segs;
}

function buildMonotonePath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) {
    return `M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`;
  }
  const segs = computeMonotoneSegments(pts);
  const parts: string[] = [`M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`];
  for (const s of segs) {
    parts.push(
      `C ${s.cp1.x.toFixed(1)} ${s.cp1.y.toFixed(1)}, ${s.cp2.x.toFixed(1)} ${s.cp2.y.toFixed(1)}, ${s.p1.x.toFixed(1)} ${s.p1.y.toFixed(1)}`,
    );
  }
  return parts.join(' ');
}

function buildPulsePressureBandPath(
  upperPts: { x: number; y: number }[],
  lowerPts: { x: number; y: number }[],
): string {
  if (upperPts.length < 2 || lowerPts.length < 2) return '';
  const upperPath = buildMonotonePath(upperPts);
  const lowerSegs = computeMonotoneSegments(lowerPts);
  const lastLower = lowerPts[lowerPts.length - 1]!;
  const parts: string[] = [
    upperPath,
    `L ${lastLower.x.toFixed(1)} ${lastLower.y.toFixed(1)}`,
  ];
  for (let i = lowerSegs.length - 1; i >= 0; i -= 1) {
    const s = lowerSegs[i]!;
    parts.push(
      `C ${s.cp2.x.toFixed(1)} ${s.cp2.y.toFixed(1)}, ${s.cp1.x.toFixed(1)} ${s.cp1.y.toFixed(1)}, ${s.p0.x.toFixed(1)} ${s.p0.y.toFixed(1)}`,
    );
  }
  parts.push('Z');
  return parts.join(' ');
}

function extractNumericPoints(series: MetricSeries) {
  return series.points
    .map((pt) => {
      const val =
        pt.value_num !== null && pt.value_num !== undefined
          ? pt.value_num
          : Number(pt.value_raw);
      const ts = new Date(pt.sampled_at).getTime();
      return { point: pt, val, ts };
    })
    .filter((item) => Number.isFinite(item.val) && Number.isFinite(item.ts))
    .sort((a, b) => a.ts - b.ts);
}

/**
 * Pair systolic and diastolic points from the exact same (unit_raw, source_device)
 * when their sampled_at timestamps match (within 2 minutes). Unpaired points stay intact.
 */
function buildPairedBpReadings(
  sysSeries: MetricSeries,
  diaSeries: MetricSeries,
): PairedBpReading[] {
  const sysPts = extractNumericPoints(sysSeries);
  const diaPts = extractNumericPoints(diaSeries);
  const usedDia = new Set<number>();
  const readings: PairedBpReading[] = [];
  const PAIR_WINDOW_MS = 120_000;

  for (const s of sysPts) {
    let bestIdx = -1;
    let bestDiff = Infinity;
    for (let j = 0; j < diaPts.length; j += 1) {
      if (usedDia.has(j)) continue;
      const diff = Math.abs(diaPts[j]!.ts - s.ts);
      if (diff <= PAIR_WINDOW_MS && diff < bestDiff) {
        bestDiff = diff;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0) {
      usedDia.add(bestIdx);
      const d = diaPts[bestIdx]!;
      readings.push({
        id: `${s.point.observation_id}:${d.point.observation_id}`,
        ts: s.ts,
        sampledAt: s.point.sampled_at,
        sampledTz: s.point.sampled_tz,
        contextTag: s.point.context_tag,
        sys: { point: s.point, val: s.val },
        dia: { point: d.point, val: d.val },
      });
    } else {
      readings.push({
        id: s.point.observation_id,
        ts: s.ts,
        sampledAt: s.point.sampled_at,
        sampledTz: s.point.sampled_tz,
        contextTag: s.point.context_tag,
        sys: { point: s.point, val: s.val },
      });
    }
  }

  for (let j = 0; j < diaPts.length; j += 1) {
    if (usedDia.has(j)) continue;
    const d = diaPts[j]!;
    readings.push({
      id: d.point.observation_id,
      ts: d.ts,
      sampledAt: d.point.sampled_at,
      sampledTz: d.point.sampled_tz,
      contextTag: d.point.context_tag,
      dia: { point: d.point, val: d.val },
    });
  }

  return readings.sort((a, b) => a.ts - b.ts);
}

/**
 * Build strictly unit- and device-isolated tracks, automatically unifying
 * matching (systolic_bp + diastolic_bp) with identical (unit_raw, source_device)
 * into a single paired Blood Pressure track on a shared mmHg axis.
 */
function buildDisplayTracks(seriesList: MetricSeries[]): DisplayTrack[] {
  const sysByGroup = new Map<string, MetricSeries>();
  const diaByGroup = new Map<string, MetricSeries>();

  for (const s of seriesList) {
    if (normalizeUnit(s.unit_raw) !== 'mmhg') continue;
    const groupKey = `${normalizeUnit(s.unit_raw)}::${s.source_device.trim().toLowerCase()}`;
    if (s.metric_code === 'systolic_bp') {
      sysByGroup.set(groupKey, s);
    } else if (s.metric_code === 'diastolic_bp') {
      diaByGroup.set(groupKey, s);
    }
  }

  const emittedPairGroups = new Set<string>();
  const tracks: DisplayTrack[] = [];

  for (const s of seriesList) {
    const isMmHg = normalizeUnit(s.unit_raw) === 'mmhg';
    const groupKey = `${normalizeUnit(s.unit_raw)}::${s.source_device.trim().toLowerCase()}`;
    const isBpCode =
      isMmHg &&
      (s.metric_code === 'systolic_bp' || s.metric_code === 'diastolic_bp');
    const matchingSys = isBpCode ? sysByGroup.get(groupKey) : undefined;
    const matchingDia = isBpCode ? diaByGroup.get(groupKey) : undefined;

    if (isBpCode && matchingSys && matchingDia) {
      if (emittedPairGroups.has(groupKey)) continue;
      emittedPairGroups.add(groupKey);
      const pairedCount = buildPairedBpReadings(
        matchingSys,
        matchingDia,
      ).length;
      tracks.push({
        kind: 'bp_pair',
        key: `bp_pair:${groupKey}`,
        metricName: '血压（高压/低压）',
        unitRaw: matchingSys.unit_raw || 'mmHg',
        sourceDevice: matchingSys.source_device,
        deviceLabel: humanDeviceLabel(
          matchingSys.source_device,
          matchingSys.source_device_label,
        ),
        bodyRegion: matchingSys.body_region || 'cardiovascular',
        countLabel: `${pairedCount} 次血压`,
        systolic: matchingSys,
        diastolic: matchingDia,
      });
      continue;
    }

    tracks.push({
      kind: 'single',
      key: s.series_key,
      metricName: s.metric_name,
      unitRaw: s.unit_raw,
      sourceDevice: s.source_device,
      deviceLabel: humanDeviceLabel(s.source_device, s.source_device_label),
      bodyRegion: s.body_region,
      countLabel: `${s.points.length} 条读数`,
      series: s,
    });
  }

  return tracks;
}

export function TrendMedChart({
  seriesList,
  medicationMarkers,
  compact = false,
}: {
  seriesList: MetricSeries[];
  medicationMarkers: MedicationMarker[];
  compact?: boolean;
}) {
  const rawUid = useId();
  const cleanUid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');
  const areaGradId = `owncoreTrendArea-${cleanUid}`;
  const pulseBandGradId = `owncoreBpBand-${cleanUid}`;

  const [activeKey, setActiveKey] = useState<string>('');
  const [selection, setSelection] = useState<Selection | null>(null);
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(720);

  const displayTracks = useMemo(
    () => buildDisplayTracks(seriesList),
    [seriesList],
  );

  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el) return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setContainerWidth(Math.round(w));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [displayTracks.length]);

  const layout = useMemo(
    () => computeChartLayout(containerWidth),
    [containerWidth],
  );

  const activeTrack = useMemo(() => {
    if (displayTracks.length === 0) return null;
    return (
      displayTracks.find((t) => t.key === activeKey) ?? displayTracks[0] ?? null
    );
  }, [displayTracks, activeKey]);

  const singleNumericPoints = useMemo(() => {
    if (!activeTrack || activeTrack.kind !== 'single') return [];
    return extractNumericPoints(activeTrack.series);
  }, [activeTrack]);

  const pairedBpReadings = useMemo(() => {
    if (!activeTrack || activeTrack.kind !== 'bp_pair') return [];
    return buildPairedBpReadings(activeTrack.systolic, activeTrack.diastolic);
  }, [activeTrack]);

  // Reset active track and default latest selection when track changes
  useEffect(() => {
    if (!activeTrack) {
      setSelection(null);
      return;
    }
    if (activeTrack.key !== activeKey) {
      setActiveKey(activeTrack.key);
    }
    if (activeTrack.kind === 'bp_pair') {
      const last = pairedBpReadings[pairedBpReadings.length - 1];
      setSelection(last ? { kind: 'bp_reading', reading: last } : null);
    } else {
      const lastPt =
        singleNumericPoints[singleNumericPoints.length - 1]?.point ??
        activeTrack.series.points[activeTrack.series.points.length - 1];
      setSelection(lastPt ? { kind: 'point', point: lastPt } : null);
    }
  }, [activeTrack, activeKey, pairedBpReadings, singleNumericPoints]);

  const refRange = useMemo(
    () =>
      activeTrack?.kind === 'single'
        ? parseRefRange(activeTrack.series.ref_range_raw)
        : null,
    [activeTrack],
  );

  // Filter medication markers relevant to the active track body_region & time span
  const alignedMarkers = useMemo(() => {
    if (!activeTrack) return [];
    const timestamps =
      activeTrack.kind === 'bp_pair'
        ? pairedBpReadings.map((r) => r.ts)
        : singleNumericPoints.map((p) => p.ts);
    if (timestamps.length === 0) return [];

    const firstTs = timestamps[0]!;
    const lastTs = timestamps[timestamps.length - 1]!;
    const dayMs = 86_400_000;
    const minWindow = firstTs - 45 * dayMs;
    const maxWindow = lastTs + 14 * dayMs;

    return medicationMarkers
      .map((m) => ({ marker: m, ts: new Date(m.occurred_at).getTime() }))
      .filter(({ marker, ts }) => {
        if (!Number.isFinite(ts)) return false;
        if (ts < minWindow || ts > maxWindow) return false;
        if (
          marker.body_region &&
          activeTrack.bodyRegion &&
          marker.body_region !== activeTrack.bodyRegion
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.ts - b.ts);
  }, [activeTrack, medicationMarkers, pairedBpReadings, singleNumericPoints]);

  const geometry = useMemo(() => {
    if (!activeTrack) return null;
    const isBpPair = activeTrack.kind === 'bp_pair';
    if (isBpPair && pairedBpReadings.length === 0) return null;
    if (!isBpPair && singleNumericPoints.length === 0) return null;

    const dataTimestamps = isBpPair
      ? pairedBpReadings.map((r) => r.ts)
      : singleNumericPoints.map((p) => p.ts);

    const allTimestamps = [
      ...dataTimestamps,
      ...alignedMarkers
        .filter(
          (m) =>
            m.marker.event_type === 'plan_started' ||
            m.marker.event_type === 'plan_stopped',
        )
        .map((m) => m.ts),
    ];

    let minTs = Math.min(...allTimestamps);
    let maxTs = Math.max(...allTimestamps);
    if (minTs === maxTs) {
      minTs -= 86_400_000 * 3;
      maxTs += 86_400_000 * 3;
    } else {
      const span = maxTs - minTs;
      minTs -= span * 0.06;
      maxTs += span * 0.06;
    }

    const vals: number[] = [];
    if (isBpPair) {
      for (const r of pairedBpReadings) {
        if (r.sys) vals.push(r.sys.val);
        if (r.dia) vals.push(r.dia.val);
      }
      // Frame clinically meaningful home BP band smoothly (60..140)
      vals.push(60, 140);
    } else {
      for (const p of singleNumericPoints) {
        vals.push(p.val);
      }
      if (refRange) {
        vals.push(refRange.low, refRange.high);
      }
    }

    let minVal = Math.min(...vals);
    let maxVal = Math.max(...vals);
    if (minVal === maxVal) {
      const delta = Math.max(Math.abs(minVal) * 0.15, 1);
      minVal -= delta;
      maxVal += delta;
    } else {
      const pad = (maxVal - minVal) * 0.14;
      minVal = Math.max(0, minVal - pad);
      maxVal += pad;
    }

    const plotW = layout.viewW - layout.padLeft - layout.padRight;
    const plotH = layout.plotBottom - layout.padTop;

    const xOf = (ts: number) =>
      layout.padLeft + ((ts - minTs) / (maxTs - minTs)) * plotW;
    const yOf = (val: number) =>
      layout.plotBottom - ((val - minVal) / (maxVal - minVal)) * plotH;

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const val = minVal + (maxVal - minVal) * t;
      return { val, y: yOf(val) };
    });

    const xTickCount = layout.xTickCount;
    const xTicks = Array.from({ length: xTickCount + 1 }, (_, i) => {
      const ts = minTs + ((maxTs - minTs) * i) / xTickCount;
      return {
        ts,
        x: xOf(ts),
        label: formatShortDate(new Date(ts).toISOString()),
      };
    });

    const planEvents = alignedMarkers
      .filter(
        (m) =>
          m.marker.event_type === 'plan_started' ||
          m.marker.event_type === 'plan_stopped',
      )
      .map((m) => ({ ...m, x: xOf(m.ts) }));

    const doseEvents = alignedMarkers
      .filter(
        (m) =>
          m.marker.event_type !== 'plan_started' &&
          m.marker.event_type !== 'plan_stopped',
      )
      .map((m) => ({ ...m, x: xOf(m.ts) }));

    if (isBpPair) {
      const plottedReadings = pairedBpReadings.map((r) => ({
        reading: r,
        x: xOf(r.ts),
        ySys: r.sys ? yOf(r.sys.val) : null,
        yDia: r.dia ? yOf(r.dia.val) : null,
      }));

      const sysLinePts = plottedReadings
        .filter((p): p is typeof p & { ySys: number } => p.ySys !== null)
        .map((p) => ({ x: p.x, y: p.ySys }));
      const diaLinePts = plottedReadings
        .filter((p): p is typeof p & { yDia: number } => p.yDia !== null)
        .map((p) => ({ x: p.x, y: p.yDia }));

      const pairedBandPts = plottedReadings.filter(
        (p): p is typeof p & { ySys: number; yDia: number } =>
          p.ySys !== null && p.yDia !== null,
      );

      const sysLinePath = buildMonotonePath(sysLinePts);
      const diaLinePath = buildMonotonePath(diaLinePts);
      const pulseBandPath = buildPulsePressureBandPath(
        pairedBandPts.map((p) => ({ x: p.x, y: p.ySys })),
        pairedBandPts.map((p) => ({ x: p.x, y: p.yDia })),
      );

      return {
        kind: 'bp_pair' as const,
        yTicks,
        xTicks,
        plottedReadings,
        sysLinePath,
        diaLinePath,
        pulseBandPath,
        sysThresholdY: yOf(130),
        diaThresholdY: yOf(85),
        planEvents,
        doseEvents,
      };
    }

    const plottedPoints = singleNumericPoints.map((p) => ({
      ...p,
      x: xOf(p.ts),
      y: yOf(p.val),
    }));
    const linePath = buildMonotonePath(plottedPoints);
    const areaPath =
      plottedPoints.length > 1
        ? `${linePath} L ${plottedPoints[plottedPoints.length - 1]!.x.toFixed(1)} ${layout.plotBottom} L ${plottedPoints[0]!.x.toFixed(1)} ${layout.plotBottom} Z`
        : '';

    return {
      kind: 'single' as const,
      yTicks,
      xTicks,
      plottedPoints,
      linePath,
      areaPath,
      planEvents,
      doseEvents,
      refBand: refRange
        ? {
            yTop: Math.max(layout.padTop, yOf(refRange.high)),
            yBottom: Math.min(layout.plotBottom, yOf(refRange.low)),
          }
        : null,
    };
  }, [
    activeTrack,
    pairedBpReadings,
    singleNumericPoints,
    alignedMarkers,
    refRange,
    layout,
  ]);

  const nearbyMarkers = useMemo(() => {
    if (!selection || selection.kind === 'marker') return [];
    const ptTs =
      selection.kind === 'bp_reading'
        ? selection.reading.ts
        : new Date(selection.point.sampled_at).getTime();
    const weekMs = 7 * 86_400_000;
    return alignedMarkers
      .filter((m) => Math.abs(m.ts - ptTs) <= weekMs)
      .slice(0, 4)
      .map((m) => m.marker);
  }, [selection, alignedMarkers]);

  if (displayTracks.length === 0) {
    return (
      <Card className="p-5 sm:p-6">
        <SectionHeader
          title="指标趋势与用药影响曲线"
          subtitle="不同单位与测量设备严格分轨呈现，绝不混轴绘图。"
        />
        <EmptyState
          className="mt-4"
          icon={Activity}
          title="暂无可绘制的指标曲线"
          description="当前档案尚未录入结构化体征或检验数值。通过「记数值」录入血糖、血压、家用血尿酸、体温或体重后即可生成趋势曲线。"
        />
      </Card>
    );
  }

  return (
    <Card className={cn('p-5 sm:p-6', compact && 'p-4')}>
      <SectionHeader
        title="指标趋势与用药影响曲线"
        subtitle="按「指标 + 原始单位 + 测量设备」严格分轨切换，叠加用药起停与实际服药打卡时间轴。"
        action={
          activeTrack && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-lavender-border bg-accent-lavender-soft/65 px-3 py-1 text-[11px] font-medium text-accent-lavender-fg tabular-nums">
              <span>{bodyRegionLabel(activeTrack.bodyRegion)}</span>
              <span>·</span>
              <span>{activeTrack.countLabel}</span>
            </span>
          )
        }
      />

      {/* Server-separated series selector pills (unified paired BP tab for matching unit+device) */}
      <div
        className="mt-4 flex flex-wrap gap-2"
        role="tablist"
        aria-label="指标分轨切换（按单位与设备隔离）"
      >
        {displayTracks.map((track) => {
          const isActive = activeTrack?.key === track.key;
          return (
            <button
              key={track.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveKey(track.key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-left text-xs transition-all',
                isActive
                  ? 'border-primary bg-primary font-medium text-primary-foreground shadow-[0_6px_16px_-10px_rgba(35,30,48,0.5)]'
                  : 'border-border bg-surface-subtle/80 text-muted-foreground hover:border-accent-lavender-border hover:bg-card hover:text-foreground',
              )}
            >
              <span className="whitespace-nowrap">{track.metricName}</span>
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums',
                  isActive
                    ? 'bg-primary-foreground/18 text-primary-foreground'
                    : 'bg-card text-foreground',
                )}
              >
                {track.unitRaw}
              </span>
              <span
                className={cn(
                  'max-w-[120px] truncate text-[11px]',
                  isActive ? 'text-primary-foreground/80' : 'opacity-80',
                )}
              >
                {track.deviceLabel}
              </span>
            </button>
          );
        })}
      </div>

      {/* Main SVG chart */}
      {activeTrack && geometry && (
        <div className="mt-4">
          <div
            ref={chartBoxRef}
            className="overflow-hidden rounded-[20px] border border-border/90 bg-surface-subtle/45 p-3 sm:p-4"
          >
            {/* Clean HTML header strip above SVG: clickable medication plan pills + reference range badge */}
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                {geometry.planEvents.map((ev) => {
                  const isStart = ev.marker.event_type === 'plan_started';
                  const isSelected =
                    selection?.kind === 'marker' &&
                    selection.marker.id === ev.marker.id;
                  return (
                    <button
                      key={ev.marker.id}
                      type="button"
                      onClick={() =>
                        setSelection({ kind: 'marker', marker: ev.marker })
                      }
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all',
                        isSelected
                          ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                          : isStart
                            ? 'border-accent-coral-border bg-accent-coral-soft text-accent-coral-fg hover:border-accent-coral'
                            : 'border-nodata-border bg-nodata-bg text-nodata-fg hover:text-foreground',
                      )}
                    >
                      <Pill className="h-3 w-3 shrink-0 stroke-[1.6]" />
                      <span className="whitespace-nowrap">
                        {isStart ? '起用' : '停用'} {ev.marker.medication_name}
                        {ev.marker.dose_label ? ` ${ev.marker.dose_label}` : ''}
                      </span>
                      <span className="font-mono text-[10px] opacity-80 tabular-nums">
                        {formatShortDate(ev.marker.occurred_at)}
                      </span>
                    </button>
                  );
                })}
              </div>

              {activeTrack.kind === 'bp_pair' ? (
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-accent-sage-border bg-accent-sage-soft/90 px-2.5 py-1 text-[11px] font-medium text-accent-sage-fg tabular-nums">
                  <span className="h-2 w-2 rounded-full bg-accent-sage/65" />
                  <span className="whitespace-nowrap">
                    正常参考 高压 &lt;120 / 低压 &lt;80 {activeTrack.unitRaw}
                  </span>
                </span>
              ) : (
                activeTrack.series.ref_range_raw && (
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-accent-sage-border bg-accent-sage-soft/90 px-2.5 py-1 text-[11px] font-medium text-accent-sage-fg tabular-nums">
                    <span className="h-2 w-2 rounded-full bg-accent-sage/65" />
                    <span className="whitespace-nowrap">
                      参考区间 {activeTrack.series.ref_range_raw}{' '}
                      {activeTrack.unitRaw}
                    </span>
                  </span>
                )
              )}
            </div>

            <svg
              viewBox={`0 0 ${layout.viewW} ${layout.viewH}`}
              className="h-auto w-full select-none"
              role="img"
              aria-label={`${activeTrack.metricName}（${activeTrack.unitRaw}）历史趋势与用药时间轴`}
            >
              <defs>
                <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    stopColor="var(--accent-lavender)"
                    stopOpacity="0.22"
                  />
                  <stop
                    offset="100%"
                    stopColor="var(--accent-lavender)"
                    stopOpacity="0.01"
                  />
                </linearGradient>
                <linearGradient id={pulseBandGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    stopColor="var(--accent-coral)"
                    stopOpacity="0.18"
                  />
                  <stop
                    offset="100%"
                    stopColor="var(--accent-lavender)"
                    stopOpacity="0.12"
                  />
                </linearGradient>
              </defs>

              {/* Horizontal gridlines + Y labels */}
              {geometry.yTicks.map((tick, idx) => (
                <g key={idx}>
                  <line
                    x1={layout.padLeft}
                    y1={tick.y}
                    x2={layout.viewW - layout.padRight}
                    y2={tick.y}
                    stroke="var(--chart-grid)"
                    strokeWidth="1"
                  />
                  <text
                    x={layout.padLeft - 8}
                    y={tick.y + 3.5}
                    textAnchor="end"
                    fill="var(--muted-foreground)"
                    fontSize={layout.fontSize}
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {geometry.kind === 'bp_pair' || tick.val >= 100
                      ? tick.val.toFixed(0)
                      : tick.val.toFixed(1)}
                  </text>
                </g>
              ))}

              {/* Unit label at top-left of Y axis (x=4 prevents left-edge clipping on 390px mobile) */}
              <text
                x={4}
                y={12}
                textAnchor="start"
                fill="var(--muted-foreground)"
                fontSize={layout.fontSize}
                fontWeight="500"
              >
                {activeTrack.unitRaw}
              </text>

              {/* Single-metric soft sage reference band OR Paired BP subtle threshold guides */}
              {geometry.kind === 'single' && geometry.refBand && (
                <g>
                  <rect
                    x={layout.padLeft}
                    y={geometry.refBand.yTop}
                    width={layout.viewW - layout.padLeft - layout.padRight}
                    height={Math.max(
                      2,
                      geometry.refBand.yBottom - geometry.refBand.yTop,
                    )}
                    rx={4}
                    fill="var(--chart-ref-fill)"
                  />
                  <line
                    x1={layout.padLeft}
                    y1={geometry.refBand.yTop}
                    x2={layout.viewW - layout.padRight}
                    y2={geometry.refBand.yTop}
                    stroke="var(--chart-ref-stroke)"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  <line
                    x1={layout.padLeft}
                    y1={geometry.refBand.yBottom}
                    x2={layout.viewW - layout.padRight}
                    y2={geometry.refBand.yBottom}
                    stroke="var(--chart-ref-stroke)"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                </g>
              )}

              {geometry.kind === 'bp_pair' && (
                <g>
                  {geometry.sysThresholdY >= layout.padTop &&
                    geometry.sysThresholdY <= layout.plotBottom && (
                      <line
                        x1={layout.padLeft}
                        y1={geometry.sysThresholdY}
                        x2={layout.viewW - layout.padRight}
                        y2={geometry.sysThresholdY}
                        stroke="var(--accent-coral)"
                        strokeOpacity="0.34"
                        strokeWidth="1"
                        strokeDasharray="3 3"
                      />
                    )}
                  {geometry.diaThresholdY >= layout.padTop &&
                    geometry.diaThresholdY <= layout.plotBottom && (
                      <line
                        x1={layout.padLeft}
                        y1={geometry.diaThresholdY}
                        x2={layout.viewW - layout.padRight}
                        y2={geometry.diaThresholdY}
                        stroke="var(--accent-lavender)"
                        strokeOpacity="0.34"
                        strokeWidth="1"
                        strokeDasharray="3 3"
                      />
                    )}
                </g>
              )}

              {/* Warm coral medication plan start / stop vertical dashed guidelines + diamond anchor */}
              {geometry.planEvents.map((ev) => {
                const isStart = ev.marker.event_type === 'plan_started';
                const isSelected =
                  selection?.kind === 'marker' &&
                  selection.marker.id === ev.marker.id;

                return (
                  <g
                    key={ev.marker.id}
                    className="cursor-pointer"
                    onClick={() =>
                      setSelection({ kind: 'marker', marker: ev.marker })
                    }
                  >
                    <line
                      x1={ev.x}
                      y1={layout.padTop - 4}
                      x2={ev.x}
                      y2={layout.plotBottom}
                      stroke={
                        isStart ? 'var(--accent-coral)' : 'var(--nodata-fg)'
                      }
                      strokeWidth={isSelected ? '2.2' : '1.4'}
                      strokeDasharray="4 3"
                      opacity={isSelected ? '1' : '0.88'}
                    />
                    <rect
                      x={ev.x - 4.2}
                      y={layout.padTop - 8.2}
                      width={8.4}
                      height={8.4}
                      rx={1.5}
                      transform={`rotate(45 ${ev.x} ${layout.padTop - 4})`}
                      fill={
                        isStart ? 'var(--accent-coral)' : 'var(--nodata-fg)'
                      }
                      stroke="var(--card)"
                      strokeWidth="1.4"
                    />
                    <rect
                      x={ev.x - 10}
                      y={layout.padTop - 12}
                      width={20}
                      height={layout.plotBottom - layout.padTop + 12}
                      fill="transparent"
                    />
                  </g>
                );
              })}

              {/* PAIRED BLOOD PRESSURE CURVES + SHADED PULSE-PRESSURE BAND */}
              {geometry.kind === 'bp_pair' ? (
                <>
                  {geometry.pulseBandPath && (
                    <path
                      d={geometry.pulseBandPath}
                      fill={`url(#${pulseBandGradId})`}
                    />
                  )}
                  {geometry.sysLinePath && (
                    <path
                      d={geometry.sysLinePath}
                      fill="none"
                      stroke="var(--accent-coral)"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  {geometry.diaLinePath && (
                    <path
                      d={geometry.diaLinePath}
                      fill="none"
                      stroke="var(--accent-lavender)"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}

                  {geometry.plottedReadings.map((item) => {
                    const isSelected =
                      selection?.kind === 'bp_reading' &&
                      selection.reading.id === item.reading.id;
                    const sysAbnormal = item.reading.sys
                      ? isAbnormalFlag(item.reading.sys.point.abnormal_flag)
                      : false;
                    const diaAbnormal = item.reading.dia
                      ? isAbnormalFlag(item.reading.dia.point.abnormal_flag)
                      : false;
                    const sysColor = sysAbnormal
                      ? 'var(--destructive)'
                      : 'var(--accent-coral)';
                    const diaColor = diaAbnormal
                      ? 'var(--destructive)'
                      : 'var(--accent-lavender)';

                    return (
                      <g
                        key={item.reading.id}
                        className="cursor-pointer"
                        onClick={() =>
                          setSelection({
                            kind: 'bp_reading',
                            reading: item.reading,
                          })
                        }
                        onMouseEnter={() =>
                          setSelection({
                            kind: 'bp_reading',
                            reading: item.reading,
                          })
                        }
                      >
                        {/* Subtle pulse-pressure connector bar on selected point (or lone point) */}
                        {item.ySys !== null &&
                          item.yDia !== null &&
                          (isSelected ||
                            geometry.plottedReadings.length === 1) && (
                            <line
                              x1={item.x}
                              y1={item.ySys}
                              x2={item.x}
                              y2={item.yDia}
                              stroke="var(--accent-coral)"
                              strokeOpacity={isSelected ? '0.45' : '0.35'}
                              strokeWidth={
                                geometry.plottedReadings.length === 1
                                  ? '4'
                                  : '1.8'
                              }
                              strokeDasharray={
                                geometry.plottedReadings.length === 1
                                  ? undefined
                                  : '2 2'
                              }
                              strokeLinecap="round"
                            />
                          )}

                        {/* Systolic dot */}
                        {item.ySys !== null && (
                          <>
                            {isSelected && (
                              <circle
                                cx={item.x}
                                cy={item.ySys}
                                r={10.5}
                                fill={sysColor}
                                opacity="0.18"
                              />
                            )}
                            <circle
                              cx={item.x}
                              cy={item.ySys}
                              r={isSelected ? 5.4 : 4.2}
                              fill="var(--card)"
                              stroke={sysColor}
                              strokeWidth={sysAbnormal ? '2.5' : '2.2'}
                            />
                            <circle
                              cx={item.x}
                              cy={item.ySys}
                              r={16}
                              fill="transparent"
                            />
                          </>
                        )}

                        {/* Diastolic dot */}
                        {item.yDia !== null && (
                          <>
                            {isSelected && (
                              <circle
                                cx={item.x}
                                cy={item.yDia}
                                r={10.5}
                                fill={diaColor}
                                opacity="0.18"
                              />
                            )}
                            <circle
                              cx={item.x}
                              cy={item.yDia}
                              r={isSelected ? 5.2 : 4.0}
                              fill="var(--card)"
                              stroke={diaColor}
                              strokeWidth={diaAbnormal ? '2.5' : '2.1'}
                            />
                            <circle
                              cx={item.x}
                              cy={item.yDia}
                              r={16}
                              fill="transparent"
                            />
                          </>
                        )}
                      </g>
                    );
                  })}
                </>
              ) : (
                /* SINGLE-METRIC CURVE + AREA FILL */
                <>
                  {geometry.areaPath && (
                    <path d={geometry.areaPath} fill={`url(#${areaGradId})`} />
                  )}
                  {geometry.linePath && (
                    <path
                      d={geometry.linePath}
                      fill="none"
                      stroke="var(--accent-lavender)"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}

                  {geometry.plottedPoints.map((pt) => {
                    const abnormal = isAbnormalFlag(pt.point.abnormal_flag);
                    const isSelected =
                      selection?.kind === 'point' &&
                      selection.point.observation_id ===
                        pt.point.observation_id;
                    const ptColor = abnormal
                      ? 'var(--destructive)'
                      : 'var(--accent-lavender)';

                    return (
                      <g
                        key={pt.point.observation_id}
                        className="cursor-pointer"
                        onClick={() =>
                          setSelection({ kind: 'point', point: pt.point })
                        }
                        onMouseEnter={() =>
                          setSelection({ kind: 'point', point: pt.point })
                        }
                      >
                        {isSelected && (
                          <circle
                            cx={pt.x}
                            cy={pt.y}
                            r={11}
                            fill={ptColor}
                            opacity="0.18"
                          />
                        )}
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={isSelected ? 5.6 : 4.3}
                          fill="var(--card)"
                          stroke={ptColor}
                          strokeWidth={abnormal ? '2.5' : '2.2'}
                        />
                        <circle cx={pt.x} cy={pt.y} r={16} fill="transparent" />
                      </g>
                    );
                  })}
                </>
              )}

              {/* Compact medication adherence event track below plot */}
              <line
                x1={layout.padLeft}
                y1={layout.plotBottom}
                x2={layout.viewW - layout.padRight}
                y2={layout.plotBottom}
                stroke="var(--border)"
                strokeWidth="1"
              />
              <text
                x={layout.padLeft - 8}
                y={layout.adherenceY + 3.5}
                textAnchor="end"
                fill="var(--muted-foreground)"
                fontSize={layout.fontSize - 0.5}
              >
                服药轨
              </text>
              <line
                x1={layout.padLeft}
                y1={layout.adherenceY}
                x2={layout.viewW - layout.padRight}
                y2={layout.adherenceY}
                stroke="var(--chart-grid)"
                strokeWidth="1"
              />

              {geometry.doseEvents.map((ev) => {
                const isSelected =
                  selection?.kind === 'marker' &&
                  selection.marker.id === ev.marker.id;
                const type = ev.marker.event_type;

                return (
                  <g
                    key={ev.marker.id}
                    className="cursor-pointer"
                    onClick={() =>
                      setSelection({ kind: 'marker', marker: ev.marker })
                    }
                  >
                    {isSelected && (
                      <circle
                        cx={ev.x}
                        cy={layout.adherenceY}
                        r={9.5}
                        fill="var(--accent-coral)"
                        opacity="0.2"
                      />
                    )}
                    {type === 'dose_taken' && (
                      <circle
                        cx={ev.x}
                        cy={layout.adherenceY}
                        r={4.2}
                        fill="var(--accent-coral)"
                      />
                    )}
                    {type === 'dose_backfilled' && (
                      <circle
                        cx={ev.x}
                        cy={layout.adherenceY}
                        r={4.2}
                        fill="var(--card)"
                        stroke="var(--accent-coral)"
                        strokeWidth="1.9"
                      />
                    )}
                    {type === 'dose_skipped' && (
                      <rect
                        x={ev.x - 3.6}
                        y={layout.adherenceY - 3.6}
                        width={7.2}
                        height={7.2}
                        rx={1}
                        transform={`rotate(45 ${ev.x} ${layout.adherenceY})`}
                        fill="var(--warning-surface)"
                        stroke="var(--warning)"
                        strokeWidth="1.6"
                      />
                    )}
                    {type === 'dose_unknown' && (
                      <circle
                        cx={ev.x}
                        cy={layout.adherenceY}
                        r={3.5}
                        fill="var(--nodata-fg)"
                        opacity="0.72"
                      />
                    )}
                    <circle
                      cx={ev.x}
                      cy={layout.adherenceY}
                      r={14}
                      fill="transparent"
                    />
                  </g>
                );
              })}

              {/* X-axis dates */}
              {geometry.xTicks.map((tick, idx) => (
                <text
                  key={idx}
                  x={tick.x}
                  y={layout.axisY}
                  textAnchor={
                    idx === 0
                      ? 'start'
                      : idx === geometry.xTicks.length - 1
                        ? 'end'
                        : 'middle'
                  }
                  fill="var(--muted-foreground)"
                  fontSize={layout.fontSize}
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {tick.label}
                </text>
              ))}
            </svg>
          </div>

          {/* Crisp Legend Row */}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 px-1 text-[11px] text-muted-foreground">
            {activeTrack.kind === 'bp_pair' ? (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full border-2 border-accent-coral bg-card" />
                  <span>高压（收缩压）</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full border-2 border-accent-lavender bg-card" />
                  <span>低压（舒张压）</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2.5 w-4 rounded-xs bg-gradient-to-b from-accent-coral/35 to-accent-lavender/30" />
                  <span>脉压带</span>
                </span>
              </>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full border-2 border-accent-lavender bg-card" />
                <span>常规读数</span>
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-destructive bg-card" />
              <span>报告标注异常</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-3 w-0 border-l-[1.5px] border-dashed border-accent-coral" />
              <span>起用/停用用药</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-accent-coral" />
              <span>已用</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full border-[1.5px] border-accent-coral bg-card" />
              <span>补记</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rotate-45 border border-warning bg-warning-surface" />
              <span>跳过</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-nodata-fg/75" />
              <span>未知（未打卡）</span>
            </span>
          </div>

          {/* Interactive Point / Paired BP / Marker Inspector */}
          {selection && (
            <InnerCard className="mt-3.5 border-border/80 bg-surface-subtle/55 p-4 shadow-none dark:bg-surface-subtle/60">
              {selection.kind === 'bp_reading' ? (
                (() => {
                  const r = selection.reading;
                  const sysStr = r.sys ? r.sys.point.value_raw : '—';
                  const diaStr = r.dia ? r.dia.point.value_raw : '—';
                  const combined =
                    r.sys && r.dia
                      ? classifyBloodPressure(r.sys.val, r.dia.val)
                      : null;
                  const stageIcon =
                    combined?.stageTone === 'sage'
                      ? CheckCircle2
                      : combined?.stageTone === 'lavender'
                        ? ArrowDownCircle
                        : combined?.stageTone === 'coral'
                          ? Activity
                          : combined?.stageTone === 'warning'
                            ? AlertTriangle
                            : AlertCircle;

                  return (
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="flex items-baseline gap-1 text-foreground tabular-nums">
                            <span className="text-2xl font-light tracking-[-0.03em]">
                              {sysStr} / {diaStr}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {activeTrack.unitRaw}
                            </span>
                          </span>

                          {combined && (
                            <StatusPill
                              tone={combined.stageTone}
                              icon={stageIcon}
                              label={combined.stageLabel}
                            />
                          )}

                          {r.sys && r.dia && (
                            <span className="rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] text-muted-foreground tabular-nums">
                              脉压差 {Math.round(r.sys.val - r.dia.val)}{' '}
                              {activeTrack.unitRaw}
                            </span>
                          )}

                          <span className="rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] text-muted-foreground">
                            {contextTagLabel(r.contextTag)}
                          </span>
                        </div>

                        <p className="text-xs text-muted-foreground tabular-nums">
                          采样时间：{formatDateTime(r.sampledAt)} ({r.sampledTz}
                          ) · 设备：{activeTrack.deviceLabel} · 正常参考 高压
                          &lt;120 / 低压 &lt;80 {activeTrack.unitRaw}
                        </p>
                      </div>

                      {nearbyMarkers.length > 0 && (
                        <div className="shrink-0 space-y-1.5 border-t border-border pt-2.5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-4">
                          <p className="text-[11px] font-medium text-muted-foreground">
                            前后 7 日关联用药事件
                          </p>
                          <div className="space-y-1">
                            {nearbyMarkers.map((m) => (
                              <p
                                key={m.id}
                                className="flex items-center gap-1.5 text-[11px] text-foreground tabular-nums"
                              >
                                <Pill className="h-3 w-3 shrink-0 text-accent-coral stroke-[1.6]" />
                                <span className="font-medium">
                                  {m.medication_name}
                                </span>
                                <span className="text-muted-foreground">
                                  {markerTypeLabel(m.event_type)} (
                                  {formatShortDate(m.occurred_at)})
                                </span>
                              </p>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()
              ) : selection.kind === 'point' ? (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="flex items-baseline gap-1 text-foreground tabular-nums">
                        <span className="text-2xl font-light tracking-[-0.03em]">
                          {selection.point.value_raw}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {selection.point.unit_raw}
                        </span>
                      </span>
                      {isAbnormalFlag(selection.point.abnormal_flag) ? (
                        <StatusPill
                          tone="abnormal"
                          icon={AlertCircle}
                          label={abnormalFlagLabel(
                            selection.point.abnormal_flag,
                          )}
                        />
                      ) : selection.point.abnormal_flag === 'normal' ? (
                        <StatusPill
                          tone="sage"
                          icon={CheckCircle2}
                          label={abnormalFlagLabel(
                            selection.point.abnormal_flag,
                          )}
                        />
                      ) : (
                        <StatusPill
                          tone="no_data"
                          icon={MinusCircle}
                          label={abnormalFlagLabel(
                            selection.point.abnormal_flag,
                          )}
                        />
                      )}
                      <span className="rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] text-muted-foreground">
                        {contextTagLabel(selection.point.context_tag)}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      采样时间：{formatDateTime(selection.point.sampled_at)} (
                      {selection.point.sampled_tz}) · 设备：
                      {activeTrack.deviceLabel}
                      {activeTrack.kind === 'single' &&
                      activeTrack.series.ref_range_raw
                        ? ` · 参考范围 ${activeTrack.series.ref_range_raw}`
                        : ' · 参考范围未提供'}
                    </p>
                  </div>

                  {nearbyMarkers.length > 0 && (
                    <div className="shrink-0 space-y-1.5 border-t border-border pt-2.5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-4">
                      <p className="text-[11px] font-medium text-muted-foreground">
                        前后 7 日关联用药事件
                      </p>
                      <div className="space-y-1">
                        {nearbyMarkers.map((m) => (
                          <p
                            key={m.id}
                            className="flex items-center gap-1.5 text-[11px] text-foreground tabular-nums"
                          >
                            <Pill className="h-3 w-3 shrink-0 text-accent-coral stroke-[1.6]" />
                            <span className="font-medium">
                              {m.medication_name}
                            </span>
                            <span className="text-muted-foreground">
                              {markerTypeLabel(m.event_type)} (
                              {formatShortDate(m.occurred_at)})
                            </span>
                          </p>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusPill
                        tone={
                          selection.marker.event_type === 'dose_skipped'
                            ? 'warning'
                            : selection.marker.event_type === 'dose_unknown' ||
                                selection.marker.event_type === 'plan_stopped'
                              ? 'no_data'
                              : 'coral'
                        }
                        icon={
                          selection.marker.event_type === 'dose_skipped'
                            ? Slash
                            : selection.marker.event_type === 'dose_unknown'
                              ? Clock
                              : Pill
                        }
                        label={markerTypeLabel(selection.marker.event_type)}
                      />
                      <span className="text-sm font-semibold text-foreground">
                        {selection.marker.medication_name}
                      </span>
                      {selection.marker.dose_label && (
                        <span className="rounded-full bg-card px-2 py-0.5 font-mono text-xs text-muted-foreground tabular-nums">
                          {selection.marker.dose_label}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      发生时间：{formatDateTime(selection.marker.occurred_at)}
                      {selection.marker.notes
                        ? ` · ${selection.marker.notes}`
                        : ''}
                    </p>
                  </div>
                </div>
              )}
            </InnerCard>
          )}

          {/* Mandatory clinical disclaimer */}
          <p className="mt-3 flex items-start gap-1.5 px-1 text-[11px] leading-relaxed text-muted-foreground">
            <Info
              className="mt-0.5 h-3.5 w-3.5 shrink-0 stroke-[1.5]"
              aria-hidden="true"
            />
            <span>
              仅展示历史指标与用药时间关联，不同单位/设备分轨呈现，不自动建议调整剂量。
            </span>
          </p>
        </div>
      )}
    </Card>
  );
}
