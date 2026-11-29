import type { ContextTag } from '@/lib/types';

export type CaptureTabMemory = 'document' | 'vital' | 'dose';

export interface MetricEntryMemory {
  value: number;
  contextTag?: ContextTag;
  sourceDevice?: string;
  unitRaw?: string;
  savedAt: string;
}

export interface PersonCaptureMemory {
  version: 1;
  personId: string;
  lastTab?: CaptureTabMemory;
  lastMetricPresetId?: string;
  lastMetrics: Record<string, MetricEntryMemory>;
  lastMedicationPlanId?: string;
  lastMedicationName?: string;
  lastBodyRegion?: string;
  lastEncounterType?: string;
  updatedAt: string;
}

const STORAGE_KEY_PREFIX = 'owncore_capture_memory_v1:';

function storageKey(personId: string): string {
  return `${STORAGE_KEY_PREFIX}${personId.trim()}`;
}

function createEmptyMemory(personId: string): PersonCaptureMemory {
  return {
    version: 1,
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

function writeMemory(personId: string, memory: PersonCaptureMemory): PersonCaptureMemory {
  const normalizedId = personId.trim();
  if (!normalizedId) return createEmptyMemory('');

  const payload: PersonCaptureMemory = {
    ...memory,
    version: 1,
    personId: normalizedId,
    updatedAt: new Date().toISOString(),
  };

  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(storageKey(normalizedId), JSON.stringify(payload));
    } catch {
      // Ignore quota / private browsing errors silently; never log PHI
    }
  }
  return payload;
}

export function readCaptureMemory(personId: string): PersonCaptureMemory {
  const normalizedId = personId.trim();
  if (!normalizedId) return createEmptyMemory('');

  const storage = getSafeStorage();
  if (!storage) return createEmptyMemory(normalizedId);

  try {
    const raw = storage.getItem(storageKey(normalizedId));
    if (!raw) return createEmptyMemory(normalizedId);

    const parsed = JSON.parse(raw) as Partial<PersonCaptureMemory> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== 1 ||
      // Strict cross-person isolation guard: reject if embedded personId does not match!
      parsed.personId !== normalizedId
    ) {
      return createEmptyMemory(normalizedId);
    }

    const safeMetrics: Record<string, MetricEntryMemory> = {};
    if (parsed.lastMetrics && typeof parsed.lastMetrics === 'object') {
      for (const [presetId, item] of Object.entries(parsed.lastMetrics)) {
        if (
          item &&
          typeof item === 'object' &&
          typeof item.value === 'number' &&
          Number.isFinite(item.value)
        ) {
          safeMetrics[presetId] = {
            value: item.value,
            contextTag: item.contextTag,
            sourceDevice: item.sourceDevice,
            unitRaw: item.unitRaw,
            savedAt: typeof item.savedAt === 'string' ? item.savedAt : '',
          };
        }
      }
    }

    return {
      version: 1,
      personId: normalizedId,
      lastTab:
        parsed.lastTab === 'document' ||
        parsed.lastTab === 'vital' ||
        parsed.lastTab === 'dose'
          ? parsed.lastTab
          : undefined,
      lastMetricPresetId:
        typeof parsed.lastMetricPresetId === 'string'
          ? parsed.lastMetricPresetId
          : undefined,
      lastMetrics: safeMetrics,
      lastMedicationPlanId:
        typeof parsed.lastMedicationPlanId === 'string'
          ? parsed.lastMedicationPlanId
          : undefined,
      lastMedicationName:
        typeof parsed.lastMedicationName === 'string'
          ? parsed.lastMedicationName
          : undefined,
      lastBodyRegion:
        typeof parsed.lastBodyRegion === 'string'
          ? parsed.lastBodyRegion
          : undefined,
      lastEncounterType:
        typeof parsed.lastEncounterType === 'string'
          ? parsed.lastEncounterType
          : undefined,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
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

export function saveMetricMemory(
  personId: string,
  input: {
    presetId: string;
    value: number;
    contextTag?: ContextTag;
    sourceDevice?: string;
    unitRaw?: string;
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
    lastMetricPresetId: input.presetId || current.lastMetricPresetId,
    lastMetrics: nextMetrics,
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
    storage.removeItem(storageKey(normalizedId));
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
      if (key && key.startsWith(STORAGE_KEY_PREFIX)) {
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
