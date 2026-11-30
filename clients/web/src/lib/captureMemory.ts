import {
  mapLegacyPresetToCategory,
  type GlucoseUnit,
  type HomeVitalCategoryId,
  type UricAcidUnit,
} from '@/lib/metricPresets';
import type { ContextTag } from '@/lib/types';

export type CaptureTabMemory = 'document' | 'vital' | 'dose' | 'verify';

export interface MetricEntryMemory {
  value: number;
  contextTag?: ContextTag;
  sourceDevice?: string;
  unitRaw?: string;
  savedAt: string;
}

export interface BloodPressureEntryMemory {
  systolic: number;
  diastolic: number;
  heartRate: number;
  includeHeartRate: boolean;
  contextTag?: ContextTag;
  sourceDevice?: string;
  savedAt: string;
}

export interface PersonCaptureMemory {
  version: 2;
  personId: string;
  lastTab?: CaptureTabMemory;
  lastVitalCategory?: HomeVitalCategoryId;
  lastMetricPresetId?: string;
  lastGlucoseUnit?: GlucoseUnit;
  lastUricAcidUnit?: UricAcidUnit;
  lastMetrics: Record<string, MetricEntryMemory>;
  lastBloodPressure?: BloodPressureEntryMemory;
  lastMedicationPlanId?: string;
  lastMedicationName?: string;
  lastBodyRegion?: string;
  lastEncounterType?: string;
  updatedAt: string;
}

const STORAGE_KEY_V1_PREFIX = 'owncore_capture_memory_v1:';
const STORAGE_KEY_V2_PREFIX = 'owncore_capture_memory_v2:';

function storageKeyV1(personId: string): string {
  return `${STORAGE_KEY_V1_PREFIX}${personId.trim()}`;
}

function storageKeyV2(personId: string): string {
  return `${STORAGE_KEY_V2_PREFIX}${personId.trim()}`;
}

function createEmptyMemory(personId: string): PersonCaptureMemory {
  return {
    version: 2,
    personId,
    lastMetrics: {},
    updatedAt: '',
  };
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function isValidTab(val: unknown): val is CaptureTabMemory {
  return (
    val === 'document' ||
    val === 'vital' ||
    val === 'dose' ||
    val === 'verify'
  );
}

function isValidCategory(val: unknown): val is HomeVitalCategoryId {
  return (
    val === 'glucose' ||
    val === 'blood_pressure' ||
    val === 'uric_acid' ||
    val === 'temperature' ||
    val === 'weight'
  );
}

function parseSafeMetrics(
  rawMetrics: unknown,
): Record<string, MetricEntryMemory> {
  const safeMetrics: Record<string, MetricEntryMemory> = {};
  if (!rawMetrics || typeof rawMetrics !== 'object') return safeMetrics;
  for (const [presetId, item] of Object.entries(
    rawMetrics as Record<string, unknown>,
  )) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<MetricEntryMemory>;
    if (typeof rec.value === 'number' && Number.isFinite(rec.value)) {
      safeMetrics[presetId] = {
        value: rec.value,
        contextTag: rec.contextTag,
        sourceDevice:
          typeof rec.sourceDevice === 'string' ? rec.sourceDevice : undefined,
        unitRaw: typeof rec.unitRaw === 'string' ? rec.unitRaw : undefined,
        savedAt: typeof rec.savedAt === 'string' ? rec.savedAt : '',
      };
    }
  }
  return safeMetrics;
}

function parseSafeBloodPressure(
  rawBp: unknown,
  fallbackMetrics: Record<string, MetricEntryMemory>,
): BloodPressureEntryMemory | undefined {
  if (rawBp && typeof rawBp === 'object') {
    const bp = rawBp as Partial<BloodPressureEntryMemory>;
    if (
      typeof bp.systolic === 'number' &&
      Number.isFinite(bp.systolic) &&
      typeof bp.diastolic === 'number' &&
      Number.isFinite(bp.diastolic)
    ) {
      return {
        systolic: bp.systolic,
        diastolic: bp.diastolic,
        heartRate:
          typeof bp.heartRate === 'number' && Number.isFinite(bp.heartRate)
            ? bp.heartRate
            : 72,
        includeHeartRate: Boolean(bp.includeHeartRate),
        contextTag: bp.contextTag,
        sourceDevice:
          typeof bp.sourceDevice === 'string' ? bp.sourceDevice : undefined,
        savedAt: typeof bp.savedAt === 'string' ? bp.savedAt : '',
      };
    }
  }

  // Graceful v1 migration from separate bp_sys / bp_dia / heart_rate entries
  const sys = fallbackMetrics['bp_sys'];
  const dia = fallbackMetrics['bp_dia'];
  const hr = fallbackMetrics['heart_rate'];
  if (sys || dia) {
    const sysVal = sys?.value ?? 122;
    const diaVal = Math.min(dia?.value ?? 78, sysVal - 10);
    return {
      systolic: sysVal,
      diastolic: diaVal,
      heartRate: hr?.value ?? 72,
      includeHeartRate: Boolean(hr),
      contextTag: sys?.contextTag ?? dia?.contextTag ?? 'resting',
      sourceDevice: sys?.sourceDevice ?? dia?.sourceDevice ?? 'home_bp_cuff',
      savedAt: sys?.savedAt || dia?.savedAt || '',
    };
  }
  return undefined;
}

function writeMemory(
  personId: string,
  memory: PersonCaptureMemory,
): PersonCaptureMemory {
  const normalizedId = personId.trim();
  if (!normalizedId) return createEmptyMemory('');

  const payload: PersonCaptureMemory = {
    ...memory,
    version: 2,
    personId: normalizedId,
    updatedAt: new Date().toISOString(),
  };

  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(storageKeyV2(normalizedId), JSON.stringify(payload));
    } catch {
      // Ignore quota / private browsing errors silently; never log PHI
    }
  }
  return payload;
}

function hydrateFromRaw(
  raw: string,
  normalizedId: string,
): PersonCaptureMemory | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const version = parsed['version'];
    if (version !== 1 && version !== 2) return null;

    // Strict cross-person isolation guard: reject if embedded personId does not match!
    if (parsed['personId'] !== normalizedId) {
      return null;
    }

    const safeMetrics = parseSafeMetrics(parsed['lastMetrics']);
    const lastMetricPresetId =
      typeof parsed['lastMetricPresetId'] === 'string'
        ? parsed['lastMetricPresetId']
        : undefined;

    const lastVitalCategory = isValidCategory(parsed['lastVitalCategory'])
      ? parsed['lastVitalCategory']
      : lastMetricPresetId
        ? mapLegacyPresetToCategory(lastMetricPresetId)
        : undefined;

    const rawGlucoseUnit = parsed['lastGlucoseUnit'];
    const lastGlucoseUnit: GlucoseUnit | undefined =
      rawGlucoseUnit === 'mmol/L' || rawGlucoseUnit === 'mg/dL'
        ? rawGlucoseUnit
        : lastMetricPresetId === 'glucose_cgm'
          ? 'mg/dL'
          : undefined;

    const rawUricUnit = parsed['lastUricAcidUnit'];
    const lastUricAcidUnit: UricAcidUnit | undefined =
      rawUricUnit === 'μmol/L' || rawUricUnit === 'mg/dL'
        ? rawUricUnit
        : undefined;

    return {
      version: 2,
      personId: normalizedId,
      lastTab: isValidTab(parsed['lastTab']) ? parsed['lastTab'] : undefined,
      lastVitalCategory,
      lastMetricPresetId,
      lastGlucoseUnit,
      lastUricAcidUnit,
      lastMetrics: safeMetrics,
      lastBloodPressure: parseSafeBloodPressure(
        parsed['lastBloodPressure'],
        safeMetrics,
      ),
      lastMedicationPlanId:
        typeof parsed['lastMedicationPlanId'] === 'string'
          ? parsed['lastMedicationPlanId']
          : undefined,
      lastMedicationName:
        typeof parsed['lastMedicationName'] === 'string'
          ? parsed['lastMedicationName']
          : undefined,
      lastBodyRegion:
        typeof parsed['lastBodyRegion'] === 'string'
          ? parsed['lastBodyRegion']
          : undefined,
      lastEncounterType:
        typeof parsed['lastEncounterType'] === 'string'
          ? parsed['lastEncounterType']
          : undefined,
      updatedAt:
        typeof parsed['updatedAt'] === 'string' ? parsed['updatedAt'] : '',
    };
  } catch {
    return null;
  }
}

export function readCaptureMemory(personId: string): PersonCaptureMemory {
  const normalizedId = personId.trim();
  if (!normalizedId) return createEmptyMemory('');

  const storage = getSafeStorage();
  if (!storage) return createEmptyMemory(normalizedId);

  try {
    const rawV2 = storage.getItem(storageKeyV2(normalizedId));
    if (rawV2) {
      const hydrated = hydrateFromRaw(rawV2, normalizedId);
      if (hydrated) return hydrated;
    }

    // Graceful read & migration of any existing v1 bucket for the exact same personId
    const rawV1 = storage.getItem(storageKeyV1(normalizedId));
    if (rawV1) {
      const migrated = hydrateFromRaw(rawV1, normalizedId);
      if (migrated) return migrated;
    }

    return createEmptyMemory(normalizedId);
  } catch {
    return createEmptyMemory(normalizedId);
  }
}

export function saveCaptureTabMemory(
  personId: string,
  tab: CaptureTabMemory,
): PersonCaptureMemory {
  const current = readCaptureMemory(personId);
  return writeMemory(personId, {
    ...current,
    lastTab: tab,
  });
}

export function saveVitalCategoryMemory(
  personId: string,
  category: HomeVitalCategoryId,
): PersonCaptureMemory {
  const current = readCaptureMemory(personId);
  return writeMemory(personId, {
    ...current,
    lastVitalCategory: category,
    lastTab: 'vital',
  });
}

export function saveMetricMemory(
  personId: string,
  input: {
    presetId: string;
    category?: HomeVitalCategoryId;
    value: number;
    contextTag?: ContextTag;
    sourceDevice?: string;
    unitRaw?: string;
    glucoseUnit?: GlucoseUnit;
    uricAcidUnit?: UricAcidUnit;
    lastTab?: CaptureTabMemory;
  },
): PersonCaptureMemory {
  const current = readCaptureMemory(personId);
  const nextMetrics: Record<string, MetricEntryMemory> = {
    ...current.lastMetrics,
  };
  if (input.presetId && Number.isFinite(input.value)) {
    nextMetrics[input.presetId] = {
      value: input.value,
      contextTag: input.contextTag,
      sourceDevice: input.sourceDevice,
      unitRaw: input.unitRaw,
      savedAt: new Date().toISOString(),
    };
  }
  return writeMemory(personId, {
    ...current,
    lastTab: input.lastTab ?? 'vital',
    lastVitalCategory:
      input.category ??
      mapLegacyPresetToCategory(input.presetId) ??
      current.lastVitalCategory,
    lastMetricPresetId: input.presetId || current.lastMetricPresetId,
    lastGlucoseUnit: input.glucoseUnit ?? current.lastGlucoseUnit,
    lastUricAcidUnit: input.uricAcidUnit ?? current.lastUricAcidUnit,
    lastMetrics: nextMetrics,
  });
}

export function saveBloodPressureMemory(
  personId: string,
  input: {
    systolic: number;
    diastolic: number;
    heartRate: number;
    includeHeartRate: boolean;
    contextTag?: ContextTag;
    sourceDevice?: string;
    lastTab?: CaptureTabMemory;
  },
): PersonCaptureMemory {
  const current = readCaptureMemory(personId);
  const nowIso = new Date().toISOString();
  const nextMetrics: Record<string, MetricEntryMemory> = {
    ...current.lastMetrics,
    bp_sys: {
      value: input.systolic,
      contextTag: input.contextTag,
      sourceDevice: input.sourceDevice,
      unitRaw: 'mmHg',
      savedAt: nowIso,
    },
    bp_dia: {
      value: input.diastolic,
      contextTag: input.contextTag,
      sourceDevice: input.sourceDevice,
      unitRaw: 'mmHg',
      savedAt: nowIso,
    },
  };
  if (input.includeHeartRate && Number.isFinite(input.heartRate)) {
    nextMetrics['heart_rate'] = {
      value: input.heartRate,
      contextTag: input.contextTag,
      sourceDevice: input.sourceDevice,
      unitRaw: 'bpm',
      savedAt: nowIso,
    };
  }
  return writeMemory(personId, {
    ...current,
    lastTab: input.lastTab ?? 'vital',
    lastVitalCategory: 'blood_pressure',
    lastMetricPresetId: 'bp_sys',
    lastMetrics: nextMetrics,
    lastBloodPressure: {
      systolic: input.systolic,
      diastolic: input.diastolic,
      heartRate: input.heartRate,
      includeHeartRate: input.includeHeartRate,
      contextTag: input.contextTag,
      sourceDevice: input.sourceDevice,
      savedAt: nowIso,
    },
  });
}

export function saveMedicationMemory(
  personId: string,
  input: {
    medicationPlanId?: string;
    medicationName?: string;
    lastTab?: CaptureTabMemory;
  },
): PersonCaptureMemory {
  const current = readCaptureMemory(personId);
  return writeMemory(personId, {
    ...current,
    lastTab: input.lastTab ?? 'dose',
    lastMedicationPlanId:
      input.medicationPlanId ?? current.lastMedicationPlanId,
    lastMedicationName: input.medicationName ?? current.lastMedicationName,
  });
}

export function saveDocumentMemory(
  personId: string,
  input: {
    bodyRegion?: string;
    encounterType?: string;
    lastTab?: CaptureTabMemory;
  },
): PersonCaptureMemory {
  const current = readCaptureMemory(personId);
  return writeMemory(personId, {
    ...current,
    lastTab: input.lastTab ?? 'document',
    lastBodyRegion: input.bodyRegion ?? current.lastBodyRegion,
    lastEncounterType: input.encounterType ?? current.lastEncounterType,
  });
}

export function clearCaptureMemory(personId: string): void {
  const normalizedId = personId.trim();
  if (!normalizedId) return;
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.removeItem(storageKeyV2(normalizedId));
    storage.removeItem(storageKeyV1(normalizedId));
  } catch {
    // Ignore storage access errors silently
  }
}

export function clearAllCaptureMemories(): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (
        key &&
        (key.startsWith(STORAGE_KEY_V2_PREFIX) ||
          key.startsWith(STORAGE_KEY_V1_PREFIX))
      ) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors silently
  }
}
