import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lock,
  Moon,
  RefreshCw,
  Sun,
  UserCheck,
  WifiOff,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  Button,
  FieldLabel,
  INPUT_CLASS,
  InlineAlert,
  OfflineBanner,
  PersonAvatar,
  StatusPill,
} from '@/components/ui';
import { ApiError, fetchHealthz, fetchMeta } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

const SYNTHETIC_ACCOUNTS = [
  {
    username: 'lin_family',
    password: 'DemoPass#2026',
    avatarName: '林明远',
    label: '林明远（所有者）+ 林小禾（监护人）',
    note: '双档案家庭演示账号',
  },
  {
    username: 'zhou_isolated',
    password: 'DemoPass#2026',
    avatarName: '周启航',
    label: '周启航（独立成人所有者）',
    note: '与林家零授权隔离验证',
  },
  {
    username: 'ops_admin',
    password: 'AdminPass#2026',
    avatarName: '运维',
    label: '系统运维账号（system_admin）',
    note: '零隐式病历权限验证',
  },
  {
    username: 'caregiver_demo',
    password: 'DemoPass#2026',
    avatarName: '照护',
    label: '照护者演示账号',
    note: '默认零权限，需经显式 Grant 授权',
  },
] as const;

function BrandEmblem({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'flex items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-[0_10px_24px_-10px_rgba(35,30,48,0.52)]',
        className,
      )}
    >
      <svg
        viewBox="0 0 24 24"
        className="h-5 w-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3.5" y="3.5" width="17" height="17" rx="5.5" />
        <path d="M12 8v8M8 12h8" />
      </svg>
    </div>
  );
}

export function LoginView() {
  const { login, sessionError } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [seedPanelOpen, setSeedPanelOpen] = useState(false);

  const healthzQuery = useQuery({
    queryKey: ['system', 'healthz'],
    queryFn: ({ signal }) => fetchHealthz(signal),
  });

  const metaQuery = useQuery({
    queryKey: ['system', 'meta'],
    queryFn: ({ signal }) => fetchMeta(signal),
  });

  const isChecking = healthzQuery.isPending || metaQuery.isPending;
  const isHealthOk =
    healthzQuery.isSuccess &&
    healthzQuery.data.status.toLowerCase() === 'ok' &&
    healthzQuery.data.db.toLowerCase() === 'ok';
  const isOffline = !isChecking && !isHealthOk;

  const syntheticEnabled = Boolean(metaQuery.data?.synthetic_seed_enabled);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password) {
      setErrorText('请输入用户名和密码');
      return;
    }
    setSubmitting(true);
    setErrorText(null);
    try {
      await login(username, password);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.isNetworkError) {
          setErrorText('无法连接本地 healthd 服务，登录未提交，请确认后端已启动。');
        } else if (err.status === 401) {
          setErrorText('用户名或密码不正确，或账号已被停用。');
        } else {
          setErrorText(err.message);
        }
      } else {
        setErrorText('登录失败，请稍后重试。');
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleRetryProbe() {
    void healthzQuery.refetch();
    void metaQuery.refetch();
  }

  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-background text-foreground">
      {/* Gentle Halden Pastel Ambient Radial Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 dark:hidden"
        style={{
          background:
            'radial-gradient(62% 52% at 18% 16%, rgba(140, 130, 214, 0.16) 0%, rgba(140, 130, 214, 0) 70%), radial-gradient(56% 48% at 84% 20%, rgba(238, 138, 91, 0.14) 0%, rgba(238, 138, 91, 0) 68%), radial-gradient(58% 52% at 52% 94%, rgba(217, 119, 143, 0.11) 0%, rgba(217, 119, 143, 0) 72%)',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 hidden dark:block"
        style={{
          background:
            'radial-gradient(60% 48% at 20% 18%, rgba(140, 130, 214, 0.16) 0%, rgba(17, 16, 23, 0) 72%), radial-gradient(54% 46% at 82% 24%, rgba(238, 138, 91, 0.12) 0%, rgba(17, 16, 23, 0) 70%)',
        }}
      />

      {/* Minimal Top Bar */}
      <header className="relative z-10 mx-auto flex w-full max-w-5xl items-center justify-between px-4 py-4 sm:px-6 sm:py-5">
        <div className="flex items-center gap-2.5">
          <BrandEmblem className="h-9 w-9" />
          <div className="min-w-0">
            <p className="text-sm font-semibold tracking-[-0.015em] text-foreground">
              OwnCore.Health
            </p>
            <p className="text-[11px] text-muted-foreground">
              个人与家庭私有健康档案
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isChecking ? (
            <StatusPill tone="neutral" icon={RefreshCw} label="检测 healthd" />
          ) : isHealthOk ? (
            <StatusPill
              tone="sage"
              icon={CheckCircle2}
              label={`已连接 healthd ${metaQuery.data?.version ?? ''}`.trim()}
            />
          ) : (
            <StatusPill tone="warning" icon={WifiOff} label="未连接本地 healthd" />
          )}

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-card/90 text-muted-foreground shadow-2xs backdrop-blur-xs transition-colors hover:bg-surface-subtle hover:text-foreground"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4 stroke-[1.6]" />
            ) : (
              <Moon className="h-4 w-4 stroke-[1.6]" />
            )}
          </button>
        </div>
      </header>

      {/* Main Centered Luminous Login Card */}
      <main className="relative z-10 mx-auto flex w-full max-w-[448px] flex-1 flex-col justify-center px-4 pt-3 pb-10 sm:px-6">
        {isOffline && (
          <OfflineBanner
            className="mb-4"
            title="未连接本地 healthd 服务"
            message="请确认本机或家庭服务器上的 healthd 已启动（默认 127.0.0.1:8080）。离线时绝不伪造已连接或已保存状态。"
            onRetry={handleRetryProbe}
            retrying={healthzQuery.isFetching || metaQuery.isFetching}
          />
        )}

        <div className="surface-card rounded-[28px] border border-white/85 bg-card/95 p-6 backdrop-blur-md dark:border-border dark:bg-card/95 sm:p-8">
          <div className="flex flex-col items-start gap-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-lavender-border bg-accent-lavender-soft/75 px-3 py-1 text-[11px] font-medium text-accent-lavender-fg">
              <Lock className="h-3 w-3 stroke-[1.6]" aria-hidden="true" />
              <span>本地独立认证 · Account 与 Person 严格隔离</span>
            </span>

            <div className="space-y-1.5 pt-1">
              <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-foreground sm:text-2xl">
                欢迎回到健康档案
              </h1>
              <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                平时记得快，就医时找得全。所有病历与检查原件仅存于本地受控服务，并按显式授权（Grant）分人隔离。
              </p>
            </div>
          </div>

          {sessionError && (
            <InlineAlert tone="warning" message={sessionError} className="mt-4" />
          )}

          {errorText && (
            <InlineAlert tone="error" message={errorText} className="mt-4" />
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <FieldLabel htmlFor="login-username" required>
                操作者账号（Username）
              </FieldLabel>
              <input
                id="login-username"
                name="username"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="例如：lin_family"
                className={INPUT_CLASS}
                disabled={submitting}
              />
            </div>

            <div>
              <FieldLabel htmlFor="login-password" required>
                登录密码
              </FieldLabel>
              <input
                id="login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="请输入本地账户密码"
                className={INPUT_CLASS}
                disabled={submitting}
              />
            </div>

            <div className="pt-1">
              <Button
                type="submit"
                variant="primary"
                size="lg"
                disabled={submitting || isOffline}
                className="w-full"
              >
                {submitting ? '正在验证本地身份...' : '登录本地档案服务'}
              </Button>
            </div>
          </form>

          {/* Optional collapsible synthetic dev account pills when server explicitly enabled synthetic seed */}
          {syntheticEnabled && (
            <div className="mt-6 border-t border-border pt-4">
              <button
                type="button"
                onClick={() => setSeedPanelOpen((prev) => !prev)}
                className="flex w-full items-center justify-between rounded-2xl border border-border bg-surface-subtle/80 px-3.5 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted"
              >
                <span className="inline-flex items-center gap-2">
                  <UserCheck className="h-3.5 w-3.5 text-accent-lavender-fg stroke-[1.6]" />
                  <span>合成测试账号速填（本地开发）</span>
                </span>
                {seedPanelOpen ? (
                  <ChevronUp className="h-4 w-4 text-muted-foreground stroke-[1.6]" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-muted-foreground stroke-[1.6]" />
                )}
              </button>

              {seedPanelOpen && (
                <div className="mt-3 space-y-2.5">
                  <p className="px-0.5 text-[11px] leading-relaxed text-muted-foreground">
                    以下均为合成演示人设，仅在后端开启{' '}
                    <code className="rounded-md bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px]">
                      -seed-synthetic
                    </code>{' '}
                    时展示，严禁用于真实病历环境。
                  </p>
                  <div className="grid grid-cols-1 gap-2">
                    {SYNTHETIC_ACCOUNTS.map((acc) => {
                      const isFilled = username.trim() === acc.username;
                      return (
                        <button
                          key={acc.username}
                          type="button"
                          onClick={() => {
                            setUsername(acc.username);
                            setPassword(acc.password);
                            setErrorText(null);
                          }}
                          className={cn(
                            'flex items-center justify-between gap-2.5 rounded-2xl border px-3 py-2.5 text-left transition-all',
                            isFilled
                              ? 'border-accent-lavender bg-accent-lavender-soft/65'
                              : 'border-border bg-card hover:border-accent-lavender-border hover:bg-surface-subtle/60',
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <PersonAvatar
                              name={acc.avatarName}
                              personId={acc.username}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-xs font-semibold text-foreground">
                                  {acc.username}
                                </span>
                                <span className="truncate text-[11px] text-muted-foreground">
                                  {acc.label}
                                </span>
                              </div>
                              <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                {acc.note}
                              </p>
                            </div>
                          </div>
                          <span
                            className={cn(
                              'inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium',
                              isFilled
                                ? 'bg-primary text-primary-foreground'
                                : 'bg-surface-subtle text-foreground',
                            )}
                          >
                            {isFilled ? (
                              <>
                                <Check className="h-3 w-3 stroke-[2]" />
                                <span>已填</span>
                              </>
                            ) : (
                              <span>填入</span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Clinical & Privacy Boundary Strip */}
        <div className="mt-5 space-y-1.5 px-2 text-[11px] leading-relaxed text-muted-foreground">
          <div className="flex items-start gap-1.5">
            <AlertCircle
              className="mt-0.5 h-3.5 w-3.5 shrink-0 stroke-[1.5]"
              aria-hidden="true"
            />
            <span>
              当前外部大模型默认关闭（
              <span className="font-mono">
                compute_enabled: {String(metaQuery.data?.compute_enabled ?? false)}
              </span>
              ），全部录入、趋势曲线与原件回看无需模型即可完整运行。
            </span>
          </div>
          <p className="pl-5">
            前端不存储任何模型 API 密钥；私有附件均经鉴权流式拉取，登出立即清空本地记忆。
          </p>
        </div>
      </main>
    </div>
  );
}
