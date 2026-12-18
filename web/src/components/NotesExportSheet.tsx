import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Bookmark, Check, Copy, Download, Quote, StickyNote, Trash2, X } from 'lucide-react';
import type { PaperItem } from '../types/paper';
import type { StructuredNoteRecord } from '../studio/contracts';
import {
  buildExportMarkdown,
  copyTextToClipboard,
  downloadTextFile,
} from '../lib/exportMarkdown';
import { useAppLanguage } from '../lib/i18n';

interface NotesExportSheetProps {
  open: boolean;
  paper: PaperItem;
  isBookmarked: boolean;
  initialNote: string;
  structuredNotes?: StructuredNoteRecord[];
  onClose: () => void;
  onToggleBookmark: () => void;
  onSaveNote: (content: string) => Promise<void>;
  onDeleteStructuredNote?: (noteId: string) => Promise<void>;
}

export function NotesExportSheet({
  open,
  paper,
  isBookmarked,
  initialNote,
  structuredNotes = [],
  onClose,
  onToggleBookmark,
  onSaveNote,
  onDeleteStructuredNote,
}: NotesExportSheetProps) {
  const { isEn, t } = useAppLanguage();
  const [note, setNote] = useState(initialNote);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [copied, setCopied] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setNote(initialNote);
  }, [initialNote, paper.id]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!open) return null;

  const scheduleSave = (value: string) => {
    setSaveStatus('saving');
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(async () => {
      await onSaveNote(value);
      setSaveStatus('saved');
    }, 350);
  };

  const handleNoteChange = (value: string) => {
    setNote(value);
    scheduleSave(value);
  };

  const handleBlur = async () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    await onSaveNote(note);
    setSaveStatus('saved');
  };

  const handleCopyMarkdown = async () => {
    const md = buildExportMarkdown(paper, note);
    const ok = await copyTextToClipboard(md);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleDownloadMarkdown = () => {
    const md = buildExportMarkdown(paper, note);
    downloadTextFile(`${paper.id}-paperpulse.md`, md);
    setDownloaded(true);
    setTimeout(() => setDownloaded(false), 2000);
  };

  return (
    <div
      className="sp-backdrop-in fixed inset-0 z-40 flex items-end justify-center bg-black/45 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        data-testid="notes-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="笔记与导出"
        onClick={(e) => e.stopPropagation()}
        className="sp-sheet-up w-full max-w-2xl rounded-t-2xl border-t border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-2xl safe-pb"
      >
        <div className="flex justify-center pt-2 pb-0.5">
          <span className="h-1 w-10 rounded-full bg-[var(--border-strong)]/80" />
        </div>
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border)]">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
            <StickyNote className="w-4 h-4 text-[var(--accent)]" />
            <span>{t('笔记与 Markdown 导出', 'Notes & Markdown Export')}</span>
          </div>
          <button
            type="button"
            data-testid="notes-sheet-close"
            onClick={onClose}
            aria-label={t('关闭笔记面板', 'Close notes panel')}
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 max-h-[78vh] overflow-y-auto">
          {/* Bookmark status bar */}
          <div className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 px-3 py-2.5">
            <div className="min-w-0 pr-2">
              <p className="text-xs font-medium text-[var(--text)] truncate">
                {isEn ? paper.title_en : paper.title_zh}
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                {t('本地 IndexedDB 持久化，支持离线查阅', 'Saved locally in IndexedDB for offline access')}
              </p>
            </div>
            <button
              type="button"
              data-testid="reader-bookmark-btn"
              onClick={onToggleBookmark}
              className={`shrink-0 inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                isBookmarked
                  ? 'bg-[var(--accent)] text-[var(--btn-accent-text)]'
                  : 'border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]'
              }`}
            >
              <Bookmark className="w-3.5 h-3.5" fill={isBookmarked ? 'currentColor' : 'none'} />
              <span>{isBookmarked ? t('已收藏', 'Saved') : t('收藏', 'Save')}</span>
            </button>
          </div>

          {/* Note editor */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="paper-note-editor"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                {t('个人精读笔记（自动保存）', 'Personal Reading Notes (Auto-saved)')}
              </label>
              <span
                data-testid="note-save-status"
                className="text-[11px] text-[var(--text-muted)]"
              >
                {saveStatus === 'saving'
                  ? t('正在保存...', 'Saving...')
                  : saveStatus === 'saved'
                    ? t('已自动保存到本地', 'Auto-saved locally')
                    : ''}
              </span>
            </div>
            <textarea
              id="paper-note-editor"
              data-testid="note-textarea"
              rows={5}
              value={note}
              onChange={(e) => handleNoteChange(e.target.value)}
              onBlur={handleBlur}
              placeholder={t(
                '记录你的核心启发、可复用思路或复现注意事项（导出 Markdown 时会自动附带）...',
                'Jot down key takeaways, ideas, or reproduction notes (included in Markdown export)...',
              )}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 resize-none"
            />
          </div>

          {/* Captured Paragraph Highlights & Multi-Card Notes for this paper */}
          {structuredNotes.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--text-secondary)]">
                  本篇段落摘录 / 卡片（{structuredNotes.length}）
                </span>
                <Link
                  to="/studio?tab=notes"
                  onClick={onClose}
                  className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[var(--accent-text)]"
                >
                  <span>去笔记中心</span>
                  <ArrowUpRight className="w-3 h-3" />
                </Link>
              </div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {structuredNotes.map((sn) => (
                  <div
                    key={sn.id}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11.5px] flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      {sn.quote && (
                        <p className="text-[var(--reader-orig-text)] line-clamp-2 flex items-start gap-1">
                          <Quote className="w-3 h-3 shrink-0 mt-0.5 text-amber-400" />
                          <span>{sn.quote}</span>
                        </p>
                      )}
                      {sn.bodyMarkdown && (
                        <p className="text-[var(--text-secondary)] line-clamp-2">{sn.bodyMarkdown}</p>
                      )}
                    </div>
                    {onDeleteStructuredNote && (
                      <button
                        type="button"
                        aria-label="删除摘录"
                        onClick={() => void onDeleteStructuredNote(sn.id)}
                        className="rounded p-1 text-rose-400 hover:bg-rose-500/10 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Export actions */}
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              data-testid="copy-markdown-btn"
              onClick={handleCopyMarkdown}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm font-medium text-[var(--text)] hover:bg-[var(--surface-muted)] transition-colors"
            >
              {copied ? (
                <Check className="w-4 h-4 text-emerald-500" />
              ) : (
                <Copy className="w-4 h-4 text-[var(--accent)]" />
              )}
              <span>{copied ? t('已复制 Markdown', 'Copied Markdown') : t('复制 Markdown', 'Copy Markdown')}</span>
            </button>

            <button
              type="button"
              data-testid="export-markdown-btn"
              onClick={handleDownloadMarkdown}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2.5 text-sm font-medium text-[var(--btn-accent-text)] hover:bg-[var(--accent-hover)] transition-colors"
            >
              {downloaded ? <Check className="w-4 h-4" /> : <Download className="w-4 h-4" />}
              <span>{downloaded ? t('已开始下载', 'Downloading...') : t('下载 .md', 'Download .md')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
