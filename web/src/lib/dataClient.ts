import type { DailyBundle, DisciplineId, IndexManifest, IndexPaperSummary, PaperItem } from '../types/paper';
import {
  db,
  getCachedPaper,
  getCachedPaperMetasForWorkspace,
  getDataSourceSettings,
  invalidateCachedPapersMetaCache,
  saveCachedPapers,
  saveDataSourceSettings,
  type CachedPaperRecord,
} from './db';
import { fetchLiveHfDailyPapers } from './hfLiveClient';
import {
  analyzePaperSource,
  getLastIngestionReport,
  importLocalFileBytes,
  importSourceFromInput,
  ingestPaperFullText,
  probeHtmlDocument,
  type FullTextAggregatorId,
  type ImportedSourceResult,
  type IngestionOutcome,
} from '../ingestion/index';
import {
  DEFAULT_WORKSPACE_ID,
  clampFeedDate,
  diffIsoDays,
  getActiveWorkspaceId,
  getLocalIsoDate,
  isValidIsoDate,
} from '../studio/index';

interface StaticSeedManifest extends IndexManifest {
  papers?: PaperItem[];
}

const manifestCache = new Map<string, StaticSeedManifest>();
const dailyCache = new Map<string, DailyBundle>();
const contentCache = new Map<string, string>();

async function resolveBaseUrl(): Promise<string> {
  try {
    const cfg = await getDataSourceSettings();
    return cfg.remoteBaseUrl ? cfg.remoteBaseUrl.replace(/\/+$/, '') : '';
  } catch {
    return '';
  }
}

async function resolveWorkspaceDiscipline(workspaceId: string): Promise<DisciplineId> {
  if (workspaceId === 'medicine') return 'medicine';
  if (workspaceId === 'github-radar') return 'github-radar';
  if (workspaceId === 'ai-cs') return 'ai-cs';
  try {
    const ws = await db.workspaces.get(workspaceId);
    if (ws?.discipline === 'medicine') return 'medicine';
    if (ws?.discipline === 'github-radar') return 'github-radar';
    return 'ai-cs';
  } catch {
    return 'ai-cs';
  }
}

function isBiomedicalPaperId(paperId: string): boolean {
  return /^(pmid-|pmc-|medrxiv-|biorxiv-|doi-)/i.test(paperId);
}

function isGitHubRepoPaperId(paperId: string): boolean {
  return /^gh-/i.test(paperId);
}

function dataUrl(relativePath: string, remoteBaseUrl: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  if (remoteBaseUrl) {
    return `${remoteBaseUrl}/data/${clean}`;
  }
  return `./data/${clean}`;
}

export function resolveEffectiveCachedDate(
  row: Pick<CachedPaperRecord, 'date' | 'source' | 'updatedAt' | 'paper'>,
  localToday = getLocalIsoDate(),
): string {
  const fetchedDay = clampFeedDate(getLocalIsoDate(row.updatedAt), localToday, localToday);
  const normalized = clampFeedDate(row.date, fetchedDay, localToday);
  // WHY: Earlier versions stored repo.pushed_at (sometimes years old) as `date` on github_query
  // items, shattering TIME ARCHIVE across multi-year 1-item days. Re-bucket those onto their fetch
  // day while keeping `paper.published_at` intact.
  const isLegacyGithubBucket =
    row.source === 'live_custom' &&
    (row.paper.sources?.includes('github-search') ||
      (row.paper.discipline === 'github-radar' && row.paper.item_type === 'repo'));
  if (isLegacyGithubBucket && diffIsoDays(fetchedDay, normalized) > 3) {
    return fetchedDay;
  }
  return normalized;
}

export function paperToSummary(paper: PaperItem): IndexPaperSummary {
  return {
    id: paper.id,
    date: paper.date,
    item_type: paper.item_type,
    sources: paper.sources,
    source_label: paper.source_label,
    score_breakdown: paper.score_breakdown,
    title_en: paper.title_en,
    title_zh: paper.title_zh,
    authors: paper.authors,
    published_at: paper.published_at,
    metrics: paper.metrics,
    links: paper.links,
    tags: paper.tags,
    one_liner_zh: paper.study_card.one_liner_zh,
    content_source: paper.content_source,
    content_path: paper.content_path,
    enrichment_source: paper.enrichment_source,
    ...(paper.discipline ? { discipline: paper.discipline } : {}),
    ...(paper.journal !== undefined ? { journal: paper.journal } : {}),
    ...(paper.open_access !== undefined ? { open_access: paper.open_access } : {}),
    ...(paper.identifiers ? { identifiers: paper.identifiers } : {}),
    ...(paper.mesh_terms ? { mesh_terms: paper.mesh_terms } : {}),
    ...(paper.clinical_card ? { clinical_card: paper.clinical_card } : {}),
    ...(paper.repo_card ? { repo_card: paper.repo_card } : {}),
  };
}

export function invalidateDataClientCache(): void {
  manifestCache.clear();
  dailyCache.clear();
  contentCache.clear();
  invalidateCachedPapersMetaCache();
}

async function loadMedicalSeedManifest(force = false): Promise<StaticSeedManifest> {
  const cacheKey = 'medicine::local';
  if (!force && manifestCache.has(cacheKey)) {
    return manifestCache.get(cacheKey)!;
  }
  const empty: StaticSeedManifest = {
    updated_at: new Date().toISOString(),
    available_dates: [],
    recent_papers: [],
    papers: [],
  };
  try {
    const res = await fetch(dataUrl('med-seed.json', ''));
    if (!res.ok) return empty;
    const raw = (await res.json()) as Partial<StaticSeedManifest>;
    if (!raw || !Array.isArray(raw.recent_papers)) return empty;
    const seed: StaticSeedManifest = {
      updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : new Date().toISOString(),
      available_dates: Array.isArray(raw.available_dates) ? raw.available_dates : [],
      recent_papers: raw.recent_papers,
      papers: Array.isArray(raw.papers) ? raw.papers : [],
    };
    manifestCache.set(cacheKey, seed);
    return seed;
  } catch {
    return empty;
  }
}

async function loadGitHubSeedManifest(force = false): Promise<StaticSeedManifest> {
  const cacheKey = 'github-radar::local';
  if (!force && manifestCache.has(cacheKey)) {
    return manifestCache.get(cacheKey)!;
  }
  const empty: StaticSeedManifest = {
    updated_at: new Date().toISOString(),
    available_dates: [],
    recent_papers: [],
    papers: [],
  };
  try {
    const res = await fetch(dataUrl('github-seed.json', ''));
    if (!res.ok) return empty;
    const raw = (await res.json()) as Partial<StaticSeedManifest>;
    if (!raw || !Array.isArray(raw.recent_papers)) return empty;
    const seed: StaticSeedManifest = {
      updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : new Date().toISOString(),
      available_dates: Array.isArray(raw.available_dates) ? raw.available_dates : [],
      recent_papers: raw.recent_papers,
      papers: Array.isArray(raw.papers) ? raw.papers : [],
    };
    manifestCache.set(cacheKey, seed);
    return seed;
  } catch {
    return empty;
  }
}

export async function fetchIndexManifest(
  force = false,
  workspaceId?: string,
): Promise<IndexManifest> {
  const wsId = workspaceId ?? getActiveWorkspaceId();
  const discipline = await resolveWorkspaceDiscipline(wsId);
  const remoteBaseUrl = discipline === 'ai-cs' ? await resolveBaseUrl() : '';
  const cacheKey = `${discipline}::${remoteBaseUrl}`;

  let staticManifest: StaticSeedManifest = {
    updated_at: new Date().toISOString(),
    available_dates: [],
    recent_papers: [],
  };

  if (discipline === 'medicine') {
    staticManifest = await loadMedicalSeedManifest(force);
  } else if (discipline === 'github-radar') {
    staticManifest = await loadGitHubSeedManifest(force);
  } else if (!force && manifestCache.has(cacheKey)) {
    staticManifest = manifestCache.get(cacheKey)!;
  } else {
    try {
      const res = await fetch(dataUrl('index.json', remoteBaseUrl));
      if (res.ok) {
        staticManifest = (await res.json()) as StaticSeedManifest;
        manifestCache.set(cacheKey, staticManifest);
      } else if (remoteBaseUrl) {
        // Fallback to local bundled ./data/index.json if remote failed
        const localRes = await fetch(dataUrl('index.json', ''));
        if (localRes.ok) {
          staticManifest = (await localRes.json()) as StaticSeedManifest;
          manifestCache.set(`ai-cs::`, staticManifest);
        }
      } else {
        throw new Error(`无法加载索引清单 (${res.status})`);
      }
    } catch (err) {
      const cached = await getCachedPaperMetasForWorkspace(wsId, force);
      if (cached.length === 0) {
        throw err instanceof Error ? err : new Error('无法加载索引清单');
      }
    }
  }

  const localToday = getLocalIsoDate();
  const validStaticDates = staticManifest.available_dates.filter((d) => isValidIsoDate(d));
  const cachedRows = await getCachedPaperMetasForWorkspace(wsId, force);
  if (cachedRows.length === 0) {
    return {
      updated_at: staticManifest.updated_at,
      available_dates: validStaticDates,
      recent_papers: staticManifest.recent_papers,
    };
  }

  // Merge static papers + live/imported IndexedDB cached papers (dedup by id)
  const byId = new Map<string, IndexPaperSummary>();
  for (const p of staticManifest.recent_papers) {
    byId.set(p.id, p);
  }
  const datesSet = new Set<string>(validStaticDates);
  for (const row of cachedRows) {
    const effectiveDate = resolveEffectiveCachedDate(row, localToday);
    if (row.source !== 'imported_arxiv' && isValidIsoDate(effectiveDate)) {
      datesSet.add(effectiveDate);
    }
    // Keep richer LLM-enriched static paper if live paper is only fallback
    const existing = byId.get(row.id);
    if (existing && existing.enrichment_source === 'llm' && row.paper.enrichment_source !== 'llm') {
      continue;
    }
    const summary = paperToSummary(row.paper);
    byId.set(row.id, summary.date === effectiveDate ? summary : { ...summary, date: effectiveDate });
  }

  const available_dates = Array.from(datesSet).sort((a, b) => b.localeCompare(a));
  const recent_papers = Array.from(byId.values()).sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      b.metrics.relevance_score - a.metrics.relevance_score ||
      b.metrics.upvotes - a.metrics.upvotes,
  );

  return {
    updated_at: staticManifest.updated_at,
    available_dates,
    recent_papers,
  };
}

export async function fetchDailyBundle(
  date: string,
  force = false,
  workspaceId?: string,
): Promise<DailyBundle> {
  const wsId = workspaceId ?? getActiveWorkspaceId();
  const discipline = await resolveWorkspaceDiscipline(wsId);
  let staticPapers: PaperItem[] = [];

  if (discipline === 'medicine') {
    const seed = await loadMedicalSeedManifest(force);
    staticPapers = (seed.papers ?? []).filter((p) => p.date === date);
  } else if (discipline === 'github-radar') {
    const seed = await loadGitHubSeedManifest(force);
    staticPapers = (seed.papers ?? []).filter((p) => p.date === date);
  } else {
    const remoteBaseUrl = await resolveBaseUrl();
    const cacheKey = `${remoteBaseUrl}::${date}`;
    if (!force && dailyCache.has(cacheKey)) {
      staticPapers = dailyCache.get(cacheKey)!.papers;
    } else {
      try {
        const res = await fetch(dataUrl(`daily/${date}.json`, remoteBaseUrl));
        if (res.ok) {
          const bundle = (await res.json()) as DailyBundle;
          dailyCache.set(cacheKey, bundle);
          staticPapers = bundle.papers;
        } else if (remoteBaseUrl) {
          const localRes = await fetch(dataUrl(`daily/${date}.json`, ''));
          if (localRes.ok) {
            const bundle = (await localRes.json()) as DailyBundle;
            staticPapers = bundle.papers;
          }
        }
      } catch {
        // ignore if date exists only in cachedPapers
      }
    }
  }

  const localToday = getLocalIsoDate();
  const cachedRows = await getCachedPaperMetasForWorkspace(wsId, force);
  const cachedForDate = cachedRows.filter(
    (r) =>
      resolveEffectiveCachedDate(r, localToday) === date &&
      r.source !== 'imported_arxiv',
  );

  if (staticPapers.length === 0 && cachedForDate.length === 0) {
    throw new Error(`无法加载 ${date} 论文日报`);
  }

  const byId = new Map<string, PaperItem>();
  for (const p of staticPapers) byId.set(p.id, p);
  for (const row of cachedForDate) {
    const existing = byId.get(row.id);
    if (existing && existing.enrichment_source === 'llm' && row.paper.enrichment_source !== 'llm') {
      continue;
    }
    byId.set(row.id, row.paper.date === date ? row.paper : { ...row.paper, date });
  }

  return {
    date,
    generated_at: new Date().toISOString(),
    papers: Array.from(byId.values()).sort(
      (a, b) =>
        b.metrics.relevance_score - a.metrics.relevance_score ||
        b.metrics.upvotes - a.metrics.upvotes,
    ),
  };
}

export function looksLikeHtmlFallback(text: string): boolean {
  const head = text.trimStart().slice(0, 600);
  if (!head) return false;
  if (/^(?:<!doctype\s+html|<html\b)/i.test(head)) return true;
  if (/<div\s+id=["']root["']\s*>/i.test(text.slice(0, 2500))) return true;
  if (/<meta\s+name=["']viewport["']/i.test(text.slice(0, 1500))) return true;
  return false;
}

export function isPollutedOrStubMarkdown(
  markdown: string | null | undefined,
  paper: PaperItem,
  cacheSource?: CachedPaperRecord['source'],
): boolean {
  if (!markdown || !markdown.trim()) return true;
  const trimmed = markdown.trim();
  if (looksLikeHtmlFallback(trimmed)) return true;

  // Legacy 2-line live_custom placeholder stub ("# Title\n\nkey_results\n\n[查看原文](url)")
  if (cacheSource === 'live_custom' && trimmed.length < 900) {
    const nonEmptyLines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (nonEmptyLines.length <= 3 && /\[查看原文\]\(/i.test(trimmed)) {
      return true;
    }
  }

  // Temporary offline abstract fallback for arXiv/HF papers should ALWAYS retry full text when reopened
  if (paper.content_source === 'abstract_only') {
    return true;
  }

  // Open-Access biomedical papers with a PMCID that haven't downloaded full text yet
  if (paper.identifiers?.pmcid && trimmed.length < 900) {
    return true;
  }

  // RSS / blog / journal summaries and PubMed abstracts should auto-upgrade via ingestion + OA discovery
  // (peekCachedPaperDetail's session exhaustion guard prevents repeated retries once confirmed closed-access)
  if (
    (paper.content_source === 'pubmed_abstract' || paper.content_source === 'rss_summary') &&
    trimmed.length < 2400
  ) {
    return true;
  }

  return false;
}

export function resolvePreprintBaseUrl(paper: PaperItem): string | null {
  return analyzePaperSource(paper).identifiers.preprintBaseUrl ?? null;
}

export function extractCitationPdfUrl(html: string, baseUrl: string): string | null {
  return probeHtmlDocument(html, baseUrl).citationPdfUrl ?? null;
}

function buildRichFallbackMarkdown(paper: PaperItem): string {
  const parts: string[] = [`# ${paper.title_en}`];
  const summaryBody = paper.hf_ai_summary?.trim();
  if (summaryBody) {
    parts.push('## 摘要 / 正文节选', summaryBody);
  } else if (paper.study_card.pain_point || paper.study_card.key_results) {
    const lines = [paper.study_card.pain_point, paper.study_card.key_results].filter(
      (s, i, arr) => Boolean(s?.trim()) && arr.indexOf(s) === i,
    );
    if (lines.length > 0) parts.push('## 核心摘要', lines.join('\n\n'));
  }
  const linkUrl =
    paper.links.primary_url ||
    paper.links.project_page ||
    paper.links.arxiv_url ||
    paper.links.hf_url ||
    paper.links.github_repo;
  if (linkUrl) {
    parts.push(`> 当前源仅提供开放摘要或暂不可直连全文，点击阅读完整原文：[查看原文](${linkUrl})`);
  }
  return parts.join('\n\n');
}

function mergeIngestionDiscoveries(paper: PaperItem, outcome: IngestionOutcome): PaperItem {
  const mergedIdentifiers = {
    ...(paper.identifiers ?? {}),
    ...(outcome.discoveredIds.pmid && !paper.identifiers?.pmid ? { pmid: outcome.discoveredIds.pmid } : {}),
    ...(outcome.discoveredIds.pmcid && !paper.identifiers?.pmcid ? { pmcid: outcome.discoveredIds.pmcid } : {}),
    ...(outcome.discoveredIds.doi && !paper.identifiers?.doi ? { doi: outcome.discoveredIds.doi } : {}),
  };
  const nextLinks = {
    ...paper.links,
    ...(outcome.discoveredIds.arxivId && !paper.links.arxiv_url
      ? { arxiv_url: `https://arxiv.org/abs/${outcome.discoveredIds.arxivId}` }
      : {}),
    ...(outcome.discoveredPdfUrl && !paper.links.pdf_url ? { pdf_url: outcome.discoveredPdfUrl } : {}),
  };
  return {
    ...paper,
    links: nextLinks,
    ...(Object.keys(mergedIdentifiers).length > 0 ? { identifiers: mergedIdentifiers } : {}),
    ...(outcome.contentSource === 'pmc_oa_fulltext' || outcome.upgraded ? { open_access: true } : {}),
  };
}

async function resolveLiveFullText(
  paper: PaperItem,
  signal?: AbortSignal,
  alternateUrl?: string,
  preferredProvider?: FullTextAggregatorId,
): Promise<{
  markdown: string;
  contentSource: PaperItem['content_source'];
  upgraded: boolean;
  outcome: IngestionOutcome;
}> {
  const outcome = await ingestPaperFullText(paper, {
    signal,
    alternateUrl,
    preferredProvider,
  });
  return {
    markdown: outcome.markdown,
    contentSource: outcome.contentSource,
    upgraded: outcome.upgraded,
    outcome,
  };
}

export async function fetchPaperMarkdown(contentPath: string, force = false): Promise<string> {
  const remoteBaseUrl = await resolveBaseUrl();
  const normalized = contentPath.replace(/^\/+/, '');
  const cacheKey = `${remoteBaseUrl}::${normalized}`;
  if (!force && contentCache.has(cacheKey)) {
    return contentCache.get(cacheKey)!;
  }
  const fetchAndValidate = async (url: string): Promise<string | null> => {
    const res = await fetch(url);
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    const text = await res.text();
    // WHY: Reject SPA index.html fallbacks (HTTP 200 text/html) so callers fall through to live full-text fetch.
    if (ct.includes('text/html') || looksLikeHtmlFallback(text)) {
      return null;
    }
    return text;
  };

  const primary = await fetchAndValidate(dataUrl(normalized, remoteBaseUrl));
  if (primary !== null) {
    contentCache.set(cacheKey, primary);
    return primary;
  }
  if (remoteBaseUrl) {
    const local = await fetchAndValidate(dataUrl(normalized, ''));
    if (local !== null) {
      contentCache.set(cacheKey, local);
      return local;
    }
  }
  throw new Error(`静态正文缺失 (${normalized})`);
}

export async function peekCachedPaperDetail(paperId: string): Promise<{
  paper: PaperItem;
  markdown: string;
  needsFullTextUpgrade: boolean;
  lastIngestion: IngestionOutcome | null;
} | null> {
  const cached = await getCachedPaper(paperId);
  if (!cached) return null;
  const lastIngestion = getLastIngestionReport(paperId);
  // WHY: If full auto-ingestion already ran in this session and confirmed no OA full text exists,
  // don't hammer upstream on every reopen (manual refresh still forces a fresh run).
  const alreadyConfirmedExhausted = Boolean(lastIngestion && !lastIngestion.upgraded);
  const needsFullTextUpgrade =
    !alreadyConfirmedExhausted &&
    isPollutedOrStubMarkdown(cached.markdown, cached.paper, cached.source);
  const immediateMarkdown =
    cached.markdown && cached.markdown.trim().length > 0 && !looksLikeHtmlFallback(cached.markdown)
      ? cached.markdown
      : buildRichFallbackMarkdown(cached.paper);
  return {
    paper: cached.paper,
    markdown: immediateMarkdown,
    needsFullTextUpgrade,
    lastIngestion,
  };
}

export async function fetchPaperDetail(
  paperId: string,
  hintDate?: string,
  workspaceId?: string,
  options?: {
    forceRefresh?: boolean;
    signal?: AbortSignal;
    alternateUrl?: string;
    preferredProvider?: FullTextAggregatorId;
  },
): Promise<{ paper: PaperItem; markdown: string; ingestion?: IngestionOutcome }> {
  const wsId = workspaceId ?? getActiveWorkspaceId();
  const discipline = await resolveWorkspaceDiscipline(wsId);
  const forceRefresh = Boolean(options?.forceRefresh);
  const signal = options?.signal;
  const alternateUrl = options?.alternateUrl?.trim() || undefined;
  const preferredProvider = options?.preferredProvider;

  // 1. Check IndexedDB cachedPapers first (live HF, biomedical live fetch & imported papers)
  const cached = await getCachedPaper(paperId);
  if (cached) {
    if (!forceRefresh && !alternateUrl && !isPollutedOrStubMarkdown(cached.markdown, cached.paper, cached.source)) {
      return {
        paper: cached.paper,
        markdown: cached.markdown!,
        ingestion: getLastIngestionReport(paperId) ?? undefined,
      };
    }
    // Try bundled static .md first when not force-refreshing (rejects HTML SPA fallbacks cleanly)
    if (!forceRefresh && !alternateUrl) {
      try {
        const staticMd = await fetchPaperMarkdown(cached.paper.content_path);
        const updated: CachedPaperRecord = {
          ...cached,
          markdown: staticMd,
          updatedAt: Date.now(),
        };
        await saveCachedPapers([updated]);
        return { paper: updated.paper, markdown: staticMd };
      } catch {
        // Proceed to live full-text ingestion subsystem
      }
    }

    const live = await resolveLiveFullText(cached.paper, signal, alternateUrl, preferredProvider);
    if (signal?.aborted) {
      return {
        paper: cached.paper,
        markdown:
          cached.markdown && !looksLikeHtmlFallback(cached.markdown)
            ? cached.markdown
            : buildRichFallbackMarkdown(cached.paper),
        ingestion: live.outcome,
      };
    }
    const prevUsable =
      cached.markdown && !isPollutedOrStubMarkdown(cached.markdown, cached.paper, cached.source)
        ? cached.markdown
        : null;
    const finalMd = live.upgraded || !prevUsable ? live.markdown : prevUsable;
    const finalSource = live.upgraded || !prevUsable ? live.contentSource : cached.paper.content_source;
    const enrichedPaper = mergeIngestionDiscoveries(cached.paper, live.outcome);
    const updatedPaper: PaperItem = {
      ...enrichedPaper,
      content_source: finalSource,
    };
    const updated: CachedPaperRecord = {
      ...cached,
      paper: updatedPaper,
      markdown: finalMd,
      updatedAt: Date.now(),
    };
    await saveCachedPapers([updated]);
    return { paper: updatedPaper, markdown: finalMd, ingestion: live.outcome };
  }

  // 2. Check bundled offline medical seed manifest if medicine workspace or biomedical ID
  if (discipline === 'medicine' || isBiomedicalPaperId(paperId)) {
    const medSeed = await loadMedicalSeedManifest(false);
    const seedPaper = (medSeed.papers ?? []).find((p) => p.id === paperId);
    if (seedPaper) {
      if (forceRefresh || alternateUrl || preferredProvider) {
        const live = await resolveLiveFullText(seedPaper, signal, alternateUrl, preferredProvider);
        if (live.upgraded) {
          const updatedPaper: PaperItem = {
            ...mergeIngestionDiscoveries(seedPaper, live.outcome),
            content_source: live.contentSource,
          };
          await saveCachedPapers([
            {
              id: updatedPaper.id,
              workspaceId: wsId,
              date: updatedPaper.date,
              paper: updatedPaper,
              markdown: live.markdown,
              source: 'live_custom',
              updatedAt: Date.now(),
            },
          ]);
          return { paper: updatedPaper, markdown: live.markdown, ingestion: live.outcome };
        }
        return { paper: seedPaper, markdown: live.markdown, ingestion: live.outcome };
      }
      try {
        const md = await fetchPaperMarkdown(seedPaper.content_path, forceRefresh);
        return { paper: seedPaper, markdown: md };
      } catch {
        const fallbackMd = buildRichFallbackMarkdown(seedPaper);
        return { paper: seedPaper, markdown: fallbackMd };
      }
    }
  }

  // 2b. Check bundled offline GitHub Radar seed manifest if github-radar workspace or gh-* ID
  if (discipline === 'github-radar' || isGitHubRepoPaperId(paperId)) {
    const ghSeed = await loadGitHubSeedManifest(false);
    const seedRepo = (ghSeed.papers ?? []).find((p) => p.id === paperId);
    if (seedRepo) {
      if (forceRefresh || alternateUrl || preferredProvider) {
        const live = await resolveLiveFullText(seedRepo, signal, alternateUrl, preferredProvider);
        if (live.upgraded) {
          const updatedPaper: PaperItem = {
            ...mergeIngestionDiscoveries(seedRepo, live.outcome),
            content_source: live.contentSource,
          };
          await saveCachedPapers([
            {
              id: updatedPaper.id,
              workspaceId: wsId,
              date: updatedPaper.date,
              paper: updatedPaper,
              markdown: live.markdown,
              source: 'live_custom',
              updatedAt: Date.now(),
            },
          ]);
          return { paper: updatedPaper, markdown: live.markdown, ingestion: live.outcome };
        }
      }
      try {
        const md = await fetchPaperMarkdown(seedRepo.content_path, forceRefresh);
        return { paper: seedRepo, markdown: md };
      } catch {
        const live = await resolveLiveFullText(seedRepo, signal, alternateUrl);
        return { paper: seedRepo, markdown: live.markdown, ingestion: live.outcome };
      }
    }
  }

  // 3. Fallback to static daily bundle
  const manifest = await fetchIndexManifest(false, wsId);
  const summary = manifest.recent_papers.find((p) => p.id === paperId);
  const candidateDates: string[] = [];

  if (hintDate) candidateDates.push(hintDate);
  if (summary?.date && !candidateDates.includes(summary.date)) {
    candidateDates.push(summary.date);
  }
  for (const d of manifest.available_dates) {
    if (!candidateDates.includes(d)) candidateDates.push(d);
  }

  let matchedPaper: PaperItem | null = null;
  for (const d of candidateDates) {
    try {
      const bundle = await fetchDailyBundle(d, false, wsId);
      const found = bundle.papers.find((p) => p.id === paperId);
      if (found) {
        matchedPaper = found;
        break;
      }
    } catch {
      // try next date
    }
  }

  if (!matchedPaper) {
    throw new Error(`未找到编号为 ${paperId} 的论文数据`);
  }

  if (forceRefresh || alternateUrl || preferredProvider) {
    const live = await resolveLiveFullText(matchedPaper, signal, alternateUrl, preferredProvider);
    if (live.upgraded) {
      const updatedPaper: PaperItem = {
        ...mergeIngestionDiscoveries(matchedPaper, live.outcome),
        content_source: live.contentSource,
      };
      await saveCachedPapers([
        {
          id: updatedPaper.id,
          workspaceId: wsId,
          date: updatedPaper.date,
          paper: updatedPaper,
          markdown: live.markdown,
          source: 'live_custom',
          updatedAt: Date.now(),
        },
      ]);
      return { paper: updatedPaper, markdown: live.markdown, ingestion: live.outcome };
    }
  }

  try {
    const markdown = await fetchPaperMarkdown(matchedPaper.content_path, forceRefresh);
    return { paper: matchedPaper, markdown };
  } catch {
    const live = await resolveLiveFullText(matchedPaper, signal, alternateUrl);
    return {
      paper: {
        ...mergeIngestionDiscoveries(matchedPaper, live.outcome),
        content_source: live.contentSource,
      },
      markdown: live.markdown,
      ingestion: live.outcome,
    };
  }
}

export async function importAnySourceToWorkspace(
  rawInput: string,
  workspaceId?: string,
): Promise<ImportedSourceResult> {
  const wsId = workspaceId ?? getActiveWorkspaceId();
  const discipline = await resolveWorkspaceDiscipline(wsId);
  const imported = await importSourceFromInput(rawInput, { workspaceDiscipline: discipline });
  await saveCachedPapers([
    {
      id: imported.paper.id,
      workspaceId: wsId,
      date: imported.paper.date,
      paper: imported.paper,
      markdown: imported.outcome.markdown,
      // WHY: Explicit user imports via Smart Importer belong in the workspace feed (unlike
      // 'imported_arxiv' which is reserved for prerequisite-tree side imports hidden from feed).
      source: 'live_custom',
      updatedAt: Date.now(),
    },
  ]);
  invalidateDataClientCache();
  return imported;
}

export async function importLocalFileToWorkspace(
  file: { name: string; bytes: Uint8Array; type?: string },
  workspaceId?: string,
): Promise<ImportedSourceResult> {
  const wsId = workspaceId ?? getActiveWorkspaceId();
  const discipline = await resolveWorkspaceDiscipline(wsId);
  const imported = await importLocalFileBytes({
    name: file.name,
    bytes: file.bytes,
    type: file.type,
    workspaceDiscipline: discipline,
  });
  await saveCachedPapers([
    {
      id: imported.paper.id,
      workspaceId: wsId,
      date: imported.paper.date,
      paper: imported.paper,
      markdown: imported.outcome.markdown,
      source: 'live_custom',
      updatedAt: Date.now(),
    },
  ]);
  invalidateDataClientCache();
  return imported;
}

export async function syncLiveHfPapers(days = 3): Promise<{
  fetchedCount: number;
  datesCount: number;
  newestDate: string | null;
}> {
  const records = await fetchLiveHfDailyPapers({ days });
  if (records.length === 0) {
    throw new Error('未能从 HuggingFace Daily Papers 拉取到论文（请检查网络或在设置页配置远程静态源）');
  }
  // saveCachedPapers already preserves existing full-text markdown via bulkGet(ids)
  const stamped = records.map((rec) => ({ ...rec, workspaceId: DEFAULT_WORKSPACE_ID }));
  await saveCachedPapers(stamped);
  await saveDataSourceSettings({ lastSyncedAt: Date.now() });
  invalidateDataClientCache();
  const dates = Array.from(new Set(stamped.map((r) => r.date))).sort((a, b) => b.localeCompare(a));
  return { fetchedCount: stamped.length, datesCount: dates.length, newestDate: dates[0] ?? null };
}
