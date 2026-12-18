import { memo, useRef, useState, type MouseEvent, type TouchEvent } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  FileText,
  Flame,
  MessageSquare,
  Sparkles,
  Star,
  Zap,
} from 'lucide-react';
import type { IndexPaperSummary } from '../types/paper';
import type { MatchedTopicBadge, ReadingQueueStatus } from '../studio/contracts';
import { STUDY_DESIGN_META, REPO_CATEGORY_META } from '../studio';
import { getEffectiveBreakdown, ITEM_TYPE_META, sourceShortLabel } from '../lib/ranking';
import { resolveFullTextCapability } from '../lib/feedTags';
import { hapticSuccess, hapticTap } from '../lib/haptics';
import { useAppLanguage } from '../lib/i18n';

interface PaperCardProps {
  paper: IndexPaperSummary;
  enterIndex?: number;
  weightedScore?: number;
  matchedTopics?: MatchedTopicBadge[];
  translatedTitle?: string;
  showTranslatedTitle?: boolean;
  isBookmarked: boolean;
  isRead: boolean;
  progress: number;
  readingStatus?: ReadingQueueStatus | null;
  onOpen: (paperId: string) => void;
  onToggleBookmark: (paper: IndexPaperSummary) => void;
  onToggleLater?: (paper: IndexPaperSummary, nextLater: boolean) => void;
  onToggleRead?: (paper: IndexPaperSummary, nextRead: boolean) => void;
  onTagClick?: (tag: string) => void;
  onQuickMuteTag?: (label: string, keywords: string[]) => void;
}

type CardRarity = 'SSR' | 'SR' | 'R';

function resolveCardRarity(score: number, paper: IndexPaperSummary): CardRarity {
  const sourceCount = paper.metrics.source_count ?? paper.sources?.length ?? 1;
  if (score >= 8.8 || paper.metrics.upvotes >= 80 || sourceCount >= 3) return 'SSR';
  if (score >= 7.8 || paper.metrics.upvotes >= 35 || sourceCount >= 2) return 'SR';
  return 'R';
}

const RARITY_STYLES: Record<
  CardRarity,
  {
    rail: string;
    badgeBg: string;
    badgeText: string;
    glowClass: string;
    borderHover: string;
  }
> = {
  SSR: {
    rail: 'bg-gradient-to-b from-amber-300 via-amber-500 to-orange-600',
    badgeBg: 'var(--ssr-soft)',
    badgeText: 'var(--ssr-text)',
    glowClass: 'tac-glow-ssr',
    borderHover: 'hover:border-amber-400/70',
  },
  SR: {
    rail: 'bg-gradient-to-b from-fuchsia-400 via-purple-500 to-indigo-500',
    badgeBg: 'var(--sr-soft)',
    badgeText: 'var(--sr-text)',
    glowClass: 'tac-glow-sr',
    borderHover: 'hover:border-purple-400/70',
  },
  R: {
    rail: 'bg-gradient-to-b from-cyan-300 via-cyan-500 to-blue-600',
    badgeBg: 'var(--accent-soft)',
    badgeText: 'var(--accent-text)',
    glowClass: '',
    borderHover: 'hover:border-[var(--accent)]/60',
  },
};

export const PaperCard = memo(function PaperCard({
  paper,
  enterIndex,
  weightedScore,
  matchedTopics,
  translatedTitle,
  showTranslatedTitle = true,
  isBookmarked,
  isRead,
  progress,
  onOpen,
  onToggleBookmark,
  onToggleRead,
  onTagClick,
  onQuickMuteTag,
}: PaperCardProps) {
  const { isEn, t } = useAppLanguage();
  const [scoreExpanded, setScoreExpanded] = useState(false);
  const articleRef = useRef<HTMLElement | null>(null);
  const swipeBackdropRef = useRef<HTMLDivElement | null>(null);
  const swipeOffsetRef = useRef(0);
  const swipeRef = useRef<{ startX: number; startY: number; locked: 'x' | 'y' | null }>({
    startX: 0,
    startY: 0,
    locked: null,
  });

  const applySwipeTransform = (offset: number, animateReset = false) => {
    swipeOffsetRef.current = offset;
    const el = articleRef.current;
    if (el) {
      el.style.transition = animateReset ? 'transform 180ms ease-out' : 'none';
      el.style.transform = offset === 0 ? '' : `translate3d(${offset}px, 0, 0)`;
    }
    const backdrop = swipeBackdropRef.current;
    if (backdrop) {
      if (offset === 0) {
        backdrop.style.display = 'none';
      } else {
        backdrop.style.display = 'flex';
        backdrop.style.justifyContent = offset > 0 ? 'flex-start' : 'flex-end';
        backdrop.style.backgroundColor =
          offset > 0 ? 'var(--accent-soft)' : 'rgba(16, 185, 129, 0.2)';
        backdrop.style.color = offset > 0 ? 'var(--accent-text)' : '#34d399';
        backdrop.textContent =
          offset > 0
            ? isBookmarked
              ? t('取消收藏', 'Remove Bookmark')
              : t('★ 快捷收藏', '★ Bookmark')
            : isRead
              ? t('↺ 标为未读', '↺ Mark Unread')
              : t('✓ 标记已读', '✓ Mark Read');
      }
    }
  };

  const displayScore =
    typeof weightedScore === 'number' && Number.isFinite(weightedScore)
      ? weightedScore
      : paper.metrics.relevance_score;
  const rarity = resolveCardRarity(displayScore, paper);
  const style = RARITY_STYLES[rarity];
  const itemType = paper.item_type ?? 'paper';
  const typeMeta = ITEM_TYPE_META[itemType];
  const sources = paper.sources && paper.sources.length > 0 ? paper.sources : ['hf'];
  const isResonant = sources.length >= 2;
  const breakdown = getEffectiveBreakdown(paper);
  const whyRecommended = breakdown.why_recommended;
  const fullTextCap = resolveFullTextCapability(paper);
  const externalUrl =
    paper.links.primary_url ??
    paper.links.github_repo ??
    paper.links.project_page ??
    paper.links.hf_url ??
    paper.links.arxiv_url;

  const handleScoreToggle = (e: MouseEvent) => {
    e.stopPropagation();
    hapticTap(8);
    setScoreExpanded((v) => !v);
  };

  const handleGithubClick = (e: MouseEvent) => {
    e.stopPropagation();
  };

  const handleTagClick = (e: MouseEvent, tag: string) => {
    e.stopPropagation();
    hapticTap(6);
    onTagClick?.(tag);
  };

  const handleTouchStart = (e: TouchEvent<HTMLElement>) => {
    const t = e.touches[0];
    if (!t) return;
    // WHY: Reserve 20px left/right screen-edge deadzone so Android system back-swipe never fights card swipe.
    const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
    if (t.clientX < 20 || t.clientX > vw - 20) {
      swipeRef.current = { startX: t.clientX, startY: t.clientY, locked: 'y' };
      return;
    }
    swipeRef.current = { startX: t.clientX, startY: t.clientY, locked: null };
  };

  const handleTouchMove = (e: TouchEvent<HTMLElement>) => {
    const t = e.touches[0];
    if (!t) return;
    const dx = t.clientX - swipeRef.current.startX;
    const dy = t.clientY - swipeRef.current.startY;

    if (!swipeRef.current.locked) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        swipeRef.current.locked = 'y';
        return;
      }
      if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        swipeRef.current.locked = 'x';
      }
    }

    if (swipeRef.current.locked === 'x') {
      const clamped = Math.max(-88, Math.min(88, dx * 0.65));
      // WHY: Update DOM transform directly during touchmove so 120Hz swipe never triggers React re-renders.
      applySwipeTransform(clamped, false);
    }
  };

  const handleTouchEnd = () => {
    const offset = swipeOffsetRef.current;
    if (offset !== 0) {
      applySwipeTransform(0, true);
    }
    swipeRef.current.locked = null;
    if (offset >= 54) {
      hapticSuccess();
      onToggleBookmark(paper);
    } else if (offset <= -54 && onToggleRead) {
      hapticTap(12);
      onToggleRead(paper, !isRead);
    }
  };

  return (
    <div
      className={`cv-paper-card relative overflow-hidden rounded-xl ${
        typeof enterIndex === 'number' && enterIndex < 8 ? 'sp-card-enter' : ''
      }`}
      style={
        typeof enterIndex === 'number' && enterIndex < 8
          ? { animationDelay: `${enterIndex * 28}ms` }
          : undefined
      }
    >
      {/* Subtle directional swipe action backdrop (revealed imperatively only during horizontal swipe) */}
      <div
        ref={swipeBackdropRef}
        style={{ display: 'none' }}
        className="pointer-events-none absolute inset-0 items-center px-4 text-xs font-mono font-bold"
      />

      <article
        ref={articleRef}
        data-testid="paper-card"
        data-paper-id={paper.id}
        data-item-type={itemType}
        data-read={isRead ? 'true' : 'false'}
        data-rarity={rarity}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => {
          applySwipeTransform(0, true);
          swipeRef.current.locked = null;
        }}
        onClick={() => {
          if (Math.abs(swipeOffsetRef.current) < 6) {
            onOpen(paper.id);
          }
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen(paper.id);
          }
        }}
        className={`group relative overflow-hidden rounded-xl tac-panel tac-panel-interactive touch-pan-y active:scale-[0.985] cursor-pointer min-w-0 ${style.borderHover} ${
          isRead ? 'opacity-75 hover:opacity-95' : style.glowClass
        }`}
      >
      {/* Left Rarity Energy Rail */}
      <div className={`absolute top-0 bottom-0 left-0 w-[3.5px] ${style.rail}`} />

      {/* Subtle corner bracket accent (top-right) */}
      <div className="pointer-events-none absolute top-0 right-0 h-3 w-3 border-t border-r border-[var(--border-strong)]/60 rounded-tr-xl" />

      <div className="pl-3.5 pr-3 pt-2.5 pb-2.5">
        {/* Top telemetry & action row */}
        <div className="flex items-center justify-between gap-2 mb-1.5 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <button
              type="button"
              data-testid="paper-weighted-score"
              aria-expanded={scoreExpanded}
              onClick={handleScoreToggle}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-mono font-extrabold tracking-wide active:scale-95 transition-transform"
              style={{
                backgroundColor: style.badgeBg,
                color: style.badgeText,
              }}
              title="点击展开 5 因子算法权重拆解"
            >
              <span>{rarity}</span>
              <span className="opacity-70">·</span>
              <span className="tabular-nums">{displayScore.toFixed(1)}</span>
              <ChevronDown
                className={`w-2.5 h-2.5 opacity-80 transition-transform ${
                  scoreExpanded ? 'rotate-180' : ''
                }`}
              />
            </button>

            <span
              className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[9.5px] font-mono font-bold tracking-wider ${typeMeta.colorClass}`}
            >
              {typeMeta.short}
            </span>

            {isResonant ? (
              <span
                data-testid="paper-resonance-badge"
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-mono font-bold bg-amber-500/15 text-amber-400 border border-amber-400/35"
                title={`跨源共振：${sources.map(sourceShortLabel).join(' + ')}`}
              >
                <Zap className="w-2.5 h-2.5 shrink-0" />
                ×{sources.length} {sources.slice(0, 2).map(sourceShortLabel).join('+')}
              </span>
            ) : (
              <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-mono font-medium bg-[var(--surface-muted)] text-[var(--text-muted)]">
                {paper.source_label ?? sourceShortLabel(sources[0])}
              </span>
            )}

            {paper.clinical_card && (() => {
              const meta = STUDY_DESIGN_META[paper.clinical_card.study_design];
              const toneClass =
                meta.tone === 'emerald'
                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                  : meta.tone === 'cyan'
                    ? 'border-cyan-500/45 bg-cyan-500/15 text-cyan-300'
                    : meta.tone === 'amber'
                      ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                      : meta.tone === 'violet'
                        ? 'border-violet-500/45 bg-violet-500/15 text-violet-300'
                        : 'border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--text-secondary)]';
              return (
                <>
                  <span
                    data-testid="paper-clinical-badge"
                    className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[9.5px] font-mono font-bold ${toneClass}`}
                  >
                    {meta.levelLabel} · {meta.shortLabel}
                  </span>
                  {paper.clinical_card.sample_size && (
                    <span className="inline-flex items-center rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[9.5px] font-mono font-semibold text-[var(--text-secondary)]">
                      {paper.clinical_card.sample_size}
                    </span>
                  )}
                </>
              );
            })()}

            {paper.repo_card && (() => {
              const catMeta = REPO_CATEGORY_META[paper.repo_card.category] ?? REPO_CATEGORY_META.general;
              const delta = paper.repo_card.stars_delta;
              return (
                <>
                  <span
                    data-testid="paper-repo-category-badge"
                    className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[9.5px] font-mono font-bold ${catMeta.tone}`}
                  >
                    {catMeta.shortLabel}
                  </span>
                  {paper.repo_card.language && (
                    <span className="inline-flex items-center rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[9.5px] font-mono font-semibold text-[var(--text-secondary)]">
                      {paper.repo_card.language}
                    </span>
                  )}
                  {delta && delta > 0 ? (
                    <span className="inline-flex items-center rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-mono font-bold text-emerald-300">
                      +{delta}
                    </span>
                  ) : null}
                  {paper.repo_card.arxiv_url && (
                    <span className="inline-flex items-center rounded border border-cyan-500/40 bg-cyan-500/10 px-1 py-0.5 text-[9px] font-mono font-bold text-cyan-300">
                      arXiv
                    </span>
                  )}
                </>
              );
            })()}

            {fullTextCap.available ? (
              <span
                data-testid="paper-fulltext-badge"
                className="inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[9.5px] font-mono font-bold"
                style={{
                  backgroundColor: 'var(--tone-good-bg)',
                  color: 'var(--tone-good-text)',
                  borderColor: 'var(--tone-good-border)',
                }}
                title={t(
                  `可在 App 内免跳转直接抓取正文阅读（${fullTextCap.channel}）`,
                  `In-app full-text reading without leaving the app (${fullTextCap.channel})`,
                )}
              >
                <FileText className="w-2.5 h-2.5 shrink-0" />
                <span>{t('可抓全文', 'In-App Full')}</span>
              </span>
            ) : (
              <span
                data-testid="paper-mirror-fallback-badge"
                className="inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[9.5px] font-mono font-semibold"
                style={{
                  backgroundColor: 'var(--tone-warn-bg)',
                  color: 'var(--tone-warn-text)',
                  borderColor: 'var(--tone-warn-border)',
                }}
                title={t(
                  '原站仅摘要/受限，点开后由 App 内聚合引擎自动尝试拉取开源全文',
                  'Abstract-only source — opens in-app OA aggregation & mirror fallback',
                )}
              >
                <span>{t('聚合查全文', 'OA Lookup')}</span>
              </span>
            )}

            {matchedTopics && matchedTopics.length > 0 && (
              <span
                data-testid="paper-matched-topic-badge"
                className="inline-flex items-center rounded border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--accent-text)]"
                title={`命中关注主题：${matchedTopics.map((t) => t.label).join('、')}`}
              >
                ★ {matchedTopics[0].label}
              </span>
            )}

            {(paper.metrics.citations ?? 0) > 0 && (
              <span
                data-testid="paper-citations-badge"
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-mono font-semibold bg-emerald-500/15 text-emerald-400"
                title={t('学术被引次数 (Europe PMC / OpenAlex)', 'Citations (Europe PMC / OpenAlex)')}
              >
                {t('引用', 'Cit.')} {paper.metrics.citations}
              </span>
            )}

            {paper.metrics.upvotes > 0 && (
              <span
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-mono font-semibold"
                style={{
                  backgroundColor: 'var(--badge-amber-bg)',
                  color: 'var(--badge-amber-text)',
                }}
                title="Hugging Face Upvotes"
              >
                <Flame className="w-3 h-3 shrink-0" />
                {paper.metrics.upvotes}
              </span>
            )}

            {(paper.metrics.hn_points ?? 0) > 0 && (
              <span
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-mono font-semibold bg-orange-500/15 text-orange-400"
                title="Hacker News Points"
              >
                <MessageSquare className="w-2.5 h-2.5 shrink-0" />
                HN {paper.metrics.hn_points}
              </span>
            )}

            {paper.links.github_repo && (
              <a
                href={paper.links.github_repo}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleGithubClick}
                data-testid="paper-github-link"
                className="inline-flex items-center gap-0.5 rounded bg-[var(--surface-muted)] border border-[var(--border)] px-1.5 py-0.5 text-[10.5px] font-mono font-medium text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors"
                title="打开 GitHub 仓库"
              >
                <Star className="w-3 h-3 shrink-0" />
                {paper.metrics.github_stars}
              </a>
            )}

            {isRead ? (
              <span
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-mono font-bold tracking-wide"
                style={{
                  backgroundColor: 'var(--cleared-soft)',
                  color: 'var(--cleared)',
                }}
              >
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                {progress > 0 ? `CLEARED ${progress}%` : 'CLEARED'}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[10px] font-mono text-[var(--accent)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                NEW
              </span>
            )}
          </div>
        </div>

        {/* Primary Title */}
        <h2 className="text-[15px] font-bold leading-snug text-[var(--text)] break-words line-clamp-2">
          {!isEn && showTranslatedTitle ? (translatedTitle || paper.title_zh) : paper.title_en}
        </h2>

        {/* Secondary English subtitle (equal high contrast alongside Chinese title) */}
        {!isEn &&
          showTranslatedTitle &&
          (translatedTitle || paper.title_zh).trim() !== paper.title_en.trim() && (
          <p className="mt-1 text-[14.5px] font-semibold leading-snug text-[var(--reader-orig-text)] line-clamp-2 break-words">
            {paper.title_en}
          </p>
        )}

        {/* Mission Brief One-liner */}
        {paper.one_liner_zh && (
          <p className="mt-1.5 text-[12.5px] leading-snug text-[var(--text-secondary)] line-clamp-2 break-words">
            {paper.one_liner_zh}
          </p>
        )}

        {/* Algorithmic Recommendation Reason */}
        {whyRecommended && (
          <p className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-[var(--accent-soft)]/70 px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent-text)] max-w-full truncate">
            <Sparkles className="w-3 h-3 shrink-0" />
            <span className="truncate">{whyRecommended}</span>
          </p>
        )}

        {/* Expandable Inline 5-Factor Algorithmic Breakdown Drawer */}
        {scoreExpanded && (
          <div
            data-testid="paper-score-breakdown"
            onClick={(e) => e.stopPropagation()}
            className="sp-panel-expand mt-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)]/85 p-2.5 space-y-2"
          >
            <div className="flex items-center justify-between text-[10px] font-mono text-[var(--text-muted)]">
              <span className="text-[var(--accent-text)] font-bold">
                {t('WEIGHT BREAKDOWN · 权重拆解', 'WEIGHT BREAKDOWN')}
              </span>
              {typeof breakdown.llm_score === 'number' && (
                <span className="text-amber-400 font-bold">
                  {t('LLM 精排', 'LLM Score')} {breakdown.llm_score.toFixed(1)}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
              {[
                { label: t('跨源共振', 'Resonance'), val: breakdown.resonance, color: 'bg-amber-400' },
                { label: t('社区热度', 'Popularity'), val: breakdown.popularity, color: 'bg-orange-400' },
                { label: t('主题匹配', 'Topic Match'), val: breakdown.topic_match, color: 'bg-cyan-400' },
                { label: t('时效衰减', 'Freshness'), val: breakdown.freshness, color: 'bg-emerald-400' },
                { label: t('权威开源', 'Authority'), val: breakdown.authority, color: 'bg-purple-400' },
              ].map((bar, barIdx) => (
                <div key={bar.label} className="space-y-0.5">
                  <div className="flex items-center justify-between text-[10px] font-mono">
                    <span className="text-[var(--text-secondary)]">{bar.label}</span>
                    <span className="text-[var(--text)] tabular-nums">{bar.val.toFixed(1)}</span>
                  </div>
                  <div className="h-1 w-full rounded-full bg-[var(--surface-muted)] overflow-hidden">
                    <div
                      className={`h-full sp-bar-grow rounded-full ${bar.color}`}
                      style={{
                        width: `${Math.min(100, Math.round(bar.val * 10))}%`,
                        animationDelay: `${barIdx * 45}ms`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-1.5 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {onToggleRead && (
                  <button
                    type="button"
                    data-testid="card-quick-read-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      hapticTap(10);
                      onToggleRead(paper, !isRead);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[10.5px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    <span>{isRead ? t('标为未读', 'Mark Unread') : t('标记已读', 'Mark Read')}</span>
                  </button>
                )}
                {onQuickMuteTag && (paper.tags[0] || paper.repo_card?.category) && (
                  <button
                    type="button"
                    data-testid="card-quick-mute-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      hapticTap(10);
                      const primaryTag = paper.tags[0] ?? paper.source_label ?? '此类内容';
                      const kws = Array.from(
                        new Set(
                          [
                            primaryTag.toLowerCase(),
                            ...(paper.repo_card?.category === 'math_formal'
                              ? ['lean4', 'lean', 'mathlib', 'theorem', 'blueprint', '数学/lean']
                              : []),
                          ].filter(Boolean),
                        ),
                      );
                      onQuickMuteTag(primaryTag, kws);
                      setScoreExpanded(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[10.5px] font-semibold text-rose-500 hover:bg-rose-500/20"
                  >
                    <span>{t(`屏蔽 #${paper.tags[0] ?? '此类'}`, `Mute #${paper.tags[0] ?? 'topic'}`)}</span>
                  </button>
                )}
              </div>
              {externalUrl && (
                <a
                  href={externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-1 text-[10.5px] font-semibold text-[var(--accent-text)]"
                >
                  <span>{t('直达原站', 'Open Source')}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>
        )}

        {/* Footer tags, date & paper ID */}
        <div className="mt-2 flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1 overflow-hidden min-w-0">
            {paper.tags.slice(0, 3).map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={(e) => handleTagClick(e, tag)}
                className="shrink-0 rounded border border-[var(--border)] bg-[var(--surface-muted)]/80 px-1.5 py-0.5 text-[10px] font-mono font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] sp-press"
              >
                #{tag}
              </button>
            ))}
          </div>
          <div className="shrink-0 flex items-center gap-1.5 text-[10px] font-mono text-[var(--text-muted)] tabular-nums">
            {paper.date && (
              <span title={paper.published_at ? `发布/更新于 ${paper.published_at.slice(0, 10)}` : paper.date}>
                {paper.date}
              </span>
            )}
            <span className="max-w-[116px] truncate">{paper.id}</span>
          </div>
        </div>
      </div>

      {/* Bottom Reading Progress Energy Bar */}
      {progress > 0 && (
        <div className="h-[2.5px] w-full bg-[var(--surface-muted)]">
          <div
            className="h-full bg-gradient-to-r from-[var(--accent)] to-emerald-400 transition-[width] duration-300"
            style={{ width: `${Math.min(100, progress)}%` }}
          />
        </div>
      )}
    </article>
    </div>
  );
});
