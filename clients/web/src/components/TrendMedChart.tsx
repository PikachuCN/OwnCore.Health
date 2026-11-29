import {
  Activity,
  AlertCircle,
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
import type { MedicationMarker, MetricPoint, MetricSeries } from '@/lib/types';
import { cn } from '@/lib/utils';

type Selection =
  | { kind: 'point'; point: MetricPoint }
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

/**
 * Monotone cubic Hermite spline (Fritsch-Carlson) for smooth Halden-style curves
 * without inventing misleading peaks/valleys beyond actual medical measurements.
 */
function buildMonotonePath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) {
    return `M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`;
  }
  if (pts.length === 2) {
    return `M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)} L ${pts[1]!.x.toFixed(1)} ${pts[1]!.y.toFixed(1)}`;
  }

  const n = pts.length;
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

  const parts: string[] = [`M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`];
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    const stepX = dx[i] ?? 0;
    if (stepX <= 0.001) {
      parts.push(`L ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`);
      continue;
    }
    const cp1x = p0.x + stepX / 3;
    const cp1y = p0.y + ((tangents[i] ?? 0) * stepX) / 3;
    const cp2x = p1.x - stepX / 3;
    const cp2y = p1.y - ((tangents[i + 1] ?? 0) * stepX) / 3;
    parts.push(
      `C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`,
    );
  }
  return parts.join(' ');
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
  const areaGradId = `owncoreTrendArea-${rawUid.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const [activeKey, setActiveKey] = useState<string>('');
  const [selection, setSelection] = useState<Selection | null>(null);
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(720);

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
  }, [seriesList.length]);

  const layout = useMemo(
    () => computeChartLayout(containerWidth),
    [containerWidth],
  );

  const activeSeries = useMemo(() => {
    if (seriesList.length === 0) return null;
    return (
      seriesList.find((s) => s.series_key === activeKey) ?? seriesList[0] ?? null
    );
  }, [seriesList, activeKey]);

  // Reset active series and default selection when person/series list changes
  useEffect(() => {
    if (!activeSeries) {
      setSelection(null);
      return;
    }
    if (activeSeries.series_key !== activeKey) {
      setActiveKey(activeSeries.series_key);
    }
    const lastPt = activeSeries.points[activeSeries.points.length - 1];
    if (lastPt) {
      setSelection({ kind: 'point', point: lastPt });
    } else {
      setSelection(null);
    }
  }, [activeSeries, activeKey]);

  const numericPoints = useMemo(() => {
    if (!activeSeries) return [];
    return activeSeries.points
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
  }, [activeSeries]);

  const refRange = useMemo(
    () => parseRefRange(activeSeries?.ref_range_raw),
    [activeSeries?.ref_range_raw],
  );

  // Filter medication markers relevant to the selected series body_region and near its time span
  const alignedMarkers = useMemo(() => {
    if (!activeSeries || numericPoints.length === 0) return [];
    const firstTs = numericPoints[0]!.ts;
    const lastTs = numericPoints[numericPoints.length - 1]!.ts;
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
          activeSeries.body_region &&
          marker.body_region !== activeSeries.body_region
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.ts - b.ts);
  }, [activeSeries, medicationMarkers, numericPoints]);

  const geometry = useMemo(() => {
    if (numericPoints.length === 0) return null;

    const allTimestamps = [
      ...numericPoints.map((p) => p.ts),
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

    const vals = numericPoints.map((p) => p.val);
    if (refRange) {
      vals.push(refRange.low, refRange.high);
    }
    let minVal = Math.min(...vals);
    let maxVal = Math.max(...vals);
    if (minVal === maxVal) {
      const delta = Math.max(Math.abs(minVal) * 0.15, 1);
      minVal -= delta;
      maxVal += delta;
    } else {
      const pad = (maxVal - minVal) * 0.16;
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

    const plottedPoints = numericPoints.map((p) => ({
      ...p,
      x: xOf(p.ts),
      y: yOf(p.val),
    }));

    const linePath = buildMonotonePath(plottedPoints);

    const areaPath =
      plottedPoints.length > 1
        ? `${linePath} L ${plottedPoints[plottedPoints.length - 1]!.x.toFixed(1)} ${layout.plotBottom} L ${plottedPoints[0]!.x.toFixed(1)} ${layout.plotBottom} Z`
        : '';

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

    return {
      minVal,
      maxVal,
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
  }, [numericPoints, alignedMarkers, refRange, layout]);

  const nearbyMarkers = useMemo(() => {
    if (!selection || selection.kind !== 'point') return [];
    const ptTs = new Date(selection.point.sampled_at).getTime();
    const weekMs = 7 * 86_400_000;
    return alignedMarkers
      .filter((m) => Math.abs(m.ts - ptTs) <= weekMs)
      .slice(0, 4)
      .map((m) => m.marker);
  }, [selection, alignedMarkers]);

  if (seriesList.length === 0) {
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
          description="当前档案尚未录入结构化体征或检验数值。通过「记数值」录入血糖、尿酸、血压或心率后即可生成趋势曲线。"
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
          activeSeries && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-lavender-border bg-accent-lavender-soft/65 px-3 py-1 text-[11px] font-medium text-accent-lavender-fg tabular-nums">
              <span>{bodyRegionLabel(activeSeries.body_region)}</span>
              <span>·</span>
              <span>{activeSeries.points.length} 条读数</span>
            </span>
          )
        }
      />

      {/* Server-separated series selector pills — NEVER mix units or devices */}
      <div
        className="mt-4 flex flex-wrap gap-2"
        role="tablist"
        aria-label="指标分轨切换（按单位与设备隔离）"
      >
        {seriesList.map((series) => {
          const isActive = activeSeries?.series_key === series.series_key;
          return (
            <button
              key={series.series_key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveKey(series.series_key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-left text-xs transition-all',
                isActive
                  ? 'border-primary bg-primary font-medium text-primary-foreground shadow-[0_6px_16px_-10px_rgba(35,30,48,0.5)]'
                  : 'border-border bg-surface-subtle/80 text-muted-foreground hover:border-accent-lavender-border hover:bg-card hover:text-foreground',
              )}
            >
              <span className="whitespace-nowrap">{series.metric_name}</span>
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums',
                  isActive
                    ? 'bg-primary-foreground/18 text-primary-foreground'
                    : 'bg-card text-foreground',
                )}
              >
                {series.unit_raw}
              </span>
              <span
                className={cn(
                  'max-w-[110px] truncate text-[11px]',
                  isActive ? 'text-primary-foreground/80' : 'opacity-80',
                )}
              >
                {series.source_device_label || series.source_device}
              </span>
            </button>
          );
        })}
      </div>

      {/* Main SVG chart */}
      {activeSeries && geometry && (
        <div className="mt-4">
          <div
            ref={chartBoxRef}
            className="overflow-hidden rounded-[20px] border border-border/90 bg-surface-subtle/45 p-3 sm:p-4"
          >
            {/* Clean HTML header strip above SVG: clickable coral medication plan milestones + soft sage reference range badge (zero overlap on mobile or desktop!) */}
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

              {activeSeries.ref_range_raw && (
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-accent-sage-border bg-accent-sage-soft/90 px-2.5 py-1 text-[11px] font-medium text-accent-sage-fg tabular-nums">
                  <span className="h-2 w-2 rounded-full bg-accent-sage/65" />
                  <span className="whitespace-nowrap">
                    参考区间 {activeSeries.ref_range_raw} {activeSeries.unit_raw}
                  </span>
                </span>
              )}
            </div>

            <svg
              viewBox={`0 0 ${layout.viewW} ${layout.viewH}`}
              className="h-auto w-full select-none"
              role="img"
              aria-label={`${activeSeries.metric_name}（${activeSeries.unit_raw}）历史趋势与用药时间轴`}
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
                    {tick.val >= 100 ? tick.val.toFixed(0) : tick.val.toFixed(1)}
                  </text>
                </g>
              ))}

              {/* Unit label at top-left of Y axis (left-aligned x=4 to avoid left-edge clipping on 390px mobile) */}
              <text
                x={4}
                y={12}
                textAnchor="start"
                fill="var(--muted-foreground)"
                fontSize={layout.fontSize}
                fontWeight="500"
              >
                {activeSeries.unit_raw}
              </text>

              {/* Soft sage reference range band */}
              {geometry.refBand && (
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

              {/* Warm coral medication plan start / stop vertical dashed guidelines + top diamond anchor */}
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

              {/* Soft Lavender Area Fill + Smooth Monotone Trend Stroke */}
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

              {/* Data points */}
              {geometry.plottedPoints.map((pt) => {
                const abnormal = isAbnormalFlag(pt.point.abnormal_flag);
                const isSelected =
                  selection?.kind === 'point' &&
                  selection.point.observation_id === pt.point.observation_id;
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
                    {/* Generous invisible touch target for Android mobile H5 */}
                    <circle cx={pt.x} cy={pt.y} r={16} fill="transparent" />
                  </g>
                );
              })}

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
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-accent-lavender bg-card" />
              <span>常规读数</span>
            </span>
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

          {/* Interactive Point / Marker Inspector */}
          {selection && (
            <InnerCard className="mt-3.5 border-border/80 bg-surface-subtle/55 p-4 shadow-none dark:bg-surface-subtle/60">
              {selection.kind === 'point' ? (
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
                          label={abnormalFlagLabel(selection.point.abnormal_flag)}
                        />
                      ) : selection.point.abnormal_flag === 'normal' ? (
                        <StatusPill
                          tone="sage"
                          icon={CheckCircle2}
                          label={abnormalFlagLabel(selection.point.abnormal_flag)}
                        />
                      ) : (
                        <StatusPill
                          tone="no_data"
                          icon={MinusCircle}
                          label={abnormalFlagLabel(selection.point.abnormal_flag)}
                        />
                      )}
                      <span className="rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] text-muted-foreground">
                        {contextTagLabel(selection.point.context_tag)}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      采样时间：{formatDateTime(selection.point.sampled_at)} (
                      {selection.point.sampled_tz}) · 设备：
                      {activeSeries.source_device_label || activeSeries.source_device}
                      {activeSeries.ref_range_raw
                        ? ` · 参考范围 ${activeSeries.ref_range_raw}`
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
                            <span className="font-medium">{m.medication_name}</span>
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
                      {selection.marker.notes ? ` · ${selection.marker.notes}` : ''}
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
