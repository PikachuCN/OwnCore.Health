import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDownCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit3,
  HeartPulse,
  History,
  Info,
  Loader2,
  Minus,
  RotateCcw,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { MetricRangeSlider } from '@/components/MetricRangeSlider';
import {
  AmbientCard,
  Button,
  INPUT_CLASS,
  InnerCard,
  StatusPill,
  type PillTone,
} from '@/components/ui';
import type { PersonCaptureMemory } from '@/lib/captureMemory';
import {
  formatShortDate,
  toLocalDatetimeInput,
  toRFC3339FromLocalInput,
} from '@/lib/format';
import {
  DEVICE_OPTIONS_BY_CATEGORY,
  buildBpDiastolicPreset,
  buildBpSystolicPreset,
  buildGlucosePreset,
  buildHeartRatePreset,
  buildTemperaturePreset,
  buildUricAcidPreset,
  buildWeightPreset,
  clampMetricValue,
  classifyBloodPressure,
  classifyValue,
  findPresetForSeries,
  formatMetricValue,
  humanDeviceLabel,
  type GlucoseUnit,
  type HomeVitalCategoryId,
  type UricAcidUnit,
} from '@/lib/metricPresets';
import type {
  ContextTag,
  CreateObservationRequest,
  MetricSeries,
  PersonWithGrant,
} from '@/lib/types';
import { cn } from '@/lib/utils';

export type VitalTimePreset = 'now' | 'morning' | 'last_evening' | 'custom';

export interface VitalSubmitRequest {
  category: HomeVitalCategoryId;
  summaryText: string;
  observations: Array<{
    keySuffix?: string;
    payload: CreateObservationRequest;
  }>;
  memoryUpdate:
    | {
        kind: 'single';
        presetId: string;
        category: HomeVitalCategoryId;
        value: number;
        contextTag: ContextTag;
        sourceDevice: string;
        unitRaw: string;
        glucoseUnit?: GlucoseUnit;
        uricAcidUnit?: UricAcidUnit;
      }
    | {
        kind: 'blood_pressure';
        systolic: number;
        diastolic: number;
        heartRate: number;
        includeHeartRate: boolean;
        contextTag: ContextTag;
        sourceDevice: string;
      };
}

export interface VitalRecorderCommonProps {
  person: PersonWithGrant;
  memory: PersonCaptureMemory;
  overviewSeries?: MetricSeries[];
  canWrite: boolean;
  submitting: boolean;
  resetSignal?: number;
  onSubmit: (req: VitalSubmitRequest) => void;
}

const VITAL_TIME_OPTIONS: readonly { id: VitalTimePreset; label: string }[] = [
  { id: 'now', label: '刚刚' },
  { id: 'morning', label: '今早 07:30' },
  { id: 'last_evening', label: '昨晚 20:00' },
  { id: 'custom', label: '自定义时间' },
];

function computeVitalTimeIso(
  preset: VitalTimePreset,
  customLocal: string,
): string {
  const now = new Date();
  if (preset === 'now') return now.toISOString();
  if (preset === 'morning') {
    return new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      7,
      30,
      0,
    ).toISOString();
  }
  if (preset === 'last_evening') {
    return new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 1,
      20,
      0,
      0,
    ).toISOString();
  }
  return toRFC3339FromLocalInput(customLocal);
}

function vitalTimeSummary(
  preset: VitalTimePreset,
  customLocal: string,
): string {
  if (preset === 'now') return '刚刚';
  if (preset === 'morning') return '今早 07:30';
  if (preset === 'last_evening') return '昨晚 20:00';
  if (customLocal) {
    return customLocal.replace('T', ' ').slice(5, 16);
  }
  return '自定义';
}

function getTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  } catch {
    return 'Asia/Shanghai';
  }
}

function toPercent(val: number, min: number, max: number): number {
  if (max <= min) return 0;
  return Math.min(100, Math.max(0, ((val - min) / (max - min)) * 100));
}

function findLatestSeriesPoint(
  seriesList: MetricSeries[] | undefined,
  matcher: (series: MetricSeries) => boolean,
): {
  value: number;
  sampledAt: string;
  contextTag: ContextTag;
  sourceDevice: string;
} | null {
  if (!seriesList || seriesList.length === 0) return null;
  let best: {
    value: number;
    sampledAt: string;
    ts: number;
    contextTag: ContextTag;
    sourceDevice: string;
  } | null = null;

  for (const s of seriesList) {
    if (!matcher(s)) continue;
    for (const pt of s.points) {
      if (pt.value_num === null || !Number.isFinite(pt.value_num)) continue;
      const ts = new Date(pt.sampled_at).getTime();
      const safeTs = Number.isFinite(ts) ? ts : 0;
      if (!best || safeTs >= best.ts) {
        best = {
          value: pt.value_num,
          sampledAt: pt.sampled_at,
          ts: safeTs,
          contextTag: pt.context_tag,
          sourceDevice: s.source_device,
        };
      }
    }
  }

  return best
    ? {
        value: best.value,
        sampledAt: best.sampledAt,
        contextTag: best.contextTag,
        sourceDevice: best.sourceDevice,
      }
    : null;
}

function normalizeUnitKey(unit?: string | null): string {
  return (unit ?? '')
    .trim()
    .toLowerCase()
    .replace(/µ|μ/g, 'u')
    .replace(/°c|℃/g, 'c')
    .replace(/\s+/g, '');
}

/**
 * Returns true when a source_device represents a home self-measurement instrument
 * (never hospital_lab venous draws, which belong in 「拍资料」).
 */
function isHomeDevice(device?: string | null): boolean {
  const code = (device ?? '').trim().toLowerCase();
  return code !== '' && code !== 'hospital_lab';
}

function sanitizeHomeDevice(device: string | undefined | null, fallback: string): string {
  return isHomeDevice(device) ? device!.trim() : fallback;
}

/**
 * Compact 1-Line Inline Time + Friendly Device / Notes Disclosure Row.
 * Keeps vertical height minimal on 390px Android mobile screens while never
 * exposing raw snake_case device codes or UUID developer jargon.
 */
function InlineTimeAndMetaRow({
  category,
  timePreset,
  onTimePresetChange,
  customTime,
  onCustomTimeChange,
  sourceDevice,
  onSourceDeviceChange,
  lockDevice = false,
  notes,
  onNotesChange,
  notesPlaceholder = '例如：静坐 5 分钟后复测',
  disabled,
}: {
  category: HomeVitalCategoryId;
  timePreset: VitalTimePreset;
  onTimePresetChange: (next: VitalTimePreset) => void;
  customTime: string;
  onCustomTimeChange: (next: string) => void;
  sourceDevice: string;
  onSourceDeviceChange: (next: string) => void;
  lockDevice?: boolean;
  notes: string;
  onNotesChange: (next: string) => void;
  notesPlaceholder?: string;
  disabled?: boolean;
}) {
  const [timeOpen, setTimeOpen] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const [customDeviceMode, setCustomDeviceMode] = useState(false);

  const deviceOptions = DEVICE_OPTIONS_BY_CATEGORY[category];
  const defaultCode = deviceOptions[0]?.code ?? 'manual';
  const trimmedDevice = sourceDevice.trim();
  const isPresetDevice = deviceOptions.some((opt) => opt.code === trimmedDevice);
  const isInternalSnakeCode =
    isPresetDevice ||
    trimmedDevice === '' ||
    trimmedDevice === 'hospital_lab' ||
    trimmedDevice === 'manual' ||
    /^[a-z]+_[a-z0-9_]+$/.test(trimmedDevice);
  const customInputValue = isInternalSnakeCode ? '' : sourceDevice;
  const displayDeviceLabel = humanDeviceLabel(trimmedDevice || defaultCode);

  return (
    <div className="space-y-2.5">
      {/* Compact 1-line inline trigger chips */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setTimeOpen((v) => !v);
            if (!timeOpen) setMetaOpen(false);
          }}
          className={cn(
            'inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium tabular-nums transition-colors',
            timeOpen || timePreset !== 'now'
              ? 'border-accent-lavender-border bg-accent-lavender-soft/80 text-accent-lavender-fg'
              : 'border-white/80 bg-card/90 text-foreground hover:bg-card dark:border-border dark:bg-card/85',
          )}
        >
          <Clock className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" aria-hidden="true" />
          <span>时间：{vitalTimeSummary(timePreset, customTime)}</span>
          {timeOpen ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" />
          )}
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setMetaOpen((v) => !v);
            if (!metaOpen) setTimeOpen(false);
          }}
          className={cn(
            'inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
            metaOpen || notes.trim()
              ? 'border-accent-coral-border bg-accent-coral-soft/80 text-accent-coral-fg'
              : 'border-white/80 bg-card/90 text-muted-foreground hover:bg-card hover:text-foreground dark:border-border dark:bg-card/85',
          )}
        >
          <SlidersHorizontal
            className="h-3.5 w-3.5 shrink-0 stroke-[1.6]"
            aria-hidden="true"
          />
          <span className="max-w-[150px] truncate">
            {displayDeviceLabel}
            {notes.trim() ? ' · 已备注' : ''}
          </span>
          {metaOpen ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" />
          )}
        </button>
      </div>

      {/* Expandable Inline Time Pills */}
      {timeOpen && (
        <InnerCard className="space-y-2.5 p-3.5">
          <div className="flex flex-wrap gap-1.5">
            {VITAL_TIME_OPTIONS.map((opt) => {
              const active = timePreset === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    onTimePresetChange(opt.id);
                    if (opt.id !== 'custom') setTimeOpen(false);
                  }}
                  className={cn(
                    'min-h-[34px] rounded-full border px-3.5 py-1 text-xs font-medium whitespace-nowrap tabular-nums transition-colors',
                    active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {timePreset === 'custom' && (
            <div className="sm:max-w-xs">
              <input
                type="datetime-local"
                aria-label="自定义测量时间"
                value={customTime}
                onChange={(e) => onCustomTimeChange(e.target.value)}
                className={cn(INPUT_CLASS, 'py-2 text-xs tabular-nums')}
              />
            </div>
          )}
        </InnerCard>
      )}

      {/* Expandable Friendly Device Selector + Optional Notes */}
      {metaOpen && (
        <InnerCard className="space-y-3 p-3.5">
          {!lockDevice && (
            <div className="space-y-1.5">
              <span className="block text-[11px] font-medium text-muted-foreground">
                测量设备（同设备与同单位自动分轨）
              </span>
              <div className="flex flex-wrap gap-1.5">
                {deviceOptions.map((opt) => {
                  const active = !customDeviceMode && sourceDevice === opt.code;
                  return (
                    <button
                      key={opt.code}
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        setCustomDeviceMode(false);
                        onSourceDeviceChange(opt.code);
                      }}
                      className={cn(
                        'min-h-[32px] rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setCustomDeviceMode((v) => !v)}
                  className={cn(
                    'min-h-[32px] rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                    customDeviceMode || !isInternalSnakeCode
                      ? 'border-accent-lavender bg-accent-lavender-soft text-accent-lavender-fg'
                      : 'border-border bg-surface-subtle text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  自定义设备
                </button>
              </div>
              {(customDeviceMode || !isInternalSnakeCode) && (
                <input
                  type="text"
                  aria-label="自定义测量设备名称"
                  value={customInputValue}
                  onChange={(e) => onSourceDeviceChange(e.target.value)}
                  placeholder="输入家用仪器品牌或型号，如 欧姆龙上臂血压计"
                  className={cn(INPUT_CLASS, 'mt-1.5 py-2 text-xs')}
                />
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-muted-foreground">
              补充备注（可选）
            </span>
            <input
              type="text"
              aria-label="测量补充备注"
              value={notes}
              onChange={(e) => onNotesChange(e.target.value)}
              placeholder={notesPlaceholder}
              className={cn(INPUT_CLASS, 'py-2 text-xs')}
            />
          </div>
        </InnerCard>
      )}
    </div>
  );
}

/**
 * Tap-to-edit compact numeric inline readout used inside specialized controls
 * (BP systolic/diastolic, Pulse, Uric Acid, Weight).
 */
function TapToEditNumber({
  value,
  decimals,
  unit,
  ariaLabel,
  inputMode = 'decimal',
  minValid = 0.01,
  maxValid = 9999,
  onCommit,
  disabled,
  size = 'md',
}: {
  value: number;
  decimals: number;
  unit?: string;
  ariaLabel: string;
  inputMode?: 'numeric' | 'decimal';
  minValid?: number;
  maxValid?: number;
  onCommit: (next: number) => void;
  disabled?: boolean;
  size?: 'sm' | 'md' | 'hero';
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const formatted = decimals > 0 ? value.toFixed(decimals) : String(Math.round(value));

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  function startEdit() {
    if (disabled) return;
    setDraft(formatted);
    setEditing(true);
  }

  function commit() {
    const trimmed = draft.trim();
    const parsed = Number(trimmed);
    if (
      trimmed !== '' &&
      Number.isFinite(parsed) &&
      parsed >= minValid &&
      parsed <= maxValid
    ) {
      const rounded = Number(parsed.toFixed(decimals));
      onCommit(rounded);
    }
    setEditing(false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditing(false);
    }
  }

  if (editing) {
    return (
      <div className="inline-flex items-center gap-1.5">
        <input
          ref={inputRef}
          type="number"
          inputMode={inputMode}
          step={decimals > 0 ? Number((1 / 10 ** decimals).toFixed(decimals)) : 1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={handleKeyDown}
          aria-label={ariaLabel}
          className={cn(
            'rounded-2xl border border-accent-lavender bg-surface-subtle text-center font-light tracking-[-0.03em] text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-accent-lavender/30',
            size === 'hero' && 'w-36 px-3 py-1.5 text-3xl sm:w-44 sm:text-4xl',
            size === 'md' && 'w-24 px-2.5 py-1 text-xl',
            size === 'sm' && 'w-20 px-2 py-0.5 text-base',
          )}
        />
        {unit && (
          <span className="text-xs font-medium text-muted-foreground">{unit}</span>
        )}
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={commit}
          aria-label="确认数值"
          className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary-hover"
        >
          <Check className="h-3.5 w-3.5 stroke-[2]" />
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={startEdit}
      aria-label={`${ariaLabel}：当前 ${formatted}${unit ? ` ${unit}` : ''}，点击输入精确数值`}
      className={cn(
        'group inline-flex items-baseline gap-1.5 rounded-2xl transition-colors hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed',
        size === 'hero' && 'px-4 py-1.5',
        size === 'md' && 'px-2.5 py-0.5',
        size === 'sm' && 'px-2 py-0.5',
      )}
    >
      <span
        className={cn(
          'leading-none font-light tracking-[-0.04em] text-foreground tabular-nums',
          size === 'hero' && 'text-5xl sm:text-[54px]',
          size === 'md' && 'text-2xl sm:text-[28px]',
          size === 'sm' && 'text-xl',
        )}
      >
        {formatted}
      </span>
      {unit && (
        <span
          className={cn(
            'font-normal text-muted-foreground',
            size === 'hero' ? 'text-base' : 'text-xs',
          )}
        >
          {unit}
        </span>
      )}
      {!disabled && (
        <Edit3
          className="h-3.5 w-3.5 self-center text-muted-foreground/60 transition-colors group-hover:text-foreground"
          aria-hidden="true"
        />
      )}
    </button>
  );
}

/* ========================================================================= */
/* A) BloodGlucoseRecorder — 时段驱动动态参考区间                              */
/* ========================================================================= */

const GLUCOSE_CONTEXTS: readonly { value: ContextTag; label: string }[] = [
  { value: 'fasting', label: '空腹' },
  { value: 'postprandial', label: '餐后' },
  { value: 'bedtime', label: '睡前' },
  { value: 'random', label: '随机' },
  { value: 'unknown', label: '未知' },
];

export function BloodGlucoseRecorder({
  person,
  memory,
  overviewSeries,
  canWrite,
  submitting,
  resetSignal = 0,
  onSubmit,
}: VitalRecorderCommonProps) {
  const initialUnit: GlucoseUnit = memory.lastGlucoseUnit ?? 'mmol/L';
  const [unit, setUnit] = useState<GlucoseUnit>(initialUnit);

  function resolveSeed(targetUnit: GlucoseUnit) {
    const presetKey =
      targetUnit === 'mg/dL' ? 'glucose_cgm' : 'glucose_fingerstick';
    const defaultDevice =
      targetUnit === 'mg/dL' ? 'cgm_sensor' : 'fingerstick_meter';
    const mem = memory.lastMetrics[presetKey];
    if (mem && Number.isFinite(mem.value)) {
      return {
        value: mem.value,
        previousValue: mem.value,
        previousLabel: mem.savedAt ? formatShortDate(mem.savedAt) : '上次录入',
        contextTag: mem.contextTag ?? (targetUnit === 'mg/dL' ? 'postprandial' : 'fasting'),
        sourceDevice: sanitizeHomeDevice(mem.sourceDevice, defaultDevice),
        fromMem: true,
      };
    }

    const latest = findLatestSeriesPoint(
      overviewSeries,
      (s) =>
        s.metric_code === 'glucose' &&
        isHomeDevice(s.source_device) &&
        normalizeUnitKey(s.unit_raw) === normalizeUnitKey(targetUnit),
    );
    if (latest) {
      return {
        value: latest.value,
        previousValue: latest.value,
        previousLabel: formatShortDate(latest.sampledAt),
        contextTag:
          latest.contextTag || (targetUnit === 'mg/dL' ? 'postprandial' : 'fasting'),
        sourceDevice: sanitizeHomeDevice(latest.sourceDevice, defaultDevice),
        fromMem: false,
      };
    }

    return {
      value: targetUnit === 'mg/dL' ? 112 : 5.6,
      previousValue: null,
      previousLabel: null,
      contextTag: (targetUnit === 'mg/dL' ? 'postprandial' : 'fasting') as ContextTag,
      sourceDevice: defaultDevice,
      fromMem: false,
    };
  }

  const initialSeed = useMemo(
    () => resolveSeed(initialUnit),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [person.id],
  );

  const [contextTag, setContextTag] = useState<ContextTag>(initialSeed.contextTag);
  const [value, setValue] = useState<number>(initialSeed.value);
  const [sourceDevice, setSourceDevice] = useState<string>(initialSeed.sourceDevice);
  const [timePreset, setTimePreset] = useState<VitalTimePreset>('now');
  const [customTime, setCustomTime] = useState<string>(() => toLocalDatetimeInput());
  const [notes, setNotes] = useState('');
  const touchedRef = useRef(false);

  useEffect(() => {
    if (resetSignal === 0) return;
    setNotes('');
    setTimePreset('now');
    touchedRef.current = false;
  }, [resetSignal]);

  // Hydrate from server overview if no local memory existed when mounted
  useEffect(() => {
    if (touchedRef.current) return;
    const presetKey = unit === 'mg/dL' ? 'glucose_cgm' : 'glucose_fingerstick';
    if (memory.lastMetrics[presetKey]) return;
    const latest = findLatestSeriesPoint(
      overviewSeries,
      (s) =>
        s.metric_code === 'glucose' &&
        isHomeDevice(s.source_device) &&
        normalizeUnitKey(s.unit_raw) === normalizeUnitKey(unit),
    );
    if (!latest) return;
    setValue(latest.value);
    setContextTag(latest.contextTag || (unit === 'mg/dL' ? 'postprandial' : 'fasting'));
    setSourceDevice(
      sanitizeHomeDevice(
        latest.sourceDevice,
        unit === 'mg/dL' ? 'cgm_sensor' : 'fingerstick_meter',
      ),
    );
  }, [overviewSeries, memory.lastMetrics, unit]);

  const activePreset = useMemo(
    () => buildGlucosePreset(unit, contextTag, sourceDevice),
    [unit, contextTag, sourceDevice],
  );

  const currentSeed = useMemo(
    () => resolveSeed(unit),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [unit, memory, overviewSeries],
  );

  function handleUnitSwitch(nextUnit: GlucoseUnit) {
    if (nextUnit === unit) return;
    setUnit(nextUnit);
    touchedRef.current = false;
    const seed = resolveSeed(nextUnit);
    // Strict unit-device separation: mg/dL auto-switches to cgm_sensor, mmol/L to fingerstick_meter
    setSourceDevice(nextUnit === 'mg/dL' ? 'cgm_sensor' : 'fingerstick_meter');
    setValue(seed.value);
    if (!seed.fromMem && seed.previousValue === null) {
      // Keep user's selected contextTag if no prior value for target unit
      setValue(buildGlucosePreset(nextUnit, contextTag).defaultValue);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    const sampledAt = computeVitalTimeIso(timePreset, customTime);
    const formatted = formatMetricValue(activePreset, value);
    const cls = classifyValue(activePreset, value);
    const ctxLabel =
      GLUCOSE_CONTEXTS.find((c) => c.value === contextTag)?.label ?? '血糖';

    onSubmit({
      category: 'glucose',
      summaryText: `${ctxLabel}血糖 ${formatted} ${activePreset.unit_raw}`,
      observations: [
        {
          payload: {
            category: activePreset.category,
            metric_code: activePreset.metric_code,
            metric_name: activePreset.metric_name,
            body_region: activePreset.body_region,
            value_raw: formatted,
            value_num: value,
            unit_raw: activePreset.unit_raw,
            ref_range_raw: activePreset.ref_range_raw,
            abnormal_flag: cls.abnormal_flag,
            sampled_at: sampledAt,
            sampled_tz: getTimezone(),
            source_device: sourceDevice.trim() || activePreset.source_device,
            context_tag: contextTag,
            occurred_at: sampledAt,
            notes: notes.trim() || undefined,
          },
        },
      ],
      memoryUpdate: {
        kind: 'single',
        presetId: activePreset.id,
        category: 'glucose',
        value,
        contextTag,
        sourceDevice: sourceDevice.trim() || activePreset.source_device,
        unitRaw: activePreset.unit_raw,
        glucoseUnit: unit,
      },
    });
  }

  const formattedVal = formatMetricValue(activePreset, value);
  const activeContextLabel =
    GLUCOSE_CONTEXTS.find((c) => c.value === contextTag)?.label ?? '未知';

  return (
    <form onSubmit={handleSubmit}>
      <AmbientCard tone="peach" className="space-y-4">
        {/* Header with subtle corner unit toggle mmol/L | mg/dL */}
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div>
            <h2 className="text-base font-semibold tracking-[-0.015em] text-foreground">
              血糖记录
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {humanDeviceLabel(sourceDevice)} · 代谢专区 · 参考区间随测量时段自动切换
            </p>
          </div>

          <div
            role="radiogroup"
            aria-label="血糖单位切换"
            className="inline-flex items-center rounded-full border border-white/80 bg-card/85 p-0.5 text-[11px] dark:border-border dark:bg-card/85"
          >
            {(['mmol/L', 'mg/dL'] as const).map((u) => {
              const active = unit === u;
              return (
                <button
                  key={u}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={!canWrite}
                  onClick={() => handleUnitSwitch(u)}
                  className={cn(
                    'rounded-full px-2.5 py-1 font-mono text-[11px] font-medium transition-all tabular-nums',
                    active
                      ? 'bg-primary text-primary-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {u}
                </button>
              );
            })}
          </div>
        </div>

        {/* 1. 测量时段 FIRST — directly drives the clinical reference range below! */}
        <InnerCard className="p-3.5 sm:p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              先选测量时段
            </span>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
              <span className="h-2 w-2 rounded-full bg-[#9CDAC0] dark:bg-[#58BE93]" />
              <span>
                {activeContextLabel}参考：{activePreset.ref_range_raw}{' '}
                {activePreset.unit_raw}
              </span>
            </span>
          </div>
          <div
            className="flex flex-wrap gap-1.5"
            role="radiogroup"
            aria-label="选择血糖测量时段"
          >
            {GLUCOSE_CONTEXTS.map((opt) => {
              const active = contextTag === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={!canWrite}
                  onClick={() => {
                    touchedRef.current = true;
                    setContextTag(opt.value);
                  }}
                  className={cn(
                    'min-h-[34px] rounded-full border px-3.5 py-1 text-xs font-medium whitespace-nowrap transition-all',
                    active
                      ? 'border-primary bg-primary text-primary-foreground shadow-[0_4px_12px_-6px_rgba(35,30,48,0.5)]'
                      : 'border-border bg-surface-subtle text-foreground hover:border-accent-coral-border hover:bg-muted',
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </InnerCard>

        {/* 2. Tactile color-zoned MetricRangeSlider with dynamic preset */}
        <MetricRangeSlider
          key={`${person.id}-${unit}`}
          preset={activePreset}
          value={value}
          onChange={(nextVal) => {
            touchedRef.current = true;
            setValue(nextVal);
          }}
          previousValue={currentSeed.previousValue}
          previousLabel={currentSeed.previousLabel}
          disabled={!canWrite || submitting}
        />

        {/* 3. Compact 1-Line Time + Friendly Device/Notes Row */}
        <InlineTimeAndMetaRow
          category="glucose"
          timePreset={timePreset}
          onTimePresetChange={setTimePreset}
          customTime={customTime}
          onCustomTimeChange={setCustomTime}
          sourceDevice={sourceDevice}
          onSourceDeviceChange={(next) => {
            touchedRef.current = true;
            setSourceDevice(next);
          }}
          notes={notes}
          onNotesChange={setNotes}
          notesPlaceholder="例如：早餐后 2 小时指尖复测"
          disabled={!canWrite || submitting}
        />

        {/* 4. Clean Primary CTA (ZERO developer UUID / idempotency jargon) */}
        <div className="flex justify-end">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            disabled={submitting || !canWrite}
            className="w-full tabular-nums sm:w-auto sm:min-w-[230px]"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在保存血糖...</span>
              </>
            ) : (
              <>
                <Check className="h-4 w-4 stroke-[2]" />
                <span>
                  保存血糖（{formattedVal} {activePreset.unit_raw}）
                </span>
              </>
            )}
          </Button>
        </div>
      </AmbientCard>
    </form>
  );
}

/* ========================================================================= */
/* B) BloodPressureRecorder — 高压 / 低压 + 可选脉搏同卡复合录入                 */
/* ========================================================================= */

const BP_CONTEXTS: readonly { value: ContextTag; label: string }[] = [
  { value: 'resting', label: '静息' },
  { value: 'pre_meal', label: '晨起' },
  { value: 'bedtime', label: '睡前' },
  { value: 'post_exercise', label: '运动后' },
  { value: 'unknown', label: '未知' },
];

function BpAxisControl({
  label,
  sublabel,
  value,
  min,
  max,
  bands,
  ticks,
  onChange,
  disabled,
}: {
  label: string;
  sublabel: string;
  value: number;
  min: number;
  max: number;
  bands: {
    lowEnd: number;
    normalEnd: number;
    highNormalEnd: number;
    stage1End: number;
  };
  ticks: readonly number[];
  onChange: (next: number) => void;
  disabled?: boolean;
}) {
  const lowW = toPercent(bands.lowEnd, min, max);
  const normalW = Math.max(0, toPercent(bands.normalEnd, min, max) - lowW);
  const highNormalW = Math.max(
    0,
    toPercent(bands.highNormalEnd, min, max) - toPercent(bands.normalEnd, min, max),
  );
  const stage1W = Math.max(
    0,
    toPercent(bands.stage1End, min, max) - toPercent(bands.highNormalEnd, min, max),
  );
  const highW = Math.max(0, 100 - toPercent(bands.stage1End, min, max));

  const sliderVal = Math.min(max, Math.max(min, Math.round(value)));

  return (
    <div className="space-y-2.5 rounded-2xl border border-border/80 bg-surface-subtle/50 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
          <span className="whitespace-nowrap text-xs font-semibold text-foreground">
            {label}
          </span>
          <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">
            {sublabel}
          </span>
        </div>
        <TapToEditNumber
          value={value}
          decimals={0}
          unit="mmHg"
          ariaLabel={label}
          inputMode="numeric"
          minValid={30}
          maxValid={260}
          onCommit={onChange}
          disabled={disabled}
          size="md"
        />
      </div>

      {/* Mini color-zoned track + tactile range slider */}
      <div className="px-0.5">
        <div className="relative flex h-9 items-center">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-1/2 flex h-2.5 -translate-y-1/2 overflow-hidden rounded-full border border-border/70 bg-surface-subtle"
          >
            <div
              style={{ width: `${lowW}%` }}
              className="h-full bg-[#C7C2F2] dark:bg-[#8C82D6]/55"
            />
            <div
              style={{ width: `${normalW}%` }}
              className="h-full bg-[#9CDAC0] dark:bg-[#3B9B73]/60"
            />
            <div
              style={{ width: `${highNormalW}%` }}
              className="h-full bg-[#D9E7C4] dark:bg-[#78B584]/55"
            />
            <div
              style={{ width: `${stage1W}%` }}
              className="h-full bg-[#F6C098] dark:bg-[#EE8A5B]/60"
            />
            <div
              style={{ width: `${highW}%` }}
              className="h-full bg-[#E89BA7] dark:bg-[#C94A5A]/65"
            />
          </div>
          <input
            type="range"
            min={min}
            max={max}
            step={1}
            value={sliderVal}
            disabled={disabled}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              if (Number.isFinite(parsed)) onChange(parsed);
            }}
            aria-label={`${label}滑杆（mmHg）`}
            className="warm-range-slider relative z-10"
          />
        </div>

        <div className="relative mt-0.5 h-3.5 text-[10px] text-muted-foreground tabular-nums">
          <span className="absolute left-0">{min}</span>
          {ticks.map((t) => {
            const pct = Math.min(88, Math.max(12, toPercent(t, min, max)));
            return (
              <span
                key={t}
                style={{ left: `${pct}%` }}
                className="absolute -translate-x-1/2 font-medium text-foreground/75"
              >
                {t}
              </span>
            );
          })}
          <span className="absolute right-0">{max}</span>
        </div>
      </div>

      {/* ±5 / ±1 stepper pills */}
      <div className="grid grid-cols-4 gap-1.5">
        {([-5, -1, 1, 5] as const).map((delta) => (
          <button
            key={delta}
            type="button"
            disabled={disabled}
            onClick={() => onChange(Math.min(max, Math.max(min, value + delta)))}
            className={cn(
              'min-h-[36px] rounded-full border border-border bg-card px-2 py-1 text-xs font-medium text-foreground tabular-nums transition-all hover:bg-muted active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50',
              delta > 0 && 'hover:border-accent-coral-border hover:bg-accent-coral-soft/60',
              delta < 0 && 'hover:border-accent-lavender-border hover:bg-accent-lavender-soft/60',
            )}
          >
            {delta > 0 ? `+${delta}` : delta}
          </button>
        ))}
      </div>
    </div>
  );
}

export function BloodPressureRecorder({
  person,
  memory,
  overviewSeries,
  canWrite,
  submitting,
  resetSignal = 0,
  onSubmit,
}: VitalRecorderCommonProps) {
  function resolveBpSeed() {
    if (memory.lastBloodPressure) {
      const bp = memory.lastBloodPressure;
      return {
        systolic: bp.systolic,
        diastolic: Math.min(bp.diastolic, bp.systolic - 10),
        heartRate: bp.heartRate,
        includeHeartRate: bp.includeHeartRate,
        contextTag: bp.contextTag ?? 'resting',
        sourceDevice: sanitizeHomeDevice(bp.sourceDevice, 'home_bp_cuff'),
        previousLabel: bp.savedAt ? formatShortDate(bp.savedAt) : '上次录入',
        hasPrevious: true,
      };
    }

    const latestSys = findLatestSeriesPoint(
      overviewSeries,
      (s) => s.metric_code === 'systolic_bp' && isHomeDevice(s.source_device),
    );
    const latestDia = findLatestSeriesPoint(
      overviewSeries,
      (s) => s.metric_code === 'diastolic_bp' && isHomeDevice(s.source_device),
    );
    const latestHr = findLatestSeriesPoint(
      overviewSeries,
      (s) => s.metric_code === 'heart_rate' && isHomeDevice(s.source_device),
    );

    if (latestSys || latestDia) {
      const sysVal = Math.round(latestSys?.value ?? 122);
      const diaVal = Math.min(Math.round(latestDia?.value ?? 78), sysVal - 10);
      return {
        systolic: sysVal,
        diastolic: diaVal,
        heartRate: Math.round(latestHr?.value ?? 72),
        includeHeartRate: Boolean(latestHr),
        contextTag: latestSys?.contextTag ?? latestDia?.contextTag ?? 'resting',
        sourceDevice: sanitizeHomeDevice(
          latestSys?.sourceDevice ?? latestDia?.sourceDevice,
          'home_bp_cuff',
        ),
        previousLabel: formatShortDate(
          latestSys?.sampledAt ?? latestDia?.sampledAt ?? '',
        ),
        hasPrevious: true,
      };
    }

    return {
      systolic: 122,
      diastolic: 78,
      heartRate: 72,
      includeHeartRate: false,
      contextTag: 'resting' as ContextTag,
      sourceDevice: 'home_bp_cuff',
      previousLabel: null,
      hasPrevious: false,
    };
  }

  const initialSeed = useMemo(
    () => resolveBpSeed(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [person.id],
  );

  const [systolic, setSystolic] = useState<number>(initialSeed.systolic);
  const [diastolic, setDiastolic] = useState<number>(initialSeed.diastolic);
  const [includeHeartRate, setIncludeHeartRate] = useState<boolean>(
    initialSeed.includeHeartRate,
  );
  const [heartRate, setHeartRate] = useState<number>(initialSeed.heartRate);
  const [contextTag, setContextTag] = useState<ContextTag>(initialSeed.contextTag);
  const [sourceDevice, setSourceDevice] = useState<string>(initialSeed.sourceDevice);
  const [timePreset, setTimePreset] = useState<VitalTimePreset>('now');
  const [customTime, setCustomTime] = useState<string>(() => toLocalDatetimeInput());
  const [notes, setNotes] = useState('');
  const touchedRef = useRef(false);

  useEffect(() => {
    if (resetSignal === 0) return;
    setNotes('');
    setTimePreset('now');
    touchedRef.current = false;
  }, [resetSignal]);

  // Hydrate from server overview if no local memory existed on mount
  useEffect(() => {
    if (touchedRef.current) return;
    if (memory.lastBloodPressure) return;
    const seed = resolveBpSeed();
    if (!seed.hasPrevious) return;
    setSystolic(seed.systolic);
    setDiastolic(seed.diastolic);
    setHeartRate(seed.heartRate);
    setIncludeHeartRate(seed.includeHeartRate);
    setContextTag(seed.contextTag);
    setSourceDevice(seed.sourceDevice);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overviewSeries, memory.lastBloodPressure]);

  const currentSeed = useMemo(
    () => resolveBpSeed(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [memory.lastBloodPressure, overviewSeries],
  );

  // Enforce clinical invariant: systolic >= diastolic + 10
  function handleSystolicChange(rawSys: number) {
    touchedRef.current = true;
    const clampedSys = Math.min(250, Math.max(50, Math.round(rawSys)));
    setSystolic(clampedSys);
    if (diastolic > clampedSys - 10) {
      setDiastolic(Math.max(30, clampedSys - 10));
    }
  }

  function handleDiastolicChange(rawDia: number) {
    touchedRef.current = true;
    const clampedDia = Math.min(180, Math.max(30, Math.round(rawDia)));
    setDiastolic(clampedDia);
    if (systolic < clampedDia + 10) {
      setSystolic(Math.min(250, clampedDia + 10));
    }
  }

  function handleHeartRateChange(rawHr: number) {
    touchedRef.current = true;
    setHeartRate(Math.min(220, Math.max(35, Math.round(rawHr))));
  }

  const bpClass = useMemo(
    () => classifyBloodPressure(systolic, diastolic),
    [systolic, diastolic],
  );

  const stageIcon = useMemo(() => {
    switch (bpClass.stageTone) {
      case 'sage':
        return CheckCircle2;
      case 'lavender':
        return ArrowDownCircle;
      case 'coral':
        return Activity;
      case 'warning':
        return AlertTriangle;
      case 'abnormal':
      default:
        return AlertCircle;
    }
  }, [bpClass.stageTone]);

  const hrClass = useMemo(
    () => classifyValue(buildHeartRatePreset(sourceDevice), heartRate),
    [sourceDevice, heartRate],
  );

  const isAtPrevious =
    currentSeed.hasPrevious &&
    systolic === currentSeed.systolic &&
    diastolic === currentSeed.diastolic &&
    (!includeHeartRate || heartRate === currentSeed.heartRate);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;

    const sampledAt = computeVitalTimeIso(timePreset, customTime);
    const tz = getTimezone();
    const device = sourceDevice.trim() || 'home_bp_cuff';
    const cleanNotes = notes.trim() || undefined;
    const sysPreset = buildBpSystolicPreset(device);
    const diaPreset = buildBpDiastolicPreset(device);
    const hrPreset = buildHeartRatePreset(device);

    const observations: VitalSubmitRequest['observations'] = [
      {
        keySuffix: 'sys',
        payload: {
          category: sysPreset.category,
          metric_code: sysPreset.metric_code,
          metric_name: sysPreset.metric_name,
          body_region: sysPreset.body_region,
          value_raw: String(systolic),
          value_num: systolic,
          unit_raw: 'mmHg',
          ref_range_raw: sysPreset.ref_range_raw,
          abnormal_flag: bpClass.systolicFlag,
          sampled_at: sampledAt,
          sampled_tz: tz,
          source_device: device,
          context_tag: contextTag,
          occurred_at: sampledAt,
          notes: cleanNotes,
        },
      },
      {
        keySuffix: 'dia',
        payload: {
          category: diaPreset.category,
          metric_code: diaPreset.metric_code,
          metric_name: diaPreset.metric_name,
          body_region: diaPreset.body_region,
          value_raw: String(diastolic),
          value_num: diastolic,
          unit_raw: 'mmHg',
          ref_range_raw: diaPreset.ref_range_raw,
          abnormal_flag: bpClass.diastolicFlag,
          sampled_at: sampledAt,
          sampled_tz: tz,
          source_device: device,
          context_tag: contextTag,
          occurred_at: sampledAt,
          notes: cleanNotes,
        },
      },
    ];

    if (includeHeartRate) {
      observations.push({
        keySuffix: 'hr',
        payload: {
          category: hrPreset.category,
          metric_code: hrPreset.metric_code,
          metric_name: hrPreset.metric_name,
          body_region: hrPreset.body_region,
          value_raw: String(heartRate),
          value_num: heartRate,
          unit_raw: 'bpm',
          ref_range_raw: hrPreset.ref_range_raw,
          abnormal_flag: hrClass.abnormal_flag,
          sampled_at: sampledAt,
          sampled_tz: tz,
          source_device: device,
          context_tag: contextTag,
          occurred_at: sampledAt,
          notes: cleanNotes,
        },
      });
    }

    onSubmit({
      category: 'blood_pressure',
      summaryText: includeHeartRate
        ? `血压 ${systolic}/${diastolic} mmHg · 脉搏 ${heartRate} bpm`
        : `血压 ${systolic}/${diastolic} mmHg`,
      observations,
      memoryUpdate: {
        kind: 'blood_pressure',
        systolic,
        diastolic,
        heartRate,
        includeHeartRate,
        contextTag,
        sourceDevice: device,
      },
    });
  }

  return (
    <form onSubmit={handleSubmit}>
      <AmbientCard tone="peach" className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-[-0.015em] text-foreground">
              血压与脉搏复合记录
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {humanDeviceLabel(sourceDevice)} · 心血管 · 高压与低压同次关联保存
            </p>
          </div>
          <StatusPill
            tone={bpClass.stageTone}
            icon={stageIcon}
            label={bpClass.stageLabel}
          />
        </div>

        {/* Hero Paired Readout + Linked Dual Controls */}
        <InnerCard className="space-y-4 p-4 sm:p-5">
          {/* Top memory strip */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {currentSeed.hasPrevious ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-lavender-border bg-accent-lavender-soft px-2.5 py-0.5 text-[11px] font-medium text-accent-lavender-fg tabular-nums">
                  <History className="h-3 w-3 shrink-0 stroke-[1.75]" aria-hidden="true" />
                  <span>
                    {isAtPrevious ? '沿用上次' : '上次记录'}：
                    {currentSeed.systolic}/{currentSeed.diastolic} mmHg
                    {currentSeed.previousLabel ? ` · ${currentSeed.previousLabel}` : ''}
                  </span>
                </span>
                {!isAtPrevious && canWrite && !submitting && (
                  <button
                    type="button"
                    onClick={() => {
                      setSystolic(currentSeed.systolic);
                      setDiastolic(currentSeed.diastolic);
                      setHeartRate(currentSeed.heartRate);
                    }}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <RotateCcw className="h-3 w-3 shrink-0 stroke-[1.75]" />
                    <span>恢复上次值</span>
                  </button>
                )}
              </div>
            ) : (
              <span className="text-[11px] text-muted-foreground">
                高压与低压自动联动，始终保持合理脉压差
              </span>
            )}
            <span className="text-[11px] text-muted-foreground tabular-nums">
              脉压差 {systolic - diastolic} mmHg
            </span>
          </div>

          {/* Giant Paired Ultra-Light Tabular Readout */}
          <div className="flex flex-col items-center justify-center py-1 text-center">
            <div className="flex flex-wrap items-baseline justify-center gap-x-2 gap-y-1">
              <span className="text-5xl leading-none font-light tracking-[-0.04em] text-foreground tabular-nums sm:text-[56px]">
                {systolic}
                <span className="mx-1.5 font-extralight text-muted-foreground/60">
                  /
                </span>
                {diastolic}
              </span>
              <span className="text-base font-normal text-muted-foreground">
                mmHg
              </span>
              {includeHeartRate && (
                <span className="ml-1 inline-flex items-baseline gap-1 rounded-full border border-accent-blush-border bg-accent-blush-soft/75 px-3 py-1 text-accent-blush-fg tabular-nums">
                  <HeartPulse
                    className="h-3.5 w-3.5 self-center stroke-[1.7]"
                    aria-hidden="true"
                  />
                  <span className="text-lg font-light tracking-[-0.02em]">
                    {heartRate}
                  </span>
                  <span className="text-[11px]">bpm</span>
                </span>
              )}
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              {bpClass.hint}
            </p>
          </div>

          {/* Linked Dual Controls: High (Systolic) + Low (Diastolic) */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <BpAxisControl
              label="高压（收缩压）"
              sublabel="参考 <120"
              value={systolic}
              min={70}
              max={210}
              bands={{
                lowEnd: 90,
                normalEnd: 120,
                highNormalEnd: 130,
                stage1End: 140,
              }}
              ticks={[90, 120, 140]}
              onChange={handleSystolicChange}
              disabled={!canWrite || submitting}
            />
            <BpAxisControl
              label="低压（舒张压）"
              sublabel="参考 <80"
              value={diastolic}
              min={40}
              max={130}
              bands={{
                lowEnd: 60,
                normalEnd: 80,
                highNormalEnd: 85,
                stage1End: 90,
              }}
              ticks={[60, 80, 90]}
              onChange={handleDiastolicChange}
              disabled={!canWrite || submitting}
            />
          </div>

          {/* Inline Toggle Chip: 同步记录脉搏 (bpm) */}
          <div className="rounded-2xl border border-border/80 bg-surface-subtle/40 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={includeHeartRate}
                disabled={!canWrite || submitting}
                onClick={() => {
                  touchedRef.current = true;
                  setIncludeHeartRate((v) => !v);
                }}
                className={cn(
                  'inline-flex min-h-[34px] items-center gap-2 rounded-full border px-3.5 py-1 text-xs font-medium transition-all',
                  includeHeartRate
                    ? 'border-accent-blush bg-accent-blush-soft text-accent-blush-fg'
                    : 'border-border bg-card text-muted-foreground hover:text-foreground',
                )}
              >
                <HeartPulse className="h-3.5 w-3.5 stroke-[1.6]" aria-hidden="true" />
                <span>同步记录脉搏 (bpm)</span>
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.5 text-[10px] leading-none',
                    includeHeartRate
                      ? 'bg-accent-blush text-white'
                      : 'bg-surface-subtle text-muted-foreground',
                  )}
                >
                  {includeHeartRate ? '已开启' : '可选'}
                </span>
              </button>

              {includeHeartRate && (
                <div className="flex items-center gap-2">
                  <TapToEditNumber
                    value={heartRate}
                    decimals={0}
                    unit="bpm"
                    ariaLabel="同步脉搏"
                    inputMode="numeric"
                    minValid={35}
                    maxValid={220}
                    onCommit={handleHeartRateChange}
                    disabled={!canWrite || submitting}
                    size="sm"
                  />
                  <StatusPill
                    tone={
                      hrClass.zoneTone === 'normal'
                        ? 'sage'
                        : hrClass.zoneTone === 'low'
                          ? 'lavender'
                          : 'warning'
                    }
                    icon={
                      hrClass.zoneTone === 'normal' ? CheckCircle2 : AlertTriangle
                    }
                    label={hrClass.zoneLabel}
                  />
                </div>
              )}
            </div>

            {includeHeartRate && (
              <div className="mt-3 grid grid-cols-4 gap-1.5">
                {([-5, -1, 1, 5] as const).map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    disabled={!canWrite || submitting}
                    onClick={() =>
                      handleHeartRateChange(
                        Math.min(160, Math.max(40, heartRate + delta)),
                      )
                    }
                    className="min-h-[34px] rounded-full border border-border bg-card px-2 py-1 text-xs font-medium text-foreground tabular-nums transition-colors hover:bg-muted active:scale-[0.97]"
                  >
                    {delta > 0 ? `+${delta}` : delta} bpm
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Clinically relevant BP context pills ONLY */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-muted-foreground">
              测量状态
            </span>
            <div
              className="flex flex-wrap gap-1.5"
              role="radiogroup"
              aria-label="选择血压测量状态"
            >
              {BP_CONTEXTS.map((opt) => {
                const active = contextTag === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={!canWrite}
                    onClick={() => {
                      touchedRef.current = true;
                      setContextTag(opt.value);
                    }}
                    className={cn(
                      'min-h-[34px] rounded-full border px-3.5 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </InnerCard>

        {/* Compact 1-Line Time + Friendly BP Device Row */}
        <InlineTimeAndMetaRow
          category="blood_pressure"
          timePreset={timePreset}
          onTimePresetChange={setTimePreset}
          customTime={customTime}
          onCustomTimeChange={setCustomTime}
          sourceDevice={sourceDevice}
          onSourceDeviceChange={(next) => {
            touchedRef.current = true;
            setSourceDevice(next);
          }}
          notes={notes}
          onNotesChange={setNotes}
          notesPlaceholder="例如：左臂静坐 5 分钟后测得"
          disabled={!canWrite || submitting}
        />

        {/* Single Coupled Submit CTA */}
        <div className="flex flex-col items-stretch justify-end gap-1.5 sm:flex-row sm:items-center">
          {includeHeartRate && (
            <span className="text-right text-[11px] text-muted-foreground tabular-nums">
              将同步记录脉搏 {heartRate} bpm
            </span>
          )}
          <Button
            type="submit"
            variant="primary"
            size="lg"
            disabled={submitting || !canWrite}
            className="w-full tabular-nums sm:w-auto sm:min-w-[260px]"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在保存本次血压...</span>
              </>
            ) : (
              <>
                <Check className="h-4 w-4 stroke-[2]" />
                <span>
                  保存本次血压（{systolic}/{diastolic} mmHg）
                </span>
              </>
            )}
          </Button>
        </div>
      </AmbientCard>
    </form>
  );
}

/* ========================================================================= */
/* C) UricAcidRecorder — 家用血尿酸（默认 μmol/L · 性别参考 · 两档精密步进）     */
/* ========================================================================= */

const URIC_CONTEXTS: readonly { value: ContextTag; label: string }[] = [
  { value: 'fasting', label: '空腹晨测' },
  { value: 'postprandial', label: '餐后' },
  { value: 'random', label: '随机' },
  { value: 'unknown', label: '未知' },
];

const URIC_QUICK_NOTES = [
  '饮酒/高嘌呤餐后',
  '服药复测',
  '关节不适期间',
] as const;

export function UricAcidRecorder({
  person,
  memory,
  overviewSeries,
  canWrite,
  submitting,
  resetSignal = 0,
  onSubmit,
}: VitalRecorderCommonProps) {
  const isFemale = person.biological_sex === 'female';
  // Default unit is ALWAYS μmol/L matching Chinese home uric acid meters (unless user explicitly saved mg/dL last time)
  const initialUnit: UricAcidUnit = memory.lastUricAcidUnit ?? 'μmol/L';
  const [unit, setUnit] = useState<UricAcidUnit>(initialUnit);

  function resolveUricSeed(targetUnit: UricAcidUnit) {
    const presetKey =
      targetUnit === 'mg/dL' ? 'uric_acid_home' : 'uric_acid_home_umol';
    const mem = memory.lastMetrics[presetKey];
    if (mem && Number.isFinite(mem.value)) {
      return {
        value: mem.value,
        previousValue: mem.value,
        previousLabel: mem.savedAt ? formatShortDate(mem.savedAt) : '上次录入',
        contextTag: mem.contextTag ?? 'fasting',
      };
    }

    // Match ONLY home_uric_meter + targetUnit so hospital venous labs NEVER seed home capillary readings!
    const latest = findLatestSeriesPoint(
      overviewSeries,
      (s) =>
        s.metric_code === 'uric_acid' &&
        s.source_device === 'home_uric_meter' &&
        normalizeUnitKey(s.unit_raw) === normalizeUnitKey(targetUnit),
    );
    if (latest) {
      return {
        value: latest.value,
        previousValue: latest.value,
        previousLabel: formatShortDate(latest.sampledAt),
        contextTag: latest.contextTag || 'fasting',
      };
    }

    const fallbackPreset = buildUricAcidPreset(targetUnit, person.biological_sex);
    return {
      value: fallbackPreset.defaultValue,
      previousValue: null,
      previousLabel: null,
      contextTag: 'fasting' as ContextTag,
    };
  }

  const initialSeed = useMemo(
    () => resolveUricSeed(initialUnit),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [person.id],
  );

  const [value, setValue] = useState<number>(initialSeed.value);
  const [contextTag, setContextTag] = useState<ContextTag>(initialSeed.contextTag);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [timePreset, setTimePreset] = useState<VitalTimePreset>('now');
  const [customTime, setCustomTime] = useState<string>(() => toLocalDatetimeInput());
  const [notes, setNotes] = useState('');
  const touchedRef = useRef(false);

  useEffect(() => {
    if (resetSignal === 0) return;
    setNotes('');
    setSelectedTags([]);
    setTimePreset('now');
    touchedRef.current = false;
  }, [resetSignal]);

  useEffect(() => {
    if (touchedRef.current) return;
    const presetKey =
      unit === 'mg/dL' ? 'uric_acid_home' : 'uric_acid_home_umol';
    if (memory.lastMetrics[presetKey]) return;
    const seed = resolveUricSeed(unit);
    if (seed.previousValue === null) return;
    setValue(seed.value);
    setContextTag(seed.contextTag);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overviewSeries, memory.lastMetrics, unit]);

  const activePreset = useMemo(
    () => buildUricAcidPreset(unit, person.biological_sex),
    [unit, person.biological_sex],
  );

  const currentSeed = useMemo(
    () => resolveUricSeed(unit),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [unit, memory.lastMetrics, overviewSeries, person.biological_sex],
  );

  const classification = useMemo(
    () => classifyValue(activePreset, value),
    [activePreset, value],
  );

  const pillMeta = useMemo<{ tone: PillTone; icon: typeof CheckCircle2 }>(() => {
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
  }, [classification.zoneTone]);

  function handleUnitSwitch(nextUnit: UricAcidUnit) {
    if (nextUnit === unit) return;
    setUnit(nextUnit);
    touchedRef.current = false;
    const seed = resolveUricSeed(nextUnit);
    setValue(seed.value);
    setContextTag(seed.contextTag);
  }

  function nudge(delta: number) {
    touchedRef.current = true;
    setValue((prev) => clampMetricValue(activePreset, prev + delta));
  }

  function toggleQuickTag(tag: string) {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  }

  const bandPercents = useMemo(() => {
    const lowEnd = toPercent(
      activePreset.normalLow,
      activePreset.min,
      activePreset.max,
    );
    const normalEnd = toPercent(
      activePreset.normalHigh,
      activePreset.min,
      activePreset.max,
    );
    const elevatedEnd = toPercent(
      activePreset.elevatedHigh,
      activePreset.min,
      activePreset.max,
    );
    return {
      lowWidth: lowEnd,
      normalWidth: Math.max(0, normalEnd - lowEnd),
      elevatedWidth: Math.max(0, elevatedEnd - normalEnd),
      highWidth: Math.max(0, 100 - elevatedEnd),
    };
  }, [activePreset]);

  const hasPrevious = currentSeed.previousValue !== null;
  const isAtPrevious =
    hasPrevious &&
    Math.abs(value - (currentSeed.previousValue ?? 0)) <
      (unit === 'mg/dL' ? 0.05 : 0.5);

  const sliderValue = clampMetricValue(activePreset, value);
  const formattedVal = formatMetricValue(activePreset, value);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    const sampledAt = computeVitalTimeIso(timePreset, customTime);
    const combinedNotes = [
      ...selectedTags,
      notes.trim(),
    ]
      .filter(Boolean)
      .join('；');

    onSubmit({
      category: 'uric_acid',
      summaryText: `家用血尿酸 ${formattedVal} ${activePreset.unit_raw}`,
      observations: [
        {
          payload: {
            category: activePreset.category,
            metric_code: 'uric_acid',
            metric_name: '家用血尿酸',
            body_region: 'metabolic',
            value_raw: formattedVal,
            value_num: value,
            unit_raw: activePreset.unit_raw,
            ref_range_raw: activePreset.ref_range_raw,
            abnormal_flag: classification.abnormal_flag,
            sampled_at: sampledAt,
            sampled_tz: getTimezone(),
            // Strictly tagged home_uric_meter for BOTH μmol/L and mg/dL — NEVER mixes with hospital_lab!
            source_device: 'home_uric_meter',
            context_tag: contextTag,
            occurred_at: sampledAt,
            notes: combinedNotes || undefined,
          },
        },
      ],
      memoryUpdate: {
        kind: 'single',
        presetId: activePreset.id,
        category: 'uric_acid',
        value,
        contextTag,
        sourceDevice: 'home_uric_meter',
        unitRaw: activePreset.unit_raw,
        uricAcidUnit: unit,
      },
    });
  }

  return (
    <form onSubmit={handleSubmit}>
      <AmbientCard tone="peach" className="space-y-4">
        {/* Header + Unit Toggle μmol/L | mg/dL */}
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div>
            <h2 className="text-base font-semibold tracking-[-0.015em] text-foreground">
              家用血尿酸
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              家用尿酸仪 · 代谢专区 · 与医院静脉抽血严格分轨（不混画）
            </p>
          </div>

          <div
            role="radiogroup"
            aria-label="家用血尿酸单位切换"
            className="inline-flex items-center rounded-full border border-white/80 bg-card/85 p-0.5 text-[11px] dark:border-border dark:bg-card/85"
          >
            {(['μmol/L', 'mg/dL'] as const).map((u) => {
              const active = unit === u;
              return (
                <button
                  key={u}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={!canWrite}
                  onClick={() => handleUnitSwitch(u)}
                  className={cn(
                    'rounded-full px-2.5 py-1 font-mono text-[11px] font-medium transition-all tabular-nums',
                    active
                      ? 'bg-primary text-primary-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {u}
                </button>
              );
            })}
          </div>
        </div>

        {/* Hybrid Input Card: Direct Tap-to-Edit Hero + Smooth Coarse Slider + Two-Tier Precision Steppers */}
        <InnerCard className="space-y-4 p-4 sm:p-5">
          {/* Top row: previous memory badge + live sex-aware zone pill */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {hasPrevious ? (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-lavender-border bg-accent-lavender-soft px-2.5 py-0.5 text-[11px] font-medium text-accent-lavender-fg tabular-nums">
                    <History className="h-3 w-3 shrink-0 stroke-[1.75]" aria-hidden="true" />
                    <span>
                      {isAtPrevious ? '沿用上次' : '上次记录'}：
                      {formatMetricValue(activePreset, currentSeed.previousValue!)}{' '}
                      {activePreset.unit_raw}
                      {currentSeed.previousLabel
                        ? ` · ${currentSeed.previousLabel}`
                        : ''}
                    </span>
                  </span>
                  {!isAtPrevious && canWrite && !submitting && (
                    <button
                      type="button"
                      onClick={() => {
                        touchedRef.current = true;
                        setValue(currentSeed.previousValue!);
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <RotateCcw className="h-3 w-3 shrink-0 stroke-[1.75]" />
                      <span>恢复上次值</span>
                    </button>
                  )}
                </>
              ) : (
                <span className="text-[11px] text-muted-foreground">
                  轻点数字直输精确三位数，或用下方两档微调键快速到位
                </span>
              )}
            </div>

            <StatusPill
              tone={pillMeta.tone}
              icon={pillMeta.icon}
              label={classification.zoneLabel}
            />
          </div>

          {/* Prominent Directly Editable Hero Number */}
          <div className="flex flex-col items-center justify-center">
            <TapToEditNumber
              value={value}
              decimals={activePreset.decimals}
              unit={activePreset.unit_raw}
              ariaLabel={`家用血尿酸（${activePreset.unit_raw}）`}
              inputMode={unit === 'μmol/L' ? 'numeric' : 'decimal'}
              minValid={unit === 'μmol/L' ? 50 : 1}
              maxValid={unit === 'μmol/L' ? 1500 : 25}
              onCommit={(next) => {
                touchedRef.current = true;
                setValue(next);
              }}
              disabled={!canWrite || submitting}
              size="hero"
            />
            {(value < activePreset.min || value > activePreset.max) && (
              <p className="mt-1 text-[11px] text-warning tabular-nums">
                当前精确值超出常规滑杆范围（{activePreset.min}–{activePreset.max}{' '}
                {activePreset.unit_raw}），保存时将完整保留精确原值。
              </p>
            )}
          </div>

          {/* Color-Zoned Visual Gauge + Smooth Coarse Slider (step=5 for μmol/L, 0.1 for mg/dL) */}
          <div className="px-1">
            <div className="relative flex h-9 items-center">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-1/2 flex h-3 -translate-y-1/2 overflow-hidden rounded-full border border-border/70 bg-surface-subtle"
              >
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
              </div>

              <input
                type="range"
                min={activePreset.min}
                max={activePreset.max}
                step={activePreset.step}
                value={sliderValue}
                disabled={!canWrite || submitting}
                onChange={(e) => {
                  const parsed = Number(e.target.value);
                  if (!Number.isFinite(parsed)) return;
                  touchedRef.current = true;
                  setValue(parsed);
                }}
                aria-label={`家用血尿酸粗调滑杆（${activePreset.unit_raw}）`}
                className="warm-range-slider relative z-10"
              />
            </div>

            <div className="relative mt-1 h-4 text-[10px] text-muted-foreground tabular-nums">
              <span className="absolute left-0">{activePreset.min}</span>
              {activePreset.ticks.map((tick) => {
                const pct = Math.min(
                  88,
                  Math.max(12, toPercent(tick, activePreset.min, activePreset.max)),
                );
                return (
                  <span
                    key={tick}
                    style={{ left: `${pct}%` }}
                    className="absolute -translate-x-1/2 font-medium text-foreground/75"
                  >
                    {activePreset.decimals > 0
                      ? tick.toFixed(activePreset.decimals)
                      : tick}
                  </span>
                );
              })}
              <span className="absolute right-0">{activePreset.max}</span>
            </div>

            {/* Sex-Aware Clinical Reference Note */}
            <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground tabular-nums">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 stroke-[1.6]" aria-hidden="true" />
              <span>
                {isFemale
                  ? unit === 'μmol/L'
                    ? '女性参考 155–360 μmol/L（中国成人高尿酸界值 >420 μmol/L）；家用仪读数仅供日常趋势参考。'
                    : '女性参考 2.6–6.0 mg/dL（成人高尿酸界值 >7.0 mg/dL）；家用仪读数仅供日常趋势参考。'
                  : unit === 'μmol/L'
                    ? '参考范围 208–420 μmol/L（中国成人高尿酸界值 >420 μmol/L，>540 显著偏高）。'
                    : '参考范围 3.5–7.0 mg/dL（>7.0 提示高尿酸，>9.0 显著偏高）。'}
              </span>
            </p>
          </div>

          {/* Two-Tier Precision Stepper Pills: spacious 2-row on 390px mobile, single 7-col row on sm+ */}
          {unit === 'μmol/L' ? (
            <div className="space-y-1.5">
              {/* Mobile (<sm): Fine + Last Value row, then Coarse ±50 row */}
              <div className="grid grid-cols-5 gap-1.5 sm:hidden">
                {([-10, -1] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    disabled={!canWrite || submitting}
                    onClick={() => nudge(d)}
                    className="min-h-[38px] rounded-full border border-border bg-surface-subtle px-1 py-1 text-xs font-medium text-foreground tabular-nums transition-all hover:border-accent-lavender-border hover:bg-accent-lavender-soft/60 active:scale-[0.97] disabled:opacity-50"
                  >
                    {d}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={!canWrite || submitting || !hasPrevious}
                  onClick={() => {
                    if (currentSeed.previousValue !== null) {
                      touchedRef.current = true;
                      setValue(currentSeed.previousValue);
                    }
                  }}
                  title={
                    hasPrevious
                      ? `恢复上次值 ${currentSeed.previousValue} μmol/L`
                      : '暂无上次值'
                  }
                  className="min-h-[38px] rounded-full border border-accent-lavender-border bg-accent-lavender-soft/75 px-1 py-1 text-[11px] font-medium text-accent-lavender-fg whitespace-nowrap transition-all hover:opacity-90 disabled:opacity-45"
                >
                  上次值
                </button>
                {([1, 10] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    disabled={!canWrite || submitting}
                    onClick={() => nudge(d)}
                    className="min-h-[38px] rounded-full border border-border bg-surface-subtle px-1 py-1 text-xs font-medium text-foreground tabular-nums transition-all hover:border-accent-coral-border hover:bg-accent-coral-soft/60 active:scale-[0.97] disabled:opacity-50"
                  >
                    +{d}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:hidden">
                <button
                  type="button"
                  disabled={!canWrite || submitting}
                  onClick={() => nudge(-50)}
                  className="min-h-[36px] rounded-full border border-border bg-surface-subtle px-3 py-1 text-xs font-medium text-foreground tabular-nums transition-all hover:border-accent-lavender-border hover:bg-accent-lavender-soft/60 active:scale-[0.97] disabled:opacity-50"
                >
                  -50
                </button>
                <button
                  type="button"
                  disabled={!canWrite || submitting}
                  onClick={() => nudge(50)}
                  className="min-h-[36px] rounded-full border border-border bg-surface-subtle px-3 py-1 text-xs font-medium text-foreground tabular-nums transition-all hover:border-accent-coral-border hover:bg-accent-coral-soft/60 active:scale-[0.97] disabled:opacity-50"
                >
                  +50
                </button>
              </div>

              {/* Tablet / Desktop (sm+): single balanced 7-pill row */}
              <div className="hidden sm:grid sm:grid-cols-7 sm:gap-1.5">
                {([-50, -10, -1] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    disabled={!canWrite || submitting}
                    onClick={() => nudge(d)}
                    className="min-h-[38px] rounded-full border border-border bg-surface-subtle px-1.5 py-1 text-xs font-medium text-foreground tabular-nums transition-all hover:border-accent-lavender-border hover:bg-accent-lavender-soft/60 active:scale-[0.97] disabled:opacity-50"
                  >
                    {d}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={!canWrite || submitting || !hasPrevious}
                  onClick={() => {
                    if (currentSeed.previousValue !== null) {
                      touchedRef.current = true;
                      setValue(currentSeed.previousValue);
                    }
                  }}
                  title={
                    hasPrevious
                      ? `恢复上次值 ${currentSeed.previousValue} μmol/L`
                      : '暂无上次值'
                  }
                  className="min-h-[38px] rounded-full border border-accent-lavender-border bg-accent-lavender-soft/75 px-1.5 py-1 text-[11px] font-medium text-accent-lavender-fg whitespace-nowrap transition-all hover:opacity-90 disabled:opacity-45"
                >
                  上次值
                </button>
                {([1, 10, 50] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    disabled={!canWrite || submitting}
                    onClick={() => nudge(d)}
                    className="min-h-[38px] rounded-full border border-border bg-surface-subtle px-1.5 py-1 text-xs font-medium text-foreground tabular-nums transition-all hover:border-accent-coral-border hover:bg-accent-coral-soft/60 active:scale-[0.97] disabled:opacity-50"
                  >
                    +{d}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-5 gap-1.5">
              {([-0.5, -0.1] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  disabled={!canWrite || submitting}
                  onClick={() => nudge(d)}
                  className="min-h-[38px] rounded-full border border-border bg-surface-subtle px-1.5 py-1 text-xs font-medium text-foreground tabular-nums transition-all hover:border-accent-lavender-border hover:bg-accent-lavender-soft/60 active:scale-[0.97] disabled:opacity-50"
                >
                  {d.toFixed(1)}
                </button>
              ))}
              <button
                type="button"
                disabled={!canWrite || submitting || !hasPrevious}
                onClick={() => {
                  if (currentSeed.previousValue !== null) {
                    touchedRef.current = true;
                    setValue(currentSeed.previousValue);
                  }
                }}
                className="min-h-[38px] rounded-full border border-accent-lavender-border bg-accent-lavender-soft/75 px-1.5 py-1 text-[11px] font-medium text-accent-lavender-fg whitespace-nowrap transition-all hover:opacity-90 disabled:opacity-45"
              >
                上次值
              </button>
              {([0.1, 0.5] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  disabled={!canWrite || submitting}
                  onClick={() => nudge(d)}
                  className="min-h-[38px] rounded-full border border-border bg-surface-subtle px-1.5 py-1 text-xs font-medium text-foreground tabular-nums transition-all hover:border-accent-coral-border hover:bg-accent-coral-soft/60 active:scale-[0.97] disabled:opacity-50"
                >
                  +{d.toFixed(1)}
                </button>
              ))}
            </div>
          )}

          {/* Context Pills + 1-Tap Optional Quick-Note Chips */}
          <div className="grid grid-cols-1 gap-3 border-t border-border/80 pt-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-muted-foreground">
                测量状态
              </span>
              <div className="flex flex-wrap gap-1.5">
                {URIC_CONTEXTS.map((opt) => {
                  const active = contextTag === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={!canWrite}
                      onClick={() => {
                        touchedRef.current = true;
                        setContextTag(opt.value);
                      }}
                      className={cn(
                        'min-h-[32px] rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-muted-foreground">
                快捷情景标签（可选）
              </span>
              <div className="flex flex-wrap gap-1.5">
                {URIC_QUICK_NOTES.map((tag) => {
                  const active = selectedTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      disabled={!canWrite}
                      onClick={() => toggleQuickTag(tag)}
                      className={cn(
                        'min-h-[32px] rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                        active
                          ? 'border-accent-coral bg-accent-coral-soft text-accent-coral-fg'
                          : 'border-border bg-surface-subtle text-muted-foreground hover:bg-muted hover:text-foreground',
                      )}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </InnerCard>

        {/* Compact 1-Line Time + Locked Home Device / Notes Row */}
        <InlineTimeAndMetaRow
          category="uric_acid"
          timePreset={timePreset}
          onTimePresetChange={setTimePreset}
          customTime={customTime}
          onCustomTimeChange={setCustomTime}
          sourceDevice="home_uric_meter"
          onSourceDeviceChange={() => {}}
          lockDevice
          notes={notes}
          onNotesChange={setNotes}
          notesPlaceholder="例如：未服降尿酸药前空腹复测"
          disabled={!canWrite || submitting}
        />

        <div className="flex justify-end">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            disabled={submitting || !canWrite}
            className="w-full tabular-nums sm:w-auto sm:min-w-[240px]"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在保存血尿酸...</span>
              </>
            ) : (
              <>
                <Check className="h-4 w-4 stroke-[2]" />
                <span>
                  保存家用血尿酸（{formattedVal} {activePreset.unit_raw}）
                </span>
              </>
            )}
          </Button>
        </div>
      </AmbientCard>
    </form>
  );
}

/* ========================================================================= */
/* D) TemperatureRecorder — 体温（发热分度 + 部位快捷标签）                      */
/* ========================================================================= */

const TEMP_CONTEXTS: readonly { value: ContextTag; label: string }[] = [
  { value: 'resting', label: '静息' },
  { value: 'bedtime', label: '睡前' },
  { value: 'random', label: '随机' },
];

const TEMP_SITE_CHIPS = ['腋温', '耳温', '额温'] as const;

export function TemperatureRecorder({
  person,
  memory,
  overviewSeries,
  canWrite,
  submitting,
  resetSignal = 0,
  onSubmit,
}: VitalRecorderCommonProps) {
  function resolveTempSeed() {
    const mem = memory.lastMetrics['temperature'];
    if (mem && Number.isFinite(mem.value)) {
      return {
        value: mem.value,
        previousValue: mem.value,
        previousLabel: mem.savedAt ? formatShortDate(mem.savedAt) : '上次录入',
        contextTag: mem.contextTag ?? 'resting',
        sourceDevice: sanitizeHomeDevice(
          mem.sourceDevice,
          'digital_thermometer',
        ),
      };
    }

    const latest = findLatestSeriesPoint(
      overviewSeries,
      (s) =>
        isHomeDevice(s.source_device) &&
        (s.metric_code === 'body_temperature' ||
          findPresetForSeries(s.metric_code, s.unit_raw, s.source_device)?.id ===
            'temperature'),
    );
    if (latest) {
      return {
        value: latest.value,
        previousValue: latest.value,
        previousLabel: formatShortDate(latest.sampledAt),
        contextTag: latest.contextTag || 'resting',
        sourceDevice: sanitizeHomeDevice(
          latest.sourceDevice,
          'digital_thermometer',
        ),
      };
    }

    return {
      value: 36.6,
      previousValue: null,
      previousLabel: null,
      contextTag: 'resting' as ContextTag,
      sourceDevice: 'digital_thermometer',
    };
  }

  const initialSeed = useMemo(
    () => resolveTempSeed(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [person.id],
  );

  const [value, setValue] = useState<number>(initialSeed.value);
  const [contextTag, setContextTag] = useState<ContextTag>(initialSeed.contextTag);
  const [sourceDevice, setSourceDevice] = useState<string>(initialSeed.sourceDevice);
  const [siteChip, setSiteChip] = useState<string>('腋温');
  const [postAntipyretic, setPostAntipyretic] = useState(false);
  const [timePreset, setTimePreset] = useState<VitalTimePreset>('now');
  const [customTime, setCustomTime] = useState<string>(() => toLocalDatetimeInput());
  const [notes, setNotes] = useState('');
  const touchedRef = useRef(false);

  useEffect(() => {
    if (resetSignal === 0) return;
    setNotes('');
    setPostAntipyretic(false);
    setTimePreset('now');
    touchedRef.current = false;
  }, [resetSignal]);

  useEffect(() => {
    if (touchedRef.current) return;
    if (memory.lastMetrics['temperature']) return;
    const seed = resolveTempSeed();
    if (seed.previousValue === null) return;
    setValue(seed.value);
    setContextTag(seed.contextTag);
    setSourceDevice(seed.sourceDevice);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overviewSeries, memory.lastMetrics]);

  const activePreset = useMemo(
    () => buildTemperaturePreset(sourceDevice),
    [sourceDevice],
  );
  const currentSeed = useMemo(
    () => resolveTempSeed(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [memory.lastMetrics, overviewSeries],
  );
  const cls = useMemo(
    () => classifyValue(activePreset, value),
    [activePreset, value],
  );
  const formattedVal = formatMetricValue(activePreset, value);

  function handleSelectSite(site: string) {
    touchedRef.current = true;
    setSiteChip((prev) => (prev === site ? '' : site));
    if (site === '耳温') setSourceDevice('ear_thermometer');
    else if (site === '额温') setSourceDevice('forehead_thermometer');
    else if (site === '腋温') setSourceDevice('digital_thermometer');
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    const sampledAt = computeVitalTimeIso(timePreset, customTime);
    const combinedNotes = [
      siteChip,
      postAntipyretic ? '服退烧药后' : '',
      notes.trim(),
    ]
      .filter(Boolean)
      .join('；');

    onSubmit({
      category: 'temperature',
      summaryText: `体温 ${formattedVal} ℃（${cls.zoneLabel}）`,
      observations: [
        {
          payload: {
            category: activePreset.category,
            metric_code: activePreset.metric_code,
            metric_name: activePreset.metric_name,
            body_region: activePreset.body_region,
            value_raw: formattedVal,
            value_num: value,
            unit_raw: '℃',
            ref_range_raw: activePreset.ref_range_raw,
            abnormal_flag: cls.abnormal_flag,
            sampled_at: sampledAt,
            sampled_tz: getTimezone(),
            source_device: sourceDevice.trim() || 'digital_thermometer',
            context_tag: contextTag,
            occurred_at: sampledAt,
            notes: combinedNotes || undefined,
          },
        },
      ],
      memoryUpdate: {
        kind: 'single',
        presetId: 'temperature',
        category: 'temperature',
        value,
        contextTag,
        sourceDevice: sourceDevice.trim() || 'digital_thermometer',
        unitRaw: '℃',
      },
    });
  }

  return (
    <form onSubmit={handleSubmit}>
      <AmbientCard tone="peach" className="space-y-4">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.015em] text-foreground">
            体温记录
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {humanDeviceLabel(sourceDevice)} · 自动区分正常体温、低热与中/高热
          </p>
        </div>

        <MetricRangeSlider
          key={person.id}
          preset={activePreset}
          value={value}
          onChange={(nextVal) => {
            touchedRef.current = true;
            setValue(nextVal);
          }}
          previousValue={currentSeed.previousValue}
          previousLabel={currentSeed.previousLabel}
          disabled={!canWrite || submitting}
        />

        {value >= 39.0 && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-2xl border border-destructive-border bg-destructive-surface px-3.5 py-2.5 text-xs text-destructive"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 stroke-[1.6]" />
            <span>
              当前读数为高热（≥39.0 ℃），如持续不退或伴精神萎靡、惊厥、呼吸困难等症状，请及时就医。
            </span>
          </div>
        )}

        {/* Quick Site / Note Chips + Contexts */}
        <InnerCard className="grid grid-cols-1 gap-3.5 p-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-muted-foreground">
              测温部位与情景
            </span>
            <div className="flex flex-wrap gap-1.5">
              {TEMP_SITE_CHIPS.map((site) => {
                const active = siteChip === site;
                return (
                  <button
                    key={site}
                    type="button"
                    disabled={!canWrite}
                    onClick={() => handleSelectSite(site)}
                    className={cn(
                      'min-h-[32px] rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                    )}
                  >
                    {site}
                  </button>
                );
              })}
              <button
                type="button"
                disabled={!canWrite}
                onClick={() => setPostAntipyretic((v) => !v)}
                className={cn(
                  'min-h-[32px] rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                  postAntipyretic
                    ? 'border-accent-coral bg-accent-coral-soft text-accent-coral-fg'
                    : 'border-border bg-surface-subtle text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                服退烧药后
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-muted-foreground">
              测量状态
            </span>
            <div className="flex flex-wrap gap-1.5">
              {TEMP_CONTEXTS.map((opt) => {
                const active = contextTag === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={!canWrite}
                    onClick={() => {
                      touchedRef.current = true;
                      setContextTag(opt.value);
                    }}
                    className={cn(
                      'min-h-[32px] rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                      active
                        ? 'border-accent-lavender bg-accent-lavender-soft text-accent-lavender-fg'
                        : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </InnerCard>

        <InlineTimeAndMetaRow
          category="temperature"
          timePreset={timePreset}
          onTimePresetChange={setTimePreset}
          customTime={customTime}
          onCustomTimeChange={setCustomTime}
          sourceDevice={sourceDevice}
          onSourceDeviceChange={(next) => {
            touchedRef.current = true;
            setSourceDevice(next);
          }}
          notes={notes}
          onNotesChange={setNotes}
          notesPlaceholder="例如：物理降温 30 分钟后复测"
          disabled={!canWrite || submitting}
        />

        <div className="flex justify-end">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            disabled={submitting || !canWrite}
            className="w-full tabular-nums sm:w-auto sm:min-w-[220px]"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在保存体温...</span>
              </>
            ) : (
              <>
                <Check className="h-4 w-4 stroke-[2]" />
                <span>保存体温（{formattedVal} ℃）</span>
              </>
            )}
          </Button>
        </div>
      </AmbientCard>
    </form>
  );
}

/* ========================================================================= */
/* E) WeightRecorder — 体重（较上次友好变化徽章，绝不误报红色异常）                */
/* ========================================================================= */

const WEIGHT_CONTEXTS: readonly { value: ContextTag; label: string }[] = [
  { value: 'fasting', label: '空腹晨称' },
  { value: 'bedtime', label: '睡前' },
  { value: 'random', label: '随机' },
];

export function WeightRecorder({
  person,
  memory,
  overviewSeries,
  canWrite,
  submitting,
  resetSignal = 0,
  onSubmit,
}: VitalRecorderCommonProps) {
  function resolveWeightSeed() {
    const mem = memory.lastMetrics['weight'];
    if (mem && Number.isFinite(mem.value)) {
      return {
        value: mem.value,
        previousValue: mem.value,
        previousLabel: mem.savedAt ? formatShortDate(mem.savedAt) : '上次录入',
        contextTag: mem.contextTag ?? 'fasting',
        sourceDevice: sanitizeHomeDevice(mem.sourceDevice, 'home_scale'),
      };
    }

    const latest = findLatestSeriesPoint(
      overviewSeries,
      (s) =>
        isHomeDevice(s.source_device) &&
        (s.metric_code === 'body_weight' ||
          findPresetForSeries(s.metric_code, s.unit_raw, s.source_device)?.id ===
            'weight'),
    );
    if (latest) {
      return {
        value: latest.value,
        previousValue: latest.value,
        previousLabel: formatShortDate(latest.sampledAt),
        contextTag: latest.contextTag || 'fasting',
        sourceDevice: sanitizeHomeDevice(latest.sourceDevice, 'home_scale'),
      };
    }

    return {
      value: 65.0,
      previousValue: null,
      previousLabel: null,
      contextTag: 'fasting' as ContextTag,
      sourceDevice: 'home_scale',
    };
  }

  const initialSeed = useMemo(
    () => resolveWeightSeed(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [person.id],
  );

  const [value, setValue] = useState<number>(initialSeed.value);
  const [contextTag, setContextTag] = useState<ContextTag>(initialSeed.contextTag);
  const [sourceDevice, setSourceDevice] = useState<string>(initialSeed.sourceDevice);
  const [timePreset, setTimePreset] = useState<VitalTimePreset>('now');
  const [customTime, setCustomTime] = useState<string>(() => toLocalDatetimeInput());
  const [notes, setNotes] = useState('');
  const touchedRef = useRef(false);

  useEffect(() => {
    if (resetSignal === 0) return;
    setNotes('');
    setTimePreset('now');
    touchedRef.current = false;
  }, [resetSignal]);

  useEffect(() => {
    if (touchedRef.current) return;
    if (memory.lastMetrics['weight']) return;
    const seed = resolveWeightSeed();
    if (seed.previousValue === null) return;
    setValue(seed.value);
    setContextTag(seed.contextTag);
    setSourceDevice(seed.sourceDevice);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overviewSeries, memory.lastMetrics]);

  const activePreset = useMemo(
    () => buildWeightPreset(sourceDevice),
    [sourceDevice],
  );
  const currentSeed = useMemo(
    () => resolveWeightSeed(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [memory.lastMetrics, overviewSeries],
  );

  const hasPrevious = currentSeed.previousValue !== null;
  const delta = hasPrevious
    ? Number((value - currentSeed.previousValue!).toFixed(1))
    : null;
  const isAtPrevious = delta !== null && Math.abs(delta) < 0.05;

  // Friendly, calm delta badge — NEVER false abnormal red badge!
  const deltaBadge = useMemo<{
    tone: PillTone;
    icon: typeof Minus;
    label: string;
  }>(() => {
    if (delta === null) {
      return { tone: 'neutral', icon: Minus, label: '趋势追踪记录' };
    }
    if (Math.abs(delta) < 0.05) {
      return { tone: 'neutral', icon: Minus, label: '与上次持平' };
    }
    if (delta < 0) {
      return {
        tone: 'lavender',
        icon: TrendingDown,
        label: `较上次 ${delta.toFixed(1)} kg`,
      };
    }
    return {
      tone: 'coral',
      icon: TrendingUp,
      label: `较上次 +${delta.toFixed(1)} kg`,
    };
  }, [delta]);

  const sliderValue = clampMetricValue(activePreset, value);
  const formattedVal = formatMetricValue(activePreset, value);
  const previousPercent =
    hasPrevious &&
    currentSeed.previousValue! >= activePreset.min &&
    currentSeed.previousValue! <= activePreset.max
      ? toPercent(currentSeed.previousValue!, activePreset.min, activePreset.max)
      : null;

  function nudge(d: number) {
    touchedRef.current = true;
    setValue((prev) => clampMetricValue(activePreset, prev + d));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    const sampledAt = computeVitalTimeIso(timePreset, customTime);

    onSubmit({
      category: 'weight',
      summaryText: `体重 ${formattedVal} kg`,
      observations: [
        {
          payload: {
            category: activePreset.category,
            metric_code: activePreset.metric_code,
            metric_name: activePreset.metric_name,
            body_region: activePreset.body_region,
            value_raw: formattedVal,
            value_num: value,
            unit_raw: 'kg',
            ref_range_raw: '',
            abnormal_flag: 'unknown',
            sampled_at: sampledAt,
            sampled_tz: getTimezone(),
            source_device: sourceDevice.trim() || 'home_scale',
            context_tag: contextTag,
            occurred_at: sampledAt,
            notes: notes.trim() || undefined,
          },
        },
      ],
      memoryUpdate: {
        kind: 'single',
        presetId: 'weight',
        category: 'weight',
        value,
        contextTag,
        sourceDevice: sourceDevice.trim() || 'home_scale',
        unitRaw: 'kg',
      },
    });
  }

  return (
    <form onSubmit={handleSubmit}>
      <AmbientCard tone="peach" className="space-y-4">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.015em] text-foreground">
            体重记录
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {humanDeviceLabel(sourceDevice)} · 代谢专区 · 仅作日常趋势变化追踪
          </p>
        </div>

        <InnerCard className="space-y-4 p-4 sm:p-5">
          {/* Top Row: Previous seed + Calm Delta Badge */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {hasPrevious ? (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-lavender-border bg-accent-lavender-soft px-2.5 py-0.5 text-[11px] font-medium text-accent-lavender-fg tabular-nums">
                    <History className="h-3 w-3 shrink-0 stroke-[1.75]" />
                    <span>
                      {isAtPrevious ? '沿用上次' : '上次记录'}：
                      {currentSeed.previousValue!.toFixed(1)} kg
                      {currentSeed.previousLabel
                        ? ` · ${currentSeed.previousLabel}`
                        : ''}
                    </span>
                  </span>
                  {!isAtPrevious && canWrite && !submitting && (
                    <button
                      type="button"
                      onClick={() => {
                        touchedRef.current = true;
                        setValue(currentSeed.previousValue!);
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <RotateCcw className="h-3 w-3 shrink-0 stroke-[1.75]" />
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
              tone={deltaBadge.tone}
              icon={deltaBadge.icon}
              label={deltaBadge.label}
              className="tabular-nums"
            />
          </div>

          {/* Hero Readout */}
          <div className="flex flex-col items-center justify-center">
            <TapToEditNumber
              value={value}
              decimals={1}
              unit="kg"
              ariaLabel="体重（kg）"
              inputMode="decimal"
              minValid={2}
              maxValid={300}
              onCommit={(next) => {
                touchedRef.current = true;
                setValue(next);
              }}
              disabled={!canWrite || submitting}
              size="hero"
            />
          </div>

          {/* Neutral Soft Lavender Track + Slider */}
          <div className="px-1">
            <div className="relative flex h-9 items-center">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-1/2 h-3 -translate-y-1/2 overflow-hidden rounded-full border border-border/70 bg-gradient-to-r from-[#E4E1F7] via-[#D8D3F4] to-[#E6DCF5] dark:from-[#8C82D6]/30 dark:via-[#A89EF0]/40 dark:to-[#8C82D6]/30"
              />
              {previousPercent !== null && (
                <span
                  aria-hidden="true"
                  style={{ left: `${previousPercent}%` }}
                  className="pointer-events-none absolute top-1/2 h-5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground/40"
                />
              )}
              <input
                type="range"
                min={activePreset.min}
                max={activePreset.max}
                step={0.1}
                value={sliderValue}
                disabled={!canWrite || submitting}
                onChange={(e) => {
                  const parsed = Number(e.target.value);
                  if (!Number.isFinite(parsed)) return;
                  touchedRef.current = true;
                  setValue(parsed);
                }}
                aria-label="体重数值滑杆（kg）"
                className="warm-range-slider relative z-10"
              />
            </div>

            <div className="relative mt-1 h-4 text-[10px] text-muted-foreground tabular-nums">
              <span className="absolute left-0">{activePreset.min}</span>
              {activePreset.ticks.map((tick) => {
                const pct = Math.min(
                  88,
                  Math.max(12, toPercent(tick, activePreset.min, activePreset.max)),
                );
                return (
                  <span
                    key={tick}
                    style={{ left: `${pct}%` }}
                    className="absolute -translate-x-1/2 font-medium text-foreground/75"
                  >
                    {tick}
                  </span>
                );
              })}
              <span className="absolute right-0">{activePreset.max}</span>
            </div>
          </div>

          {/* -1.0 / -0.1 / +0.1 / +1.0 Steppers */}
          <div className="grid grid-cols-4 gap-2">
            {([-1.0, -0.1, 0.1, 1.0] as const).map((d) => (
              <button
                key={d}
                type="button"
                disabled={!canWrite || submitting}
                onClick={() => nudge(d)}
                className={cn(
                  'min-h-[40px] rounded-full border border-border bg-surface-subtle px-2 py-1.5 text-xs font-medium text-foreground tabular-nums transition-all hover:bg-muted active:scale-[0.97] disabled:opacity-50',
                  d > 0 && 'hover:border-accent-coral-border hover:bg-accent-coral-soft/60',
                  d < 0 && 'hover:border-accent-lavender-border hover:bg-accent-lavender-soft/60',
                )}
              >
                {d > 0 ? `+${d.toFixed(1)}` : d.toFixed(1)}
              </button>
            ))}
          </div>

          {/* Relevant Weight Contexts ONLY */}
          <div className="space-y-1.5 border-t border-border/80 pt-3">
            <span className="block text-xs font-medium text-muted-foreground">
              称重时段
            </span>
            <div className="flex flex-wrap gap-1.5">
              {WEIGHT_CONTEXTS.map((opt) => {
                const active = contextTag === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={!canWrite}
                    onClick={() => {
                      touchedRef.current = true;
                      setContextTag(opt.value);
                    }}
                    className={cn(
                      'min-h-[34px] rounded-full border px-3.5 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </InnerCard>

        <InlineTimeAndMetaRow
          category="weight"
          timePreset={timePreset}
          onTimePresetChange={setTimePreset}
          customTime={customTime}
          onCustomTimeChange={setCustomTime}
          sourceDevice={sourceDevice}
          onSourceDeviceChange={(next) => {
            touchedRef.current = true;
            setSourceDevice(next);
          }}
          notes={notes}
          onNotesChange={setNotes}
          notesPlaceholder="例如：晨起排空后轻装称重"
          disabled={!canWrite || submitting}
        />

        <div className="flex justify-end">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            disabled={submitting || !canWrite}
            className="w-full tabular-nums sm:w-auto sm:min-w-[220px]"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在保存体重...</span>
              </>
            ) : (
              <>
                <Check className="h-4 w-4 stroke-[2]" />
                <span>保存体重（{formattedVal} kg）</span>
              </>
            )}
          </Button>
        </div>
      </AmbientCard>
    </form>
  );
}
