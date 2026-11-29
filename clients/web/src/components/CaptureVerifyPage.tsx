import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  Eye,
  FileCheck2,
  FileUp,
  FileWarning,
  History,
  Loader2,
  Pill,
  Plus,
  ShieldAlert,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  MedicationPicker,
  type MedicationSelection,
} from '@/components/MedicationPicker';
import { MetricRangeSlider } from '@/components/MetricRangeSlider';
import {
  AmbientCard,
  Button,
  Card,
  EmptyState,
  FieldLabel,
  INPUT_CLASS,
  InlineAlert,
  InnerCard,
  OfflineBanner,
  PersonAvatar,
  SectionHeader,
  SegmentedTabs,
  StatusPill,
} from '@/components/ui';
import {
  ApiError,
  confirmImportJob,
  createDoseEvent,
  createIdempotencyKey,
  createImportManual,
  createImportMultipart,
  createMedicationPlan,
  createObservation,
  fetchAttachmentBlob,
  getPersonOverview,
  listImports,
  listMedicationPlans,
  normalizeImportEntry,
} from '@/lib/api';
import { getPersonRole } from '@/lib/auth';
import {
  readCaptureMemory,
  saveCaptureTabMemory,
  saveDocumentMemory,
  saveMedicationMemory,
  saveMetricMemory,
  type CaptureTabMemory,
  type PersonCaptureMemory,
} from '@/lib/captureMemory';
import {
  ATTRIBUTION_ROLE_OPTIONS,
  BODY_REGION_OPTIONS,
  ENCOUNTER_TYPE_OPTIONS,
  bodyRegionLabel,
  canManagePerson,
  canWriteDoseOrVitals,
  formatBytes,
  formatDateTime,
  formatShortDate,
  importStatusLabel,
  roleLabel,
  toLocalDatetimeInput,
  toRFC3339FromLocalInput,
  todayDateStr,
} from '@/lib/format';
import {
  METRIC_PRESETS,
  classifyValue,
  findPresetForSeries,
  formatMetricValue,
  getMetricPresetById,
  type MetricPreset,
  type MetricPresetId,
} from '@/lib/metricPresets';
import type {
  AttachmentMeta,
  AttributionRole,
  ContextTag,
  DoseStatus,
  ImportJob,
  MedicationPlan,
  MetricSeries,
  PersonWithGrant,
  SourceViewerTarget,
} from '@/lib/types';
import { cn } from '@/lib/utils';

type VitalTimePreset = 'now' | 'morning' | 'last_evening' | 'custom';
type DoseTimePreset = 'now' | '30m_ago' | 'last_evening' | 'custom';
type DoseScalePreset = 'half' | 'standard' | 'one_half' | 'custom';

interface QuickContextOption {
  value: ContextTag;
  label: string;
}

const VITAL_CONTEXT_PILLS: readonly QuickContextOption[] = [
  { value: 'fasting', label: '空腹' },
  { value: 'postprandial', label: '餐后' },
  { value: 'resting', label: '静息' },
  { value: 'bedtime', label: '睡前' },
  { value: 'random', label: '随机' },
  { value: 'unknown', label: '未知' },
];

const VITAL_TIME_PILLS: readonly { id: VitalTimePreset; label: string }[] = [
  { id: 'now', label: '刚刚' },
  { id: 'morning', label: '今早 07:30' },
  { id: 'last_evening', label: '昨晚 20:00' },
  { id: 'custom', label: '自定义时间' },
];

const DOSE_TIME_PILLS: readonly { id: DoseTimePreset; label: string }[] = [
  { id: 'now', label: '刚刚' },
  { id: '30m_ago', label: '30分钟前' },
  { id: 'last_evening', label: '昨晚' },
  { id: 'custom', label: '自定义' },
];

const FREQUENCY_PILLS: readonly {
  value: 'daily' | 'weekly' | 'prn';
  label: string;
}[] = [
  { value: 'daily', label: '每日' },
  { value: 'weekly', label: '每周' },
  { value: 'prn', label: '按需' },
];

const DOC_CATEGORY_PILLS: readonly {
  id: string;
  label: string;
  encounterType: string;
}[] = [
  { id: 'lab', label: '门诊检验单', encounterType: 'outpatient' },
  { id: 'followup', label: '复查报告', encounterType: 'outpatient' },
  { id: 'rx', label: '处方单', encounterType: 'outpatient' },
  { id: 'exam', label: '体检报告', encounterType: 'physical_exam' },
  { id: 'self', label: '症状自记', encounterType: 'self_record' },
];

interface ObsSubmitDraft {
  personId: string;
  personDisplayName: string;
  idemKey: string;
  preset: MetricPreset;
  valueNum: number;
  contextTag: ContextTag;
  sourceDevice: string;
  refRangeRaw: string;
  sampledAtIso: string;
  notes?: string;
}

interface DoseCheckInDraft {
  personId: string;
  idemKey: string;
  plan: MedicationPlan;
  status: DoseStatus;
  actualTimeIso: string | null;
  actualDose: string;
  actualDoseUnit: string;
  notes?: string;
}

interface PlanCreateDraft {
  personId: string;
  planIdemKey: string;
  doseIdemKey: string;
  medication_name: string;
  dose_amount: string;
  dose_unit: string;
  route: string;
  frequency_type: 'daily' | 'weekly' | 'prn' | 'custom';
  instructions?: string;
  prescriber_name?: string;
  checkInImmediately: boolean;
}

interface DocSubmitDraft {
  personId: string;
  personDisplayName: string;
  idemKey: string;
  file: File | null;
  title: string;
  categoryId: string;
  encounterType: string;
  bodyRegion: string;
  occurredAtIso: string;
  sampledAtIso: string | null;
  extractedName: string;
  complaint: string;
  summary: string;
  audioConsent: boolean;
}

function frequencyShortLabel(freq?: string | null): string {
  switch (freq) {
    case 'daily':
      return '每日';
    case 'weekly':
      return '每周';
    case 'prn':
      return '按需';
    case 'custom':
      return '自定义频次';
    default:
      return freq || '每日';
  }
}

function computeVitalTimeIso(
  preset: VitalTimePreset,
  customLocal: string,
): string {
  const now = new Date();
  if (preset === 'now') return now.toISOString();
  if (preset === 'morning') {
    const d = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      7,
      30,
      0,
    );
    return d.toISOString();
  }
  if (preset === 'last_evening') {
    const d = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 1,
      20,
      0,
      0,
    );
    return d.toISOString();
  }
  return toRFC3339FromLocalInput(customLocal);
}

function computeDoseTimeIso(
  preset: DoseTimePreset,
  customLocal: string,
): string {
  const now = new Date();
  if (preset === 'now') return now.toISOString();
  if (preset === '30m_ago') {
    return new Date(now.getTime() - 30 * 60 * 1000).toISOString();
  }
  if (preset === 'last_evening') {
    const d = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 1,
      20,
      0,
      0,
    );
    return d.toISOString();
  }
  return toRFC3339FromLocalInput(customLocal);
}

function computeScaledDose(baseDose: string, multiplier: number): string | null {
  const parsed = Number(baseDose.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const scaled = Number((parsed * multiplier).toFixed(2));
  return String(scaled);
}

function findLatestOverviewPoint(
  seriesList: MetricSeries[] | undefined,
  preset: MetricPreset,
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
    const matched = findPresetForSeries(
      s.metric_code,
      s.unit_raw,
      s.source_device,
    );
    if (!matched || matched.id !== preset.id) continue;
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

function resolvePresetSeed(
  preset: MetricPreset,
  memory: PersonCaptureMemory,
  seriesList?: MetricSeries[],
): {
  value: number;
  previousValue: number | null;
  previousLabel: string | null;
  contextTag: ContextTag;
  sourceDevice: string;
} {
  const memEntry = memory.lastMetrics[preset.id];
  if (memEntry && Number.isFinite(memEntry.value)) {
    return {
      value: memEntry.value,
      previousValue: memEntry.value,
      previousLabel: memEntry.savedAt
        ? formatShortDate(memEntry.savedAt)
        : '上次录入',
      contextTag: memEntry.contextTag ?? preset.default_context,
      sourceDevice: memEntry.sourceDevice || preset.source_device,
    };
  }

  const latestPt = findLatestOverviewPoint(seriesList, preset);
  if (latestPt) {
    return {
      value: latestPt.value,
      previousValue: latestPt.value,
      previousLabel: formatShortDate(latestPt.sampledAt),
      contextTag: latestPt.contextTag || preset.default_context,
      sourceDevice: latestPt.sourceDevice || preset.source_device,
    };
  }

  return {
    value: preset.defaultValue,
    previousValue: null,
    previousLabel: null,
    contextTag: preset.default_context,
    sourceDevice: preset.source_device,
  };
}

function parseCandidatePayload(job: ImportJob): Record<string, unknown> {
  if (job.candidate_payload && typeof job.candidate_payload === 'object') {
    return job.candidate_payload;
  }
  if (job.candidate_payload_json) {
    try {
      const parsed = JSON.parse(job.candidate_payload_json) as unknown;
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function readStringField(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  return typeof val === 'string' ? val : '';
}

function InlineAttachmentPreview({
  personId,
  attachment,
  title,
  onOpenFull,
}: {
  personId: string;
  attachment: AttachmentMeta;
  title: string;
  onOpenFull: () => void;
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState<string>(attachment.mime_type);
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let activeUrl: string | null = null;
    setLoading(true);
    setErrMsg(null);
    setBlobUrl(null);
    setTextPreview(null);

    fetchAttachmentBlob(personId, attachment.id, controller.signal)
      .then(async (res) => {
        if (controller.signal.aborted) return;
        activeUrl = URL.createObjectURL(res.blob);
        setMimeType(res.mimeType);
        if (res.mimeType.startsWith('text/') && res.mimeType !== 'text/html') {
          const text = await res.blob.text();
          if (!controller.signal.aborted) setTextPreview(text.slice(0, 1200));
        }
        if (!controller.signal.aborted) {
          setBlobUrl(activeUrl);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoading(false);
        setErrMsg(err instanceof ApiError ? err.message : '原件预览加载失败');
      });

    return () => {
      controller.abort();
      if (activeUrl) {
        URL.revokeObjectURL(activeUrl);
      }
    };
  }, [personId, attachment.id]);

  return (
    <InnerCard className="p-3.5">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-foreground">
            {attachment.original_filename}
          </p>
          <p className="text-[11px] text-muted-foreground tabular-nums">
            {mimeType} · {formatBytes(attachment.size_bytes)}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={onOpenFull}
          className="shrink-0 whitespace-nowrap"
        >
          <Eye className="h-3.5 w-3.5 stroke-[1.6]" />
          <span>放大原件</span>
        </Button>
      </div>

      {loading && (
        <div className="flex h-36 items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-accent-lavender" />
          <span>鉴权拉取原件预览...</span>
        </div>
      )}

      {errMsg && <InlineAlert tone="error" message={errMsg} />}

      {!loading && !errMsg && blobUrl && (
        <>
          {mimeType.startsWith('image/') ? (
            <img
              src={blobUrl}
              alt={title}
              className="max-h-56 w-full rounded-xl border border-border bg-surface-subtle/50 object-contain p-1.5"
            />
          ) : mimeType === 'application/pdf' ? (
            <iframe
              src={blobUrl}
              title={title}
              className="h-56 w-full rounded-xl border border-border bg-card"
            />
          ) : textPreview !== null ? (
            <pre className="max-h-48 overflow-auto rounded-xl border border-border bg-surface-subtle/60 p-3 font-mono text-[11px] whitespace-pre-wrap text-foreground">
              {textPreview}
            </pre>
          ) : (
            <p className="rounded-xl border border-border bg-surface-subtle/60 p-3 text-xs text-muted-foreground">
              已安全加密/私存原件，点击「放大原件」可下载查看。
            </p>
          )}
        </>
      )}
    </InnerCard>
  );
}

export function CaptureVerifyPage({
  person,
  onOpenSource,
}: {
  person: PersonWithGrant;
  onOpenSource: (target: SourceViewerTarget) => void;
}) {
  const queryClient = useQueryClient();
  const role = getPersonRole(person);
  const canManage = canManagePerson(role);
  const canWrite = canWriteDoseOrVitals(role);
  const verifySectionRef = useRef<HTMLDivElement | null>(null);
  const personIdRef = useRef(person.id);
  personIdRef.current = person.id;

  // Per-person local capture memory (strictly isolated by person.id)
  const [captureMem, setCaptureMem] = useState<PersonCaptureMemory>(() =>
    readCaptureMemory(person.id),
  );
  const [mode, setMode] = useState<CaptureTabMemory>(
    () => readCaptureMemory(person.id).lastTab ?? 'vital',
  );

  // Persistent Idempotency-Keys per draft (reused on retry after offline/network error!)
  const [obsIdemKey, setObsIdemKey] = useState<string>(createIdempotencyKey);
  const [doseIdemKey, setDoseIdemKey] = useState<string>(createIdempotencyKey);
  const [planIdemKey, setPlanIdemKey] = useState<string>(createIdempotencyKey);
  const [planDoseIdemKey, setPlanDoseIdemKey] = useState<string>(
    createIdempotencyKey,
  );
  const [docIdemKey, setDocIdemKey] = useState<string>(createIdempotencyKey);

  // Saved failed drafts for honest offline idempotent retry
  const [failedObsDraft, setFailedObsDraft] =
    useState<ObsSubmitDraft | null>(null);
  const [failedDoseDraft, setFailedDoseDraft] =
    useState<DoseCheckInDraft | null>(null);
  const [failedPlanDraft, setFailedPlanDraft] =
    useState<PlanCreateDraft | null>(null);
  const [failedDocDraft, setFailedDocDraft] =
    useState<DocSubmitDraft | null>(null);

  const [captureBanner, setCaptureBanner] = useState<{
    tone: 'success' | 'warning' | 'error' | 'info' | 'offline';
    title?: string;
    text: string;
    retryTarget?: 'vital' | 'dose' | 'plan' | 'document';
  } | null>(null);

  // --- Mode A: 记数值 (Color-Zoned Slider + Per-Person Last-Value Memory) ---
  const initialPreset = useMemo(
    () =>
      getMetricPresetById(readCaptureMemory(person.id).lastMetricPresetId) ??
      METRIC_PRESETS[0]!,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [presetId, setPresetId] = useState<MetricPresetId>(initialPreset.id);
  const [obsNumValue, setObsNumValue] = useState<number>(() => {
    const seed = resolvePresetSeed(initialPreset, readCaptureMemory(person.id));
    return seed.value;
  });
  const [obsContext, setObsContext] = useState<ContextTag>(() => {
    const seed = resolvePresetSeed(initialPreset, readCaptureMemory(person.id));
    return seed.contextTag;
  });
  const [obsDevice, setObsDevice] = useState<string>(() => {
    const seed = resolvePresetSeed(initialPreset, readCaptureMemory(person.id));
    return seed.sourceDevice;
  });
  const [obsRefRange, setObsRefRange] = useState<string>(
    initialPreset.ref_range_raw,
  );
  const [vitalTimePreset, setVitalTimePreset] =
    useState<VitalTimePreset>('now');
  const [obsCustomTime, setObsCustomTime] = useState<string>(() =>
    toLocalDatetimeInput(),
  );
  const [obsNotes, setObsNotes] = useState('');
  const [vitalMoreOpen, setVitalMoreOpen] = useState(false);
  const vitalTouchedRef = useRef(false);

  // --- Mode B: 记用药 (1-Tap Active Meds + Built-In 32-Drug MedicationPicker) ---
  const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null);
  const [doseScale, setDoseScale] = useState<DoseScalePreset>('standard');
  const [doseCustomAmount, setDoseCustomAmount] = useState('');
  const [doseCustomUnit, setDoseCustomUnit] = useState('');
  const [doseTimePreset, setDoseTimePreset] = useState<DoseTimePreset>('now');
  const [doseCustomTime, setDoseCustomTime] = useState<string>(() =>
    toLocalDatetimeInput(),
  );
  const [doseAdjustNotes, setDoseAdjustNotes] = useState('');
  const [activeCheckInPlanId, setActiveCheckInPlanId] = useState<string | null>(
    null,
  );

  // Picker selection -> compact confirmation InnerCard
  const [pickedMed, setPickedMed] = useState<MedicationSelection | null>(null);
  const [pickedDoseAmount, setPickedDoseAmount] = useState('');
  const [pickedDoseUnit, setPickedDoseUnit] = useState('mg');
  const [pickedCustomDoseMode, setPickedCustomDoseMode] = useState(false);
  const [pickedFrequency, setPickedFrequency] = useState<
    'daily' | 'weekly' | 'prn' | 'custom'
  >('daily');
  const [pickedInstructions, setPickedInstructions] = useState('');
  const [pickedPrescriber, setPickedPrescriber] = useState('');
  const [pickedMoreOpen, setPickedMoreOpen] = useState(false);

  // --- Mode C: 拍资料 (Progressive Disclosure) ---
  const [docFile, setDocFile] = useState<File | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [docCategoryId, setDocCategoryId] = useState<string>('lab');
  const [docTitle, setDocTitle] = useState('');
  const [docTitleTouched, setDocTitleTouched] = useState(false);
  const [docEncounterType, setDocEncounterType] = useState(
    () => readCaptureMemory(person.id).lastEncounterType || 'outpatient',
  );
  const [docBodyRegion, setDocBodyRegion] = useState(
    () => readCaptureMemory(person.id).lastBodyRegion || 'metabolic',
  );
  const [docOccurredAt, setDocOccurredAt] = useState(() =>
    toLocalDatetimeInput(),
  );
  const [docSampledAt, setDocSampledAt] = useState('');
  const [docExtractedName, setDocExtractedName] = useState('');
  const [docComplaint, setDocComplaint] = useState('');
  const [docSummary, setDocSummary] = useState('');
  const [docAudioConsent, setDocAudioConsent] = useState(false);
  const [docMoreOpen, setDocMoreOpen] = useState(false);

  // --- Source Verification Queue ---
  const [showAllJobs, setShowAllJobs] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [confirmTitle, setConfirmTitle] = useState('');
  const [confirmType, setConfirmType] = useState('outpatient');
  const [confirmRegion, setConfirmRegion] = useState('metabolic');
  const [confirmOccurredAt, setConfirmOccurredAt] = useState('');
  const [confirmSampledAt, setConfirmSampledAt] = useState('');
  const [confirmAttribution, setConfirmAttribution] =
    useState<AttributionRole>('clinician_opinion');
  const [confirmPageNumber, setConfirmPageNumber] = useState('1');
  const [confirmComplaint, setConfirmComplaint] = useState('');
  const [confirmSummary, setConfirmSummary] = useState('');
  const [ackNameMismatch, setAckNameMismatch] = useState(false);
  const [verifyFeedback, setVerifyFeedback] = useState<{
    tone: 'success' | 'error' | 'warning';
    text: string;
  } | null>(null);

  // Queries (shared cache with Overview & AppShell!)
  const overviewQuery = useQuery({
    queryKey: ['person', person.id, 'overview'],
    queryFn: ({ signal }) => getPersonOverview(person.id, signal),
  });

  const importsQuery = useQuery({
    queryKey: ['person', person.id, 'imports'],
    queryFn: ({ signal }) => listImports(person.id, signal),
  });

  const medPlansQuery = useQuery({
    queryKey: ['person', person.id, 'medication-plans'],
    queryFn: ({ signal }) => listMedicationPlans(person.id, signal),
  });

  // Strictly person-scoped capture memory (never reads previous person's memory during person switch)
  const scopedMem = useMemo(
    () =>
      captureMem.personId === person.id
        ? captureMem
        : readCaptureMemory(person.id),
    [captureMem, person.id],
  );

  const activePreset = useMemo(
    () => getMetricPresetById(presetId) ?? METRIC_PRESETS[0]!,
    [presetId],
  );

  // Guard overview series strictly to current person.id to prevent cross-person leakage
  const safeOverviewSeries = useMemo(() => {
    if (
      !overviewQuery.data ||
      overviewQuery.data.person.id !== person.id
    ) {
      return undefined;
    }
    return overviewQuery.data.metric_series;
  }, [overviewQuery.data, person.id]);

  // Reset per-person state & load this person's isolated capture memory whenever person switches
  useEffect(() => {
    const mem = readCaptureMemory(person.id);
    setCaptureMem(mem);
    setMode(mem.lastTab ?? 'vital');

    const nextPreset =
      getMetricPresetById(mem.lastMetricPresetId) ?? METRIC_PRESETS[0]!;
    setPresetId(nextPreset.id);
    const seed = resolvePresetSeed(nextPreset, mem);
    setObsNumValue(seed.value);
    setObsContext(seed.contextTag);
    setObsDevice(seed.sourceDevice);
    setObsRefRange(nextPreset.ref_range_raw);
    setVitalTimePreset('now');
    setObsCustomTime(toLocalDatetimeInput());
    setObsNotes('');
    setVitalMoreOpen(false);
    vitalTouchedRef.current = false;

    setExpandedPlanId(null);
    setActiveCheckInPlanId(null);
    setPickedMed(null);
    setPickedMoreOpen(false);
    setFailedObsDraft(null);
    setFailedDoseDraft(null);
    setFailedPlanDraft(null);
    setFailedDocDraft(null);

    setDocFile(null);
    setDocTitle('');
    setDocTitleTouched(false);
    setDocCategoryId('lab');
    setDocBodyRegion(mem.lastBodyRegion || 'metabolic');
    setDocEncounterType(mem.lastEncounterType || 'outpatient');
    setDocOccurredAt(toLocalDatetimeInput());
    setDocSampledAt('');
    setDocExtractedName('');
    setDocComplaint('');
    setDocSummary('');
    setDocAudioConsent(false);
    setDocMoreOpen(false);

    setSelectedJobId(null);
    setAckNameMismatch(false);
    setVerifyFeedback(null);
    setCaptureBanner(null);

    setObsIdemKey(createIdempotencyKey());
    setDoseIdemKey(createIdempotencyKey());
    setPlanIdemKey(createIdempotencyKey());
    setPlanDoseIdemKey(createIdempotencyKey());
    setDocIdemKey(createIdempotencyKey());
  }, [person.id]);

  // If no local memory exists yet for current preset, hydrate from overview's latest point once loaded
  useEffect(() => {
    // Guard against stale captureMem / activePreset on the exact render commit where person.id switches
    if (captureMem.personId !== person.id) return;
    if (vitalTouchedRef.current) return;
    if (scopedMem.lastMetrics[activePreset.id]) return;
    const latestPt = findLatestOverviewPoint(safeOverviewSeries, activePreset);
    if (!latestPt) return;
    setObsNumValue(latestPt.value);
    setObsContext(latestPt.contextTag || activePreset.default_context);
    setObsDevice(latestPt.sourceDevice || activePreset.source_device);
  }, [person.id, captureMem.personId, safeOverviewSeries, activePreset, scopedMem]);

  const currentSeed = useMemo(
    () => resolvePresetSeed(activePreset, scopedMem, safeOverviewSeries),
    [activePreset, scopedMem, safeOverviewSeries],
  );

  const liveClassification = useMemo(
    () => classifyValue(activePreset, obsNumValue),
    [activePreset, obsNumValue],
  );

  const allPlans = useMemo(
    () => medPlansQuery.data?.items ?? [],
    [medPlansQuery.data],
  );

  const sortedActivePlans = useMemo(() => {
    const active = allPlans.filter((p) => p.status === 'active');
    const lastId = scopedMem.lastMedicationPlanId;
    if (!lastId) return active;
    return [...active].sort((a, b) => {
      if (a.id === lastId && b.id !== lastId) return -1;
      if (b.id === lastId && a.id !== lastId) return 1;
      return 0;
    });
  }, [allPlans, scopedMem.lastMedicationPlanId]);

  const normalizedJobs = useMemo(
    () => (importsQuery.data?.items ?? []).map(normalizeImportEntry),
    [importsQuery.data],
  );

  const pendingJobs = useMemo(
    () =>
      normalizedJobs.filter(
        (entry) =>
          entry.import_job.status === 'needs_review' ||
          entry.import_job.status === 'queued' ||
          entry.import_job.status === 'processing',
      ),
    [normalizedJobs],
  );

  const visibleJobs = showAllJobs ? normalizedJobs : pendingJobs;

  const selectedEntry = useMemo(() => {
    if (visibleJobs.length === 0) return null;
    return (
      visibleJobs.find((e) => e.import_job.id === selectedJobId) ??
      visibleJobs[0] ??
      null
    );
  }, [visibleJobs, selectedJobId]);

  // Populate confirmation editor whenever selected import job changes
  useEffect(() => {
    if (!selectedEntry) return;
    const job = selectedEntry.import_job;
    const payload = parseCandidatePayload(job);
    setConfirmTitle(
      readStringField(payload, 'title') ||
        selectedEntry.attachment?.original_filename ||
        '门诊检查与资料记录',
    );
    setConfirmType(readStringField(payload, 'encounter_type') || 'outpatient');
    setConfirmRegion(readStringField(payload, 'body_region') || 'metabolic');
    const occ = readStringField(payload, 'occurred_at') || job.created_at;
    setConfirmOccurredAt(toLocalDatetimeInput(new Date(occ)));
    const samp = readStringField(payload, 'sampled_at');
    setConfirmSampledAt(samp ? toLocalDatetimeInput(new Date(samp)) : '');
    setConfirmAttribution(
      (readStringField(payload, 'attribution_role') as AttributionRole) ||
        'clinician_opinion',
    );
    setConfirmPageNumber('1');
    setConfirmComplaint(readStringField(payload, 'chief_complaint'));
    setConfirmSummary(readStringField(payload, 'summary'));
    setAckNameMismatch(false);
    setVerifyFeedback(null);
  }, [selectedEntry?.import_job.id]);

  function handleTabChange(nextTab: CaptureTabMemory) {
    setMode(nextTab);
    setCaptureBanner(null);
    const updated = saveCaptureTabMemory(person.id, nextTab);
    setCaptureMem(updated);
  }

  function handleMetricPresetSelect(nextPreset: MetricPreset) {
    setPresetId(nextPreset.id);
    vitalTouchedRef.current = false;
    const seed = resolvePresetSeed(
      nextPreset,
      scopedMem,
      safeOverviewSeries,
    );
    setObsNumValue(seed.value);
    setObsContext(seed.contextTag);
    setObsDevice(seed.sourceDevice);
    setObsRefRange(nextPreset.ref_range_raw);
    setCaptureBanner(null);
    setObsIdemKey(createIdempotencyKey());
  }

  function openPlanAdjust(plan: MedicationPlan) {
    if (expandedPlanId === plan.id) {
      setExpandedPlanId(null);
      return;
    }
    setExpandedPlanId(plan.id);
    setDoseScale('standard');
    setDoseCustomAmount(plan.dose_amount);
    setDoseCustomUnit(plan.dose_unit);
    setDoseTimePreset('now');
    setDoseCustomTime(toLocalDatetimeInput());
    setDoseAdjustNotes('');
  }

  function handlePickMedication(selection: MedicationSelection) {
    setPickedMed(selection);
    setPickedDoseAmount(
      selection.dose_amount || selection.common_doses[0] || '',
    );
    setPickedDoseUnit(selection.dose_unit || 'mg');
    setPickedCustomDoseMode(
      selection.source === 'custom' || selection.common_doses.length === 0,
    );
    setPickedFrequency(selection.frequency_type || 'daily');
    setPickedInstructions(selection.instructions || '');
    setPickedPrescriber(selection.existing_plan?.prescriber_name || '');
    setPickedMoreOpen(false);
    setPlanIdemKey(createIdempotencyKey());
    setPlanDoseIdemKey(createIdempotencyKey());
    setCaptureBanner(null);
  }

  function handleSelectDocFile(file: File | null) {
    setDocFile(file);
    setDocAudioConsent(false);
    if (file && !docTitleTouched && !docTitle.trim()) {
      setDocTitle(file.name.replace(/\.[^.]+$/, ''));
    }
    setDocIdemKey(createIdempotencyKey());
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    handleSelectDocFile(e.target.files?.[0] ?? null);
    e.target.value = '';
  }

  function handleDropzoneDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setIsDraggingFile(false);
    const dropped = e.dataTransfer.files?.[0] ?? null;
    if (dropped) {
      handleSelectDocFile(dropped);
    }
  }

  function handleSelectDocCategory(catId: string) {
    const cat = DOC_CATEGORY_PILLS.find((c) => c.id === catId);
    if (!cat) return;
    setDocCategoryId(cat.id);
    setDocEncounterType(cat.encounterType);
    if (!docTitleTouched && !docFile) {
      setDocTitle(cat.label);
    }
  }

  // --- Mutations (all capture immutable submitted personId & fields to guarantee zero cross-person leaks) ---

  const obsMutation = useMutation({
    mutationFn: async (draft: ObsSubmitDraft) => {
      const formattedVal = formatMetricValue(draft.preset, draft.valueNum);
      const cls = classifyValue(draft.preset, draft.valueNum);
      return createObservation(
        draft.personId,
        {
          category: draft.preset.category,
          metric_code: draft.preset.metric_code,
          metric_name: draft.preset.metric_name,
          body_region: draft.preset.body_region,
          value_raw: formattedVal,
          value_num: draft.valueNum,
          unit_raw: draft.preset.unit_raw,
          ref_range_raw: draft.refRangeRaw,
          abnormal_flag: cls.abnormal_flag,
          sampled_at: draft.sampledAtIso,
          sampled_tz:
            Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
          source_device: draft.sourceDevice,
          context_tag: draft.contextTag,
          occurred_at: draft.sampledAtIso,
          notes: draft.notes,
        },
        draft.idemKey,
      );
    },
    onSuccess: (created, draft) => {
      const targetPersonId = created.person_id || draft.personId;
      void queryClient.invalidateQueries({
        queryKey: ['person', targetPersonId],
      });
      const savedMem = saveMetricMemory(targetPersonId, {
        presetId: draft.preset.id,
        value: draft.valueNum,
        contextTag: draft.contextTag,
        sourceDevice: draft.sourceDevice,
        unitRaw: draft.preset.unit_raw,
        lastTab: 'vital',
      });
      if (targetPersonId !== personIdRef.current) return;
      setCaptureMem(savedMem);
      setFailedObsDraft(null);
      setObsIdemKey(createIdempotencyKey());
      setObsNotes('');
      setVitalTimePreset('now');
      vitalTouchedRef.current = false;
      setCaptureBanner({
        tone: 'success',
        title: '指标读数已保存',
        text: `已为「${draft.personDisplayName}」记录 ${created.metric_name} ${created.value_raw} ${created.unit_raw}，并按原单位分轨更新趋势图。下次打开将自动记忆本次数值。`,
      });
    },
    onError: (err: unknown, draft) => {
      if (draft.personId !== personIdRef.current) return;
      if (err instanceof ApiError && err.isNetworkError) {
        // Keep exact obsIdemKey & draft so retry is strictly idempotent!
        setFailedObsDraft(draft);
        setCaptureBanner({
          tone: 'offline',
          title: '未上传：无法连接本地 healthd',
          text: `已保留当前数值与幂等键（${draft.idemKey.slice(0, 8)}...），网络恢复后点击重试不会重复入库。`,
          retryTarget: 'vital',
        });
      } else {
        setCaptureBanner({
          tone: 'error',
          text: err instanceof ApiError ? err.message : '保存指标读数失败。',
        });
      }
    },
  });

  const doseMutation = useMutation({
    mutationFn: async (draft: DoseCheckInDraft) => {
      setActiveCheckInPlanId(draft.plan.id);
      return createDoseEvent(
        draft.personId,
        {
          medication_plan_id: draft.plan.id,
          status: draft.status,
          actual_time: draft.actualTimeIso,
          actual_dose: draft.actualDose || undefined,
          actual_dose_unit: draft.actualDoseUnit || undefined,
          occurred_at: draft.actualTimeIso ?? new Date().toISOString(),
          notes: draft.notes?.trim() || undefined,
        },
        draft.idemKey,
      );
    },
    onSuccess: (created, draft) => {
      const targetPersonId =
        created.person_id || draft.plan.person_id || draft.personId;
      void queryClient.invalidateQueries({
        queryKey: ['person', targetPersonId],
      });
      const savedMem = saveMedicationMemory(targetPersonId, {
        medicationPlanId: draft.plan.id,
        medicationName: draft.plan.medication_name,
        lastTab: 'dose',
      });
      if (targetPersonId !== personIdRef.current) return;
      setCaptureMem(savedMem);
      setDoseIdemKey(createIdempotencyKey());
      setFailedDoseDraft(null);
      setActiveCheckInPlanId(null);
      setExpandedPlanId(null);
      setDoseAdjustNotes('');

      if (draft.status === 'skipped') {
        setCaptureBanner({
          tone: 'info',
          title: `已记录「${draft.plan.medication_name}」本次跳过`,
          text: '已如实保存跳过记录。如需补服或调整时间请咨询医生，系统绝不自动建议补服剂量。',
        });
      } else if (draft.status === 'backfilled') {
        setCaptureBanner({
          tone: 'success',
          title: `已补记「${draft.plan.medication_name}」服药`,
          text: `已记录补记剂量 ${draft.actualDose} ${draft.actualDoseUnit}，并同步更新至指标趋势图的服药时间轨。`,
        });
      } else {
        setCaptureBanner({
          tone: 'success',
          title: `已完成「${draft.plan.medication_name}」服药打卡`,
          text: `已记录本次已用 ${draft.actualDose} ${draft.actualDoseUnit}，实际服药与处方计划独立存储。`,
        });
      }
    },
    onError: (err: unknown, draft) => {
      if (draft.personId !== personIdRef.current) return;
      setActiveCheckInPlanId(null);
      if (err instanceof ApiError && err.isNetworkError) {
        setFailedDoseDraft(draft);
        setCaptureBanner({
          tone: 'offline',
          title: '未上传：无法连接本地 healthd',
          text: `已保留「${draft.plan.medication_name}」本次打卡与幂等键（${draft.idemKey.slice(0, 8)}...），恢复连接后可安全重试。`,
          retryTarget: 'dose',
        });
      } else {
        setCaptureBanner({
          tone: 'error',
          text: err instanceof ApiError ? err.message : '保存服药打卡失败。',
        });
      }
    },
  });

  const createPlanMutation = useMutation({
    mutationFn: async (draft: PlanCreateDraft) => {
      const createdPlan = await createMedicationPlan(
        draft.personId,
        {
          medication_name: draft.medication_name,
          dose_amount: draft.dose_amount,
          dose_unit: draft.dose_unit,
          route: draft.route,
          frequency_type: draft.frequency_type,
          instructions: draft.instructions?.trim() || undefined,
          prescriber_name: draft.prescriber_name?.trim() || undefined,
          is_prescription: true,
          start_date: todayDateStr(),
        },
        draft.planIdemKey,
      );

      if (draft.checkInImmediately) {
        const nowIso = new Date().toISOString();
        await createDoseEvent(
          draft.personId,
          {
            medication_plan_id: createdPlan.id,
            status: 'taken',
            actual_time: nowIso,
            actual_dose: createdPlan.dose_amount,
            actual_dose_unit: createdPlan.dose_unit,
            occurred_at: nowIso,
          },
          draft.doseIdemKey,
        );
      }

      return { createdPlan, checkedIn: draft.checkInImmediately };
    },
    onSuccess: ({ createdPlan, checkedIn }, draft) => {
      const targetPersonId = createdPlan.person_id || draft.personId;
      void queryClient.invalidateQueries({
        queryKey: ['person', targetPersonId],
      });
      const savedMem = saveMedicationMemory(targetPersonId, {
        medicationPlanId: createdPlan.id,
        medicationName: createdPlan.medication_name,
        lastTab: 'dose',
      });
      if (targetPersonId !== personIdRef.current) return;
      setCaptureMem(savedMem);
      setPlanIdemKey(createIdempotencyKey());
      setPlanDoseIdemKey(createIdempotencyKey());
      setFailedPlanDraft(null);
      setPickedMed(null);
      setPickedMoreOpen(false);
      setCaptureBanner({
        tone: 'success',
        title: checkedIn
          ? `已加入「${createdPlan.medication_name}」并完成首次打卡`
          : `已加入在用药物计划「${createdPlan.medication_name}」`,
        text: checkedIn
          ? `已建立在用计划（${createdPlan.dose_amount} ${createdPlan.dose_unit}）并记录本次「已用」，后续可在上方一键打卡。`
          : `已建立在用计划（${createdPlan.dose_amount} ${createdPlan.dose_unit}），已置顶显示在「正在服用」卡片中。`,
      });
    },
    onError: (err: unknown, draft) => {
      if (draft.personId !== personIdRef.current) return;
      if (err instanceof ApiError && err.isNetworkError) {
        setFailedPlanDraft(draft);
        setCaptureBanner({
          tone: 'offline',
          title: '未上传：无法连接本地 healthd',
          text: `已保留「${draft.medication_name}」用药草稿与幂等键（${draft.planIdemKey.slice(0, 8)}...），网络恢复后点击重试不会重复建档。`,
          retryTarget: 'plan',
        });
      } else {
        setCaptureBanner({
          tone: 'error',
          text: err instanceof ApiError ? err.message : '新增用药计划失败。',
        });
      }
    },
  });

  const docMutation = useMutation({
    mutationFn: async (draft: DocSubmitDraft) => {
      const catLabel =
        DOC_CATEGORY_PILLS.find((c) => c.id === draft.categoryId)?.label ??
        '门诊检查资料';
      const resolvedTitle =
        draft.title.trim() || (draft.file ? draft.file.name : catLabel);

      if (draft.file) {
        const fd = new FormData();
        fd.append('file', draft.file);
        fd.append('title', resolvedTitle);
        fd.append('encounter_type', draft.encounterType);
        fd.append('body_region', draft.bodyRegion);
        fd.append('occurred_at', draft.occurredAtIso);
        if (draft.sampledAtIso) fd.append('sampled_at', draft.sampledAtIso);
        if (draft.complaint.trim()) {
          fd.append('chief_complaint', draft.complaint.trim());
        }
        if (draft.summary.trim()) fd.append('summary', draft.summary.trim());
        if (draft.extractedName.trim()) {
          fd.append('extracted_patient_name', draft.extractedName.trim());
        }
        const isAudio = draft.file.type.startsWith('audio/');
        fd.append(
          'job_type',
          isAudio
            ? 'audio_transcript'
            : draft.file.type === 'application/pdf'
              ? 'pdf_text'
              : 'ocr_image',
        );
        if (isAudio) {
          fd.append('consent_recorded', draft.audioConsent ? 'true' : 'false');
        }
        return createImportMultipart(draft.personId, fd, draft.idemKey);
      }

      return createImportManual(
        draft.personId,
        {
          title: resolvedTitle,
          encounter_type: draft.encounterType,
          body_region: draft.bodyRegion,
          occurred_at: draft.occurredAtIso,
          sampled_at: draft.sampledAtIso,
          chief_complaint: draft.complaint.trim() || undefined,
          summary: draft.summary.trim() || undefined,
          extracted_patient_name: draft.extractedName.trim() || undefined,
          job_type: 'manual_capture',
        },
        draft.idemKey,
      );
    },
    onSuccess: (res, draft) => {
      const targetPersonId = res.import_job.person_id || draft.personId;
      void queryClient.invalidateQueries({
        queryKey: ['person', targetPersonId],
      });
      const savedMem = saveDocumentMemory(targetPersonId, {
        bodyRegion: draft.bodyRegion,
        encounterType: draft.encounterType,
        lastTab: 'document',
      });
      if (targetPersonId !== personIdRef.current) return;
      setCaptureMem(savedMem);
      setFailedDocDraft(null);
      setDocIdemKey(createIdempotencyKey());
      setDocFile(null);
      setDocTitle('');
      setDocTitleTouched(false);
      setDocComplaint('');
      setDocSummary('');
      setDocExtractedName('');
      setDocAudioConsent(false);

      if (res.duplicate_in_person) {
        setCaptureBanner({
          tone: 'warning',
          title: '当前档案已存在相同原件（按人去重已跳过）',
          text:
            res.message ||
            `「${draft.personDisplayName}」档案中已存在相同 SHA-256 摘要的原件，已标记为同档案重复跳过，未重复写入。`,
        });
      } else if (res.import_job.name_mismatch_detected) {
        setSelectedJobId(res.import_job.id);
        setCaptureBanner({
          tone: 'warning',
          title: '已入队待人工核对（检测到原件姓名不一致）',
          text: `原件姓名「${res.import_job.extracted_patient_name ?? ''}」与当前档案「${draft.personDisplayName}」不符，系统已阻断自动发布，请在下方核对队列中人工确认。`,
        });
      } else {
        setSelectedJobId(res.import_job.id);
        setCaptureBanner({
          tone: 'success',
          title: '原件/资料已进入待核对队列',
          text: `已安全保存至「${draft.personDisplayName}」私有空间，请在下方原件核对队列完成人工确认发布。`,
        });
      }
    },
    onError: (err: unknown, draft) => {
      if (draft.personId !== personIdRef.current) return;
      if (err instanceof ApiError && err.isNetworkError) {
        // Keep exact same docIdemKey & draft so retry is strictly idempotent!
        setFailedDocDraft(draft);
        setCaptureBanner({
          tone: 'offline',
          title: '未上传：无法连接本地 healthd',
          text: `已保留当前表单与幂等键（${draft.idemKey.slice(0, 8)}...），网络恢复后点击重试可安全提交且不会重复入库。`,
          retryTarget: 'document',
        });
      } else if (err instanceof ApiError) {
        setCaptureBanner({
          tone: 'error',
          title:
            err.status === 422
              ? '文件校验未通过（例如空文件或缺少录音同意）'
              : '资料提交失败',
          text: err.message,
        });
      } else {
        setCaptureBanner({
          tone: 'error',
          text: '提交资料失败，请检查输入后重试。',
        });
      }
    },
  });

  const confirmMutation = useMutation({
    mutationFn: async (job: ImportJob) => {
      const pageNum = Number(confirmPageNumber);
      return confirmImportJob(
        job.id,
        {
          acknowledge_name_mismatch: job.name_mismatch_detected
            ? ackNameMismatch
            : false,
          title: confirmTitle.trim(),
          encounter_type: confirmType,
          body_region: confirmRegion,
          occurred_at: toRFC3339FromLocalInput(confirmOccurredAt),
          sampled_at: confirmSampledAt
            ? toRFC3339FromLocalInput(confirmSampledAt)
            : null,
          chief_complaint: confirmComplaint.trim(),
          summary: confirmSummary.trim(),
          attribution_role: confirmAttribution,
          page_number: Number.isFinite(pageNum) && pageNum >= 1 ? pageNum : 1,
        },
        createIdempotencyKey(),
      );
    },
    onSuccess: (res, job) => {
      const targetPersonId = res.import_job.person_id || job.person_id;
      void queryClient.invalidateQueries({
        queryKey: ['person', targetPersonId],
      });
      if (targetPersonId !== personIdRef.current) return;
      setVerifyFeedback({
        tone: 'success',
        text: `已人工确认并发布正式记录${res.source_ref ? `（溯源锚点 ${res.source_ref.id}）` : ''}，原件与历史版本已完整保留。`,
      });
    },
    onError: (err: unknown, job) => {
      if (job.person_id !== personIdRef.current) return;
      setVerifyFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '确认发布失败。',
      });
    },
  });

  // --- Action Triggers ---

  function triggerQuickDose(plan: MedicationPlan, status: DoseStatus) {
    if (!canWrite || doseMutation.isPending) return;
    const isExpanded = expandedPlanId === plan.id;
    let resolvedAmount = plan.dose_amount;
    let resolvedUnit = plan.dose_unit;
    let resolvedTimeIso: string | null =
      status === 'skipped' || status === 'unknown'
        ? null
        : new Date().toISOString();
    let notes: string | undefined;

    if (isExpanded) {
      if (doseScale === 'half') {
        resolvedAmount = computeScaledDose(plan.dose_amount, 0.5) ?? plan.dose_amount;
      } else if (doseScale === 'one_half') {
        resolvedAmount = computeScaledDose(plan.dose_amount, 1.5) ?? plan.dose_amount;
      } else if (doseScale === 'custom') {
        resolvedAmount = doseCustomAmount.trim() || plan.dose_amount;
        resolvedUnit = doseCustomUnit.trim() || plan.dose_unit;
      }
      if (status !== 'skipped' && status !== 'unknown') {
        resolvedTimeIso = computeDoseTimeIso(doseTimePreset, doseCustomTime);
      }
      notes = doseAdjustNotes.trim() || undefined;
    }

    doseMutation.mutate({
      personId: person.id,
      idemKey: doseIdemKey,
      plan,
      status,
      actualTimeIso: resolvedTimeIso,
      actualDose: resolvedAmount,
      actualDoseUnit: resolvedUnit,
      notes,
    });
  }

  function triggerCreatePlan(checkInImmediately: boolean) {
    if (!pickedMed) return;
    if (!pickedDoseAmount.trim() || !pickedDoseUnit.trim()) {
      setCaptureBanner({
        tone: 'warning',
        text: '请选择或输入单次剂量与单位后再保存。',
      });
      return;
    }
    createPlanMutation.mutate({
      personId: person.id,
      planIdemKey,
      doseIdemKey: planDoseIdemKey,
      medication_name: pickedMed.medication_name,
      dose_amount: pickedDoseAmount.trim(),
      dose_unit: pickedDoseUnit.trim(),
      route: pickedMed.route || '口服',
      frequency_type: pickedFrequency,
      instructions: pickedInstructions.trim() || undefined,
      prescriber_name: pickedPrescriber.trim() || undefined,
      checkInImmediately,
    });
  }

  function buildObsDraft(): ObsSubmitDraft {
    return {
      personId: person.id,
      personDisplayName: person.display_name,
      idemKey: obsIdemKey,
      preset: activePreset,
      valueNum: obsNumValue,
      contextTag: obsContext,
      sourceDevice: obsDevice.trim() || activePreset.source_device,
      refRangeRaw: obsRefRange.trim(),
      sampledAtIso: computeVitalTimeIso(vitalTimePreset, obsCustomTime),
      notes: obsNotes.trim() || undefined,
    };
  }

  function handleVitalSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    obsMutation.mutate(buildObsDraft());
  }

  function buildDocDraft(): DocSubmitDraft {
    return {
      personId: person.id,
      personDisplayName: person.display_name,
      idemKey: docIdemKey,
      file: docFile,
      title: docTitle,
      categoryId: docCategoryId,
      encounterType: docEncounterType,
      bodyRegion: docBodyRegion,
      occurredAtIso: toRFC3339FromLocalInput(docOccurredAt),
      sampledAtIso: docSampledAt ? toRFC3339FromLocalInput(docSampledAt) : null,
      extractedName: docExtractedName,
      complaint: docComplaint,
      summary: docSummary,
      audioConsent: docAudioConsent,
    };
  }

  function handleDocSubmit(e: FormEvent) {
    e.preventDefault();
    if (!docFile && !docTitle.trim()) {
      setCaptureBanner({
        tone: 'warning',
        text: '请拍照或选择原件文件，或点击上方快捷分类/填写记录标题。',
      });
      return;
    }
    if (docFile && docFile.type.startsWith('audio/') && !docAudioConsent) {
      setCaptureBanner({
        tone: 'warning',
        text: '上传录音前必须勾选确认已取得现场参与者同意。',
      });
      return;
    }
    docMutation.mutate(buildDocDraft());
  }

  const isSelectedMismatchBlocked =
    Boolean(selectedEntry?.import_job.name_mismatch_detected) &&
    !ackNameMismatch;

  const formattedObsVal = formatMetricValue(activePreset, obsNumValue);

  return (
    <div className="space-y-6">
      {/* Top Editorial Header + Clean 3-Mode Segmented Switcher */}
      <Card className="p-4 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <PersonAvatar
              name={person.display_name}
              personId={person.id}
              size="md"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-semibold tracking-[-0.015em] text-foreground sm:text-lg">
                  随手记与原件核对
                </h1>
                <StatusPill
                  tone="lavender"
                  icon={ClipboardCheck}
                  label={`${person.display_name} · ${roleLabel(role)}`}
                />
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                滑动记数值、一键打服用、拍照即入队；弱网保留草稿与幂等键安全重试。
              </p>
            </div>
          </div>

          {pendingJobs.length > 0 && (
            <button
              type="button"
              onClick={() =>
                verifySectionRef.current?.scrollIntoView({ behavior: 'smooth' })
              }
              className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full border border-warning-border bg-warning-surface px-3 py-1.5 text-xs font-medium text-warning whitespace-nowrap transition-opacity hover:opacity-90 sm:self-center"
            >
              <AlertTriangle className="h-3.5 w-3.5 stroke-[1.6]" />
              <span className="tabular-nums">待核对原件 {pendingJobs.length}</span>
            </button>
          )}
        </div>

        {/* Clean Segmented Tabs: 记数值 | 记用药 | 拍资料 */}
        <div className="mt-4">
          <SegmentedTabs<CaptureTabMemory>
            ariaLabel="快捷录入模式"
            fullWidth
            value={mode}
            onChange={handleTabChange}
            options={[
              { value: 'vital', label: '记数值', icon: Activity },
              {
                value: 'dose',
                label: '记用药',
                icon: Pill,
                badge:
                  sortedActivePlans.length > 0
                    ? sortedActivePlans.length
                    : undefined,
              },
              { value: 'document', label: '拍资料', icon: Camera },
            ]}
          />
        </div>

        {/* Honest Feedback / Offline Banner */}
        {captureBanner && (
          <div className="mt-4">
            {captureBanner.tone === 'offline' ? (
              <OfflineBanner
                title={captureBanner.title}
                message={captureBanner.text}
                onRetry={() => {
                  if (captureBanner.retryTarget === 'vital') {
                    obsMutation.mutate(failedObsDraft ?? buildObsDraft());
                  } else if (
                    captureBanner.retryTarget === 'dose' &&
                    failedDoseDraft
                  ) {
                    doseMutation.mutate(failedDoseDraft);
                  } else if (
                    captureBanner.retryTarget === 'plan' &&
                    failedPlanDraft
                  ) {
                    createPlanMutation.mutate(failedPlanDraft);
                  } else if (captureBanner.retryTarget === 'document') {
                    docMutation.mutate(failedDocDraft ?? buildDocDraft());
                  }
                }}
                retrying={
                  obsMutation.isPending ||
                  doseMutation.isPending ||
                  createPlanMutation.isPending ||
                  docMutation.isPending
                }
              />
            ) : (
              <InlineAlert
                tone={captureBanner.tone}
                title={captureBanner.title}
                message={captureBanner.text}
              />
            )}
          </div>
        )}
      </Card>

      {/* ================================================================= */}
      {/* MODE A: 记数值 — 2-Second Color-Zoned Slider + Per-Person Memory  */}
      {/* ================================================================= */}
      {mode === 'vital' && (
        <form onSubmit={handleVitalSubmit} className="space-y-4">
          {!canWrite && (
            <InlineAlert
              tone="info"
              message="当前角色为只读权限，无法为该档案录入新的指标读数。"
            />
          )}

          {/* Horizontal Clean Pill Strip of the 9 METRIC_PRESETS */}
          <div
            className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1 sm:flex-wrap"
            role="radiogroup"
            aria-label="选择体征或检验指标"
          >
            {METRIC_PRESETS.map((preset) => {
              const selected = preset.id === activePreset.id;
              const hasMem = Boolean(scopedMem.lastMetrics[preset.id]);
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => handleMetricPresetSelect(preset)}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium whitespace-nowrap transition-all',
                    selected
                      ? 'border-primary bg-primary text-primary-foreground shadow-[0_6px_16px_-8px_rgba(35,30,48,0.55)]'
                      : 'border-border bg-card text-foreground hover:border-accent-coral-border hover:bg-accent-coral-soft/45',
                  )}
                >
                  <span>{preset.shortLabel}</span>
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums',
                      selected
                        ? 'bg-primary-foreground/15 text-primary-foreground'
                        : 'bg-surface-subtle text-muted-foreground',
                    )}
                  >
                    {preset.unit_raw}
                  </span>
                  {hasMem && !selected && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-accent-lavender"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* Warm Pastel Peach Ambient Hero Card wrapping MetricRangeSlider + Quick Pills */}
          <AmbientCard tone="peach" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold tracking-[-0.015em] text-foreground">
                  {activePreset.metric_name}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {activePreset.device_label} · 归属「
                  {bodyRegionLabel(activePreset.body_region)}」· 严格按原单位分轨
                </p>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full border border-white/70 bg-card/85 px-2.5 py-1 text-[11px] font-medium text-muted-foreground dark:border-border dark:bg-card/80">
                <Activity className="h-3 w-3 stroke-[1.6] text-accent-coral" />
                <span>自动标注区段：{liveClassification.zoneLabel}</span>
              </span>
            </div>

            {/* Prominent Color-Zoned Precision Slider */}
            <MetricRangeSlider
              key={person.id}
              preset={activePreset}
              value={obsNumValue}
              onChange={(nextVal) => {
                vitalTouchedRef.current = true;
                setObsNumValue(nextVal);
              }}
              previousValue={currentSeed.previousValue}
              previousLabel={currentSeed.previousLabel}
              disabled={!canWrite || obsMutation.isPending}
            />

            {/* Floating Crisp White InnerCard for 1-Tap Context + Time + Optional Details */}
            <InnerCard className="space-y-4 p-4 sm:p-5">
              {/* 1-Tap 测量场景 Pills */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-muted-foreground">
                  测量场景
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {VITAL_CONTEXT_PILLS.map((opt) => {
                    const active = obsContext === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={!canWrite}
                        onClick={() => setObsContext(opt.value)}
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

              {/* 1-Tap 记录时间 Pills */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-muted-foreground">
                  记录时间
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {VITAL_TIME_PILLS.map((tp) => {
                    const active = vitalTimePreset === tp.id;
                    return (
                      <button
                        key={tp.id}
                        type="button"
                        disabled={!canWrite}
                        onClick={() => setVitalTimePreset(tp.id)}
                        className={cn(
                          'min-h-[34px] rounded-full border px-3.5 py-1 text-xs font-medium whitespace-nowrap tabular-nums transition-colors',
                          active
                            ? 'border-accent-lavender bg-accent-lavender-soft text-accent-lavender-fg'
                            : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                        )}
                      >
                        {tp.label}
                      </button>
                    );
                  })}
                </div>

                {vitalTimePreset === 'custom' && (
                  <div className="pt-1 sm:max-w-xs">
                    <input
                      type="datetime-local"
                      aria-label="自定义采样时间"
                      value={obsCustomTime}
                      onChange={(e) => setObsCustomTime(e.target.value)}
                      className={cn(INPUT_CLASS, 'tabular-nums')}
                    />
                  </div>
                )}
              </div>

              {/* Collapsible More Details (collapsed by default — zero clutter!) */}
              <div className="border-t border-border/80 pt-3">
                <button
                  type="button"
                  onClick={() => setVitalMoreOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 stroke-[1.6]" />
                  <span>更多详情（测量设备 / 参考范围 / 备注）</span>
                  {vitalMoreOpen ? (
                    <ChevronUp className="h-3.5 w-3.5 stroke-[1.6]" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 stroke-[1.6]" />
                  )}
                </button>

                {vitalMoreOpen && (
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <FieldLabel htmlFor="obs-device">测量设备标识</FieldLabel>
                      <input
                        id="obs-device"
                        type="text"
                        value={obsDevice}
                        onChange={(e) => setObsDevice(e.target.value)}
                        className={cn(INPUT_CLASS, 'font-mono text-xs')}
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="obs-ref">参考范围（缺则留空）</FieldLabel>
                      <input
                        id="obs-ref"
                        type="text"
                        value={obsRefRange}
                        onChange={(e) => setObsRefRange(e.target.value)}
                        placeholder={activePreset.ref_range_raw || '可选'}
                        className={cn(INPUT_CLASS, 'tabular-nums')}
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="obs-notes">备注（可选）</FieldLabel>
                      <input
                        id="obs-notes"
                        type="text"
                        value={obsNotes}
                        onChange={(e) => setObsNotes(e.target.value)}
                        placeholder="例如：晨起静坐 5 分钟后复测"
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>
                )}
              </div>
            </InnerCard>

            {/* Primary Velvety Deep-Plum Full-Pill CTA */}
            <div className="flex flex-col items-stretch justify-between gap-2.5 sm:flex-row sm:items-center">
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                按人记忆 · 幂等键 {obsIdemKey.slice(0, 8)}
              </span>
              <Button
                type="submit"
                variant="primary"
                size="lg"
                disabled={obsMutation.isPending || !canWrite}
                className="w-full tabular-nums sm:w-auto sm:min-w-[240px]"
              >
                {obsMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>正在保存读数...</span>
                  </>
                ) : (
                  <>
                    <Check className="h-4 w-4 stroke-[2]" />
                    <span>
                      保存读数（{formattedObsVal} {activePreset.unit_raw}）
                    </span>
                  </>
                )}
              </Button>
            </div>
          </AmbientCard>
        </form>
      )}

      {/* ================================================================= */}
      {/* MODE B: 记用药 — 1-Tap Active Meds + Built-In 32-Drug Picker      */}
      {/* ================================================================= */}
      {mode === 'dose' && (
        <div className="space-y-5">
          {/* Section 1: Ambient Lavender Hero Card — Active Meds 1-Tap Check-In */}
          <AmbientCard tone="lavender" className="space-y-4">
            <SectionHeader
              title="正在服用 · 一键打卡"
              subtitle="未打卡默认状态为「未知」，不等同于漏服；跳过用药仅如实留痕，绝不自动建议补服剂量。"
              action={
                <StatusPill
                  tone={sortedActivePlans.length > 0 ? 'lavender' : 'no_data'}
                  icon={Pill}
                  label={`在用 ${sortedActivePlans.length} 种`}
                />
              }
            />

            {!canWrite && (
              <InlineAlert
                tone="info"
                message="当前角色为只读权限，无法执行服药打卡。"
              />
            )}

            {medPlansQuery.isPending ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {[0, 1].map((i) => (
                  <div
                    key={i}
                    className="h-28 animate-pulse rounded-2xl border border-white/60 bg-card/80"
                  />
                ))}
              </div>
            ) : sortedActivePlans.length === 0 ? (
              <InnerCard className="p-5 text-center">
                <p className="text-sm font-semibold text-foreground">
                  当前档案暂无在用药物计划
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  直接在下方「从药品库快速选用」点选常用药品，即可一键建计划并完成首次打卡。
                </p>
              </InnerCard>
            ) : (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {sortedActivePlans.map((plan) => {
                  const isExpanded = expandedPlanId === plan.id;
                  const isLastUsed =
                    scopedMem.lastMedicationPlanId === plan.id;
                  const isBusy =
                    doseMutation.isPending && activeCheckInPlanId === plan.id;
                  const halfVal = computeScaledDose(plan.dose_amount, 0.5);
                  const oneHalfVal = computeScaledDose(plan.dose_amount, 1.5);

                  return (
                    <InnerCard key={plan.id} className="p-4">
                      <div className="flex flex-col gap-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <h3 className="truncate text-[15px] font-semibold text-foreground">
                                {plan.medication_name}
                              </h3>
                              {isLastUsed && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-accent-lavender-border bg-accent-lavender-soft px-2 py-0.5 text-[10px] font-medium text-accent-lavender-fg whitespace-nowrap">
                                  <History className="h-2.5 w-2.5 stroke-[1.75]" />
                                  <span>上次打卡</span>
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                              标准量 {plan.dose_amount} {plan.dose_unit} ·{' '}
                              {plan.route || '口服'} ·{' '}
                              {frequencyShortLabel(plan.frequency_type)}
                            </p>
                            {plan.instructions && (
                              <p className="mt-1 line-clamp-1 text-[11px] text-muted-foreground">
                                {plan.instructions}
                              </p>
                            )}
                          </div>
                        </div>

                        {/* 1-Tap Action Row: 已用 / 跳过 / 补记 + Adjust Toggle */}
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="primary"
                            size="md"
                            disabled={!canWrite || doseMutation.isPending}
                            onClick={() => triggerQuickDose(plan, 'taken')}
                            className="min-w-[84px]"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5 stroke-[2]" />
                            )}
                            <span>已用</span>
                          </Button>

                          <Button
                            variant="outline"
                            size="md"
                            disabled={!canWrite || doseMutation.isPending}
                            onClick={() => triggerQuickDose(plan, 'skipped')}
                          >
                            <span>跳过</span>
                          </Button>

                          <Button
                            variant="soft"
                            size="md"
                            disabled={!canWrite || doseMutation.isPending}
                            onClick={() => triggerQuickDose(plan, 'backfilled')}
                          >
                            <Clock className="h-3.5 w-3.5 stroke-[1.6]" />
                            <span>补记</span>
                          </Button>

                          <button
                            type="button"
                            onClick={() => openPlanAdjust(plan)}
                            className="ml-auto inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground"
                          >
                            <SlidersHorizontal className="h-3 w-3 stroke-[1.6]" />
                            <span>微调剂量 / 时间</span>
                            {isExpanded ? (
                              <ChevronUp className="h-3 w-3" />
                            ) : (
                              <ChevronDown className="h-3 w-3" />
                            )}
                          </button>
                        </div>

                        {/* Collapsible Inline Dose / Time Adjustment Row */}
                        {isExpanded && (
                          <div className="space-y-3 rounded-2xl border border-border bg-surface-subtle/60 p-3.5">
                            {/* Quick Dose Chips */}
                            <div className="space-y-1.5">
                              <span className="block text-[11px] font-medium text-muted-foreground">
                                本次实服剂量
                              </span>
                              <div className="flex flex-wrap gap-1.5">
                                {halfVal && (
                                  <button
                                    type="button"
                                    onClick={() => setDoseScale('half')}
                                    className={cn(
                                      'rounded-full border px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors',
                                      doseScale === 'half'
                                        ? 'border-primary bg-primary text-primary-foreground'
                                        : 'border-border bg-card text-foreground hover:bg-muted',
                                    )}
                                  >
                                    半量 ({halfVal} {plan.dose_unit})
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setDoseScale('standard')}
                                  className={cn(
                                    'rounded-full border px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors',
                                    doseScale === 'standard'
                                      ? 'border-primary bg-primary text-primary-foreground'
                                      : 'border-border bg-card text-foreground hover:bg-muted',
                                  )}
                                >
                                  标准量 ({plan.dose_amount} {plan.dose_unit})
                                </button>
                                {oneHalfVal && (
                                  <button
                                    type="button"
                                    onClick={() => setDoseScale('one_half')}
                                    className={cn(
                                      'rounded-full border px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors',
                                      doseScale === 'one_half'
                                        ? 'border-primary bg-primary text-primary-foreground'
                                        : 'border-border bg-card text-foreground hover:bg-muted',
                                    )}
                                  >
                                    1.5倍 ({oneHalfVal} {plan.dose_unit})
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setDoseScale('custom')}
                                  className={cn(
                                    'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                                    doseScale === 'custom'
                                      ? 'border-primary bg-primary text-primary-foreground'
                                      : 'border-border bg-card text-foreground hover:bg-muted',
                                  )}
                                >
                                  自定义
                                </button>
                              </div>

                              {doseScale === 'custom' && (
                                <div className="grid grid-cols-2 gap-2 pt-1">
                                  <input
                                    type="text"
                                    value={doseCustomAmount}
                                    onChange={(e) =>
                                      setDoseCustomAmount(e.target.value)
                                    }
                                    placeholder="实服数值"
                                    aria-label="自定义实服剂量"
                                    className={cn(
                                      INPUT_CLASS,
                                      'py-1.5 text-xs tabular-nums',
                                    )}
                                  />
                                  <input
                                    type="text"
                                    value={doseCustomUnit}
                                    onChange={(e) =>
                                      setDoseCustomUnit(e.target.value)
                                    }
                                    placeholder="单位"
                                    aria-label="自定义剂量单位"
                                    className={cn(INPUT_CLASS, 'py-1.5 text-xs')}
                                  />
                                </div>
                              )}
                            </div>

                            {/* Quick Time Pills */}
                            <div className="space-y-1.5">
                              <span className="block text-[11px] font-medium text-muted-foreground">
                                实际服药时间
                              </span>
                              <div className="flex flex-wrap gap-1.5">
                                {DOSE_TIME_PILLS.map((tp) => (
                                  <button
                                    key={tp.id}
                                    type="button"
                                    onClick={() => setDoseTimePreset(tp.id)}
                                    className={cn(
                                      'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                                      doseTimePreset === tp.id
                                        ? 'border-accent-lavender bg-accent-lavender-soft text-accent-lavender-fg'
                                        : 'border-border bg-card text-foreground hover:bg-muted',
                                    )}
                                  >
                                    {tp.label}
                                  </button>
                                ))}
                              </div>
                              {doseTimePreset === 'custom' && (
                                <input
                                  type="datetime-local"
                                  value={doseCustomTime}
                                  onChange={(e) =>
                                    setDoseCustomTime(e.target.value)
                                  }
                                  aria-label="自定义实际服药时间"
                                  className={cn(
                                    INPUT_CLASS,
                                    'mt-1 py-1.5 text-xs tabular-nums',
                                  )}
                                />
                              )}
                            </div>

                            {/* Optional Note */}
                            <input
                              type="text"
                              value={doseAdjustNotes}
                              onChange={(e) =>
                                setDoseAdjustNotes(e.target.value)
                              }
                              placeholder="备注（可选，如 随晚餐服用）"
                              aria-label="本次服药备注"
                              className={cn(INPUT_CLASS, 'py-1.5 text-xs')}
                            />
                          </div>
                        )}
                      </div>
                    </InnerCard>
                  );
                })}
              </div>
            )}
          </AmbientCard>

          {/* Section 2: Built-In 32-Drug MedicationPicker Card */}
          <Card className="p-5 sm:p-6">
            <SectionHeader
              title="从药品库快速选用 / 新增用药"
              subtitle="置顶展示本档案在用与曾用药物一键复用；内置 32 种常见慢病与家庭常备药，也支持任意自定义药名。"
            />

            {!canManage && (
              <InlineAlert
                className="mt-4"
                tone="info"
                message="新增或调整用药计划需档案所有者或监护人权限；照护者可直接在上方对在用药物一键打卡。"
              />
            )}

            {/* Compact Confirmation InnerCard when a medication is picked */}
            {pickedMed && (
              <div className="mt-4">
                <AmbientCard tone="peach" className="p-4 sm:p-5">
                  <InnerCard className="space-y-4 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-semibold text-foreground">
                            {pickedMed.medication_name}
                          </h3>
                          <span className="rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                            {pickedMed.route || '口服'}
                          </span>
                          {pickedMed.body_region && (
                            <span className="rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                              {bodyRegionLabel(pickedMed.body_region)}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          确认单次剂量与频次后，即可加入在用计划或同时完成首次「已用」打卡。
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPickedMed(null)}
                        aria-label="取消选用药品"
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-subtle hover:text-foreground"
                      >
                        <X className="h-4 w-4 stroke-[1.6]" />
                      </button>
                    </div>

                    {/* 1-Tap 剂量胶囊 */}
                    <div className="space-y-2">
                      <span className="block text-xs font-medium text-muted-foreground">
                        常用剂量规格
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {pickedMed.common_doses.map((dose) => {
                          const active =
                            !pickedCustomDoseMode && pickedDoseAmount === dose;
                          return (
                            <button
                              key={dose}
                              type="button"
                              onClick={() => {
                                setPickedDoseAmount(dose);
                                setPickedCustomDoseMode(false);
                              }}
                              className={cn(
                                'min-h-[34px] rounded-full border px-3.5 py-1 text-xs font-medium tabular-nums transition-colors',
                                active
                                  ? 'border-primary bg-primary text-primary-foreground'
                                  : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                              )}
                            >
                              {dose} {pickedDoseUnit}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() => setPickedCustomDoseMode(true)}
                          className={cn(
                            'min-h-[34px] rounded-full border px-3.5 py-1 text-xs font-medium transition-colors',
                            pickedCustomDoseMode
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                          )}
                        >
                          自定义剂量
                        </button>
                      </div>

                      {pickedCustomDoseMode && (
                        <div className="grid grid-cols-2 gap-2 pt-1 sm:max-w-sm">
                          <input
                            type="text"
                            value={pickedDoseAmount}
                            onChange={(e) =>
                              setPickedDoseAmount(e.target.value)
                            }
                            placeholder="单次剂量，如 500"
                            aria-label="单次剂量"
                            className={cn(INPUT_CLASS, 'tabular-nums')}
                          />
                          <input
                            type="text"
                            value={pickedDoseUnit}
                            onChange={(e) => setPickedDoseUnit(e.target.value)}
                            placeholder="单位，如 mg / 片"
                            aria-label="剂量单位"
                            className={INPUT_CLASS}
                          />
                        </div>
                      )}
                    </div>

                    {/* 1-Tap 频次胶囊 */}
                    <div className="space-y-2">
                      <span className="block text-xs font-medium text-muted-foreground">
                        用药频次
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {FREQUENCY_PILLS.map((fp) => {
                          const active = pickedFrequency === fp.value;
                          return (
                            <button
                              key={fp.value}
                              type="button"
                              onClick={() => setPickedFrequency(fp.value)}
                              className={cn(
                                'min-h-[34px] rounded-full border px-3.5 py-1 text-xs font-medium transition-colors',
                                active
                                  ? 'border-accent-lavender bg-accent-lavender-soft text-accent-lavender-fg'
                                  : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                              )}
                            >
                              {fp.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Collapsible optional 医嘱备注 / 开方医生 */}
                    <div className="border-t border-border/80 pt-3">
                      <button
                        type="button"
                        onClick={() => setPickedMoreOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5 stroke-[1.6]" />
                        <span>医嘱备注 / 开方医生（可选）</span>
                        {pickedMoreOpen ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>

                      {pickedMoreOpen && (
                        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <FieldLabel htmlFor="picked-inst">用法与医嘱说明</FieldLabel>
                            <input
                              id="picked-inst"
                              type="text"
                              value={pickedInstructions}
                              onChange={(e) =>
                                setPickedInstructions(e.target.value)
                              }
                              placeholder="例如：随晚餐服用"
                              className={INPUT_CLASS}
                            />
                          </div>
                          <div>
                            <FieldLabel htmlFor="picked-doc">开方医生（可选）</FieldLabel>
                            <input
                              id="picked-doc"
                              type="text"
                              value={pickedPrescriber}
                              onChange={(e) =>
                                setPickedPrescriber(e.target.value)
                              }
                              placeholder="例如：内分泌科门诊"
                              className={INPUT_CLASS}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Effortless Primary & Secondary Pill Buttons */}
                    <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center">
                      <Button
                        variant="primary"
                        size="lg"
                        disabled={!canManage || createPlanMutation.isPending}
                        onClick={() => triggerCreatePlan(true)}
                        className="w-full sm:w-auto"
                      >
                        {createPlanMutation.isPending ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-4 w-4 stroke-[1.75]" />
                        )}
                        <span>加入计划并立即打卡「已用」</span>
                      </Button>

                      <Button
                        variant="outline"
                        size="lg"
                        disabled={!canManage || createPlanMutation.isPending}
                        onClick={() => triggerCreatePlan(false)}
                        className="w-full sm:w-auto"
                      >
                        <Plus className="h-4 w-4 stroke-[1.75]" />
                        <span>仅加入在用计划</span>
                      </Button>
                    </div>
                  </InnerCard>
                </AmbientCard>
              </div>
            )}

            <div className="mt-4">
              <MedicationPicker
                key={person.id}
                existingPlans={allPlans}
                selectedName={pickedMed?.medication_name ?? ''}
                onSelect={handlePickMedication}
              />
            </div>
          </Card>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE C: 拍资料 — Progressive Disclosure (1 Photo + 1 Tap!)        */}
      {/* ================================================================= */}
      {mode === 'document' && (
        <form onSubmit={handleDocSubmit}>
          <AmbientCard tone="blush" className="space-y-4">
            <SectionHeader
              title="拍照上传原件或快速自记"
              subtitle={`文件仅加密/私存于「${person.display_name}」专属空间，按人独立 SHA-256 查重，入队后再人工核对发布。`}
            />

            {!canManage && (
              <InlineAlert
                tone="info"
                message="当前角色非档案所有者或监护人，可能无法提交新原件导入任务（以服务端 Grant 鉴权为准）。"
              />
            )}

            {/* Spacious Dashed Crisp White Dropzone */}
            <InnerCard className="p-4 sm:p-5">
              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(true);
                }}
                onDragLeave={() => setIsDraggingFile(false)}
                onDrop={handleDropzoneDrop}
                className={cn(
                  'flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-5 py-8 text-center transition-all',
                  isDraggingFile
                    ? 'border-accent-blush bg-accent-blush-soft/60'
                    : 'border-input bg-surface-subtle/40 hover:border-accent-blush-border hover:bg-accent-blush-soft/30',
                )}
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-full border border-accent-blush-border bg-accent-blush-soft text-accent-blush-fg">
                  <Camera className="h-5 w-5 stroke-[1.6]" aria-hidden="true" />
                </div>
                <p className="mt-3 text-sm font-semibold text-foreground">
                  {docFile
                    ? '已选择原件，点击可更换文件或重新拍照'
                    : '拍照或选择检查单、PDF、图片或录音'}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  支持手机直接调用相机拍照，或拖放 JPG / PNG / PDF / 录音文件；不选文件亦可作手工自记
                </p>
                <span className="mt-3.5 inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-4 py-1.5 text-xs font-medium text-foreground shadow-xs">
                  <Upload className="h-3.5 w-3.5 stroke-[1.6]" />
                  <span>{docFile ? '更换原件' : '拍照 / 选择文件'}</span>
                </span>
                <input
                  type="file"
                  accept="image/*,.pdf,.svg,.txt,.csv,audio/*"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>

              {/* Selected File Pill */}
              {docFile && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-full border border-accent-blush-border bg-accent-blush-soft/55 px-4 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <FileUp className="h-3.5 w-3.5 shrink-0 text-accent-blush-fg stroke-[1.6]" />
                    <span className="truncate font-medium text-foreground">
                      {docFile.name}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-[11px] text-muted-foreground tabular-nums">
                    <span>{formatBytes(docFile.size)}</span>
                    <button
                      type="button"
                      onClick={() => handleSelectDocFile(null)}
                      className="inline-flex items-center gap-0.5 font-medium text-destructive hover:underline"
                    >
                      <X className="h-3 w-3" />
                      <span>移除</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Mandatory Audio Consent Checkbox ONLY when audio file is picked */}
              {docFile && docFile.type.startsWith('audio/') && (
                <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-2xl border border-warning-border bg-warning-surface p-3.5 text-xs text-warning">
                  <input
                    type="checkbox"
                    checked={docAudioConsent}
                    onChange={(e) => setDocAudioConsent(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-primary"
                  />
                  <span className="leading-relaxed">
                    我确认该就医/咨询录音已取得现场全部参与者明确同意（未同意严禁上传录音）。
                  </span>
                </label>
              )}
            </InnerCard>

            {/* 1-Tap Quick Category + Body Region + Optional Disclosure Drawer */}
            <InnerCard className="space-y-4 p-4 sm:p-5">
              {/* 1-Tap Quick Title / Category Pills */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-muted-foreground">
                  快捷资料类型
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {DOC_CATEGORY_PILLS.map((cat) => {
                    const active = docCategoryId === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => handleSelectDocCategory(cat.id)}
                        className={cn(
                          'min-h-[34px] rounded-full border px-3.5 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                          active
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                        )}
                      >
                        {cat.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Clean Single-Line Optional Title Input (auto-filled from file or category) */}
              <div>
                <FieldLabel
                  htmlFor="doc-title"
                  required={!docFile}
                  hint="留空自动使用文件名或所选分类"
                >
                  资料标题
                </FieldLabel>
                <input
                  id="doc-title"
                  type="text"
                  value={docTitle}
                  onChange={(e) => {
                    setDocTitle(e.target.value);
                    setDocTitleTouched(true);
                  }}
                  placeholder="例如：内分泌科复诊检验单"
                  className={INPUT_CLASS}
                />
              </div>

              {/* 1-Tap Body Region Pills (pre-selected from captureMemory.lastBodyRegion) */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-muted-foreground">
                  归属身体分区（血糖/尿酸归属代谢专区）
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {BODY_REGION_OPTIONS.map((r) => {
                    const active = docBodyRegion === r.code;
                    return (
                      <button
                        key={r.code}
                        type="button"
                        onClick={() => setDocBodyRegion(r.code)}
                        className={cn(
                          'min-h-[32px] rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                          active
                            ? 'border-accent-lavender bg-accent-lavender-soft text-accent-lavender-fg'
                            : 'border-border bg-surface-subtle text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                      >
                        {r.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Progressive Disclosure Drawer (closed by default for 2-second upload!) */}
              <div className="border-t border-border/80 pt-3">
                <button
                  type="button"
                  onClick={() => setDocMoreOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 stroke-[1.6]" />
                  <span>
                    补充更多信息（检测日 / 原件姓名防串人核对 / 主诉备注）
                  </span>
                  {docMoreOpen ? (
                    <ChevronUp className="h-3.5 w-3.5 stroke-[1.6]" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 stroke-[1.6]" />
                  )}
                </button>

                {docMoreOpen && (
                  <div className="mt-3.5 space-y-3.5">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <FieldLabel htmlFor="doc-extracted-name">
                          原件识别姓名（防串人核对）
                        </FieldLabel>
                        <input
                          id="doc-extracted-name"
                          type="text"
                          value={docExtractedName}
                          onChange={(e) => setDocExtractedName(e.target.value)}
                          placeholder="选填；异名如「林明渊」将触发拦截"
                          className={INPUT_CLASS}
                        />
                      </div>

                      <div>
                        <FieldLabel htmlFor="doc-type">就诊/来源类型</FieldLabel>
                        <select
                          id="doc-type"
                          value={docEncounterType}
                          onChange={(e) => setDocEncounterType(e.target.value)}
                          className={cn(INPUT_CLASS, 'whitespace-nowrap shrink-0')}
                        >
                          {ENCOUNTER_TYPE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <FieldLabel htmlFor="doc-occurred">
                          事件发生日 (occurred_at)
                        </FieldLabel>
                        <input
                          id="doc-occurred"
                          type="datetime-local"
                          value={docOccurredAt}
                          onChange={(e) => setDocOccurredAt(e.target.value)}
                          className={cn(INPUT_CLASS, 'tabular-nums')}
                        />
                      </div>
                      <div>
                        <FieldLabel htmlFor="doc-sampled">
                          检测/采样日 (sampled_at，可选)
                        </FieldLabel>
                        <input
                          id="doc-sampled"
                          type="datetime-local"
                          value={docSampledAt}
                          onChange={(e) => setDocSampledAt(e.target.value)}
                          className={cn(INPUT_CLASS, 'tabular-nums')}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <FieldLabel htmlFor="doc-complaint">
                          主诉 / 检查目的（可选）
                        </FieldLabel>
                        <input
                          id="doc-complaint"
                          type="text"
                          value={docComplaint}
                          onChange={(e) => setDocComplaint(e.target.value)}
                          placeholder="例如：服药后复查空腹血糖与血尿酸"
                          className={INPUT_CLASS}
                        />
                      </div>
                      <div>
                        <FieldLabel htmlFor="doc-summary">
                          初步摘要备注（可选）
                        </FieldLabel>
                        <input
                          id="doc-summary"
                          type="text"
                          value={docSummary}
                          onChange={(e) => setDocSummary(e.target.value)}
                          placeholder="无外部模型时直接手填要点进入核对"
                          className={INPUT_CLASS}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </InnerCard>

            {/* Primary Velvety Deep-Plum Pill CTA */}
            <div className="flex flex-col items-stretch justify-between gap-2.5 sm:flex-row sm:items-center">
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                按人隔离去重 · 幂等键 {docIdemKey.slice(0, 8)}
              </span>
              <Button
                type="submit"
                variant="primary"
                size="lg"
                disabled={docMutation.isPending}
                className="w-full sm:w-auto sm:min-w-[200px]"
              >
                {docMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>正在上传入队...</span>
                  </>
                ) : (
                  <>
                    <Upload className="h-4 w-4 stroke-[1.75]" />
                    <span>上传并入队核对</span>
                  </>
                )}
              </Button>
            </div>
          </AmbientCard>
        </form>
      )}

      {/* ================================================================= */}
      {/* SOURCE VERIFICATION QUEUE (原件待核对队列)                         */}
      {/* ================================================================= */}
      <div ref={verifySectionRef}>
        <Card className="p-5 sm:p-6">
          <SectionHeader
            title="原件待核对队列"
            subtitle="所有导入资料均先进入待核对队列；人名冲突或 OCR 疑点强制人工勾选放行，绝不静默分档。"
            action={
              <div className="flex items-center gap-2">
                <StatusPill
                  tone={pendingJobs.length > 0 ? 'warning' : 'no_data'}
                  icon={pendingJobs.length > 0 ? AlertTriangle : FileCheck2}
                  label={`待核对 ${pendingJobs.length}`}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowAllJobs((v) => !v)}
                  className="whitespace-nowrap shrink-0"
                >
                  {showAllJobs
                    ? '仅看待核对'
                    : `全部记录 (${normalizedJobs.length})`}
                </Button>
              </div>
            }
          />

          {verifyFeedback && (
            <InlineAlert
              tone={verifyFeedback.tone}
              message={verifyFeedback.text}
              className="mt-4"
            />
          )}

          {importsQuery.isPending ? (
            <div className="mt-4 h-44 animate-pulse rounded-[22px] border border-border bg-surface-subtle/60" />
          ) : visibleJobs.length === 0 ? (
            <EmptyState
              className="mt-4"
              icon={FileCheck2}
              title="当前没有待核对导入任务"
              description="通过上方「拍资料」上传检查单、PDF 或手工记录后，将在此对照私有原件完成人工核对发布。"
            />
          ) : (
            <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Left Queue List */}
              <div className="space-y-2.5 lg:col-span-5">
                {visibleJobs.map((entry) => {
                  const job = entry.import_job;
                  const payload = parseCandidatePayload(job);
                  const title =
                    readStringField(payload, 'title') ||
                    entry.attachment?.original_filename ||
                    `导入任务 ${job.id.slice(0, 8)}`;
                  const isSelected = selectedEntry?.import_job.id === job.id;

                  return (
                    <button
                      key={job.id}
                      type="button"
                      onClick={() => setSelectedJobId(job.id)}
                      className={cn(
                        'w-full rounded-2xl border p-4 text-left transition-all',
                        isSelected
                          ? 'border-accent-lavender bg-accent-lavender-soft/65 shadow-xs'
                          : 'border-border bg-card hover:border-accent-lavender-border hover:bg-surface-subtle/60',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {title}
                        </p>
                        <StatusPill
                          className="shrink-0"
                          tone={
                            job.name_mismatch_detected
                              ? 'abnormal'
                              : job.status === 'confirmed'
                                ? 'sage'
                                : job.status === 'needs_review'
                                  ? 'warning'
                                  : 'no_data'
                          }
                          icon={
                            job.name_mismatch_detected
                              ? ShieldAlert
                              : job.status === 'confirmed'
                                ? CheckCircle2
                                : Clock
                          }
                          label={
                            job.name_mismatch_detected &&
                            job.status === 'needs_review'
                              ? '人名冲突阻断'
                              : importStatusLabel(job.status)
                          }
                        />
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
                        <span>{formatDateTime(job.created_at)}</span>
                        {entry.attachment && (
                          <>
                            <span>·</span>
                            <span className="truncate">
                              {entry.attachment.original_filename}
                            </span>
                          </>
                        )}
                      </div>

                      {job.name_mismatch_detected && (
                        <p className="mt-2 rounded-xl border border-destructive-border bg-destructive-surface px-2.5 py-1.5 text-[11px] font-medium text-destructive">
                          原件姓名「{job.extracted_patient_name || '未知'}
                          」与当前档案「{person.display_name}」不一致
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Right Split Review Workbench */}
              {selectedEntry && (
                <div className="lg:col-span-7">
                  <AmbientCard
                    tone={
                      selectedEntry.import_job.name_mismatch_detected
                        ? 'blush'
                        : 'lavender'
                    }
                    className="space-y-4 p-4 sm:p-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-foreground">
                          对照原件核对详情
                        </h3>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          任务 ID：{selectedEntry.import_job.id} · 算力提供方：
                          {selectedEntry.import_job.compute_provider || 'none'}
                        </p>
                      </div>
                      <StatusPill
                        tone={
                          selectedEntry.import_job.status === 'confirmed'
                            ? 'sage'
                            : selectedEntry.import_job.status === 'needs_review'
                              ? 'warning'
                              : 'no_data'
                        }
                        icon={
                          selectedEntry.import_job.status === 'confirmed'
                            ? CheckCircle2
                            : ClipboardCheck
                        }
                        label={importStatusLabel(
                          selectedEntry.import_job.status,
                        )}
                      />
                    </div>

                    {/* High-Contrast Rose-Crimson Blocking Alert on Name Mismatch */}
                    {selectedEntry.import_job.name_mismatch_detected && (
                      <div
                        role="alert"
                        className="rounded-2xl border border-destructive-border bg-destructive-surface p-4 text-destructive"
                      >
                        <div className="flex items-start gap-2.5">
                          <FileWarning className="mt-0.5 h-5 w-5 shrink-0 stroke-[1.75]" />
                          <div className="space-y-2">
                            <p className="text-xs font-semibold sm:text-sm">
                              原件姓名「
                              {selectedEntry.import_job
                                .extracted_patient_name || '未识别'}
                              」与当前档案「{person.display_name}
                              」不一致，禁止自动分档
                            </p>
                            <p className="text-xs leading-relaxed opacity-90">
                              系统已阻断自动发布以防止跨人串档。请仔细对照下方私有原件，确认无误后再手动勾选放行；若该原件属于其他家庭成员，请切换对应档案重新导入。
                            </p>
                            {selectedEntry.import_job.status ===
                              'needs_review' && (
                              <label className="mt-2 flex cursor-pointer items-start gap-2.5 rounded-xl border border-destructive-border bg-card px-3.5 py-2.5 text-xs font-medium text-foreground">
                                <input
                                  type="checkbox"
                                  checked={ackNameMismatch}
                                  onChange={(e) =>
                                    setAckNameMismatch(e.target.checked)
                                  }
                                  className="mt-0.5 h-4 w-4 accent-destructive"
                                />
                                <span>
                                  我已人工核对原件姓名与归属人无误，确认归档至「
                                  {person.display_name}」
                                </span>
                              </label>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Authenticated Inline Attachment Preview */}
                    {selectedEntry.attachment && (
                      <InlineAttachmentPreview
                        personId={person.id}
                        attachment={selectedEntry.attachment}
                        title={confirmTitle}
                        onOpenFull={() =>
                          onOpenSource({
                            personId: person.id,
                            attachmentId: selectedEntry.attachment!.id,
                            title: confirmTitle,
                            filename:
                              selectedEntry.attachment!.original_filename,
                            mimeType: selectedEntry.attachment!.mime_type,
                            sourceRefId:
                              selectedEntry.import_job.source_ref_id,
                            attributionRole: confirmAttribution,
                            pageNumber: Number(confirmPageNumber) || 1,
                          })
                        }
                      />
                    )}

                    {selectedEntry.import_job.status === 'needs_review' ? (
                      <InnerCard className="p-4 sm:p-5">
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            confirmMutation.mutate(selectedEntry.import_job);
                          }}
                          className="space-y-3.5"
                        >
                          {!canManage && (
                            <InlineAlert
                              tone="warning"
                              message="仅档案所有者（owner）或监护人（guardian）可确认并发布正式健康事实。"
                            />
                          )}

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <FieldLabel htmlFor="cfm-title" required>
                                正式记录标题
                              </FieldLabel>
                              <input
                                id="cfm-title"
                                type="text"
                                required
                                value={confirmTitle}
                                onChange={(e) =>
                                  setConfirmTitle(e.target.value)
                                }
                                className={INPUT_CLASS}
                              />
                            </div>
                            <div>
                              <FieldLabel htmlFor="cfm-attr">
                                来源归属属性
                              </FieldLabel>
                              <select
                                id="cfm-attr"
                                value={confirmAttribution}
                                onChange={(e) =>
                                  setConfirmAttribution(
                                    e.target.value as AttributionRole,
                                  )
                                }
                                className={cn(
                                  INPUT_CLASS,
                                  'whitespace-nowrap shrink-0',
                                )}
                              >
                                {ATTRIBUTION_ROLE_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div>
                              <FieldLabel htmlFor="cfm-type">
                                就诊类型
                              </FieldLabel>
                              <select
                                id="cfm-type"
                                value={confirmType}
                                onChange={(e) => setConfirmType(e.target.value)}
                                className={cn(
                                  INPUT_CLASS,
                                  'whitespace-nowrap shrink-0',
                                )}
                              >
                                {ENCOUNTER_TYPE_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <FieldLabel htmlFor="cfm-region">
                                身体区域
                              </FieldLabel>
                              <select
                                id="cfm-region"
                                value={confirmRegion}
                                onChange={(e) =>
                                  setConfirmRegion(e.target.value)
                                }
                                className={cn(
                                  INPUT_CLASS,
                                  'whitespace-nowrap shrink-0',
                                )}
                              >
                                {BODY_REGION_OPTIONS.map((r) => (
                                  <option key={r.code} value={r.code}>
                                    {r.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <FieldLabel htmlFor="cfm-page">
                                原件定位页码
                              </FieldLabel>
                              <input
                                id="cfm-page"
                                type="number"
                                min={1}
                                value={confirmPageNumber}
                                onChange={(e) =>
                                  setConfirmPageNumber(e.target.value)
                                }
                                className={cn(INPUT_CLASS, 'tabular-nums')}
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <FieldLabel htmlFor="cfm-occ" required>
                                事件发生日 (occurred_at)
                              </FieldLabel>
                              <input
                                id="cfm-occ"
                                type="datetime-local"
                                required
                                value={confirmOccurredAt}
                                onChange={(e) =>
                                  setConfirmOccurredAt(e.target.value)
                                }
                                className={cn(INPUT_CLASS, 'tabular-nums')}
                              />
                            </div>
                            <div>
                              <FieldLabel htmlFor="cfm-samp">
                                检测/采样日 (sampled_at)
                              </FieldLabel>
                              <input
                                id="cfm-samp"
                                type="datetime-local"
                                value={confirmSampledAt}
                                onChange={(e) =>
                                  setConfirmSampledAt(e.target.value)
                                }
                                className={cn(INPUT_CLASS, 'tabular-nums')}
                              />
                            </div>
                          </div>

                          <div>
                            <FieldLabel htmlFor="cfm-complaint">
                              主诉 / 核对要点
                            </FieldLabel>
                            <input
                              id="cfm-complaint"
                              type="text"
                              value={confirmComplaint}
                              onChange={(e) =>
                                setConfirmComplaint(e.target.value)
                              }
                              className={INPUT_CLASS}
                            />
                          </div>

                          <div>
                            <FieldLabel htmlFor="cfm-summary">
                              核对后正式摘要
                            </FieldLabel>
                            <textarea
                              id="cfm-summary"
                              rows={3}
                              value={confirmSummary}
                              onChange={(e) =>
                                setConfirmSummary(e.target.value)
                              }
                              className={INPUT_CLASS}
                            />
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                            {isSelectedMismatchBlocked ? (
                              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-destructive">
                                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                                <span>
                                  请先勾选上方「人工核对原件姓名无误」以解锁发布
                                </span>
                              </span>
                            ) : (
                              <span className="text-[11px] text-muted-foreground">
                                确认发布将生成 SourceRef 溯源链并写入 Revision
                                快照
                              </span>
                            )}

                            <Button
                              type="submit"
                              variant="primary"
                              size="lg"
                              disabled={
                                !canManage ||
                                isSelectedMismatchBlocked ||
                                confirmMutation.isPending
                              }
                            >
                              {confirmMutation.isPending
                                ? '正在发布...'
                                : '确认并发布'}
                            </Button>
                          </div>
                        </form>
                      </InnerCard>
                    ) : (
                      <InnerCard className="p-4 text-xs text-muted-foreground">
                        <p>
                          当前任务状态：
                          <strong className="text-foreground">
                            {importStatusLabel(
                              selectedEntry.import_job.status,
                            )}
                          </strong>
                          {selectedEntry.import_job.confirmed_at
                            ? ` · 确认时间 ${formatDateTime(selectedEntry.import_job.confirmed_at)}`
                            : ''}
                        </p>
                        <p className="mt-1">
                          分区：{bodyRegionLabel(confirmRegion)} ·
                          已完整保留原件溯源链。
                        </p>
                      </InnerCard>
                    )}
                  </AmbientCard>
                </div>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
