import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Clock,
  Layers,
  Minus,
  MinusCircle,
  PauseCircle,
  Pill,
  Plus,
  Slash,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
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
  EmptyState,
  FieldLabel,
  HeroStat,
  INPUT_CLASS,
  InlineAlert,
  InnerCard,
  Modal,
  OfflineBanner,
  SectionHeader,
  StatusPill,
  type HeroDeltaTone,
} from '@/components/ui';
import {
  ApiError,
  createDoseEvent,
  createIdempotencyKey,
  createMedicationPlan,
  getPersonOverview,
  listMedicationPlans,
  updateMedicationPlan,
} from '@/lib/api';
import { getPersonRole } from '@/lib/auth';
import {
  bodyRegionLabel,
  canManagePerson,
  canWriteDoseOrVitals,
  followUpDateSourceLabel,
  followUpStatusLabel,
  formatDate,
  formatShortDate,
  medicationPlanStatusLabel,
  parseRefRange,
  todayDateStr,
} from '@/lib/format';
import type {
  CreateMedicationPlanRequest,
  DoseStatus,
  MedicationPlan,
  MetricPoint,
  PersonWithGrant,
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

function formatSignedDelta(delta: number, referenceMagnitude: number): string {
  const decimals = referenceMagnitude >= 100 ? 0 : 1;
  const formatted = Math.abs(delta).toFixed(decimals);
  if (Number(formatted) === 0) return '0';
  return `${delta > 0 ? '+' : '-'}${formatted}`;
}

export function OverviewPage({
  person,
  onNavigate,
}: {
  person: PersonWithGrant;
  onNavigate: (tab: NavTab) => void;
}) {
  const queryClient = useQueryClient();
  const gaugeGradId = `owncoreGauge-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const personIdRef = useRef(person.id);
  personIdRef.current = person.id;

  const role = getPersonRole(person);
  const canManage = canManagePerson(role);
  const canCheckIn = canWriteDoseOrVitals(role);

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

  // Immediately clear all person-scoped UI, feedback, modals, and medication drafts on person switch
  useEffect(() => {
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
      void queryClient.invalidateQueries({ queryKey: ['person', vars.personId] });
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
      void queryClient.invalidateQueries({ queryKey: ['person', targetPersonId] });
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
      void queryClient.invalidateQueries({ queryKey: ['person', targetPersonId] });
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

  const overview = overviewQuery.data;

  // Derive primary metric hero summary & sparkline points safely
  const primaryHero = useMemo(() => {
    const seriesList = overview?.metric_series ?? [];
    if (seriesList.length === 0) return null;

    const chosen =
      seriesList.find((s) => s.points.length > 0) ?? seriesList[0] ?? null;
    if (!chosen) return null;

    const numeric = chosen.points
      .map((pt) => {
        const val =
          pt.value_num !== null && pt.value_num !== undefined
            ? pt.value_num
            : Number(pt.value_raw);
        const ts = new Date(pt.sampled_at).getTime();
        return { point: pt, val, ts };
      })
      .filter((item) => Number.isFinite(item.val) && Number.isFinite(item.ts))
      .sort((a, b) => a.ts - b.ts);

    const latest = numeric[numeric.length - 1] ?? null;
    const earliest = numeric[0] ?? null;
    const sparkPoints = numeric.slice(-7);

    let minSpark = 0;
    let maxSpark = 1;
    if (sparkPoints.length > 0) {
      const vals = sparkPoints.map((p) => p.val);
      minSpark = Math.min(...vals);
      maxSpark = Math.max(...vals);
    }

    let deltaText: string | undefined;
    let deltaContext: string | undefined;
    let deltaTone: HeroDeltaTone = 'neutral';
    let deltaIcon = Minus;

    if (latest && earliest && numeric.length >= 2) {
      const diff = latest.val - earliest.val;
      const signed = formatSignedDelta(
        diff,
        Math.max(Math.abs(latest.val), Math.abs(earliest.val)),
      );
      if (signed === '0') {
        deltaText = '持平';
        deltaContext = 'vs 起始';
        deltaTone = 'neutral';
        deltaIcon = Minus;
      } else {
        deltaText = signed;
        deltaContext = 'vs 起始';
        deltaIcon = diff < 0 ? TrendingDown : TrendingUp;

        const ref = parseRefRange(chosen.ref_range_raw);
        if (latest.point.abnormal_flag === 'normal') {
          deltaTone = 'sage';
        } else if (ref) {
          const mid = (ref.low + ref.high) / 2;
          const movedCloser =
            Math.abs(latest.val - mid) < Math.abs(earliest.val - mid);
          deltaTone = movedCloser ? 'sage' : 'coral';
        } else if (diff < 0 && latest.point.abnormal_flag !== 'low') {
          deltaTone = 'sage';
        } else {
          deltaTone = 'coral';
        }
      }
    } else if (latest) {
      deltaText = formatShortDate(latest.point.sampled_at);
      deltaContext = '首条读数';
      deltaTone = 'neutral';
      deltaIcon = Activity;
    }

    const bars = sparkPoints.map((item) => {
      const ratio =
        maxSpark - minSpark > 0.0001
          ? (item.val - minSpark) / (maxSpark - minSpark)
          : 0.6;
      return {
        id: item.point.observation_id,
        pct: Math.round(26 + ratio * 74),
        abnormal: isPointAbnormal(item.point.abnormal_flag),
        label: `${formatShortDate(item.point.sampled_at)} · ${item.point.value_raw} ${item.point.unit_raw}`,
      };
    });

    return {
      series: chosen,
      latest,
      bars,
      deltaText,
      deltaContext,
      deltaTone,
      deltaIcon,
    };
  }, [overview?.metric_series]);

  if (overviewQuery.isPending) {
    return (
      <div className="space-y-5">
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-48 animate-pulse rounded-[22px] border border-border bg-card"
            />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <div className="h-80 animate-pulse rounded-[22px] border border-border bg-card xl:col-span-8" />
          <div className="h-80 animate-pulse rounded-[22px] border border-border bg-card xl:col-span-4" />
        </div>
      </div>
    );
  }

  if (overviewQuery.isError || !overview) {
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

  const totalRegions = overview.body_regions.length;
  const trackedRegions = overview.body_regions.filter(
    (r) => r.status !== 'no_data',
  ).length;
  const dueOrOverdue =
    overview.counts.due_follow_ups + overview.counts.overdue_follow_ups;
  const nextFollowUp = overview.upcoming_follow_ups[0] ?? null;

  // Semi-circle SVG arc geometry (radius = 66, circumference half = pi * 66 = 207.35)
  const arcLen = Math.PI * 66;
  const gaugeRatio =
    totalRegions > 0
      ? trackedRegions === 0
        ? 0
        : Math.min(1, Math.max(0.14, trackedRegions / totalRegions))
      : 0;
  const gaugeDashOffset = arcLen * (1 - gaugeRatio);

  const displayedMeds = showHistoricalMeds
    ? allPlansQuery.data?.items ?? overview.active_medications
    : overview.active_medications;
  const topActiveMed = overview.active_medications[0] ?? null;
  const pickerPlans = allPlansQuery.data?.items ?? overview.active_medications;

  return (
    <div className="space-y-5">
      {feedback && (
        <InlineAlert tone={feedback.tone} message={feedback.text} />
      )}

      {/* Top 3 Warm Pastel Ambient Hero Cards (Halden Signature Composition) */}
      <section
        aria-label="核心健康概览"
        className="grid grid-cols-1 gap-4 xl:grid-cols-3"
      >
        {/* Hero Card 1: Latest Metric Trend (Lavender Wash + Vertical Pill-Bar Sparkline) */}
        <AmbientCard
          tone="lavender"
          className="flex flex-col justify-between gap-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="truncate text-sm font-semibold tracking-[-0.01em] text-foreground">
              {primaryHero?.series.metric_name ?? '最新体征走势'}
            </h2>
            {primaryHero ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-white/80 bg-card/90 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground shadow-2xs dark:border-border dark:bg-card/85">
                <span>{bodyRegionLabel(primaryHero.series.body_region)}</span>
                <span>·</span>
                <span className="font-mono">{primaryHero.series.unit_raw}</span>
              </span>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-nodata-border bg-nodata-bg px-2.5 py-0.5 text-[11px] font-medium text-nodata-fg">
                <MinusCircle className="h-3 w-3 stroke-[1.6]" />
                <span>暂无读数</span>
              </span>
            )}
          </div>

          <div className="flex items-end justify-between gap-4">
            <div className="min-w-0 flex-1">
              {primaryHero?.latest ? (
                <HeroStat
                  value={primaryHero.latest.point.value_raw}
                  unit={primaryHero.series.unit_raw}
                  delta={primaryHero.deltaText}
                  deltaContext={primaryHero.deltaContext}
                  deltaTone={primaryHero.deltaTone}
                  deltaIcon={primaryHero.deltaIcon}
                  size="lg"
                />
              ) : (
                <HeroStat
                  value="—"
                  delta="暂无体征数据"
                  deltaTone="neutral"
                  deltaIcon={MinusCircle}
                  size="lg"
                />
              )}
            </div>

            {/* Halden-inspired Vertical Pill-Bar Sparkline */}
            <div
              className="flex shrink-0 items-end gap-1.5"
              aria-label="近期数值趋势条"
            >
              {primaryHero && primaryHero.bars.length > 0
                ? primaryHero.bars.map((bar) => (
                    <div
                      key={bar.id}
                      title={bar.label}
                      className="flex h-[76px] w-2.5 items-end rounded-full bg-white/65 p-[2px] dark:bg-card/55 sm:w-3"
                    >
                      <div
                        className={cn(
                          'w-full rounded-full transition-all duration-300',
                          bar.abnormal
                            ? 'bg-gradient-to-t from-[#c94a5a] to-[#eb96a2]'
                            : 'bg-gradient-to-t from-[#7d73cf] to-[#bab2f3]',
                        )}
                        style={{ height: `${bar.pct}%` }}
                      />
                    </div>
                  ))
                : [38, 52, 46, 62, 50, 42].map((h, idx) => (
                    <div
                      key={idx}
                      className="flex h-[76px] w-2.5 items-end rounded-full bg-white/45 p-[2px] dark:bg-card/35 sm:w-3"
                    >
                      <div
                        className="w-full rounded-full bg-nodata-border/70"
                        style={{ height: `${h}%` }}
                      />
                    </div>
                  ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
            <span className="truncate">
              {primaryHero?.latest
                ? `${primaryHero.series.source_device_label || primaryHero.series.source_device} · ${formatShortDate(primaryHero.latest.point.sampled_at)}`
                : '录入血糖、尿酸或血压后自动绘制'}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('capture')}
              className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground/80 transition-colors hover:text-foreground"
            >
              <span>记数值</span>
              <ArrowRight className="h-3 w-3 stroke-[1.75]" />
            </button>
          </div>
        </AmbientCard>

        {/* Hero Card 2: Health Focus & Follow-up Gauge (Peach Wash + Pastel Semi-Circular SVG Arc) */}
        <AmbientCard
          tone="peach"
          className="flex flex-col justify-between gap-2"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold tracking-[-0.01em] text-foreground">
              健康关注
            </h2>
            <span className="rounded-full border border-white/80 bg-card/85 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums dark:border-border dark:bg-card/80">
              {trackedRegions}/{totalRegions} 分区
            </span>
          </div>

          <div className="relative mx-auto flex w-full max-w-[208px] flex-col items-center pt-1">
            <svg
              viewBox="0 0 180 100"
              className="h-auto w-full overflow-visible"
              role="img"
              aria-label={`身体关注分区进度：已记录 ${trackedRegions} 个分区，共 ${totalRegions} 个分区`}
            >
              <defs>
                <linearGradient id={gaugeGradId} x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#9A90E0" />
                  <stop offset="52%" stopColor="#F2C679" />
                  <stop offset="100%" stopColor="#EE8A5B" />
                </linearGradient>
              </defs>
              {/* Soft translucent track */}
              <path
                d="M 24 88 A 66 66 0 0 1 156 88"
                fill="none"
                stroke="currentColor"
                className="text-white/70 dark:text-white/12"
                strokeWidth="12"
                strokeLinecap="round"
              />
              {/* Pastel gradient progress arc */}
              {gaugeRatio > 0 && (
                <path
                  d="M 24 88 A 66 66 0 0 1 156 88"
                  fill="none"
                  stroke={`url(#${gaugeGradId})`}
                  strokeWidth="12"
                  strokeLinecap="round"
                  strokeDasharray={arcLen}
                  strokeDashoffset={gaugeDashOffset}
                />
              )}
            </svg>

            <div className="-mt-11 flex flex-col items-center text-center">
              <span className="text-[40px] leading-none font-light tracking-[-0.04em] text-foreground tabular-nums">
                {dueOrOverdue > 0 ? dueOrOverdue : trackedRegions}
              </span>
              <span className="mt-1 text-[11px] font-medium text-muted-foreground">
                {dueOrOverdue > 0
                  ? `项到期/逾期复查`
                  : trackedRegions > 0
                    ? '个已建档分区'
                    : '暂未建立分区记录'}
              </span>
            </div>
          </div>

          <div className="mt-2 flex items-center justify-center">
            <button
              type="button"
              onClick={() => onNavigate('followups')}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-white/85 bg-card/95 px-3.5 py-1.5 text-xs font-medium text-foreground shadow-[0_4px_14px_-6px_rgba(28,25,42,0.14)] transition-transform hover:scale-[1.01] dark:border-border dark:bg-card"
            >
              {nextFollowUp ? (
                <>
                  <CalendarClock
                    className={cn(
                      'h-3.5 w-3.5 shrink-0 stroke-[1.6]',
                      nextFollowUp.status === 'overdue'
                        ? 'text-destructive'
                        : 'text-accent-coral',
                    )}
                  />
                  <span className="truncate tabular-nums">
                    近期复查 {formatShortDate(nextFollowUp.due_date)}
                  </span>
                </>
              ) : (
                <>
                  <MinusCircle className="h-3.5 w-3.5 shrink-0 text-nodata-fg stroke-[1.6]" />
                  <span className="text-nodata-fg">暂无待办复查</span>
                </>
              )}
              <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground stroke-[1.75]" />
            </button>
          </div>
        </AmbientCard>

        {/* Hero Card 3: Instant Action / Todo (Blush Wash + Floating Pure-White InnerCard) */}
        <AmbientCard
          tone="blush"
          className="flex flex-col justify-between gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold tracking-[-0.01em] text-foreground">
              快捷待办
            </h2>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-white/80 bg-card/90 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums dark:border-border dark:bg-card/85">
              {overview.counts.pending_imports > 0
                ? `待处理 ${overview.counts.pending_imports}`
                : topActiveMed
                  ? '今日打卡'
                  : '今日'}
            </span>
          </div>

          <InnerCard className="flex flex-1 flex-col justify-between gap-3.5 p-4">
            {overview.counts.pending_imports > 0 ? (
              <>
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-warning-surface text-warning">
                      <ClipboardList className="h-3.5 w-3.5 stroke-[1.75]" />
                    </span>
                    <p className="text-sm font-semibold text-foreground tabular-nums">
                      {overview.counts.pending_imports} 项待核对导入
                    </p>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    原件解析草稿或姓名核对队列等待人工确认，确认后自动归入时间线与原件溯源链。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => onNavigate('capture')}
                  >
                    <span>立即核对</span>
                    <ArrowRight className="h-3.5 w-3.5 stroke-[1.75]" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onNavigate('timeline')}
                  >
                    查看记录
                  </Button>
                </div>
              </>
            ) : topActiveMed ? (
              <>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-coral-soft text-accent-coral-fg">
                        <Pill className="h-3.5 w-3.5 stroke-[1.75]" />
                      </span>
                      <p className="truncate text-sm font-semibold text-foreground">
                        {topActiveMed.medication_name}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full bg-surface-subtle px-2 py-0.5 font-mono text-[11px] font-medium text-foreground tabular-nums">
                      {topActiveMed.dose_amount} {topActiveMed.dose_unit}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {topActiveMed.instructions ||
                      '未打卡保持「未知」，不误标漏服；跳过绝不自动建议补服剂量。'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canCheckIn ? (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={doseMutation.isPending}
                        onClick={() =>
                          doseMutation.mutate({
                            personId: topActiveMed.person_id || person.id,
                            plan: topActiveMed,
                            status: 'taken',
                          })
                        }
                      >
                        <Check className="h-3.5 w-3.5 stroke-[2]" />
                        <span>记录已用</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={doseMutation.isPending}
                        onClick={() =>
                          doseMutation.mutate({
                            personId: topActiveMed.person_id || person.id,
                            plan: topActiveMed,
                            status: 'skipped',
                          })
                        }
                      >
                        <span>跳过</span>
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onNavigate('timeline')}
                    >
                      查看用药记录
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-lavender-soft text-accent-lavender-fg">
                      <Activity className="h-3.5 w-3.5 stroke-[1.75]" />
                    </span>
                    <p className="text-sm font-semibold text-foreground">
                      随时记录健康进展
                    </p>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    拍下化验单、滑条速记血糖血压，或从内置家用药品库登记日常用药。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => onNavigate('capture')}
                  >
                    <span>去记一笔</span>
                    <ArrowRight className="h-3.5 w-3.5 stroke-[1.75]" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onNavigate('timeline')}
                  >
                    查看记录
                  </Button>
                </div>
              </>
            )}
          </InnerCard>
        </AmbientCard>
      </section>

      {/* Main 2-Column Workspace (8 cols left / 4 cols right on xl) */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
        {/* Left Column (8 cols): TrendMedChart + Body Basics */}
        <div className="space-y-5 xl:col-span-8">
          <TrendMedChart
            key={person.id}
            seriesList={overview.metric_series}
            medicationMarkers={overview.medication_markers}
          />

          {/* Body Basics Grid */}
          <Card className="p-5 sm:p-6">
            <SectionHeader
              title="身体部位基础状态"
              subtitle="全身性代谢指标独立归属「代谢专区」，不误归单一脏器；缺少资料固定展示中性暖灰「暂无资料」，绝不亮绿灯。"
            />

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {overview.body_regions.map((region) => {
                const isMetabolic = region.region_code === 'metabolic';
                return (
                  <div
                    key={region.region_code}
                    className={cn(
                      'flex flex-col justify-between gap-3 rounded-2xl border p-4 transition-colors',
                      region.status === 'report_abnormal'
                        ? 'border-destructive-border/80 bg-destructive-surface/20'
                        : region.status === 'follow_up_needed'
                          ? 'border-warning-border/85 bg-warning-surface/20'
                          : region.status === 'has_records'
                            ? 'border-accent-lavender-border/60 bg-card'
                            : 'border-border bg-surface-subtle/40',
                    )}
                  >
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <h3 className="shrink-0 whitespace-nowrap text-sm font-semibold text-foreground">
                            {region.region_label}
                          </h3>
                          {isMetabolic && (
                            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-border bg-card px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                              <Layers className="h-2.5 w-2.5 shrink-0 stroke-[1.75]" />
                              <span>全身专区</span>
                            </span>
                          )}
                        </div>
                        <BodyRegionStatusPill status={region.status} />
                      </div>

                      <p className="text-xs leading-relaxed text-foreground">
                        {region.latest_evidence || '暂无已确认记录或检验依据'}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-border/80 pt-2.5 text-[11px] text-muted-foreground tabular-nums">
                      <span className="truncate">
                        {region.next_step || '按需补充资料或复诊记录'}
                      </span>
                      <span className="shrink-0">
                        {region.record_count} 条
                        {region.latest_occurred_at
                          ? ` · ${formatShortDate(region.latest_occurred_at)}`
                          : ''}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>

        {/* Right Column (4 cols): Ambient Medications Feed + Upcoming Follow-Ups */}
        <div className="space-y-5 xl:col-span-4">
          <AmbientCard tone="lavender" className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-2.5">
              <div className="min-w-0">
                <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-foreground">
                  在用药物与一键打卡
                </h2>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                  未打卡保持「未知」，绝不误标漏服；停药保留全部历史。
                </p>
              </div>
              {canManage && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={openAddMedModal}
                >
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

            <div className="mt-3.5 space-y-3">
              {displayedMeds.length === 0 ? (
                <InnerCard className="p-5 text-center">
                  <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-nodata-border bg-nodata-bg text-nodata-fg">
                    <Pill className="h-4.5 w-4.5 stroke-[1.5]" />
                  </div>
                  <p className="mt-2.5 text-xs font-semibold text-foreground">
                    暂无用药计划
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    从内置药品库快速登记在用药物后，可一键打卡并联动趋势服药轨。
                  </p>
                  {canManage && (
                    <div className="mt-3">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={openAddMedModal}
                      >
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
                            <span className="text-sm font-semibold text-foreground">
                              {plan.medication_name}
                            </span>
                            <span className="rounded-full bg-surface-subtle px-2 py-0.5 font-mono text-[11px] font-medium text-foreground tabular-nums">
                              {plan.dose_amount} {plan.dose_unit}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusPill
                              tone={isActive ? 'lavender' : 'no_data'}
                              icon={isActive ? Pill : PauseCircle}
                              label={medicationPlanStatusLabel(plan.status)}
                            />
                            <span className="text-[11px] text-muted-foreground tabular-nums">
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
                        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                          {plan.instructions}
                        </p>
                      )}
                      {plan.stop_reason && (
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          停药说明：{plan.stop_reason}
                        </p>
                      )}

                      {isActive && canCheckIn && (
                        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/80 pt-3">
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
                            className="min-h-[34px] flex-1"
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
                            className="min-h-[34px]"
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
                            className="min-h-[34px]"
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

          {/* Upcoming Follow-Ups Compact Card */}
          <Card className="p-5">
            <SectionHeader
              title="近期复查安排"
              subtitle="区分医生明确意见、本人设置与推测待确认。"
              action={
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onNavigate('followups')}
                >
                  <span>全部</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              }
            />

            <div className="mt-4 space-y-2.5">
              {overview.upcoming_follow_ups.length === 0 ? (
                <EmptyState
                  icon={CalendarClock}
                  title="暂无待办复查"
                  description="目前没有即将到期或逾期的复查事项。"
                  className="py-7"
                />
              ) : (
                overview.upcoming_follow_ups.map((fu) => (
                  <div
                    key={fu.id}
                    className="rounded-2xl border border-border bg-surface-subtle/50 p-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-semibold text-foreground sm:text-[13px]">
                        {fu.title}
                      </p>
                      <StatusPill
                        tone={
                          fu.status === 'overdue'
                            ? 'abnormal'
                            : fu.status === 'due'
                              ? 'warning'
                              : 'neutral'
                        }
                        icon={fu.status === 'overdue' ? AlertCircle : Clock}
                        label={followUpStatusLabel(fu.status)}
                      />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                      <span>计划日期：{formatDate(fu.due_date)}</span>
                      <span>·</span>
                      <span>{followUpDateSourceLabel(fu.date_source)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      </div>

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
                  className={cn(INPUT_CLASS, 'py-2 text-xs tabular-nums sm:text-sm')}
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
                        className={cn(INPUT_CLASS, 'py-2 text-xs tabular-nums sm:text-sm')}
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
