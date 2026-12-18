import {
  BookOpen,
  Code2,
  ExternalLink,
  FileText,
  GitFork,
  Globe,
  Loader2,
  RefreshCw,
  Scale,
  Sparkles,
  Star,
  TrendingUp,
} from 'lucide-react';
import type { PaperItem } from '../types/paper';
import { safeExternalHttpUrl } from '../lib/markdown';
import { REPO_CATEGORY_META } from '../studio';

export interface RepoIntelCardPanelProps {
  paper: PaperItem;
  refreshingReadme?: boolean;
  onRefreshReadme?: () => void;
}

function formatCompactCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return String(n);
}

export function RepoIntelCardPanel({
  paper,
  refreshingReadme = false,
  onRefreshReadme,
}: RepoIntelCardPanelProps) {
  const card = paper.repo_card;
  if (!card) return null;

  const catMeta = REPO_CATEGORY_META[card.category] ?? REPO_CATEGORY_META.general;
  const githubUrl =
    safeExternalHttpUrl(paper.links.github_repo) ?? `https://github.com/${encodeURI(card.full_name)}`;
  const safeArxivUrl = safeExternalHttpUrl(card.arxiv_url);
  const safePaperUrl = safeExternalHttpUrl(card.paper_url);
  const safeHomepage = safeExternalHttpUrl(card.homepage);
  const deltaLabel =
    card.delta_window === 'daily'
      ? '今日'
      : card.delta_window === 'weekly'
        ? '本周'
        : card.delta_window === 'monthly'
          ? '本月'
          : '近期';

  return (
    <section
      data-testid="repo-intel-card"
      className="w-full rounded-none sm:rounded-2xl border-t border-b border-x-0 sm:border-x border-[var(--border-strong)] bg-[var(--surface)] px-3 py-3 sm:p-4 space-y-3 shadow-sm"
    >
      {/* Top Row: Category + Repo Slug + Refresh README */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${catMeta.tone}`}
          >
            <Sparkles className="w-3 h-3 shrink-0" />
            <span>{catMeta.label}</span>
          </span>
          {card.has_lean_blueprint && (
            <span className="inline-flex items-center gap-1 rounded-md border border-indigo-500/45 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-mono font-bold text-indigo-300">
              Lean 4 Blueprint
            </span>
          )}
          <span className="font-mono text-[11.5px] font-bold text-[var(--text-secondary)] truncate">
            {card.full_name}
          </span>
        </div>

        {onRefreshReadme && (
          <button
            type="button"
            data-testid="refresh-github-readme-btn"
            disabled={refreshingReadme}
            onClick={onRefreshReadme}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-text)] disabled:opacity-60 active:scale-95 transition-transform"
          >
            {refreshingReadme ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>{refreshingReadme ? '拉取 README...' : '拉取最新 README.md'}</span>
          </button>
        )}
      </div>

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/70 px-2.5 py-2">
          <div className="text-[10px] font-mono text-[var(--text-muted)] flex items-center gap-1">
            <Star className="w-3 h-3 text-amber-400" />
            <span>STARS</span>
          </div>
          <div className="mt-0.5 text-[14px] font-extrabold font-mono text-[var(--text)]">
            {formatCompactCount(card.stars)}
            {card.stars_delta && card.stars_delta > 0 ? (
              <span className="ml-1.5 text-[10.5px] font-bold text-emerald-400">
                +{formatCompactCount(card.stars_delta)} {deltaLabel}
              </span>
            ) : null}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/70 px-2.5 py-2">
          <div className="text-[10px] font-mono text-[var(--text-muted)] flex items-center gap-1">
            <GitFork className="w-3 h-3 text-cyan-400" />
            <span>FORKS</span>
          </div>
          <div className="mt-0.5 text-[14px] font-extrabold font-mono text-[var(--text)]">
            {formatCompactCount(card.forks)}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/70 px-2.5 py-2">
          <div className="text-[10px] font-mono text-[var(--text-muted)] flex items-center gap-1">
            <Code2 className="w-3 h-3 text-violet-400" />
            <span>LANGUAGE</span>
          </div>
          <div className="mt-0.5 text-[13px] font-bold text-[var(--text)] truncate">
            {card.language ?? 'Multi / Docs'}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/70 px-2.5 py-2">
          <div className="text-[10px] font-mono text-[var(--text-muted)] flex items-center gap-1">
            <Scale className="w-3 h-3 text-emerald-400" />
            <span>LICENSE</span>
          </div>
          <div className="mt-0.5 text-[13px] font-bold font-mono text-[var(--text)] truncate">
            {card.license ?? 'See Repo'}
          </div>
        </div>
      </div>

      {/* Action Links Row: GitHub / arXiv / PDF / Homepage */}
      <div className="flex flex-wrap items-center gap-1.5">
        <a
          href={githubUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-muted)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--text)] hover:border-[var(--accent)]"
        >
          <TrendingUp className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>GitHub 仓库</span>
          <ExternalLink className="w-3 h-3 opacity-70" />
        </a>

        {safeArxivUrl && (
          <a
            href={safeArxivUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-2.5 py-1 text-[11.5px] font-semibold text-cyan-300"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>关联 arXiv 论文</span>
            <ExternalLink className="w-3 h-3 opacity-70" />
          </a>
        )}

        {safePaperUrl && safePaperUrl !== safeArxivUrl && (
          <a
            href={safePaperUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-violet-500/45 bg-violet-500/15 px-2.5 py-1 text-[11.5px] font-semibold text-violet-300"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>论文 / PDF</span>
            <ExternalLink className="w-3 h-3 opacity-70" />
          </a>
        )}

        {safeHomepage && safeHomepage !== githubUrl && (
          <a
            href={safeHomepage}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)]"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>项目主页 / Blueprint</span>
            <ExternalLink className="w-3 h-3 opacity-70" />
          </a>
        )}
      </div>

      {/* Topics */}
      {card.topics && card.topics.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          {card.topics.slice(0, 8).map((t) => (
            <span
              key={t}
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]"
            >
              #{t}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
