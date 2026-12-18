import type { DisciplineId, PaperItem, StudyCard } from '../types/paper';
import type { FeedHttpAdapter, InterestTopicRecord } from './contracts';
import { extractClinicalEvidenceCard } from './clinicalCard';
import { clampFeedDate, getLocalIsoDate } from './dateUtils';
import { extractRepoIntelCard, slugifyGitHubRepoId } from './githubRadarFetcher';
import {
  compileToArxivQuery,
  compileToEuropePmcQuery,
  compileToGitHubQuery,
  compileToOpenAlexSearch,
} from './keywordQueryEngine';
import { parseRssOrAtomXml } from './sourceFetcher';

export interface KeywordFetchOptions {
  maxPerSource?: number;
  timeoutMs?: number;
  now?: number;
}

export interface KeywordFetchSourceError {
  source: 'europe_pmc' | 'openalex' | 'arxiv' | 'github';
  message: string;
}

export interface KeywordFetchResult {
  topicId: string;
  items: PaperItem[];
  fetchedAt: number;
  sourcesQueried: Array<'europe_pmc' | 'openalex' | 'arxiv' | 'github'>;
  errors: KeywordFetchSourceError[];
}

const ARXIV_ID_RE = /arxiv\.org\/(?:abs|pdf|html)\/([0-9]{4}\.[0-9]{4,5}(?:v[0-9]+)?)/i;
const DOI_CLEAN_RE = /^https?:\/\/(?:dx\.)?doi\.org\//i;

function hasSubscriptionCriteria(topic: InterestTopicRecord): boolean {
  return Boolean(
    topic.query?.trim() ||
      topic.keywords.some((k) => k.trim().length > 0) ||
      (topic.authors && topic.authors.some((a) => a.trim().length > 0)) ||
      (topic.journals && topic.journals.some((j) => j.trim().length > 0)),
  );
}

function normalizeDoi(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(DOI_CLEAN_RE, '').trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim();
}

function stripTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildFallbackStudyCard(summary: string, sourceHint: string): StudyCard {
  const clean = summary.trim();
  const oneLiner = clean.length > 180 ? `${clean.slice(0, 177)}...` : clean || sourceHint;
  return {
    one_liner_zh: oneLiner,
    pain_point: '',
    core_method: [],
    key_results: '',
    limitations: '',
    why_read: sourceHint,
  };
}

function reconstructInvertedAbstract(
  inverted: Record<string, number[]> | null | undefined,
): string {
  if (!inverted || typeof inverted !== 'object') return '';
  const words: string[] = [];
  for (const [token, positions] of Object.entries(inverted)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === 'number' && pos >= 0 && pos < 12000) {
        words[pos] = token;
      }
    }
  }
  return words.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

interface EuropePmcRecord {
  id?: string;
  pmid?: string;
  pmcid?: string;
  doi?: string;
  title?: string;
  authorString?: string;
  journalTitle?: string;
  firstPublicationDate?: string;
  pubYear?: string;
  abstractText?: string;
  isOpenAccess?: string;
  citedByCount?: number;
  fullTextUrlList?: {
    fullTextUrl?: Array<{
      availability?: string;
      availabilityCode?: string;
      documentStyle?: string;
      url?: string;
    }>;
  };
}

interface EuropePmcSearchResponse {
  resultList?: {
    result?: EuropePmcRecord[];
  };
}

interface OpenAlexWork {
  id?: string;
  doi?: string | null;
  title?: string | null;
  display_name?: string | null;
  publication_date?: string | null;
  cited_by_count?: number;
  open_access?: {
    is_oa?: boolean;
    oa_url?: string | null;
  };
  primary_location?: {
    landing_page_url?: string | null;
    pdf_url?: string | null;
    source?: {
      display_name?: string | null;
    } | null;
  } | null;
  best_oa_location?: {
    landing_page_url?: string | null;
    pdf_url?: string | null;
  } | null;
  authorships?: Array<{
    author?: {
      display_name?: string | null;
    } | null;
  }>;
  abstract_inverted_index?: Record<string, number[]> | null;
  ids?: {
    pmid?: string | null;
    pmcid?: string | null;
    doi?: string | null;
  };
}

interface OpenAlexSearchResponse {
  results?: OpenAlexWork[];
}

interface GitHubRepoSearchItem {
  full_name?: string;
  description?: string | null;
  html_url?: string;
  homepage?: string | null;
  stargazers_count?: number;
  forks_count?: number;
  language?: string | null;
  license?: { spdx_id?: string | null } | null;
  topics?: string[];
  updated_at?: string;
  pushed_at?: string;
  owner?: { login?: string };
}

interface GitHubRepoSearchResponse {
  items?: GitHubRepoSearchItem[];
}

async function fetchFromEuropePmc(
  topic: InterestTopicRecord,
  http: FeedHttpAdapter,
  maxResults: number,
  timeoutMs: number,
  now: number,
): Promise<PaperItem[]> {
  const compiled = compileToEuropePmcQuery(topic);
  if (!compiled) return [];
  const url =
    `https://www.ebi.ac.uk/europepmc/webservices/rest/search` +
    `?query=${encodeURIComponent(compiled)}` +
    `&format=json&resultType=core&pageSize=${encodeURIComponent(String(maxResults))}` +
    `&sort=${encodeURIComponent('P_PDATE_D desc')}`;

  const resp = await http.getText(url, {
    timeoutMs,
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(resp.message);
  }
  const parsed = JSON.parse(resp.value.body) as EuropePmcSearchResponse;
  const rows = parsed.resultList?.result ?? [];
  const today = getLocalIsoDate(now);
  const items: PaperItem[] = [];

  for (const row of rows) {
    const title = stripTags(row.title ?? '');
    if (!title) continue;
    const pmid = row.pmid?.trim() || null;
    const pmcid = row.pmcid?.trim() || null;
    const doi = normalizeDoi(row.doi);
    const id = pmid
      ? `pmid:${pmid}`
      : pmcid
        ? `pmcid:${pmcid}`
        : doi
          ? `doi:${doi}`
          : `epmc:${row.id ?? normalizeTitleKey(title).slice(0, 32)}`;

    const pubDateRaw = row.firstPublicationDate || (row.pubYear ? `${row.pubYear}-01-01` : today);
    const publishedDate = clampFeedDate(pubDateRaw, today);
    const authors = (row.authorString ?? '')
      .split(/,\s*/)
      .map((a) => a.trim())
      .filter(Boolean)
      .slice(0, 12);
    const abstract = stripTags(row.abstractText ?? '');
    const journal = row.journalTitle?.trim() || null;
    const isOa = row.isOpenAccess === 'Y' || Boolean(pmcid);
    const citations =
      typeof row.citedByCount === 'number' && Number.isFinite(row.citedByCount)
        ? Math.max(0, Math.round(row.citedByCount))
        : 0;

    const fullTextUrls = row.fullTextUrlList?.fullTextUrl ?? [];
    const pdfEntry = fullTextUrls.find((u) => u.documentStyle === 'pdf' && u.url);
    const htmlEntry = fullTextUrls.find((u) => u.documentStyle === 'html' && u.url);
    const primaryUrl =
      (pmcid ? `https://europepmc.org/article/PMC/${pmcid}` : null) ??
      (pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : null) ??
      (doi ? `https://doi.org/${doi}` : null) ??
      htmlEntry?.url ??
      null;
    const pdfUrl =
      pdfEntry?.url ??
      (pmcid ? `https://europepmc.org/articles/${pmcid}?pdf=render` : null);

    const clinicalCard = extractClinicalEvidenceCard({
      title,
      abstract,
      journal: journal ?? undefined,
    });

    items.push({
      id,
      date: publishedDate,
      published_at: publishedDate,
      title_en: title,
      title_zh: title,
      authors,
      tags: [topic.label, journal ?? 'Europe PMC'].filter(Boolean),
      item_type: 'paper',
      discipline: 'medicine',
      journal,
      open_access: isOa,
      identifiers: {
        ...(pmid ? { pmid } : {}),
        ...(pmcid ? { pmcid } : {}),
        ...(doi ? { doi } : {}),
      },
      clinical_card: clinicalCard,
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
      sources: ['europe_pmc_live'],
      source_label: journal ?? 'Europe PMC',
      hf_ai_summary: abstract || null,
      study_card: buildFallbackStudyCard(abstract, `Europe PMC · ${topic.label}`),
      content_source: pmcid ? 'pmc_oa_fulltext' : 'pubmed_abstract',
      content_path: '',
      enrichment_source: 'fallback',
    });
  }
  return items;
}

async function fetchFromOpenAlex(
  topic: InterestTopicRecord,
  discipline: DisciplineId,
  http: FeedHttpAdapter,
  maxResults: number,
  timeoutMs: number,
  now: number,
): Promise<PaperItem[]> {
  const search = compileToOpenAlexSearch(topic);
  if (!search) return [];

  const params = new URLSearchParams();
  params.set('search', search);
  params.set('per-page', String(maxResults));
  params.set('sort', 'publication_date:desc');
  params.set('mailto', 'scholarpulse@example.com');

  const url = `https://api.openalex.org/works?${params.toString()}`;
  const resp = await http.getText(url, {
    timeoutMs,
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(resp.message);
  }
  const parsed = JSON.parse(resp.value.body) as OpenAlexSearchResponse;
  const rows = parsed.results ?? [];
  const today = getLocalIsoDate(now);
  const items: PaperItem[] = [];

  for (const work of rows) {
    const title = stripTags(work.display_name ?? work.title ?? '');
    if (!title) continue;
    const doi = normalizeDoi(work.doi ?? work.ids?.doi);
    const pmidRaw =
      work.ids?.pmid?.replace(/^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\//i, '').replace(/\/$/, '') ?? null;
    const pmcidRaw =
      work.ids?.pmcid?.replace(/^https?:\/\/(?:www\.)?ncbi\.nlm\.nih\.gov\/pmc\/articles\//i, '').replace(/\/$/, '') ??
      null;
    const shortId = work.id?.split('/').pop() ?? normalizeTitleKey(title).slice(0, 32);
    const id = pmidRaw ? `pmid:${pmidRaw}` : doi ? `doi:${doi}` : `openalex:${shortId}`;

    const publishedDate = clampFeedDate(work.publication_date ?? today, today);
    const authors = (work.authorships ?? [])
      .map((a) => a.author?.display_name?.trim() ?? '')
      .filter(Boolean)
      .slice(0, 12);
    const abstract = reconstructInvertedAbstract(work.abstract_inverted_index);
    const journal = work.primary_location?.source?.display_name?.trim() || null;
    const citations =
      typeof work.cited_by_count === 'number' && Number.isFinite(work.cited_by_count)
        ? Math.max(0, Math.round(work.cited_by_count))
        : 0;
    const pdfUrl = work.best_oa_location?.pdf_url ?? work.primary_location?.pdf_url ?? null;
    const primaryUrl =
      work.primary_location?.landing_page_url ??
      work.open_access?.oa_url ??
      (doi ? `https://doi.org/${doi}` : null) ??
      work.id ??
      null;
    const isOa = Boolean(work.open_access?.is_oa || pdfUrl);

    const clinicalCard =
      discipline === 'medicine'
        ? extractClinicalEvidenceCard({ title, abstract, journal: journal ?? undefined })
        : undefined;

    items.push({
      id,
      date: publishedDate,
      published_at: publishedDate,
      title_en: title,
      title_zh: title,
      authors,
      tags: [topic.label, journal ?? 'OpenAlex'].filter(Boolean),
      item_type: 'paper',
      discipline,
      journal,
      open_access: isOa,
      identifiers: {
        ...(pmidRaw ? { pmid: pmidRaw } : {}),
        ...(pmcidRaw ? { pmcid: pmcidRaw } : {}),
        ...(doi ? { doi } : {}),
      },
      ...(clinicalCard ? { clinical_card: clinicalCard } : {}),
      metrics: {
        upvotes: 0,
        github_stars: 0,
        relevance_score: Math.min(10, 6.0 + Math.log10(citations + 1) * 1.5),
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
      sources: ['openalex_live'],
      source_label: journal ?? 'OpenAlex',
      hf_ai_summary: abstract || null,
      study_card: buildFallbackStudyCard(abstract, `OpenAlex · ${topic.label}`),
      content_source: pmcidRaw ? 'pmc_oa_fulltext' : 'abstract_only',
      content_path: '',
      enrichment_source: 'fallback',
    });
  }
  return items;
}

async function fetchFromArxiv(
  topic: InterestTopicRecord,
  http: FeedHttpAdapter,
  maxResults: number,
  timeoutMs: number,
  now: number,
): Promise<PaperItem[]> {
  const compiled = compileToArxivQuery(topic);
  if (!compiled) return [];
  const url =
    `https://export.arxiv.org/api/query` +
    `?search_query=${encodeURIComponent(compiled)}` +
    `&sortBy=submittedDate&sortOrder=descending&max_results=${encodeURIComponent(String(maxResults))}`;

  const resp = await http.getText(url, {
    timeoutMs,
    headers: { Accept: 'application/atom+xml, application/xml, text/xml' },
  });
  if (!resp.ok) {
    throw new Error(resp.message);
  }
  const feedRes = parseRssOrAtomXml(resp.value.body);
  if (!feedRes.ok) {
    throw new Error(feedRes.message);
  }
  const today = getLocalIsoDate(now);
  const items: PaperItem[] = [];

  for (const entry of feedRes.value.items) {
    const title = entry.title.trim();
    if (!title) continue;
    const arxivMatch = ARXIV_ID_RE.exec(entry.link);
    const arxivId = arxivMatch?.[1]?.replace(/v\d+$/, '') ?? null;
    const id = arxivId ?? `arxiv:${normalizeTitleKey(title).slice(0, 32)}`;
    const publishedDate = clampFeedDate(entry.published ?? today, today);
    const authors = entry.author
      ? entry.author
          .split(/,\s*/)
          .map((a: string) => a.trim())
          .filter(Boolean)
          .slice(0, 12)
      : [];

    items.push({
      id,
      date: publishedDate,
      published_at: publishedDate,
      title_en: title,
      title_zh: title,
      authors,
      tags: [topic.label, 'arXiv'],
      item_type: 'paper',
      discipline: 'ai-cs',
      open_access: true,
      metrics: {
        upvotes: 0,
        github_stars: 0,
        relevance_score: 6.8,
      },
      links: {
        hf_url: null,
        arxiv_url: arxivId ? `https://arxiv.org/abs/${arxivId}` : entry.link || null,
        pdf_url: arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : null,
        github_repo: null,
        project_page: entry.link || null,
        primary_url: entry.link || null,
      },
      sources: ['arxiv_live'],
      source_label: 'arXiv',
      hf_ai_summary: entry.summary || null,
      study_card: buildFallbackStudyCard(entry.summary, `arXiv · ${topic.label}`),
      content_source: arxivId ? 'arxiv_html' : 'abstract_only',
      content_path: '',
      enrichment_source: 'fallback',
    });
  }
  return items;
}

async function fetchFromGitHub(
  topic: InterestTopicRecord,
  http: FeedHttpAdapter,
  maxResults: number,
  timeoutMs: number,
  now: number,
): Promise<PaperItem[]> {
  const compiled = compileToGitHubQuery(topic);
  if (!compiled) return [];
  const url =
    `https://api.github.com/search/repositories` +
    `?q=${encodeURIComponent(compiled)}&sort=stars&order=desc&per_page=${encodeURIComponent(String(maxResults))}`;

  const resp = await http.getText(url, {
    timeoutMs,
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (!resp.ok) {
    throw new Error(resp.message);
  }
  const parsed = JSON.parse(resp.value.body) as GitHubRepoSearchResponse;
  const rows = parsed.items ?? [];
  const today = getLocalIsoDate(now);
  const items: PaperItem[] = [];

  for (const repo of rows) {
    const fullName = repo.full_name?.trim();
    if (!fullName) continue;
    const stars = repo.stargazers_count ?? 0;
    const forks = repo.forks_count ?? 0;
    const desc = repo.description?.trim() ?? '';
    const repoUrl = repo.html_url ?? `https://github.com/${fullName}`;
    const publishedDate = clampFeedDate(repo.pushed_at ?? repo.updated_at ?? today, today);
    const repoCard = extractRepoIntelCard({
      fullName,
      description: desc,
      language: repo.language ?? null,
      license: repo.license?.spdx_id ?? null,
      stars,
      forks,
      homepage: repo.homepage ?? null,
      topics: repo.topics ?? [],
    });
    const displayTitle = `${fullName}${desc ? ` — ${desc}` : ''}`;

    items.push({
      id: slugifyGitHubRepoId(fullName),
      date: publishedDate,
      published_at: publishedDate,
      title_en: displayTitle,
      title_zh: displayTitle,
      authors: repo.owner?.login ? [repo.owner.login] : [fullName.split('/')[0] ?? 'github'],
      tags: [topic.label, ...(repo.topics ?? []).slice(0, 3)],
      item_type: 'repo',
      discipline: 'github-radar',
      open_access: true,
      repo_card: repoCard,
      metrics: {
        upvotes: 0,
        github_stars: stars,
        relevance_score: Math.min(10, 6.0 + Math.log10(stars + 1) * 1.2),
      },
      links: {
        hf_url: null,
        arxiv_url: repoCard.arxiv_url ?? null,
        pdf_url: null,
        github_repo: repoUrl,
        project_page: repo.homepage ?? repoUrl,
        primary_url: repoUrl,
      },
      sources: ['github_live'],
      source_label: 'GitHub',
      hf_ai_summary: desc || null,
      study_card: buildFallbackStudyCard(desc || fullName, `GitHub · ${topic.label}`),
      content_source: 'github_readme',
      content_path: '',
      enrichment_source: 'fallback',
    });
  }
  return items;
}

function dedupeAndMergePapers(papers: PaperItem[]): PaperItem[] {
  const byKey = new Map<string, PaperItem>();

  const getDedupKey = (p: PaperItem): string => {
    const doi = normalizeDoi(p.identifiers?.doi);
    if (doi) return `doi:${doi.toLowerCase()}`;
    if (p.identifiers?.pmid) return `pmid:${p.identifiers.pmid.trim()}`;
    if (p.links.arxiv_url) {
      const m = ARXIV_ID_RE.exec(p.links.arxiv_url);
      if (m?.[1]) return `arxiv:${m[1].replace(/v\d+$/, '').toLowerCase()}`;
    }
    return `title:${normalizeTitleKey(p.title_en)}`;
  };

  for (const item of papers) {
    const key = getDedupKey(item);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      continue;
    }
    const mergedCitations = Math.max(
      existing.metrics.citations ?? 0,
      item.metrics.citations ?? 0,
    );
    const mergedTags = Array.from(new Set([...existing.tags, ...item.tags]));
    const mergedSources = Array.from(new Set([...(existing.sources ?? []), ...(item.sources ?? [])]));
    byKey.set(key, {
      ...existing,
      hf_ai_summary:
        (item.hf_ai_summary?.length ?? 0) > (existing.hf_ai_summary?.length ?? 0)
          ? item.hf_ai_summary
          : existing.hf_ai_summary,
      journal: existing.journal ?? item.journal,
      open_access: Boolean(existing.open_access || item.open_access),
      identifiers: {
        ...item.identifiers,
        ...existing.identifiers,
      },
      tags: mergedTags,
      sources: mergedSources,
      metrics: {
        ...existing.metrics,
        citations: mergedCitations > 0 ? mergedCitations : existing.metrics.citations,
        github_stars: Math.max(existing.metrics.github_stars, item.metrics.github_stars),
        relevance_score: Math.max(existing.metrics.relevance_score, item.metrics.relevance_score),
      },
      links: {
        ...existing.links,
        pdf_url: existing.links.pdf_url ?? item.links.pdf_url,
        primary_url: existing.links.primary_url ?? item.links.primary_url,
        project_page: existing.links.project_page ?? item.links.project_page,
      },
    });
  }

  return Array.from(byKey.values()).sort((a, b) =>
    (b.published_at || b.date || '').localeCompare(a.published_at || a.date || ''),
  );
}

/**
 * Live-fetch papers across open academic/code APIs for a single Stork keyword subscription.
 * Never throws on partial source failure — returns collected items + structured source errors.
 */
export async function fetchPapersForKeywordSubscription(
  topic: InterestTopicRecord,
  discipline: DisciplineId,
  http: FeedHttpAdapter,
  options?: KeywordFetchOptions,
): Promise<KeywordFetchResult> {
  const now = options?.now ?? Date.now();
  const maxPerSource = Math.max(3, Math.min(25, options?.maxPerSource ?? 12));
  const timeoutMs = options?.timeoutMs ?? 12_000;

  if (!hasSubscriptionCriteria(topic)) {
    return {
      topicId: topic.id,
      items: [],
      fetchedAt: now,
      sourcesQueried: [],
      errors: [],
    };
  }

  const sourcesToQuery: Array<'europe_pmc' | 'openalex' | 'arxiv' | 'github'> =
    discipline === 'medicine'
      ? ['europe_pmc', 'openalex']
      : discipline === 'github-radar'
        ? ['github', 'arxiv']
        : ['arxiv', 'openalex'];

  if (
    discipline !== 'medicine' &&
    topic.journals &&
    topic.journals.length > 0 &&
    !sourcesToQuery.includes('europe_pmc')
  ) {
    sourcesToQuery.push('europe_pmc');
  }

  const tasks = sourcesToQuery.map(async (source) => {
    try {
      let items: PaperItem[];
      if (source === 'europe_pmc') {
        items = await fetchFromEuropePmc(topic, http, maxPerSource, timeoutMs, now);
      } else if (source === 'openalex') {
        items = await fetchFromOpenAlex(topic, discipline, http, maxPerSource, timeoutMs, now);
      } else if (source === 'arxiv') {
        items = await fetchFromArxiv(topic, http, maxPerSource, timeoutMs, now);
      } else {
        items = await fetchFromGitHub(topic, http, maxPerSource, timeoutMs, now);
      }
      return { source, items, error: null as string | null };
    } catch (err) {
      return {
        source,
        items: [] as PaperItem[],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  const settled = await Promise.all(tasks);
  const allItems: PaperItem[] = [];
  const errors: KeywordFetchSourceError[] = [];

  for (const res of settled) {
    if (res.error) {
      errors.push({ source: res.source, message: res.error });
    } else {
      allItems.push(...res.items);
    }
  }

  return {
    topicId: topic.id,
    items: dedupeAndMergePapers(allItems),
    fetchedAt: now,
    sourcesQueried: sourcesToQuery,
    errors,
  };
}

/**
 * One-shot live search from the FeedPage search bar (e.g. `CRISPR AND NOT mouse`, `au:"Zhang"`, etc.).
 */
export async function searchLiveAcrossSources(
  rawQuery: string,
  discipline: DisciplineId,
  http: FeedHttpAdapter,
  options?: KeywordFetchOptions,
): Promise<KeywordFetchResult> {
  const trimmed = rawQuery.trim();
  const now = options?.now ?? Date.now();
  const transientTopic: InterestTopicRecord = {
    id: `live-search:${now}`,
    label: trimmed,
    keywords: trimmed ? [trimmed] : [],
    query: trimmed,
    polarity: 'boost',
    weight: 2.0,
    muteBehavior: 'hide',
    color: 'cyan',
    pinned: false,
    liveFetch: true,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  return fetchPapersForKeywordSubscription(transientTopic, discipline, http, options);
}
