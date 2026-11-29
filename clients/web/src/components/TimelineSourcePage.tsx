import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  CalendarClock,
  CheckCircle2,
  Clock,
  Edit3,
  Eye,
  FileText,
  Pill,
  Search,
  Stethoscope,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AmbientCard,
  Button,
  Card,
  EmptyState,
  FieldLabel,
  INPUT_CLASS,
  InlineAlert,
  InnerCard,
  Modal,
  OfflineBanner,
  SectionHeader,
  StatusPill,
  ThreeDateStrip,
} from '@/components/ui';
import { ApiError, getPersonTimeline, updateEncounter } from '@/lib/api';
import { getPersonRole } from '@/lib/auth';
import {
  BODY_REGION_OPTIONS,
  ENCOUNTER_TYPE_OPTIONS,
  attributionRoleLabel,
  bodyRegionLabel,
  canManagePerson,
  confirmationStatusLabel,
  timelineTypeLabel,
  toLocalDatetimeInput,
  toRFC3339FromLocalInput,
} from '@/lib/format';
import type {
  PersonWithGrant,
  SourceViewerTarget,
  TimelineItem,
  TimelineItemType,
} from '@/lib/types';
import { cn } from '@/lib/utils';

const TYPE_FILTERS: { id: 'all' | TimelineItemType; label: string }[] = [
  { id: 'all', label: '全部记录' },
  { id: 'encounter', label: '就诊/资料' },
  { id: 'observation', label: '体征/检验' },
  { id: 'medication_plan', label: '用药计划' },
  { id: 'dose_event', label: '服药打卡' },
  { id: 'follow_up', label: '复查事项' },
];

function iconForTimelineType(type: TimelineItemType) {
  switch (type) {
    case 'encounter':
      return Stethoscope;
    case 'observation':
      return Activity;
    case 'medication_plan':
    case 'dose_event':
      return Pill;
    case 'follow_up':
      return CalendarClock;
    default:
      return FileText;
  }
}

function iconSurfaceForTimelineType(type: TimelineItemType): string {
  switch (type) {
    case 'encounter':
      return 'border-accent-lavender-border bg-accent-lavender-soft text-accent-lavender-fg';
    case 'observation':
      return 'border-accent-coral-border bg-accent-coral-soft text-accent-coral-fg';
    case 'medication_plan':
    case 'dose_event':
      return 'border-accent-blush-border bg-accent-blush-soft text-accent-blush-fg';
    case 'follow_up':
      return 'border-warning-border bg-warning-surface text-warning';
    default:
      return 'border-border bg-surface-subtle text-muted-foreground';
  }
}

export function TimelineSourcePage({
  person,
  onOpenSource,
}: {
  person: PersonWithGrant;
  onOpenSource: (target: SourceViewerTarget) => void;
}) {
  const queryClient = useQueryClient();
  const role = getPersonRole(person);
  const canManage = canManagePerson(role);

  const [typeFilter, setTypeFilter] = useState<'all' | TimelineItemType>('all');
  const [regionFilter, setRegionFilter] = useState<string>('');
  const [keyword, setKeyword] = useState('');
  const [extraItems, setExtraItems] = useState<TimelineItem[]>([]);
  const [loadedCursor, setLoadedCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // Edit encounter modal state (preserves Revisions on server)
  const [editItem, setEditItem] = useState<TimelineItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editType, setEditType] = useState('outpatient');
  const [editRegion, setEditRegion] = useState('metabolic');
  const [editOccurred, setEditOccurred] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editReason, setEditReason] = useState('');
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    setExtraItems([]);
    setLoadedCursor(null);
    setEditItem(null);
    setFeedback(null);
  }, [person.id, typeFilter, regionFilter]);

  const timelineQuery = useQuery({
    queryKey: [
      'person',
      person.id,
      'timeline',
      typeFilter,
      regionFilter,
    ],
    queryFn: ({ signal }) =>
      getPersonTimeline(
        person.id,
        {
          limit: 30,
          body_region: regionFilter || undefined,
          item_types: typeFilter === 'all' ? undefined : typeFilter,
        },
        signal,
      ),
  });

  const allItems = useMemo(() => {
    const first = timelineQuery.data?.items ?? [];
    if (extraItems.length === 0) return first;
    const seen = new Set(first.map((i) => `${i.item_type}:${i.id}`));
    const merged = [...first];
    for (const item of extraItems) {
      const k = `${item.item_type}:${item.id}`;
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(item);
      }
    }
    return merged;
  }, [timelineQuery.data, extraItems]);

  const filteredItems = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return allItems;
    return allItems.filter(
      (item) =>
        item.title.toLowerCase().includes(kw) ||
        (item.summary ?? '').toLowerCase().includes(kw) ||
        (item.attachment_filename ?? '').toLowerCase().includes(kw),
    );
  }, [allItems, keyword]);

  const nextCursor =
    loadedCursor !== null
      ? loadedCursor
      : (timelineQuery.data?.next_cursor ?? null);

  async function handleLoadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await getPersonTimeline(person.id, {
        cursor: nextCursor,
        limit: 30,
        body_region: regionFilter || undefined,
        item_types: typeFilter === 'all' ? undefined : typeFilter,
      });
      setExtraItems((prev) => [...prev, ...page.items]);
      setLoadedCursor(page.next_cursor ?? '');
    } catch {
      setFeedback({ tone: 'error', text: '加载更多时间线记录失败。' });
    } finally {
      setLoadingMore(false);
    }
  }

  const updateEncounterMutation = useMutation({
    mutationFn: async () => {
      if (!editItem) throw new Error('未选择记录');
      return updateEncounter(person.id, editItem.id, {
        title: editTitle.trim(),
        encounter_type: editType,
        body_region: editRegion,
        occurred_at: toRFC3339FromLocalInput(editOccurred),
        summary: editSummary.trim(),
        change_reason: editReason.trim() || '人工补充与修订',
      });
    },
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
      setEditItem(null);
      setFeedback({
        tone: 'success',
        text: `已修订「${updated.title}」（当前版本 v${updated.version}，修订前快照已归档至 Revisions）。`,
      });
    },
    onError: (err: unknown) => {
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '修订记录失败。',
      });
    },
  });

  function openEditModal(item: TimelineItem) {
    setEditItem(item);
    setEditTitle(item.title);
    setEditType('outpatient');
    setEditRegion(item.body_region || 'metabolic');
    setEditOccurred(toLocalDatetimeInput(new Date(item.occurred_at)));
    setEditSummary(item.summary ?? '');
    setEditReason('');
  }

  function handleEditSubmit(e: FormEvent) {
    e.preventDefault();
    if (!editTitle.trim()) return;
    updateEncounterMutation.mutate();
  }

  return (
    <div className="space-y-5">
      {feedback && <InlineAlert tone={feedback.tone} message={feedback.text} />}

      {/* Header & Pill Filter Bar */}
      <Card className="p-5 sm:p-6">
        <SectionHeader
          title="统一健康时间线与原件溯源"
          subtitle="清晰区分事件发生日、检测/采样日与资料整理日；带原件锚点的记录可随时鉴权回看原件。"
          action={
            <span className="inline-flex shrink-0 items-center rounded-full border border-border bg-surface-subtle px-3 py-1 text-xs font-medium text-muted-foreground whitespace-nowrap tabular-nums">
              共 {filteredItems.length} 条记录
            </span>
          }
        />

        {/* Filter Bar */}
        <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap">
            {TYPE_FILTERS.map((f) => {
              const active = typeFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setTypeFilter(f.id)}
                  className={cn(
                    'shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors',
                    active
                      ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                      : 'border-border bg-surface-subtle text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  {f.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <select
              aria-label="按身体部位筛选"
              value={regionFilter}
              onChange={(e) => setRegionFilter(e.target.value)}
              className="h-9 shrink-0 whitespace-nowrap rounded-full border border-input bg-card px-3.5 text-xs font-medium text-foreground transition-colors focus:border-accent-lavender focus:outline-none"
            >
              <option value="">全部身体分区</option>
              {BODY_REGION_OPTIONS.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground stroke-[1.6]" />
              <input
                type="search"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="筛选标题、摘要或文件名"
                className="h-9 w-full rounded-full border border-input bg-card pr-8 pl-8.5 text-xs text-foreground placeholder:text-muted-foreground/70 transition-colors focus:border-accent-lavender focus:outline-none sm:w-56"
              />
              {keyword && (
                <button
                  type="button"
                  onClick={() => setKeyword('')}
                  aria-label="清空搜索关键词"
                  className="absolute top-1/2 right-2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-subtle hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        </div>
      </Card>

      {/* Timeline List */}
      {timelineQuery.isPending ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-32 animate-pulse rounded-[22px] border border-border bg-card"
            />
          ))}
        </div>
      ) : timelineQuery.isError ? (
        timelineQuery.error instanceof ApiError &&
        timelineQuery.error.isNetworkError ? (
          <OfflineBanner
            message="无法加载健康时间线，请检查本地 healthd 连接。"
            onRetry={() => void timelineQuery.refetch()}
            retrying={timelineQuery.isFetching}
          />
        ) : (
          <InlineAlert
            tone="error"
            message={
              timelineQuery.error instanceof ApiError
                ? timelineQuery.error.message
                : '加载时间线失败。'
            }
          />
        )
      ) : filteredItems.length === 0 ? (
        <AmbientCard tone="lavender">
          <InnerCard className="p-2">
            <EmptyState
              className="border-0 bg-transparent"
              icon={FileText}
              title="暂无符合条件的时间线记录"
              description="尝试切换筛选条件，或前往「录入与核对」上传资料、滑动记数值或一键打卡用药。"
            />
          </InnerCard>
        </AmbientCard>
      ) : (
        <div className="space-y-3.5">
          {filteredItems.map((item) => {
            const Icon = iconForTimelineType(item.item_type);
            const hasAttachment = Boolean(item.attachment_id);

            return (
              <Card
                key={`${item.item_type}:${item.id}`}
                className="p-4 transition-shadow hover:shadow-[0_12px_32px_-14px_rgba(28,25,42,0.1)] sm:p-5"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 flex-1 items-start gap-3.5">
                    {/* Soft Pastel Category Icon Badge */}
                    <div
                      className={cn(
                        'hidden h-10 w-10 shrink-0 items-center justify-center rounded-2xl border sm:flex',
                        iconSurfaceForTimelineType(item.item_type),
                      )}
                      aria-hidden="true"
                    >
                      <Icon className="h-4.5 w-4.5 stroke-[1.6]" />
                    </div>

                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusPill
                          className="shrink-0"
                          tone="neutral"
                          icon={Icon}
                          label={timelineTypeLabel(item.item_type)}
                        />
                        {item.body_region && (
                          <span className="shrink-0 rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                            {bodyRegionLabel(item.body_region)}
                          </span>
                        )}
                        {item.attribution_role && (
                          <span className="shrink-0 rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] text-muted-foreground whitespace-nowrap">
                            {attributionRoleLabel(item.attribution_role)}
                          </span>
                        )}
                        <StatusPill
                          className="shrink-0"
                          tone={
                            item.confirmation_status === 'confirmed'
                              ? 'sage'
                              : item.confirmation_status === 'pending_review'
                                ? 'warning'
                                : 'no_data'
                          }
                          icon={
                            item.confirmation_status === 'confirmed'
                              ? CheckCircle2
                              : Clock
                          }
                          label={confirmationStatusLabel(
                            item.confirmation_status,
                          )}
                        />
                      </div>

                      <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">
                        {item.title}
                      </h3>

                      {item.summary && (
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {item.summary}
                        </p>
                      )}

                      <ThreeDateStrip
                        occurredAt={item.occurred_at}
                        sampledAt={item.sampled_at}
                        sampledTz={item.sampled_tz}
                        recordedAt={item.recorded_at}
                      />
                    </div>
                  </div>

                  {/* Right Actions */}
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {hasAttachment && item.attachment_id && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="whitespace-nowrap shrink-0"
                        onClick={() =>
                          onOpenSource({
                            personId: person.id,
                            attachmentId: item.attachment_id!,
                            title: item.title,
                            filename: item.attachment_filename,
                            mimeType: item.attachment_mime_type,
                            sourceRefId: item.source_ref_id,
                            attributionRole: item.attribution_role,
                            pageNumber: item.page_number,
                            occurredAt: item.occurred_at,
                          })
                        }
                      >
                        <Eye className="h-3.5 w-3.5 text-accent-lavender-fg stroke-[1.6]" />
                        <span>查看原件</span>
                      </Button>
                    )}

                    {canManage && item.item_type === 'encounter' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="whitespace-nowrap shrink-0"
                        onClick={() => openEditModal(item)}
                      >
                        <Edit3 className="h-3.5 w-3.5 stroke-[1.6]" />
                        <span>修订</span>
                      </Button>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}

          {nextCursor && (
            <div className="flex justify-center pt-2">
              <Button
                variant="outline"
                size="md"
                onClick={handleLoadMore}
                disabled={loadingMore}
              >
                {loadingMore ? '加载中...' : '加载更多历史记录'}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Edit Encounter Modal (Revision-Preserving) */}
      <Modal
        open={Boolean(editItem)}
        onClose={() => setEditItem(null)}
        title="修订就诊/资料记录（自动保留修订前版本）"
        subtitle="每次修订都会将前版快照写入 revisions 不可变表，绝不覆盖销毁历史。"
      >
        <form onSubmit={handleEditSubmit} className="space-y-4">
          <div>
            <FieldLabel htmlFor="edit-enc-title" required>
              标题
            </FieldLabel>
            <input
              id="edit-enc-title"
              type="text"
              required
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="edit-enc-type">记录类型</FieldLabel>
              <select
                id="edit-enc-type"
                value={editType}
                onChange={(e) => setEditType(e.target.value)}
                className={cn(INPUT_CLASS, 'whitespace-nowrap shrink-0')}
              >
                {ENCOUNTER_TYPE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <FieldLabel htmlFor="edit-enc-region">身体区域</FieldLabel>
              <select
                id="edit-enc-region"
                value={editRegion}
                onChange={(e) => setEditRegion(e.target.value)}
                className={cn(INPUT_CLASS, 'whitespace-nowrap shrink-0')}
              >
                {BODY_REGION_OPTIONS.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="edit-enc-occ" required>
              事件发生日
            </FieldLabel>
            <input
              id="edit-enc-occ"
              type="datetime-local"
              required
              value={editOccurred}
              onChange={(e) => setEditOccurred(e.target.value)}
              className={cn(INPUT_CLASS, 'tabular-nums')}
            />
          </div>

          <div>
            <FieldLabel htmlFor="edit-enc-summary">摘要说明</FieldLabel>
            <textarea
              id="edit-enc-summary"
              rows={3}
              value={editSummary}
              onChange={(e) => setEditSummary(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>

          <div>
            <FieldLabel htmlFor="edit-enc-reason">
              修订原因（记入版本史）
            </FieldLabel>
            <input
              id="edit-enc-reason"
              type="text"
              value={editReason}
              onChange={(e) => setEditReason(e.target.value)}
              placeholder="例如：补充医院复诊医嘱细节"
              className={INPUT_CLASS}
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={() => setEditItem(null)}>
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={updateEncounterMutation.isPending}
            >
              {updateEncounterMutation.isPending
                ? '保存修订...'
                : '保存并归档前版'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
