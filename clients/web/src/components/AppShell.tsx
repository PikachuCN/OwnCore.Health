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
  Search,
  Shield,
  ShieldOff,
  Sun,
  WifiOff,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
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
  PersonAvatar,
  StatusPill,
} from '@/components/ui';
import {
  ApiError,
  createIdempotencyKey,
  createPerson,
  fetchHealthz,
  getPersonOverview,
} from '@/lib/api';
import { getPersonRole, getPersonUpdatedAt, useAuth } from '@/lib/auth';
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

function getDesktopHeading(tab: NavTab, personName: string): string {
  switch (tab) {
    case 'overview':
      return `${personName}的健康概览`;
    case 'timeline':
      return `${personName}的时间线与原件`;
    case 'capture':
      return `快捷录入与核对`;
    case 'followups':
      return `复查与随访安排`;
    case 'grants':
      return `授权与按人导出`;
  }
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
  const [desktopSwitcherOpen, setDesktopSwitcherOpen] = useState(false);
  const [mobileSwitcherOpen, setMobileSwitcherOpen] = useState(false);
  const [createPersonOpen, setCreatePersonOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement | null>(null);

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

  // Close desktop person switcher dropdown on outside click or Escape
  useEffect(() => {
    if (!desktopSwitcherOpen) return;
    const handlePointer = (e: MouseEvent) => {
      if (
        switcherRef.current &&
        !switcherRef.current.contains(e.target as Node)
      ) {
        setDesktopSwitcherOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDesktopSwitcherOpen(false);
    };
    document.addEventListener('mousedown', handlePointer);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      window.removeEventListener('keydown', handleKey);
    };
  }, [desktopSwitcherOpen]);

  const healthzQuery = useQuery({
    queryKey: ['system', 'healthz'],
    queryFn: ({ signal }) => fetchHealthz(signal),
    refetchInterval: 30_000,
  });

  // Lightweight overview subscription for live counts & data_updated_at
  const overviewBadgeQuery = useQuery({
    queryKey: ['person', selectedPersonId ?? 'none', 'overview'],
    queryFn: ({ signal }) => getPersonOverview(selectedPersonId!, signal),
    enabled: Boolean(selectedPersonId),
  });

  const pendingImportsCount =
    overviewBadgeQuery.data?.counts.pending_imports ?? 0;
  const dueFollowUpsCount =
    (overviewBadgeQuery.data?.counts.due_follow_ups ?? 0) +
    (overviewBadgeQuery.data?.counts.overdue_follow_ups ?? 0);
  const activeMedsCount =
    overviewBadgeQuery.data?.counts.active_medications ?? 0;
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
    count?: number;
    countTone?: 'warning' | 'muted';
    countTitle?: string;
  }[] = [
    {
      id: 'overview',
      label: '总览与趋势',
      icon: LayoutGrid,
      count: activeMedsCount > 0 ? activeMedsCount : undefined,
      countTone: 'muted',
      countTitle: '在用药物数',
    },
    { id: 'timeline', label: '时间线与原件', icon: Clock },
    {
      id: 'capture',
      label: '录入与核对',
      icon: FileUp,
      count: pendingImportsCount > 0 ? pendingImportsCount : undefined,
      countTone: 'warning',
      countTitle: '待核对导入数',
    },
    {
      id: 'followups',
      label: '复查管理',
      icon: CalendarClock,
      count: dueFollowUpsCount > 0 ? dueFollowUpsCount : undefined,
      countTone: dueFollowUpsCount > 0 ? 'warning' : 'muted',
      countTitle: '到期或逾期复查数',
    },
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
    {
      id: 'followups',
      label: '复查',
      icon: CalendarClock,
      badge: dueFollowUpsCount > 0 ? dueFollowUpsCount : undefined,
    },
  ];

  const selectedRole = getPersonRole(selectedPerson);
  const siblingPersons = persons.filter((p) => p.id !== selectedPersonId);

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {/* Desktop Warm-Mist Left Sidebar (w-60, >= md) */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:flex">
        {/* Minimalist Brand Mark */}
        <div className="flex items-center gap-2.5 px-4 pt-5 pb-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-[0_6px_16px_-8px_rgba(35,30,48,0.45)]">
            <svg
              viewBox="0 0 24 24"
              className="h-4 w-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="3.5" y="3.5" width="17" height="17" rx="5.5" />
              <path d="M12 8v8M8 12h8" />
            </svg>
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-[-0.015em] text-foreground">
              OwnCore.Health
            </p>
            <p className="truncate text-[10px] text-muted-foreground">
              私有家庭健康档案
            </p>
          </div>
        </div>

        {/* Warm Floating Person Selector Card */}
        <div ref={switcherRef} className="relative px-3.5 py-2">
          {selectedPerson ? (
            <button
              type="button"
              onClick={() => setDesktopSwitcherOpen((v) => !v)}
              aria-expanded={desktopSwitcherOpen}
              aria-haspopup="listbox"
              className="flex w-full items-center justify-between gap-2 rounded-2xl border border-border bg-card/95 p-2.5 text-left shadow-[0_4px_16px_-8px_rgba(28,25,42,0.08)] transition-all hover:border-accent-lavender-border"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <PersonAvatar
                  name={selectedPerson.display_name}
                  personId={selectedPerson.id}
                  size="sm"
                />
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-foreground">
                    {selectedPerson.display_name}
                  </p>
                  <p className="truncate text-[10px] text-muted-foreground">
                    {selectedPerson.relation_label
                      ? `${selectedPerson.relation_label} · `
                      : ''}
                    {roleLabel(selectedRole)}
                  </p>
                </div>
              </div>
              <ChevronDown
                className={cn(
                  'h-3.5 w-3.5 shrink-0 text-muted-foreground stroke-[1.6] transition-transform',
                  desktopSwitcherOpen && 'rotate-180',
                )}
              />
            </button>
          ) : (
            <div className="rounded-2xl border border-border bg-card/70 px-3 py-2.5 text-[11px] text-muted-foreground">
              暂无可访问健康档案
            </div>
          )}

          {desktopSwitcherOpen && persons.length > 0 && (
            <div
              role="listbox"
              aria-label="切换成员健康档案"
              className="surface-card absolute right-3.5 left-3.5 z-30 mt-1.5 space-y-1 rounded-2xl border border-border bg-popover p-2"
            >
              {persons.map((p) => {
                const isSelected = p.id === selectedPersonId;
                const r = getPersonRole(p);
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      selectPerson(p.id);
                      setDesktopSwitcherOpen(false);
                    }}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors',
                      isSelected
                        ? 'bg-accent-lavender-soft/80 text-accent-lavender-fg'
                        : 'text-foreground hover:bg-surface-subtle',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <PersonAvatar
                        name={p.display_name}
                        personId={p.id}
                        size="xs"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold">
                          {p.display_name}
                        </p>
                        <p className="truncate text-[10px] text-muted-foreground">
                          {p.relation_label ? `${p.relation_label} · ` : ''}
                          {roleLabel(r)}
                        </p>
                      </div>
                    </div>
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 shrink-0 stroke-[2]" />
                    )}
                  </button>
                );
              })}

              {!account?.is_system_admin && (
                <div className="border-t border-border pt-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setDesktopSwitcherOpen(false);
                      setCreatePersonOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground"
                  >
                    <Plus className="h-3.5 w-3.5 stroke-[1.75]" />
                    <span>新建家庭成员档案</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Subtle Search / Quick-Jump Pill */}
        <div className="px-3.5 pt-1 pb-2">
          <button
            type="button"
            disabled={!selectedPerson}
            onClick={() => setActiveTab('capture')}
            className="flex w-full items-center gap-2 rounded-full border border-border bg-card/75 px-3 py-2 text-xs text-muted-foreground transition-all hover:border-accent-lavender-border hover:bg-card hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Search className="h-3.5 w-3.5 shrink-0 stroke-[1.5]" />
            <span className="truncate">快速记录 / 找药品</span>
          </button>
        </div>

        {/* Desktop Navigation — Floating Pure-White Active Pill */}
        <nav aria-label="主导航" className="flex-1 space-y-1 overflow-y-auto px-3.5 py-2">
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
                  'flex w-full items-center justify-between rounded-full px-3.5 py-2.5 text-xs transition-all disabled:cursor-not-allowed disabled:opacity-45',
                  active
                    ? 'border border-border/80 bg-card font-semibold text-foreground shadow-[0_3px_12px_-4px_rgba(28,25,42,0.12)] dark:shadow-[0_3px_12px_-4px_rgba(0,0,0,0.45)]'
                    : 'border border-transparent font-medium text-muted-foreground hover:bg-card/60 hover:text-foreground',
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={cn(
                      'h-4 w-4 shrink-0 stroke-[1.5]',
                      active ? 'text-foreground' : 'text-muted-foreground',
                    )}
                    aria-hidden="true"
                  />
                  <span>{item.label}</span>
                </span>
                {item.count !== undefined && (
                  <span
                    title={item.countTitle}
                    className={cn(
                      'rounded-full px-1.5 py-0.5 text-[11px] leading-none font-normal tabular-nums',
                      item.countTone === 'warning'
                        ? 'bg-warning-surface text-warning font-medium'
                        : 'text-muted-foreground',
                    )}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Quiet Bottom Bar (healthd dot, Light/Dark toggle, Logout) */}
        <div className="space-y-2.5 border-t border-sidebar-border px-3.5 py-3">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="inline-flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
              <span
                className={cn(
                  'h-2 w-2 shrink-0 rounded-full',
                  isBackendOnline ? 'bg-accent-sage' : 'bg-warning',
                )}
              />
              <span className="truncate">
                {isBackendOnline ? '本地 healthd 在线' : 'healthd 未连接'}
              </span>
            </span>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                className="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
              >
                {theme === 'dark' ? (
                  <Sun className="h-3.5 w-3.5 stroke-[1.6]" />
                ) : (
                  <Moon className="h-3.5 w-3.5 stroke-[1.6]" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                aria-label="退出登录"
                title="退出登录"
                className="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
              >
                <LogOut className="h-3.5 w-3.5 stroke-[1.6]" />
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl bg-card/60 px-2.5 py-1.5 text-[11px]">
            <span className="truncate font-medium text-foreground">
              {account?.display_name}
            </span>
            <span className="truncate font-mono text-[10px] text-muted-foreground">
              @{account?.username}
            </span>
          </div>
        </div>
      </aside>

      {/* Right Main Column (Desktop + Mobile H5) */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Desktop Editorial Top Canvas Header (>= md) */}
        <header className="hidden items-center justify-between gap-4 px-6 pt-6 pb-2 md:flex lg:px-8">
          <div className="min-w-0">
            {selectedPerson ? (
              <>
                <h1 className="truncate text-[22px] font-semibold tracking-[-0.025em] text-foreground lg:text-[26px]">
                  {getDesktopHeading(activeTab, selectedPerson.display_name)}
                </h1>
                <p className="mt-0.5 truncate text-xs text-muted-foreground tabular-nums">
                  正在查看：{selectedPerson.display_name}（{roleLabel(selectedRole)}）
                  <span className="mx-1.5">·</span>
                  资料更新至 {liveUpdatedAt ? formatDate(liveUpdatedAt) : '暂无资料'}
                </p>
              </>
            ) : (
              <>
                <h1 className="truncate text-[22px] font-semibold tracking-[-0.025em] text-foreground">
                  健康档案工作台
                </h1>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  当前操作者：{account?.display_name}（暂无可访问健康档案）
                </p>
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-3">
            {!isBackendOnline && !healthzQuery.isPending && (
              <StatusPill tone="warning" icon={WifiOff} label="未连接本地 healthd" />
            )}

            {/* Halden-style Overlapping Pastel PersonAvatar Circles + Add Person "+" */}
            {persons.length > 0 && (
              <div
                className="flex items-center"
                aria-label="家庭成员快速切换"
              >
                <div className="flex items-center -space-x-2">
                  {persons.slice(0, 5).map((p) => {
                    const isSelected = p.id === selectedPersonId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => selectPerson(p.id)}
                        title={`切换至 ${p.display_name}（${roleLabel(getPersonRole(p))}）`}
                        aria-label={`切换至 ${p.display_name}`}
                        aria-pressed={isSelected}
                        className={cn(
                          'relative rounded-full ring-2 ring-background transition-transform hover:z-20 hover:scale-105',
                          isSelected && 'z-10 ring-primary/70',
                        )}
                      >
                        <PersonAvatar
                          name={p.display_name}
                          personId={p.id}
                          size="md"
                        />
                      </button>
                    );
                  })}
                </div>

                {!account?.is_system_admin && (
                  <button
                    type="button"
                    onClick={() => setCreatePersonOpen(true)}
                    title="新建家庭成员档案"
                    aria-label="新建家庭成员档案"
                    className="ml-1.5 flex h-9 w-9 items-center justify-center rounded-full border border-dashed border-border bg-card text-muted-foreground transition-colors hover:border-accent-lavender hover:text-foreground"
                  >
                    <Plus className="h-4 w-4 stroke-[1.6]" />
                  </button>
                )}
              </div>
            )}

            {selectedPerson && (
              <Button
                variant="outline"
                size="md"
                onClick={() => setActiveTab('capture')}
              >
                <Plus className="h-3.5 w-3.5 stroke-[1.75]" />
                <span>快速记录</span>
              </Button>
            )}
          </div>
        </header>

        {/* Mobile H5 Compact Frosted Top Bar (< md) */}
        <header className="safe-pt sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-border/80 bg-card/88 px-3 py-2 backdrop-blur-md md:hidden">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMobileSwitcherOpen(true)}
              className="flex min-h-[38px] min-w-0 items-center gap-1.5 rounded-full border border-border bg-surface-subtle/90 py-1 pr-2.5 pl-1 text-left"
            >
              {selectedPerson ? (
                <PersonAvatar
                  name={selectedPerson.display_name}
                  personId={selectedPerson.id}
                  size="xs"
                />
              ) : (
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-nodata-bg text-[10px] font-semibold text-nodata-fg">
                  无
                </span>
              )}
              <span className="truncate text-xs font-semibold text-foreground">
                {selectedPerson
                  ? `${selectedPerson.display_name} · ${selectedPerson.relation_label || roleLabel(selectedRole)}`
                  : '无可用档案'}
              </span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground stroke-[1.6]" />
            </button>

            {/* Quick-switch sibling pastel avatars on mobile */}
            {siblingPersons.length > 0 && (
              <div className="flex shrink-0 items-center -space-x-1.5">
                {siblingPersons.slice(0, 2).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => selectPerson(p.id)}
                    title={`切换至 ${p.display_name}`}
                    aria-label={`快速切换至 ${p.display_name}`}
                    className="rounded-full ring-2 ring-card transition-transform active:scale-95"
                  >
                    <PersonAvatar
                      name={p.display_name}
                      personId={p.id}
                      size="xs"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {!isBackendOnline && !healthzQuery.isPending && (
              <span
                className="inline-flex h-8 items-center gap-1 rounded-full border border-warning-border bg-warning-surface px-2 text-[11px] font-medium text-warning"
                title="未连接本地 healthd"
              >
                <WifiOff className="h-3.5 w-3.5 stroke-[1.6]" />
                <span>离线</span>
              </span>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-card text-muted-foreground"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 stroke-[1.6]" />
              ) : (
                <Moon className="h-4 w-4 stroke-[1.6]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void logout()}
              aria-label="退出登录"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-card text-muted-foreground"
            >
              <LogOut className="h-4 w-4 stroke-[1.6]" />
            </button>
          </div>
        </header>

        {/* Main Workspace Content */}
        <main className="mx-auto w-full max-w-[1280px] flex-1 px-3.5 pt-3.5 pb-24 sm:px-6 md:px-6 md:pt-4 md:pb-10 lg:px-8">
          {/* Quiet mobile context strip confirming person, role, and data update date */}
          {selectedPerson && (
            <div className="mb-3 flex items-center justify-between gap-2 px-0.5 text-[11px] text-muted-foreground tabular-nums md:hidden">
              <span className="truncate">
                正在查看：{selectedPerson.display_name}（{roleLabel(selectedRole)}）
              </span>
              <span className="shrink-0">
                更新至 {liveUpdatedAt ? formatDate(liveUpdatedAt) : '暂无资料'}
              </span>
            </div>
          )}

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
              <div className="h-36 animate-pulse rounded-[22px] border border-border bg-card" />
              <div className="h-64 animate-pulse rounded-[22px] border border-border bg-card" />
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
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-nodata-border bg-nodata-bg text-nodata-fg">
                  <ShieldOff className="h-5 w-5 stroke-[1.6]" />
                </div>

                {account?.is_system_admin ? (
                  <div className="space-y-2.5">
                    <StatusPill
                      tone="neutral"
                      icon={Shield}
                      label="系统运维边界（system_admin）"
                    />
                    <h1 className="text-lg font-semibold tracking-[-0.02em] text-foreground">
                      系统运维账号对成年人健康档案无隐式访问权限
                    </h1>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      当前登录账号{' '}
                      <code className="rounded-md bg-surface-subtle px-1.5 py-0.5 font-mono text-foreground">
                        {account.username}
                      </code>{' '}
                      为系统运维账号（
                      <code className="font-mono">is_system_admin = true</code>
                      ），仅用于服务部署、备份演练与账号生命周期管理。依据最小权限与上线暂停红线，该账号在未获显式{' '}
                      <code className="font-mono">Grant</code>{' '}
                      授权前无法读取、搜索或下载任何成员的病历记录与私有原件（可访问档案数为 0）。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <h1 className="text-lg font-semibold tracking-[-0.02em] text-foreground">
                      当前账号暂无已授权的健康档案
                    </h1>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      操作者账号（Account）与健康档案（Person）相互隔离。您可以新建属于本人或未成年子女的健康档案，或请档案所有者在「授权与导出」中向您的用户名{' '}
                      <code className="rounded-md bg-surface-subtle px-1.5 py-0.5 font-mono text-foreground">
                        {account?.username}
                      </code>{' '}
                      授予照护或只读权限。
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
                  <span className="inline-flex items-center gap-2 text-[11px] text-muted-foreground">
                    <span
                      className={cn(
                        'h-2 w-2 rounded-full',
                        isBackendOnline ? 'bg-accent-sage' : 'bg-warning',
                      )}
                    />
                    <span>
                      本地服务状态：{isBackendOnline ? '已连接 healthd' : '未连接'}
                    </span>
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void logout()}
                  >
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
                <FollowUpsPage
                  person={selectedPerson}
                  onOpenSource={setSourceTarget}
                />
              )}
              {activeTab === 'grants' && (
                <GrantsExportPage person={selectedPerson} />
              )}
            </>
          )}
        </main>

        {/* Mobile H5 Frosted Bottom 4-Tab Dock (< md) */}
        {selectedPerson && (
          <nav
            aria-label="移动端底部导航"
            className="safe-pb fixed right-0 bottom-0 left-0 z-30 grid grid-cols-4 border-t border-border/85 bg-card/92 px-1.5 pt-1 backdrop-blur-md md:hidden"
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
                    'relative flex min-h-[52px] flex-col items-center justify-center gap-1 py-1 text-[11px] transition-colors',
                    isActive
                      ? 'font-semibold text-foreground'
                      : 'font-medium text-muted-foreground',
                  )}
                >
                  <span
                    className={cn(
                      'relative flex h-7 min-w-[44px] items-center justify-center rounded-full transition-all',
                      isActive
                        ? 'bg-primary text-primary-foreground shadow-[0_4px_12px_-6px_rgba(35,30,48,0.5)]'
                        : 'bg-transparent text-muted-foreground',
                    )}
                  >
                    <Icon className="h-4.5 w-4.5 stroke-[1.65]" aria-hidden="true" />
                    {tab.badge !== undefined && (
                      <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-accent-coral px-1 text-[9px] font-semibold text-white tabular-nums">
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
        <div className="space-y-3.5">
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
                      'flex min-h-[54px] w-full items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-left transition-colors',
                      isSelected
                        ? 'border-accent-lavender bg-accent-lavender-soft/75 text-foreground'
                        : 'border-border bg-surface-subtle/50 text-foreground',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <PersonAvatar
                        name={p.display_name}
                        personId={p.id}
                        size="md"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">
                          {p.display_name}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {p.relation_label ? `${p.relation_label} · ` : ''}
                          {roleLabel(r)}
                        </p>
                      </div>
                    </div>
                    {isSelected && (
                      <Check className="h-4 w-4 shrink-0 text-accent-lavender-fg stroke-[2]" />
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              当前账号无可访问健康档案。
            </p>
          )}

          <div className="grid grid-cols-1 gap-2 border-t border-border pt-3.5">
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
                <Shield className="h-4 w-4 text-accent-lavender-fg stroke-[1.6]" />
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
                <Plus className="h-4 w-4 stroke-[1.75]" />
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
        personId={selectedPersonId ?? undefined}
        target={sourceTarget}
        onClose={() => setSourceTarget(null)}
      />
    </div>
  );
}
