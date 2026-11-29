import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Download,
  KeyRound,
  Lock,
  Plus,
  Server,
  Shield,
  ShieldOff,
  UserPlus,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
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
  PersonAvatar,
  SectionHeader,
  StatusPill,
} from '@/components/ui';
import {
  ApiError,
  createGrant,
  createIdempotencyKey,
  exportPersonZip,
  fetchMeta,
  listGrants,
  revokeGrant,
} from '@/lib/api';
import { getPersonRole } from '@/lib/auth';
import { canManagePerson, formatDateTime, roleLabel } from '@/lib/format';
import type { GrantRole, GrantScope, PersonWithGrant } from '@/lib/types';
import { cn } from '@/lib/utils';

type DelegableRole = 'caregiver' | 'viewer' | 'agent';

const ROLE_DEFAULT_SCOPES: Record<DelegableRole, GrantScope[]> = {
  caregiver: ['records:read', 'dose:write', 'care:write', 'summary:read'],
  viewer: ['records:read', 'summary:read'],
  agent: ['summary:read'],
};

const ROLE_OPTIONS: readonly {
  value: DelegableRole;
  label: string;
  hint: string;
}[] = [
  { value: 'caregiver', label: '照护者', hint: '可打卡体征，不可删档或转授' },
  { value: 'viewer', label: '受限只读', hint: '限范围与有效期只读查看' },
  { value: 'agent', label: '健康代理', hint: '默认仅读已确认摘要' },
];

const SELECTABLE_SCOPES: { value: GrantScope; label: string; hint: string }[] =
  [
    { value: 'summary:read', label: 'summary:read', hint: '读取已确认摘要' },
    {
      value: 'records:read',
      label: 'records:read',
      hint: '读取结构化记录与时间线',
    },
    { value: 'dose:write', label: 'dose:write', hint: '记录用药打卡与体征' },
    { value: 'care:write', label: 'care:write', hint: '更新日常照护进展' },
    {
      value: 'attachment:raw_read',
      label: 'attachment:raw_read',
      hint: '显式授权：阅读私有原件附件',
    },
    {
      value: 'candidate:write',
      label: 'candidate:write',
      hint: '显式授权：仅写入待核对候选草稿',
    },
  ];

export function GrantsExportPage({ person }: { person: PersonWithGrant }) {
  const queryClient = useQueryClient();
  const myRole = getPersonRole(person);
  const canManage = canManagePerson(myRole);

  const [addGrantOpen, setAddGrantOpen] = useState(false);
  const [granteeUsername, setGranteeUsername] = useState('');
  const [grantRole, setGrantRole] = useState<DelegableRole>('caregiver');
  const [scopes, setScopes] = useState<GrantScope[]>(
    ROLE_DEFAULT_SCOPES.caregiver,
  );
  const [expiresAt, setExpiresAt] = useState('');
  const [notes, setNotes] = useState('');
  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error' | 'warning' | 'info';
    text: string;
  } | null>(null);

  useEffect(() => {
    setAddGrantOpen(false);
    setFeedback(null);
  }, [person.id]);

  const grantsQuery = useQuery({
    queryKey: ['person', person.id, 'grants'],
    queryFn: ({ signal }) => listGrants(person.id, signal),
    enabled: canManage,
  });

  const metaQuery = useQuery({
    queryKey: ['system', 'meta'],
    queryFn: ({ signal }) => fetchMeta(signal),
  });

  const createGrantMutation = useMutation({
    mutationFn: async () =>
      createGrant(
        person.id,
        {
          grantee_username: granteeUsername.trim(),
          role: grantRole as GrantRole,
          scopes,
          expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
          notes: notes.trim() || undefined,
        },
        createIdempotencyKey(),
      ),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({
        queryKey: ['person', person.id, 'grants'],
      });
      setAddGrantOpen(false);
      setGranteeUsername('');
      setExpiresAt('');
      setNotes('');
      setFeedback({
        tone: 'success',
        text: `已向账号「${created.grantee_username ?? created.grantee_account_id}」授予「${roleLabel(created.role)}」权限，即时生效。`,
      });
    },
    onError: (err: unknown) => {
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '新增授权失败。',
      });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (grantId: string) => revokeGrant(person.id, grantId),
    onSuccess: (revoked) => {
      void queryClient.invalidateQueries({
        queryKey: ['person', person.id, 'grants'],
      });
      setFeedback({
        tone: 'warning',
        text: `已即时撤销「${revoked.grantee_username ?? revoked.grantee_account_id}」的授权，对方下一次请求将被服务端直接拒绝（403）。`,
      });
    },
    onError: (err: unknown) => {
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '撤销授权失败。',
      });
    },
  });

  async function handleExportZip() {
    setExporting(true);
    setFeedback(null);
    try {
      const { blob, filename } = await exportPersonZip(
        person.id,
        createIdempotencyKey(),
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      setFeedback({
        tone: 'success',
        text: `已导出「${person.display_name}」专属数据压缩包（${filename}），内含结构化记录、私有原件与 SHA-256 manifest.json，不包含其他任何成员数据。`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '按人导出失败。',
      });
    } finally {
      setExporting(false);
    }
  }

  function handleRoleChange(nextRole: DelegableRole) {
    setGrantRole(nextRole);
    setScopes(ROLE_DEFAULT_SCOPES[nextRole]);
  }

  function toggleScope(scope: GrantScope) {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }

  function handleCreateGrantSubmit(e: FormEvent) {
    e.preventDefault();
    if (!granteeUsername.trim()) return;
    createGrantMutation.mutate();
  }

  return (
    <div className="space-y-5">
      {feedback && <InlineAlert tone={feedback.tone} message={feedback.text} />}

      {/* Grants Management Card */}
      <Card className="p-5 sm:p-6">
        <SectionHeader
          title="档案授权管理（最小权限 Grant）"
          subtitle="成年人档案默认彼此隔离，系统运维账号（system_admin）零隐式访问权；仅所有者或监护人可授权与即时撤权。"
          action={
            canManage && (
              <Button
                variant="primary"
                size="md"
                onClick={() => setAddGrantOpen(true)}
                className="whitespace-nowrap shrink-0"
              >
                <UserPlus className="h-4 w-4 stroke-[1.75]" />
                <span>新增授权</span>
              </Button>
            )
          }
        />

        {!canManage ? (
          <div className="mt-4">
            <InlineAlert
              tone="info"
              title={`当前角色：${roleLabel(myRole)}（权限边界提示）`}
              message="仅档案所有者（owner）或监护人（guardian）可查看授权清单、委托新权限或导出完整档案包。照护者、受限只读与代理角色均不可转授权限或删除档案。"
            />
          </div>
        ) : grantsQuery.isPending ? (
          <div className="mt-4 h-36 animate-pulse rounded-2xl border border-border bg-surface-subtle/60" />
        ) : grantsQuery.isError ? (
          grantsQuery.error instanceof ApiError &&
          grantsQuery.error.isNetworkError ? (
            <OfflineBanner
              className="mt-4"
              message="无法加载授权清单，请确认本地 healthd 已运行。"
              onRetry={() => void grantsQuery.refetch()}
            />
          ) : (
            <InlineAlert
              className="mt-4"
              tone="error"
              message={
                grantsQuery.error instanceof ApiError
                  ? grantsQuery.error.message
                  : '加载授权列表失败。'
              }
            />
          )
        ) : (grantsQuery.data?.items ?? []).length === 0 ? (
          <EmptyState
            className="mt-4"
            icon={KeyRound}
            title="暂无授权记录"
            description="点击「新增授权」可向家庭照护者或受限查看者授予有时效的最小权限。"
          />
        ) : (
          <div className="mt-4 space-y-3">
            {(grantsQuery.data?.items ?? []).map((g) => {
              const isRevoked = Boolean(g.revoked_at);
              const isOwnerOrGuardian =
                g.role === 'owner' || g.role === 'guardian';
              const displayLabel =
                g.grantee_display_name ||
                g.grantee_username ||
                g.grantee_account_id;

              return (
                <div
                  key={g.id}
                  className={cn(
                    'flex flex-col gap-3.5 rounded-2xl border p-4 transition-colors sm:flex-row sm:items-center sm:justify-between',
                    isRevoked
                      ? 'border-border bg-surface-subtle/40 opacity-80'
                      : 'border-border bg-surface-subtle/50',
                  )}
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <PersonAvatar
                      name={displayLabel}
                      personId={g.grantee_account_id}
                      size="md"
                    />

                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-foreground">
                          {g.grantee_username || g.grantee_account_id}
                        </span>
                        {g.grantee_display_name && (
                          <span className="text-xs text-muted-foreground">
                            ({g.grantee_display_name})
                          </span>
                        )}
                        <StatusPill
                          className="shrink-0"
                          tone={
                            isRevoked
                              ? 'no_data'
                              : isOwnerOrGuardian
                                ? 'lavender'
                                : 'sage'
                          }
                          icon={isRevoked ? ShieldOff : Shield}
                          label={
                            isRevoked
                              ? `${roleLabel(g.role)} · 已撤销`
                              : roleLabel(g.role)
                          }
                        />
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {(g.scopes ?? []).map((sc) => (
                          <span
                            key={sc}
                            className="rounded-full border border-border bg-card px-2 py-0.5 font-mono text-[10px] text-muted-foreground"
                          >
                            {sc}
                          </span>
                        ))}
                      </div>

                      <p className="text-[11px] text-muted-foreground tabular-nums">
                        授权时间：{formatDateTime(g.created_at)}
                        {g.expires_at
                          ? ` · 有效期至 ${formatDateTime(g.expires_at)}`
                          : ' · 长期有效'}
                        {g.revoked_at
                          ? ` · 撤销于 ${formatDateTime(g.revoked_at)}`
                          : ''}
                        {g.notes ? ` · ${g.notes}` : ''}
                      </p>
                    </div>
                  </div>

                  {!isRevoked && !isOwnerOrGuardian && (
                    <Button
                      variant="danger"
                      size="sm"
                      className="shrink-0 whitespace-nowrap self-start sm:self-center"
                      disabled={revokeMutation.isPending}
                      onClick={() => revokeMutation.mutate(g.id)}
                    >
                      <ShieldOff className="h-3.5 w-3.5 stroke-[1.6]" />
                      <span>撤销权限</span>
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Per-Person ZIP Export inside a Warm Pastel Ambient Card */}
      <AmbientCard tone="lavender" className="space-y-4">
        <SectionHeader
          title="按人导出完整档案包（ZIP）"
          subtitle="导出包严格限定为当前选中的单一成员，内含结构化 records.json（处方计划与实际执行分表）、私有原件与 SHA-256 manifest.json。"
        />

        <InnerCard className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex items-start gap-3">
            <PersonAvatar
              name={person.display_name}
              personId={person.id}
              size="lg"
            />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground">
                导出目标：「{person.display_name}」
              </p>
              <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                Person ID：{person.id}
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                严禁跨档案混出其他家庭成员数据。导出行为将记入本地不可篡改安全审计日志（audits）。
              </p>
            </div>
          </div>

          <Button
            variant="primary"
            size="lg"
            disabled={!canManage || exporting}
            onClick={handleExportZip}
            className="w-full shrink-0 whitespace-nowrap sm:w-auto"
          >
            <Download className="h-4 w-4 stroke-[1.75]" />
            <span>
              {exporting ? '正在打包导出...' : '按人导出数据压缩包 (ZIP)'}
            </span>
          </Button>
        </InnerCard>
      </AmbientCard>

      {/* Honest Server Capability & Privacy Boundary Summary */}
      {metaQuery.isSuccess && (
        <Card className="p-5 sm:p-6">
          <SectionHeader
            title="本地权威服务边界声明（/v1/meta）"
            subtitle="外部大模型与未就绪外部接口均如实标注，绝不以模拟连通冒充实测能力。"
          />
          <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
            <div className="rounded-2xl border border-border bg-surface-subtle/50 p-4">
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Server className="h-3.5 w-3.5 stroke-[1.6]" />
                <span>权威服务版本</span>
              </div>
              <p className="mt-1.5 font-mono font-semibold text-foreground tabular-nums">
                {metaQuery.data.service} · {metaQuery.data.version}
              </p>
            </div>
            <div className="rounded-2xl border border-border bg-surface-subtle/50 p-4">
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Lock className="h-3.5 w-3.5 stroke-[1.6]" />
                <span>外部模型调用开关</span>
              </div>
              <p className="mt-1.5 font-mono font-semibold text-foreground">
                compute_enabled: {String(metaQuery.data.compute_enabled)} (
                {metaQuery.data.compute_provider})
              </p>
            </div>
            <div className="rounded-2xl border border-border bg-surface-subtle/50 p-4">
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <CheckCircle2 className="h-3.5 w-3.5 stroke-[1.6]" />
                <span>移动端交付形态</span>
              </div>
              <p className="mt-1.5 font-medium text-foreground">
                Android Mobile H5 / PWA（私有直连本地 healthd）
              </p>
            </div>
          </div>
        </Card>
      )}

      {/* Quick Grant Modal */}
      <Modal
        open={addGrantOpen}
        onClose={() => setAddGrantOpen(false)}
        title="新增最小权限授权（Grant）"
        subtitle={`正在授权访问「${person.display_name}」的健康档案`}
      >
        <form onSubmit={handleCreateGrantSubmit} className="space-y-4">
          <div>
            <FieldLabel htmlFor="grant-user" required>
              被授权操作者用户名（Username）
            </FieldLabel>
            <input
              id="grant-user"
              type="text"
              required
              value={granteeUsername}
              onChange={(e) => setGranteeUsername(e.target.value)}
              placeholder="例如：caregiver_demo"
              className={INPUT_CLASS}
            />
          </div>

          {/* 1-Tap Role Pill Selector */}
          <div className="space-y-2">
            <FieldLabel required>授权角色</FieldLabel>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {ROLE_OPTIONS.map((opt) => {
                const active = grantRole === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleRoleChange(opt.value)}
                    className={cn(
                      'rounded-2xl border p-3 text-left transition-all',
                      active
                        ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                        : 'border-border bg-surface-subtle/60 text-foreground hover:bg-muted',
                    )}
                  >
                    <p className="text-xs font-semibold">{opt.label}</p>
                    <p
                      className={cn(
                        'mt-0.5 text-[11px] leading-snug',
                        active
                          ? 'text-primary-foreground/80'
                          : 'text-muted-foreground',
                      )}
                    >
                      {opt.hint}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="grant-exp" hint="留空表示长期有效">
              有效期截止（可选）
            </FieldLabel>
            <input
              id="grant-exp"
              type="datetime-local"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className={cn(INPUT_CLASS, 'tabular-nums')}
            />
          </div>

          {grantRole === 'agent' && (
            <InlineAlert
              tone="warning"
              message="健康代理默认仅授予 summary:read；若需允许其阅读私有原件（attachment:raw_read）或写入待核对候选（candidate:write），必须在下方显式勾选。代理严禁直连数据库或修改正式记录。"
            />
          )}

          <div>
            <FieldLabel>细粒度权限范围（Scopes）</FieldLabel>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {SELECTABLE_SCOPES.map((sc) => (
                <label
                  key={sc.value}
                  className="flex cursor-pointer items-start gap-2.5 rounded-2xl border border-border bg-surface-subtle/50 p-3 text-xs transition-colors hover:bg-surface-subtle"
                >
                  <input
                    type="checkbox"
                    checked={scopes.includes(sc.value)}
                    onChange={() => toggleScope(sc.value)}
                    className="mt-0.5 h-4 w-4 accent-primary"
                  />
                  <span>
                    <span className="block font-mono font-medium text-foreground">
                      {sc.label}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {sc.hint}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="grant-notes">授权备注（可选）</FieldLabel>
            <input
              id="grant-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="例如：协助每日晚餐用药打卡与血压录入"
              className={INPUT_CLASS}
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={() => setAddGrantOpen(false)}>
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={createGrantMutation.isPending}
            >
              <Plus className="h-3.5 w-3.5 stroke-[1.75]" />
              <span>
                {createGrantMutation.isPending ? '授予中...' : '确认授予权限'}
              </span>
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
