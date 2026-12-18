import { AlertCircle, AlertTriangle, CheckCircle2, Info, RotateCcw, X } from 'lucide-react';

export type ActionToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ActionToastProps {
  message: string;
  tone?: ActionToastTone;
  testId?: string;
  onUndo?: () => void;
  undoLabel?: string;
  onDismiss?: () => void;
}

const TONE_STYLE: Record<
  ActionToastTone,
  { border: string; iconBg: string; iconColor: string }
> = {
  success: {
    border: 'border-[var(--tone-good-border)]',
    iconBg: 'bg-[var(--tone-good-bg)]',
    iconColor: 'text-[var(--tone-good-text)]',
  },
  warning: {
    border: 'border-[var(--tone-warn-border)]',
    iconBg: 'bg-[var(--tone-warn-bg)]',
    iconColor: 'text-[var(--tone-warn-text)]',
  },
  error: {
    border: 'border-[var(--tone-danger-border)]',
    iconBg: 'bg-[var(--tone-danger-bg)]',
    iconColor: 'text-[var(--tone-danger-text)]',
  },
  info: {
    border: 'border-[var(--tone-info-border)]',
    iconBg: 'bg-[var(--tone-info-bg)]',
    iconColor: 'text-[var(--tone-info-text)]',
  },
};

export function ActionToast({
  message,
  tone = 'info',
  testId,
  onUndo,
  undoLabel = '撤销',
  onDismiss,
}: ActionToastProps) {
  const style = TONE_STYLE[tone];
  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'warning'
        ? AlertTriangle
        : tone === 'error'
          ? AlertCircle
          : Info;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={testId}
      className={`animate-sp-toast fixed bottom-4 left-3 right-16 z-40 mx-auto max-w-md flex items-center gap-2 rounded-2xl border ${style.border} bg-[var(--surface-elevated)] px-3 py-2.5 text-xs shadow-xl`}
    >
      <span
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${style.iconBg} ${style.iconColor}`}
      >
        <Icon className="h-3.5 w-3.5" />
      </span>
      <span className="flex-1 min-w-0 font-medium text-[var(--text)] leading-snug break-words">
        {message}
      </span>
      {onUndo && (
        <button
          type="button"
          onClick={onUndo}
          className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-2.5 py-1 text-[11px] font-bold text-[var(--btn-accent-text)] active:scale-95 transition-transform"
        >
          <RotateCcw className="h-3 w-3" />
          <span>{undoLabel}</span>
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭提示"
          className="shrink-0 rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
