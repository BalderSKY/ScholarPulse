import { useEffect, useRef } from 'react';
import { List, X } from 'lucide-react';
import type { TocHeading } from '../lib/markdown';
import { useAppLanguage } from '../lib/i18n';

interface TocDrawerProps {
  open: boolean;
  headings: TocHeading[];
  activeHeadingId?: string | null;
  headingTranslations?: Readonly<Record<string, string>>;
  onClose: () => void;
  onSelect: (id: string) => void;
}

function cleanTranslatedHeadingLabel(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^\s*#{1,6}\s*/, '')
    .replace(/[`*_]/g, '')
    .trim();
  return cleaned || null;
}

export function TocDrawer({
  open,
  headings,
  activeHeadingId = null,
  headingTranslations,
  onClose,
  onSelect,
}: TocDrawerProps) {
  const { isEn, t } = useAppLanguage();
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open || !activeHeadingId) return;
    const raf = window.requestAnimationFrame(() => {
      activeItemRef.current?.scrollIntoView({ block: 'center', behavior: 'auto' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, activeHeadingId]);

  if (!open) return null;

  return (
    <div
      className="sp-backdrop-in fixed inset-0 z-40 flex items-end justify-center bg-black/45"
      onClick={onClose}
    >
      <div
        data-testid="toc-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t('章节目录', 'Table of Contents')}
        onClick={(e) => e.stopPropagation()}
        className="sp-sheet-up w-full max-w-2xl rounded-t-2xl border-t border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-2xl safe-pb max-h-[72vh] flex flex-col"
      >
        <div className="flex justify-center pt-2 pb-0.5">
          <span className="h-1 w-10 rounded-full bg-[var(--border-strong)]/80" />
        </div>
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border)]">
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

        <nav className="overflow-y-auto px-2.5 py-2 space-y-1">
          {headings.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--text-muted)]">
              {t('本文暂无可导航的二级/三级标题', 'No H2/H3 section headings found in this paper')}
            </p>
          ) : (
            headings.map((heading) => {
              const isActive = heading.id === activeHeadingId;
              const zhTitle = !isEn ? cleanTranslatedHeadingLabel(headingTranslations?.[heading.id]) : null;
              const showDual = Boolean(zhTitle && zhTitle.toLowerCase() !== heading.text.toLowerCase());
              return (
                <button
                  key={heading.id}
                  ref={isActive ? activeItemRef : undefined}
                  type="button"
                  data-testid="toc-item"
                  data-active={isActive ? 'true' : undefined}
                  onClick={() => {
                    onClose();
                    onSelect(heading.id);
                  }}
                  className={`w-full text-left rounded-lg px-3 py-2 text-sm transition-colors flex items-start gap-2 ${
                    heading.level === 3 ? 'pl-6 text-[13px]' : 'font-medium'
                  } ${
                    isActive
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] border-l-[3px] border-[var(--accent)] font-semibold'
                      : 'text-[var(--text)] hover:bg-[var(--surface-muted)]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`mt-1.5 h-1.5 w-1.5 rounded-full shrink-0 ${
                      isActive
                        ? 'bg-[var(--accent)]'
                        : heading.level === 3
                          ? 'bg-[var(--border-strong)]'
                          : 'bg-[var(--text-muted)]/60'
                    }`}
                  />
                  <span className="min-w-0 flex-1 leading-snug">
                    <span className="block break-words">
                      {showDual ? zhTitle : heading.text}
                    </span>
                    {showDual && (
                      <span className="block text-[11px] font-normal text-[var(--text-muted)] truncate mt-0.5">
                        {heading.text}
                      </span>
                    )}
                  </span>
                </button>
              );
            })
          )}
        </nav>
      </div>
    </div>
  );
}
