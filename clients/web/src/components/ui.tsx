import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  FileText,
  MinusCircle,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  useEffect,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { formatDate, formatDateTime } from '@/lib/format';
import type { BodyRegionStatus } from '@/lib/types';
import { cn } from '@/lib/utils';

export type PillTone =
  | 'teal'
  | 'sage'
  | 'lavender'
  | 'coral'
  | 'blush'
  | 'warning'
  | 'abnormal'
  | 'no_data'
  | 'neutral';

export function StatusPill({
  tone,
  icon: Icon,
  label,
  className,
}: {
  tone: PillTone;
  icon: LucideIcon;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-5 whitespace-nowrap',
        (tone === 'teal' || tone === 'sage') &&
          'border-accent-sage-border bg-accent-sage-soft text-accent-sage-fg',
        tone === 'lavender' &&
          'border-accent-lavender-border bg-accent-lavender-soft text-accent-lavender-fg',
        tone === 'coral' &&
          'border-accent-coral-border bg-accent-coral-soft text-accent-coral-fg',
        tone === 'blush' &&
          'border-accent-blush-border bg-accent-blush-soft text-accent-blush-fg',
        tone === 'warning' &&
          'border-warning-border bg-warning-surface text-warning',
        tone === 'abnormal' &&
          'border-destructive-border bg-destructive-surface text-destructive',
        tone === 'no_data' &&
          'border-nodata-border bg-nodata-bg text-nodata-fg',
        tone === 'neutral' &&
          'border-border bg-surface-subtle text-muted-foreground',
        className,
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function BodyRegionStatusPill({ status }: { status: BodyRegionStatus }) {
  switch (status) {
    case 'report_abnormal':
      return (
        <StatusPill
          tone="abnormal"
          icon={AlertCircle}
          label="报告标注异常"
        />
      );
    case 'follow_up_needed':
      return (
        <StatusPill
          tone="warning"
          icon={Clock}
          label="需复查"
        />
      );
    case 'has_records':
      return (
        <StatusPill
          tone="lavender"
          icon={FileText}
          label="有关联记录"
        />
      );
    case 'no_data':
    default:
      // Medical safety redline: no_data MUST be neutral warm gray, NEVER green!
      return (
        <StatusPill
          tone="no_data"
          icon={MinusCircle}
          label="暂无资料"
        />
      );
  }
}

export function Card({
  children,
  className,
  ...props
}: {
  children: ReactNode;
  className?: string;
} & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'surface-card rounded-[22px] border border-border bg-card text-card-foreground',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export type AmbientTone = 'lavender' | 'peach' | 'blush' | 'sage';

export function AmbientCard({
  tone,
  children,
  className,
  ...props
}: {
  tone: AmbientTone;
  children: ReactNode;
  className?: string;
} & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-[22px] p-5 text-foreground sm:p-6',
        tone === 'lavender' && 'wash-lavender',
        tone === 'peach' && 'wash-peach',
        tone === 'blush' && 'wash-blush',
        tone === 'sage' && 'wash-sage',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function InnerCard({
  children,
  className,
  ...props
}: {
  children: ReactNode;
  className?: string;
} & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'surface-inner rounded-2xl border border-white/80 bg-card/95 text-card-foreground backdrop-blur-[2px] dark:border-border dark:bg-card/90',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export interface SegmentedTabOption<T extends string = string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  badge?: number | string;
}

export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  fullWidth = false,
  className,
}: {
  options: readonly SegmentedTabOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        'inline-flex items-center gap-0.5 rounded-full border border-border/90 bg-surface-subtle p-1',
        fullWidth && 'flex w-full',
        className,
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const Icon = opt.icon;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 rounded-full font-medium transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              fullWidth && 'flex-1',
              size === 'sm' && 'min-h-[30px] px-3 py-1 text-xs',
              size === 'md' && 'min-h-[36px] px-4 py-1.5 text-xs sm:text-[13px]',
              active
                ? 'bg-card text-foreground shadow-[0_2px_10px_-2px_rgba(28,25,42,0.14)] dark:shadow-[0_2px_10px_-2px_rgba(0,0,0,0.5)]'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {Icon && (
              <Icon className="h-3.5 w-3.5 shrink-0 stroke-[1.6]" aria-hidden="true" />
            )}
            <span className="whitespace-nowrap">{opt.label}</span>
            {opt.badge !== undefined && opt.badge !== '' && (
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium tabular-nums',
                  active
                    ? 'bg-surface-subtle text-foreground'
                    : 'bg-card/70 text-muted-foreground',
                )}
              >
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

const AVATAR_PALETTES = [
  'bg-[#E6E1FB] text-[#4A3F8A] border-[#D7CFF8] dark:bg-[#8C82D6]/24 dark:text-[#D5CEFB] dark:border-[#A89EF0]/30',
  'bg-[#FCE7CA] text-[#8B531B] border-[#F6D5A9] dark:bg-[#EE8A5B]/22 dark:text-[#F8C29F] dark:border-[#F39D74]/30',
  'bg-[#FADCE6] text-[#963656] border-[#F4C4D5] dark:bg-[#D9778F]/22 dark:text-[#F5B4C4] dark:border-[#EA90A6]/30',
  'bg-[#DCEBFC] text-[#2F5B94] border-[#C5DDF9] dark:bg-[#6FA6E8]/22 dark:text-[#BBD8FB] dark:border-[#6FA6E8]/30',
  'bg-[#D8F1E4] text-[#236A4B] border-[#BEE5D2] dark:bg-[#3B9B73]/22 dark:text-[#8BE0BC] dark:border-[#58BE93]/30',
  'bg-[#FDE2D5] text-[#964924] border-[#F8CDB8] dark:bg-[#E08A63]/22 dark:text-[#F8BE9F] dark:border-[#E08A63]/30',
] as const;

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function getPersonInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
  if (hasCjk) {
    const clean = trimmed.replace(/\s+/g, '');
    // Use given-name characters for 3+ char Chinese names so family members sharing a surname stay visually distinct
    if (clean.length >= 3) return clean.slice(-2);
    return clean;
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function PersonAvatar({
  name,
  personId,
  size = 'md',
  className,
}: {
  name: string;
  personId?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const paletteIndex = hashSeed(personId || name || 'person') % AVATAR_PALETTES.length;
  const paletteClass = AVATAR_PALETTES[paletteIndex] ?? AVATAR_PALETTES[0];
  const initials = getPersonInitials(name);

  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full border font-semibold tracking-tight select-none',
        paletteClass,
        size === 'xs' && 'h-6 w-6 text-[10px]',
        size === 'sm' && 'h-7 w-7 text-[10px]',
        size === 'md' && 'h-9 w-9 text-xs',
        size === 'lg' && 'h-11 w-11 text-sm',
        className,
      )}
    >
      {initials}
    </span>
  );
}

export type HeroDeltaTone =
  | 'sage'
  | 'coral'
  | 'lavender'
  | 'warning'
  | 'abnormal'
  | 'neutral';

export function HeroStat({
  value,
  unit,
  label,
  delta,
  deltaContext,
  deltaTone = 'sage',
  deltaIcon: DeltaIcon,
  size = 'lg',
  className,
}: {
  value: string | number;
  unit?: string;
  label?: string;
  delta?: string;
  deltaContext?: string;
  deltaTone?: HeroDeltaTone;
  deltaIcon?: LucideIcon;
  size?: 'md' | 'lg' | 'xl';
  className?: string;
}) {
  return (
    <div className={cn('min-w-0', className)}>
      {label && (
        <p className="mb-1 text-xs font-medium text-muted-foreground">{label}</p>
      )}
      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        <span
          className={cn(
            'font-light tracking-[-0.04em] text-foreground tabular-nums leading-none',
            size === 'md' && 'text-3xl',
            size === 'lg' && 'text-4xl sm:text-[42px]',
            size === 'xl' && 'text-5xl sm:text-[54px]',
          )}
        >
          {value}
        </span>
        {unit && (
          <span className="text-sm font-normal text-muted-foreground">{unit}</span>
        )}
      </div>
      {(delta || deltaContext) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          {delta && (
            <span
              className={cn(
                'inline-flex items-center gap-1 font-medium tabular-nums',
                deltaTone === 'sage' && 'text-accent-sage-fg',
                deltaTone === 'coral' && 'text-accent-coral-fg',
                deltaTone === 'lavender' && 'text-accent-lavender-fg',
                deltaTone === 'warning' && 'text-warning',
                deltaTone === 'abnormal' && 'text-destructive',
                deltaTone === 'neutral' && 'text-muted-foreground',
              )}
            >
              {DeltaIcon && (
                <DeltaIcon
                  className="h-3.5 w-3.5 shrink-0 stroke-[1.75]"
                  aria-hidden="true"
                />
              )}
              <span>{delta}</span>
            </span>
          )}
          {deltaContext && (
            <span className="text-muted-foreground">{deltaContext}</span>
          )}
        </div>
      )}
    </div>
  );
}

export function SectionHeader({
  title,
  subtitle,
  action,
  className,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-foreground sm:text-base">
          {title}
        </h2>
        {subtitle && (
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {subtitle}
          </p>
        )}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline' | 'soft';
  size?: 'sm' | 'md' | 'lg';
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-full font-medium transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' && 'h-8 px-3 text-xs',
        size === 'md' && 'h-9 px-4 text-xs sm:text-[13px]',
        size === 'lg' && 'min-h-[44px] px-5 text-sm',
        variant === 'primary' &&
          'bg-primary text-primary-foreground shadow-[0_6px_18px_-8px_rgba(35,30,48,0.5)] hover:bg-primary-hover active:scale-[0.99]',
        variant === 'secondary' &&
          'border border-border bg-surface-subtle text-foreground hover:bg-muted',
        variant === 'soft' &&
          'border border-accent-border bg-accent text-accent-foreground hover:opacity-90',
        variant === 'outline' &&
          'border border-border bg-card text-foreground shadow-[0_2px_8px_-4px_rgba(28,25,42,0.08)] hover:bg-surface-subtle',
        variant === 'ghost' &&
          'text-muted-foreground hover:bg-surface-subtle hover:text-foreground',
        variant === 'danger' &&
          'border border-destructive-border bg-destructive-surface text-destructive hover:opacity-90',
        className,
      )}
      {...props}
    />
  );
}

export function FieldLabel({
  htmlFor,
  children,
  required,
  hint,
}: {
  htmlFor?: string;
  children: ReactNode;
  required?: boolean;
  hint?: string;
}) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-2">
      <label
        htmlFor={htmlFor}
        className="block text-xs font-medium text-foreground"
      >
        {children}
        {required && <span className="ml-0.5 text-destructive">*</span>}
      </label>
      {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
    </div>
  );
}

export const INPUT_CLASS =
  'w-full rounded-xl border border-input bg-card px-3.5 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/70 transition-colors focus:border-accent-lavender focus:outline-none focus:ring-2 focus:ring-accent-lavender/20 disabled:cursor-not-allowed disabled:opacity-60';

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  maxWidthClass = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  maxWidthClass?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#1c1926]/35 p-0 backdrop-blur-[4px] dark:bg-black/60 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className={cn(
          'surface-card max-h-[90vh] w-full overflow-y-auto rounded-t-[26px] border border-border bg-card sm:rounded-[24px]',
          maxWidthClass,
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-border bg-card/95 px-6 py-4 backdrop-blur-xs">
          <div className="min-w-0">
            <h3 className="text-base font-semibold tracking-[-0.015em] text-foreground">
              {title}
            </h3>
            {subtitle && (
              <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭窗口"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground"
          >
            <X className="h-4 w-4 stroke-[1.6]" />
          </button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

export function OfflineBanner({
  title = '未连接本地 healthd / 未上传',
  message,
  onRetry,
  retrying,
  className,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
  retrying?: boolean;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col gap-3 rounded-[18px] border border-warning-border bg-warning-surface px-4 py-3.5 text-warning sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <WifiOff className="mt-0.5 h-4 w-4 shrink-0 stroke-[1.6]" aria-hidden="true" />
        <div className="space-y-0.5">
          <p className="text-xs font-semibold">{title}</p>
          <p className="text-xs opacity-90">{message}</p>
        </div>
      </div>
      {onRetry && (
        <Button
          variant="outline"
          size="sm"
          onClick={onRetry}
          disabled={retrying}
          className="shrink-0 border-warning-border bg-card text-warning hover:bg-warning-surface"
        >
          {retrying ? '重试中...' : '重新连接 / 重试'}
        </Button>
      )}
    </div>
  );
}

export function InlineAlert({
  tone,
  title,
  message,
  className,
}: {
  tone: 'error' | 'warning' | 'info' | 'success';
  title?: string;
  message: string;
  className?: string;
}) {
  const Icon =
    tone === 'error'
      ? AlertCircle
      : tone === 'warning'
        ? AlertTriangle
        : tone === 'success'
          ? CheckCircle2
          : MinusCircle;

  return (
    <div
      role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2.5 rounded-2xl border px-4 py-3 text-xs',
        tone === 'error' &&
          'border-destructive-border bg-destructive-surface text-destructive',
        tone === 'warning' &&
          'border-warning-border bg-warning-surface text-warning',
        tone === 'success' &&
          'border-accent-sage-border bg-accent-sage-soft text-accent-sage-fg',
        tone === 'info' &&
          'border-nodata-border bg-nodata-bg text-nodata-fg',
        className,
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0 stroke-[1.6]" aria-hidden="true" />
      <div className="min-w-0 space-y-0.5">
        {title && <p className="font-semibold">{title}</p>}
        <p className="leading-relaxed">{message}</p>
      </div>
    </div>
  );
}

export function EmptyState({
  icon: Icon = MinusCircle,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center rounded-[22px] border border-dashed border-border bg-surface-subtle/60 px-6 py-10 text-center',
        className,
      )}
    >
      <div className="flex h-11 w-11 items-center justify-center rounded-full border border-nodata-border bg-nodata-bg text-nodata-fg">
        <Icon className="h-5 w-5 stroke-[1.5]" aria-hidden="true" />
      </div>
      <h3 className="mt-3 text-sm font-semibold text-foreground">{title}</h3>
      <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
        {description}
      </p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ThreeDateStrip({
  occurredAt,
  sampledAt,
  sampledTz,
  recordedAt,
}: {
  occurredAt: string;
  sampledAt?: string | null;
  sampledTz?: string | null;
  recordedAt: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
      <span className="inline-flex items-center gap-1">
        <Calendar className="h-3 w-3 shrink-0 stroke-[1.5]" aria-hidden="true" />
        <span>发生日：{formatDate(occurredAt)}</span>
      </span>
      {sampledAt && (
        <span className="inline-flex items-center gap-1">
          <Clock className="h-3 w-3 shrink-0 stroke-[1.5]" aria-hidden="true" />
          <span>
            检测日：{formatDateTime(sampledAt)}
            {sampledTz ? ` (${sampledTz})` : ''}
          </span>
        </span>
      )}
      <span>整理日：{formatDate(recordedAt)}</span>
    </div>
  );
}
