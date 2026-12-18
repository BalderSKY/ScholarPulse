import type { IndexPaperSummary } from '../types/paper';

export interface OrganizedFeedTag {
  /** Canonical display label (also used as selectedTag value for backwards compatibility). */
  label: string;
  /** Normalized key used for case-insensitive / hyphen-tolerant deduplication & matching. */
  key: string;
  /** Number of items in the currently visible scope matching this tag. */
  count: number;
  /** Raw tag variants folded into this canonical tag. */
  variants: string[];
  /** True when this tag matches one of the user's followed/boosted topics. */
  pinned?: boolean;
}

/**
 * Normalizes a raw paper tag for deduplication and matching (e.g. "coding-agent" and "Coding Agent"
 * collapse to the same key "coding agent").
 */
export function normalizeFeedTagKey(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Checks whether a paper matches the currently selected tag (case-insensitive & hyphen/space tolerant).
 */
export function paperMatchesSelectedTag(paper: IndexPaperSummary, selectedTag: string): boolean {
  if (!selectedTag || selectedTag === '全部') return true;
  const targetKey = normalizeFeedTagKey(selectedTag);
  if (!targetKey) return true;
  return paper.tags.some((t) => t === selectedTag || normalizeFeedTagKey(t) === targetKey);
}

/**
 * Builds a clean, deduplicated, count-annotated tag list derived from the *current* feed scope
 * (so every displayed tag chip is guaranteed to have >= 1 item right now, avoiding empty clicks).
 */
export function buildOrganizedFeedTags(
  scopePapers: readonly IndexPaperSummary[],
  options?: {
    selectedTag?: string;
    boostKeywords?: readonly string[];
    limit?: number;
  },
): OrganizedFeedTag[] {
  const limit = options?.limit ?? 24;
  const boostSet = new Set(
    (options?.boostKeywords ?? []).map((kw) => normalizeFeedTagKey(kw)).filter(Boolean),
  );

  // Track unique papers per normalized tag key so a paper with ["LLM", "llm"] only counts once.
  const groups = new Map<
    string,
    {
      paperIds: Set<string>;
      variantCounts: Map<string, number>;
    }
  >();

  for (const paper of scopePapers) {
    for (const rawTag of paper.tags) {
      const clean = rawTag.trim();
      if (!clean) continue;
      const key = normalizeFeedTagKey(clean);
      if (!key) continue;
      let group = groups.get(key);
      if (!group) {
        group = { paperIds: new Set<string>(), variantCounts: new Map<string, number>() };
        groups.set(key, group);
      }
      group.paperIds.add(paper.id);
      group.variantCounts.set(clean, (group.variantCounts.get(clean) ?? 0) + 1);
    }
  }

  const organized: OrganizedFeedTag[] = [];
  for (const [key, group] of groups.entries()) {
    // Pick the most frequent spelling (preferring capitalized / spaced forms on tie).
    const sortedVariants = [...group.variantCounts.entries()].sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      const aHasUpper = /[A-Z\u4e00-\u9fff]/.test(a[0]) ? 1 : 0;
      const bHasUpper = /[A-Z\u4e00-\u9fff]/.test(b[0]) ? 1 : 0;
      if (bHasUpper !== aHasUpper) return bHasUpper - aHasUpper;
      return a[0].length - b[0].length || a[0].localeCompare(b[0]);
    });
    const canonical = sortedVariants[0]?.[0] ?? key;
    const pinned = boostSet.has(key);
    organized.push({
      label: canonical,
      key,
      count: group.paperIds.size,
      variants: sortedVariants.map(([v]) => v),
      pinned,
    });
  }

  organized.sort((a, b) => {
    if (Boolean(b.pinned) !== Boolean(a.pinned)) return Number(b.pinned) - Number(a.pinned);
    if (b.count !== a.count) return b.count - a.count;
    return a.label.localeCompare(b.label);
  });

  const sliced = organized.slice(0, limit);

  // Preserve an active selectedTag even if it temporarily has 0 items in the narrowed filter
  const selectedTag = options?.selectedTag;
  if (selectedTag && selectedTag !== '全部') {
    const selKey = normalizeFeedTagKey(selectedTag);
    const existingIdx = sliced.findIndex((t) => t.key === selKey || t.label === selectedTag);
    if (existingIdx < 0) {
      const fullMatch = organized.find((t) => t.key === selKey || t.label === selectedTag);
      sliced.unshift(
        fullMatch ?? {
          label: selectedTag,
          key: selKey,
          count: 0,
          variants: [selectedTag],
          pinned: boostSet.has(selKey),
        },
      );
    }
  }

  return sliced;
}

const ARXIV_ID_RE = /^(?:arxiv[:\-/])?\d{4}\.\d{4,5}(?:v\d+)?$/i;
const OPEN_FULLTEXT_HOST_RE =
  /(?:arxiv\.org|ar5iv\.labs\.arxiv\.org|huggingface\.co\/papers|openreview\.net|biorxiv\.org|medrxiv\.org|europepmc\.org|pmc\.ncbi\.nlm\.nih\.gov|plos\.org|biomedcentral\.com|frontiersin\.org|mdpi\.com|elifesciences\.org|aclanthology\.org|proceedings\.mlr\.press|openaccess\.thecvf\.com|proceedings\.neurips\.cc|jmlr\.org|nature\.com\/articles\/s41467|chinaxiv\.org)/i;
const PAYWALL_OR_CLOSED_HOST_RE =
  /(?:cnki\.net|wanfangdata\.com\.cn|cqvip\.com|nejm\.org|thelancet\.com|jamanetwork\.com|bmj\.com|sciencedirect\.com|link\.springer\.com|onlinelibrary\.wiley\.com)/i;

export interface FullTextCapability {
  available: boolean;
  /** Short channel hint for tooltip, e.g. 'App内 arXiv', 'App内 PMC XML', 'App内 PDF', 'App内 README' */
  channel: string;
}

/**
 * Pure zero-network determination of whether an IndexPaperSummary can be read in full
 * directly INSIDE the app without jumping to an external browser.
 */
export function resolveFullTextCapability(paper: IndexPaperSummary): FullTextCapability {
  if (paper.item_type === 'repo') {
    return { available: true, channel: 'App内 README' };
  }
  if (
    paper.content_source === 'hf_md' ||
    paper.content_source === 'arxiv_html' ||
    paper.content_source === 'ar5iv_html' ||
    paper.content_source === 'arxiv_tex' ||
    paper.content_source === 'pmc_oa_fulltext' ||
    paper.content_source === 'pdf_extracted' ||
    paper.content_source === 'github_readme' ||
    paper.content_source === 'web_article'
  ) {
    return { available: true, channel: 'App内全文' };
  }
  if (paper.identifiers?.pmcid) {
    return { available: true, channel: 'App内 PMC XML' };
  }
  if (paper.links.arxiv_url || paper.links.hf_url || ARXIV_ID_RE.test(paper.id)) {
    return { available: true, channel: 'App内 arXiv' };
  }
  if (paper.open_access) {
    return { available: true, channel: 'App内 OA 全文' };
  }
  if (paper.links.pdf_url) {
    return { available: true, channel: 'App内 PDF' };
  }
  const primary = paper.links.primary_url ?? '';
  if (primary && (/\.pdf(?:$|[?#])/i.test(primary) || OPEN_FULLTEXT_HOST_RE.test(primary))) {
    return { available: true, channel: 'App内全文' };
  }
  if (paper.item_type === 'blog' && primary && !PAYWALL_OR_CLOSED_HOST_RE.test(primary)) {
    return { available: true, channel: 'App内网页正文' };
  }
  return { available: false, channel: '' };
}

