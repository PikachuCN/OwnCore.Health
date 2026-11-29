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
import { useEffect, useMemo, useState } from 'react';
import { Card, EmptyState, SectionHeader, StatusPill } from '@/components/ui';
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

const VIEW_W = 720;
const VIEW_H = 296;
const PAD_LEFT = 54;
const PAD_RIGHT = 24;
const PAD_TOP = 38;
const PLOT_BOTTOM = 216;
const ADHERENCE_Y = 248;
const AXIS_Y = 276;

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

export function TrendMedChart({
  seriesList,
  medicationMarkers,
  compact = false,
}: {
  seriesList: MetricSeries[];
  medicationMarkers: MedicationMarker[];
  compact?: boolean;
}) {
  const [activeKey, setActiveKey] = useState<string>('');
  const [selection, setSelection] = useState<Selection | null>(null);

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

    const plotW = VIEW_W - PAD_LEFT - PAD_RIGHT;
    const plotH = PLOT_BOTTOM - PAD_TOP;

    const xOf = (ts: number) =>
      PAD_LEFT + ((ts - minTs) / (maxTs - minTs)) * plotW;
    const yOf = (val: number) =>
      PLOT_BOTTOM - ((val - minVal) / (maxVal - minVal)) * plotH;

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const val = minVal + (maxVal - minVal) * t;
      return { val, y: yOf(val) };
    });

    const xTickCount = 4;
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

    const linePath = plottedPoints
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');

    const areaPath =
      plottedPoints.length > 1
        ? `${linePath} L ${plottedPoints[plottedPoints.length - 1]!.x.toFixed(1)} ${PLOT_BOTTOM} L ${plottedPoints[0]!.x.toFixed(1)} ${PLOT_BOTTOM} Z`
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
            yTop: Math.max(PAD_TOP, yOf(refRange.high)),
            yBottom: Math.min(PLOT_BOTTOM, yOf(refRange.low)),
          }
        : null,
    };
  }, [numericPoints, alignedMarkers, refRange]);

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
      <Card className="p-5">
        <SectionHeader
          title="指标趋势与用药影响曲线"
          subtitle="不同单位与测量设备严格分轨呈现，绝不混轴绘图。"
        />
        <EmptyState
          className="mt-4"
          icon={Activity}
          title="暂无可绘制的指标曲线"
          description="当前档案尚未录入结构化体征或检验数值。您可以通过「记数值」录入血糖、尿酸、血压或心率后自动生成趋势曲线。"
        />
      </Card>
    );
  }

  return (
    <Card className={cn('p-4 sm:p-5', compact && 'p-4')}>
      <SectionHeader
        title="指标趋势与用药影响曲线"
        subtitle="按「指标 + 原始单位 + 测量设备」严格分轨切换，叠加用药起停与实际服药打卡时间轴。"
        action={
          activeSeries && (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-subtle px-2.5 py-1 text-[11px] font-medium text-muted-foreground tabular-nums">
              <span>{bodyRegionLabel(activeSeries.body_region)}</span>
              <span>·</span>
              <span>{activeSeries.points.length} 条读数</span>
            </span>
          )
        }
      />

      {/* Server-separated series selector pills — NEVER mix units or devices */}
      <div
        className="mt-3.5 flex flex-wrap gap-1.5"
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
                'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors',
                isActive
                  ? 'border-primary/40 bg-accent font-semibold text-accent-foreground'
                  : 'border-border bg-surface-subtle/60 text-muted-foreground hover:bg-surface-subtle hover:text-foreground',
              )}
            >
              <span>{series.metric_name}</span>
              <span className="rounded bg-card/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums">
                {series.unit_raw}
              </span>
              <span className="text-[11px] opacity-80">
                {series.source_device_label || series.source_device}
              </span>
            </button>
          );
        })}
      </div>

      {/* Main SVG chart */}
      {activeSeries && geometry && (
        <div className="mt-4">
          <div className="overflow-hidden rounded-xl border border-border bg-surface-subtle/35 p-2 sm:p-3">
            <svg
              viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
              className="h-auto w-full select-none"
              role="img"
              aria-label={`${activeSeries.metric_name}（${activeSeries.unit_raw}）历史趋势与用药时间轴`}
            >
              <defs>
                <linearGradient id="owncoreAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {/* Horizontal gridlines + Y labels */}
              {geometry.yTicks.map((tick, idx) => (
                <g key={idx}>
                  <line
                    x1={PAD_LEFT}
                    y1={tick.y}
                    x2={VIEW_W - PAD_RIGHT}
                    y2={tick.y}
                    stroke="var(--chart-grid)"
                    strokeWidth="1"
                  />
                  <text
                    x={PAD_LEFT - 8}
                    y={tick.y + 3.5}
                    textAnchor="end"
                    fill="var(--muted-foreground)"
                    fontSize="10"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {tick.val >= 100 ? tick.val.toFixed(0) : tick.val.toFixed(1)}
                  </text>
                </g>
              ))}

              {/* Unit label at top-left of Y axis */}
              <text
                x={PAD_LEFT - 8}
                y={18}
                textAnchor="end"
                fill="var(--muted-foreground)"
                fontSize="10"
                fontWeight="500"
              >
                {activeSeries.unit_raw}
              </text>

              {/* Shaded reference range band when cleanly parsed */}
              {geometry.refBand && (
                <g>
                  <rect
                    x={PAD_LEFT}
                    y={geometry.refBand.yTop}
                    width={VIEW_W - PAD_LEFT - PAD_RIGHT}
                    height={Math.max(
                      2,
                      geometry.refBand.yBottom - geometry.refBand.yTop,
                    )}
                    fill="var(--chart-ref-fill)"
                  />
                  <line
                    x1={PAD_LEFT}
                    y1={geometry.refBand.yTop}
                    x2={VIEW_W - PAD_RIGHT}
                    y2={geometry.refBand.yTop}
                    stroke="var(--chart-ref-stroke)"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  <line
                    x1={PAD_LEFT}
                    y1={geometry.refBand.yBottom}
                    x2={VIEW_W - PAD_RIGHT}
                    y2={geometry.refBand.yBottom}
                    stroke="var(--chart-ref-stroke)"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={VIEW_W - PAD_RIGHT - 4}
                    y={geometry.refBand.yTop + 12}
                    textAnchor="end"
                    fill="var(--primary)"
                    fontSize="9.5"
                    opacity="0.85"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    参考区间 {activeSeries.ref_range_raw}
                  </text>
                </g>
              )}

              {/* Medication plan start / stop vertical overlays */}
              {geometry.planEvents.map((ev, idx) => {
                const isStart = ev.marker.event_type === 'plan_started';
                const isSelected =
                  selection?.kind === 'marker' &&
                  selection.marker.id === ev.marker.id;
                const badgeText = `${isStart ? '起用' : '停用'} ${ev.marker.medication_name}${ev.marker.dose_label ? ` ${ev.marker.dose_label}` : ''}`;
                const clippedText =
                  badgeText.length > 18 ? `${badgeText.slice(0, 17)}...` : badgeText;
                const pillW = Math.min(182, clippedText.length * 8.6 + 18);
                const pillX = Math.max(
                  PAD_LEFT,
                  Math.min(VIEW_W - PAD_RIGHT - pillW, ev.x - pillW / 2),
                );
                const pillY = 8 + (idx % 2) * 14;

                return (
                  <g
                    key={ev.marker.id}
                    className="cursor-pointer"
                    onClick={() => setSelection({ kind: 'marker', marker: ev.marker })}
                  >
                    <line
                      x1={ev.x}
                      y1={PAD_TOP - 4}
                      x2={ev.x}
                      y2={PLOT_BOTTOM}
                      stroke={isStart ? 'var(--primary)' : 'var(--muted-foreground)'}
                      strokeWidth={isSelected ? '1.8' : '1.25'}
                      strokeDasharray="4 3"
                      opacity={isSelected ? '1' : '0.75'}
                    />
                    <rect
                      x={pillX}
                      y={pillY}
                      width={pillW}
                      height={18}
                      rx={5}
                      fill={isStart ? 'var(--accent)' : 'var(--nodata-bg)'}
                      stroke={
                        isSelected
                          ? 'var(--primary)'
                          : isStart
                            ? 'var(--accent-border)'
                            : 'var(--border)'
                      }
                      strokeWidth="1"
                    />
                    <text
                      x={pillX + pillW / 2}
                      y={pillY + 12}
                      textAnchor="middle"
                      fill={
                        isStart
                          ? 'var(--accent-foreground)'
                          : 'var(--muted-foreground)'
                      }
                      fontSize="9.5"
                      fontWeight="600"
                    >
                      {clippedText}
                    </text>
                  </g>
                );
              })}

              {/* Area fill + Trend stroke */}
              {geometry.areaPath && (
                <path d={geometry.areaPath} fill="url(#owncoreAreaGrad)" />
              )}
              {geometry.linePath && (
                <path
                  d={geometry.linePath}
                  fill="none"
                  stroke="var(--primary)"
                  strokeWidth="2"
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

                return (
                  <g
                    key={pt.point.observation_id}
                    className="cursor-pointer"
                    onClick={() => setSelection({ kind: 'point', point: pt.point })}
                    onMouseEnter={() =>
                      setSelection({ kind: 'point', point: pt.point })
                    }
                  >
                    {isSelected && (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={10}
                        fill={abnormal ? 'var(--destructive)' : 'var(--primary)'}
                        opacity="0.16"
                      />
                    )}
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isSelected ? 5.5 : 4.2}
                      fill="var(--card)"
                      stroke={abnormal ? 'var(--destructive)' : 'var(--primary)'}
                      strokeWidth={abnormal ? '2.4' : '2'}
                    />
                    {/* Larger invisible touch target for Android mobile H5 */}
                    <circle cx={pt.x} cy={pt.y} r={16} fill="transparent" />
                  </g>
                );
              })}

              {/* Compact medication adherence event track below plot */}
              <line
                x1={PAD_LEFT}
                y1={PLOT_BOTTOM}
                x2={VIEW_W - PAD_RIGHT}
                y2={PLOT_BOTTOM}
                stroke="var(--border)"
                strokeWidth="1"
              />
              <text
                x={PAD_LEFT - 8}
                y={ADHERENCE_Y + 3.5}
                textAnchor="end"
                fill="var(--muted-foreground)"
                fontSize="9.5"
              >
                服药轨
              </text>
              <line
                x1={PAD_LEFT}
                y1={ADHERENCE_Y}
                x2={VIEW_W - PAD_RIGHT}
                y2={ADHERENCE_Y}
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
                    onClick={() => setSelection({ kind: 'marker', marker: ev.marker })}
                  >
                    {isSelected && (
                      <circle
                        cx={ev.x}
                        cy={ADHERENCE_Y}
                        r={9}
                        fill="var(--primary)"
                        opacity="0.15"
                      />
                    )}
                    {type === 'dose_taken' && (
                      <circle
                        cx={ev.x}
                        cy={ADHERENCE_Y}
                        r={4}
                        fill="var(--primary)"
                      />
                    )}
                    {type === 'dose_backfilled' && (
                      <circle
                        cx={ev.x}
                        cy={ADHERENCE_Y}
                        r={4}
                        fill="var(--card)"
                        stroke="var(--primary)"
                        strokeWidth="1.8"
                      />
                    )}
                    {type === 'dose_skipped' && (
                      <rect
                        x={ev.x - 3.6}
                        y={ADHERENCE_Y - 3.6}
                        width={7.2}
                        height={7.2}
                        transform={`rotate(45 ${ev.x} ${ADHERENCE_Y})`}
                        fill="var(--warning-surface)"
                        stroke="var(--warning)"
                        strokeWidth="1.6"
                      />
                    )}
                    {type === 'dose_unknown' && (
                      <circle
                        cx={ev.x}
                        cy={ADHERENCE_Y}
                        r={3.5}
                        fill="var(--nodata-fg)"
                        opacity="0.7"
                      />
                    )}
                    <circle cx={ev.x} cy={ADHERENCE_Y} r={14} fill="transparent" />
                  </g>
                );
              })}

              {/* X-axis dates */}
              {geometry.xTicks.map((tick, idx) => (
                <text
                  key={idx}
                  x={tick.x}
                  y={AXIS_Y}
                  textAnchor={
                    idx === 0
                      ? 'start'
                      : idx === geometry.xTicks.length - 1
                        ? 'end'
                        : 'middle'
                  }
                  fill="var(--muted-foreground)"
                  fontSize="10"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {tick.label}
                </text>
              ))}
            </svg>
          </div>

          {/* Crisp Legend Row */}
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-primary bg-card" />
              <span>常规读数</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-destructive bg-card" />
              <span>报告标注异常</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-3 w-0 border-l border-dashed border-primary" />
              <span>起用/停用用药</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-primary" />
              <span>已用</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full border border-primary bg-card" />
              <span>补记</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rotate-45 border border-warning bg-warning-surface" />
              <span>跳过</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-nodata-fg/70" />
              <span>未知（未打卡）</span>
            </span>
          </div>

          {/* Interactive Point / Marker Inspector */}
          {selection && (
            <div className="mt-3 rounded-xl border border-border bg-surface-subtle/50 p-3.5">
              {selection.kind === 'point' ? (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-lg font-semibold tracking-tight text-foreground tabular-nums">
                        {selection.point.value_raw} {selection.point.unit_raw}
                      </span>
                      {isAbnormalFlag(selection.point.abnormal_flag) ? (
                        <StatusPill
                          tone="abnormal"
                          icon={AlertCircle}
                          label={abnormalFlagLabel(selection.point.abnormal_flag)}
                        />
                      ) : selection.point.abnormal_flag === 'normal' ? (
                        <StatusPill
                          tone="teal"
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
                      <span className="rounded border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground">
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
                    <div className="shrink-0 space-y-1 border-t border-border pt-2 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-4">
                      <p className="text-[11px] font-medium text-muted-foreground">
                        前后 7 日关联用药事件
                      </p>
                      <div className="space-y-1">
                        {nearbyMarkers.map((m) => (
                          <p
                            key={m.id}
                            className="flex items-center gap-1.5 text-[11px] text-foreground tabular-nums"
                          >
                            <Pill className="h-3 w-3 shrink-0 text-primary stroke-[1.75]" />
                            <span className="font-medium">{m.medication_name}</span>
                            <span className="text-muted-foreground">
                              {markerTypeLabel(m.event_type)} ({formatShortDate(m.occurred_at)})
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
                              : 'teal'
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
                        <span className="font-mono text-xs text-muted-foreground tabular-nums">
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
            </div>
          )}

          {/* Mandatory clinical disclaimer */}
          <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 stroke-[1.5]" aria-hidden="true" />
            <span>
              仅展示历史指标与用药时间关联，不同单位/设备分轨呈现，不自动建议调整剂量。
            </span>
          </p>
        </div>
      )}
    </Card>
  );
}
