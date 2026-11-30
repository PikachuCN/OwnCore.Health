import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Bone,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleDot,
  ClipboardList,
  Clock,
  Eye,
  FileText,
  HeartPulse,
  History,
  Layers,
  MinusCircle,
  PauseCircle,
  Pill,
  Plus,
  Slash,
  Stethoscope,
  TrendingUp,
  Wind,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { BodyAtlas3D } from '@/components/BodyAtlas3D';
import {
  MedicationPicker,
  type MedicationSelection,
} from '@/components/MedicationPicker';
import { TrendMedChart } from '@/components/TrendMedChart';
import {
  AmbientCard,
  BodyRegionStatusPill,
  Button,
  Card,
  FieldLabel,
  INPUT_CLASS,
  InlineAlert,
  InnerCard,
  Modal,
  OfflineBanner,
  PersonAvatar,
  StatusPill,
  ThreeDateStrip,
} from '@/components/ui';
import {
  ApiError,
  createDoseEvent,
  createIdempotencyKey,
  createMedicationPlan,
  getPersonOverview,
  getPersonTimeline,
  listMedicationPlans,
  updateMedicationPlan,
} from '@/lib/api';
import { getPersonRole } from '@/lib/auth';
import {
  attributionRoleLabel,
  bodyRegionLabel,
  canManagePerson,
  canWriteDoseOrVitals,
  confirmationStatusLabel,
  followUpDateSourceLabel,
  followUpStatusLabel,
  formatDate,
  formatShortDate,
  medicationPlanStatusLabel,
  roleLabel,
  timelineTypeLabel,
  todayDateStr,
} from '@/lib/format';
import type {
  BodyRegionCard,
  BodyRegionStatus,
  CreateMedicationPlanRequest,
  DoseStatus,
  FollowUp,
  MedicationPlan,
  MetricPoint,
  PersonWithGrant,
  SourceViewerTarget,
  TimelineItem,
} from '@/lib/types';
import { cn } from '@/lib/utils';

export type NavTab = 'overview' | 'timeline' | 'capture' | 'followups' | 'grants';

type FrequencyOption = 'daily' | 'weekly' | 'prn' | 'custom';

const FREQUENCY_OPTIONS: { value: FrequencyOption; label: string }[] = [
  { value: 'daily', label: '每日规律' },
  { value: 'weekly', label: '每周规律' },
  { value: 'prn', label: '按需使用' },
  { value: 'custom', label: '自定义' },
];

const REGION_STATUS_PRIORITY: Record<BodyRegionStatus, number> = {
  report_abnormal: 0,
  follow_up_needed: 1,
  has_records: 2,
  no_data: 3,
};

function useIsDesktopViewport(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return window.matchMedia('(min-width: 768px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
    };
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

function getRegionIcon(regionCode: string): LucideIcon {
  switch (regionCode) {
    case 'metabolic':
      return Layers;
    case 'thyroid':
      return Stethoscope;
    case 'cardiovascular':
      return HeartPulse;
    case 'respiratory':
      return Wind;
    case 'digestive':
      return Activity;
    case 'musculoskeletal':
      return Bone;
    default:
      return CircleDot;
  }
}

function pickDefaultRegionCode(regions: BodyRegionCard[]): string {
  if (regions.length === 0) return 'metabolic';
  const abnormal = regions.find((r) => r.status === 'report_abnormal');
  if (abnormal) return abnormal.region_code;
  const followUp = regions.find((r) => r.status === 'follow_up_needed');
  if (followUp) return followUp.region_code;
  const withRecords = regions.find((r) => r.status === 'has_records');
  if (withRecords) return withRecords.region_code;
  const metabolic = regions.find((r) => r.region_code === 'metabolic');
  if (metabolic) return metabolic.region_code;
  return regions[0]!.region_code;
}

function normalizeRouteCode(rawRoute?: string | null): string {
  const clean = (rawRoute ?? '').trim().toLowerCase();
  if (
    clean === 'oral' ||
    clean === 'nasal' ||
    clean === 'topical' ||
    clean === 'injection' ||
    clean === 'other'
  ) {
    return clean;
  }
  if (clean.includes('口') || clean.includes('含') || clean.includes('嚼')) {
    return 'oral';
  }
  if (clean.includes('鼻') || clean.includes('喷')) {
    return 'nasal';
  }
  if (clean.includes('外') || clean.includes('涂') || clean.includes('贴')) {
    return 'topical';
  }
  if (clean.includes('注') || clean.includes('皮下')) {
    return 'injection';
  }
  return 'oral';
}

function isPointAbnormal(flag: MetricPoint['abnormal_flag']): boolean {
  return (
    flag === 'high' ||
    flag === 'low' ||
    flag === 'critical' ||
    flag === 'abnormal'
  );
}

function extractItemYear(item: TimelineItem): string | null {
  const raw = item.occurred_at || item.sampled_at || item.recorded_at;
  if (!raw) return null;
  const match = raw.match(/^(\d{4})/);
  if (match && match[1]) return match[1];
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return String(parsed.getFullYear());
  }
  return null;
}

function buildSourceTarget(
  personId: string,
  item: TimelineItem,
): SourceViewerTarget | null {
  if (!item.attachment_id) return null;
  return {
    personId,
    attachmentId: item.attachment_id,
    title: item.title,
    filename: item.attachment_filename,
    mimeType: item.attachment_mime_type,
    sourceRefId: item.source_ref_id,
    attributionRole: item.attribution_role,
    pageNumber: item.page_number,
    occurredAt: item.occurred_at,
  };
}

function CompactRegionStatusBadge({ status }: { status: BodyRegionStatus }) {
  switch (status) {
    case 'report_abnormal':
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-destructive-border bg-destructive-surface px-2 py-0.5 text-[10px] font-medium text-destructive">
          <AlertCircle className="h-3 w-3 shrink-0 stroke-[1.75]" aria-hidden="true" />
          <span>异常</span>
        </span>
      );
    case 'follow_up_needed':
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warning-border bg-warning-surface px-2 py-0.5 text-[10px] font-medium text-warning">
          <Clock className="h-3 w-3 shrink-0 stroke-[1.75]" aria-hidden="true" />
          <span>需复查</span>
        </span>
      );
    case 'has_records':
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-accent-lavender-border bg-accent-lavender-soft px-2 py-0.5 text-[10px] font-medium text-accent-lavender-fg">
          <FileText className="h-3 w-3 shrink-0 stroke-[1.75]" aria-hidden="true" />
          <span>有记录</span>
        </span>
      );
    case 'no_data':
    default:
      // Neutral warm gray — NEVER green for no_data
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-nodata-border bg-nodata-bg px-2 py-0.5 text-[10px] font-medium text-nodata-fg">
          <MinusCircle className="h-3 w-3 shrink-0 stroke-[1.6]" aria-hidden="true" />
          <span>暂无资料</span>
        </span>
      );
  }
}

export function OverviewPage({
  person,
  onNavigate,
  onOpenSource,
}: {
  person: PersonWithGrant;
  onNavigate: (tab: NavTab) => void;
  onOpenSource: (target: SourceViewerTarget) => void;
}) {
  const queryClient = useQueryClient();
  const isDesktop = useIsDesktopViewport();
  const personIdRef = useRef(person.id);
  personIdRef.current = person.id;

  const role = getPersonRole(person);
  const canManage = canManagePerson(role);
  const canCheckIn = canWriteDoseOrVitals(role);

  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const [selectedYear, setSelectedYear] = useState<string | null>(null);
  const [rightUtilityTab, setRightUtilityTab] = useState<'meds' | 'topics'>(
    'meds',
  );
  const [desktopChartOpen, setDesktopChartOpen] = useState(false);
  const [showHistoricalMeds, setShowHistoricalMeds] = useState(false);
  const [addMedOpen, setAddMedOpen] = useState(false);
  const [medDetailsExpanded, setMedDetailsExpanded] = useState(false);
  const [stopTarget, setStopTarget] = useState<MedicationPlan | null>(null);
  const [stopReason, setStopReason] = useState('');
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'warning' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Add medication plan state (driven by MedicationPicker + 1-tap chips)
  const [medName, setMedName] = useState('');
  const [medDose, setMedDose] = useState('');
  const [medUnit, setMedUnit] = useState('mg');
  const [medCommonDoses, setMedCommonDoses] = useState<string[]>([]);
  const [medRoute, setMedRoute] = useState('oral');
  const [medFreq, setMedFreq] = useState<FrequencyOption>('daily');
  const [medStart, setMedStart] = useState(todayDateStr);
  const [medInstructions, setMedInstructions] = useState('');
  const [medPrescriber, setMedPrescriber] = useState('');
  const [medIsPrescription, setMedIsPrescription] = useState(true);

  // Strict cross-person state reset on every person switch
  useEffect(() => {
    setSelectedRegion(null);
    setSelectedYear(null);
    setRightUtilityTab('meds');
    setShowHistoricalMeds(false);
    setAddMedOpen(false);
    setStopTarget(null);
    setStopReason('');
    setFeedback(null);
    setMedName('');
    setMedDose('');
    setMedUnit('mg');
    setMedCommonDoses([]);
    setMedRoute('oral');
    setMedFreq('daily');
    setMedStart(todayDateStr());
    setMedInstructions('');
    setMedPrescriber('');
    setMedIsPrescription(true);
    setMedDetailsExpanded(false);
  }, [person.id]);

  const overviewQuery = useQuery({
    queryKey: ['person', person.id, 'overview'],
    queryFn: ({ signal }) => getPersonOverview(person.id, signal),
  });

  const timelineQuery = useQuery({
    queryKey: ['person', person.id, 'timeline', 'overview-60'],
    queryFn: ({ signal }) => getPersonTimeline(person.id, { limit: 60 }, signal),
  });

  const allPlansQuery = useQuery({
    queryKey: ['person', person.id, 'medication-plans'],
    queryFn: ({ signal }) => listMedicationPlans(person.id, signal),
    enabled: showHistoricalMeds || addMedOpen,
  });

  const doseMutation = useMutation({
    mutationFn: async (vars: {
      personId: string;
      plan: MedicationPlan;
      status: DoseStatus;
    }) => {
      const nowIso = new Date().toISOString();
      return createDoseEvent(
        vars.personId,
        {
          medication_plan_id: vars.plan.id,
          status: vars.status,
          actual_time: vars.status === 'skipped' ? null : nowIso,
          actual_dose: vars.plan.dose_amount,
          actual_dose_unit: vars.plan.dose_unit,
          occurred_at: nowIso,
          notes:
            vars.status === 'backfilled'
              ? '快捷补记'
              : vars.status === 'skipped'
                ? '用户主动记录跳过'
                : '快捷打卡',
        },
        createIdempotencyKey(),
      );
    },
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({
        queryKey: ['person', vars.personId],
      });
      if (vars.personId !== personIdRef.current) return;
      if (vars.status === 'skipped') {
        setFeedback({
          tone: 'info',
          text: `已记录「${vars.plan.medication_name}」本次跳过。如需调整服药时间请遵医嘱或咨询医生，系统绝不自动建议补服剂量。`,
        });
      } else {
        setFeedback({
          tone: 'success',
          text: `已记录「${vars.plan.medication_name}」${vars.status === 'backfilled' ? '补记' : '已用'}打卡，并同步至时间线与趋势服药轨。`,
        });
      }
    },
    onError: (err: unknown, vars) => {
      if (vars.personId !== personIdRef.current) return;
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '服药打卡失败，未保存。',
      });
    },
  });

  const createPlanMutation = useMutation({
    mutationFn: async (vars: {
      personId: string;
      payload: CreateMedicationPlanRequest;
    }) =>
      createMedicationPlan(
        vars.personId,
        vars.payload,
        createIdempotencyKey(),
      ),
    onSuccess: (created, vars) => {
      const targetPersonId = created.person_id || vars.personId;
      void queryClient.invalidateQueries({
        queryKey: ['person', targetPersonId],
      });
      if (targetPersonId !== personIdRef.current) return;
      setAddMedOpen(false);
      resetMedForm();
      setFeedback({
        tone: 'success',
        text: `已新增用药计划「${created.medication_name} ${created.dose_amount}${created.dose_unit}」。`,
      });
    },
    onError: (err: unknown, vars) => {
      if (vars.personId !== personIdRef.current) return;
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '新增用药计划失败。',
      });
    },
  });

  const stopPlanMutation = useMutation({
    mutationFn: async (vars: {
      personId: string;
      target: MedicationPlan;
      reason: string;
    }) =>
      updateMedicationPlan(vars.personId, vars.target.id, {
        status: 'stopped',
        stopped_at: new Date().toISOString(),
        stop_reason: vars.reason || '医生调整或疗程结束停用',
        change_reason: vars.reason || '停用计划并保留全部历史执行记录',
      }),
    onSuccess: (updated, vars) => {
      const targetPersonId = updated.person_id || vars.personId;
      void queryClient.invalidateQueries({
        queryKey: ['person', targetPersonId],
      });
      if (targetPersonId !== personIdRef.current) return;
      setStopTarget(null);
      setStopReason('');
      setFeedback({
        tone: 'success',
        text: `已停用「${updated.medication_name}」，仅终止未来计划，全部历史计划版本与服药执行记录均已完整保留。`,
      });
    },
    onError: (err: unknown, vars) => {
      if (vars.personId !== personIdRef.current) return;
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '停药操作失败。',
      });
    },
  });

  function resetMedForm() {
    setMedName('');
    setMedDose('');
    setMedUnit('mg');
    setMedCommonDoses([]);
    setMedRoute('oral');
    setMedFreq('daily');
    setMedStart(todayDateStr());
    setMedInstructions('');
    setMedPrescriber('');
    setMedIsPrescription(true);
    setMedDetailsExpanded(false);
  }

  function openAddMedModal() {
    resetMedForm();
    setAddMedOpen(true);
  }

  function handleMedicationSelected(selection: MedicationSelection) {
    setMedName(selection.medication_name);
    setMedDose(selection.dose_amount || selection.common_doses[0] || '');
    setMedUnit(selection.dose_unit || 'mg');
    setMedCommonDoses(selection.common_doses);
    setMedRoute(normalizeRouteCode(selection.route));
    setMedFreq(selection.frequency_type);
    if (selection.instructions) {
      setMedInstructions(selection.instructions);
    }
    if (selection.existing_plan?.prescriber_name) {
      setMedPrescriber(selection.existing_plan.prescriber_name);
    }
  }

  function handleCreatePlanSubmit(e: FormEvent) {
    e.preventDefault();
    if (!medName.trim() || !medDose.trim() || !medUnit.trim()) return;
    createPlanMutation.mutate({
      personId: person.id,
      payload: {
        medication_name: medName.trim(),
        dose_amount: medDose.trim(),
        dose_unit: medUnit.trim(),
        route: medRoute,
        frequency_type: medFreq,
        start_date: medStart,
        instructions: medInstructions.trim(),
        prescriber_name: medPrescriber.trim(),
        is_prescription: medIsPrescription,
      },
    });
  }

  function handleStopSubmit(e: FormEvent) {
    e.preventDefault();
    if (!stopTarget) return;
    stopPlanMutation.mutate({
      personId: stopTarget.person_id || person.id,
      target: stopTarget,
      reason: stopReason.trim(),
    });
  }

  function scrollToTrendChart() {
    setDesktopChartOpen(true);
    window.requestAnimationFrame(() => {
      const el = document.getElementById('overview-trend-chart');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }

  const safeOverview =
    overviewQuery.data && overviewQuery.data.person.id === person.id
      ? overviewQuery.data
      : undefined;
  const isOverviewLoading =
    overviewQuery.isPending || (!overviewQuery.isError && !safeOverview);

  const timelineItems = useMemo(() => {
    const raw = timelineQuery.data?.items ?? [];
    return raw.filter((item) => item.person_id === person.id);
  }, [timelineQuery.data?.items, person.id]);

  const bodyRegions = safeOverview?.body_regions ?? [];

  // Auto-default selectedRegion to highest-priority region with data
  const effectiveSelectedRegion = useMemo(() => {
    if (
      selectedRegion &&
      bodyRegions.some((r) => r.region_code === selectedRegion)
    ) {
      return selectedRegion;
    }
    return pickDefaultRegionCode(bodyRegions);
  }, [selectedRegion, bodyRegions]);

  const activeRegionCard = useMemo<BodyRegionCard>(() => {
    const found = bodyRegions.find(
      (r) => r.region_code === effectiveSelectedRegion,
    );
    if (found) return found;
    return {
      region_code: effectiveSelectedRegion || 'metabolic',
      region_label: bodyRegionLabel(effectiveSelectedRegion || 'metabolic'),
      status: 'no_data',
      latest_evidence: '',
      next_step: '',
      record_count: 0,
      latest_occurred_at: null,
    };
  }, [bodyRegions, effectiveSelectedRegion]);

  // Latest 2-3 unit-separated readings for Left Column quick summary
  const latestReadings = useMemo(() => {
    const seriesList = safeOverview?.metric_series ?? [];
    const results: {
      seriesKey: string;
      metricName: string;
      deviceLabel: string;
      bodyRegion: string;
      valueRaw: string;
      unitRaw: string;
      abnormal: boolean;
      sampledAt: string;
    }[] = [];

    for (const s of seriesList) {
      if (!s.points || s.points.length === 0) continue;
      const sorted = [...s.points].sort(
        (a, b) =>
          new Date(b.sampled_at).getTime() - new Date(a.sampled_at).getTime(),
      );
      const latest = sorted[0];
      if (!latest) continue;
      results.push({
        seriesKey: s.series_key,
        metricName: s.metric_name,
        deviceLabel: s.source_device_label || s.source_device,
        bodyRegion: s.body_region,
        valueRaw: latest.value_raw,
        unitRaw: s.unit_raw,
        abnormal: isPointAbnormal(latest.abnormal_flag),
        sampledAt: latest.sampled_at,
      });
    }

    return results.slice(0, 3);
  }, [safeOverview?.metric_series]);

  // Other parallel non-selected regions with data (Section 3A: never hide parallel topics)
  const otherFocusRegions = useMemo(() => {
    return bodyRegions
      .filter(
        (r) =>
          r.region_code !== activeRegionCard.region_code &&
          r.status !== 'no_data',
      )
      .sort(
        (a, b) =>
          (REGION_STATUS_PRIORITY[a.status] ?? 9) -
          (REGION_STATUS_PRIORITY[b.status] ?? 9),
      );
  }, [bodyRegions, activeRegionCard.region_code]);

  // Linked upcoming follow-ups for the currently selected region
  const regionFollowUps = useMemo<FollowUp[]>(() => {
    const upcoming = safeOverview?.upcoming_follow_ups ?? [];
    const exact = upcoming.filter(
      (fu) => fu.body_region === activeRegionCard.region_code,
    );
    if (exact.length > 0) return exact;
    return upcoming.filter((fu) =>
      fu.title.includes(activeRegionCard.region_label),
    );
  }, [
    safeOverview?.upcoming_follow_ups,
    activeRegionCard.region_code,
    activeRegionCard.region_label,
  ]);

  // Matching timeline items for the selected region (latest evidence + latest source attachment)
  const { latestRegionItem, latestRegionAttachmentItem } = useMemo(() => {
    const matched = timelineItems
      .filter((item) => item.body_region === activeRegionCard.region_code)
      .sort(
        (a, b) =>
          new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime(),
      );
    const latest = matched[0] ?? null;
    const withAttachment = matched.find((item) => Boolean(item.attachment_id)) ?? null;
    return {
      latestRegionItem: latest,
      latestRegionAttachmentItem: withAttachment,
    };
  }, [timelineItems, activeRegionCard.region_code]);

  // Yearly timeline groups extracted dynamically from timelineItems (chronological ascending)
  const yearGroups = useMemo(() => {
    const map = new Map<string, TimelineItem[]>();
    for (const item of timelineItems) {
      const y = extractItemYear(item);
      if (!y) continue;
      const list = map.get(y);
      if (list) {
        list.push(item);
      } else {
        map.set(y, [item]);
      }
    }
    return Array.from(map.entries())
      .sort(([yearA], [yearB]) => yearA.localeCompare(yearB))
      .map(([year, items]) => {
        const sorted = [...items].sort(
          (a, b) =>
            new Date(b.occurred_at).getTime() -
            new Date(a.occurred_at).getTime(),
        );
        const attachmentCount = sorted.filter((i) =>
          Boolean(i.attachment_id),
        ).length;
        return {
          year,
          count: sorted.length,
          attachmentCount,
          items: sorted,
        };
      });
  }, [timelineItems]);

  const activeYearGroup = useMemo(() => {
    if (!selectedYear) return null;
    return yearGroups.find((g) => g.year === selectedYear) ?? null;
  }, [selectedYear, yearGroups]);

  if (overviewQuery.isError && !safeOverview) {
    const err = overviewQuery.error;
    if (err instanceof ApiError && err.isNetworkError) {
      return (
        <OfflineBanner
          message="当前无法拉取档案总览数据，请确认本地 healthd 服务已运行。"
          onRetry={() => void overviewQuery.refetch()}
          retrying={overviewQuery.isFetching}
        />
      );
    }
    return (
      <InlineAlert
        tone="error"
        title="加载总览失败"
        message={err instanceof ApiError ? err.message : '请稍后重试。'}
      />
    );
  }

  const totalRegions = bodyRegions.length;
  const trackedRegions = bodyRegions.filter(
    (r) => r.status !== 'no_data',
  ).length;
  const nextFollowUp = safeOverview?.upcoming_follow_ups[0] ?? null;
  const primaryRegionFollowUp = regionFollowUps[0] ?? null;
  const sourceItemForRegion =
    (latestRegionItem?.attachment_id ? latestRegionItem : null) ??
    latestRegionAttachmentItem;
  const regionSourceTarget = sourceItemForRegion
    ? buildSourceTarget(person.id, sourceItemForRegion)
    : null;

  const activeMeds = safeOverview?.active_medications ?? [];
  const personAllPlans = (allPlansQuery.data?.items ?? []).filter(
    (p) => p.person_id === person.id,
  );
  const displayedMeds = showHistoricalMeds
    ? personAllPlans.length > 0 || allPlansQuery.isSuccess
      ? personAllPlans
      : activeMeds
    : activeMeds;
  const pickerPlans =
    personAllPlans.length > 0 || allPlansQuery.isSuccess
      ? personAllPlans
      : activeMeds;

  // --- Shared Composable Sub-Sections ---

  const memberProfileHeader = (
    <div className="flex items-center gap-2.5">
      <PersonAvatar
        name={person.display_name}
        personId={person.id}
        size="md"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <h1 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-foreground">
            {person.display_name}
          </h1>
          <span className="inline-flex shrink-0 items-center rounded-full border border-accent-lavender-border bg-accent-lavender-soft px-2 py-0.5 text-[10px] font-medium text-accent-lavender-fg">
            {roleLabel(role)}
          </span>
        </div>
        <p className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums">
          {person.relation_label ? `${person.relation_label}` : '家庭档案'}
          {person.birth_date ? ` · ${formatDate(person.birth_date)}` : ''}
          {' · 更新 '}
          {safeOverview?.data_updated_at
            ? formatShortDate(safeOverview.data_updated_at)
            : isOverviewLoading
              ? '...'
              : '暂无'}
        </p>
      </div>
    </div>
  );

  const coreMetricsQuickView = (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold tracking-[-0.01em] text-foreground">
          核心体征
        </h2>
        <div className="flex items-center gap-2 text-[11px]">
          <button
            type="button"
            onClick={() => onNavigate('capture')}
            className="font-medium text-accent-lavender-fg transition-colors hover:underline"
          >
            记数值
          </button>
          <span className="text-border" aria-hidden="true">
            |
          </span>
          <button
            type="button"
            onClick={scrollToTrendChart}
            className="inline-flex items-center gap-0.5 font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <span>看曲线</span>
            <TrendingUp className="h-3 w-3 stroke-[1.75]" aria-hidden="true" />
          </button>
        </div>
      </div>

      {latestReadings.length === 0 ? (
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-nodata-border bg-nodata-bg px-3 py-2 text-xs text-nodata-fg">
          <span className="inline-flex items-center gap-1.5">
            <MinusCircle className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" aria-hidden="true" />
            <span>暂无近期测量 · 待补录</span>
          </span>
          <button
            type="button"
            onClick={() => onNavigate('capture')}
            className="shrink-0 font-medium text-foreground hover:underline"
          >
            去记录
          </button>
        </div>
      ) : (
        <div
          className={cn(
            isDesktop
              ? 'grid grid-cols-1 gap-1.5'
              : 'no-scrollbar flex gap-2 overflow-x-auto pb-0.5',
          )}
        >
          {latestReadings.map((item) => (
            <button
              key={item.seriesKey}
              type="button"
              onClick={() => {
                if (item.bodyRegion) {
                  setSelectedRegion(item.bodyRegion);
                }
                scrollToTrendChart();
              }}
              className={cn(
                'flex items-center justify-between gap-2 rounded-xl border border-border/80 bg-surface-subtle/50 px-2.5 py-1.5 text-left transition-colors hover:border-accent-lavender-border hover:bg-surface-subtle',
                isDesktop ? 'w-full' : 'min-w-[168px] shrink-0',
              )}
            >
              <div className="min-w-0">
                <p className="truncate text-[11.5px] font-medium text-foreground">
                  {item.metricName}
                </p>
                <p className="truncate text-[10px] text-muted-foreground tabular-nums">
                  {item.deviceLabel} · {formatShortDate(item.sampledAt)}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end">
                <span className="inline-flex items-baseline gap-0.5 tabular-nums">
                  {item.abnormal && (
                    <AlertCircle
                      className="h-3 w-3 shrink-0 self-center text-destructive stroke-[1.8]"
                      aria-hidden="true"
                    />
                  )}
                  <span
                    className={cn(
                      'text-[13px] font-medium tracking-[-0.02em]',
                      item.abnormal ? 'text-destructive' : 'text-foreground',
                    )}
                  >
                    {item.valueRaw}
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {item.unitRaw}
                  </span>
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const regionDirectoryList = (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold tracking-[-0.01em] text-foreground">
          身体分区
        </h2>
        <span className="text-[11px] text-muted-foreground tabular-nums">
          已建档 {trackedRegions}/{totalRegions}
        </span>
      </div>
      <div
        role="group"
        aria-label="身体分区快速切换列表"
        className="space-y-1"
      >
        {bodyRegions.map((region) => {
          const isSelected = region.region_code === activeRegionCard.region_code;
          const RegionIcon = getRegionIcon(region.region_code);
          const isMetabolic = region.region_code === 'metabolic';
          return (
            <button
              key={region.region_code}
              type="button"
              aria-pressed={isSelected}
              onClick={() => setSelectedRegion(region.region_code)}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                isSelected
                  ? 'border-primary/25 bg-accent-lavender-soft/80 text-foreground shadow-[0_3px_12px_-6px_rgba(28,25,42,0.16)] dark:border-accent-lavender-border dark:bg-accent-lavender-soft'
                  : 'border-transparent bg-surface-subtle/40 text-foreground hover:border-border hover:bg-surface-subtle',
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className={cn(
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border',
                    isSelected
                      ? 'border-accent-lavender-border bg-card text-accent-lavender-fg'
                      : 'border-border/80 bg-card/85 text-muted-foreground',
                  )}
                >
                  <RegionIcon
                    className="h-3.5 w-3.5 stroke-[1.6]"
                    aria-hidden="true"
                  />
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-semibold">
                      {region.region_label}
                    </span>
                    {isMetabolic && (
                      <span className="shrink-0 rounded-full border border-border bg-card px-1.5 py-0 text-[9px] font-medium text-muted-foreground">
                        全身
                      </span>
                    )}
                  </span>
                </span>
              </span>
              <CompactRegionStatusBadge status={region.status} />
            </button>
          );
        })}
      </div>
    </div>
  );

  const selectedRegionDetailContent = (
    <div className="space-y-2.5">
      {/* Header: Region Name + Status Pill + Record Count */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold tracking-[-0.02em] text-foreground">
              {activeRegionCard.region_label}
            </h2>
            {activeRegionCard.region_code === 'metabolic' && (
              <span className="inline-flex items-center gap-1 rounded-full border border-white/80 bg-card/90 px-2 py-0.5 text-[10px] font-medium text-muted-foreground dark:border-border dark:bg-card/85">
                <Layers className="h-2.5 w-2.5 stroke-[1.75]" aria-hidden="true" />
                <span>全身性指标</span>
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
            {activeRegionCard.record_count > 0
              ? `共关联 ${activeRegionCard.record_count} 条记录${activeRegionCard.latest_occurred_at ? ` · 最近 ${formatDate(activeRegionCard.latest_occurred_at)}` : ''}`
              : '暂无已确认记录，按需补录或上传原件'}
          </p>
        </div>
        <BodyRegionStatusPill status={activeRegionCard.status} />
      </div>

      {/* 2-Column Editorial Clarity Grid: 目前情况 & 先做 / 下一步 */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <InnerCard className="p-3">
          <p className="text-[11px] font-semibold tracking-wide text-muted-foreground">
            目前情况
          </p>
          <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-foreground">
            {activeRegionCard.latest_evidence || '暂无已确认记录'}
          </p>
          {activeRegionCard.status === 'report_abnormal' && (
            <p className="mt-1 text-[10px] leading-snug text-destructive/85">
              仅转述原件标注，非自动确诊
            </p>
          )}
        </InnerCard>

        <InnerCard className="p-3">
          <p className="text-[11px] font-semibold tracking-wide text-muted-foreground">
            先做 / 下一步
          </p>
          <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-foreground">
            {activeRegionCard.next_step || '按需补充检查报告、检验数值或门诊记录'}
          </p>
        </InnerCard>
      </div>

      {/* 复查日期 & 记录依据 (with 3 dates + 1-click 查看原件) */}
      <InnerCard className="space-y-2.5 p-3">
        {/* 复查日期 */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-muted-foreground">
              <CalendarClock className="h-3.5 w-3.5 stroke-[1.6]" aria-hidden="true" />
              <span>复查日期</span>
            </span>
            <button
              type="button"
              onClick={() => onNavigate('followups')}
              className="text-[11px] font-medium text-accent-lavender-fg hover:underline"
            >
              管理复查
            </button>
          </div>

          {primaryRegionFollowUp ? (
            <div className="rounded-xl border border-border/80 bg-surface-subtle/55 px-2.5 py-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <p className="truncate text-xs font-semibold text-foreground">
                  {primaryRegionFollowUp.title}
                </p>
                <StatusPill
                  tone={
                    primaryRegionFollowUp.status === 'overdue'
                      ? 'abnormal'
                      : primaryRegionFollowUp.status === 'due'
                        ? 'warning'
                        : 'neutral'
                  }
                  icon={
                    primaryRegionFollowUp.status === 'overdue'
                      ? AlertCircle
                      : Clock
                  }
                  label={followUpStatusLabel(primaryRegionFollowUp.status)}
                />
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                <span>日期：{formatDate(primaryRegionFollowUp.due_date)}</span>
                <span aria-hidden="true">·</span>
                <span className="rounded-full border border-border bg-card px-2 py-0 text-[10px] font-medium text-foreground">
                  {followUpDateSourceLabel(primaryRegionFollowUp.date_source)}
                </span>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-nodata-fg">
              本分区暂无待办复查安排
            </p>
          )}
        </div>

        {/* 记录依据 + 三类日期 */}
        <div className="space-y-1.5 border-t border-border/80 pt-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-muted-foreground">
              <FileText className="h-3.5 w-3.5 stroke-[1.6]" aria-hidden="true" />
              <span>记录依据</span>
            </span>
            {latestRegionItem && (
              <div className="flex flex-wrap items-center gap-1">
                {latestRegionItem.attribution_role && (
                  <span className="rounded-full border border-border bg-surface-subtle px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {attributionRoleLabel(latestRegionItem.attribution_role)}
                  </span>
                )}
                <span className="rounded-full border border-border bg-surface-subtle px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {confirmationStatusLabel(latestRegionItem.confirmation_status)}
                </span>
              </div>
            )}
          </div>

          {latestRegionItem ? (
            <div className="space-y-1">
              <p className="truncate text-xs font-medium text-foreground">
                {latestRegionItem.title}
                {sourceItemForRegion?.page_number
                  ? `（第 ${sourceItemForRegion.page_number} 页）`
                  : ''}
              </p>
              <ThreeDateStrip
                occurredAt={latestRegionItem.occurred_at}
                sampledAt={latestRegionItem.sampled_at}
                sampledTz={latestRegionItem.sampled_tz}
                recordedAt={latestRegionItem.recorded_at}
              />
            </div>
          ) : (
            <p className="text-[11px] text-nodata-fg">
              暂无匹配的时间线依据记录
            </p>
          )}

          {/* Action Row: 查看原件 + 记一笔 */}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {regionSourceTarget ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => onOpenSource(regionSourceTarget)}
              >
                <Eye className="h-3.5 w-3.5 stroke-[1.75]" />
                <span>查看原件</span>
                <ArrowRight className="h-3.5 w-3.5 stroke-[1.75]" />
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onNavigate('timeline')}
              >
                <Clock className="h-3.5 w-3.5 stroke-[1.6]" />
                <span>查看时间线</span>
              </Button>
            )}
            <Button
              variant={regionSourceTarget ? 'outline' : 'primary'}
              size="sm"
              onClick={() => onNavigate('capture')}
            >
              <Plus className="h-3.5 w-3.5 stroke-[1.75]" />
              <span>记一笔</span>
            </Button>
          </div>
        </div>
      </InnerCard>
    </div>
  );

  const selectedRegionDetailCard =
    activeRegionCard.status === 'report_abnormal' ? (
      <AmbientCard tone="blush" className="p-3.5">
        {selectedRegionDetailContent}
      </AmbientCard>
    ) : activeRegionCard.status === 'follow_up_needed' ? (
      <AmbientCard tone="peach" className="p-3.5">
        {selectedRegionDetailContent}
      </AmbientCard>
    ) : activeRegionCard.status === 'has_records' ? (
      <AmbientCard tone="lavender" className="p-3.5">
        {selectedRegionDetailContent}
      </AmbientCard>
    ) : (
      /* no_data strictly uses neutral warm mist — NEVER sage/green */
      <Card className="bg-surface-subtle/45 p-3.5">
        {selectedRegionDetailContent}
      </Card>
    );

  // Compact single-line Pending Import Alert Strip (replaces bulky multi-line warning block)
  const compactPendingStrip =
    (safeOverview?.counts.pending_imports ?? 0) > 0 ? (
      <div
        role="alert"
        className="flex items-center justify-between gap-2.5 rounded-2xl border border-warning-border bg-warning-surface/85 px-3.5 py-2"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-card/90 text-warning">
            <ClipboardList className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
          </span>
          <p className="truncate text-xs font-medium text-warning tabular-nums">
            <strong className="font-semibold">
              {safeOverview?.counts.pending_imports ?? 0} 项待核对导入
            </strong>
            <span className="ml-1.5 hidden text-[11px] font-normal text-warning/85 xl:inline">
              需人工复核后入档
            </span>
          </p>
        </div>
        <Button
          variant="primary"
          size="sm"
          onClick={() => onNavigate('capture')}
          className="h-7 shrink-0 px-2.5 text-[11px]"
        >
          <span>立即核对</span>
          <ArrowRight className="h-3 w-3 stroke-[1.75]" />
        </Button>
      </div>
    ) : null;

  // Desktop Compact Tabbed Utility Card (在用药物 | 其他关注) — aligns Right Column height with 3D Atlas
  const desktopCompactUtilityCard = (
    <Card className="flex min-h-0 flex-1 flex-col rounded-[22px] p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="在用药物与其他关注切换"
          className="inline-flex items-center rounded-full border border-border/80 bg-surface-subtle/75 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={rightUtilityTab === 'meds'}
            onClick={() => setRightUtilityTab('meds')}
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-all tabular-nums',
              rightUtilityTab === 'meds'
                ? 'bg-card text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Pill className="h-3 w-3 stroke-[1.6]" aria-hidden="true" />
            <span>在用药物</span>
            <span className="text-[10px] text-muted-foreground">
              {activeMeds.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightUtilityTab === 'topics'}
            onClick={() => setRightUtilityTab('topics')}
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-all tabular-nums',
              rightUtilityTab === 'topics'
                ? 'bg-card text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span>其他关注</span>
            <span className="text-[10px] text-muted-foreground">
              {otherFocusRegions.length}
            </span>
          </button>
        </div>

        {rightUtilityTab === 'meds' && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowHistoricalMeds((v) => !v)}
              className="rounded-full border border-border bg-surface-subtle/70 px-2 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {showHistoricalMeds ? '仅在用' : '含停药'}
            </button>
            {canManage && (
              <button
                type="button"
                onClick={openAddMedModal}
                className="inline-flex items-center gap-0.5 rounded-full bg-primary px-2.5 py-0.5 text-[10.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                <Plus className="h-3 w-3 stroke-[1.8]" aria-hidden="true" />
                <span>新增</span>
              </button>
            )}
          </div>
        )}
      </div>

      {rightUtilityTab === 'meds' ? (
        <div className="mt-2 flex-1 space-y-1.5 overflow-y-auto pr-0.5 lg:max-h-[126px]">
          {displayedMeds.length === 0 ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-nodata-border bg-nodata-bg px-3 py-2 text-xs text-nodata-fg">
              <span>暂无用药计划</span>
              {canManage && (
                <button
                  type="button"
                  onClick={openAddMedModal}
                  className="font-medium text-foreground hover:underline"
                >
                  药品库新增
                </button>
              )}
            </div>
          ) : (
            displayedMeds.map((plan) => {
              const isActive = plan.status === 'active';
              return (
                <div
                  key={plan.id}
                  className={cn(
                    'flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-xl border border-border/80 bg-surface-subtle/45 px-2.5 py-1.5',
                    !isActive && 'opacity-70',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-foreground">
                      {plan.medication_name}
                    </span>
                    <span className="shrink-0 rounded-full bg-card px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground tabular-nums">
                      {plan.dose_amount}
                      {plan.dose_unit}
                    </span>
                    {!isActive && (
                      <span className="shrink-0 rounded-full border border-nodata-border bg-nodata-bg px-1.5 py-0 text-[9.5px] text-nodata-fg">
                        {medicationPlanStatusLabel(plan.status)}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {isActive && canCheckIn && (
                      <>
                        <button
                          type="button"
                          disabled={doseMutation.isPending}
                          onClick={() =>
                            doseMutation.mutate({
                              personId: plan.person_id || person.id,
                              plan,
                              status: 'taken',
                            })
                          }
                          className="inline-flex h-6 items-center gap-1 rounded-full bg-primary px-2.5 text-[10.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3 w-3 stroke-[1.75]" />
                          <span>已用</span>
                        </button>
                        <button
                          type="button"
                          disabled={doseMutation.isPending}
                          onClick={() =>
                            doseMutation.mutate({
                              personId: plan.person_id || person.id,
                              plan,
                              status: 'backfilled',
                            })
                          }
                          title="补记服药"
                          className="inline-flex h-6 items-center rounded-full border border-border bg-card px-2 text-[10.5px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
                        >
                          补记
                        </button>
                        <button
                          type="button"
                          disabled={doseMutation.isPending}
                          onClick={() =>
                            doseMutation.mutate({
                              personId: plan.person_id || person.id,
                              plan,
                              status: 'skipped',
                            })
                          }
                          title="跳过本次（不自动建议补服）"
                          className="inline-flex h-6 items-center rounded-full border border-border bg-card px-2 text-[10.5px] font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                        >
                          跳过
                        </button>
                      </>
                    )}
                    {isActive && canManage && (
                      <button
                        type="button"
                        onClick={() => {
                          setStopTarget(plan);
                          setStopReason('');
                        }}
                        className="rounded-full px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-destructive-surface hover:text-destructive"
                      >
                        停药
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
          <p className="pt-0.5 text-[10px] text-muted-foreground">
            未打卡保持「未知」，绝不误标漏服；停药保留全部历史。
          </p>
        </div>
      ) : (
        <div className="mt-2 flex-1 space-y-1.5 overflow-y-auto pr-0.5 lg:max-h-[126px]">
          {otherFocusRegions.length === 0 ? (
            <div className="rounded-xl border border-nodata-border bg-nodata-bg px-3 py-2.5 text-xs text-nodata-fg">
              其余身体分区当前暂无已确认记录。
            </div>
          ) : (
            otherFocusRegions.map((region) => {
              const Icon = getRegionIcon(region.region_code);
              return (
                <button
                  key={region.region_code}
                  type="button"
                  onClick={() => setSelectedRegion(region.region_code)}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-border/80 bg-surface-subtle/45 px-2.5 py-2 text-left transition-colors hover:border-accent-lavender-border hover:bg-surface-subtle"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
                      <Icon className="h-3.5 w-3.5 stroke-[1.6]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-foreground">
                          {region.region_label}
                        </span>
                        <CompactRegionStatusBadge status={region.status} />
                      </div>
                      <p className="line-clamp-1 text-[10.5px] text-muted-foreground">
                        {region.latest_evidence || region.next_step || '点击查看详情'}
                      </p>
                    </div>
                  </div>
                  <ChevronRight
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground stroke-[1.6]"
                    aria-hidden="true"
                  />
                </button>
              );
            })
          )}
        </div>
      )}
    </Card>
  );

  const otherTopicsAndPendingCard = (
    <Card className="space-y-3 p-4">
      {compactPendingStrip}

      {/* Other Parallel Active/Follow-up Regions (Section 3A) */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold tracking-[-0.01em] text-foreground">
            其他关注专题
          </h2>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {otherFocusRegions.length} 项并行可见
          </span>
        </div>

        {otherFocusRegions.length === 0 ? (
          <div className="rounded-2xl border border-nodata-border bg-nodata-bg px-3 py-2.5 text-xs text-nodata-fg">
            其余身体分区当前暂无已确认记录，可随时在「快捷记录」补充检查或体征。
          </div>
        ) : (
          <div className="space-y-1.5">
            {otherFocusRegions.map((region) => {
              const Icon = getRegionIcon(region.region_code);
              return (
                <button
                  key={region.region_code}
                  type="button"
                  onClick={() => setSelectedRegion(region.region_code)}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-border/90 bg-surface-subtle/45 px-3 py-2 text-left transition-all hover:border-accent-lavender-border hover:bg-surface-subtle"
                >
                  <div className="flex min-w-0 items-start gap-2">
                    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
                      <Icon className="h-3.5 w-3.5 stroke-[1.6]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-foreground">
                          {region.region_label}
                        </span>
                        <CompactRegionStatusBadge status={region.status} />
                      </div>
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                        {region.latest_evidence || region.next_step || '点击查看详情'}
                      </p>
                    </div>
                  </div>
                  <ChevronRight
                    className="h-4 w-4 shrink-0 text-muted-foreground stroke-[1.6]"
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Card>
  );

  const activeMedsCard = (
    <AmbientCard tone="lavender" className="p-4.5 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-[-0.015em] text-foreground">
            在用药物与一键打卡
          </h2>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            未打卡保持「未知」，绝不误标漏服；停药保留全部历史。
          </p>
        </div>
        {canManage && (
          <Button variant="primary" size="sm" onClick={openAddMedModal}>
            <Plus className="h-3.5 w-3.5 stroke-[1.75]" />
            <span>药品库新增</span>
          </Button>
        )}
      </div>

      <div className="mt-3 flex items-center justify-between">
        <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
          当前显示 {displayedMeds.length} 项计划
        </span>
        <button
          type="button"
          onClick={() => setShowHistoricalMeds((v) => !v)}
          className="rounded-full border border-white/80 bg-card/85 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground dark:border-border dark:bg-card/80"
        >
          {showHistoricalMeds ? '仅看在用' : '含已停药历史'}
        </button>
      </div>

      <div className="mt-3 space-y-2.5">
        {displayedMeds.length === 0 ? (
          <InnerCard className="p-4 text-center">
            <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full border border-nodata-border bg-nodata-bg text-nodata-fg">
              <Pill className="h-4 w-4 stroke-[1.5]" aria-hidden="true" />
            </div>
            <p className="mt-2 text-xs font-semibold text-foreground">
              暂无用药计划
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              从内置药品库快速登记在用药物后，可一键打卡并联动趋势服药轨。
            </p>
            {canManage && (
              <div className="mt-3">
                <Button variant="primary" size="sm" onClick={openAddMedModal}>
                  <Plus className="h-3.5 w-3.5" />
                  <span>药品库新增</span>
                </Button>
              </div>
            )}
          </InnerCard>
        ) : (
          displayedMeds.map((plan) => {
            const isActive = plan.status === 'active';
            return (
              <InnerCard
                key={plan.id}
                className={cn(
                  'p-3.5 transition-opacity',
                  !isActive && 'opacity-75',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-foreground sm:text-[13px]">
                        {plan.medication_name}
                      </span>
                      <span className="rounded-full bg-surface-subtle px-2 py-0.5 font-mono text-[10px] font-medium text-foreground tabular-nums">
                        {plan.dose_amount} {plan.dose_unit}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill
                        tone={isActive ? 'lavender' : 'no_data'}
                        icon={isActive ? Pill : PauseCircle}
                        label={medicationPlanStatusLabel(plan.status)}
                      />
                      <span className="text-[10px] text-muted-foreground tabular-nums">
                        起 {formatShortDate(plan.start_date)}
                        {plan.stopped_at
                          ? ` · 停 ${formatShortDate(plan.stopped_at)}`
                          : ''}
                      </span>
                    </div>
                  </div>

                  {isActive && canManage && (
                    <button
                      type="button"
                      onClick={() => {
                        setStopTarget(plan);
                        setStopReason('');
                      }}
                      className="shrink-0 rounded-full px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-destructive-surface hover:text-destructive"
                    >
                      停药
                    </button>
                  )}
                </div>

                {plan.instructions && (
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    {plan.instructions}
                  </p>
                )}
                {plan.stop_reason && (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    停药说明：{plan.stop_reason}
                  </p>
                )}

                {isActive && canCheckIn && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-border/80 pt-2.5">
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={doseMutation.isPending}
                      onClick={() =>
                        doseMutation.mutate({
                          personId: plan.person_id || person.id,
                          plan,
                          status: 'taken',
                        })
                      }
                      className="min-h-[32px] flex-1"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 stroke-[1.75]" />
                      <span>已用</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={doseMutation.isPending}
                      onClick={() =>
                        doseMutation.mutate({
                          personId: plan.person_id || person.id,
                          plan,
                          status: 'backfilled',
                        })
                      }
                      className="min-h-[32px]"
                    >
                      <Clock className="h-3.5 w-3.5 stroke-[1.6]" />
                      <span>补记</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={doseMutation.isPending}
                      onClick={() =>
                        doseMutation.mutate({
                          personId: plan.person_id || person.id,
                          plan,
                          status: 'skipped',
                        })
                      }
                      className="min-h-[32px]"
                    >
                      <Slash className="h-3.5 w-3.5 text-warning stroke-[1.6]" />
                      <span>跳过</span>
                    </Button>
                  </div>
                )}
              </InnerCard>
            );
          })
        )}
      </div>
    </AmbientCard>
  );

  const yearlyTimelineDock = (
    <section aria-label="按年历程时间轴" className="space-y-2.5">
      <div className="surface-card flex flex-col gap-2 rounded-[22px] border border-border bg-card/95 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
        {/* Left & Center: 全部历程 + Dynamic Year Pills */}
        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-0.5">
          <button
            type="button"
            onClick={() => setSelectedYear(null)}
            aria-pressed={selectedYear === null}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium transition-all',
              selectedYear === null
                ? 'bg-primary text-primary-foreground shadow-[0_6px_16px_-8px_rgba(35,30,48,0.48)]'
                : 'border border-border bg-surface-subtle/80 text-foreground hover:bg-surface-subtle',
            )}
          >
            <History className="h-3.5 w-3.5 shrink-0 stroke-[1.7]" aria-hidden="true" />
            <span>全部历程</span>
            {timelineItems.length > 0 && (
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[10px] leading-none tabular-nums',
                  selectedYear === null
                    ? 'bg-white/18 text-primary-foreground dark:bg-black/15'
                    : 'bg-card text-muted-foreground',
                )}
              >
                {timelineItems.length}
              </span>
            )}
          </button>

          {timelineQuery.isPending ? (
            <div className="h-8 w-36 animate-pulse rounded-full bg-surface-subtle" />
          ) : yearGroups.length === 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-nodata-border bg-nodata-bg px-3 py-1.5 text-xs text-nodata-fg">
              <MinusCircle className="h-3.5 w-3.5 stroke-[1.6]" aria-hidden="true" />
              <span>暂无历程记录</span>
            </span>
          ) : (
            yearGroups.map((group) => {
              const active = selectedYear === group.year;
              return (
                <button
                  key={group.year}
                  type="button"
                  onClick={() =>
                    setSelectedYear((prev) =>
                      prev === group.year ? null : group.year,
                    )
                  }
                  aria-pressed={active}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-2 rounded-full border px-3.5 py-2 text-xs transition-all tabular-nums',
                    active
                      ? 'border-accent-lavender-border bg-accent-lavender-soft font-semibold text-accent-lavender-fg shadow-2xs'
                      : 'border-border/80 bg-surface-subtle/55 font-medium text-foreground hover:border-accent-lavender-border hover:bg-surface-subtle',
                  )}
                >
                  <Calendar
                    className="h-3.5 w-3.5 shrink-0 stroke-[1.6]"
                    aria-hidden="true"
                  />
                  <span>{group.year}</span>
                  <span className="text-[11px] font-normal text-muted-foreground">
                    · {group.count} 条记录
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* Rightmost Upcoming Follow-Up Pill */}
        <button
          type="button"
          onClick={() => onNavigate('followups')}
          className={cn(
            'inline-flex max-w-full shrink-0 items-center justify-between gap-2 rounded-full border px-3.5 py-2 text-xs font-medium transition-colors tabular-nums sm:max-w-[300px]',
            nextFollowUp
              ? nextFollowUp.status === 'overdue'
                ? 'border-destructive-border bg-destructive-surface/80 text-destructive hover:bg-destructive-surface'
                : 'border-warning-border bg-warning-surface/80 text-warning hover:bg-warning-surface'
              : 'border-nodata-border bg-nodata-bg text-nodata-fg hover:text-foreground',
          )}
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <CalendarClock
              className="h-3.5 w-3.5 shrink-0 stroke-[1.7]"
              aria-hidden="true"
            />
            <span className="truncate">
              {nextFollowUp
                ? `近期复查 ${formatShortDate(nextFollowUp.due_date)} · ${nextFollowUp.title}`
                : '暂无待办复查'}
            </span>
          </span>
          <ArrowRight
            className="h-3.5 w-3.5 shrink-0 stroke-[1.75]"
            aria-hidden="true"
          />
        </button>
      </div>

      {/* Inline Expandable Year-Events Strip */}
      {activeYearGroup && (
        <Card className="p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold tracking-[-0.015em] text-foreground tabular-nums">
                {activeYearGroup.year} 年健康历程摘要
              </h3>
              <span className="rounded-full border border-border bg-surface-subtle px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                共 {activeYearGroup.count} 条
                {activeYearGroup.attachmentCount > 0
                  ? ` · ${activeYearGroup.attachmentCount} 份原件`
                  : ''}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => onNavigate('timeline')}
              >
                <span>进入完整时间线</span>
                <ArrowRight className="h-3.5 w-3.5 stroke-[1.75]" />
              </Button>
              <button
                type="button"
                onClick={() => setSelectedYear(null)}
                aria-label="收起年份摘要"
                className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground"
              >
                <X className="h-4 w-4 stroke-[1.6]" />
              </button>
            </div>
          </div>

          <div className="mt-3.5 grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {activeYearGroup.items.slice(0, 6).map((item) => {
              const target = buildSourceTarget(person.id, item);
              return (
                <div
                  key={item.id}
                  className="flex flex-col justify-between gap-2.5 rounded-2xl border border-border bg-surface-subtle/45 p-3.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {timelineTypeLabel(item.item_type)}
                        </span>
                        {item.body_region && (
                          <button
                            type="button"
                            onClick={() => setSelectedRegion(item.body_region!)}
                            className="rounded-full border border-accent-lavender-border bg-accent-lavender-soft px-2 py-0.5 text-[10px] font-medium text-accent-lavender-fg transition-opacity hover:opacity-85"
                          >
                            {bodyRegionLabel(item.body_region)}
                          </button>
                        )}
                      </div>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {formatDate(item.occurred_at)}
                      </span>
                    </div>

                    <p className="line-clamp-1 text-xs font-semibold text-foreground">
                      {item.title}
                    </p>
                    {item.summary && (
                      <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                        {item.summary}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-border/75 pt-2 text-[11px]">
                    <span className="truncate text-muted-foreground">
                      {item.attribution_role
                        ? attributionRoleLabel(item.attribution_role)
                        : confirmationStatusLabel(item.confirmation_status)}
                    </span>
                    {target ? (
                      <button
                        type="button"
                        onClick={() => onOpenSource(target)}
                        className="inline-flex shrink-0 items-center gap-1 font-medium text-accent-lavender-fg hover:underline"
                      >
                        <Eye className="h-3 w-3 stroke-[1.75]" aria-hidden="true" />
                        <span>查看原件</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onNavigate('timeline')}
                        className="inline-flex shrink-0 items-center gap-0.5 font-medium text-muted-foreground hover:text-foreground"
                      >
                        <span>详情</span>
                        <ArrowRight className="h-3 w-3 stroke-[1.6]" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </section>
  );

  const trendSeriesCount = safeOverview?.metric_series.length ?? 0;
  const trendMarkerCount = safeOverview?.medication_markers.length ?? 0;

  const trendMedChartSection = (
    <section
      id="overview-trend-chart"
      aria-label="指标趋势与用药影响叠加曲线"
      className="scroll-mt-20"
    >
      {isDesktop ? (
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => setDesktopChartOpen((v) => !v)}
            aria-expanded={desktopChartOpen}
            className="surface-card flex w-full items-center justify-between gap-3 rounded-[22px] border border-border bg-card/95 px-4 py-2.5 text-left transition-colors hover:border-accent-lavender-border"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-accent-lavender-border bg-accent-lavender-soft text-accent-lavender-fg">
                <TrendingUp className="h-3.5 w-3.5 stroke-[1.7]" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold tracking-[-0.01em] text-foreground">
                  指标趋势与用药影响曲线
                </p>
                <p className="truncate text-[11px] text-muted-foreground tabular-nums">
                  {safeOverview
                    ? trendSeriesCount > 0
                      ? `${trendSeriesCount} 条按单位/设备分轨曲线 · ${trendMarkerCount} 条用药时间标记 · 仅作时间关联参考`
                      : '暂无指标数据，在快捷记录添加血糖/血压/尿酸后自动生成分轨曲线'
                    : '正在加载指标趋势数据...'}
                </p>
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-surface-subtle px-3 py-1 text-[11px] font-medium text-foreground">
              <span>{desktopChartOpen ? '收起曲线' : '展开曲线'}</span>
              {desktopChartOpen ? (
                <ChevronUp className="h-3.5 w-3.5 stroke-[1.7]" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 stroke-[1.7]" aria-hidden="true" />
              )}
            </span>
          </button>

          {desktopChartOpen && (
            <div>
              {safeOverview ? (
                <TrendMedChart
                  key={person.id}
                  seriesList={safeOverview.metric_series}
                  medicationMarkers={safeOverview.medication_markers}
                />
              ) : (
                <div className="h-72 animate-pulse rounded-[22px] border border-border bg-card" />
              )}
            </div>
          )}
        </div>
      ) : safeOverview ? (
        <TrendMedChart
          key={person.id}
          seriesList={safeOverview.metric_series}
          medicationMarkers={safeOverview.medication_markers}
        />
      ) : (
        <div className="h-72 animate-pulse rounded-[22px] border border-border bg-card" />
      )}
    </section>
  );

  const leftPanelSkeleton = (
    <div className="space-y-3.5">
      <div className="space-y-1.5 border-t border-border/80 pt-3">
        <div className="h-3.5 w-20 animate-pulse rounded-full bg-surface-subtle" />
        <div className="h-10 animate-pulse rounded-xl bg-surface-subtle/80" />
        <div className="h-10 animate-pulse rounded-xl bg-surface-subtle/60" />
      </div>
      <div className="space-y-1.5 border-t border-border/80 pt-3">
        <div className="h-3.5 w-20 animate-pulse rounded-full bg-surface-subtle" />
        {[0, 1, 2, 3, 4].map((idx) => (
          <div
            key={idx}
            className="h-8 animate-pulse rounded-xl bg-surface-subtle/75"
          />
        ))}
      </div>
    </div>
  );

  const rightPanelSkeleton = (
    <div className="space-y-3">
      <div className="h-[340px] animate-pulse rounded-[22px] border border-border bg-card" />
      <div className="h-[190px] animate-pulse rounded-[22px] border border-border bg-card" />
    </div>
  );

  const atlasRegionsProp = safeOverview?.body_regions ?? [];
  const atlasSelectedRegionProp = safeOverview ? effectiveSelectedRegion : null;

  return (
    <div className="space-y-2.5">
      {feedback && (
        <InlineAlert tone={feedback.tone} message={feedback.text} />
      )}

      {isDesktop ? (
        /* DESKTOP (>= 768px): Balanced Single-Viewport 3-Column Hero Stage + Bottom Yearly Dock + Expandable Trend Curve */
        <>
          <section
            aria-label="桌面三栏身体图谱工作台"
            className="grid grid-cols-1 items-stretch gap-3.5 md:grid-cols-12"
          >
            {/* Left Column (lg:col-span-3): Compact Member Profile, Core Vitals & 6-Region Directory */}
            <Card className="flex flex-col gap-3 rounded-[24px] p-4 md:col-span-5 lg:col-span-3">
              {memberProfileHeader}
              {isOverviewLoading ? (
                leftPanelSkeleton
              ) : (
                <>
                  <div className="border-t border-border/80 pt-2.5">
                    {coreMetricsQuickView}
                  </div>
                  <div className="border-t border-border/80 pt-2.5">
                    {regionDirectoryList}
                  </div>
                </>
              )}
            </Card>

            {/* Center Column (lg:col-span-5): Persistent 3D Upper-Body Glass Atlas Stage (stretches edge-to-edge) */}
            <div className="surface-card flex flex-col rounded-[26px] md:col-span-7 lg:col-span-5">
              <BodyAtlas3D
                regions={atlasRegionsProp}
                selectedRegionCode={atlasSelectedRegionProp}
                onSelectRegion={setSelectedRegion}
                showLeaderLine
              />
            </div>

            {/* Right Column (lg:col-span-4): Pending Strip + Focused Region Detail + Compact Meds/Topics Switcher */}
            <div className="flex flex-col gap-2.5 md:col-span-12 lg:col-span-4">
              {isOverviewLoading ? (
                rightPanelSkeleton
              ) : (
                <>
                  {compactPendingStrip}
                  {selectedRegionDetailCard}
                  {desktopCompactUtilityCard}
                </>
              )}
            </div>
          </section>

          {/* Bottom Yearly Timeline Dock */}
          {isOverviewLoading ? (
            <div className="h-12 animate-pulse rounded-full border border-border bg-card" />
          ) : (
            yearlyTimelineDock
          )}

          {/* Expandable Medication-Impact Curve Strip (1 click or via 看曲线) */}
          {trendMedChartSection}
        </>
      ) : (
        /* MOBILE H5 (< 768px): Compact Zero-Overflow Stacked Mobile Flow */
        <div className="space-y-3.5">
          {/* 1. Compact Member Context + Horizontal Quick Metric Strip */}
          <Card className="space-y-3 rounded-[22px] p-3.5">
            {memberProfileHeader}
            <div className="border-t border-border/80 pt-2.5">
              {isOverviewLoading ? (
                <div className="space-y-2">
                  <div className="h-3.5 w-24 animate-pulse rounded-full bg-surface-subtle" />
                  <div className="h-10 animate-pulse rounded-xl bg-surface-subtle/75" />
                </div>
              ) : (
                coreMetricsQuickView
              )}
            </div>
          </Card>

          {/* 2. Persistent Compact 3D Upper-Body Atlas + Accessible Region Selector Chips */}
          <div className="space-y-2">
            <div className="surface-card rounded-[26px]">
              <BodyAtlas3D
                regions={atlasRegionsProp}
                selectedRegionCode={atlasSelectedRegionProp}
                onSelectRegion={setSelectedRegion}
                compact
                showLeaderLine={false}
              />
            </div>
            {/* Accessible touch chips so mobile never relies solely on tapping 3D hotspots */}
            {isOverviewLoading ? (
              <div className="flex items-center gap-1.5 overflow-hidden px-0.5 py-0.5">
                {[0, 1, 2, 3].map((idx) => (
                  <div
                    key={idx}
                    className="h-7 w-20 shrink-0 animate-pulse rounded-full bg-surface-subtle"
                  />
                ))}
              </div>
            ) : (
              <div
                role="group"
                aria-label="身体分区快捷切换"
                className="no-scrollbar flex items-center gap-1.5 overflow-x-auto px-0.5 py-0.5"
              >
                {bodyRegions.map((region) => {
                  const active =
                    region.region_code === activeRegionCard.region_code;
                  return (
                    <button
                      key={region.region_code}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedRegion(region.region_code)}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all',
                        active
                          ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                          : 'border-border bg-card text-foreground',
                      )}
                    >
                      <span>{region.region_label}</span>
                      {region.status === 'report_abnormal' && (
                        <AlertCircle
                          className={cn(
                            'h-3 w-3 stroke-[1.8]',
                            active ? 'text-accent-coral' : 'text-destructive',
                          )}
                          aria-hidden="true"
                        />
                      )}
                      {region.status === 'follow_up_needed' && (
                        <Clock
                          className={cn(
                            'h-3 w-3 stroke-[1.8]',
                            active ? 'text-[#f5c678]' : 'text-warning',
                          )}
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3. Selected Region Detail + Pending Alert / Other Parallel Topics */}
          {isOverviewLoading ? (
            rightPanelSkeleton
          ) : (
            <>
              {selectedRegionDetailCard}
              {otherTopicsAndPendingCard}
            </>
          )}

          {/* 4. Unit-Separated Medication-Impact Curve */}
          {trendMedChartSection}

          {/* 5. Active Medications 1-Tap Check-In + Yearly Timeline Dock */}
          {!isOverviewLoading && (
            <>
              {activeMedsCard}
              {yearlyTimelineDock}
            </>
          )}
        </div>
      )}

      {/* Add Medication Plan Modal — Powered by MedicationPicker + 1-Tap Chips */}
      <Modal
        open={addMedOpen}
        onClose={() => setAddMedOpen(false)}
        title="从药品库新增用药计划"
        subtitle={`正在为「${person.display_name}」登记用药计划，点选常用药即自动预填规格与用法`}
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleCreatePlanSubmit} className="space-y-5">
          <MedicationPicker
            key={person.id}
            existingPlans={pickerPlans}
            selectedName={medName}
            onSelect={handleMedicationSelected}
            maxListHeightClass="max-h-[250px]"
          />

          {/* Selected drug quick-configuration surface */}
          <div className="space-y-4 rounded-2xl border border-border bg-surface-subtle/55 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent-lavender-soft text-accent-lavender-fg">
                  <Pill className="h-3.5 w-3.5 stroke-[1.75]" />
                </span>
                <div>
                  <p className="text-xs font-semibold text-foreground">
                    {medName ? medName : '请先在上方点选或输入药品名称'}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    点选常用剂量规格与频次即可一键保存
                  </p>
                </div>
              </div>
              {medName && medDose && (
                <span className="rounded-full border border-accent-lavender-border bg-card px-2.5 py-0.5 font-mono text-xs font-medium text-foreground tabular-nums">
                  {medDose} {medUnit}
                </span>
              )}
            </div>

            {/* 1-Tap Dose Strength Chips + inline numeric fallback */}
            <div className="space-y-2">
              <FieldLabel htmlFor="med-dose" required hint="点选规格或微调数值">
                单次剂量与单位
              </FieldLabel>

              {medCommonDoses.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {medCommonDoses.map((d) => {
                    const active = medDose.trim() === d;
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setMedDose(d)}
                        className={cn(
                          'rounded-full border px-3 py-1 text-xs font-medium tabular-nums transition-all',
                          active
                            ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                            : 'border-border bg-card text-foreground hover:border-accent-lavender-border',
                        )}
                      >
                        {d} {medUnit}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <input
                  id="med-dose"
                  type="text"
                  required
                  value={medDose}
                  onChange={(e) => setMedDose(e.target.value)}
                  placeholder="剂量，如 500"
                  className={cn(
                    INPUT_CLASS,
                    'py-2 text-xs tabular-nums sm:text-sm',
                  )}
                />
                <input
                  id="med-unit"
                  type="text"
                  required
                  value={medUnit}
                  onChange={(e) => setMedUnit(e.target.value)}
                  placeholder="单位，如 mg / 片 / 喷"
                  className={cn(INPUT_CLASS, 'py-2 text-xs sm:text-sm')}
                />
              </div>
            </div>

            {/* 1-Tap Frequency Pills */}
            <div className="space-y-2">
              <FieldLabel required>用药频次</FieldLabel>
              <div className="flex flex-wrap gap-1.5">
                {FREQUENCY_OPTIONS.map((opt) => {
                  const active = medFreq === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setMedFreq(opt.value)}
                      className={cn(
                        'rounded-full border px-3.5 py-1.5 text-xs font-medium transition-all',
                        active
                          ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                          : 'border-border bg-card text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Progressive Disclosure: Optional Details */}
            <div className="border-t border-border/80 pt-3">
              <button
                type="button"
                onClick={() => setMedDetailsExpanded((v) => !v)}
                className="flex w-full items-center justify-between text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                <span>
                  更多细项（起用日期 {medStart} · 用法说明 / 开具医生）
                </span>
                {medDetailsExpanded ? (
                  <ChevronUp className="h-4 w-4 stroke-[1.6]" />
                ) : (
                  <ChevronDown className="h-4 w-4 stroke-[1.6]" />
                )}
              </button>

              {medDetailsExpanded && (
                <div className="mt-3 space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <FieldLabel htmlFor="med-start" required>
                        起用日期
                      </FieldLabel>
                      <input
                        id="med-start"
                        type="date"
                        required
                        value={medStart}
                        onChange={(e) => setMedStart(e.target.value)}
                        className={cn(
                          INPUT_CLASS,
                          'py-2 text-xs tabular-nums sm:text-sm',
                        )}
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="med-route">给药途径</FieldLabel>
                      <select
                        id="med-route"
                        value={medRoute}
                        onChange={(e) => setMedRoute(e.target.value)}
                        className={cn(INPUT_CLASS, 'py-2 text-xs sm:text-sm')}
                      >
                        <option value="oral">口服 (oral)</option>
                        <option value="nasal">鼻喷 (nasal)</option>
                        <option value="topical">外用 (topical)</option>
                        <option value="injection">注射 (injection)</option>
                        <option value="other">其他</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <FieldLabel htmlFor="med-prescriber">
                        开具医生 / 科室（可选）
                      </FieldLabel>
                      <input
                        id="med-prescriber"
                        type="text"
                        value={medPrescriber}
                        onChange={(e) => setMedPrescriber(e.target.value)}
                        placeholder="例如：内分泌科门诊"
                        className={cn(INPUT_CLASS, 'py-2 text-xs sm:text-sm')}
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="med-instructions">用法说明</FieldLabel>
                      <input
                        id="med-instructions"
                        type="text"
                        value={medInstructions}
                        onChange={(e) => setMedInstructions(e.target.value)}
                        placeholder="例如：随晚餐整片吞服"
                        className={cn(INPUT_CLASS, 'py-2 text-xs sm:text-sm')}
                      />
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-foreground">
                    <input
                      type="checkbox"
                      checked={medIsPrescription}
                      onChange={(e) => setMedIsPrescription(e.target.checked)}
                      className="h-4 w-4 rounded border-input accent-primary"
                    />
                    <span>医生处方用药（非处方或家庭自备请取消勾选）</span>
                  </label>
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAddMedOpen(false)}>
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={
                createPlanMutation.isPending ||
                !medName.trim() ||
                !medDose.trim() ||
                !medUnit.trim()
              }
            >
              {createPlanMutation.isPending ? '保存中...' : '保存用药计划'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Stop Medication Plan Modal */}
      <Modal
        open={Boolean(stopTarget)}
        onClose={() => setStopTarget(null)}
        title="停用用药计划（完整保留历史）"
        subtitle={
          stopTarget
            ? `${stopTarget.medication_name} · ${stopTarget.dose_amount}${stopTarget.dose_unit}`
            : undefined
        }
      >
        <form onSubmit={handleStopSubmit} className="space-y-4">
          <InlineAlert
            tone="info"
            message="停药操作仅终止未来计划并记录停用时间点（将同步标注在指标趋势图上），绝不删除或篡改任何历史用药计划与实际服药打卡记录。"
          />
          <div>
            <FieldLabel htmlFor="stop-reason">停药原因 / 医生调整说明</FieldLabel>
            <input
              id="stop-reason"
              type="text"
              value={stopReason}
              onChange={(e) => setStopReason(e.target.value)}
              placeholder="例如：复诊后医生调整方案"
              className={INPUT_CLASS}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setStopTarget(null)}>
              取消
            </Button>
            <Button
              type="submit"
              variant="danger"
              disabled={stopPlanMutation.isPending}
            >
              {stopPlanMutation.isPending ? '停用中...' : '确认停用并保留历史'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
