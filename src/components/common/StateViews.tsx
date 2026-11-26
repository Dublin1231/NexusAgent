import React from 'react';
import { AlertCircle, Inbox, RefreshCw } from 'lucide-react';

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  className = '',
}) => (
  <div
    className={`flex flex-col items-center justify-center text-center py-14 px-6 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] ${className}`}
  >
    <div className="w-10 h-10 rounded-[10px] bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] flex items-center justify-center mb-3">
      {icon || <Inbox className="w-5 h-5" />}
    </div>
    <h3 className="text-[14px] font-semibold text-[var(--color-text)]">{title}</h3>
    {description && (
      <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-1 max-w-[360px] leading-relaxed">
        {description}
      </p>
    )}
    {actionLabel && onAction && (
      <button
        type="button"
        onClick={onAction}
        className="mt-4 h-8 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] transition-colors cursor-pointer"
      >
        {actionLabel}
      </button>
    )}
  </div>
);

interface ErrorCardProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export const ErrorCard: React.FC<ErrorCardProps> = ({
  title = '操作未能完成',
  message,
  onRetry,
  retryLabel = '重试',
  className = '',
}) => (
  <div
    className={`rounded-[10px] border border-[var(--color-danger)]/25 bg-[var(--color-danger-bg)] px-4 py-3 text-[13px] flex items-start justify-between gap-3 ${className}`}
  >
    <div className="flex items-start gap-2.5 min-w-0">
      <AlertCircle className="w-4 h-4 text-[var(--color-danger)] shrink-0 mt-0.5" />
      <div className="min-w-0">
        <div className="font-medium text-[var(--color-text)]">{title}</div>
        <p className="text-[12px] text-[var(--color-text-secondary)] mt-0.5 break-words">{message}</p>
      </div>
    </div>
    {onRetry && (
      <button
        type="button"
        onClick={onRetry}
        className="h-7 px-2.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] flex items-center gap-1 shrink-0 cursor-pointer"
      >
        <RefreshCw className="w-3 h-3" />
        <span>{retryLabel}</span>
      </button>
    )}
  </div>
);

interface LoadingSkeletonProps {
  rows?: number;
  className?: string;
}

export const LoadingSkeleton: React.FC<LoadingSkeletonProps> = ({
  rows = 4,
  className = '',
}) => (
  <div className={`space-y-2.5 ${className}`} aria-busy="true" aria-label="加载中">
    {Array.from({ length: rows }).map((_, i) => (
      <div
        key={i}
        className="h-12 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-muted)]/60 animate-pulse"
      />
    ))}
  </div>
);
