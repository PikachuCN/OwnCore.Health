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
import { useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { formatDate, formatDateTime } from '@/lib/format';
import type { BodyRegionStatus } from '@/lib/types';
import { cn } from '@/lib/utils';

export type PillTone =
  | 'teal'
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
        tone === 'teal' &&
          'border-accent-border bg-accent text-accent-foreground',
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
      <Icon className="h-3.5 w-3.5 shrink-0 stroke-[1.75]" aria-hidden="true" />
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
          tone="teal"
          icon={FileText}
          label="有关联记录"
        />
      );
    case 'no_data':
    default:
      // Medical safety redline: no_data MUST be neutral gray, NEVER green!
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
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'rounded-xl border border-border bg-card text-card-foreground',
        className,
      )}
    >
      {children}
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
        <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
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
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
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
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' && 'h-8 px-2.5 text-xs',
        size === 'md' && 'h-9 px-3.5 text-xs sm:text-[13px]',
        size === 'lg' && 'min-h-[44px] px-4 text-sm',
        variant === 'primary' &&
          'bg-primary text-primary-foreground hover:bg-primary-hover',
        variant === 'secondary' &&
          'border border-border bg-surface-subtle text-foreground hover:bg-muted',
        variant === 'outline' &&
          'border border-border bg-card text-foreground hover:bg-surface-subtle',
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
}: {
  htmlFor?: string;
  children: ReactNode;
  required?: boolean;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className="mb-1.5 block text-xs font-medium text-foreground"
    >
      {children}
      {required && <span className="ml-0.5 text-destructive">*</span>}
    </label>
  );
}

export const INPUT_CLASS =
  'w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 transition-colors focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-60';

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
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className={cn(
          'max-h-[90vh] w-full overflow-y-auto rounded-t-2xl border border-border bg-card shadow-xl sm:rounded-xl',
          maxWidthClass,
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-border bg-card px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold tracking-tight text-foreground">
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
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground"
          >
            <X className="h-4 w-4 stroke-[1.75]" />
          </button>
        </div>
        <div className="p-5">{children}</div>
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
        'flex flex-col gap-3 rounded-xl border border-warning-border bg-warning-surface px-4 py-3 text-warning sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <WifiOff className="mt-0.5 h-4 w-4 shrink-0 stroke-[1.75]" aria-hidden="true" />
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
        'flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs',
        tone === 'error' &&
          'border-destructive-border bg-destructive-surface text-destructive',
        tone === 'warning' &&
          'border-warning-border bg-warning-surface text-warning',
        tone === 'success' &&
          'border-accent-border bg-accent text-accent-foreground',
        tone === 'info' &&
          'border-nodata-border bg-nodata-bg text-nodata-fg',
        className,
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0 stroke-[1.75]" aria-hidden="true" />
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
        'flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-surface-subtle/50 px-6 py-10 text-center',
        className,
      )}
    >
      <div className="flex h-10 w-10 items-center justify-center rounded-full border border-nodata-border bg-nodata-bg text-nodata-fg">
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
