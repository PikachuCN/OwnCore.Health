import type { AbnormalFlag, ContextTag } from '@/lib/types';

export type MetricPresetId =
  | 'glucose_fingerstick'
  | 'glucose_cgm'
  | 'uric_acid_lab'
  | 'uric_acid_home'
  | 'bp_sys'
  | 'bp_dia'
  | 'heart_rate'
  | 'temperature'
  | 'weight';

export type MetricZoneTone = 'low' | 'normal' | 'elevated' | 'high';

export interface MetricClassification {
  abnormal_flag: AbnormalFlag;
  zoneLabel: string;
  zoneTone: MetricZoneTone;
}

export interface MetricPreset {
  id: MetricPresetId;
  shortLabel: string;
  label: string;
  group: 'metabolic' | 'cardiovascular' | 'daily';
  category: string;
  metric_code: string;
  metric_name: string;
  body_region: string;
  unit_raw: string;
  source_device: string;
  device_label: string;
  ref_range_raw: string;
  default_context: ContextTag;
  min: number;
  max: number;
  step: number;
  decimals: number;
  defaultValue: number;
  normalLow: number;
  normalHigh: number;
  elevatedHigh: number;
  quickDeltas: readonly number[];
  ticks: readonly number[];
  /** False when the metric has no universal reference band (e.g. weight varies by age/height). */
  hasClinicalRefRange: boolean;
}

export const METRIC_PRESETS: readonly MetricPreset[] = [
  {
    id: 'glucose_fingerstick',
    shortLabel: '指尖血糖',
    label: '空腹指尖血糖 (mmol/L · 家用血糖仪)',
    group: 'metabolic',
    category: 'metabolic',
    metric_code: 'glucose',
    metric_name: '空腹指尖血糖',
    body_region: 'metabolic',
    unit_raw: 'mmol/L',
    source_device: 'fingerstick_meter',
    device_label: '指尖血糖仪',
    ref_range_raw: '3.9 - 6.1',
    default_context: 'fasting',
    min: 2.0,
    max: 18.0,
    step: 0.1,
    decimals: 1,
    defaultValue: 5.6,
    normalLow: 3.9,
    normalHigh: 6.1,
    elevatedHigh: 11.1,
    quickDeltas: [-0.5, -0.1, 0.1, 0.5],
    ticks: [3.9, 6.1, 11.1],
    hasClinicalRefRange: true,
  },
  {
    id: 'glucose_cgm',
    shortLabel: '动态血糖 CGM',
    label: '动态血糖 CGM (mg/dL · 传感器分轨)',
    group: 'metabolic',
    category: 'metabolic',
    metric_code: 'glucose',
    metric_name: '动态血糖 (CGM)',
    body_region: 'metabolic',
    unit_raw: 'mg/dL',
    source_device: 'cgm_sensor',
    device_label: 'CGM 动态传感器',
    ref_range_raw: '70 - 140',
    default_context: 'postprandial',
    min: 40,
    max: 320,
    step: 1,
    decimals: 0,
    defaultValue: 112,
    normalLow: 70,
    normalHigh: 140,
    elevatedHigh: 200,
    quickDeltas: [-5, -1, 1, 5],
    ticks: [70, 140, 200],
    hasClinicalRefRange: true,
  },
  {
    id: 'uric_acid_lab',
    shortLabel: '医院血尿酸',
    label: '医院血清尿酸 (μmol/L · 医院检验)',
    group: 'metabolic',
    category: 'metabolic',
    metric_code: 'uric_acid',
    metric_name: '血清尿酸',
    body_region: 'metabolic',
    unit_raw: 'μmol/L',
    source_device: 'hospital_lab',
    device_label: '医院检验科',
    ref_range_raw: '208 - 428',
    default_context: 'fasting',
    min: 120,
    max: 720,
    step: 1,
    decimals: 0,
    defaultValue: 360,
    normalLow: 208,
    normalHigh: 428,
    elevatedHigh: 540,
    quickDeltas: [-20, -5, 5, 20],
    ticks: [208, 428, 540],
    hasClinicalRefRange: true,
  },
  {
    id: 'uric_acid_home',
    shortLabel: '家用血尿酸',
    label: '家用血尿酸 (mg/dL · 家用仪器分轨)',
    group: 'metabolic',
    category: 'metabolic',
    metric_code: 'uric_acid',
    metric_name: '家用血尿酸',
    body_region: 'metabolic',
    unit_raw: 'mg/dL',
    source_device: 'home_uric_meter',
    device_label: '家用尿酸仪',
    ref_range_raw: '3.5 - 7.2',
    default_context: 'fasting',
    min: 2.0,
    max: 12.0,
    step: 0.1,
    decimals: 1,
    defaultValue: 6.0,
    normalLow: 3.5,
    normalHigh: 7.2,
    elevatedHigh: 9.0,
    quickDeltas: [-0.5, -0.1, 0.1, 0.5],
    ticks: [3.5, 7.2, 9.0],
    hasClinicalRefRange: true,
  },
  {
    id: 'bp_sys',
    shortLabel: '收缩压',
    label: '收缩压 (mmHg · 上臂血压计)',
    group: 'cardiovascular',
    category: 'vital',
    metric_code: 'systolic_bp',
    metric_name: '收缩压',
    body_region: 'cardiovascular',
    unit_raw: 'mmHg',
    source_device: 'home_bp_cuff',
    device_label: '上臂血压计',
    ref_range_raw: '90 - 129',
    default_context: 'resting',
    min: 70,
    max: 200,
    step: 1,
    decimals: 0,
    defaultValue: 118,
    normalLow: 90,
    normalHigh: 129,
    elevatedHigh: 140,
    quickDeltas: [-5, -1, 1, 5],
    ticks: [90, 129, 140],
    hasClinicalRefRange: true,
  },
  {
    id: 'bp_dia',
    shortLabel: '舒张压',
    label: '舒张压 (mmHg · 上臂血压计)',
    group: 'cardiovascular',
    category: 'vital',
    metric_code: 'diastolic_bp',
    metric_name: '舒张压',
    body_region: 'cardiovascular',
    unit_raw: 'mmHg',
    source_device: 'home_bp_cuff',
    device_label: '上臂血压计',
    ref_range_raw: '60 - 84',
    default_context: 'resting',
    min: 40,
    max: 130,
    step: 1,
    decimals: 0,
    defaultValue: 76,
    normalLow: 60,
    normalHigh: 84,
    elevatedHigh: 90,
    quickDeltas: [-5, -1, 1, 5],
    ticks: [60, 84, 90],
    hasClinicalRefRange: true,
  },
  {
    id: 'heart_rate',
    shortLabel: '静息心率',
    label: '静息心率 (bpm · 血压计/手环)',
    group: 'cardiovascular',
    category: 'vital',
    metric_code: 'heart_rate',
    metric_name: '静息心率',
    body_region: 'cardiovascular',
    unit_raw: 'bpm',
    source_device: 'home_bp_cuff',
    device_label: '血压计 / 手环',
    ref_range_raw: '60 - 100',
    default_context: 'resting',
    min: 40,
    max: 150,
    step: 1,
    decimals: 0,
    defaultValue: 72,
    normalLow: 60,
    normalHigh: 100,
    elevatedHigh: 115,
    quickDeltas: [-5, -1, 1, 5],
    ticks: [60, 100, 115],
    hasClinicalRefRange: true,
  },
  {
    id: 'temperature',
    shortLabel: '体温',
    label: '体温 (℃ · 电子体温计)',
    group: 'daily',
    category: 'vital',
    metric_code: 'body_temperature',
    metric_name: '体温',
    body_region: 'other',
    unit_raw: '℃',
    source_device: 'digital_thermometer',
    device_label: '电子体温计',
    ref_range_raw: '36.0 - 37.2',
    default_context: 'resting',
    min: 35.0,
    max: 41.0,
    step: 0.1,
    decimals: 1,
    defaultValue: 36.6,
    normalLow: 36.0,
    normalHigh: 37.2,
    elevatedHigh: 38.5,
    quickDeltas: [-0.5, -0.1, 0.1, 0.5],
    ticks: [36.0, 37.2, 38.5],
    hasClinicalRefRange: true,
  },
  {
    id: 'weight',
    shortLabel: '体重',
    label: '体重 (kg · 家用体重秤)',
    group: 'daily',
    category: 'vital',
    metric_code: 'body_weight',
    metric_name: '体重',
    body_region: 'metabolic',
    unit_raw: 'kg',
    source_device: 'home_scale',
    device_label: '家用体重秤',
    ref_range_raw: '',
    default_context: 'fasting',
    min: 15.0,
    max: 140.0,
    step: 0.1,
    decimals: 1,
    defaultValue: 65.0,
    normalLow: 45.0,
    normalHigh: 85.0,
    elevatedHigh: 105.0,
    quickDeltas: [-1.0, -0.1, 0.1, 1.0],
    ticks: [45, 65, 85],
    hasClinicalRefRange: false,
  },
];

export function getMetricPresetById(id?: string | null): MetricPreset | undefined {
  if (!id) return undefined;
  return METRIC_PRESETS.find((item) => item.id === id);
}

export function formatMetricValue(preset: MetricPreset, value: number): string {
  if (!Number.isFinite(value)) return preset.defaultValue.toFixed(preset.decimals);
  return value.toFixed(preset.decimals);
}

export function roundMetricValue(preset: MetricPreset, value: number): number {
  if (!Number.isFinite(value)) return preset.defaultValue;
  return Number(value.toFixed(preset.decimals));
}

export function clampMetricValue(preset: MetricPreset, value: number): number {
  const clamped = Math.min(preset.max, Math.max(preset.min, value));
  return roundMetricValue(preset, clamped);
}

export function classifyValue(
  preset: MetricPreset,
  val: number,
): MetricClassification {
  if (!Number.isFinite(val)) {
    return {
      abnormal_flag: 'unknown',
      zoneLabel: '未标注',
      zoneTone: 'normal',
    };
  }

  if (!preset.hasClinicalRefRange) {
    return {
      abnormal_flag: 'unknown',
      zoneLabel: '趋势追踪记录',
      zoneTone: 'normal',
    };
  }

  if (val < preset.normalLow) {
    return {
      abnormal_flag: 'low',
      zoneLabel: '偏低',
      zoneTone: 'low',
    };
  }
  if (val <= preset.normalHigh) {
    return {
      abnormal_flag: 'normal',
      zoneLabel: '参考范围内',
      zoneTone: 'normal',
    };
  }
  if (val <= preset.elevatedHigh) {
    return {
      abnormal_flag: 'high',
      zoneLabel: '偏高',
      zoneTone: 'elevated',
    };
  }
  return {
    abnormal_flag: 'high',
    zoneLabel: '显著偏高',
    zoneTone: 'high',
  };
}

function normalizeUnit(unit?: string | null): string {
  return (unit ?? '')
    .trim()
    .toLowerCase()
    .replace(/µ|μ/g, 'u')
    .replace(/°c|℃/g, 'c')
    .replace(/\s+/g, '');
}

function normalizeCode(code?: string | null): string {
  const cleaned = (code ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  switch (cleaned) {
    case 'sbp':
    case 'bp_sys':
    case 'bp_systolic':
      return 'systolic_bp';
    case 'dbp':
    case 'bp_dia':
    case 'bp_diastolic':
      return 'diastolic_bp';
    case 'hr':
    case 'pulse':
      return 'heart_rate';
    case 'temp':
    case 'temperature':
      return 'body_temperature';
    case 'weight':
      return 'body_weight';
    default:
      return cleaned;
  }
}

export function findPresetForSeries(
  metricCode?: string | null,
  unitRaw?: string | null,
  sourceDevice?: string | null,
): MetricPreset | undefined {
  const code = normalizeCode(metricCode);
  const unit = normalizeUnit(unitRaw);
  const device = (sourceDevice ?? '').trim().toLowerCase();

  if (!code) return undefined;

  // Priority 1: exact (metric_code, unit_raw, source_device) match
  if (unit && device) {
    const exact = METRIC_PRESETS.find(
      (p) =>
        p.metric_code === code &&
        normalizeUnit(p.unit_raw) === unit &&
        p.source_device.toLowerCase() === device,
    );
    if (exact) return exact;
  }

  // Priority 2: (metric_code, unit_raw) match — preserves mmol/L vs mg/dL & umol/L vs mg/dL separation
  if (unit) {
    const byUnit = METRIC_PRESETS.find(
      (p) => p.metric_code === code && normalizeUnit(p.unit_raw) === unit,
    );
    if (byUnit) return byUnit;
  }

  // Priority 3: (metric_code, source_device) match
  if (device) {
    const byDevice = METRIC_PRESETS.find(
      (p) =>
        p.metric_code === code && p.source_device.toLowerCase() === device,
    );
    if (byDevice) return byDevice;
  }

  // Priority 4: unique metric_code fallback (only when single unit preset exists)
  const codeMatches = METRIC_PRESETS.filter((p) => p.metric_code === code);
  if (codeMatches.length === 1) {
    return codeMatches[0];
  }
  return undefined;
}
