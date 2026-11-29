import {
  AlertCircle,
  Download,
  FileText,
  Hash,
  Loader2,
  Shield,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, InlineAlert, StatusPill } from '@/components/ui';
import { ApiError, fetchAttachmentBlob } from '@/lib/api';
import {
  attributionRoleLabel,
  formatBytes,
  formatDate,
} from '@/lib/format';
import type { SourceViewerTarget } from '@/lib/types';

interface LoadedAttachment {
  blobUrl: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string | null;
  filename: string;
  textContent: string | null;
}

export function SourceViewerDrawer({
  target,
  onClose,
}: {
  target: SourceViewerTarget | null;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<LoadedAttachment | null>(null);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  useEffect(() => {
    if (!target) {
      setLoaded(null);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let createdUrl: string | null = null;

    setLoading(true);
    setError(null);
    setLoaded(null);

    fetchAttachmentBlob(target.personId, target.attachmentId, controller.signal)
      .then(async (res) => {
        if (controller.signal.aborted) return;
        createdUrl = URL.createObjectURL(res.blob);
        const isPlainText =
          res.mimeType.startsWith('text/') && res.mimeType !== 'text/html';
        const textContent = isPlainText ? await res.blob.text() : null;
        if (controller.signal.aborted) {
          URL.revokeObjectURL(createdUrl);
          createdUrl = null;
          return;
        }
        setLoaded({
          blobUrl: createdUrl,
          mimeType: res.mimeType,
          sizeBytes: res.blob.size,
          sha256: res.sha256,
          filename: res.filename || target.filename || `${target.attachmentId}.bin`,
          textContent,
        });
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoading(false);
        if (err instanceof ApiError) {
          if (err.status === 403) {
            setError('无权访问该原件附件（缺少该档案的有效授权或原件阅读权限）。');
          } else if (err.status === 404) {
            setError('原件附件不存在或不在当前档案作用域内。');
          } else {
            setError(err.message);
          }
        } else {
          setError('加载私有原件失败，请稍后重试。');
        }
      });

    return () => {
      controller.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [target]);

  if (!target) return null;

  const isImage = loaded?.mimeType.startsWith('image/') ?? false;
  const isPdf = loaded?.mimeType === 'application/pdf';
  const isAudio = loaded?.mimeType.startsWith('audio/') ?? false;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="私有原件回看"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-2xl flex-col border-l border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone="teal" icon={Shield} label="鉴权私有原件流" />
              {target.attributionRole && (
                <StatusPill
                  tone="neutral"
                  icon={FileText}
                  label={attributionRoleLabel(target.attributionRole)}
                />
              )}
              {target.pageNumber != null && (
                <span className="rounded border border-border bg-surface-subtle px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                  第 {target.pageNumber} 页
                </span>
              )}
            </div>
            <h2 className="truncate text-base font-semibold text-foreground">
              {target.title}
            </h2>
            <p className="truncate text-xs text-muted-foreground tabular-nums">
              {loaded?.filename ?? target.filename ?? target.attachmentId}
              {target.occurredAt ? ` · 发生日 ${formatDate(target.occurredAt)}` : ''}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭原件回看"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground"
          >
            <X className="h-4 w-4 stroke-[1.75]" />
          </button>
        </div>

        {/* SourceRef metadata strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-subtle/60 px-5 py-2.5 text-[11px] text-muted-foreground tabular-nums">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {target.sourceRefId && (
              <span>
                溯源锚点：<code className="font-mono text-foreground">{target.sourceRefId}</code>
              </span>
            )}
            {loaded && (
              <>
                <span>类型：{loaded.mimeType}</span>
                <span>大小：{formatBytes(loaded.sizeBytes)}</span>
              </>
            )}
            {loaded?.sha256 && (
              <span className="inline-flex items-center gap-1">
                <Hash className="h-3 w-3 stroke-[1.5]" />
                <code className="font-mono">{loaded.sha256.slice(0, 14)}...</code>
              </span>
            )}
          </div>

          {loaded && (
            <a
              href={loaded.blobUrl}
              download={loaded.filename}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-surface-subtle"
            >
              <Download className="h-3.5 w-3.5 stroke-[1.75]" />
              <span>下载原件</span>
            </a>
          )}
        </div>

        {/* Preview body */}
        <div className="flex-1 overflow-auto bg-background p-5">
          {loading && (
            <div className="flex h-64 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
              <span>正在经 Bearer 鉴权流式拉取原件...</span>
            </div>
          )}

          {error && (
            <InlineAlert
              tone="error"
              title="无法预览原件"
              message={error}
            />
          )}

          {loaded && !loading && !error && (
            <div className="space-y-3">
              {isImage ? (
                <div className="overflow-hidden rounded-xl border border-border bg-card p-3">
                  <img
                    src={loaded.blobUrl}
                    alt={target.title}
                    className="mx-auto max-h-[68vh] w-auto max-w-full rounded object-contain"
                  />
                </div>
              ) : isPdf ? (
                <div className="h-[70vh] overflow-hidden rounded-xl border border-border bg-card">
                  <iframe
                    src={loaded.blobUrl}
                    title={target.title}
                    className="h-full w-full border-0"
                  />
                </div>
              ) : isAudio ? (
                <div className="rounded-xl border border-border bg-card p-5">
                  <p className="mb-3 text-xs font-medium text-foreground">
                    已取得同意的私有录音原件
                  </p>
                  <audio controls src={loaded.blobUrl} className="w-full" />
                </div>
              ) : loaded.textContent !== null ? (
                <pre className="overflow-x-auto rounded-xl border border-border bg-card p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                  {loaded.textContent}
                </pre>
              ) : (
                <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-card px-6 py-12 text-center">
                  <AlertCircle className="h-6 w-6 text-muted-foreground stroke-[1.5]" />
                  <p className="mt-2 text-sm font-medium text-foreground">
                    当前文件格式不支持内嵌预览（{loaded.mimeType}）
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    您可以通过右上角「下载原件」按钮在本地安全查看。
                  </p>
                  <div className="mt-4">
                    <a
                      href={loaded.blobUrl}
                      download={loaded.filename}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground hover:bg-primary-hover"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>下载原件</span>
                    </a>
                  </div>
                </div>
              )}

              <p className="text-[11px] text-muted-foreground">
                隐私保护说明：原件通过带认证请求头的一次性内存对象（Blob URL）渲染，响应头标注 <code className="font-mono">private, no-store</code>，关闭抽屉或切换成员时立即销毁。
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-border bg-card px-5 py-3">
          <Button variant="secondary" onClick={onClose}>
            关闭
          </Button>
        </div>
      </div>
    </div>
  );
}
