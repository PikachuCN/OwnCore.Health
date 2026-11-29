import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lock,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  UserCheck,
  WifiOff,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  Button,
  Card,
  FieldLabel,
  INPUT_CLASS,
  InlineAlert,
  OfflineBanner,
  StatusPill,
} from '@/components/ui';
import { ApiError, fetchHealthz, fetchMeta } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useTheme } from '@/lib/theme';

const SYNTHETIC_ACCOUNTS = [
  {
    username: 'lin_family',
    password: 'DemoPass#2026',
    label: '林明远（所有者）+ 林小禾（监护人）',
    note: '双档案家庭演示账号',
  },
  {
    username: 'zhou_isolated',
    password: 'DemoPass#2026',
    label: '周启航（独立成人所有者）',
    note: '与林家零授权隔离验证',
  },
  {
    username: 'ops_admin',
    password: 'AdminPass#2026',
    label: '系统运维账号（system_admin）',
    note: '零隐式病历权限验证',
  },
  {
    username: 'caregiver_demo',
    password: 'DemoPass#2026',
    label: '照护者演示账号',
    note: '默认零权限，需经显式 Grant 授权',
  },
] as const;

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
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      {/* Subtle top bar */}
      <header className="flex items-center justify-between border-b border-border bg-card/80 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <ShieldCheck className="h-4.5 w-4.5 stroke-[1.75]" aria-hidden="true" />
          </div>
          <div>
            <p className="text-sm font-semibold tracking-tight text-foreground">
              OwnCore.Health
            </p>
            <p className="text-[11px] text-muted-foreground">
              私有权威健康档案 · 单一本地数据源
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isChecking ? (
            <StatusPill tone="neutral" icon={RefreshCw} label="连接检测中" />
          ) : isHealthOk ? (
            <StatusPill
              tone="teal"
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
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4 stroke-[1.75]" />
            ) : (
              <Moon className="h-4 w-4 stroke-[1.75]" />
            )}
          </button>
        </div>
      </header>

      {/* Main centered login card */}
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-10">
        {isOffline && (
          <OfflineBanner
            className="mb-4"
            title="未连接本地 healthd 服务"
            message="请确认本机或家庭服务器上的 healthd 已运行（默认 127.0.0.1:8080）。离线状态下绝不伪造已连接或已保存状态。"
            onRetry={handleRetryProbe}
            retrying={healthzQuery.isFetching || metaQuery.isFetching}
          />
        )}

        <Card className="p-6 sm:p-7">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-subtle px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              <Lock className="h-3 w-3 stroke-[1.75]" aria-hidden="true" />
              <span>本地独立认证 · Account 与 Person 严格分离</span>
            </div>
            <h1 className="pt-1 text-xl font-semibold tracking-tight text-foreground">
              登录健康档案工作台
            </h1>
            <p className="text-xs leading-relaxed text-muted-foreground">
              平时记得快，就医时找得全。所有健康记录与原件仅存储于受控本地服务，仅凭显式授权（Grant）访问对应成员档案。
            </p>
          </div>

          {sessionError && (
            <InlineAlert
              tone="warning"
              message={sessionError}
              className="mt-4"
            />
          )}

          {errorText && (
            <InlineAlert
              tone="error"
              message={errorText}
              className="mt-4"
            />
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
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

            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={submitting || isOffline}
              className="w-full"
            >
              {submitting ? '正在验证身份...' : '登录本地档案服务'}
            </Button>
          </form>

          {/* Optional collapsible synthetic test account helper when server explicitly enabled synthetic seed */}
          {syntheticEnabled && (
            <div className="mt-5 border-t border-border pt-4">
              <button
                type="button"
                onClick={() => setSeedPanelOpen((prev) => !prev)}
                className="flex w-full items-center justify-between rounded-lg border border-border bg-surface-subtle px-3 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted"
              >
                <span className="inline-flex items-center gap-1.5">
                  <UserCheck className="h-3.5 w-3.5 text-primary stroke-[1.75]" />
                  <span>合成测试账号速填（仅本地开发测试）</span>
                </span>
                {seedPanelOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                )}
              </button>

              {seedPanelOpen && (
                <div className="mt-2.5 space-y-2">
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    以下均为合成测试人设，仅在后端启用 <code className="rounded bg-surface-subtle px-1 py-0.5 font-mono text-[10px]">-seed-synthetic</code> 时出现，严禁用于真实病历环境。
                  </p>
                  <div className="grid grid-cols-1 gap-1.5">
                    {SYNTHETIC_ACCOUNTS.map((acc) => (
                      <button
                        key={acc.username}
                        type="button"
                        onClick={() => {
                          setUsername(acc.username);
                          setPassword(acc.password);
                          setErrorText(null);
                        }}
                        className="flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2 text-left transition-colors hover:border-primary/40 hover:bg-surface-subtle"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-foreground">
                              {acc.username}
                            </span>
                            <span className="truncate text-[11px] text-muted-foreground">
                              {acc.label}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {acc.note}
                          </p>
                        </div>
                        <span className="shrink-0 text-[11px] font-medium text-primary">
                          填入
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>

        {/* Bottom clinical boundary strip */}
        <div className="mt-5 flex flex-col gap-1.5 px-1 text-[11px] text-muted-foreground">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 stroke-[1.5]" aria-hidden="true" />
            <span>
              当前外部大模型默认关闭（
              <span className="font-mono">
                compute_enabled: {String(metaQuery.data?.compute_enabled ?? false)}
              </span>
              ），全部核心记录与回看无需模型即可运行。
            </span>
          </div>
          <p className="pl-5">
            前端不存储任何外部模型 API 密钥；所有原件附件均需鉴权流式拉取。
          </p>
        </div>
      </main>
    </div>
  );
}
