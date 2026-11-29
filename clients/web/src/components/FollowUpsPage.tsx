import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Link2,
  Plus,
  Stethoscope,
  UserRound,
  XCircle,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import {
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
  createFollowUp,
  createIdempotencyKey,
  listEncounters,
  listFollowUps,
  updateFollowUp,
} from '@/lib/api';
import { getPersonRole } from '@/lib/auth';
import {
  BODY_REGION_OPTIONS,
  bodyRegionLabel,
  canManagePerson,
  followUpDateSourceLabel,
  followUpStatusLabel,
  formatDate,
} from '@/lib/format';
import type {
  FollowUp,
  FollowUpDateSource,
  PersonWithGrant,
} from '@/lib/types';
import { cn } from '@/lib/utils';

type FollowUpFilter = 'all' | 'open' | 'completed' | 'cancelled';

export function FollowUpsPage({ person }: { person: PersonWithGrant }) {
  const queryClient = useQueryClient();
  const role = getPersonRole(person);
  const canManage = canManagePerson(role);

  const [filter, setFilter] = useState<FollowUpFilter>('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [completeTarget, setCompleteTarget] = useState<FollowUp | null>(null);
  const [selectedEncounterId, setSelectedEncounterId] = useState<string>('');
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Create form state
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [dateSource, setDateSource] = useState<FollowUpDateSource>('user_set');
  const [bodyRegion, setBodyRegion] = useState('metabolic');
  const [description, setDescription] = useState('');

  const followUpsQuery = useQuery({
    queryKey: ['person', person.id, 'follow-ups'],
    queryFn: ({ signal }) => listFollowUps(person.id, undefined, signal),
  });

  const encountersQuery = useQuery({
    queryKey: ['person', person.id, 'encounters'],
    queryFn: ({ signal }) => listEncounters(person.id, signal),
    enabled: Boolean(completeTarget),
  });

  const items = followUpsQuery.data?.items ?? [];

  const filteredItems = useMemo(() => {
    switch (filter) {
      case 'open':
        return items.filter(
          (i) =>
            i.status === 'pending' ||
            i.status === 'due' ||
            i.status === 'overdue',
        );
      case 'completed':
        return items.filter((i) => i.status === 'completed');
      case 'cancelled':
        return items.filter((i) => i.status === 'cancelled');
      case 'all':
      default:
        return items;
    }
  }, [items, filter]);

  const createMutation = useMutation({
    mutationFn: async () =>
      createFollowUp(
        person.id,
        {
          title: title.trim(),
          due_date: dueDate || null,
          date_source: dateSource,
          body_region: bodyRegion,
          description: description.trim() || undefined,
        },
        createIdempotencyKey(),
      ),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
      setCreateOpen(false);
      setTitle('');
      setDueDate('');
      setDescription('');
      setFeedback({
        tone: 'success',
        text: `已新增复查事项「${created.title}」（来源：${followUpDateSourceLabel(created.date_source)}）。`,
      });
    },
    onError: (err: unknown) => {
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '创建复查事项失败。',
      });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (vars: {
      followUpId: string;
      payload: Parameters<typeof updateFollowUp>[2];
    }) => updateFollowUp(person.id, vars.followUpId, vars.payload),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
      setCompleteTarget(null);
      setSelectedEncounterId('');
      setFeedback({
        tone: 'success',
        text: `已更新复查「${updated.title}」状态为「${followUpStatusLabel(updated.status)}」。`,
      });
    },
    onError: (err: unknown) => {
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '更新复查状态失败。',
      });
    },
  });

  function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    createMutation.mutate();
  }

  function handleCompleteSubmit(e: FormEvent) {
    e.preventDefault();
    if (!completeTarget) return;
    updateMutation.mutate({
      followUpId: completeTarget.id,
      payload: {
        status: 'completed',
        confirmation_status: 'confirmed',
        completed_encounter_id: selectedEncounterId || null,
      },
    });
  }

  return (
    <div className="space-y-4">
      {feedback && <InlineAlert tone={feedback.tone} message={feedback.text} />}

      <Card className="p-4 sm:p-5">
        <SectionHeader
          title="复查与随访管理"
          subtitle="严格区分医生明确意见、本人设置与推测待确认日期；完成复查时可闭环关联新检查/就诊记录。"
          action={
            canManage && (
              <Button
                variant="primary"
                size="md"
                onClick={() => setCreateOpen(true)}
              >
                <Plus className="h-4 w-4" />
                <span>新增复查事项</span>
              </Button>
            )
          }
        />

        {/* Filter Tabs */}
        <div className="mt-4 flex flex-wrap gap-1.5">
          {(
            [
              { id: 'all', label: `全部 (${items.length})` },
              {
                id: 'open',
                label: `待办与到期 (${items.filter((i) => i.status === 'pending' || i.status === 'due' || i.status === 'overdue').length})`,
              },
              {
                id: 'completed',
                label: `已完成 (${items.filter((i) => i.status === 'completed').length})`,
              },
              {
                id: 'cancelled',
                label: `已取消 (${items.filter((i) => i.status === 'cancelled').length})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={cn(
                'rounded-lg border px-3 py-1.5 text-xs font-medium tabular-nums transition-colors',
                filter === tab.id
                  ? 'border-primary/40 bg-accent text-accent-foreground'
                  : 'border-border bg-surface-subtle/50 text-muted-foreground hover:bg-surface-subtle hover:text-foreground',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </Card>

      {/* List */}
      {followUpsQuery.isPending ? (
        <div className="space-y-3">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="h-28 animate-pulse rounded-xl border border-border bg-card"
            />
          ))}
        </div>
      ) : followUpsQuery.isError ? (
        followUpsQuery.error instanceof ApiError &&
        followUpsQuery.error.isNetworkError ? (
          <OfflineBanner
            message="无法连接本地 healthd，未能获取复查事项。"
            onRetry={() => void followUpsQuery.refetch()}
            retrying={followUpsQuery.isFetching}
          />
        ) : (
          <InlineAlert
            tone="error"
            message={
              followUpsQuery.error instanceof ApiError
                ? followUpsQuery.error.message
                : '加载复查事项失败。'
            }
          />
        )
      ) : filteredItems.length === 0 ? (
        <Card className="p-5">
          <EmptyState
            icon={CalendarClock}
            title="当前筛选下暂无复查事项"
            description="您可以点击右上角「新增复查事项」登记医嘱复查或个人复检计划。"
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {filteredItems.map((fu) => {
            const isOpen =
              fu.status === 'pending' ||
              fu.status === 'due' ||
              fu.status === 'overdue';
            return (
              <Card key={fu.id} className="p-4 sm:p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill
                        tone={
                          fu.status === 'overdue'
                            ? 'abnormal'
                            : fu.status === 'due'
                              ? 'warning'
                              : fu.status === 'completed'
                                ? 'teal'
                                : 'no_data'
                        }
                        icon={
                          fu.status === 'overdue'
                            ? AlertCircle
                            : fu.status === 'completed'
                              ? CheckCircle2
                              : fu.status === 'cancelled'
                                ? XCircle
                                : Clock
                        }
                        label={followUpStatusLabel(fu.status)}
                      />

                      <StatusPill
                        tone={
                          fu.date_source === 'doctor_explicit'
                            ? 'teal'
                            : fu.date_source === 'inferred_pending'
                              ? 'warning'
                              : 'neutral'
                        }
                        icon={
                          fu.date_source === 'doctor_explicit'
                            ? Stethoscope
                            : fu.date_source === 'user_set'
                              ? UserRound
                              : Clock
                        }
                        label={followUpDateSourceLabel(fu.date_source)}
                      />

                      {fu.body_region && (
                        <span className="rounded-md border border-border bg-surface-subtle px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                          {bodyRegionLabel(fu.body_region)}
                        </span>
                      )}
                    </div>

                    <h3 className="text-sm font-semibold text-foreground sm:text-[15px]">
                      {fu.title}
                    </h3>

                    {fu.description && (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {fu.description}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
                      <span>计划复查日：{formatDate(fu.due_date)}</span>
                      <span>创建/整理日：{formatDate(fu.recorded_at)}</span>
                      {fu.completed_at && (
                        <span>完成日：{formatDate(fu.completed_at)}</span>
                      )}
                      {fu.completed_encounter_id && (
                        <span className="inline-flex items-center gap-1 text-primary">
                          <Link2 className="h-3 w-3" />
                          <span>已关联复查报告 ({fu.completed_encounter_id})</span>
                        </span>
                      )}
                    </div>
                  </div>

                  {canManage && isOpen && (
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {fu.date_source === 'inferred_pending' &&
                        fu.confirmation_status !== 'confirmed' && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={updateMutation.isPending}
                            onClick={() =>
                              updateMutation.mutate({
                                followUpId: fu.id,
                                payload: {
                                  confirmation_status: 'confirmed',
                                  date_source: 'user_set',
                                },
                              })
                            }
                          >
                            确认推测日期
                          </Button>
                        )}
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          setCompleteTarget(fu);
                          setSelectedEncounterId('');
                        }}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>标记完成并关联新报告</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={updateMutation.isPending}
                        onClick={() =>
                          updateMutation.mutate({
                            followUpId: fu.id,
                            payload: { status: 'cancelled' },
                          })
                        }
                      >
                        取消
                      </Button>
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create Follow-Up Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新增复查事项"
        subtitle={`目标档案：${person.display_name}`}
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <div>
            <FieldLabel htmlFor="fu-title" required>
              复查项目标题
            </FieldLabel>
            <input
              id="fu-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：3 个月后复查糖化血红蛋白与血尿酸"
              className={INPUT_CLASS}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="fu-due">计划复查日期</FieldLabel>
              <input
                id="fu-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className={cn(INPUT_CLASS, 'tabular-nums')}
              />
            </div>
            <div>
              <FieldLabel htmlFor="fu-source" required>
                日期来源属性
              </FieldLabel>
              <select
                id="fu-source"
                value={dateSource}
                onChange={(e) =>
                  setDateSource(e.target.value as FollowUpDateSource)
                }
                className={INPUT_CLASS}
              >
                <option value="doctor_explicit">医生明确意见</option>
                <option value="user_set">本人设置</option>
                <option value="inferred_pending">推测待确认</option>
              </select>
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="fu-region">对应身体分区</FieldLabel>
            <select
              id="fu-region"
              value={bodyRegion}
              onChange={(e) => setBodyRegion(e.target.value)}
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
            <FieldLabel htmlFor="fu-desc">复查注意事项（可选）</FieldLabel>
            <textarea
              id="fu-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="例如：需晨起空腹抽血，携带上次门诊化验单对比"
              className={INPUT_CLASS}
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={createMutation.isPending}
            >
              {createMutation.isPending ? '保存中...' : '保存复查事项'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Complete & Link New Encounter Modal */}
      <Modal
        open={Boolean(completeTarget)}
        onClose={() => setCompleteTarget(null)}
        title="标记完成并关联新报告"
        subtitle={completeTarget?.title}
      >
        <form onSubmit={handleCompleteSubmit} className="space-y-4">
          <InlineAlert
            tone="info"
            message="完成复查时可关联本次新上传或新建的就诊/检查记录，形成「原问题 -> 复查提醒 -> 新结果」闭环。"
          />
          <div>
            <FieldLabel htmlFor="fu-link-enc">
              关联复查后的就诊/检查记录（可选）
            </FieldLabel>
            <select
              id="fu-link-enc"
              value={selectedEncounterId}
              onChange={(e) => setSelectedEncounterId(e.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">暂不关联，仅标记已完成</option>
              {(encountersQuery.data?.items ?? []).map((enc) => (
                <option key={enc.id} value={enc.id}>
                  {formatDate(enc.occurred_at)} · {enc.title}
                </option>
              ))}
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button
              variant="secondary"
              onClick={() => setCompleteTarget(null)}
            >
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={updateMutation.isPending}
            >
              {updateMutation.isPending ? '更新中...' : '确认完成'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
