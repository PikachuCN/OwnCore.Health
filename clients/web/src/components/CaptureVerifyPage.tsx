import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  FileCheck2,
  FileWarning,
  Loader2,
  Pill,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Button,
  Card,
  EmptyState,
  FieldLabel,
  INPUT_CLASS,
  InlineAlert,
  OfflineBanner,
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
  createObservation,
  fetchAttachmentBlob,
  listImports,
  listMedicationPlans,
  normalizeImportEntry,
} from '@/lib/api';
import { getPersonRole } from '@/lib/auth';
import {
  ATTRIBUTION_ROLE_OPTIONS,
  BODY_REGION_OPTIONS,
  CONTEXT_TAG_OPTIONS,
  ENCOUNTER_TYPE_OPTIONS,
  bodyRegionLabel,
  canManagePerson,
  canWriteDoseOrVitals,
  formatBytes,
  formatDateTime,
  importStatusLabel,
  toLocalDatetimeInput,
  toRFC3339FromLocalInput,
} from '@/lib/format';
import type {
  AbnormalFlag,
  AttachmentMeta,
  AttributionRole,
  ContextTag,
  DoseStatus,
  ImportJob,
  PersonWithGrant,
  SourceViewerTarget,
} from '@/lib/types';
import { cn } from '@/lib/utils';

type CaptureMode = 'document' | 'vital' | 'dose';

interface MetricPreset {
  id: string;
  label: string;
  category: string;
  metric_code: string;
  metric_name: string;
  body_region: string;
  unit_raw: string;
  source_device: string;
  device_label: string;
  ref_range_raw: string;
  default_context: ContextTag;
}

const METRIC_PRESETS: MetricPreset[] = [
  {
    id: 'glucose_fingerstick',
    label: '空腹指尖血糖 (mmol/L · 家用血糖仪)',
    category: 'metabolic',
    metric_code: 'glucose',
    metric_name: '空腹指尖血糖',
    body_region: 'metabolic',
    unit_raw: 'mmol/L',
    source_device: 'fingerstick_meter',
    device_label: '指尖血糖仪',
    ref_range_raw: '3.9 - 6.1',
    default_context: 'fasting',
  },
  {
    id: 'glucose_cgm',
    label: '动态血糖 CGM (mg/dL · 传感器分轨)',
    category: 'metabolic',
    metric_code: 'glucose',
    metric_name: '动态血糖 (CGM)',
    body_region: 'metabolic',
    unit_raw: 'mg/dL',
    source_device: 'cgm_sensor',
    device_label: 'CGM 动态传感器',
    ref_range_raw: '70 - 140',
    default_context: 'postprandial',
  },
  {
    id: 'uric_acid_lab',
    label: '医院血清尿酸 (μmol/L · 医院检验)',
    category: 'metabolic',
    metric_code: 'uric_acid',
    metric_name: '血清尿酸',
    body_region: 'metabolic',
    unit_raw: 'μmol/L',
    source_device: 'hospital_lab',
    device_label: '医院检验科',
    ref_range_raw: '208 - 428',
    default_context: 'fasting',
  },
  {
    id: 'uric_acid_home',
    label: '家用血尿酸 (mg/dL · 家用仪器分轨)',
    category: 'metabolic',
    metric_code: 'uric_acid',
    metric_name: '家用血尿酸',
    body_region: 'metabolic',
    unit_raw: 'mg/dL',
    source_device: 'home_uric_meter',
    device_label: '家用尿酸仪',
    ref_range_raw: '3.5 - 7.2',
    default_context: 'fasting',
  },
  {
    id: 'bp_sys',
    label: '收缩压 (mmHg · 上臂血压计)',
    category: 'vital',
    metric_code: 'systolic_bp',
    metric_name: '收缩压',
    body_region: 'cardiovascular',
    unit_raw: 'mmHg',
    source_device: 'home_bp_cuff',
    device_label: '家用上臂血压计',
    ref_range_raw: '90 - 129',
    default_context: 'resting',
  },
  {
    id: 'heart_rate',
    label: '静息心率 (bpm · 手环/血压计)',
    category: 'vital',
    metric_code: 'heart_rate',
    metric_name: '静息心率',
    body_region: 'cardiovascular',
    unit_raw: 'bpm',
    source_device: 'home_bp_cuff',
    device_label: '家用监测仪',
    ref_range_raw: '60 - 100',
    default_context: 'resting',
  },
  {
    id: 'custom',
    label: '自定义指标与单位',
    category: 'vital',
    metric_code: 'custom_metric',
    metric_name: '',
    body_region: 'metabolic',
    unit_raw: '',
    source_device: 'manual',
    device_label: '手动录入',
    ref_range_raw: '',
    default_context: 'unknown',
  },
];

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
    <div className="rounded-xl border border-border bg-surface-subtle/40 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-foreground">
            {attachment.original_filename}
          </p>
          <p className="text-[11px] text-muted-foreground tabular-nums">
            {mimeType} · {formatBytes(attachment.size_bytes)}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onOpenFull}>
          <Eye className="h-3.5 w-3.5" />
          <span>放大原件</span>
        </Button>
      </div>

      {loading && (
        <div className="flex h-36 items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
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
              className="max-h-56 w-full rounded-lg border border-border bg-card object-contain p-1"
            />
          ) : mimeType === 'application/pdf' ? (
            <iframe
              src={blobUrl}
              title={title}
              className="h-56 w-full rounded-lg border border-border bg-card"
            />
          ) : textPreview !== null ? (
            <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-card p-2.5 font-mono text-[11px] whitespace-pre-wrap text-foreground">
              {textPreview}
            </pre>
          ) : (
            <p className="rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground">
              已安全加密/私存原件，点击「放大原件」可下载查看。
            </p>
          )}
        </>
      )}
    </div>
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

  const [mode, setMode] = useState<CaptureMode>('document');

  // Persistent Idempotency-Keys per draft (reused on retry after offline/network error!)
  const [docIdemKey, setDocIdemKey] = useState<string>(createIdempotencyKey);
  const [obsIdemKey, setObsIdemKey] = useState<string>(createIdempotencyKey);
  const [doseIdemKey, setDoseIdemKey] = useState<string>(createIdempotencyKey);

  const [captureBanner, setCaptureBanner] = useState<{
    tone: 'success' | 'warning' | 'error' | 'info' | 'offline';
    title?: string;
    text: string;
  } | null>(null);

  // --- Mode 1: 拍资料 (Document / Manual Import) ---
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docTitle, setDocTitle] = useState('');
  const [docEncounterType, setDocEncounterType] = useState('outpatient');
  const [docBodyRegion, setDocBodyRegion] = useState('metabolic');
  const [docOccurredAt, setDocOccurredAt] = useState(() => toLocalDatetimeInput());
  const [docSampledAt, setDocSampledAt] = useState('');
  const [docExtractedName, setDocExtractedName] = useState('');
  const [docComplaint, setDocComplaint] = useState('');
  const [docSummary, setDocSummary] = useState('');
  const [docAudioConsent, setDocAudioConsent] = useState(false);

  // --- Mode 2: 记数值 (Quick Observation) ---
  const [presetId, setPresetId] = useState<string>(METRIC_PRESETS[0]!.id);
  const [obsMetricCode, setObsMetricCode] = useState(METRIC_PRESETS[0]!.metric_code);
  const [obsMetricName, setObsMetricName] = useState(METRIC_PRESETS[0]!.metric_name);
  const [obsCategory, setObsCategory] = useState(METRIC_PRESETS[0]!.category);
  const [obsBodyRegion, setObsBodyRegion] = useState(METRIC_PRESETS[0]!.body_region);
  const [obsValue, setObsValue] = useState('');
  const [obsUnit, setObsUnit] = useState(METRIC_PRESETS[0]!.unit_raw);
  const [obsDevice, setObsDevice] = useState(METRIC_PRESETS[0]!.source_device);
  const [obsRefRange, setObsRefRange] = useState(METRIC_PRESETS[0]!.ref_range_raw);
  const [obsAbnormal, setObsAbnormal] = useState<AbnormalFlag>('unknown');
  const [obsContext, setObsContext] = useState<ContextTag>(
    METRIC_PRESETS[0]!.default_context,
  );
  const [obsSampledAt, setObsSampledAt] = useState(() => toLocalDatetimeInput());
  const [obsNotes, setObsNotes] = useState('');

  // --- Mode 3: 记用药 (Quick Dose Event) ---
  const [dosePlanId, setDosePlanId] = useState('');
  const [doseStatus, setDoseStatus] = useState<DoseStatus>('taken');
  const [doseActualTime, setDoseActualTime] = useState(() => toLocalDatetimeInput());
  const [doseAmount, setDoseAmount] = useState('');
  const [doseUnit, setDoseUnit] = useState('');
  const [doseNotes, setDoseNotes] = useState('');

  // --- Verification Queue ---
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

  // Reset form keys and selection cleanly when switching person
  useEffect(() => {
    setSelectedJobId(null);
    setAckNameMismatch(false);
    setVerifyFeedback(null);
    setCaptureBanner(null);
    setDosePlanId('');
    setDocIdemKey(createIdempotencyKey());
    setObsIdemKey(createIdempotencyKey());
    setDoseIdemKey(createIdempotencyKey());
  }, [person.id]);

  const importsQuery = useQuery({
    queryKey: ['person', person.id, 'imports'],
    queryFn: ({ signal }) => listImports(person.id, signal),
  });

  const medPlansQuery = useQuery({
    queryKey: ['person', person.id, 'medication-plans'],
    queryFn: ({ signal }) => listMedicationPlans(person.id, signal),
  });

  const activePlans = useMemo(
    () => (medPlansQuery.data?.items ?? []).filter((p) => p.status === 'active'),
    [medPlansQuery.data],
  );

  useEffect(() => {
    if (!dosePlanId && activePlans[0]) {
      setDosePlanId(activePlans[0].id);
      setDoseAmount(activePlans[0].dose_amount);
      setDoseUnit(activePlans[0].dose_unit);
    }
  }, [activePlans, dosePlanId]);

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

  function handlePresetChange(nextId: string) {
    setPresetId(nextId);
    const preset = METRIC_PRESETS.find((p) => p.id === nextId);
    if (!preset) return;
    setObsCategory(preset.category);
    setObsMetricCode(preset.metric_code);
    setObsMetricName(preset.metric_name);
    setObsBodyRegion(preset.body_region);
    setObsUnit(preset.unit_raw);
    setObsDevice(preset.source_device);
    setObsRefRange(preset.ref_range_raw);
    setObsContext(preset.default_context);
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    setDocFile(file);
    setDocAudioConsent(false);
    if (file && !docTitle.trim()) {
      setDocTitle(file.name.replace(/\.[^.]+$/, ''));
    }
    setDocIdemKey(createIdempotencyKey());
  }

  const docMutation = useMutation({
    mutationFn: async () => {
      const occurredIso = toRFC3339FromLocalInput(docOccurredAt);
      const sampledIso = docSampledAt ? toRFC3339FromLocalInput(docSampledAt) : null;

      if (docFile) {
        const fd = new FormData();
        fd.append('file', docFile);
        fd.append('title', docTitle.trim() || docFile.name);
        fd.append('encounter_type', docEncounterType);
        fd.append('body_region', docBodyRegion);
        fd.append('occurred_at', occurredIso);
        if (sampledIso) fd.append('sampled_at', sampledIso);
        if (docComplaint.trim()) fd.append('chief_complaint', docComplaint.trim());
        if (docSummary.trim()) fd.append('summary', docSummary.trim());
        if (docExtractedName.trim()) {
          fd.append('extracted_patient_name', docExtractedName.trim());
        }
        const isAudio = docFile.type.startsWith('audio/');
        fd.append(
          'job_type',
          isAudio
            ? 'audio_transcript'
            : docFile.type === 'application/pdf'
              ? 'pdf_text'
              : 'ocr_image',
        );
        if (isAudio) {
          fd.append('consent_recorded', docAudioConsent ? 'true' : 'false');
        }
        return createImportMultipart(person.id, fd, docIdemKey);
      }

      return createImportManual(
        person.id,
        {
          title: docTitle.trim(),
          encounter_type: docEncounterType,
          body_region: docBodyRegion,
          occurred_at: occurredIso,
          sampled_at: sampledIso,
          chief_complaint: docComplaint.trim() || undefined,
          summary: docSummary.trim() || undefined,
          extracted_patient_name: docExtractedName.trim() || undefined,
          job_type: 'manual_capture',
        },
        docIdemKey,
      );
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
      // Rotate Idempotency-Key ONLY after success!
      setDocIdemKey(createIdempotencyKey());
      setDocFile(null);
      setDocTitle('');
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
            `「${person.display_name}」档案中已存在相同 SHA-256 摘要的原件，已标记为同档案重复跳过，未重复写入。`,
        });
      } else if (res.import_job.name_mismatch_detected) {
        setSelectedJobId(res.import_job.id);
        setCaptureBanner({
          tone: 'warning',
          title: '已入队待人工核对（检测到原件姓名不一致）',
          text: `原件姓名「${res.import_job.extracted_patient_name ?? ''}」与当前档案「${person.display_name}」不符，系统已阻断自动发布，请在下方核对队列中人工确认。`,
        });
      } else {
        setSelectedJobId(res.import_job.id);
        setCaptureBanner({
          tone: 'success',
          title: '原件/采集已进入待核对队列',
          text: `已安全保存至「${person.display_name}」私有空间，请在下方原件核对队列完成确认发布。`,
        });
      }
    },
    onError: (err: unknown) => {
      if (err instanceof ApiError && err.isNetworkError) {
        // Keep exact same docIdemKey so retry is strictly idempotent!
        setCaptureBanner({
          tone: 'offline',
          title: '未上传：无法连接本地 healthd',
          text: `已保留当前表单与幂等键（${docIdemKey.slice(0, 8)}...），网络恢复后点击提交可安全重试且不会重复入库。`,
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

  const obsMutation = useMutation({
    mutationFn: async () => {
      const sampledIso = toRFC3339FromLocalInput(obsSampledAt);
      const parsedNum = Number(obsValue.trim());
      return createObservation(
        person.id,
        {
          category: obsCategory,
          metric_code: obsMetricCode.trim(),
          metric_name: obsMetricName.trim(),
          body_region: obsBodyRegion,
          value_raw: obsValue.trim(),
          value_num: Number.isFinite(parsedNum) ? parsedNum : null,
          unit_raw: obsUnit.trim(),
          ref_range_raw: obsRefRange.trim(),
          abnormal_flag: obsAbnormal,
          sampled_at: sampledIso,
          sampled_tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
          source_device: obsDevice.trim() || 'manual',
          context_tag: obsContext,
          occurred_at: sampledIso,
          notes: obsNotes.trim() || undefined,
        },
        obsIdemKey,
      );
    },
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
      setObsIdemKey(createIdempotencyKey());
      setObsValue('');
      setObsNotes('');
      setCaptureBanner({
        tone: 'success',
        title: '指标数值已保存',
        text: `已为「${person.display_name}」记录 ${created.metric_name} ${created.value_raw} ${created.unit_raw}（设备：${created.source_device}），并按原单位分轨更新趋势图。`,
      });
    },
    onError: (err: unknown) => {
      if (err instanceof ApiError && err.isNetworkError) {
        setCaptureBanner({
          tone: 'offline',
          title: '未上传：无法连接本地 healthd',
          text: `已保留当前体征数值与幂等键（${obsIdemKey.slice(0, 8)}...），网络恢复后可安全重试。`,
        });
      } else {
        setCaptureBanner({
          tone: 'error',
          text: err instanceof ApiError ? err.message : '保存指标数值失败。',
        });
      }
    },
  });

  const doseMutation = useMutation({
    mutationFn: async () => {
      const actualIso =
        doseStatus === 'skipped' || doseStatus === 'unknown'
          ? null
          : toRFC3339FromLocalInput(doseActualTime);
      return createDoseEvent(
        person.id,
        {
          medication_plan_id: dosePlanId,
          status: doseStatus,
          actual_time: actualIso,
          actual_dose: doseAmount.trim() || undefined,
          actual_dose_unit: doseUnit.trim() || undefined,
          occurred_at: actualIso ?? new Date().toISOString(),
          notes: doseNotes.trim() || undefined,
        },
        doseIdemKey,
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
      setDoseIdemKey(createIdempotencyKey());
      setDoseNotes('');
      if (doseStatus === 'skipped') {
        setCaptureBanner({
          tone: 'info',
          title: '已记录本次跳过',
          text: '已如实保存跳过记录。如需补服或调整时间请咨询医生，系统绝不自动建议补服剂量。',
        });
      } else {
        setCaptureBanner({
          tone: 'success',
          title: '服药执行记录已保存',
          text: '实际服药记录已独立入库，并同步展示于指标趋势图的服药时间轨。',
        });
      }
    },
    onError: (err: unknown) => {
      if (err instanceof ApiError && err.isNetworkError) {
        setCaptureBanner({
          tone: 'offline',
          title: '未上传：无法连接本地 healthd',
          text: `已保留当前用药打卡与幂等键（${doseIdemKey.slice(0, 8)}...），网络恢复后可安全重试。`,
        });
      } else {
        setCaptureBanner({
          tone: 'error',
          text: err instanceof ApiError ? err.message : '保存服药打卡失败。',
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
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
      setVerifyFeedback({
        tone: 'success',
        text: `已人工确认并发布正式记录${res.source_ref ? `（溯源锚点 ${res.source_ref.id}）` : ''}，原件与历史版本已完整保留。`,
      });
    },
    onError: (err: unknown) => {
      setVerifyFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '确认发布失败。',
      });
    },
  });

  function handleDocSubmit(e: FormEvent) {
    e.preventDefault();
    if (!docFile && !docTitle.trim()) {
      setCaptureBanner({
        tone: 'warning',
        text: '请选择要上传的原件文件，或填写手工记录标题。',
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
    docMutation.mutate();
  }

  function handleObsSubmit(e: FormEvent) {
    e.preventDefault();
    if (!obsMetricName.trim() || !obsValue.trim() || !obsUnit.trim()) {
      setCaptureBanner({
        tone: 'warning',
        text: '请完整填写指标名称、数值与原始单位。',
      });
      return;
    }
    obsMutation.mutate();
  }

  function handleDoseSubmit(e: FormEvent) {
    e.preventDefault();
    if (!dosePlanId) {
      setCaptureBanner({
        tone: 'warning',
        text: '请先选择在用药物计划（如尚未建计划，可前往总览页新增）。',
      });
      return;
    }
    doseMutation.mutate();
  }

  const isSelectedMismatchBlocked =
    Boolean(selectedEntry?.import_job.name_mismatch_detected) && !ackNameMismatch;

  return (
    <div className="space-y-6">
      {/* Quick Capture Section (Mobile-First 3 Big Action Cards) */}
      <Card className="p-4 sm:p-5">
        <SectionHeader
          title="快捷录入（拍资料 · 记数值 · 记用药）"
          subtitle={`当前写入目标档案：「${person.display_name}」· 每次录入均携带唯一幂等键，断网失败保留草稿安全重试。`}
        />

        {/* 3 Large Touch-Friendly Quick Entry Cards */}
        <div
          className="mt-4 grid grid-cols-3 gap-2.5 sm:gap-3"
          role="tablist"
          aria-label="快捷录入模式"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'document'}
            onClick={() => {
              setMode('document');
              setCaptureBanner(null);
            }}
            className={cn(
              'flex min-h-[78px] flex-col items-start justify-between rounded-xl border p-3 text-left transition-colors sm:min-h-[84px] sm:p-4',
              mode === 'document'
                ? 'border-primary bg-accent text-accent-foreground'
                : 'border-border bg-surface-subtle/50 text-foreground hover:bg-surface-subtle',
            )}
          >
            <Camera className="h-5 w-5 stroke-[1.75]" aria-hidden="true" />
            <div>
              <p className="text-xs font-semibold sm:text-sm">拍资料</p>
              <p className="hidden text-[11px] opacity-80 sm:block">
                拍照、PDF、录音或自记
              </p>
            </div>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mode === 'vital'}
            onClick={() => {
              setMode('vital');
              setCaptureBanner(null);
            }}
            className={cn(
              'flex min-h-[78px] flex-col items-start justify-between rounded-xl border p-3 text-left transition-colors sm:min-h-[84px] sm:p-4',
              mode === 'vital'
                ? 'border-primary bg-accent text-accent-foreground'
                : 'border-border bg-surface-subtle/50 text-foreground hover:bg-surface-subtle',
            )}
          >
            <Activity className="h-5 w-5 stroke-[1.75]" aria-hidden="true" />
            <div>
              <p className="text-xs font-semibold sm:text-sm">记数值</p>
              <p className="hidden text-[11px] opacity-80 sm:block">
                血糖、尿酸、血压分轨记录
              </p>
            </div>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mode === 'dose'}
            onClick={() => {
              setMode('dose');
              setCaptureBanner(null);
            }}
            className={cn(
              'flex min-h-[78px] flex-col items-start justify-between rounded-xl border p-3 text-left transition-colors sm:min-h-[84px] sm:p-4',
              mode === 'dose'
                ? 'border-primary bg-accent text-accent-foreground'
                : 'border-border bg-surface-subtle/50 text-foreground hover:bg-surface-subtle',
            )}
          >
            <Pill className="h-5 w-5 stroke-[1.75]" aria-hidden="true" />
            <div>
              <p className="text-xs font-semibold sm:text-sm">记用药</p>
              <p className="hidden text-[11px] opacity-80 sm:block">
                已用、补记或跳过打卡
              </p>
            </div>
          </button>
        </div>

        {/* Honest Feedback / Offline Banner */}
        {captureBanner && (
          <div className="mt-4">
            {captureBanner.tone === 'offline' ? (
              <OfflineBanner
                title={captureBanner.title}
                message={captureBanner.text}
                onRetry={() => {
                  if (mode === 'document') docMutation.mutate();
                  if (mode === 'vital') obsMutation.mutate();
                  if (mode === 'dose') doseMutation.mutate();
                }}
                retrying={
                  docMutation.isPending ||
                  obsMutation.isPending ||
                  doseMutation.isPending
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

        {/* Mode 1 Form: 拍资料 */}
        {mode === 'document' && (
          <form onSubmit={handleDocSubmit} className="mt-4 space-y-4">
            {!canManage && (
              <InlineAlert
                tone="info"
                message="当前角色非档案所有者或监护人，可能无法提交新原件导入任务（以服务端 Grant 鉴权为准）。"
              />
            )}

            <div className="rounded-xl border border-dashed border-input bg-surface-subtle/40 p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-foreground">
                    上传检查单拍照、PDF、SVG 或音频原件（可选）
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    原件仅写入「{person.display_name}」私有目录，按人单独 SHA-256 查重；留空则按手工自记入队核对。
                  </p>
                </div>
                <label className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-subtle">
                  <Upload className="h-3.5 w-3.5 stroke-[1.75]" />
                  <span>{docFile ? '更换文件' : '选择文件 / 拍照'}</span>
                  <input
                    type="file"
                    accept="image/*,.pdf,.svg,.txt,.csv,audio/*"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
              </div>
              {docFile && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
                  <span className="truncate font-medium text-foreground">
                    {docFile.name}
                  </span>
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                    <span>{formatBytes(docFile.size)}</span>
                    <button
                      type="button"
                      onClick={() => setDocFile(null)}
                      className="text-destructive hover:underline"
                    >
                      移除
                    </button>
                  </div>
                </div>
              )}
              {docFile && docFile.type.startsWith('audio/') && (
                <label className="mt-3 flex items-start gap-2 rounded-lg border border-warning-border bg-warning-surface p-2.5 text-xs text-warning">
                  <input
                    type="checkbox"
                    checked={docAudioConsent}
                    onChange={(e) => setDocAudioConsent(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-primary"
                  />
                  <span>
                    我确认该就医/咨询录音已取得现场全部参与者明确同意（未同意严禁上传录音）。
                  </span>
                </label>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <FieldLabel htmlFor="doc-title" required={!docFile}>
                  记录标题
                </FieldLabel>
                <input
                  id="doc-title"
                  type="text"
                  value={docTitle}
                  onChange={(e) => setDocTitle(e.target.value)}
                  placeholder="例如：内分泌科复诊检验单"
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <FieldLabel htmlFor="doc-extracted-name">
                  原件识别姓名（可选，用于防串人核对）
                </FieldLabel>
                <input
                  id="doc-extracted-name"
                  type="text"
                  value={docExtractedName}
                  onChange={(e) => setDocExtractedName(e.target.value)}
                  placeholder={`留空默认无冲突；若填异名如「林明渊」将触发强制阻断`}
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <FieldLabel htmlFor="doc-type">就诊/来源类型</FieldLabel>
                <select
                  id="doc-type"
                  value={docEncounterType}
                  onChange={(e) => setDocEncounterType(e.target.value)}
                  className={INPUT_CLASS}
                >
                  {ENCOUNTER_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <FieldLabel htmlFor="doc-region">身体区域</FieldLabel>
                <select
                  id="doc-region"
                  value={docBodyRegion}
                  onChange={(e) => setDocBodyRegion(e.target.value)}
                  className={INPUT_CLASS}
                >
                  {BODY_REGION_OPTIONS.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <FieldLabel htmlFor="doc-occurred" required>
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
                <FieldLabel htmlFor="doc-sampled">检测/采样日（可选）</FieldLabel>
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
                <FieldLabel htmlFor="doc-complaint">主诉 / 检查目的（可选）</FieldLabel>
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
                <FieldLabel htmlFor="doc-summary">初步摘要备注（可选）</FieldLabel>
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

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                幂等键：{docIdemKey.slice(0, 13)}...
              </span>
              <Button
                type="submit"
                variant="primary"
                size="lg"
                disabled={docMutation.isPending}
              >
                {docMutation.isPending ? '正在上传入队...' : '提交至待核对队列'}
              </Button>
            </div>
          </form>
        )}

        {/* Mode 2 Form: 记数值 */}
        {mode === 'vital' && (
          <form onSubmit={handleObsSubmit} className="mt-4 space-y-4">
            {!canWrite && (
              <InlineAlert
                tone="info"
                message="当前角色为只读权限，无法录入新的指标数值。"
              />
            )}

            <div>
              <FieldLabel htmlFor="obs-preset">指标与设备模板（严格分轨）</FieldLabel>
              <select
                id="obs-preset"
                value={presetId}
                onChange={(e) => handlePresetChange(e.target.value)}
                className={INPUT_CLASS}
              >
                {METRIC_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <FieldLabel htmlFor="obs-value" required>
                  实测原值
                </FieldLabel>
                <input
                  id="obs-value"
                  type="text"
                  inputMode="decimal"
                  required
                  value={obsValue}
                  onChange={(e) => setObsValue(e.target.value)}
                  placeholder="例如：6.1"
                  className={cn(INPUT_CLASS, 'font-medium tabular-nums')}
                />
              </div>
              <div>
                <FieldLabel htmlFor="obs-unit" required>
                  原始单位（不自动混算）
                </FieldLabel>
                <input
                  id="obs-unit"
                  type="text"
                  required
                  value={obsUnit}
                  onChange={(e) => setObsUnit(e.target.value)}
                  placeholder="mmol/L / mg/dL / μmol/L"
                  className={cn(INPUT_CLASS, 'font-mono')}
                />
              </div>
              <div>
                <FieldLabel htmlFor="obs-sampled" required>
                  采样时间
                </FieldLabel>
                <input
                  id="obs-sampled"
                  type="datetime-local"
                  required
                  value={obsSampledAt}
                  onChange={(e) => setObsSampledAt(e.target.value)}
                  className={cn(INPUT_CLASS, 'tabular-nums')}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <FieldLabel htmlFor="obs-name" required>
                  指标名称
                </FieldLabel>
                <input
                  id="obs-name"
                  type="text"
                  required
                  value={obsMetricName}
                  onChange={(e) => setObsMetricName(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>
              <div>
                <FieldLabel htmlFor="obs-context">采样场景</FieldLabel>
                <select
                  id="obs-context"
                  value={obsContext}
                  onChange={(e) => setObsContext(e.target.value as ContextTag)}
                  className={INPUT_CLASS}
                >
                  {CONTEXT_TAG_OPTIONS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <FieldLabel htmlFor="obs-abnormal">异常标注（按报告/仪显）</FieldLabel>
                <select
                  id="obs-abnormal"
                  value={obsAbnormal}
                  onChange={(e) => setObsAbnormal(e.target.value as AbnormalFlag)}
                  className={INPUT_CLASS}
                >
                  <option value="unknown">未标注参考范围</option>
                  <option value="normal">参考范围内</option>
                  <option value="high">高于参考范围</option>
                  <option value="low">低于参考范围</option>
                  <option value="abnormal">报告标注异常</option>
                  <option value="critical">危急提示</option>
                </select>
              </div>
              <div>
                <FieldLabel htmlFor="obs-ref">参考范围（缺则留空）</FieldLabel>
                <input
                  id="obs-ref"
                  type="text"
                  value={obsRefRange}
                  onChange={(e) => setObsRefRange(e.target.value)}
                  placeholder="例如：3.9 - 6.1"
                  className={cn(INPUT_CLASS, 'tabular-nums')}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <FieldLabel htmlFor="obs-device">设备来源标识</FieldLabel>
                <input
                  id="obs-device"
                  type="text"
                  value={obsDevice}
                  onChange={(e) => setObsDevice(e.target.value)}
                  className={cn(INPUT_CLASS, 'font-mono text-xs')}
                />
              </div>
              <div>
                <FieldLabel htmlFor="obs-region">归属分区</FieldLabel>
                <select
                  id="obs-region"
                  value={obsBodyRegion}
                  onChange={(e) => setObsBodyRegion(e.target.value)}
                  className={INPUT_CLASS}
                >
                  {BODY_REGION_OPTIONS.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <FieldLabel htmlFor="obs-notes">备注（可选）</FieldLabel>
                <input
                  id="obs-notes"
                  type="text"
                  value={obsNotes}
                  onChange={(e) => setObsNotes(e.target.value)}
                  placeholder="例如：晨起空腹复测"
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                幂等键：{obsIdemKey.slice(0, 13)}...
              </span>
              <Button
                type="submit"
                variant="primary"
                size="lg"
                disabled={obsMutation.isPending || !canWrite}
              >
                {obsMutation.isPending ? '保存中...' : '保存体征/检验数值'}
              </Button>
            </div>
          </form>
        )}

        {/* Mode 3 Form: 记用药 */}
        {mode === 'dose' && (
          <form onSubmit={handleDoseSubmit} className="mt-4 space-y-4">
            {activePlans.length === 0 ? (
              <EmptyState
                icon={Pill}
                title="暂无在用药物计划"
                description="请先在「总览与趋势」页面为当前档案新增用药计划，再进行实际服药打卡。"
              />
            ) : (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <FieldLabel htmlFor="dose-plan" required>
                      选择在用药物计划
                    </FieldLabel>
                    <select
                      id="dose-plan"
                      value={dosePlanId}
                      onChange={(e) => {
                        setDosePlanId(e.target.value);
                        const found = activePlans.find(
                          (p) => p.id === e.target.value,
                        );
                        if (found) {
                          setDoseAmount(found.dose_amount);
                          setDoseUnit(found.dose_unit);
                        }
                      }}
                      className={INPUT_CLASS}
                    >
                      {activePlans.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.medication_name}（{p.dose_amount} {p.dose_unit}）
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <FieldLabel htmlFor="dose-status" required>
                      本次执行状态
                    </FieldLabel>
                    <select
                      id="dose-status"
                      value={doseStatus}
                      onChange={(e) => setDoseStatus(e.target.value as DoseStatus)}
                      className={INPUT_CLASS}
                    >
                      <option value="taken">已用 (taken)</option>
                      <option value="backfilled">补记已用 (backfilled)</option>
                      <option value="skipped">跳过 (skipped)</option>
                      <option value="snoozed">稍后提醒 (snoozed)</option>
                      <option value="unknown">未知/未确认 (unknown)</option>
                    </select>
                  </div>
                </div>

                {doseStatus === 'skipped' && (
                  <InlineAlert
                    tone="info"
                    message="医疗安全提示：跳过用药后系统仅如实记录状态，绝不自动给出补服剂量建议；如需调整请遵循处方说明或咨询医生。"
                  />
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <FieldLabel htmlFor="dose-time">实际服药时间</FieldLabel>
                    <input
                      id="dose-time"
                      type="datetime-local"
                      value={doseActualTime}
                      onChange={(e) => setDoseActualTime(e.target.value)}
                      disabled={doseStatus === 'skipped' || doseStatus === 'unknown'}
                      className={cn(INPUT_CLASS, 'tabular-nums')}
                    />
                  </div>
                  <div>
                    <FieldLabel htmlFor="dose-amt">实际剂量</FieldLabel>
                    <input
                      id="dose-amt"
                      type="text"
                      value={doseAmount}
                      onChange={(e) => setDoseAmount(e.target.value)}
                      className={cn(INPUT_CLASS, 'tabular-nums')}
                    />
                  </div>
                  <div>
                    <FieldLabel htmlFor="dose-unit">剂量单位</FieldLabel>
                    <input
                      id="dose-unit"
                      type="text"
                      value={doseUnit}
                      onChange={(e) => setDoseUnit(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                </div>

                <div>
                  <FieldLabel htmlFor="dose-notes">备注（可选）</FieldLabel>
                  <input
                    id="dose-notes"
                    type="text"
                    value={doseNotes}
                    onChange={(e) => setDoseNotes(e.target.value)}
                    placeholder="例如：晚餐后按时服用，无胃部不适"
                    className={INPUT_CLASS}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    幂等键：{doseIdemKey.slice(0, 13)}...
                  </span>
                  <Button
                    type="submit"
                    variant="primary"
                    size="lg"
                    disabled={doseMutation.isPending || !canWrite}
                  >
                    {doseMutation.isPending ? '保存中...' : '提交服药记录'}
                  </Button>
                </div>
              </>
            )}
          </form>
        )}
      </Card>

      {/* Source Verification Queue */}
      <Card className="p-4 sm:p-5">
        <SectionHeader
          title="原件核对与发布队列"
          subtitle="所有导入资料均先进入待核对队列；存在人名冲突或 OCR 疑点时强制人工勾选确认，绝不静默分档。"
          action={
            <div className="flex items-center gap-2">
              <StatusPill
                tone={pendingJobs.length > 0 ? 'warning' : 'no_data'}
                icon={pendingJobs.length > 0 ? AlertTriangle : CheckCircle2}
                label={`待核对 ${pendingJobs.length}`}
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowAllJobs((v) => !v)}
              >
                {showAllJobs ? '仅看待核对' : `全部记录 (${normalizedJobs.length})`}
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
          <div className="mt-4 h-44 animate-pulse rounded-xl border border-border bg-surface-subtle/50" />
        ) : visibleJobs.length === 0 ? (
          <EmptyState
            className="mt-4"
            icon={FileCheck2}
            title="当前没有待核对导入任务"
            description="使用上方「拍资料」提交检查单、PDF 或手工记录后，将在此队列中对照原件完成人工确认发布。"
          />
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Left Queue List */}
            <div className="space-y-2 lg:col-span-5">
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
                      'w-full rounded-xl border p-3.5 text-left transition-colors',
                      isSelected
                        ? 'border-primary bg-accent/40'
                        : 'border-border bg-card hover:bg-surface-subtle/60',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="truncate text-sm font-semibold text-foreground">
                        {title}
                      </p>
                      <StatusPill
                        tone={
                          job.name_mismatch_detected
                            ? 'abnormal'
                            : job.status === 'confirmed'
                              ? 'teal'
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
                          job.name_mismatch_detected && job.status === 'needs_review'
                            ? '人名冲突阻断'
                            : importStatusLabel(job.status)
                        }
                      />
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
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
                      <p className="mt-1.5 text-[11px] font-medium text-destructive">
                        原件姓名「{job.extracted_patient_name || '未知'}」与目标档案「
                        {person.display_name}」不符
                      </p>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Right Split Review Workbench */}
            {selectedEntry && (
              <div className="space-y-4 rounded-xl border border-border bg-card p-4 lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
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
                        ? 'teal'
                        : selectedEntry.import_job.status === 'needs_review'
                          ? 'warning'
                          : 'no_data'
                    }
                    icon={
                      selectedEntry.import_job.status === 'confirmed'
                        ? CheckCircle2
                        : ClipboardCheck
                    }
                    label={importStatusLabel(selectedEntry.import_job.status)}
                  />
                </div>

                {/* High-contrast Name Mismatch Blocking Alert */}
                {selectedEntry.import_job.name_mismatch_detected && (
                  <div
                    role="alert"
                    className="rounded-xl border border-destructive-border bg-destructive-surface p-4 text-destructive"
                  >
                    <div className="flex items-start gap-2.5">
                      <FileWarning className="mt-0.5 h-5 w-5 shrink-0 stroke-[1.75]" />
                      <div className="space-y-2">
                        <p className="text-xs font-semibold sm:text-sm">
                          原件姓名「
                          {selectedEntry.import_job.extracted_patient_name || '未识别'}
                          」与当前档案「{person.display_name}」不一致，禁止自动分档
                        </p>
                        <p className="text-xs leading-relaxed opacity-90">
                          系统已阻断自动发布以防止跨人串档。请仔细对照下方私有原件，确认无误后再手动勾选放行；若该原件属于其他家庭成员，请切换对应档案重新导入。
                        </p>
                        {selectedEntry.import_job.status === 'needs_review' && (
                          <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-lg border border-destructive-border bg-card px-3 py-2.5 text-xs font-medium text-foreground">
                            <input
                              type="checkbox"
                              checked={ackNameMismatch}
                              onChange={(e) => setAckNameMismatch(e.target.checked)}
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
                        filename: selectedEntry.attachment!.original_filename,
                        mimeType: selectedEntry.attachment!.mime_type,
                        sourceRefId: selectedEntry.import_job.source_ref_id,
                        attributionRole: confirmAttribution,
                        pageNumber: Number(confirmPageNumber) || 1,
                      })
                    }
                  />
                )}

                {selectedEntry.import_job.status === 'needs_review' ? (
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
                          onChange={(e) => setConfirmTitle(e.target.value)}
                          className={INPUT_CLASS}
                        />
                      </div>
                      <div>
                        <FieldLabel htmlFor="cfm-attr">来源归属属性</FieldLabel>
                        <select
                          id="cfm-attr"
                          value={confirmAttribution}
                          onChange={(e) =>
                            setConfirmAttribution(e.target.value as AttributionRole)
                          }
                          className={INPUT_CLASS}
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
                        <FieldLabel htmlFor="cfm-type">就诊类型</FieldLabel>
                        <select
                          id="cfm-type"
                          value={confirmType}
                          onChange={(e) => setConfirmType(e.target.value)}
                          className={INPUT_CLASS}
                        >
                          {ENCOUNTER_TYPE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <FieldLabel htmlFor="cfm-region">身体区域</FieldLabel>
                        <select
                          id="cfm-region"
                          value={confirmRegion}
                          onChange={(e) => setConfirmRegion(e.target.value)}
                          className={INPUT_CLASS}
                        >
                          {BODY_REGION_OPTIONS.map((r) => (
                            <option key={r.code} value={r.code}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <FieldLabel htmlFor="cfm-page">原件定位页码</FieldLabel>
                        <input
                          id="cfm-page"
                          type="number"
                          min={1}
                          value={confirmPageNumber}
                          onChange={(e) => setConfirmPageNumber(e.target.value)}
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
                          onChange={(e) => setConfirmOccurredAt(e.target.value)}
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
                          onChange={(e) => setConfirmSampledAt(e.target.value)}
                          className={cn(INPUT_CLASS, 'tabular-nums')}
                        />
                      </div>
                    </div>

                    <div>
                      <FieldLabel htmlFor="cfm-complaint">主诉 / 核对要点</FieldLabel>
                      <input
                        id="cfm-complaint"
                        type="text"
                        value={confirmComplaint}
                        onChange={(e) => setConfirmComplaint(e.target.value)}
                        className={INPUT_CLASS}
                      />
                    </div>

                    <div>
                      <FieldLabel htmlFor="cfm-summary">核对后正式摘要</FieldLabel>
                      <textarea
                        id="cfm-summary"
                        rows={3}
                        value={confirmSummary}
                        onChange={(e) => setConfirmSummary(e.target.value)}
                        className={INPUT_CLASS}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                      {isSelectedMismatchBlocked ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-destructive">
                          <AlertCircle className="h-3.5 w-3.5" />
                          <span>请先勾选上方「人工核对原件姓名无误」以解锁发布</span>
                        </span>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">
                          确认发布将生成 SourceRef 溯源链并写入 Revision 快照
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
                        {confirmMutation.isPending ? '正在发布...' : '确认并发布'}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div className="rounded-lg border border-border bg-surface-subtle/50 p-3.5 text-xs text-muted-foreground">
                    <p>
                      当前任务状态：
                      <strong className="text-foreground">
                        {importStatusLabel(selectedEntry.import_job.status)}
                      </strong>
                      {selectedEntry.import_job.confirmed_at
                        ? ` · 确认时间 ${formatDateTime(selectedEntry.import_job.confirmed_at)}`
                        : ''}
                    </p>
                    <p className="mt-1">
                      分区：{bodyRegionLabel(confirmRegion)} · 已完整保留原件溯源链。
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
