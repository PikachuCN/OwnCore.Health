import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  CalendarClock,
  Check,
  ChevronDown,
  Clock,
  FileText,
  FileUp,
  LogOut,
  Moon,
  Plus,
  PlusCircle,
  Shield,
  ShieldOff,
  Sun,
  WifiOff,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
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
import type { PersonWithGrant, SourceViewerTarget } from '@/lib/types';
import { cn } from '@/lib/utils';

function getInitialTab(): NavTab {
  if (typeof window !== 'undefined' && window.innerWidth < 768) {
    return 'capture';
  }
  return 'overview';
}

function getTabLabel(tab: NavTab): string {
  switch (tab) {
    case 'overview':
      return '身体关注总览';
    case 'capture':
      return '快捷记录与核对';
    case 'timeline':
      return '时间线与原件';
    case 'followups':
      return '复查与随访安排';
    case 'grants':
      return '授权与按人导出';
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
  const [desktopOverflowOpen, setDesktopOverflowOpen] = useState(false);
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

  // Close overflow member popover on outside click or Escape
  useEffect(() => {
    if (!desktopOverflowOpen) return;
    const handlePointer = (e: MouseEvent) => {
      if (
        switcherRef.current &&
        !switcherRef.current.contains(e.target as Node)
      ) {
        setDesktopOverflowOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDesktopOverflowOpen(false);
    };
    document.addEventListener('mousedown', handlePointer);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      window.removeEventListener('keydown', handleKey);
    };
  }, [desktopOverflowOpen]);

  function handleSelectPerson(personId: string) {
    setSourceTarget(null);
    selectPerson(personId);
    setDesktopOverflowOpen(false);
    setMobileSwitcherOpen(false);
  }

  const healthzQuery = useQuery({
    queryKey: ['system', 'healthz'],
    queryFn: ({ signal }) => fetchHealthz(signal),
    refetchInterval: 30_000,
  });

  // Lightweight overview subscription for live badge counters & data_updated_at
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
      handleSelectPerson(created.id);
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

  // Ensure the active person is always visible in the desktop inline avatar strip
  const visibleDesktopPersons = useMemo<PersonWithGrant[]>(() => {
    if (persons.length <= 5) return persons;
    const base = persons.slice(0, 5);
    if (
      selectedPerson &&
      !base.some((item) => item.id === selectedPerson.id)
    ) {
      return [...persons.slice(0, 4), selectedPerson];
    }
    return base;
  }, [persons, selectedPerson]);

  const hiddenPersonsCount = Math.max(
    0,
    persons.length - visibleDesktopPersons.length,
  );

  const desktopNavItems: {
    id: NavTab;
    label: string;
    icon: typeof Activity;
    badge?: number;
    badgeTone?: 'coral' | 'warning';
    badgeTitle?: string;
  }[] = [
    {
      id: 'overview',
      label: '身体关注',
      icon: Activity,
    },
    {
      id: 'capture',
      label: '快捷记录',
      icon: FileUp,
      badge: pendingImportsCount > 0 ? pendingImportsCount : undefined,
      badgeTone: 'coral',
      badgeTitle: '待核对导入数',
    },
    {
      id: 'timeline',
      label: '时间线',
      icon: Clock,
    },
    {
      id: 'followups',
      label: '复查',
      icon: CalendarClock,
      badge: dueFollowUpsCount > 0 ? dueFollowUpsCount : undefined,
      badgeTone: 'warning',
      badgeTitle: '到期或逾期复查数',
    },
    {
      id: 'grants',
      label: '授权导出',
      icon: Shield,
    },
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
    <div className="flex min-h-screen flex-col overflow-x-clip bg-background text-foreground">
      {/* Desktop Floating Top Pill Navigation Bar (>= md) */}
      <header className="sticky top-0 z-30 hidden border-b border-border/75 bg-background/88 backdrop-blur-md md:block">
        <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2.5 px-5 py-2.5 lg:flex-nowrap lg:px-7">
          {/* Left Cluster: Brand Mark Pill + Family Member Switcher Pill Bar */}
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                if (selectedPerson) setActiveTab('overview');
              }}
              className="flex shrink-0 items-center gap-2 rounded-full border border-border bg-card/95 py-1.5 pr-3.5 pl-1.5 shadow-[0_4px_16px_-10px_rgba(28,25,42,0.12)] transition-colors hover:border-accent-lavender-border"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-[0_4px_12px_-6px_rgba(35,30,48,0.45)]">
                <svg
                  viewBox="0 0 24 24"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3.5" y="3.5" width="17" height="17" rx="5.5" />
                  <path d="M12 8v8M8 12h8" />
                </svg>
              </span>
              <span className="text-[13px] font-semibold tracking-[-0.015em] text-foreground">
                OwnCore.Health
              </span>
            </button>

            {/* Family Member Switcher Pill Bar */}
            <div ref={switcherRef} className="relative">
              <div
                role="group"
                aria-label="家庭成员档案切换"
                className="flex items-center gap-1 rounded-full border border-border bg-card/95 p-1 shadow-[0_4px_16px_-10px_rgba(28,25,42,0.12)]"
              >
                {visibleDesktopPersons.length > 0 ? (
                  <>
                    {visibleDesktopPersons.map((p) => {
                      const isSelected = p.id === selectedPersonId;
                      const memberRole = getPersonRole(p);
                      const tooltip = `${p.display_name}${p.relation_label ? ` · ${p.relation_label}` : ''}（${roleLabel(memberRole)}）`;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => handleSelectPerson(p.id)}
                          title={tooltip}
                          aria-label={`切换至 ${tooltip}`}
                          aria-pressed={isSelected}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full p-0.5 transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                            isSelected
                              ? 'bg-accent-lavender-soft/90 pr-2.5 ring-2 ring-primary/80 dark:bg-accent-lavender-soft'
                              : 'opacity-80 hover:scale-105 hover:opacity-100',
                          )}
                        >
                          <PersonAvatar
                            name={p.display_name}
                            personId={p.id}
                            size="sm"
                          />
                          {isSelected && (
                            <span className="hidden max-w-[76px] truncate text-xs font-semibold text-foreground xl:inline">
                              {p.display_name}
                            </span>
                          )}
                        </button>
                      );
                    })}

                    {hiddenPersonsCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setDesktopOverflowOpen((v) => !v)}
                        aria-expanded={desktopOverflowOpen}
                        aria-haspopup="listbox"
                        title="查看全部可访问成员档案"
                        className="inline-flex h-7 items-center gap-0.5 rounded-full border border-border bg-surface-subtle px-2 text-[11px] font-medium text-muted-foreground tabular-nums transition-colors hover:text-foreground"
                      >
                        <span>+{hiddenPersonsCount}</span>
                        <ChevronDown className="h-3 w-3 stroke-[1.75]" />
                      </button>
                    )}
                  </>
                ) : (
                  <span className="px-2.5 py-1 text-[11px] text-muted-foreground">
                    暂无可访问档案
                  </span>
                )}

                {!account?.is_system_admin && (
                  <button
                    type="button"
                    onClick={() => setCreatePersonOpen(true)}
                    title="新建家庭成员档案"
                    aria-label="新建家庭成员档案"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-dashed border-border bg-surface-subtle/70 text-muted-foreground transition-colors hover:border-accent-lavender hover:bg-card hover:text-foreground"
                  >
                    <Plus className="h-3.5 w-3.5 stroke-[1.75]" />
                  </button>
                )}
              </div>

              {desktopOverflowOpen && persons.length > 0 && (
                <div
                  role="listbox"
                  aria-label="全部可访问家庭成员"
                  className="surface-card absolute left-0 z-40 mt-2 w-64 space-y-1 rounded-2xl border border-border bg-popover p-2"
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
                        onClick={() => handleSelectPerson(p.id)}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors',
                          isSelected
                            ? 'bg-accent-lavender-soft/85 text-accent-lavender-fg'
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
                </div>
              )}
            </div>
          </div>

          {/* Center Cluster: Primary Navigation Pill Bar */}
          <nav
            aria-label="主导航"
            className="flex shrink-0 items-center gap-0.5 rounded-full border border-border/90 bg-sidebar/95 p-1 shadow-[0_4px_16px_-10px_rgba(28,25,42,0.08)]"
          >
            {desktopNavItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!selectedPerson}
                  onClick={() => setActiveTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-45 lg:px-3.5',
                    active
                      ? 'bg-primary font-semibold text-primary-foreground shadow-[0_6px_16px_-8px_rgba(35,30,48,0.48)]'
                      : 'font-medium text-muted-foreground hover:bg-card/85 hover:text-foreground',
                  )}
                >
                  <Icon
                    className="h-3.5 w-3.5 shrink-0 stroke-[1.6]"
                    aria-hidden="true"
                  />
                  <span className="whitespace-nowrap">{item.label}</span>
                  {item.badge !== undefined && (
                    <span
                      title={item.badgeTitle}
                      className={cn(
                        'inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold tabular-nums',
                        active
                          ? item.badgeTone === 'coral'
                            ? 'bg-accent-coral text-[#1c1926]'
                            : 'bg-[#f5c678] text-[#1c1926]'
                          : item.badgeTone === 'coral'
                            ? 'border border-accent-coral-border bg-accent-coral-soft text-accent-coral-fg'
                            : 'border border-warning-border bg-warning-surface text-warning',
                      )}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right Cluster: Quiet Utility Pills (healthd status, Theme toggle, Account/Logout) */}
          <div className="flex shrink-0 items-center gap-1.5">
            {isBackendOnline || healthzQuery.isPending ? (
              <span
                title="本地 healthd 服务在线"
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-card/90 px-2.5 text-[11px] font-medium text-muted-foreground"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-2 w-2 shrink-0 rounded-full',
                    isBackendOnline ? 'bg-accent-sage' : 'bg-nodata-fg/50',
                  )}
                />
                <span className="hidden 2xl:inline">
                  {isBackendOnline ? 'healthd 在线' : '检测服务中'}
                </span>
              </span>
            ) : (
              <span
                title="未连接本地 healthd"
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-warning-border bg-warning-surface px-2.5 text-[11px] font-medium text-warning"
              >
                <WifiOff className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" />
                <span>离线</span>
              </span>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
              title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-card/90 text-muted-foreground transition-colors hover:border-accent-lavender-border hover:text-foreground"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 stroke-[1.6]" />
              ) : (
                <Moon className="h-4 w-4 stroke-[1.6]" />
              )}
            </button>

            <div className="inline-flex h-9 items-center gap-1 rounded-full border border-border bg-card/90 py-1 pr-1 pl-2.5">
              <span
                title={`当前操作账号：${account?.display_name ?? ''} (@${account?.username ?? ''})`}
                className="hidden max-w-[100px] truncate text-[11px] font-medium text-muted-foreground xl:inline"
              >
                {account?.display_name || account?.username}
              </span>
              <button
                type="button"
                onClick={() => void logout()}
                aria-label="退出登录"
                title={`退出登录（${account?.display_name ?? account?.username ?? ''}）`}
                className="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground"
              >
                <LogOut className="h-3.5 w-3.5 stroke-[1.6]" />
              </button>
            </div>
          </div>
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
                  onClick={() => handleSelectPerson(p.id)}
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

      {/* Full-Width Main Workspace Canvas (max-w-[1440px] on desktop) */}
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-3.5 pt-3 pb-24 sm:px-5 md:px-6 md:pt-3.5 md:pb-10 lg:px-7">
        {/* Desktop Persistent Context Strip: always displays who is being viewed, role & data_updated_at */}
        {selectedPerson && (
          <div className="mb-3 hidden items-center justify-between gap-3 px-1 text-xs text-muted-foreground tabular-nums md:flex">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate">
                正在查看：
                <strong className="font-semibold text-foreground">
                  {selectedPerson.display_name}
                </strong>
                （
                {selectedPerson.relation_label
                  ? `${selectedPerson.relation_label} · `
                  : ''}
                {roleLabel(selectedRole)}）
              </span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0">
                资料更新至{' '}
                {liveUpdatedAt ? formatDate(liveUpdatedAt) : '暂无资料'}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {activeTab !== 'overview' ? (
                <span className="rounded-full border border-border bg-card/85 px-2.5 py-0.5 text-[11px] font-medium text-foreground">
                  {getTabLabel(activeTab)}
                </span>
              ) : (
                <span className="text-[11px] text-muted-foreground">
                  单权威私有档案 · 按人独立隔离
                </span>
              )}
            </div>
          </div>
        )}

        {/* Quiet mobile context strip confirming person, role, and data update date */}
        {selectedPerson && (
          <div className="mb-3 flex items-center justify-between gap-2 px-0.5 text-[11px] text-muted-foreground tabular-nums md:hidden">
            <span className="truncate">
              正在查看：{selectedPerson.display_name}（{roleLabel(selectedRole)}
              ）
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
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="h-[520px] animate-pulse rounded-[24px] border border-border bg-card lg:col-span-3" />
              <div className="h-[520px] animate-pulse rounded-[24px] border border-border bg-card lg:col-span-5" />
              <div className="h-[520px] animate-pulse rounded-[24px] border border-border bg-card lg:col-span-4" />
            </div>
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
                    授权前无法读取、搜索或下载任何成员的病历记录与私有原件（可访问档案数为
                    0）。
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <h1 className="text-lg font-semibold tracking-[-0.02em] text-foreground">
                    当前账号暂无已授权的健康档案
                  </h1>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    操作者账号（Account）与健康档案（Person）相互隔离。您可以新建属于本人或未成年子女的健康档案，或请档案所有者在「授权导出」中向您的用户名{' '}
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
                onOpenSource={setSourceTarget}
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
                  <Icon
                    className="h-4.5 w-4.5 stroke-[1.65]"
                    aria-hidden="true"
                  />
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
                    onClick={() => handleSelectPerson(p.id)}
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
