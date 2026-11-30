import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  Droplets,
  Eye,
  FileCheck2,
  FileText,
  FileUp,
  FileWarning,
  HeartPulse,
  History,
  Loader2,
  Pill,
  Plus,
  Scale,
  ShieldAlert,
  SlidersHorizontal,
  Thermometer,
  Upload,
  X,
  type LucideIcon,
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
import {
  BloodGlucoseRecorder,
  BloodPressureRecorder,
  TemperatureRecorder,
  UricAcidRecorder,
  WeightRecorder,
  type VitalSubmitRequest,
} from '@/components/VitalRecorders';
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
  saveBloodPressureMemory,
  saveCaptureTabMemory,
  saveDocumentMemory,
  saveMedicationMemory,
  saveMetricMemory,
  saveVitalCategoryMemory,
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
  importStatusLabel,
  roleLabel,
  toLocalDatetimeInput,
  toRFC3339FromLocalInput,
  todayDateStr,
} from '@/lib/format';
import {
  HOME_VITAL_CATEGORIES,
  type HomeVitalCategoryId,
} from '@/lib/metricPresets';
import type {
  AttachmentMeta,
  AttributionRole,
  DoseStatus,
  ImportJob,
  MedicationPlan,
  Observation,
  PersonWithGrant,
  SourceViewerTarget,
} from '@/lib/types';
import { cn } from '@/lib/utils';

type DoseTimePreset = 'now' | '30m_ago' | 'last_evening' | 'custom';
type DoseScalePreset = 'half' | 'standard' | 'one_half' | 'custom';

const HOME_CATEGORY_ICONS: Record<HomeVitalCategoryId, LucideIcon> = {
  glucose: Droplets,
  blood_pressure: HeartPulse,
  uric_acid: Activity,
  temperature: Thermometer,
  weight: Scale,
};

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

interface VitalBatchDraft {
  personId: string;
  personDisplayName: string;
  idemKey: string;
  request: VitalSubmitRequest;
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

function computeScaledDose(baseDose: string, multiplier: number): string | null {
  const parsed = Number(baseDose.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const scaled = Number((parsed * multiplier).toFixed(2));
  return String(scaled);
}

function categoryHasMemory(
  memory: PersonCaptureMemory,
  categoryId: HomeVitalCategoryId,
): boolean {
  switch (categoryId) {
    case 'glucose':
      return Boolean(
        memory.lastMetrics['glucose_fingerstick'] ||
          memory.lastMetrics['glucose_cgm'],
      );
    case 'blood_pressure':
      return Boolean(
        memory.lastBloodPressure ||
          memory.lastMetrics['bp_sys'] ||
          memory.lastMetrics['bp_dia'],
      );
    case 'uric_acid':
      return Boolean(
        memory.lastMetrics['uric_acid_home_umol'] ||
          memory.lastMetrics['uric_acid_home'],
      );
    case 'temperature':
      return Boolean(memory.lastMetrics['temperature']);
    case 'weight':
      return Boolean(memory.lastMetrics['weight']);
  }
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
          <span>正在安全加载私有原件...</span>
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
              原件已私存保护，点击「放大原件」可查看完整文件。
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
  const personIdRef = useRef(person.id);
  personIdRef.current = person.id;

  // Per-person local capture memory (strictly isolated by person.id)
  const [captureMem, setCaptureMem] = useState<PersonCaptureMemory>(() =>
    readCaptureMemory(person.id),
  );
  const [mode, setMode] = useState<CaptureTabMemory>(
    () => readCaptureMemory(person.id).lastTab ?? 'vital',
  );
  const [vitalCategory, setVitalCategory] = useState<HomeVitalCategoryId>(
    () => readCaptureMemory(person.id).lastVitalCategory ?? 'glucose',
  );
  const [vitalResetSignal, setVitalResetSignal] = useState(0);

  // Saved failed drafts for honest offline idempotent retry
  // Each new submission generates a fresh Idempotency-Key (avoiding sticky 409 conflicts on new timestamps/edits),
  // while failed*Draft preserves the exact failed draft + Idempotency-Key so OfflineBanner retries stay strictly idempotent.
  const [failedVitalDraft, setFailedVitalDraft] =
    useState<VitalBatchDraft | null>(null);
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
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);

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

  // --- Mode D: 待核对 (Source Verification Queue) ---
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

  // Strictly person-scoped capture memory (never leaks previous person's memory during person switch)
  const scopedMem = useMemo(
    () =>
      captureMem.personId === person.id
        ? captureMem
        : readCaptureMemory(person.id),
    [captureMem, person.id],
  );

  // Guard overview series strictly to current person.id to prevent cross-person leakage
  const safeOverviewSeries = useMemo(() => {
    if (!overviewQuery.data || overviewQuery.data.person.id !== person.id) {
      return undefined;
    }
    return overviewQuery.data.metric_series;
  }, [overviewQuery.data, person.id]);

  // Reset per-person state & load isolated capture memory whenever person switches
  useEffect(() => {
    const mem = readCaptureMemory(person.id);
    setCaptureMem(mem);
    setMode(mem.lastTab ?? 'vital');
    setVitalCategory(mem.lastVitalCategory ?? 'glucose');
    setVitalResetSignal(0);

    setExpandedPlanId(null);
    setActiveCheckInPlanId(null);
    setPickedMed(null);
    setPickedMoreOpen(false);
    setFailedVitalDraft(null);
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
  }, [person.id]);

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

  function handleVitalCategorySelect(nextCategory: HomeVitalCategoryId) {
    setVitalCategory(nextCategory);
    setCaptureBanner(null);
    const updated = saveVitalCategoryMemory(person.id, nextCategory);
    setCaptureMem(updated);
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
    setCaptureBanner(null);
  }

  function handleSelectDocFile(file: File | null) {
    setDocFile(file);
    setDocAudioConsent(false);
    if (file && !docTitleTouched && !docTitle.trim()) {
      setDocTitle(file.name.replace(/\.[^.]+$/, ''));
    }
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

  // --- Mutations (strictly bound to submitted personId to prevent cross-person leaks) ---

  const vitalBatchMutation = useMutation({
    mutationFn: async (draft: VitalBatchDraft): Promise<Observation[]> => {
      const results: Observation[] = [];
      for (const item of draft.request.observations) {
        const key = item.keySuffix
          ? `${draft.idemKey}:${item.keySuffix}`
          : draft.idemKey;
        const created = await createObservation(
          draft.personId,
          item.payload,
          key,
        );
        results.push(created);
      }
      return results;
    },
    onSuccess: (createdList, draft) => {
      const targetPersonId = createdList[0]?.person_id || draft.personId;
      void queryClient.invalidateQueries({
        queryKey: ['person', targetPersonId],
      });

      const memUpdate = draft.request.memoryUpdate;
      const savedMem =
        memUpdate.kind === 'blood_pressure'
          ? saveBloodPressureMemory(targetPersonId, {
              systolic: memUpdate.systolic,
              diastolic: memUpdate.diastolic,
              heartRate: memUpdate.heartRate,
              includeHeartRate: memUpdate.includeHeartRate,
              contextTag: memUpdate.contextTag,
              sourceDevice: memUpdate.sourceDevice,
              lastTab: 'vital',
            })
          : saveMetricMemory(targetPersonId, {
              presetId: memUpdate.presetId,
              category: memUpdate.category,
              value: memUpdate.value,
              contextTag: memUpdate.contextTag,
              sourceDevice: memUpdate.sourceDevice,
              unitRaw: memUpdate.unitRaw,
              glucoseUnit: memUpdate.glucoseUnit,
              uricAcidUnit: memUpdate.uricAcidUnit,
              lastTab: 'vital',
            });

      if (targetPersonId !== personIdRef.current) return;
      setCaptureMem(savedMem);
      setFailedVitalDraft(null);
      setVitalResetSignal((n) => n + 1);
      setCaptureBanner({
        tone: 'success',
        title: '记录已保存',
        text: `已为「${draft.personDisplayName}」保存 ${draft.request.summaryText}，并已同步更新「概况」趋势曲线。`,
      });
    },
    onError: (err: unknown, draft) => {
      if (draft.personId !== personIdRef.current) return;
      if (err instanceof ApiError && err.isNetworkError) {
        // Keep exact obsIdemKey & draft so retry replays identical deterministic keys without duplicates
        setFailedVitalDraft(draft);
        setCaptureBanner({
          tone: 'offline',
          title: '未上传：无法连接本地 healthd',
          text: '已保留当前测量数值，网络恢复后点击重试可安全保存且不会重复记录。',
          retryTarget: 'vital',
        });
      } else {
        setCaptureBanner({
          tone: 'error',
          text: err instanceof ApiError ? err.message : '保存测量读数失败，请重试。',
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
          text: `已保留「${draft.plan.medication_name}」本次打卡草稿，恢复连接后点击重试不会重复记录。`,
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
          text: `已保留「${draft.medication_name}」用药草稿，网络恢复后点击重试不会重复建档。`,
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
        lastTab: res.import_job.name_mismatch_detected ? 'verify' : 'document',
      });
      if (targetPersonId !== personIdRef.current) return;
      setCaptureMem(savedMem);
      setFailedDocDraft(null);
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
          title: '当前档案已存在相同原件（已自动跳过重复上传）',
          text:
            res.message ||
            `「${draft.personDisplayName}」档案中已存有完全相同的原件，未重复写入。`,
        });
      } else if (res.import_job.name_mismatch_detected) {
        setSelectedJobId(res.import_job.id);
        setMode('verify');
        setCaptureBanner({
          tone: 'warning',
          title: '检测到原件姓名与当前档案不一致，已拦截待人工核对',
          text: `原件姓名「${res.import_job.extracted_patient_name ?? ''}」与「${draft.personDisplayName}」不符，已为你跳转至「待核对」核对确认。`,
        });
      } else {
        setSelectedJobId(res.import_job.id);
        setCaptureBanner({
          tone: 'success',
          title: '原件已安全保存并进入「待核对」',
          text: `已保存至「${draft.personDisplayName}」私有空间，可继续拍照，或前往「待核对」人工确认发布。`,
          actionLabel: '去「待核对」确认',
          onAction: () => handleTabChange('verify'),
        });
      }
    },
    onError: (err: unknown, draft) => {
      if (draft.personId !== personIdRef.current) return;
      if (err instanceof ApiError && err.isNetworkError) {
        setFailedDocDraft(draft);
        setCaptureBanner({
          tone: 'offline',
          title: '未上传：无法连接本地 healthd',
          text: '已保留当前资料与附件草稿，网络恢复后点击重试可安全提交且不会重复入库。',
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
        text: '已人工确认并发布为正式健康记录，原件溯源定位与历史版本已完整保留。',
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

  function handleVitalSubmit(request: VitalSubmitRequest) {
    if (!canWrite) return;
    setFailedVitalDraft(null);
    vitalBatchMutation.mutate({
      personId: person.id,
      personDisplayName: person.display_name,
      idemKey: createIdempotencyKey(),
      request,
    });
  }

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
        resolvedAmount =
          computeScaledDose(plan.dose_amount, 0.5) ?? plan.dose_amount;
      } else if (doseScale === 'one_half') {
        resolvedAmount =
          computeScaledDose(plan.dose_amount, 1.5) ?? plan.dose_amount;
      } else if (doseScale === 'custom') {
        resolvedAmount = doseCustomAmount.trim() || plan.dose_amount;
        resolvedUnit = doseCustomUnit.trim() || plan.dose_unit;
      }
      if (status !== 'skipped' && status !== 'unknown') {
        resolvedTimeIso = computeDoseTimeIso(doseTimePreset, doseCustomTime);
      }
      notes = doseAdjustNotes.trim() || undefined;
    }

    setFailedDoseDraft(null);
    doseMutation.mutate({
      personId: person.id,
      idemKey: createIdempotencyKey(),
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
    setFailedPlanDraft(null);
    createPlanMutation.mutate({
      personId: person.id,
      planIdemKey: createIdempotencyKey(),
      doseIdemKey: createIdempotencyKey(),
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

  function buildDocDraft(): DocSubmitDraft {
    return {
      personId: person.id,
      personDisplayName: person.display_name,
      idemKey: createIdempotencyKey(),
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
    setFailedDocDraft(null);
    docMutation.mutate(buildDocDraft());
  }

  const isSelectedMismatchBlocked =
    Boolean(selectedEntry?.import_job.name_mismatch_detected) &&
    !ackNameMismatch;

  const tabs: readonly {
    value: CaptureTabMemory;
    label: string;
    icon: LucideIcon;
    badge?: number;
    amberBadge?: boolean;
  }[] = [
    { value: 'vital', label: '记数值', icon: Activity },
    {
      value: 'dose',
      label: '记用药',
      icon: Pill,
      badge: sortedActivePlans.length > 0 ? sortedActivePlans.length : undefined,
    },
    { value: 'document', label: '拍资料', icon: Camera },
    {
      value: 'verify',
      label: '待核对',
      icon: ClipboardCheck,
      badge: pendingJobs.length > 0 ? pendingJobs.length : undefined,
      amberBadge: pendingJobs.length > 0,
    },
  ];

  return (
    <div className="space-y-5">
      {/* Top Editorial Header + Clean 4-Tab Segmented Switcher */}
      <Card className="p-4 sm:p-6">
        <div className="flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between">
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
                日常居家自测滑一滑秒记、常用药一键打卡、医院报告拍照归档。
              </p>
            </div>
          </div>

          {pendingJobs.length > 0 && mode !== 'verify' && (
            <button
              type="button"
              onClick={() => handleTabChange('verify')}
              className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full border border-warning-border bg-warning-surface px-3 py-1.5 text-xs font-medium text-warning whitespace-nowrap transition-opacity hover:opacity-90 sm:self-center"
            >
              <AlertTriangle className="h-3.5 w-3.5 stroke-[1.6]" />
              <span className="tabular-nums">待核对原件 {pendingJobs.length}</span>
              <ArrowRight className="h-3 w-3 stroke-[1.75]" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Clean 4-Tab Segmented Switcher: 记数值 | 记用药 | 拍资料 | 待核对 */}
        <div className="mt-4">
          <div
            role="tablist"
            aria-label="随手记与原件核对模式"
            className="flex w-full items-center gap-0.5 rounded-full border border-border/90 bg-surface-subtle p-1"
          >
            {tabs.map((tab) => {
              const active = mode === tab.value;
              const Icon = tab.icon;
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleTabChange(tab.value)}
                  className={cn(
                    'inline-flex min-h-[36px] flex-1 items-center justify-center gap-1 rounded-full px-1.5 py-1.5 text-xs font-medium transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:gap-1.5 sm:px-3.5 sm:text-[13px]',
                    active
                      ? 'bg-card text-foreground shadow-[0_2px_10px_-2px_rgba(28,25,42,0.14)] dark:shadow-[0_2px_10px_-2px_rgba(0,0,0,0.5)]'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Icon
                    className="hidden h-3.5 w-3.5 shrink-0 stroke-[1.6] min-[380px]:inline-block"
                    aria-hidden="true"
                  />
                  <span className="whitespace-nowrap">{tab.label}</span>
                  {tab.badge !== undefined && (
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold tabular-nums',
                        tab.amberBadge
                          ? 'border border-warning-border bg-warning-surface text-warning'
                          : active
                            ? 'bg-surface-subtle text-foreground'
                            : 'bg-card/70 text-muted-foreground',
                      )}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Honest Feedback / Offline Banner */}
        {captureBanner && (
          <div className="mt-4">
            {captureBanner.tone === 'offline' ? (
              <OfflineBanner
                title={captureBanner.title}
                message={captureBanner.text}
                onRetry={() => {
                  if (captureBanner.retryTarget === 'vital' && failedVitalDraft) {
                    vitalBatchMutation.mutate(failedVitalDraft);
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
                  vitalBatchMutation.isPending ||
                  doseMutation.isPending ||
                  createPlanMutation.isPending ||
                  docMutation.isPending
                }
              />
            ) : (
              <div className="space-y-2">
                <InlineAlert
                  tone={captureBanner.tone}
                  title={captureBanner.title}
                  message={captureBanner.text}
                />
                {captureBanner.actionLabel && captureBanner.onAction && (
                  <div className="flex justify-end">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={captureBanner.onAction}
                    >
                      <span>{captureBanner.actionLabel}</span>
                      <ArrowRight className="h-3.5 w-3.5 stroke-[1.75]" />
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Card>

      {/* ================================================================= */}
      {/* MODE A: 记数值 — 5 Everyday Home Self-Measurement Categories ONLY  */}
      {/* ================================================================= */}
      {mode === 'vital' && (
        <div className="space-y-4">
          {!canWrite && (
            <InlineAlert
              tone="info"
              message="当前角色为只读权限，无法为该档案录入新的自测读数。"
            />
          )}

          {/* 5 Curated Home Self-Measurement Cards */}
          <div
            className="grid grid-cols-2 gap-2 sm:grid-cols-5"
            role="radiogroup"
            aria-label="选择日常居家自测项目"
          >
            {HOME_VITAL_CATEGORIES.map((cat, idx) => {
              const selected = vitalCategory === cat.id;
              const Icon = HOME_CATEGORY_ICONS[cat.id];
              const hasMem = categoryHasMemory(scopedMem, cat.id);
              const isLastOddMobile =
                idx === HOME_VITAL_CATEGORIES.length - 1;

              return (
                <button
                  key={cat.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => handleVitalCategorySelect(cat.id)}
                  className={cn(
                    'group relative flex flex-col items-start justify-between rounded-2xl border p-3 text-left transition-all',
                    isLastOddMobile && 'col-span-2 sm:col-span-1',
                    selected
                      ? 'border-primary bg-primary text-primary-foreground shadow-[0_8px_18px_-10px_rgba(35,30,48,0.55)]'
                      : 'border-border bg-card text-foreground hover:border-accent-coral-border hover:bg-accent-coral-soft/35',
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span
                      className={cn(
                        'flex h-7 w-7 items-center justify-center rounded-full border transition-colors',
                        selected
                          ? 'border-primary-foreground/20 bg-primary-foreground/12 text-primary-foreground'
                          : 'border-border bg-surface-subtle text-muted-foreground group-hover:text-foreground',
                      )}
                    >
                      <Icon className="h-3.5 w-3.5 stroke-[1.65]" aria-hidden="true" />
                    </span>
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums',
                        selected
                          ? 'bg-primary-foreground/15 text-primary-foreground'
                          : 'bg-surface-subtle text-muted-foreground',
                      )}
                    >
                      {cat.unitBadge}
                    </span>
                  </div>

                  <div className="mt-2.5 flex w-full items-baseline justify-between gap-1">
                    <span className="text-sm font-semibold tracking-[-0.01em] whitespace-nowrap">
                      {cat.title}
                    </span>
                    {hasMem && !selected && (
                      <span
                        title="已记忆上次读数"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-lavender"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <span
                    className={cn(
                      'mt-0.5 text-[11px] leading-tight',
                      selected
                        ? 'text-primary-foreground/75'
                        : 'text-muted-foreground',
                    )}
                  >
                    {cat.subtitle}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Sleek Warm Helper Hint Strip redirecting Hospital Lab / Reports to 「拍资料」 */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-accent-blush-border/75 bg-accent-blush-soft/45 px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2 text-foreground/90">
              <FileText
                className="h-3.5 w-3.5 shrink-0 text-accent-blush-fg stroke-[1.6]"
                aria-hidden="true"
              />
              <span>医院抽血化验、彩超或体检单？无需逐项手输</span>
            </div>
            <button
              type="button"
              onClick={() => handleTabChange('document')}
              className="inline-flex items-center gap-1 rounded-full border border-accent-blush-border bg-card px-3 py-1 text-xs font-medium text-accent-blush-fg whitespace-nowrap transition-colors hover:bg-accent-blush-soft"
            >
              <span>去「拍资料」拍照归档</span>
              <ArrowRight className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
            </button>
          </div>

          {/* Specialized Metric-Specific Recorder */}
          {vitalCategory === 'glucose' && (
            <BloodGlucoseRecorder
              key={`${person.id}:glucose`}
              person={person}
              memory={scopedMem}
              overviewSeries={safeOverviewSeries}
              canWrite={canWrite}
              submitting={vitalBatchMutation.isPending}
              resetSignal={vitalResetSignal}
              onSubmit={handleVitalSubmit}
            />
          )}

          {vitalCategory === 'blood_pressure' && (
            <BloodPressureRecorder
              key={`${person.id}:blood_pressure`}
              person={person}
              memory={scopedMem}
              overviewSeries={safeOverviewSeries}
              canWrite={canWrite}
              submitting={vitalBatchMutation.isPending}
              resetSignal={vitalResetSignal}
              onSubmit={handleVitalSubmit}
            />
          )}

          {vitalCategory === 'uric_acid' && (
            <UricAcidRecorder
              key={`${person.id}:uric_acid`}
              person={person}
              memory={scopedMem}
              overviewSeries={safeOverviewSeries}
              canWrite={canWrite}
              submitting={vitalBatchMutation.isPending}
              resetSignal={vitalResetSignal}
              onSubmit={handleVitalSubmit}
            />
          )}

          {vitalCategory === 'temperature' && (
            <TemperatureRecorder
              key={`${person.id}:temperature`}
              person={person}
              memory={scopedMem}
              overviewSeries={safeOverviewSeries}
              canWrite={canWrite}
              submitting={vitalBatchMutation.isPending}
              resetSignal={vitalResetSignal}
              onSubmit={handleVitalSubmit}
            />
          )}

          {vitalCategory === 'weight' && (
            <WeightRecorder
              key={`${person.id}:weight`}
              person={person}
              memory={scopedMem}
              overviewSeries={safeOverviewSeries}
              canWrite={canWrite}
              submitting={vitalBatchMutation.isPending}
              resetSignal={vitalResetSignal}
              onSubmit={handleVitalSubmit}
            />
          )}
        </div>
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
              subtitle="置顶展示本档案在用与曾用药物一键复用；内置常见慢病与家庭常备药，也支持任意自定义药名。"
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
                            <FieldLabel htmlFor="picked-inst">
                              用法与医嘱说明
                            </FieldLabel>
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
                            <FieldLabel htmlFor="picked-doc">
                              开方医生（可选）
                            </FieldLabel>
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
              subtitle={`文件仅加密私存于「${person.display_name}」专属空间，上传后在「待核对」人工确认发布。`}
            />

            {!canManage && (
              <InlineAlert
                tone="info"
                message="当前角色非档案所有者或监护人，可能无法提交新原件导入任务（以服务端授权为准）。"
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
                    : '拍照或选择检查单、化验单、PDF 或录音'}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  医院血常规、生化全套、彩超或体检单直接拍照即可；不选文件亦可作手工自记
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

              {/* Clean Single-Line Optional Title Input */}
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

              {/* 1-Tap Body Region Pills */}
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
                          className={cn(INPUT_CLASS, 'shrink-0 whitespace-nowrap')}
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
                          事件发生日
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
                          检测/采样日（可选）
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

            {/* Primary Velvety Deep-Plum Pill CTA (ZERO developer UUID jargon) */}
            <div className="flex flex-col items-stretch justify-between gap-2.5 sm:flex-row sm:items-center">
              <span className="text-[11px] text-muted-foreground">
                按人隔离私存 · 同档案自动防重复上传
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
      {/* MODE D: 待核对 — Clean Dedicated Source Verification Tab           */}
      {/* ================================================================= */}
      {mode === 'verify' && (
        <Card className="p-5 sm:p-6">
          <SectionHeader
            title="原件待核对队列"
            subtitle="所有导入资料均先进入待核对队列；人名冲突或疑点强制人工勾选放行，绝不静默分档。"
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
                  className="shrink-0 whitespace-nowrap"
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
              title="当前没有待核对原件"
              description="通过「拍资料」上传医院检验单、PDF 或手工记录后，将在此对照私有原件完成人工核对发布。"
              action={
                <Button
                  variant="outline"
                  size="md"
                  onClick={() => handleTabChange('document')}
                >
                  <Camera className="h-4 w-4 stroke-[1.6]" />
                  <span>去「拍资料」上传原件</span>
                </Button>
              }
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
                    '待核对检查资料';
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
                        <p className="text-[11px] text-muted-foreground">
                          外部模型：
                          {!selectedEntry.import_job.compute_provider ||
                          selectedEntry.import_job.compute_provider === 'none'
                            ? '已关闭（本地人工核对）'
                            : selectedEntry.import_job.compute_provider}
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
                              message="仅档案所有者或监护人可确认并发布正式健康记录。"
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
                                  'shrink-0 whitespace-nowrap',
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
                                  'shrink-0 whitespace-nowrap',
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
                                  'shrink-0 whitespace-nowrap',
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
                                事件发生日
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
                                检测/采样日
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
                                确认发布后保留原件溯源定位与历史版本快照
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
      )}
    </div>
  );
}
