import type {
  IndexPaperSummary,
  IntelItemType,
  RankingPresetId,
  RankingWeights,
  ScoreBreakdown,
} from '../types/paper';

export const DEFAULT_RANKING_WEIGHTS: RankingWeights = {
  resonance: 0.24,
  popularity: 0.24,
  topic_match: 0.26,
  freshness: 0.12,
  authority: 0.14,
};

export interface RankingPreset {
  id: Exclude<RankingPresetId, 'custom'>;
  label: string;
  desc: string;
  weights: RankingWeights;
}

export const RANKING_PRESETS: RankingPreset[] = [
  {
    id: 'balanced',
    label: '均衡推荐',
    desc: '多源共振 + 社区热度 + 主题匹配均衡',
    weights: { resonance: 0.24, popularity: 0.24, topic_match: 0.26, freshness: 0.12, authority: 0.14 },
  },
  {
    id: 'resonance',
    label: '跨源爆款',
    desc: '优先多平台同时引爆的高共识情报',
    weights: { resonance: 0.42, popularity: 0.30, topic_match: 0.14, freshness: 0.08, authority: 0.06 },
  },
  {
    id: 'academic',
    label: '硬核学术',
    desc: '侧重研究主题深度匹配与权威机构',
    weights: { resonance: 0.14, popularity: 0.14, topic_match: 0.40, freshness: 0.10, authority: 0.22 },
  },
  {
    id: 'opensource',
    label: '开源工程',
    desc: '侧重代码仓库热度、可复现性与时效',
    weights: { resonance: 0.16, popularity: 0.36, topic_match: 0.18, freshness: 0.16, authority: 0.14 },
  },
];

export const ITEM_TYPE_META: Record<
  IntelItemType,
  { label: string; short: string; colorClass: string }
> = {
  paper: { label: '论文', short: 'PAPER', colorClass: 'text-cyan-400 border-cyan-400/40 bg-cyan-500/10' },
  repo: { label: '开源', short: 'REPO', colorClass: 'text-emerald-400 border-emerald-400/40 bg-emerald-500/10' },
  blog: { label: '博客', short: 'BLOG', colorClass: 'text-amber-400 border-amber-400/40 bg-amber-500/10' },
  discussion: { label: '社区', short: 'HN', colorClass: 'text-orange-400 border-orange-400/40 bg-orange-500/10' },
};

export function sourceShortLabel(source: string): string {
  const s = source.toLowerCase();
  if (s === 'hf') return 'HF';
  if (s === 'arxiv') return 'arXiv';
  if (s === 'github') return 'GitHub';
  if (s === 'hn') return 'HN';
  if (s.startsWith('rss:')) {
    const slug = s.slice(4);
    if (slug === 'openai') return 'OpenAI';
    if (slug === 'deepmind') return 'DeepMind';
    if (slug === 'hfblog') return 'HF Blog';
    if (slug === 'simonw') return 'SimonW';
    return slug.toUpperCase();
  }
  return source.toUpperCase();
}

export function normalizeWeights(weights?: Partial<RankingWeights> | null): RankingWeights {
  const w: RankingWeights = {
    resonance: Math.max(0, Number(weights?.resonance ?? DEFAULT_RANKING_WEIGHTS.resonance)),
    popularity: Math.max(0, Number(weights?.popularity ?? DEFAULT_RANKING_WEIGHTS.popularity)),
    topic_match: Math.max(0, Number(weights?.topic_match ?? DEFAULT_RANKING_WEIGHTS.topic_match)),
    freshness: Math.max(0, Number(weights?.freshness ?? DEFAULT_RANKING_WEIGHTS.freshness)),
    authority: Math.max(0, Number(weights?.authority ?? DEFAULT_RANKING_WEIGHTS.authority)),
  };
  const sum = w.resonance + w.popularity + w.topic_match + w.freshness + w.authority;
  if (sum <= 0) return { ...DEFAULT_RANKING_WEIGHTS };
  return {
    resonance: w.resonance / sum,
    popularity: w.popularity / sum,
    topic_match: w.topic_match / sum,
    freshness: w.freshness / sum,
    authority: w.authority / sum,
  };
}

/**
 * Returns the item's score_breakdown, or deterministically synthesizes one for legacy HF-only items
 * so real-time client weight sliders work seamlessly across both new and cached data bundles.
 */
export function getEffectiveBreakdown(item: IndexPaperSummary): ScoreBreakdown {
  if (item.score_breakdown) {
    return item.score_breakdown;
  }
  const sourceCount = item.metrics.source_count ?? item.sources?.length ?? 1;
  const resonance = sourceCount >= 4 ? 10 : sourceCount === 3 ? 9 : sourceCount === 2 ? 7.4 : 3.2;

  const up = Math.max(0, item.metrics.upvotes || 0);
  const stars = Math.max(0, item.metrics.github_stars || 0);
  const hn = Math.max(0, item.metrics.hn_points || 0);
  const sHf = up > 0 ? Math.min(10, (Math.log1p(up) / Math.log1p(120)) * 10) : 0;
  const sGh = stars > 0 ? Math.min(10, (Math.log1p(stars) / Math.log1p(2500)) * 10) : 0;
  const sHn = hn > 0 ? Math.min(10, (Math.log1p(hn) / Math.log1p(450)) * 10) : 0;
  const topPop = Math.max(sHf, sGh, sHn);
  const popularity = Math.round((topPop > 0 ? topPop : 2.5) * 10) / 10;

  const topic_match = Math.min(10, Math.max(2, item.metrics.relevance_score || 5));
  const authority = item.links.github_repo ? 8.8 : 7.8;
  const freshness = 8.0;

  return {
    total: item.metrics.relevance_score,
    resonance,
    popularity,
    topic_match,
    freshness,
    authority,
    llm_score: null,
    why_recommended: null,
  };
}

export function buildLocalTagAffinity(
  bookmarkedTags: string[],
  readTags: string[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const tag of bookmarkedTags) {
    const k = tag.trim().toLowerCase();
    if (k) counts.set(k, (counts.get(k) ?? 0) + 2);
  }
  for (const tag of readTags) {
    const k = tag.trim().toLowerCase();
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const maxVal = Math.max(1, ...counts.values());
  const normalized = new Map<string, number>();
  for (const [k, v] of counts.entries()) {
    normalized.set(k, v / maxVal);
  }
  return normalized;
}

export function computeWeightedScore(
  item: IndexPaperSummary,
  weights?: Partial<RankingWeights> | null,
  tagAffinity?: ReadonlyMap<string, number>,
): number {
  const bd = getEffectiveBreakdown(item);
  const w = normalizeWeights(weights);
  const stage1 =
    bd.resonance * w.resonance +
    bd.popularity * w.popularity +
    bd.topic_match * w.topic_match +
    bd.freshness * w.freshness +
    bd.authority * w.authority;

  // Blend Stage-2 LLM semantic score when provided by the pipeline
  let blended =
    typeof bd.llm_score === 'number' && Number.isFinite(bd.llm_score)
      ? 0.58 * stage1 + 0.42 * bd.llm_score
      : stage1;

  // Subtle personalized affinity lift (+0.0 ~ +0.6) from local reading & bookmarks
  if (tagAffinity && tagAffinity.size > 0 && item.tags.length > 0) {
    let bestAffinity = 0;
    for (const t of item.tags) {
      const a = tagAffinity.get(t.trim().toLowerCase()) ?? 0;
      if (a > bestAffinity) bestAffinity = a;
    }
    blended += bestAffinity * 0.6;
  }

  return Math.round(Math.min(10, Math.max(0, blended)) * 10) / 10;
}
