import type { IndexPaperSummary, RankingWeights, ScoreBreakdown } from '../types/paper';
import { getEffectiveBreakdown, normalizeWeights } from '../lib/ranking';
import { applyFilterRankRulesToItem } from './labEngine';
import { matchesKeywordSubscription } from './keywordQueryEngine';
import type {
  EvaluateFeedOptions,
  EvaluatedFeedItem,
  EvaluatedFeedResult,
  IntelSourceRecord,
  MatchedTopicBadge,
  StudioProfileSnapshot,
} from './contracts';

const HILL_K = 3.5;
const PRIORITY_LIFT_THRESHOLD = 2.5;
const PRIORITY_LIFT_COEFF = 0.45;
const DEMOTE_MULTIPLIER = 0.5;

function sourceKeyMatchesRecord(sourceKey: string, rec: IntelSourceRecord): boolean {
  const s = sourceKey.toLowerCase();
  if (s === 'hf') return rec.kind === 'hf_daily';
  if (s === 'arxiv') return rec.kind === 'arxiv_category';
  if (s === 'github') return rec.kind === 'github_query';
  if (s === 'hn') return rec.kind === 'hacker_news';
  if (s.startsWith('rss:') && rec.config.kind === 'rss_feed') {
    return s.slice(4) === rec.config.slug.toLowerCase();
  }
  return false;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Pure, single-source-of-truth personalization engine (Formula D).
 * Calibrated empirically on 514 real multi-source items:
 *  - Hill saturation curve (`2.8 + 7.2 * wSum / (wSum + 3.5)`): zero premature 10.0 saturation.
 *  - Priority Focus Lift (`maxW > 2.5 ? (maxW - 2.5) * 0.45 : 0`): responsive topic boosting.
 *  - Mute rules: `hide` excludes item (counted in `hiddenByMuteCount`); `demote` multiplies score by 0.5.
 */
export function evaluateFeedWithProfile(
  items: IndexPaperSummary[],
  profile: StudioProfileSnapshot,
  weights?: Partial<RankingWeights> | null,
  options?: EvaluateFeedOptions,
): EvaluatedFeedResult {
  const w = normalizeWeights(weights);
  const boostTopics = profile.topics.filter((t) => t.polarity === 'boost' && t.deletedAt === null);
  const muteTopics = profile.topics.filter((t) => t.polarity === 'mute' && t.deletedAt === null);
  const activeSources = profile.sources.filter((s) => s.deletedAt === null);

  let hiddenBySourceCount = 0;
  let hiddenByMuteCount = 0;
  let hiddenByLabCount = 0;
  const labRuleErrors: Array<{ extensionId: string; message: string }> = [];
  const activeLabRules = (options?.labRules ?? []).filter(
    (r) => r.enabled && r.deletedAt === null && r.payload.kind === 'filter_rank_rule',
  );
  const topicMatchCounts: Record<string, number> = {};
  for (const t of boostTopics) {
    topicMatchCounts[t.id] = 0;
  }

  const evaluated: EvaluatedFeedItem[] = [];

  for (const item of items) {
    const itemSources = item.sources && item.sources.length > 0 ? item.sources : ['hf'];

    // 1. Source enablement & dynamic authority override
    const matchingSourceRecords = activeSources.filter((rec) =>
      itemSources.some((sk) => sourceKeyMatchesRecord(sk, rec)),
    );
    const enabledSourceRecords = matchingSourceRecords.filter((r) => r.enabled);
    if (
      !options?.includeDisabledSources &&
      matchingSourceRecords.length > 0 &&
      enabledSourceRecords.length === 0
    ) {
      hiddenBySourceCount += 1;
      continue;
    }

    // 2. Mute topic evaluation (supports Stork boolean expressions, authors & journals)
    const mutedBy: Array<{ id: string; label: string }> = [];
    let shouldHide = false;
    let shouldDemote = false;
    for (const mute of muteTopics) {
      if (matchesKeywordSubscription(item, mute)) {
        mutedBy.push({ id: mute.id, label: mute.label });
        if (mute.muteBehavior === 'hide') {
          shouldHide = true;
        } else {
          shouldDemote = true;
        }
      }
    }

    if (shouldHide && !options?.includeHiddenMuted) {
      hiddenByMuteCount += 1;
      continue;
    }

    // 3. Boost topic matching (Formula D: Hill curve + priority focus lift, Stork boolean + author + journal)
    const matchedTopics: MatchedTopicBadge[] = [];
    let weightSum = 0;
    let maxWeight = 0;
    for (const topic of boostTopics) {
      if (matchesKeywordSubscription(item, topic)) {
        weightSum += topic.weight;
        if (topic.weight > maxWeight) maxWeight = topic.weight;
        matchedTopics.push({
          id: topic.id,
          label: topic.label,
          color: topic.color,
          weight: topic.weight,
        });
        topicMatchCounts[topic.id] = (topicMatchCounts[topic.id] ?? 0) + 1;
      }
    }

    // 4. Optional Topic Lens filter
    if (options?.focusTopicId && !matchedTopics.some((m) => m.id === options.focusTopicId)) {
      continue;
    }

    const base = getEffectiveBreakdown(item);
    const dynamicAuthority =
      enabledSourceRecords.length > 0
        ? Math.max(...enabledSourceRecords.map((r) => r.authorityScore))
        : base.authority;

    const dynamicTopicMatch =
      boostTopics.length === 0
        ? base.topic_match
        : weightSum <= 0
          ? 2.8
          : round1(2.8 + 7.2 * (weightSum / (weightSum + HILL_K)));

    const priorityLift =
      maxWeight > PRIORITY_LIFT_THRESHOLD
        ? (maxWeight - PRIORITY_LIFT_THRESHOLD) * PRIORITY_LIFT_COEFF
        : 0;

    let rawTotal =
      base.resonance * w.resonance +
      base.popularity * w.popularity +
      dynamicTopicMatch * w.topic_match +
      base.freshness * w.freshness +
      dynamicAuthority * w.authority +
      priorityLift;

    if (shouldDemote || (shouldHide && options?.includeHiddenMuted)) {
      rawTotal *= DEMOTE_MULTIPLIER;
    }

    let labPinned = false;
    let matchedLabRules: Array<{ id: string; name: string }> | undefined;
    if (activeLabRules.length > 0) {
      const labOutcome = applyFilterRankRulesToItem(item, activeLabRules, options?.referenceDate);
      if (labOutcome.errors.length > 0) {
        labRuleErrors.push(...labOutcome.errors);
      }
      if (labOutcome.hidden) {
        hiddenByLabCount += 1;
        continue;
      }
      rawTotal += labOutcome.delta;
      labPinned = labOutcome.pinned;
      if (labOutcome.matched.length > 0) {
        matchedLabRules = labOutcome.matched;
      }
    }

    const safeTotal = Number.isFinite(rawTotal) ? rawTotal : 0;
    const finalScore = round1(Math.min(10, Math.max(0, safeTotal)));
    const effectiveBreakdown: ScoreBreakdown = {
      ...base,
      topic_match: dynamicTopicMatch,
      authority: round1(dynamicAuthority),
      total: finalScore,
    };

    evaluated.push({
      item,
      finalScore,
      effectiveBreakdown,
      matchedTopics: matchedTopics.sort((a, b) => b.weight - a.weight),
      mutedBy,
      demoted: shouldDemote || (shouldHide && Boolean(options?.includeHiddenMuted)),
      labPinned: labPinned || undefined,
      matchedLabRules,
    });
  }

  evaluated.sort(
    (a, b) =>
      Number(Boolean(b.labPinned)) - Number(Boolean(a.labPinned)) ||
      (Number.isFinite(b.finalScore) ? b.finalScore : 0) -
        (Number.isFinite(a.finalScore) ? a.finalScore : 0) ||
      b.item.date.localeCompare(a.item.date),
  );

  return {
    items: evaluated,
    hiddenBySourceCount,
    hiddenByMuteCount,
    hiddenByLabCount,
    labRuleErrors: labRuleErrors.length > 0 ? labRuleErrors : undefined,
    topicMatchCounts,
  };
}
