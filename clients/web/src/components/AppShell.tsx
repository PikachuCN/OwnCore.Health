import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  CalendarClock,
  Check,
  ChevronDown,
  Clock,
  FileText,
  FileUp,
  LayoutGrid,
  LogOut,
  Moon,
  Plus,
  PlusCircle,
  Shield,
  ShieldCheck,
  ShieldOff,
  Sun,
  UserRound,
  WifiOff,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { CaptureVerifyPage } from '@/components/CaptureVerifyPage';
import { FollowUpsPage } from '@/components/FollowUpsPage';
import { GrantsExportPage } from '@/components/GrantsExportPage';
import { OverviewPage, type NavTab } from '@/components/OverviewPage';
import { SourceViewerDrawer } from '@/components/SourceViewerDrawer';
import { TimelineSourcePage } from '@/components/TimelineSourcePage';
import {
  Button,
  Card,
  FieldLabel,
  INPUT_CLASS,
  InlineAlert,
  Modal,
  OfflineBanner,
  StatusPill,
} from '@/components/ui';
import {
  ApiError,
  createIdempotencyKey,
  createPerson,
  fetchHealthz,
  getPersonOverview,
} from '@/lib/api';
import {
  getPersonRole,
  getPersonUpdatedAt,
  useAuth,
} from '@/lib/auth';
import { formatDate, roleLabel } from '@/lib/format';
import { useTheme } from '@/lib/theme';
import type { SourceViewerTarget } from '@/lib/types';
import { cn } from '@/lib/utils';

function getInitialTab(): NavTab {
  if (typeof window !== 'undefined' && window.innerWidth < 768) {
    return 'capture';
  }
  return 'overview';
}

export function AppShell() {
  const queryClient = useQueryClient();
  const {
    account,
    persons,
    personsLoading,
    personsError,
    selectedPersonId,
    selectedPerson,
    selectPerson,
    refreshPersons,
    logout,
  } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [activeTab, setActiveTab] = useState<NavTab>(getInitialTab);
  const [sourceTarget, setSourceTarget] = useState<SourceViewerTarget | null>(
    null,
  );
  const [mobileSwitcherOpen, setMobileSwitcherOpen] = useState(false);
  const [createPersonOpen, setCreatePersonOpen] = useState(false);

  // Create person modal state
  const [newName, setNewName] = useState('');
  const [newRelation, setNewRelation] = useState('本人');
  const [newBirthDate, setNewBirthDate] = useState('');
  const [newSex, setNewSex] = useState<'female' | 'male' | 'other' | 'unknown'>(
    'unknown',
  );
  const [newIsMinor, setNewIsMinor] = useState(false);
  const [createPersonErr, setCreatePersonErr] = useState<string | null>(null);

  // Immediately close source viewer drawer & revoke Blob URL whenever person changes
  useEffect(() => {
    setSourceTarget(null);
  }, [selectedPersonId]);

  const healthzQuery = useQuery({
    queryKey: ['system', 'healthz'],
    queryFn: ({ signal }) => fetchHealthz(signal),
    refetchInterval: 30_000,
  });

  // Lightweight overview subscription for pending review badge & data_updated_at
  const overviewBadgeQuery = useQuery({
    queryKey: ['person', selectedPersonId ?? 'none', 'overview'],
    queryFn: ({ signal }) => getPersonOverview(selectedPersonId!, signal),
    enabled: Boolean(selectedPersonId),
  });

  const pendingImportsCount =
    overviewBadgeQuery.data?.counts.pending_imports ?? 0;
  const liveUpdatedAt =
    overviewBadgeQuery.data?.data_updated_at ??
    getPersonUpdatedAt(selectedPerson);

  const isBackendOnline =
    healthzQuery.isSuccess &&
    healthzQuery.data.status.toLowerCase() === 'ok' &&
    healthzQuery.data.db.toLowerCase() === 'ok';

  const createPersonMutation = useMutation({
    mutationFn: async () =>
      createPerson(
        {
          display_name: newName.trim(),
          relation_label: newRelation.trim() || (newIsMinor ? '子女' : '本人'),
          birth_date: newBirthDate || null,
          biological_sex: newSex,
          is_minor: newIsMinor,
        },
        createIdempotencyKey(),
      ),
    onSuccess: async (created) => {
      setCreatePersonOpen(false);
      setNewName('');
      setNewBirthDate('');
      setNewIsMinor(false);
      setCreatePersonErr(null);
      await refreshPersons();
      selectPerson(created.id);
      void queryClient.invalidateQueries({ queryKey: ['person', created.id] });
    },
    onError: (err: unknown) => {
      setCreatePersonErr(
        err instanceof ApiError ? err.message : '新建健康档案失败。',
      );
    },
  });

  function handleCreatePersonSubmit(e: FormEvent) {
    e.preventDefault();
    if (!newName.trim()) {
      setCreatePersonErr('请输入档案姓名。');
      return;
    }
    createPersonMutation.mutate();
  }

  const desktopNavItems: {
    id: NavTab;
    label: string;
    icon: typeof LayoutGrid;
    badge?: number;
  }[] = [
    { id: 'overview', label: '总览与趋势', icon: LayoutGrid },
    { id: 'timeline', label: '时间线与原件', icon: Clock },
    {
      id: 'capture',
      label: '录入与核对',
      icon: FileUp,
      badge: pendingImportsCount > 0 ? pendingImportsCount : undefined,
    },
    { id: 'followups', label: '复查管理', icon: CalendarClock },
    { id: 'grants', label: '授权与导出', icon: Shield },
  ];

  const mobileTabs: {
    id: NavTab;
    label: string;
    icon: typeof PlusCircle;
    badge?: number;
  }[] = [
    {
      id: 'capture',
      label: '速记',
      icon: PlusCircle,
      badge: pendingImportsCount > 0 ? pendingImportsCount : undefined,
    },
    { id: 'overview', label: '概况', icon: Activity },
    { id: 'timeline', label: '记录', icon: FileText },
    { id: 'followups', label: '复查', icon: CalendarClock },
  ];

  const selectedRole = getPersonRole(selectedPerson);

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {/* Desktop Left Sidebar (248px, >= md) */}
      <aside className="hidden w-[248px] shrink-0 flex-col border-r border-border bg-card md:flex">
        {/* Brand */}
        <div className="flex h-14 items-center gap-2.5 border-b border-border px-4">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <ShieldCheck className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight text-foreground">
              OwnCore.Health
            </p>
            <p className="truncate text-[10px] text-muted-foreground">
              家庭私有健康档案
            </p>
          </div>
        </div>

        {/* Person Switcher */}
        <div className="border-b border-border p-3">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">
              当前切换成员档案
            </span>
            {!account?.is_system_admin && (
              <button
                type="button"
                onClick={() => setCreatePersonOpen(true)}
                className="inline-flex items-center gap-0.5 text-[11px] font-medium text-primary hover:underline"
              >
                <Plus className="h-3 w-3" />
                <span>新建档案</span>
              </button>
            )}
          </div>

          {persons.length > 0 ? (
            <div className="space-y-1">
              {persons.map((p) => {
                const isSelected = p.id === selectedPersonId;
                const r = getPersonRole(p);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => selectPerson(p.id)}
                    className={cn(
                      'flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left transition-colors',
                      isSelected
                        ? 'border-primary/40 bg-accent text-accent-foreground'
                        : 'border-transparent bg-transparent text-foreground hover:bg-surface-subtle',
                    )}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold">
                        {p.display_name}
                      </p>
                      <p className="truncate text-[10px] opacity-80">
                        {p.relation_label ? `${p.relation_label} · ` : ''}
                        {roleLabel(r)}
                      </p>
                    </div>
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 shrink-0 stroke-[2]" />
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="rounded-lg border border-border bg-surface-subtle/50 px-2.5 py-2 text-[11px] text-muted-foreground">
              暂无可访问健康档案
            </p>
          )}
        </div>

        {/* Desktop Nav */}
        <nav aria-label="主导航" className="flex-1 space-y-1 p-3">
          {desktopNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={!selectedPerson}
                onClick={() => setActiveTab(item.id)}
                className={cn(
                  'flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                  active
                    ? 'bg-surface-subtle text-foreground font-semibold'
                    : 'text-muted-foreground hover:bg-surface-subtle/60 hover:text-foreground',
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={cn(
                      'h-4 w-4 stroke-[1.75]',
                      active ? 'text-primary' : 'text-muted-foreground',
                    )}
                    aria-hidden="true"
                  />
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span className="rounded-full bg-warning-surface px-1.5 py-0.5 text-[10px] font-semibold text-warning tabular-nums border border-warning-border">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Operator + Healthd Status */}
        <div className="space-y-2 border-t border-border p-3 text-xs">
          <div className="flex items-center justify-between rounded-lg border border-border bg-surface-subtle/50 px-2.5 py-2">
            <span className="inline-flex items-center gap-2 text-[11px] font-medium">
              <span
                className={cn(
                  'h-2 w-2 rounded-full',
                  isBackendOnline ? 'bg-primary' : 'bg-warning',
                )}
              />
              <span>
                {isBackendOnline ? '本地 healthd 正常' : 'healthd 未连接'}
              </span>
            </span>
          </div>

          <div className="flex items-center justify-between px-1 text-[11px] text-muted-foreground">
            <div className="min-w-0">
              <p className="truncate font-medium text-foreground">
                {account?.display_name}
              </p>
              <p className="truncate font-mono text-[10px]">
                @{account?.username}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              aria-label="退出登录"
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-subtle hover:text-foreground"
              title="退出登录"
            >
              <LogOut className="h-3.5 w-3.5 stroke-[1.75]" />
            </button>
          </div>
        </div>
      </aside>

      {/* Right Main Column (Desktop + Mobile H5) */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Desktop Minimalist Top Context Bar */}
        <header className="sticky top-0 z-20 hidden h-14 items-center justify-between gap-4 border-b border-border bg-card/95 px-6 backdrop-blur md:flex">
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <UserRound className="h-4 w-4 shrink-0 text-primary stroke-[1.75]" />
            {selectedPerson ? (
              <p className="truncate text-foreground tabular-nums">
                <span className="text-muted-foreground">正在查看：</span>
                <strong className="font-semibold">
                  {selectedPerson.display_name}
                </strong>
                <span className="ml-1 text-muted-foreground">
                  ({roleLabel(selectedRole)})
                </span>
                <span className="mx-2 text-border">|</span>
                <span className="text-muted-foreground">
                  资料更新至：{liveUpdatedAt ? formatDate(liveUpdatedAt) : '暂无资料'}
                </span>
              </p>
            ) : (
              <p className="truncate text-muted-foreground">
                当前操作者：{account?.display_name}（无可用健康档案）
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!isBackendOnline && !healthzQuery.isPending && (
              <StatusPill tone="warning" icon={WifiOff} label="未连接本地 healthd" />
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="h-3.5 w-3.5 stroke-[1.75]" />
                  <span>浅色</span>
                </>
              ) : (
                <>
                  <Moon className="h-3.5 w-3.5 stroke-[1.75]" />
                  <span>深色</span>
                </>
              )}
            </button>

            <Button
              variant="ghost"
              size="sm"
              onClick={() => void logout()}
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>退出</span>
            </Button>
          </div>
        </header>

        {/* Mobile H5 Compact Sticky Top Bar (< md) */}
        <header className="safe-pt sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-border bg-card/95 px-3 py-2.5 backdrop-blur md:hidden">
          <button
            type="button"
            onClick={() => setMobileSwitcherOpen(true)}
            className="flex min-h-[38px] min-w-0 items-center gap-1.5 rounded-full border border-border bg-surface-subtle px-3 py-1.5 text-left"
          >
            <UserRound className="h-3.5 w-3.5 shrink-0 text-primary stroke-[1.75]" />
            <span className="truncate text-xs font-semibold text-foreground">
              {selectedPerson
                ? `当前档案：${selectedPerson.display_name}`
                : '无可用档案'}
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              · 切换
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>

          <div className="flex shrink-0 items-center gap-1.5">
            {!isBackendOnline && !healthzQuery.isPending && (
              <span
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-warning-border bg-warning-surface px-2 text-[11px] font-medium text-warning"
                title="未连接本地 healthd"
              >
                <WifiOff className="h-3.5 w-3.5" />
                <span>离线</span>
              </span>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 stroke-[1.75]" />
              ) : (
                <Moon className="h-4 w-4 stroke-[1.75]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void logout()}
              aria-label="退出登录"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground"
            >
              <LogOut className="h-4 w-4 stroke-[1.75]" />
            </button>
          </div>
        </header>

        {/* Main Workspace Content */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-3.5 py-4 pb-24 sm:px-6 sm:py-6 md:pb-8">
          {!isBackendOnline && !healthzQuery.isPending && (
            <OfflineBanner
              className="mb-4"
              title="未连接本地 healthd / 未上传"
              message="本地服务暂不可达，已暂停自动保存。请检查本机或家庭服务器上的 healthd 服务状态。"
              onRetry={() => void healthzQuery.refetch()}
              retrying={healthzQuery.isFetching}
            />
          )}

          {personsLoading ? (
            <div className="space-y-4">
              <div className="h-28 animate-pulse rounded-xl border border-border bg-card" />
              <div className="h-64 animate-pulse rounded-xl border border-border bg-card" />
            </div>
          ) : personsError ? (
            <InlineAlert
              tone="error"
              title="无法获取可访问健康档案列表"
              message={personsError.message}
            />
          ) : !selectedPerson ? (
            /* Zero-access state (e.g., ops_admin or ungranted caregiver_demo) */
            <Card className="mx-auto mt-6 max-w-xl p-6 sm:p-8">
              <div className="flex flex-col items-start gap-4">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-nodata-border bg-nodata-bg text-nodata-fg">
                  <ShieldOff className="h-5 w-5 stroke-[1.75]" />
                </div>

                {account?.is_system_admin ? (
                  <div className="space-y-2">
                    <StatusPill
                      tone="neutral"
                      icon={Shield}
                      label="系统运维边界（system_admin）"
                    />
                    <h1 className="text-lg font-semibold tracking-tight text-foreground">
                      系统运维账号对成年人健康档案无隐式访问权限
                    </h1>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      当前登录账号 <code className="rounded bg-surface-subtle px-1 py-0.5 font-mono">{account.username}</code> 为系统运维账号（<code className="font-mono">is_system_admin = true</code>），仅用于服务部署、备份演练与账号生命周期管理。依据最小权限与上线暂停红线，该账号在未获显式 <code className="font-mono">Grant</code> 授权前无法读取、搜索或下载任何成员的病历记录与私有原件（可访问档案数为 0）。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <h1 className="text-lg font-semibold tracking-tight text-foreground">
                      当前账号暂无已授权的健康档案
                    </h1>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      操作者账号（Account）与健康档案（Person）相互隔离。您可以新建属于本人或未成年子女的健康档案，或请档案所有者在「授权与导出」中向您的用户名 <code className="rounded bg-surface-subtle px-1 py-0.5 font-mono">{account?.username}</code> 授予照护或只读权限。
                    </p>
                    <div className="pt-2">
                      <Button
                        variant="primary"
                        onClick={() => setCreatePersonOpen(true)}
                      >
                        <Plus className="h-4 w-4" />
                        <span>新建健康档案</span>
                      </Button>
                    </div>
                  </div>
                )}

                <div className="flex w-full items-center justify-between border-t border-border pt-4">
                  <span className="text-[11px] text-muted-foreground">
                    本地服务状态：{isBackendOnline ? '已连接 healthd' : '未连接'}
                  </span>
                  <Button variant="outline" size="sm" onClick={() => void logout()}>
                    <LogOut className="h-3.5 w-3.5" />
                    <span>切换账号登录</span>
                  </Button>
                </div>
              </div>
            </Card>
          ) : (
            <>
              {activeTab === 'overview' && (
                <OverviewPage
                  person={selectedPerson}
                  onNavigate={setActiveTab}
                />
              )}
              {activeTab === 'capture' && (
                <CaptureVerifyPage
                  person={selectedPerson}
                  onOpenSource={setSourceTarget}
                />
              )}
              {activeTab === 'timeline' && (
                <TimelineSourcePage
                  person={selectedPerson}
                  onOpenSource={setSourceTarget}
                />
              )}
              {activeTab === 'followups' && (
                <FollowUpsPage person={selectedPerson} />
              )}
              {activeTab === 'grants' && (
                <GrantsExportPage person={selectedPerson} />
              )}
            </>
          )}
        </main>

        {/* Mobile H5 Fixed Bottom 4-Tab Bar (< md) */}
        {selectedPerson && (
          <nav
            aria-label="移动端底部导航"
            className="safe-pb fixed right-0 bottom-0 left-0 z-30 grid grid-cols-4 border-t border-border bg-card/95 backdrop-blur md:hidden"
          >
            {mobileTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'relative flex min-h-[54px] flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium transition-colors',
                    isActive
                      ? 'text-primary font-semibold'
                      : 'text-muted-foreground',
                  )}
                >
                  <span className="relative">
                    <Icon className="h-5 w-5 stroke-[1.75]" aria-hidden="true" />
                    {tab.badge !== undefined && (
                      <span className="absolute -top-1 -right-2.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-warning px-1 text-[9px] font-bold text-warning-foreground tabular-nums">
                        {tab.badge}
                      </span>
                    )}
                  </span>
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>

      {/* Mobile Person Switcher & Account Sheet */}
      <Modal
        open={mobileSwitcherOpen}
        onClose={() => setMobileSwitcherOpen(false)}
        title="切换成员档案与权限设置"
        subtitle={`当前登录：${account?.display_name} (@${account?.username})`}
      >
        <div className="space-y-3">
          {persons.length > 0 ? (
            <div className="space-y-2">
              {persons.map((p) => {
                const isSelected = p.id === selectedPersonId;
                const r = getPersonRole(p);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      selectPerson(p.id);
                      setMobileSwitcherOpen(false);
                    }}
                    className={cn(
                      'flex min-h-[52px] w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-left',
                      isSelected
                        ? 'border-primary bg-accent text-accent-foreground'
                        : 'border-border bg-surface-subtle/50 text-foreground',
                    )}
                  >
                    <div>
                      <p className="text-sm font-semibold">{p.display_name}</p>
                      <p className="text-xs opacity-80">
                        {p.relation_label ? `${p.relation_label} · ` : ''}
                        {roleLabel(r)}
                      </p>
                    </div>
                    {isSelected && <Check className="h-4 w-4 stroke-[2]" />}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              当前账号无可访问健康档案。
            </p>
          )}

          <div className="grid grid-cols-1 gap-2 border-t border-border pt-3">
            {selectedPerson && (
              <Button
                variant="outline"
                size="lg"
                onClick={() => {
                  setActiveTab('grants');
                  setMobileSwitcherOpen(false);
                }}
                className="w-full justify-start"
              >
                <Shield className="h-4 w-4 text-primary" />
                <span>授权管理与按人导出 (ZIP)</span>
              </Button>
            )}

            {!account?.is_system_admin && (
              <Button
                variant="secondary"
                size="lg"
                onClick={() => {
                  setMobileSwitcherOpen(false);
                  setCreatePersonOpen(true);
                }}
                className="w-full justify-start"
              >
                <Plus className="h-4 w-4" />
                <span>新建家庭成员档案</span>
              </Button>
            )}
          </div>
        </div>
      </Modal>

      {/* Create Person Modal */}
      <Modal
        open={createPersonOpen}
        onClose={() => setCreatePersonOpen(false)}
        title="新建健康档案（Person）"
        subtitle="成年本人档案自动授予所有者（owner）；未成年受监护人档案自动授予监护人（guardian）。"
      >
        <form onSubmit={handleCreatePersonSubmit} className="space-y-4">
          {createPersonErr && (
            <InlineAlert tone="error" message={createPersonErr} />
          )}

          <div>
            <FieldLabel htmlFor="cp-name" required>
              档案姓名
            </FieldLabel>
            <input
              id="cp-name"
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="例如：林明远"
              className={INPUT_CLASS}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="cp-relation">家庭关系备注</FieldLabel>
              <input
                id="cp-relation"
                type="text"
                value={newRelation}
                onChange={(e) => setNewRelation(e.target.value)}
                placeholder="本人 / 子女 / 父母"
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <FieldLabel htmlFor="cp-sex">生理性别</FieldLabel>
              <select
                id="cp-sex"
                value={newSex}
                onChange={(e) =>
                  setNewSex(
                    e.target.value as 'female' | 'male' | 'other' | 'unknown',
                  )
                }
                className={INPUT_CLASS}
              >
                <option value="unknown">暂不填写</option>
                <option value="female">女</option>
                <option value="male">男</option>
                <option value="other">其他</option>
              </select>
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="cp-birth">出生日期（可选）</FieldLabel>
            <input
              id="cp-birth"
              type="date"
              value={newBirthDate}
              onChange={(e) => setNewBirthDate(e.target.value)}
              className={cn(INPUT_CLASS, 'tabular-nums')}
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={newIsMinor}
              onChange={(e) => setNewIsMinor(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            <span>未成年受监护人档案（将授予 guardian 角色）</span>
          </label>

          <div className="flex justify-end gap-2 pt-1">
            <Button
              variant="secondary"
              onClick={() => setCreatePersonOpen(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={createPersonMutation.isPending}
            >
              {createPersonMutation.isPending ? '创建中...' : '创建健康档案'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Authenticated Source Viewer Slide-Over Drawer */}
      <SourceViewerDrawer
        target={sourceTarget}
        onClose={() => setSourceTarget(null)}
      />
    </div>
  );
}
