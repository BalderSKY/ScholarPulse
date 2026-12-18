import { useState } from 'react';
import {
  ChevronDown,
  ExternalLink,
  FileText,
  Flame,
  Github,
  Globe,
  Sparkles,
  Star,
} from 'lucide-react';
import type { PaperItem } from '../types/paper';
import { useAppLanguage } from '../lib/i18n';

interface StudyCardPanelProps {
  paper: PaperItem;
  defaultExpanded?: boolean;
}

export function StudyCardPanel({ paper, defaultExpanded = false }: StudyCardPanelProps) {
  const { t } = useAppLanguage();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const sc = paper.study_card;

  return (
    <section
      data-testid="study-card"
      className="w-full rounded-none sm:rounded-2xl tac-panel !border-x-0 sm:!border-x overflow-hidden"
    >
      <div className="h-[2px] w-full bg-gradient-to-r from-[var(--accent)] via-[var(--accent-secondary)] to-transparent" />
      <button
        type="button"
        data-testid="study-card-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2.5 sm:px-4 sm:py-3 text-left hover:bg-[var(--surface-muted)]/60 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 tac-cut-sm bg-[var(--accent-soft)] border border-[var(--accent)]/40 px-2 py-0.5 text-[11px] font-mono font-bold text-[var(--accent-text)] shrink-0">
            <Sparkles className="w-3.5 h-3.5" />
            {t('BRIEFING · 5分钟精读卡', '5-MIN STUDY BRIEFING')}
          </span>
          <span className="text-[11px] font-mono text-[var(--text-muted)] truncate">
            SCORE {paper.metrics.relevance_score.toFixed(1)} · ▲ {paper.metrics.upvotes}
          </span>
        </div>
        <span className="shrink-0 text-[var(--text-muted)]">
          <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`} />
        </span>
      </button>

      {expanded && (
        <div
          data-testid="study-card-body"
          className="sp-panel-expand px-3 pb-3.5 pt-2 sm:px-4 sm:pb-4 sm:pt-1 space-y-3 text-sm border-t border-[var(--border)]"
        >
          {/* One-liner */}
          <div className="rounded-xl bg-[var(--accent-soft)] px-3 py-2.5 text-[13.5px] font-medium leading-relaxed text-[var(--accent-text)]">
            {sc.one_liner_zh}
          </div>

          {/* Pain point */}
          <div className="space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              {t('痛点', 'Problem')}
            </h3>
            <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              {sc.pain_point}
            </p>
          </div>

          {/* Core method */}
          <div className="space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              {t('核心方法', 'Core Method')}
            </h3>
            <ul className="space-y-1.5 pl-4 list-disc text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              {sc.core_method.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </div>

          {/* Key results */}
          <div className="space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              {t('实验结论', 'Key Results')}
            </h3>
            <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              {sc.key_results}
            </p>
          </div>

          {/* Limitations */}
          <div className="space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              {t('局限性', 'Limitations')}
            </h3>
            <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              {sc.limitations}
            </p>
          </div>

          {/* Why read */}
          <div className="space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              {t('为什么读', 'Why Read')}
            </h3>
            <p className="text-[13.5px] leading-relaxed text-[var(--text)] font-medium">
              {sc.why_read}
            </p>
          </div>

          {/* External quick links */}
          <div className="pt-2 border-t border-[var(--border)] flex flex-wrap gap-2">
            {paper.links.hf_url && (
              <a
                href={paper.links.hf_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent)]"
              >
                <Flame className="w-3.5 h-3.5" />
                HF Paper
                <ExternalLink className="w-3 h-3 opacity-70" />
              </a>
            )}
            {paper.links.arxiv_url && (
              <a
                href={paper.links.arxiv_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent)]"
              >
                arXiv
                <ExternalLink className="w-3 h-3 opacity-70" />
              </a>
            )}
            {paper.links.pdf_url && (
              <a
                href={paper.links.pdf_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent)]"
              >
                <FileText className="w-3.5 h-3.5" />
                PDF
              </a>
            )}
            {paper.links.primary_url && !paper.links.hf_url && !paper.links.arxiv_url && (
              <a
                href={paper.links.primary_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-text)] hover:opacity-90"
              >
                {t('原文链接', 'Source')}
                <ExternalLink className="w-3 h-3 opacity-80" />
              </a>
            )}
            {paper.links.discussion_url && paper.links.discussion_url !== paper.links.hf_url && (
              <a
                href={paper.links.discussion_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-orange-500/35 bg-orange-500/10 px-2.5 py-1.5 text-xs font-medium text-orange-400 hover:opacity-90"
              >
                HN 讨论
                <ExternalLink className="w-3 h-3 opacity-80" />
              </a>
            )}
            {paper.links.github_repo && (
              <a
                href={paper.links.github_repo}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent)]"
              >
                <Github className="w-3.5 h-3.5" />
                GitHub
                <span className="inline-flex items-center gap-0.5 text-[11px] opacity-80">
                  <Star className="w-3 h-3" />
                  {paper.metrics.github_stars}
                </span>
              </a>
            )}
            {paper.links.project_page && (
              <a
                href={paper.links.project_page}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent)]"
              >
                <Globe className="w-3.5 h-3.5" />
                {t('主页', 'Homepage')}
              </a>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
