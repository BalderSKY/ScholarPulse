import { List, X } from 'lucide-react';
import type { TocHeading } from '../lib/markdown';
import { useAppLanguage } from '../lib/i18n';

interface TocDrawerProps {
  open: boolean;
  headings: TocHeading[];
  onClose: () => void;
  onSelect: (id: string) => void;
}

export function TocDrawer({ open, headings, onClose, onSelect }: TocDrawerProps) {
  const { t } = useAppLanguage();
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/45 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        data-testid="toc-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t('章节目录', 'Table of Contents')}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface-elevated)] shadow-2xl safe-pb max-h-[70vh] flex flex-col"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
            <List className="w-4 h-4 text-[var(--accent)]" />
            <span>{t('文章目录', 'Outline')}</span>
            <span className="text-xs font-normal text-[var(--text-muted)]">
              ({headings.length})
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('关闭目录', 'Close outline')}
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="overflow-y-auto px-3 py-2 space-y-1">
          {headings.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--text-muted)]">
              {t('本文暂无可导航的二级/三级标题', 'No H2/H3 section headings found in this paper')}
            </p>
          ) : (
            headings.map((heading) => (
              <button
                key={heading.id}
                type="button"
                data-testid="toc-item"
                onClick={() => {
                  onSelect(heading.id);
                  onClose();
                }}
                className={`w-full text-left rounded-lg px-3 py-2 text-sm transition-colors hover:bg-[var(--surface-muted)] ${
                  heading.level === 3
                    ? 'pl-7 text-[13px] text-[var(--text-secondary)]'
                    : 'font-medium text-[var(--text)]'
                }`}
              >
                {heading.text}
              </button>
            ))
          )}
        </nav>
      </div>
    </div>
  );
}
