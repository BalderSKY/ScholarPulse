import type { DisciplineId, IndexPaperSummary, PaperItem } from '../types/paper';
import type { FeedHttpAdapter, InterestTopicRecord } from './contracts';
import { clampFeedDate, getLocalIsoDate } from './dateUtils';
import {
  computeImpactSortValue,
  extractPositiveTerms,
  matchesKeywordSubscription,
} from './keywordQueryEngine';
import { fetchPapersForKeywordSubscription } from './keywordLiveFetcher';

export type SearchSortMode = 'relevance' | 'citations' | 'latest';

export interface FederatedSearchSpec {
  rawInput: string;
  query: string;
  authors: string[];
  journals: string[];
  yearFrom: number | null;
  minCitations: number;
  oaOnly: boolean;
  studyDesign: 'any' | 'rct_meta' | 'preprint' | 'repo';
  sortBy: SearchSortMode;
  explanation: string;
}

export interface FederatedSearchHit {
  paper: PaperItem;
  origin: 'local' | 'remote' | 'both';
  relevanceScore: number;
  matchedNotesCount: number;
}

export interface FederatedSearchResult {
  spec: FederatedSearchSpec;
  hits: FederatedSearchHit[];
  localCount: number;
  remoteCount: number;
  sourcesQueried: string[];
  errors: Array<{ source: string; message: string }>;
  executedAt: number;
}

export interface CitationSnowballResult {
  seedTitle: string;
  seedIdentifier: string;
  citedBy: PaperItem[];
  references: PaperItem[];
  errors: string[];
  fetchedAt: number;
}

export interface DeepResearchMatrixRow {
  index: number;
  paperId: string;
  title: string;
  year: string;
  venue: string;
  citations: number;
  openAccess: boolean;
  evidenceOrType: string;
  keyTakeaway: string;
}

export interface DeepResearchSynthesis {
  spec: FederatedSearchSpec;
  markdownReport: string;
  matrix: DeepResearchMatrixRow[];
  mermaidMindmap: string;
  citedPapers: PaperItem[];
  generatedAt: number;
}

const KNOWN_JOURNAL_PATTERNS: Array<{ re: RegExp; canonical: string }> = [
  { re: /\b(?:nejm|new england journal of medicine)\b|新英格兰/gi, canonical: 'NEJM' },
  { re: /\b(?:the\s+lancet|lancet)\b|柳叶刀/gi, canonical: 'The Lancet' },
  { re: /\bnature\s+medicine\b/gi, canonical: 'Nature Medicine' },
  { re: /\bnature\s+biotechnology\b/gi, canonical: 'Nature Biotechnology' },
  { re: /\bnature\s+communications\b/gi, canonical: 'Nature Communications' },
  { re: /\bnature\b/gi, canonical: 'Nature' },
  { re: /\bscience\b/gi, canonical: 'Science' },
  { re: /\bcell\b/gi, canonical: 'Cell' },
  { re: /\bjama\b/gi, canonical: 'JAMA' },
  { re: /\bbmj\b/gi, canonical: 'BMJ' },
  { re: /\bicml\b/gi, canonical: 'ICML' },
  { re: /\bneurips\b/gi, canonical: 'NeurIPS' },
  { re: /\biclr\b/gi, canonical: 'ICLR' },
  { re: /\bcvpr\b/gi, canonical: 'CVPR' },
  { re: /\bacl\b/gi, canonical: 'ACL' },
];

const CN_STOP_PHRASES = [
  /帮我找一下|帮我找|帮我搜|请搜索|请帮我|我想找|查找|检索|调研一下|深度调研|关于|有关|相关|的论文|的文献|论文|文献|文章|研究/g,
  /近\s*\d+\s*年|最近\s*\d+\s*年|近两年|近三年|近一年|近五年|今年/g,
  /高引用|高被引|高引/g,
  /随机对照试验|随机对照|临床试验|荟萃分析|系统综述|预印本|开源代码|开源项目/g,
  /可抓全文|开源全文|免费全文|全文/g,
  /上发表的|发表在|上的|或者|以及|并且|而且|但是|同时/g,
];

/**
 * Compiles free-form Chinese/English research intent OR Stork boolean syntax
 * into a structured, inspectable `FederatedSearchSpec`.
 * Pure & deterministic — works instantly with zero LLM latency.
 */
export function compileNaturalLanguageToSearchSpec(
  rawInput: string,
  now = Date.now(),
): FederatedSearchSpec {
  const trimmed = rawInput.trim();
  const currentYear = new Date(now).getUTCFullYear();
  let working = trimmed;

  const journals: string[] = [];
  const authors: string[] = [];
  const explanations: string[] = [];
  let yearFrom: number | null = null;
  let minCitations = 0;
  let oaOnly = false;
  let studyDesign: FederatedSearchSpec['studyDesign'] = 'any';
  let sortBy: SearchSortMode = 'relevance';

  // 1. Explicit inline directives: cit:>50, year:>=2024, oa:true, au:"...", journal:"..."
  const citMatch = working.match(/(?:cit|citations?|引用)\s*[:：]?\s*>=?\s*(\d+)/i);
  if (citMatch) {
    minCitations = Math.max(0, Number(citMatch[1]));
    working = working.replace(citMatch[0], ' ');
    explanations.push(`被引 ≥ ${minCitations}`);
  } else if (/高引|高被引|highly\s+cited/i.test(working)) {
    minCitations = 20;
    sortBy = 'citations';
    explanations.push('高引优先 (≥20)');
  }

  const yearExplicit = working.match(/(?:year|since|自)\s*[:：]?\s*>=?\s*(20\d{2})/i);
  if (yearExplicit) {
    yearFrom = Number(yearExplicit[1]);
    working = working.replace(yearExplicit[0], ' ');
    explanations.push(`年份 ≥ ${yearFrom}`);
  } else {
    const recentMatch = working.match(/(?:近|最近|last|past)\s*(\d+|一|两|二|三|五)\s*(?:年|years?)/i);
    if (recentMatch) {
      const numMap: Record<string, number> = { 一: 1, 两: 2, 二: 2, 三: 3, 五: 5 };
      const n = numMap[recentMatch[1]] ?? Number(recentMatch[1]);
      if (Number.isFinite(n) && n > 0 && n <= 20) {
        yearFrom = currentYear - n;
        explanations.push(`近 ${n} 年 (≥${yearFrom})`);
      }
    } else if (/今年|this\s+year/i.test(working)) {
      yearFrom = currentYear;
      explanations.push(`今年 (${currentYear})`);
    }
  }

  if (/\boa\s*:\s*true\b|可抓全文|开源全文|免费全文|open\s+access/i.test(working)) {
    oaOnly = true;
    working = working.replace(/\boa\s*:\s*true\b|open\s+access/gi, ' ');
    explanations.push('仅可抓全文 OA');
  }

  if (/\b(?:rct|meta-analysis|meta\s+analysis)\b|随机对照|荟萃分析/i.test(working)) {
    studyDesign = 'rct_meta';
    explanations.push('RCT / Meta-Analysis');
  } else if (/预印本|\bpreprint\b/i.test(working)) {
    studyDesign = 'preprint';
    explanations.push('预印本');
  } else if (/开源代码|开源项目|\bgithub\s+repo\b/i.test(working)) {
    studyDesign = 'repo';
    explanations.push('开源代码');
  }

  if (/最新|近期|\blatest\b|\brecent\b/i.test(working) && sortBy === 'relevance') {
    sortBy = 'latest';
  }

  // Extract explicit au:"..." or author:...
  working = working.replace(/(?:au|author)\s*:\s*(?:"([^"]+)"|([^\s]+))/gi, (_, quoted?: string, bare?: string) => {
    const val = (quoted ?? bare ?? '').trim();
    if (val && !authors.includes(val)) authors.push(val);
    return ' ';
  });

  // Extract explicit journal:"..."
  working = working.replace(/(?:journal|venue)\s*:\s*(?:"([^"]+)"|([^\s]+))/gi, (_, quoted?: string, bare?: string) => {
    const val = (quoted ?? bare ?? '').trim();
    if (val && !journals.includes(val)) journals.push(val);
    return ' ';
  });

  // Detect well-known journals mentioned in natural language (only if not already a pure boolean expression)
  const alreadyBoolean = /\b(?:AND|OR|NOT)\b/.test(trimmed);
  if (!alreadyBoolean) {
    for (const jp of KNOWN_JOURNAL_PATTERNS) {
      if (jp.re.test(working)) {
        if (!journals.includes(jp.canonical)) {
          journals.push(jp.canonical);
        }
        working = working.replace(jp.re, ' ');
      }
      jp.re.lastIndex = 0;
    }
  }

  // Handle Chinese exclusion phrases like "排除小鼠" / "非动物实验" / "不要综述"
  const excludedTerms: string[] = [];
  working = working.replace(/(?:排除|不要|非|不含|剔除)\s*([A-Za-z0-9\-\u4e00-\u9fff]{2,16})/g, (_, term: string) => {
    const clean = term.trim();
    if (clean) excludedTerms.push(clean);
    return ' ';
  });

  let finalQuery = working.trim();
  if (!alreadyBoolean) {
    for (const re of CN_STOP_PHRASES) {
      finalQuery = finalQuery.replace(re, ' ');
    }
    finalQuery = finalQuery
      .replace(/[，。；、？！?!]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // If multiple clean tokens remain, join with AND for precision (while preserving quoted phrases)
    const tokens = finalQuery.match(/"[^"]+"|\S+/g) ?? [];
    if (tokens.length > 1) {
      finalQuery = tokens.join(' AND ');
    }
  }

  if (excludedTerms.length > 0) {
    const notClause = excludedTerms
      .map((t) => `NOT ${t.includes(' ') ? `"${t}"` : t}`)
      .join(' AND ');
    finalQuery = finalQuery ? `${finalQuery} AND ${notClause}` : notClause;
  }

  if (authors.length > 0) explanations.push(`作者: ${authors.join(', ')}`);
  if (journals.length > 0) explanations.push(`期刊: ${journals.join(', ')}`);

  return {
    rawInput: trimmed,
    query: finalQuery.trim(),
    authors,
    journals,
    yearFrom,
    minCitations,
    oaOnly,
    studyDesign,
    sortBy,
    explanation:
      explanations.length > 0
        ? explanations.join(' · ')
        : finalQuery
          ? `检索式: ${finalQuery}`
          : '全量浏览',
  };
}

function normalizeDoiKey(doi?: string | null): string | null {
  if (!doi) return null;
  const clean = doi.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').toLowerCase();
  return clean || null;
}

function normalizeTitleKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
}

function paperDedupKey(p: Pick<PaperItem, 'id' | 'title_en' | 'identifiers' | 'links'>): string {
  const doi = normalizeDoiKey(p.identifiers?.doi);
  if (doi) return `doi:${doi}`;
  if (p.identifiers?.pmid) return `pmid:${p.identifiers.pmid.trim()}`;
  const arxivMatch = p.links.arxiv_url?.match(/arxiv\.org\/(?:abs|pdf|html)\/([0-9]{4}\.[0-9]{4,5})/i);
  if (arxivMatch?.[1]) return `arxiv:${arxivMatch[1]}`;
  return `title:${normalizeTitleKey(p.title_en)}`;
}

function matchesStructuredFilters(
  paper: PaperItem,
  spec: FederatedSearchSpec,
): boolean {
  if (spec.yearFrom !== null) {
    const yearStr = (paper.published_at || paper.date || '').slice(0, 4);
    const yr = Number(yearStr);
    if (Number.isFinite(yr) && yr > 0 && yr < spec.yearFrom) {
      return false;
    }
  }
  if (spec.minCitations > 0 && (paper.metrics.citations ?? 0) < spec.minCitations) {
    return false;
  }
  if (spec.oaOnly) {
    const hasDirectOa = Boolean(
      paper.open_access ||
        paper.links.pdf_url ||
        paper.links.arxiv_url ||
        paper.identifiers?.pmcid ||
        paper.item_type === 'repo',
    );
    if (!hasDirectOa) return false;
  }
  if (spec.studyDesign === 'rct_meta') {
    const d = paper.clinical_card?.study_design;
    const text = `${paper.title_en} ${paper.hf_ai_summary ?? ''}`.toLowerCase();
    const looksLikeRctMeta =
      d === 'rct' ||
      d === 'meta_analysis' ||
      /\brandomized\b|\bmeta-analysis\b|\bclinical trial\b/.test(text);
    if (!looksLikeRctMeta) return false;
  } else if (spec.studyDesign === 'preprint') {
    const isPreprint =
      paper.clinical_card?.study_design === 'preprint' ||
      Boolean(paper.links.arxiv_url) ||
      (paper.sources ?? []).some((s) => /arxiv|rxiv/i.test(s));
    if (!isPreprint) return false;
  } else if (spec.studyDesign === 'repo') {
    if (paper.item_type !== 'repo' && !paper.links.github_repo) return false;
  }
  return true;
}

function summaryToPaperItem(summary: IndexPaperSummary): PaperItem {
  return {
    id: summary.id,
    date: summary.date,
    discipline: summary.discipline,
    item_type: summary.item_type,
    sources: summary.sources,
    source_label: summary.source_label,
    journal: summary.journal,
    open_access: summary.open_access,
    identifiers: summary.identifiers,
    mesh_terms: summary.mesh_terms,
    clinical_card: summary.clinical_card,
    repo_card: summary.repo_card,
    score_breakdown: summary.score_breakdown,
    title_en: summary.title_en,
    title_zh: summary.title_zh,
    authors: summary.authors,
    published_at: summary.published_at,
    metrics: summary.metrics,
    links: summary.links,
    tags: summary.tags,
    hf_ai_summary: summary.one_liner_zh || null,
    study_card: {
      one_liner_zh: summary.one_liner_zh || summary.title_zh,
      pain_point: '',
      core_method: [],
      key_results: '',
      limitations: '',
      why_read: '',
    },
    content_source: summary.content_source,
    content_path: '',
  };
}

/**
 * Executes a federated local + multi-source remote academic search with deduplication,
 * structured filtering, note cross-referencing, and configurable sorting.
 */
export async function executeFederatedSearch(params: {
  spec: FederatedSearchSpec;
  discipline: DisciplineId;
  localPapers: readonly IndexPaperSummary[];
  notesByPaperId?: ReadonlyMap<string, number>;
  http: FeedHttpAdapter;
  includeRemote?: boolean;
  maxPerSource?: number;
  timeoutMs?: number;
  now?: number;
}): Promise<FederatedSearchResult> {
  const now = params.now ?? Date.now();
  const { spec, discipline, localPapers, notesByPaperId, http } = params;
  const includeRemote = params.includeRemote !== false;

  const syntheticTopic: InterestTopicRecord = {
    id: `fed-search-${now}`,
    label: spec.query || spec.rawInput || 'Search',
    keywords: extractPositiveTerms(spec.query),
    query: spec.query || undefined,
    authors: spec.authors.length > 0 ? spec.authors : undefined,
    journals: spec.journals.length > 0 ? spec.journals : undefined,
    polarity: 'boost',
    weight: 3.0,
    muteBehavior: 'hide',
    color: 'cyan',
    pinned: false,
    liveFetch: true,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  // 1. Local search across workspace papers (filter structured thresholds AFTER merging with fresher remote metrics)
  const localHits: PaperItem[] = [];
  for (const summary of localPapers) {
    const hasQueryCriteria = Boolean(
      spec.query || spec.authors.length > 0 || spec.journals.length > 0,
    );
    if (hasQueryCriteria && !matchesKeywordSubscription(summary, syntheticTopic)) {
      continue;
    }
    localHits.push(summaryToPaperItem(summary));
  }

  // 2. Remote federated search across open academic APIs
  let remoteItems: PaperItem[] = [];
  let sourcesQueried: string[] = ['local_workspace'];
  let errors: Array<{ source: string; message: string }> = [];

  if (
    includeRemote &&
    (spec.query || spec.authors.length > 0 || spec.journals.length > 0)
  ) {
    const remoteRes = await fetchPapersForKeywordSubscription(
      syntheticTopic,
      discipline,
      http,
      {
        maxPerSource: params.maxPerSource ?? 12,
        timeoutMs: params.timeoutMs ?? 12_000,
        now,
      },
    );
    sourcesQueried = ['local_workspace', ...remoteRes.sourcesQueried];
    errors = remoteRes.errors;
    remoteItems = remoteRes.items;
  }

  // 3. Merge & deduplicate local + remote hits
  const merged = new Map<string, FederatedSearchHit>();

  for (const item of localHits) {
    const key = paperDedupKey(item);
    merged.set(key, {
      paper: item,
      origin: 'local',
      relevanceScore: item.metrics.relevance_score + 0.5,
      matchedNotesCount: notesByPaperId?.get(item.id) ?? 0,
    });
  }

  for (const item of remoteItems) {
    const key = paperDedupKey(item);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        paper: item,
        origin: 'remote',
        relevanceScore: item.metrics.relevance_score,
        matchedNotesCount: notesByPaperId?.get(item.id) ?? 0,
      });
    } else {
      const citations = Math.max(
        existing.paper.metrics.citations ?? 0,
        item.metrics.citations ?? 0,
      );
      merged.set(key, {
        paper: {
          ...existing.paper,
          open_access: Boolean(existing.paper.open_access || item.open_access),
          journal: existing.paper.journal ?? item.journal,
          identifiers: { ...item.identifiers, ...existing.paper.identifiers },
          metrics: {
            ...existing.paper.metrics,
            citations: citations > 0 ? citations : existing.paper.metrics.citations,
          },
          links: {
            ...existing.paper.links,
            pdf_url: existing.paper.links.pdf_url ?? item.links.pdf_url,
          },
        },
        origin: 'both',
        relevanceScore: Math.max(existing.relevanceScore, item.metrics.relevance_score) + 0.8,
        matchedNotesCount: existing.matchedNotesCount,
      });
    }
  }

  const hits = Array.from(merged.values()).filter((h) =>
    matchesStructuredFilters(h.paper, spec),
  );
  if (spec.sortBy === 'citations') {
    hits.sort((a, b) => computeImpactSortValue(b.paper as unknown as IndexPaperSummary) - computeImpactSortValue(a.paper as unknown as IndexPaperSummary));
  } else if (spec.sortBy === 'latest') {
    hits.sort((a, b) =>
      (b.paper.published_at || b.paper.date || '').localeCompare(
        a.paper.published_at || a.paper.date || '',
      ),
    );
  } else {
    hits.sort(
      (a, b) =>
        b.relevanceScore - a.relevanceScore ||
        (b.paper.metrics.citations ?? 0) - (a.paper.metrics.citations ?? 0),
    );
  }

  return {
    spec,
    hits,
    localCount: localHits.length,
    remoteCount: remoteItems.length,
    sourcesQueried,
    errors,
    executedAt: now,
  };
}

interface OpenAlexSnowballWork {
  id?: string;
  doi?: string | null;
  display_name?: string | null;
  publication_date?: string | null;
  cited_by_count?: number;
  open_access?: { is_oa?: boolean; oa_url?: string | null };
  primary_location?: {
    landing_page_url?: string | null;
    pdf_url?: string | null;
    source?: { display_name?: string | null } | null;
  } | null;
  authorships?: Array<{ author?: { display_name?: string | null } | null }>;
  referenced_works?: string[];
}

function openAlexWorkToPaperItem(work: OpenAlexSnowballWork, tag: string, today: string): PaperItem | null {
  const title = (work.display_name ?? '').trim();
  if (!title) return null;
  const doi = normalizeDoiKey(work.doi);
  const shortId = work.id?.split('/').pop() ?? normalizeTitleKey(title).slice(0, 28);
  const id = doi ? `doi:${doi}` : `openalex:${shortId}`;
  const publishedDate = clampFeedDate(work.publication_date ?? today, today);
  const authors = (work.authorships ?? [])
    .map((a) => a.author?.display_name?.trim() ?? '')
    .filter(Boolean)
    .slice(0, 8);
  const journal = work.primary_location?.source?.display_name?.trim() || null;
  const citations = typeof work.cited_by_count === 'number' ? Math.max(0, Math.round(work.cited_by_count)) : 0;
  const pdfUrl = work.primary_location?.pdf_url ?? work.open_access?.oa_url ?? null;
  const primaryUrl =
    work.primary_location?.landing_page_url ??
    (doi ? `https://doi.org/${doi}` : null) ??
    work.id ??
    null;

  return {
    id,
    date: publishedDate,
    published_at: publishedDate,
    title_en: title,
    title_zh: title,
    authors,
    tags: [tag, journal ?? 'OpenAlex'].filter(Boolean),
    item_type: 'paper',
    journal,
    open_access: Boolean(work.open_access?.is_oa || pdfUrl),
    identifiers: doi ? { doi } : undefined,
    metrics: {
      upvotes: 0,
      github_stars: 0,
      relevance_score: Math.min(10, 6.2 + Math.log10(citations + 1) * 1.4),
      citations,
    },
    links: {
      hf_url: null,
      arxiv_url: null,
      pdf_url: pdfUrl,
      github_repo: null,
      project_page: primaryUrl,
      primary_url: primaryUrl,
    },
    sources: ['openalex_snowball'],
    source_label: journal ?? 'OpenAlex',
    hf_ai_summary: null,
    study_card: {
      one_liner_zh: `${tag} · ${journal ?? 'OpenAlex'} · 引用 ${citations}`,
      pain_point: '',
      core_method: [],
      key_results: '',
      limitations: '',
      why_read: tag,
    },
    content_source: 'abstract_only',
    content_path: '',
  };
}

/**
 * Citation Snowballing (Forward Citations + Backward References) via OpenAlex Works API.
 * Resolves seed paper by DOI or title, then fetches top cited-by works and key references in parallel.
 */
export async function fetchCitationSnowball(params: {
  title: string;
  doi?: string | null;
  http: FeedHttpAdapter;
  limit?: number;
  timeoutMs?: number;
  now?: number;
}): Promise<CitationSnowballResult> {
  const now = params.now ?? Date.now();
  const today = getLocalIsoDate(now);
  const limit = Math.max(3, Math.min(15, params.limit ?? 8));
  const timeoutMs = params.timeoutMs ?? 10_000;
  const errors: string[] = [];

  const cleanDoi = normalizeDoiKey(params.doi);
  const resolveUrl = cleanDoi
    ? `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(cleanDoi)}?mailto=scholarpulse@example.com`
    : `https://api.openalex.org/works?search=${encodeURIComponent(params.title.trim())}&per-page=1&mailto=scholarpulse@example.com`;

  const seedResp = await params.http.getText(resolveUrl, {
    timeoutMs,
    headers: { Accept: 'application/json' },
  });
  if (!seedResp.ok) {
    return {
      seedTitle: params.title,
      seedIdentifier: cleanDoi ?? params.title,
      citedBy: [],
      references: [],
      errors: [`OpenAlex 种子定位失败: ${seedResp.message}`],
      fetchedAt: now,
    };
  }

  let seedWork: OpenAlexSnowballWork | null = null;
  try {
    const parsed = JSON.parse(seedResp.value.body) as OpenAlexSnowballWork & {
      results?: OpenAlexSnowballWork[];
    };
    seedWork = Array.isArray(parsed.results) ? (parsed.results[0] ?? null) : parsed;
  } catch (err) {
    return {
      seedTitle: params.title,
      seedIdentifier: cleanDoi ?? params.title,
      citedBy: [],
      references: [],
      errors: [`OpenAlex 响应解析失败: ${err instanceof Error ? err.message : String(err)}`],
      fetchedAt: now,
    };
  }

  const openAlexId = seedWork?.id?.split('/').pop();
  if (!openAlexId) {
    return {
      seedTitle: params.title,
      seedIdentifier: cleanDoi ?? params.title,
      citedBy: [],
      references: [],
      errors: ['未在 OpenAlex 找到该文献的引文图谱记录'],
      fetchedAt: now,
    };
  }

  const refIds = (seedWork?.referenced_works ?? [])
    .map((u) => u.split('/').pop())
    .filter((id): id is string => Boolean(id))
    .slice(0, limit);

  const citedByUrl =
    `https://api.openalex.org/works?filter=cites:${encodeURIComponent(openAlexId)}` +
    `&sort=cited_by_count:desc&per-page=${limit}&mailto=scholarpulse@example.com`;

  const refsUrl =
    refIds.length > 0
      ? `https://api.openalex.org/works?filter=openalex:${encodeURIComponent(refIds.join('|'))}` +
        `&sort=cited_by_count:desc&per-page=${limit}&mailto=scholarpulse@example.com`
      : null;

  const [citedByResp, refsResp] = await Promise.all([
    params.http.getText(citedByUrl, { timeoutMs, headers: { Accept: 'application/json' } }),
    refsUrl
      ? params.http.getText(refsUrl, { timeoutMs, headers: { Accept: 'application/json' } })
      : Promise.resolve(null),
  ]);

  const citedBy: PaperItem[] = [];
  if (citedByResp.ok) {
    try {
      const parsed = JSON.parse(citedByResp.value.body) as { results?: OpenAlexSnowballWork[] };
      for (const w of parsed.results ?? []) {
        const item = openAlexWorkToPaperItem(w, '前向引用', today);
        if (item) citedBy.push(item);
      }
    } catch {
      errors.push('前向引用列表解析失败');
    }
  } else {
    errors.push(`前向引用拉取失败: ${citedByResp.message}`);
  }

  const references: PaperItem[] = [];
  if (refsResp) {
    if (refsResp.ok) {
      try {
        const parsed = JSON.parse(refsResp.value.body) as { results?: OpenAlexSnowballWork[] };
        for (const w of parsed.results ?? []) {
          const item = openAlexWorkToPaperItem(w, '后向参考', today);
          if (item) references.push(item);
        }
      } catch {
        errors.push('后向参考文献解析失败');
      }
    } else {
      errors.push(`后向参考文献拉取失败: ${refsResp.message}`);
    }
  }

  return {
    seedTitle: seedWork?.display_name ?? params.title,
    seedIdentifier: openAlexId,
    citedBy,
    references,
    errors,
    fetchedAt: now,
  };
}

function sanitizeMermaidLabel(raw: string, maxLen = 36): string {
  const clean = raw.replace(/["[\](){}|`<>]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean || 'Paper';
}

/**
 * Builds a structured Deep Research synthesis report, side-by-side comparison matrix,
 * and Mermaid mindmap from federated search hits. Works 100% offline/without BYOK!
 */
export function buildDeepResearchSynthesis(
  spec: FederatedSearchSpec,
  hits: readonly FederatedSearchHit[],
  now = Date.now(),
): DeepResearchSynthesis {
  const topHits = hits.slice(0, 8);
  const citedPapers = topHits.map((h) => h.paper);

  const matrix: DeepResearchMatrixRow[] = topHits.map((hit, idx) => {
    const p = hit.paper;
    const year = (p.published_at || p.date || '').slice(0, 4) || '—';
    const venue = p.journal || p.source_label || p.sources?.[0] || 'Preprint';
    const citations = p.metrics.citations ?? 0;
    const evidenceOrType = p.clinical_card?.study_design
      ? p.clinical_card.study_design.toUpperCase()
      : p.item_type === 'repo'
        ? `REPO ★${p.metrics.github_stars}`
        : 'PAPER';
    const takeaway = (
      p.study_card?.one_liner_zh ||
      p.hf_ai_summary ||
      p.title_zh ||
      p.title_en
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);

    return {
      index: idx + 1,
      paperId: p.id,
      title: p.title_zh && p.title_zh !== p.title_en ? `${p.title_zh} (${p.title_en})` : p.title_en,
      year,
      venue,
      citations,
      openAccess: Boolean(p.open_access || p.links.pdf_url || p.links.arxiv_url),
      evidenceOrType,
      keyTakeaway: takeaway,
    };
  });

  const oaCount = matrix.filter((r) => r.openAccess).length;
  const totalCitations = matrix.reduce((acc, r) => acc + r.citations, 0);
  const rootLabel = sanitizeMermaidLabel(spec.query || spec.rawInput || 'Research Topic', 28);

  const mindmapLines = [
    'mindmap',
    `  root((${rootLabel}))`,
  ];
  const byVenue = new Map<string, DeepResearchMatrixRow[]>();
  for (const row of matrix) {
    const list = byVenue.get(row.venue) ?? [];
    list.push(row);
    byVenue.set(row.venue, list);
  }
  for (const [venue, rows] of Array.from(byVenue.entries()).slice(0, 4)) {
    mindmapLines.push(`    ${sanitizeMermaidLabel(venue, 22)}`);
    for (const r of rows.slice(0, 3)) {
      mindmapLines.push(`      [${r.index}] ${sanitizeMermaidLabel(r.title, 32)} (${r.year})`);
    }
  }
  const mermaidMindmap = mindmapLines.join('\n');

  const mdLines: string[] = [
    `## 深度文献调研报告：${spec.rawInput || spec.query}`,
    '',
    `- **解析检索式**：\`${spec.query || '全量'}\`（${spec.explanation}）`,
    `- **核心命中**：精选 Top **${matrix.length}** 篇（共命中 ${hits.length} 篇），其中 **${oaCount}** 篇支持 App 内直读全文，累计被引 **${totalCitations}** 次。`,
    '',
    '### 核心文献速览与可点击引用',
  ];

  for (const row of matrix) {
    mdLines.push(
      `${row.index}. **[${row.title}](#/paper/${encodeURIComponent(row.paperId)})** — *${row.venue}* (${row.year}) · 引用 ${row.citations} · ${row.openAccess ? 'OA 全文' : '题录'}`,
    );
    if (row.keyTakeaway) {
      mdLines.push(`   > ${row.keyTakeaway}`);
    }
  }

  return {
    spec,
    markdownReport: mdLines.join('\n'),
    matrix,
    mermaidMindmap,
    citedPapers,
    generatedAt: now,
  };
}
