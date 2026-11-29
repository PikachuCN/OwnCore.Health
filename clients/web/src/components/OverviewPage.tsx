import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Clock,
  Layers,
  PauseCircle,
  Pill,
  Plus,
  Slash,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { TrendMedChart } from '@/components/TrendMedChart';
import {
  BodyRegionStatusPill,
  Button,
  Card,
  EmptyState,
  FieldLabel,
  INPUT_CLASS,
  InlineAlert,
  Modal,
  OfflineBanner,
  SectionHeader,
  StatusPill,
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
  canManagePerson,
  canWriteDoseOrVitals,
  followUpDateSourceLabel,
  followUpStatusLabel,
  formatDate,
  medicationPlanStatusLabel,
  todayDateStr,
} from '@/lib/format';
import type {
  DoseStatus,
  MedicationPlan,
  PersonWithGrant,
} from '@/lib/types';
import { cn } from '@/lib/utils';

export type NavTab = 'overview' | 'timeline' | 'capture' | 'followups' | 'grants';

export function OverviewPage({
  person,
  onNavigate,
}: {
  person: PersonWithGrant;
  onNavigate: (tab: NavTab) => void;
}) {
  const queryClient = useQueryClient();
  const role = getPersonRole(person);
  const canManage = canManagePerson(role);
  const canCheckIn = canWriteDoseOrVitals(role);

  const [showHistoricalMeds, setShowHistoricalMeds] = useState(false);
  const [addMedOpen, setAddMedOpen] = useState(false);
  const [stopTarget, setStopTarget] = useState<MedicationPlan | null>(null);
  const [stopReason, setStopReason] = useState('');
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'warning' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Add medication plan form
  const [medName, setMedName] = useState('');
  const [medDose, setMedDose] = useState('');
  const [medUnit, setMedUnit] = useState('mg');
  const [medRoute, setMedRoute] = useState('oral');
  const [medFreq, setMedFreq] = useState<'daily' | 'weekly' | 'prn' | 'custom'>('daily');
  const [medStart, setMedStart] = useState(todayDateStr);
  const [medInstructions, setMedInstructions] = useState('');
  const [medPrescriber, setMedPrescriber] = useState('');
  const [medIsPrescription, setMedIsPrescription] = useState(true);

  const overviewQuery = useQuery({
    queryKey: ['person', person.id, 'overview'],
    queryFn: ({ signal }) => getPersonOverview(person.id, signal),
  });

  const allPlansQuery = useQuery({
    queryKey: ['person', person.id, 'medication-plans'],
    queryFn: ({ signal }) => listMedicationPlans(person.id, signal),
    enabled: showHistoricalMeds,
  });

  const doseMutation = useMutation({
    mutationFn: async (vars: { plan: MedicationPlan; status: DoseStatus }) => {
      const nowIso = new Date().toISOString();
      return createDoseEvent(
        person.id,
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
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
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
    onError: (err: unknown) => {
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '服药打卡失败，未保存。',
      });
    },
  });

  const createPlanMutation = useMutation({
    mutationFn: async () =>
      createMedicationPlan(
        person.id,
        {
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
        createIdempotencyKey(),
      ),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
      setAddMedOpen(false);
      setMedName('');
      setMedDose('');
      setMedInstructions('');
      setMedPrescriber('');
      setFeedback({
        tone: 'success',
        text: `已新增用药计划「${created.medication_name} ${created.dose_amount}${created.dose_unit}」。`,
      });
    },
    onError: (err: unknown) => {
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '新增用药计划失败。',
      });
    },
  });

  const stopPlanMutation = useMutation({
    mutationFn: async () => {
      if (!stopTarget) throw new Error('未选择用药计划');
      return updateMedicationPlan(person.id, stopTarget.id, {
        status: 'stopped',
        stopped_at: new Date().toISOString(),
        stop_reason: stopReason.trim() || '医生调整或疗程结束停用',
        change_reason: stopReason.trim() || '停用计划并保留全部历史执行记录',
      });
    },
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
      setStopTarget(null);
      setStopReason('');
      setFeedback({
        tone: 'success',
        text: `已停用「${updated.medication_name}」，仅终止未来计划，全部历史计划版本与服药执行记录均已完整保留。`,
      });
    },
    onError: (err: unknown) => {
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '停药操作失败。',
      });
    },
  });

  function handleCreatePlanSubmit(e: FormEvent) {
    e.preventDefault();
    if (!medName.trim() || !medDose.trim() || !medUnit.trim()) return;
    createPlanMutation.mutate();
  }

  function handleStopSubmit(e: FormEvent) {
    e.preventDefault();
    stopPlanMutation.mutate();
  }

  if (overviewQuery.isPending) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-xl border border-border bg-card"
            />
          ))}
        </div>
        <div className="h-64 animate-pulse rounded-xl border border-border bg-card" />
        <div className="h-80 animate-pulse rounded-xl border border-border bg-card" />
      </div>
    );
  }

  if (overviewQuery.isError) {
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

  const overview = overviewQuery.data;
  const dueOrOverdue =
    overview.counts.due_follow_ups + overview.counts.overdue_follow_ups;
  const displayedMeds = showHistoricalMeds
    ? allPlansQuery.data?.items ?? overview.active_medications
    : overview.active_medications;

  return (
    <div className="space-y-5">
      {feedback && (
        <InlineAlert tone={feedback.tone} message={feedback.text} />
      )}

      {/* KPI Strip */}
      <section aria-label="关键统计" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => onNavigate('capture')}
          className="group rounded-xl border border-border bg-card p-4 text-left transition-colors hover:border-primary/40"
        >
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>待核对导入</span>
            <ClipboardList className="h-4 w-4 stroke-[1.5] text-warning" />
          </div>
          <p className="mt-2 text-2xl font-semibold tracking-tight text-foreground tabular-nums">
            {overview.counts.pending_imports}
          </p>
          <p className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground group-hover:text-primary">
            <span>进入核对队列</span>
            <ArrowRight className="h-3 w-3" />
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('followups')}
          className="group rounded-xl border border-border bg-card p-4 text-left transition-colors hover:border-primary/40"
        >
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>到期或逾期复查</span>
            <CalendarClock
              className={cn(
                'h-4 w-4 stroke-[1.5]',
                overview.counts.overdue_follow_ups > 0
                  ? 'text-destructive'
                  : 'text-warning',
              )}
            />
          </div>
          <p className="mt-2 text-2xl font-semibold tracking-tight text-foreground tabular-nums">
            {dueOrOverdue}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
            逾期 {overview.counts.overdue_follow_ups} · 近期到期{' '}
            {overview.counts.due_follow_ups}
          </p>
        </button>

        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>在用药物计划</span>
            <Pill className="h-4 w-4 stroke-[1.5] text-primary" />
          </div>
          <p className="mt-2 text-2xl font-semibold tracking-tight text-foreground tabular-nums">
            {overview.counts.active_medications}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            未打卡保持「未知」，不误标漏服
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('timeline')}
          className="group rounded-xl border border-border bg-card p-4 text-left transition-colors hover:border-primary/40"
        >
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>已记录指标 / 就诊</span>
            <Activity className="h-4 w-4 stroke-[1.5] text-primary" />
          </div>
          <p className="mt-2 text-2xl font-semibold tracking-tight text-foreground tabular-nums">
            {overview.counts.observations}
            <span className="ml-1.5 text-sm font-normal text-muted-foreground">
              / {overview.counts.encounters} 次
            </span>
          </p>
          <p className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground group-hover:text-primary">
            <span>查看时间线与原件</span>
            <ArrowRight className="h-3 w-3" />
          </p>
        </button>
      </section>

      {/* Body Basics Grid */}
      <Card className="p-4 sm:p-5">
        <SectionHeader
          title="身体部位基础状态"
          subtitle="全身性代谢指标独立归属「代谢专区」，不错误映射至单一脏器；缺少资料时固定展示中性灰「暂无资料」，绝不亮绿灯。"
        />

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {overview.body_regions.map((region) => {
            const isMetabolic = region.region_code === 'metabolic';
            return (
              <div
                key={region.region_code}
                className={cn(
                  'flex flex-col justify-between gap-2.5 rounded-xl border p-3.5 transition-colors',
                  region.status === 'report_abnormal'
                    ? 'border-destructive-border/70 bg-card'
                    : region.status === 'follow_up_needed'
                      ? 'border-warning-border/80 bg-card'
                      : 'border-border bg-card',
                )}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h3 className="text-sm font-semibold text-foreground">
                          {region.region_label}
                        </h3>
                        {isMetabolic && (
                          <span className="inline-flex items-center gap-1 rounded border border-border bg-surface-subtle px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                            <Layers className="h-2.5 w-2.5 stroke-[1.75]" />
                            <span>全身专区</span>
                          </span>
                        )}
                      </div>
                    </div>
                    <BodyRegionStatusPill status={region.status} />
                  </div>

                  <p className="text-xs leading-relaxed text-foreground">
                    {region.latest_evidence || '暂无已确认记录或检验依据'}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5 text-[11px] text-muted-foreground tabular-nums">
                  <span className="truncate">
                    {region.next_step || '按需补充资料或复诊记录'}
                  </span>
                  <span className="shrink-0">
                    {region.record_count} 条
                    {region.latest_occurred_at
                      ? ` · ${formatDate(region.latest_occurred_at)}`
                      : ''}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {/* Indicator Trend + Medication-Impact Overlay Chart (Shared on Desktop & Mobile H5) */}
      <TrendMedChart
        seriesList={overview.metric_series}
        medicationMarkers={overview.medication_markers}
      />

      {/* Active Medications & Upcoming Follow-ups 2-column grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Medications Card */}
        <Card className="p-4 sm:p-5 lg:col-span-7">
          <SectionHeader
            title="在用药物与快捷打卡"
            subtitle="处方计划与实际执行分别记录；停药仅终止未来计划并完整保留历史。"
            action={
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowHistoricalMeds((v) => !v)}
                >
                  {showHistoricalMeds ? '仅看在用' : '含已停药历史'}
                </Button>
                {canManage && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => setAddMedOpen(true)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>新增用药</span>
                  </Button>
                )}
              </div>
            }
          />

          <div className="mt-4 space-y-3">
            {displayedMeds.length === 0 ? (
              <EmptyState
                icon={Pill}
                title="暂无用药计划"
                description="尚未为当前档案登记用药计划。添加处方或常规用药后可在此进行快捷打卡并联动趋势服药轨。"
              />
            ) : (
              displayedMeds.map((plan) => {
                const isActive = plan.status === 'active';
                return (
                  <div
                    key={plan.id}
                    className={cn(
                      'rounded-xl border border-border p-3.5',
                      !isActive && 'bg-surface-subtle/50 opacity-85',
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">
                            {plan.medication_name}
                          </span>
                          <span className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-xs font-medium text-foreground tabular-nums">
                            {plan.dose_amount} {plan.dose_unit}
                          </span>
                          <StatusPill
                            tone={isActive ? 'teal' : 'no_data'}
                            icon={isActive ? Pill : PauseCircle}
                            label={medicationPlanStatusLabel(plan.status)}
                          />
                        </div>
                        <p className="text-xs text-muted-foreground tabular-nums">
                          起始日：{formatDate(plan.start_date)}
                          {plan.instructions ? ` · ${plan.instructions}` : ''}
                          {plan.stopped_at
                            ? ` · 停药日：${formatDate(plan.stopped_at)}`
                            : ''}
                        </p>
                        {plan.stop_reason && (
                          <p className="text-[11px] text-muted-foreground">
                            停药说明：{plan.stop_reason}
                          </p>
                        )}
                      </div>

                      {isActive && canManage && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setStopTarget(plan);
                            setStopReason('');
                          }}
                          className="text-muted-foreground hover:text-destructive"
                        >
                          停药（保留历史）
                        </Button>
                      )}
                    </div>

                    {isActive && canCheckIn && (
                      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={doseMutation.isPending}
                          onClick={() =>
                            doseMutation.mutate({ plan, status: 'taken' })
                          }
                          className="min-h-[36px]"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
                          <span>已用</span>
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={doseMutation.isPending}
                          onClick={() =>
                            doseMutation.mutate({ plan, status: 'backfilled' })
                          }
                          className="min-h-[36px]"
                        >
                          <Clock className="h-3.5 w-3.5 text-primary" />
                          <span>补记</span>
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={doseMutation.isPending}
                          onClick={() =>
                            doseMutation.mutate({ plan, status: 'skipped' })
                          }
                          className="min-h-[36px]"
                        >
                          <Slash className="h-3.5 w-3.5 text-warning" />
                          <span>跳过</span>
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </Card>

        {/* Upcoming Follow-Ups Preview */}
        <Card className="p-4 sm:p-5 lg:col-span-5">
          <SectionHeader
            title="近期复查安排"
            subtitle="明确标注医生意见、本人设置与推测待确认来源。"
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onNavigate('followups')}
              >
                <span>全部复查</span>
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
              />
            ) : (
              overview.upcoming_follow_ups.map((fu) => (
                <div
                  key={fu.id}
                  className="rounded-xl border border-border bg-surface-subtle/40 p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-medium text-foreground">{fu.title}</p>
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
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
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

      {/* Add Medication Plan Modal */}
      <Modal
        open={addMedOpen}
        onClose={() => setAddMedOpen(false)}
        title="新增用药计划"
        subtitle={`正在为「${person.display_name}」登记用药计划`}
      >
        <form onSubmit={handleCreatePlanSubmit} className="space-y-4">
          <div>
            <FieldLabel htmlFor="med-name" required>
              药品名称
            </FieldLabel>
            <input
              id="med-name"
              type="text"
              required
              value={medName}
              onChange={(e) => setMedName(e.target.value)}
              placeholder="例如：二甲双胍缓释片"
              className={INPUT_CLASS}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="med-dose" required>
                单次剂量
              </FieldLabel>
              <input
                id="med-dose"
                type="text"
                required
                value={medDose}
                onChange={(e) => setMedDose(e.target.value)}
                placeholder="例如：500"
                className={cn(INPUT_CLASS, 'tabular-nums')}
              />
            </div>
            <div>
              <FieldLabel htmlFor="med-unit" required>
                剂量单位
              </FieldLabel>
              <input
                id="med-unit"
                type="text"
                required
                value={medUnit}
                onChange={(e) => setMedUnit(e.target.value)}
                placeholder="mg / 片 / 喷"
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="med-freq" required>
                频次类型
              </FieldLabel>
              <select
                id="med-freq"
                value={medFreq}
                onChange={(e) =>
                  setMedFreq(
                    e.target.value as 'daily' | 'weekly' | 'prn' | 'custom',
                  )
                }
                className={INPUT_CLASS}
              >
                <option value="daily">每日规律</option>
                <option value="weekly">每周规律</option>
                <option value="prn">按需使用</option>
                <option value="custom">自定义方案</option>
              </select>
            </div>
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
                className={cn(INPUT_CLASS, 'tabular-nums')}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="med-route">给药途径</FieldLabel>
              <select
                id="med-route"
                value={medRoute}
                onChange={(e) => setMedRoute(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="oral">口服 (oral)</option>
                <option value="nasal">鼻喷 (nasal)</option>
                <option value="topical">外用 (topical)</option>
                <option value="injection">注射 (injection)</option>
                <option value="other">其他</option>
              </select>
            </div>
            <div>
              <FieldLabel htmlFor="med-prescriber">开具医生（可选）</FieldLabel>
              <input
                id="med-prescriber"
                type="text"
                value={medPrescriber}
                onChange={(e) => setMedPrescriber(e.target.value)}
                placeholder="例如：内分泌科门诊"
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="med-instructions">用法说明</FieldLabel>
            <input
              id="med-instructions"
              type="text"
              value={medInstructions}
              onChange={(e) => setMedInstructions(e.target.value)}
              placeholder="例如：晚餐时随餐吞服，不可掰开"
              className={INPUT_CLASS}
            />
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

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setAddMedOpen(false)}>
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={createPlanMutation.isPending}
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
