import type { AbnormalFlag, ContextTag } from '@/lib/types';

export type MetricPresetId =
  | 'glucose_fingerstick'
  | 'glucose_cgm'
  | 'uric_acid_lab'
  | 'uric_acid_home_umol'
  | 'uric_acid_home'
  | 'bp_sys'
  | 'bp_dia'
  | 'heart_rate'
  | 'temperature'
  | 'weight';

export type HomeVitalCategoryId =
  | 'glucose'
  | 'blood_pressure'
  | 'uric_acid'
  | 'temperature'
  | 'weight';

export type GlucoseUnit = 'mmol/L' | 'mg/dL';
export type UricAcidUnit = 'μmol/L' | 'mg/dL';

export type MetricZoneTone = 'low' | 'normal' | 'elevated' | 'high';

export interface MetricClassification {
  abnormal_flag: AbnormalFlag;
  zoneLabel: string;
  zoneTone: MetricZoneTone;
}

export interface BloodPressureClassification {
  stageLabel: string;
  stageTone: 'lavender' | 'sage' | 'coral' | 'warning' | 'abnormal';
  systolicFlag: AbnormalFlag;
  diastolicFlag: AbnormalFlag;
  hint: string;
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
  /** Optional metric-specific Chinese zone labels (e.g. fever stages or hyperuricemia). */
  customZoneLabels?: Partial<Record<MetricZoneTone, string>>;
}

export interface HomeVitalCategoryMeta {
  id: HomeVitalCategoryId;
  title: string;
  subtitle: string;
  unitBadge: string;
  bodyRegion: string;
  defaultDevice: string;
}

/**
 * Curated 5 everyday home self-measurement categories ONLY.
 * Hospital venous labs (e.g. hospital_lab) belong in 「拍资料」 photo/PDF archiving,
 * NOT manual vital entry.
 */
export const HOME_VITAL_CATEGORIES: readonly HomeVitalCategoryMeta[] = [
  {
    id: 'glucose',
    title: '血糖',
    subtitle: '分时段参考',
    unitBadge: 'mmol/L',
    bodyRegion: 'metabolic',
    defaultDevice: 'fingerstick_meter',
  },
  {
    id: 'blood_pressure',
    title: '血压',
    subtitle: '高压 · 低压 · 脉搏',
    unitBadge: 'mmHg',
    bodyRegion: 'cardiovascular',
    defaultDevice: 'home_bp_cuff',
  },
  {
    id: 'uric_acid',
    title: '家用血尿酸',
    subtitle: '指尖自测分轨',
    unitBadge: 'μmol/L',
    bodyRegion: 'metabolic',
    defaultDevice: 'home_uric_meter',
  },
  {
    id: 'temperature',
    title: '体温',
    subtitle: '发热分度标注',
    unitBadge: '℃',
    bodyRegion: 'other',
    defaultDevice: 'digital_thermometer',
  },
  {
    id: 'weight',
    title: '体重',
    subtitle: '趋势变化追踪',
    unitBadge: 'kg',
    bodyRegion: 'metabolic',
    defaultDevice: 'home_scale',
  },
];

export interface DeviceOption {
  code: string;
  label: string;
}

export const DEVICE_OPTIONS_BY_CATEGORY: Record<
  HomeVitalCategoryId,
  readonly DeviceOption[]
> = {
  glucose: [
    { code: 'fingerstick_meter', label: '指尖血糖仪' },
    { code: 'cgm_sensor', label: 'CGM 动态传感器' },
    { code: 'manual', label: '手动记录' },
  ],
  blood_pressure: [
    { code: 'home_bp_cuff', label: '家用上臂血压计' },
    { code: 'wrist_bp_cuff', label: '腕式血压计' },
    { code: 'manual', label: '手动记录' },
  ],
  uric_acid: [
    { code: 'home_uric_meter', label: '家用尿酸仪' },
    { code: 'manual', label: '手动记录' },
  ],
  temperature: [
    { code: 'digital_thermometer', label: '电子体温计' },
    { code: 'ear_thermometer', label: '耳温枪' },
    { code: 'forehead_thermometer', label: '额温枪' },
    { code: 'mercury_thermometer', label: '玻璃体温计' },
  ],
  weight: [
    { code: 'home_scale', label: '家用体重秤' },
    { code: 'body_fat_scale', label: '智能体脂秤' },
    { code: 'manual', label: '手动记录' },
  ],
};

const KNOWN_DEVICE_LABELS: Record<string, string> = {
  fingerstick_meter: '指尖血糖仪',
  cgm_sensor: 'CGM 动态传感器',
  home_bp_cuff: '家用上臂血压计',
  wrist_bp_cuff: '腕式血压计',
  home_uric_meter: '家用尿酸仪',
  hospital_lab: '医院检验科',
  digital_thermometer: '电子体温计',
  ear_thermometer: '耳温枪',
  forehead_thermometer: '额温枪',
  mercury_thermometer: '玻璃体温计',
  home_scale: '家用体重秤',
  body_fat_scale: '智能体脂秤',
  manual: '手动记录',
};

export function humanDeviceLabel(
  sourceDevice?: string | null,
  serverLabel?: string | null,
): string {
  const code = (sourceDevice ?? '').trim();
  const mapped = KNOWN_DEVICE_LABELS[code];
  if (mapped) return mapped;
  const trimmedServer = (serverLabel ?? '').trim();
  if (trimmedServer && trimmedServer !== code) {
    return trimmedServer;
  }
  return code || '家用自测仪器';
}

export function mapLegacyPresetToCategory(
  presetId?: string | null,
): HomeVitalCategoryId {
  switch (presetId) {
    case 'glucose':
    case 'glucose_fingerstick':
    case 'glucose_cgm':
      return 'glucose';
    case 'blood_pressure':
    case 'bp_sys':
    case 'bp_dia':
    case 'heart_rate':
      return 'blood_pressure';
    case 'uric_acid':
    case 'uric_acid_home':
    case 'uric_acid_home_umol':
    case 'uric_acid_lab':
      return 'uric_acid';
    case 'temperature':
      return 'temperature';
    case 'weight':
      return 'weight';
    default:
      return 'glucose';
  }
}

export function buildGlucosePreset(
  unit: GlucoseUnit,
  contextTag: ContextTag,
  sourceDeviceOverride?: string,
): MetricPreset {
  if (unit === 'mg/dL') {
    const device = sourceDeviceOverride?.trim() || 'cgm_sensor';
    const deviceLabel = humanDeviceLabel(device);
    let normalLow = 70;
    let normalHigh = 200;
    let elevatedHigh = 200;
    let ticks: readonly number[] = [70, 200];
    let refRangeRaw = '70 - 200';
    let defaultValue = 112;

    if (contextTag === 'fasting') {
      normalLow = 70;
      normalHigh = 110;
      elevatedHigh = 126;
      ticks = [70, 110, 126];
      refRangeRaw = '70 - 110';
      defaultValue = 98;
    } else if (contextTag === 'postprandial') {
      normalLow = 70;
      normalHigh = 140;
      elevatedHigh = 200;
      ticks = [70, 140, 200];
      refRangeRaw = '70 - 140';
      defaultValue = 124;
    } else if (contextTag === 'bedtime') {
      normalLow = 80;
      normalHigh = 140;
      elevatedHigh = 180;
      ticks = [80, 140, 180];
      refRangeRaw = '80 - 140';
      defaultValue = 116;
    }

    return {
      id: 'glucose_cgm',
      shortLabel: '血糖 CGM',
      label: `动态血糖 (${unit} · ${deviceLabel})`,
      group: 'metabolic',
      category: 'metabolic',
      metric_code: 'glucose',
      metric_name: device === 'cgm_sensor' ? '动态血糖 (CGM)' : '指尖血糖',
      body_region: 'metabolic',
      unit_raw: 'mg/dL',
      source_device: device,
      device_label: deviceLabel,
      ref_range_raw: refRangeRaw,
      default_context: contextTag,
      min: 40,
      max: 320,
      step: 1,
      decimals: 0,
      defaultValue,
      normalLow,
      normalHigh,
      elevatedHigh,
      quickDeltas: [-10, -1, 1, 10],
      ticks,
      hasClinicalRefRange: true,
    };
  }

  // Default: mmol/L (fingerstick_meter) with dynamic clinical thresholds by contextTag
  const device = sourceDeviceOverride?.trim() || 'fingerstick_meter';
  const deviceLabel = humanDeviceLabel(device);
  let normalLow = 3.9;
  let normalHigh = 11.1;
  let elevatedHigh = 11.1;
  let ticks: readonly number[] = [3.9, 11.1];
  let refRangeRaw = '3.9 - 11.1';
  let defaultValue = 6.2;

  if (contextTag === 'fasting') {
    normalLow = 3.9;
    normalHigh = 6.1;
    elevatedHigh = 7.0;
    ticks = [3.9, 6.1, 7.0];
    refRangeRaw = '3.9 - 6.1';
    defaultValue = 5.6;
  } else if (contextTag === 'postprandial') {
    normalLow = 3.9;
    normalHigh = 7.8;
    elevatedHigh = 11.1;
    ticks = [3.9, 7.8, 11.1];
    refRangeRaw = '3.9 - 7.8';
    defaultValue = 6.8;
  } else if (contextTag === 'bedtime') {
    normalLow = 4.4;
    normalHigh = 7.8;
    elevatedHigh = 10.0;
    ticks = [4.4, 7.8, 10.0];
    refRangeRaw = '4.4 - 7.8';
    defaultValue = 6.4;
  }

  return {
    id: 'glucose_fingerstick',
    shortLabel: '指尖血糖',
    label: `指尖血糖 (${unit} · ${deviceLabel})`,
    group: 'metabolic',
    category: 'metabolic',
    metric_code: 'glucose',
    metric_name: '指尖血糖',
    body_region: 'metabolic',
    unit_raw: 'mmol/L',
    source_device: device,
    device_label: deviceLabel,
    ref_range_raw: refRangeRaw,
    default_context: contextTag,
    min: 2.0,
    max: 16.0,
    step: 0.1,
    decimals: 1,
    defaultValue,
    normalLow,
    normalHigh,
    elevatedHigh,
    quickDeltas: [-0.5, -0.1, 0.1, 0.5],
    ticks,
    hasClinicalRefRange: true,
    customZoneLabels:
      contextTag === 'random' || contextTag === 'unknown'
        ? { high: '偏高' }
        : undefined,
  };
}

export function buildUricAcidPreset(
  unit: UricAcidUnit,
  biologicalSex?: string | null,
): MetricPreset {
  const isFemale = biologicalSex === 'female';

  if (unit === 'mg/dL') {
    const normalLow = isFemale ? 2.6 : 3.5;
    const normalHigh = isFemale ? 6.0 : 7.0;
    const elevatedHigh = isFemale ? 7.0 : 9.0;
    return {
      id: 'uric_acid_home',
      shortLabel: '家用血尿酸',
      label: '家用血尿酸 (mg/dL · 家用尿酸仪)',
      group: 'metabolic',
      category: 'metabolic',
      metric_code: 'uric_acid',
      metric_name: '家用血尿酸',
      body_region: 'metabolic',
      unit_raw: 'mg/dL',
      source_device: 'home_uric_meter',
      device_label: '家用尿酸仪',
      ref_range_raw: `${normalLow.toFixed(1)} - ${normalHigh.toFixed(1)}`,
      default_context: 'fasting',
      min: 2.5,
      max: 15.0,
      step: 0.1,
      decimals: 1,
      defaultValue: isFemale ? 5.2 : 6.0,
      normalLow,
      normalHigh,
      elevatedHigh,
      quickDeltas: [-0.5, -0.1, 0.1, 0.5],
      ticks: [normalLow, normalHigh, elevatedHigh],
      hasClinicalRefRange: true,
      customZoneLabels: {
        low: '偏低',
        normal: '参考范围内',
        elevated: isFemale ? '偏高（超女性参考）' : '偏高（高尿酸）',
        high: isFemale ? '显著偏高（高尿酸）' : '显著偏高',
      },
    };
  }

  // Default: μmol/L (home_uric_meter) matching Chinese home uric acid meters
  const normalLow = isFemale ? 155 : 208;
  const normalHigh = isFemale ? 360 : 420;
  const elevatedHigh = isFemale ? 420 : 540;
  return {
    id: 'uric_acid_home_umol',
    shortLabel: '家用血尿酸',
    label: '家用血尿酸 (μmol/L · 家用尿酸仪)',
    group: 'metabolic',
    category: 'metabolic',
    metric_code: 'uric_acid',
    metric_name: '家用血尿酸',
    body_region: 'metabolic',
    unit_raw: 'μmol/L',
    source_device: 'home_uric_meter',
    device_label: '家用尿酸仪',
    ref_range_raw: `${normalLow} - ${normalHigh}`,
    default_context: 'fasting',
    min: 150,
    max: 900,
    step: 5,
    decimals: 0,
    defaultValue: isFemale ? 310 : 380,
    normalLow,
    normalHigh,
    elevatedHigh,
    quickDeltas: [-50, -10, -1, 1, 10, 50],
    ticks: [normalLow, normalHigh, elevatedHigh],
    hasClinicalRefRange: true,
    customZoneLabels: {
      low: '偏低',
      normal: '参考范围内',
      elevated: isFemale ? '偏高（超女性参考）' : '偏高（高尿酸）',
      high: isFemale ? '显著偏高（高尿酸）' : '显著偏高',
    },
  };
}

export function buildBpSystolicPreset(
  sourceDeviceOverride?: string,
): MetricPreset {
  const device = sourceDeviceOverride?.trim() || 'home_bp_cuff';
  return {
    id: 'bp_sys',
    shortLabel: '高压（收缩压）',
    label: `收缩压 (mmHg · ${humanDeviceLabel(device)})`,
    group: 'cardiovascular',
    category: 'vital',
    metric_code: 'systolic_bp',
    metric_name: '收缩压',
    body_region: 'cardiovascular',
    unit_raw: 'mmHg',
    source_device: device,
    device_label: humanDeviceLabel(device),
    ref_range_raw: '90 - 129',
    default_context: 'resting',
    min: 70,
    max: 210,
    step: 1,
    decimals: 0,
    defaultValue: 122,
    normalLow: 90,
    normalHigh: 129,
    elevatedHigh: 139,
    quickDeltas: [-5, -1, 1, 5],
    ticks: [90, 120, 140],
    hasClinicalRefRange: true,
  };
}

export function buildBpDiastolicPreset(
  sourceDeviceOverride?: string,
): MetricPreset {
  const device = sourceDeviceOverride?.trim() || 'home_bp_cuff';
  return {
    id: 'bp_dia',
    shortLabel: '低压（舒张压）',
    label: `舒张压 (mmHg · ${humanDeviceLabel(device)})`,
    group: 'cardiovascular',
    category: 'vital',
    metric_code: 'diastolic_bp',
    metric_name: '舒张压',
    body_region: 'cardiovascular',
    unit_raw: 'mmHg',
    source_device: device,
    device_label: humanDeviceLabel(device),
    ref_range_raw: '60 - 84',
    default_context: 'resting',
    min: 40,
    max: 130,
    step: 1,
    decimals: 0,
    defaultValue: 78,
    normalLow: 60,
    normalHigh: 84,
    elevatedHigh: 89,
    quickDeltas: [-5, -1, 1, 5],
    ticks: [60, 80, 90],
    hasClinicalRefRange: true,
  };
}

export function buildHeartRatePreset(
  sourceDeviceOverride?: string,
): MetricPreset {
  const device = sourceDeviceOverride?.trim() || 'home_bp_cuff';
  return {
    id: 'heart_rate',
    shortLabel: '脉搏',
    label: `脉搏 (bpm · ${humanDeviceLabel(device)})`,
    group: 'cardiovascular',
    category: 'vital',
    metric_code: 'heart_rate',
    metric_name: '静息脉搏',
    body_region: 'cardiovascular',
    unit_raw: 'bpm',
    source_device: device,
    device_label: humanDeviceLabel(device),
    ref_range_raw: '60 - 100',
    default_context: 'resting',
    min: 40,
    max: 160,
    step: 1,
    decimals: 0,
    defaultValue: 72,
    normalLow: 60,
    normalHigh: 100,
    elevatedHigh: 115,
    quickDeltas: [-5, -1, 1, 5],
    ticks: [60, 100, 120],
    hasClinicalRefRange: true,
  };
}

export function buildTemperaturePreset(
  sourceDeviceOverride?: string,
): MetricPreset {
  const device = sourceDeviceOverride?.trim() || 'digital_thermometer';
  return {
    id: 'temperature',
    shortLabel: '体温',
    label: `体温 (℃ · ${humanDeviceLabel(device)})`,
    group: 'daily',
    category: 'vital',
    metric_code: 'body_temperature',
    metric_name: '体温',
    body_region: 'other',
    unit_raw: '℃',
    source_device: device,
    device_label: humanDeviceLabel(device),
    ref_range_raw: '36.0 - 37.2',
    default_context: 'resting',
    min: 35.0,
    max: 41.0,
    step: 0.1,
    decimals: 1,
    defaultValue: 36.6,
    normalLow: 36.0,
    normalHigh: 37.2,
    elevatedHigh: 38.0,
    quickDeltas: [-0.5, -0.1, 0.1, 0.5],
    ticks: [36.0, 37.2, 38.0],
    hasClinicalRefRange: true,
    customZoneLabels: {
      low: '偏低',
      normal: '正常体温',
      elevated: '低热',
      high: '中/高热',
    },
  };
}

export function buildWeightPreset(sourceDeviceOverride?: string): MetricPreset {
  const device = sourceDeviceOverride?.trim() || 'home_scale';
  return {
    id: 'weight',
    shortLabel: '体重',
    label: `体重 (kg · ${humanDeviceLabel(device)})`,
    group: 'daily',
    category: 'vital',
    metric_code: 'body_weight',
    metric_name: '体重',
    body_region: 'metabolic',
    unit_raw: 'kg',
    source_device: device,
    device_label: humanDeviceLabel(device),
    ref_range_raw: '',
    default_context: 'fasting',
    min: 10.0,
    max: 150.0,
    step: 0.1,
    decimals: 1,
    defaultValue: 65.0,
    normalLow: 45.0,
    normalHigh: 85.0,
    elevatedHigh: 105.0,
    quickDeltas: [-1.0, -0.1, 0.1, 1.0],
    ticks: [40, 70, 100],
    hasClinicalRefRange: false,
  };
}

/**
 * Combined clinical blood pressure staging (China / ACC-aligned home reference):
 * - 显著偏高: >= 140 or >= 90
 * - 偏高（1级）: 130–139 or 85–89
 * - 偏低: < 90 or < 60 (when not concurrently in hypertension range)
 * - 正常高值: 120–129 or 80–84
 * - 正常血压: < 120 and < 80
 */
export function classifyBloodPressure(
  systolic: number,
  diastolic: number,
): BloodPressureClassification {
  const systolicFlag: AbnormalFlag =
    systolic < 90 ? 'low' : systolic >= 130 ? 'high' : 'normal';
  const diastolicFlag: AbnormalFlag =
    diastolic < 60 ? 'low' : diastolic >= 85 ? 'high' : 'normal';

  if (systolic >= 140 || diastolic >= 90) {
    return {
      stageLabel: '显著偏高',
      stageTone: 'abnormal',
      systolicFlag,
      diastolicFlag,
      hint: '收缩压 ≥140 或舒张压 ≥90 mmHg，建议静坐复测并按医嘱随访',
    };
  }
  if (systolic >= 130 || diastolic >= 85) {
    return {
      stageLabel: '偏高（1级）',
      stageTone: 'warning',
      systolicFlag,
      diastolicFlag,
      hint: '收缩压 130–139 或舒张压 85–89 mmHg，建议连续多日晨晚记录观察趋势',
    };
  }
  if (systolic < 90 || diastolic < 60) {
    return {
      stageLabel: '偏低',
      stageTone: 'lavender',
      systolicFlag,
      diastolicFlag,
      hint: '收缩压 <90 或舒张压 <60 mmHg，如伴头晕乏力请及时就医',
    };
  }
  if (systolic >= 120 || diastolic >= 80) {
    return {
      stageLabel: '正常高值',
      stageTone: 'coral',
      systolicFlag,
      diastolicFlag,
      hint: '收缩压 120–129 或舒张压 80–84 mmHg，建议保持规律监测与清淡饮食',
    };
  }
  return {
    stageLabel: '正常血压',
    stageTone: 'sage',
    systolicFlag,
    diastolicFlag,
    hint: '收缩压 <120 且舒张压 <80 mmHg',
  };
}

/**
 * Full registry of metric presets retained for MetricRangeSlider compatibility
 * and historical server series matching via `findPresetForSeries`.
 * Note: `uric_acid_lab` is ONLY for matching historical hospital lab series;
 * daily home capture exclusively displays `HOME_VITAL_CATEGORIES` (5 items).
 */
export const METRIC_PRESETS: readonly MetricPreset[] = [
  buildGlucosePreset('mmol/L', 'fasting'),
  buildGlucosePreset('mg/dL', 'postprandial'),
  buildUricAcidPreset('μmol/L', 'male'),
  buildUricAcidPreset('mg/dL', 'male'),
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
    ref_range_raw: '208 - 420',
    default_context: 'fasting',
    min: 150,
    max: 900,
    step: 5,
    decimals: 0,
    defaultValue: 360,
    normalLow: 208,
    normalHigh: 420,
    elevatedHigh: 540,
    quickDeltas: [-50, -10, 10, 50],
    ticks: [208, 420, 540],
    hasClinicalRefRange: true,
  },
  buildBpSystolicPreset(),
  buildBpDiastolicPreset(),
  buildHeartRatePreset(),
  buildTemperaturePreset(),
  buildWeightPreset(),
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
      zoneLabel: preset.customZoneLabels?.low ?? '偏低',
      zoneTone: 'low',
    };
  }
  if (val <= preset.normalHigh) {
    return {
      abnormal_flag: 'normal',
      zoneLabel: preset.customZoneLabels?.normal ?? '参考范围内',
      zoneTone: 'normal',
    };
  }
  if (val <= preset.elevatedHigh) {
    return {
      abnormal_flag: 'high',
      zoneLabel: preset.customZoneLabels?.elevated ?? '偏高',
      zoneTone: 'elevated',
    };
  }
  return {
    abnormal_flag: 'high',
    zoneLabel: preset.customZoneLabels?.high ?? '显著偏高',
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
