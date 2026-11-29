import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  FileCheck2,
  Lock,
  MinusCircle,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  UserRound,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import {
  ApiError,
  fetchHealthz,
  fetchMeta,
  type CapabilityStatus,
} from '@/lib/api';
import { cn } from '@/lib/utils';

type ReadinessTier = 'm0-scaffold' | 'm1-planned' | 'external-unready';

interface ReadinessItem {
  id: string;
  capabilityKey?: string;
  title: string;
  tier: ReadinessTier;
  summary: string;
  boundaryNote: string;
  icon: LucideIcon;
}

const BASELINE_CAPABILITIES: ReadinessItem[] = [
  {
    id: 'local-authority',
    title: 'Go + SQLite 权威服务骨架',
    tier: 'm0-scaffold',
    summary: '单一本地权威服务（healthd）、/healthz 健康探针与 /v1/meta 能力声明已建立。',
    boundaryNote: '附件私存与迁移脚本已定义基线，业务 CRUD 留待 M1 评审放行后实现。',
    icon: Database,
  },
  {
    id: 'responsive-shell',
    title: 'Web 响应式基线壳与合成夹具',
    tier: 'm0-scaffold',
    summary: '共享桌面浏览器与 Android 移动网页基线，统一无障碍图标+文字状态规范。',
    boundaryNote: '当前仅展示 M0 基线壳，不包含 M1 登录、上传或编辑表单。',
    icon: ShieldCheck,
  },
  {
    id: 'm1-slice',
    title: 'M1 首个纵向切片（本地授权与档案闭环）',
    tier: 'm1-planned',
    summary: '本地独立登录、显式 Grant 跨人隔离、手机快捷录入、原件回看、手动复查与导出恢复。',
    boundaryNote: '完全不依赖外部大模型即可完成核心记录与就医回看闭环。',
    icon: FileCheck2,
  },
  {
    id: 'owncore-auth',
    capabilityKey: 'owncore_auth',
    title: 'OwnCore 身份',
    tier: 'external-unready',
    summary: '后端已预留 AuthProvider 抽象接口，待 OwnCore 身份契约就绪后接入。',
    boundaryNote: 'M0/M1 使用本地独立认证 + 显式 Grant 表，不假定外部身份已上线。',
    icon: Lock,
  },
  {
    id: 'owncore-compute',
    capabilityKey: 'owncore_compute',
    title: '受控算力推理',
    tier: 'external-unready',
    summary: '后端已预留 ComputeAdapter（默认关闭），未授权不向外部模型发送任何病历资料。',
    boundaryNote: '前端绝不嵌入、缓存或请求任何大模型/算力 API 密钥。',
    icon: Cpu,
  },
  {
    id: 'android-local-notify',
    capabilityKey: 'mobile_push',
    title: 'Android 原生本地通知',
    tier: 'external-unready',
    summary: '原生锁屏脱敏用药提醒归属 M3 移动端；M1/M2 先使用 Android 移动网页实测交互。',
    boundaryNote: '不用浏览器关闭后不可达的网页提示替代系统级用药通知。',
    icon: Smartphone,
  },
  {
    id: 'wechat-miniprogram',
    capabilityKey: 'wechat_subscribe',
    title: '微信小程序',
    tier: 'external-unready',
    summary: '归属 M3 薄入口，优先拍照、打卡与简查，不将微信身份直接等同于档案权限。',
    boundaryNote: '未完成真机验证与平台审核前绝不标注为已上线。',
    icon: Activity,
  },
];

interface StatusBadgeProps {
  tone: 'connected' | 'warning' | 'neutral' | 'planned';
  icon: LucideIcon;
  label: string;
}

function StatusBadge({ tone, icon: Icon, label }: StatusBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium whitespace-nowrap',
        tone === 'connected' &&
          'border-teal-700/25 bg-accent text-accent-foreground',
        tone === 'warning' &&
          'border-warning-border bg-warning-surface text-warning',
        tone === 'planned' &&
          'border-slate-300 bg-slate-100 text-slate-700',
        tone === 'neutral' &&
          'border-slate-300 bg-muted text-muted-foreground',
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

function getTierMeta(tier: ReadinessTier): {
  label: string;
  tone: StatusBadgeProps['tone'];
  icon: LucideIcon;
} {
  switch (tier) {
    case 'm0-scaffold':
      return {
        label: 'M0 骨架已建',
        tone: 'connected',
        icon: CheckCircle2,
      };
    case 'm1-planned':
      return {
        label: 'M1 计划实现',
        tone: 'planned',
        icon: Clock,
      };
    case 'external-unready':
      return {
        label: '外部未就绪',
        tone: 'warning',
        icon: MinusCircle,
      };
  }
}

function formatCapabilityStatus(status: CapabilityStatus): string {
  switch (status) {
    case 'm0-scaffold':
      return 'M0 骨架 (m0-scaffold)';
    case 'm1-planned':
      return 'M1 计划 (m1-planned)';
    case 'm2-planned':
      return 'M2 计划 (m2-planned)';
    case 'external-unready':
      return '外部未就绪 (external-unready)';
    default:
      return status;
  }
}

function getErrorHint(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return '本地 healthd 暂不可达';
}

export function App() {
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
    healthzQuery.isSuccess && healthzQuery.data.status.toLowerCase() === 'ok';
  const isDbOk =
    healthzQuery.isSuccess && healthzQuery.data.db.toLowerCase() === 'ok';
  const isConnected = isHealthOk && isDbOk && metaQuery.isSuccess;
  const isDegraded = isHealthOk && (!isDbOk || metaQuery.isError);

  const handleRefresh = () => {
    void healthzQuery.refetch();
    void metaQuery.refetch();
  };

  const serverCapabilities = metaQuery.data?.capabilities ?? {};

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Top context bar: always shows current person + data-as-of + connection status */}
      <header className="sticky top-0 z-10 border-b border-border bg-card/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-3">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground"
              aria-hidden="true"
            >
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-semibold tracking-tight text-foreground">
                  OwnCore.Health
                </span>
                <span className="text-sm text-muted-foreground">
                  个人与家庭健康档案
                </span>
                <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                  M0 基线壳
                </span>
              </div>
              <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>当前查看：未登录（M0 骨架）· 资料更新至：—</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isChecking ? (
              <StatusBadge tone="neutral" icon={Clock} label="检测本地 healthd 中…" />
            ) : isConnected ? (
              <StatusBadge
                tone="connected"
                icon={CheckCircle2}
                label="已连接本地 healthd"
              />
            ) : isDegraded ? (
              <StatusBadge
                tone="warning"
                icon={AlertTriangle}
                label="本地 healthd 部分异常"
              />
            ) : (
              <StatusBadge
                tone="warning"
                icon={WifiOff}
                label="未连接本地 healthd"
              />
            )}

            <button
              type="button"
              onClick={handleRefresh}
              disabled={healthzQuery.isFetching || metaQuery.isFetching}
              className="inline-flex items-center gap-1.5 rounded-md border border-input bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw
                className={cn(
                  'h-3.5 w-3.5',
                  (healthzQuery.isFetching || metaQuery.isFetching) && 'animate-spin',
                )}
                aria-hidden="true"
              />
              <span>重新检测</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
        {/* M0 scope notice banner */}
        <section
          aria-label="M0 基线说明"
          className="rounded-xl border border-border bg-card p-5 shadow-xs"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1.5">
              <h1 className="text-lg font-semibold text-foreground sm:text-xl">
                M0 基线工作台 · 平时记得快，就医时找得全
              </h1>
              <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
                本页面用于验证前端工程骨架、与本地权威服务 <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">healthd</code> 的只读探针连通性，以及各阶段接口就绪边界。当前阶段严格停留在 M0 评审基线，尚未开放 M1 登录、档案管理与资料上传表单。
              </p>
            </div>
            <StatusBadge tone="neutral" icon={MinusCircle} label="暂无档案资料" />
          </div>
        </section>

        {/* Live healthd status panel */}
        <section
          aria-labelledby="healthd-status-heading"
          className="rounded-xl border border-border bg-card p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
            <div className="flex items-center gap-2.5">
              <Server className="h-5 w-5 text-primary" aria-hidden="true" />
              <div>
                <h2
                  id="healthd-status-heading"
                  className="text-base font-semibold text-foreground"
                >
                  本地权威服务状态（healthd）
                </h2>
                <p className="text-xs text-muted-foreground">
                  通过 Vite 代理探测 <code className="rounded bg-muted px-1 py-0.5">/healthz</code> 与 <code className="rounded bg-muted px-1 py-0.5">/v1/meta</code>（目标 127.0.0.1:8080）
                </p>
              </div>
            </div>

            {isChecking ? (
              <StatusBadge tone="neutral" icon={Clock} label="正在探测" />
            ) : isConnected ? (
              <StatusBadge tone="connected" icon={CheckCircle2} label="服务与数据库正常" />
            ) : (
              <StatusBadge tone="warning" icon={WifiOff} label="未连接本地 healthd" />
            )}
          </div>

          {!isConnected && !isChecking && (
            <div
              role="status"
              className="mt-4 flex items-start gap-3 rounded-lg border border-warning-border bg-warning-surface p-4 text-sm text-warning"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-medium">
                  未连接本地 healthd（当前为离线 / 断连预览态，未保存任何数据）
                </p>
                <p className="text-xs leading-relaxed text-amber-900">
                  原因：{getErrorHint(healthzQuery.error ?? metaQuery.error)}。请先在 <code className="rounded bg-amber-100/80 px-1 py-0.5">server/</code> 目录启动本地服务（<code className="rounded bg-amber-100/80 px-1 py-0.5">go run ./cmd/healthd</code>），再点击「重新检测」。无连接时界面保持中性/提醒态，绝不伪造绿色正常状态。
                </p>
              </div>
            </div>
          )}

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* /healthz card */}
            <div className="rounded-lg border border-border bg-muted/40 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-foreground">
                  GET /healthz
                </span>
                {healthzQuery.isPending ? (
                  <StatusBadge tone="neutral" icon={Clock} label="查询中" />
                ) : isHealthOk && isDbOk ? (
                  <StatusBadge tone="connected" icon={CheckCircle2} label="探针正常" />
                ) : (
                  <StatusBadge tone="warning" icon={WifiOff} label="未连接" />
                )}
              </div>

              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">服务状态 (status)</dt>
                  <dd className="font-mono font-medium text-foreground">
                    {healthzQuery.data?.status ?? '—（未连接）'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">SQLite 连通性 (db)</dt>
                  <dd className="font-mono font-medium text-foreground">
                    {healthzQuery.data?.db ?? '—（未连接）'}
                  </dd>
                </div>
              </dl>
            </div>

            {/* /v1/meta card */}
            <div className="rounded-lg border border-border bg-muted/40 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-foreground">
                  GET /v1/meta
                </span>
                {metaQuery.isPending ? (
                  <StatusBadge tone="neutral" icon={Clock} label="查询中" />
                ) : metaQuery.isSuccess ? (
                  <StatusBadge tone="connected" icon={CheckCircle2} label="元信息已加载" />
                ) : (
                  <StatusBadge tone="warning" icon={WifiOff} label="未连接" />
                )}
              </div>

              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">服务名称与版本</dt>
                  <dd className="font-mono font-medium text-foreground">
                    {metaQuery.data
                      ? `${metaQuery.data.service} · ${metaQuery.data.version}`
                      : '—（未连接）'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">认证模式 (auth_mode)</dt>
                  <dd className="font-mono font-medium text-foreground">
                    {metaQuery.data?.auth_mode ?? '—（基线默认 local）'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">受控算力 (compute_enabled)</dt>
                  <dd className="font-mono font-medium text-foreground">
                    {metaQuery.data
                      ? metaQuery.data.compute_enabled
                        ? 'true（已启用服务端适配器）'
                        : 'false（关闭模型，核心功能仍可用）'
                      : '—（默认关闭）'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">算力适配器 (compute_provider)</dt>
                  <dd className="font-mono font-medium text-foreground">
                    {metaQuery.data?.compute_provider ?? '—（默认 disabled）'}
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          {metaQuery.isSuccess && Object.keys(serverCapabilities).length > 0 && (
            <div className="mt-4 rounded-lg border border-border bg-card p-3.5">
              <p className="text-xs font-medium text-muted-foreground">
                服务端实时声明的能力映射（/v1/meta capabilities）：
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {Object.entries(serverCapabilities).map(([key, value]) => (
                  <span
                    key={key}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted px-2 py-1 font-mono text-xs text-foreground"
                  >
                    <span>{key}</span>
                    <span className="text-muted-foreground">=</span>
                    <span>{formatCapabilityStatus(value)}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Capability readiness cards */}
        <section aria-labelledby="readiness-heading" className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2
                id="readiness-heading"
                className="text-base font-semibold text-foreground"
              >
                能力就绪矩阵（M0 基线 / M1 计划 / 外部未就绪）
              </h2>
              <p className="text-xs text-muted-foreground">
                如实区分本地已建骨架、M1 待实现范围与外部未联调能力，绝不把未就绪接口标为可用。
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {BASELINE_CAPABILITIES.map((item) => {
              const tierMeta = getTierMeta(item.tier);
              const ItemIcon = item.icon;
              const liveStatus = item.capabilityKey
                ? serverCapabilities[item.capabilityKey]
                : undefined;

              return (
                <article
                  key={item.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-xs"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                          <ItemIcon className="h-4 w-4" aria-hidden="true" />
                        </div>
                        <h3 className="text-sm font-semibold text-foreground">
                          {item.title}
                        </h3>
                      </div>
                      <StatusBadge
                        tone={tierMeta.tone}
                        icon={tierMeta.icon}
                        label={tierMeta.label}
                      />
                    </div>

                    <p className="text-xs leading-relaxed text-foreground">
                      {item.summary}
                    </p>
                  </div>

                  <div className="space-y-1.5 border-t border-border pt-2.5">
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {item.boundaryNote}
                    </p>
                    {liveStatus && (
                      <p className="font-mono text-[11px] text-muted-foreground">
                        healthd 实时声明：{formatCapabilityStatus(liveStatus)}
                      </p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        {/* Safety & architecture invariants footer */}
        <footer className="rounded-xl border border-border bg-card p-4 text-xs text-muted-foreground">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex items-start gap-2">
              <MinusCircle className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
              <span>无数据仅显示中性空态，永不渲染为绿色健康标识，且不单独依赖颜色区分状态。</span>
            </div>
            <div className="flex items-start gap-2">
              <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
              <span>所有业务 API 均显式绑定选中 <code className="rounded bg-muted px-1">personId</code>，由服务端强制执行 Grant 校验。</span>
            </div>
            <div className="flex items-start gap-2">
              <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
              <span>Android 移动网页采用独立快捷采集入口，不用缩小版桌面仪表盘替代。</span>
            </div>
            <div className="flex items-start gap-2">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
              <span>客户端绝不保存大模型或算力凭据；开发测试仅使用合成夹具数据。</span>
            </div>
          </div>
        </footer>
      </main>
    </div>
  );
}
