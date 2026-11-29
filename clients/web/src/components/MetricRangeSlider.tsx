import {
  AlertCircle,
  AlertTriangle,
  ArrowDownCircle,
  Check,
  CheckCircle2,
  Edit3,
  History,
  MinusCircle,
  RotateCcw,
} from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { StatusPill, type PillTone } from '@/components/ui';
import {
  clampMetricValue,
  classifyValue,
  formatMetricValue,
  roundMetricValue,
  type MetricClassification,
  type MetricPreset,
} from '@/lib/metricPresets';
import { cn } from '@/lib/utils';

export interface MetricRangeSliderProps {
  preset: MetricPreset;
  value: number;
  onChange: (nextValue: number, classification: MetricClassification) => void;
  previousValue?: number | null;
  previousLabel?: string | null;
  disabled?: boolean;
  className?: string;
}

function toPercent(val: number, min: number, max: number): number {
  if (max <= min) return 0;
  return Math.min(100, Math.max(0, ((val - min) / (max - min)) * 100));
}

function formatDeltaLabel(delta: number, decimals: number): string {
  const sign = delta > 0 ? '+' : '';
  const body =
    decimals > 0 ? delta.toFixed(decimals) : String(Math.round(delta));
  return `${sign}${body}`;
}

export function MetricRangeSlider({
  preset,
  value,
  onChange,
  previousValue,
  previousLabel,
  disabled = false,
  className,
}: MetricRangeSliderProps) {
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Close inline manual input cleanly when switching metric preset
  useEffect(() => {
    setEditing(false);
  }, [preset.id]);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const classification = useMemo(
    () => classifyValue(preset, value),
    [preset, value],
  );

  const hasPrevious =
    previousValue !== null &&
    previousValue !== undefined &&
    Number.isFinite(previousValue);

  const isAtPrevious =
    hasPrevious && Math.abs(value - previousValue) < preset.step / 4;

  const isOutsideSliderBounds = value < preset.min || value > preset.max;
  const sliderValue = clampMetricValue(preset, value);

  const bandPercents = useMemo(() => {
    const lowEnd = toPercent(preset.normalLow, preset.min, preset.max);
    const normalEnd = toPercent(preset.normalHigh, preset.min, preset.max);
    const elevatedEnd = toPercent(preset.elevatedHigh, preset.min, preset.max);
    return {
      lowWidth: lowEnd,
      normalWidth: Math.max(0, normalEnd - lowEnd),
      elevatedWidth: Math.max(0, elevatedEnd - normalEnd),
      highWidth: Math.max(0, 100 - elevatedEnd),
    };
  }, [preset]);

  const previousPercent = useMemo(() => {
    if (!hasPrevious) return null;
    if (previousValue < preset.min || previousValue > preset.max) return null;
    return toPercent(previousValue, preset.min, preset.max);
  }, [hasPrevious, previousValue, preset.min, preset.max]);

  const pillConfig = useMemo<{
    tone: PillTone;
    icon: typeof CheckCircle2;
  }>(() => {
    if (!preset.hasClinicalRefRange) {
      return { tone: 'neutral', icon: MinusCircle };
    }
    switch (classification.zoneTone) {
      case 'low':
        return { tone: 'lavender', icon: ArrowDownCircle };
      case 'normal':
        return { tone: 'sage', icon: CheckCircle2 };
      case 'elevated':
        return { tone: 'warning', icon: AlertTriangle };
      case 'high':
      default:
        return { tone: 'abnormal', icon: AlertCircle };
    }
  }, [preset.hasClinicalRefRange, classification.zoneTone]);

  function emitValue(nextRaw: number) {
    const rounded = roundMetricValue(preset, nextRaw);
    onChange(rounded, classifyValue(preset, rounded));
  }

  function handleSliderChange(e: ChangeEvent<HTMLInputElement>) {
    const parsed = Number(e.target.value);
    if (!Number.isFinite(parsed)) return;
    emitValue(parsed);
  }

  function handleNudge(delta: number) {
    if (disabled) return;
    const next = clampMetricValue(preset, value + delta);
    emitValue(next);
  }

  function startInlineEdit() {
    if (disabled) return;
    setDraftText(formatMetricValue(preset, value));
    setEditing(true);
  }

  function commitInlineEdit() {
    const trimmed = draftText.trim();
    const parsed = Number(trimmed);
    if (trimmed !== '' && Number.isFinite(parsed) && parsed > 0) {
      emitValue(parsed);
    }
    setEditing(false);
  }

  function handleDraftKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitInlineEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditing(false);
    }
  }

  return (
    <div
      className={cn(
        'surface-inner rounded-2xl border border-border bg-card p-4 sm:p-5',
        className,
      )}
    >
      {/* Top Row: Previous-value smart seed badge + Live status pill */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {hasPrevious ? (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-lavender-border bg-accent-lavender-soft px-2.5 py-0.5 text-[11px] font-medium text-accent-lavender-fg tabular-nums">
                <History className="h-3 w-3 shrink-0 stroke-[1.75]" aria-hidden="true" />
                <span>
                  {isAtPrevious ? '沿用上次' : '上次记录'}：
                  {formatMetricValue(preset, previousValue)} {preset.unit_raw}
                  {previousLabel ? ` · ${previousLabel}` : ''}
                </span>
              </span>
              {!isAtPrevious && !disabled && (
                <button
                  type="button"
                  onClick={() => emitValue(previousValue)}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <RotateCcw className="h-3 w-3 shrink-0 stroke-[1.75]" aria-hidden="true" />
                  <span>恢复上次值</span>
                </button>
              )}
            </>
          ) : (
            <span className="text-[11px] text-muted-foreground">
              滑动刻度或轻点数字精确输入
            </span>
          )}
        </div>

        <StatusPill
          tone={pillConfig.tone}
          icon={pillConfig.icon}
          label={classification.zoneLabel}
        />
      </div>

      {/* Hero Readout (tap to type exact value inline) */}
      <div className="mt-4 flex flex-col items-center justify-center">
        {editing ? (
          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              type="number"
              inputMode="decimal"
              step={preset.step}
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              onBlur={commitInlineEdit}
              onKeyDown={handleDraftKeyDown}
              aria-label={`输入${preset.metric_name}精确数值（${preset.unit_raw}）`}
              className="w-36 rounded-2xl border border-accent-lavender bg-surface-subtle px-3 py-1.5 text-center text-3xl font-light tracking-[-0.03em] text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-accent-lavender/30 sm:w-44 sm:text-4xl"
            />
            <span className="text-sm font-medium text-muted-foreground">
              {preset.unit_raw}
            </span>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={commitInlineEdit}
              aria-label="确认数值"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary-hover"
            >
              <Check className="h-4 w-4 stroke-[2]" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={disabled}
            onClick={startInlineEdit}
            aria-label={`当前${preset.metric_name}为 ${formatMetricValue(preset, value)} ${preset.unit_raw}，点击精确输入`}
            className="group inline-flex items-baseline gap-2 rounded-2xl px-4 py-1.5 transition-colors hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed"
          >
            <span className="text-5xl leading-none font-light tracking-[-0.04em] text-foreground tabular-nums sm:text-[54px]">
              {formatMetricValue(preset, value)}
            </span>
            <span className="text-base font-normal text-muted-foreground">
              {preset.unit_raw}
            </span>
            {!disabled && (
              <Edit3
                className="ml-0.5 h-3.5 w-3.5 self-center text-muted-foreground/60 transition-colors group-hover:text-foreground"
                aria-hidden="true"
              />
            )}
          </button>
        )}

        {isOutsideSliderBounds && (
          <p className="mt-1 text-[11px] text-warning tabular-nums">
            当前精确值超出常规滑杆刻度（{preset.min}–{preset.max} {preset.unit_raw}），保存时将完整保留精确原值。
          </p>
        )}
      </div>

      {/* Color-Zoned Track + Overlaid Tactile Range Slider */}
      <div className="mt-5 px-1">
        <div className="relative flex h-9 items-center">
          {/* Soft color-zoned rounded bar */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-1/2 flex h-3 -translate-y-1/2 overflow-hidden rounded-full border border-border/70 bg-surface-subtle"
          >
            {preset.hasClinicalRefRange ? (
              <>
                <div
                  style={{ width: `${bandPercents.lowWidth}%` }}
                  className="h-full bg-[#C7C2F2] dark:bg-[#8C82D6]/55"
                />
                <div
                  style={{ width: `${bandPercents.normalWidth}%` }}
                  className="h-full bg-[#9CDAC0] dark:bg-[#3B9B73]/60"
                />
                <div
                  style={{ width: `${bandPercents.elevatedWidth}%` }}
                  className="h-full bg-[#F6C098] dark:bg-[#EE8A5B]/60"
                />
                <div
                  style={{ width: `${bandPercents.highWidth}%` }}
                  className="h-full bg-[#E89BA7] dark:bg-[#C94A5A]/65"
                />
              </>
            ) : (
              <div className="h-full w-full bg-gradient-to-r from-[#E4E1F7] via-[#D8D3F4] to-[#E6DCF5] dark:from-[#8C82D6]/30 dark:via-[#A89EF0]/40 dark:to-[#8C82D6]/30" />
            )}
          </div>

          {/* Subtle previous-value reference marker on track */}
          {previousPercent !== null && (
            <span
              aria-hidden="true"
              style={{ left: `${previousPercent}%` }}
              className="pointer-events-none absolute top-1/2 h-5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground/40"
            />
          )}

          {/* Native accessible range slider styled via .warm-range-slider */}
          <input
            type="range"
            min={preset.min}
            max={preset.max}
            step={preset.step}
            value={sliderValue}
            disabled={disabled}
            onChange={handleSliderChange}
            aria-label={`${preset.metric_name}数值滑杆（${preset.unit_raw}）`}
            className="warm-range-slider relative z-10"
          />
        </div>

        {/* Clean Threshold Ticks Underneath */}
        <div className="relative mt-1 h-4 text-[10px] text-muted-foreground tabular-nums">
          <span className="absolute left-0">{preset.min}</span>
          {preset.ticks.map((tick) => {
            const pct = toPercent(tick, preset.min, preset.max);
            const clampedPct = Math.min(90, Math.max(12, pct));
            return (
              <span
                key={tick}
                style={{ left: `${clampedPct}%` }}
                className="absolute -translate-x-1/2 font-medium text-foreground/75"
              >
                {preset.decimals > 0 ? tick.toFixed(preset.decimals) : tick}
              </span>
            );
          })}
          <span className="absolute right-0">{preset.max}</span>
        </div>

        {/* Quiet reference-band legend */}
        {preset.hasClinicalRefRange && preset.ref_range_raw && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <span className="h-2 w-2 rounded-full bg-[#9CDAC0] dark:bg-[#58BE93]" />
              <span>
                参考范围：{preset.ref_range_raw} {preset.unit_raw}
              </span>
            </span>
            <span className="text-[11px]">
              {preset.device_label}
            </span>
          </div>
        )}
      </div>

      {/* Quick-Nudge Fine-Tuning Pill Buttons */}
      <div className="mt-4 grid grid-cols-4 gap-2">
        {preset.quickDeltas.map((delta) => {
          const isPositive = delta > 0;
          return (
            <button
              key={delta}
              type="button"
              disabled={disabled}
              onClick={() => handleNudge(delta)}
              className={cn(
                'min-h-[40px] rounded-full border border-border bg-surface-subtle px-2 py-1.5 text-xs font-medium text-foreground tabular-nums transition-all hover:bg-muted active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50',
                isPositive && 'hover:border-accent-coral-border hover:bg-accent-coral-soft/60',
                !isPositive && 'hover:border-accent-lavender-border hover:bg-accent-lavender-soft/60',
              )}
            >
              {formatDeltaLabel(delta, preset.decimals)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
