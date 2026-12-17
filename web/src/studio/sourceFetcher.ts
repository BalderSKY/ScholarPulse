import type { PaperItem, PaperLinks } from '../types/paper';
import { isNativeProxyAvailable, proxiedFeedUrl } from '../lib/nativeBridge';
import type {
  FeedHttpAdapter,
  FeedHttpResponse,
  IntelSourceRecord,
  SourceFetchBatchResult,
  SourceFetchPipeline,
  SourceFetchResult,
  StudioErrorCode,
  StudioResult,
} from './contracts';
import { extractClinicalEvidenceCard } from './clinicalCard';
import { clampFeedDate, getLocalIsoDate, isValidIsoDate } from './dateUtils';
import { fetchBiomedicalSource } from './biomedicalFetcher';
import { fetchGitHubRadarSource } from './githubRadarFetcher';

export interface ParsedXmlFeedEntry {
  title: string;
  link: string;
  published: string | null;
  author: string;
  summary: string;
  rawHtml: string;
  doi?: string | null;
  pmcid?: string | null;
}

export interface ParsedXmlFeed {
  format: 'rss' | 'atom';
  items: ParsedXmlFeedEntry[];
}

const ARXIV_ID_EXTRACT_RE =
  /(?:arxiv\.org\/(?:abs|pdf|html)\/|huggingface\.co\/papers\/|arxiv[:\s]+)([0-9]{4}\.[0-9]{4,5}(?:v[0-9]+)?)/i;
const GITHUB_REPO_RE = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i;
const RSS_DOI_EXTRACT_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;
const RSS_PMCID_EXTRACT_RE = /\b(PMC\d{4,10})\b/i;
/** Verified 100% Gold Open Access journal slugs from journalCatalog.ts. Non-OA journals remain open_access=false. */
const GOLD_OA_RSS_SLUGS = new Set([
  'natcommun',
  'npjdigitmed',
  'npjprecisiononcology',
  'commsbio',
  'commsmed',
  'srep',
  'plosmed',
  'plosbio',
  'ploscompbiol',
  'bmcmed',
  'elife',
  'genomebiol',
  'nar',
  'jamanetwopen',
  'lancetdigit',
  'bmj',
  'jmlr',
  'iacr-eprint',
]);
const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'source',
]);

// ============================================================================
// Pure Zero-DOM XML / RSS 2.0 / Atom 1.0 Parser (Browser + Node isomorphic)
// ============================================================================

function safeFromCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp < 0x1 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return '';
  }
  return String.fromCodePoint(cp);
}

function decodeXmlEntities(str: string): string {
  if (!str) return '';
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec: string) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&hellip;/g, '…')
    .replace(/&lsquo;/g, '‘')
    .replace(/&rsquo;/g, '’')
    .replace(/&ldquo;/g, '“')
    .replace(/&rdquo;/g, '”')
    .replace(/&times;/g, '×')
    .replace(/&plusmn;/g, '±')
    .replace(/&middot;/g, '·')
    .replace(/&bull;/g, '•')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripHtmlTags(raw: string): string {
  if (!raw) return '';
  // Decode once more in case RSS feeds double-escaped HTML inside CDATA/description
  const decoded = raw.includes('&lt;') || raw.includes('&amp;') ? decodeXmlEntities(raw) : raw;
  return decoded
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTagInner(block: string, tagNames: string[]): string {
  for (const name of tagNames) {
    const escaped = name.replace(':', '\\:');
    const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
    const m = block.match(re);
    if (m && m[1] != null) {
      const val = decodeXmlEntities(m[1]).trim();
      if (val) return val;
    }
  }
  return '';
}

function extractAtomLink(block: string): string {
  const linkTags = Array.from(block.matchAll(/<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link>)/gi));
  let fallback = '';
  for (const m of linkTags) {
    const attrs = m[1] ?? '';
    const inner = (m[2] ?? '').trim();
    const hrefMatch = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    const relMatch = attrs.match(/\brel\s*=\s*["']([^"']+)["']/i);
    const href = decodeXmlEntities(hrefMatch?.[1] ?? inner).trim();
    if (!href) continue;
    const rel = (relMatch?.[1] ?? '').toLowerCase();
    if (rel === 'alternate') return href;
    if (!fallback) fallback = href;
  }
  return fallback;
}

function normalizeIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return null;
  return new Date(ts).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function extractDoiFromText(raw: string): string | null {
  if (!raw) return null;
  const m = raw.match(RSS_DOI_EXTRACT_RE);
  if (!m?.[1]) return null;
  return m[1].replace(/[),.;\]<>]+$/, '');
}

function extractPmcidFromText(raw: string): string | null {
  if (!raw) return null;
  const m = raw.match(RSS_PMCID_EXTRACT_RE);
  return m?.[1] ? m[1].toUpperCase() : null;
}

export function parseRssOrAtomXml(
  xmlText: string,
  maxItems = 12,
): StudioResult<ParsedXmlFeed, 'INVALID_FEED'> {
  const cleaned = xmlText.replace(/^\uFEFF/, '').trim();
  if (!cleaned || !cleaned.includes('<')) {
    return { ok: false, code: 'INVALID_FEED', message: '返回内容不是有效的 RSS/Atom XML' };
  }

  const head = cleaned.slice(0, 2500);
  const isAtom = /<(?:[a-z0-9_-]+:)?feed\b/i.test(head);
  const isRss = /<rss\b|<rdf:RDF\b|<channel\b/i.test(head);
  if (!isAtom && !isRss) {
    return { ok: false, code: 'INVALID_FEED', message: '未检测到 RSS 或 Atom 订阅根节点（可能是普通网页）' };
  }

  const items: ParsedXmlFeedEntry[] = [];
  if (isAtom) {
    const re = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(cleaned)) !== null && items.length < maxItems) {
      const block = m[1];
      const title = stripHtmlTags(extractTagInner(block, ['title']));
      if (!title) continue;
      const link = extractAtomLink(block) || decodeXmlEntities(extractTagInner(block, ['id'])).trim();
      const published = normalizeIsoDate(extractTagInner(block, ['published', 'updated']));
      const authorBlock = block.match(/<author\b[^>]*>([\s\S]*?)<\/author>/i)?.[1] ?? '';
      const author = stripHtmlTags(extractTagInner(authorBlock, ['name'])) || '';
      const rawHtml = extractTagInner(block, ['summary', 'content']);
      const summary = stripHtmlTags(rawHtml) || title;
      const idTag = [
        extractTagInner(block, ['id']),
        extractTagInner(block, ['prism:doi']),
        extractTagInner(block, ['dc:identifier']),
      ].join(' ');
      const doi = extractDoiFromText(`${idTag} ${link} ${summary}`);
      const pmcid = extractPmcidFromText(`${idTag} ${link} ${summary}`);
      items.push({ title, link, published, author, summary: summary.slice(0, 4000), rawHtml, doi, pmcid });
    }
  } else {
    const re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(cleaned)) !== null && items.length < maxItems) {
      const block = m[1];
      const title = stripHtmlTags(extractTagInner(block, ['title']));
      if (!title) continue;
      const link = decodeXmlEntities(extractTagInner(block, ['link']) || extractAtomLink(block)).trim();
      const published = normalizeIsoDate(
        extractTagInner(block, ['pubDate', 'dc:date', 'published', 'updated']),
      );
      const author = stripHtmlTags(extractTagInner(block, ['dc:creator', 'author']));
      const rawHtml = extractTagInner(block, ['content:encoded', 'description']);
      const summary = stripHtmlTags(rawHtml) || title;
      const idTags = [
        extractTagInner(block, ['prism:doi']),
        extractTagInner(block, ['dc:identifier']),
        extractTagInner(block, ['guid']),
      ].join(' ');
      const doi = extractDoiFromText(`${idTags} ${link} ${summary}`);
      const pmcid = extractPmcidFromText(`${idTags} ${link} ${summary}`);
      items.push({ title, link, published, author, summary: summary.slice(0, 4000), rawHtml, doi, pmcid });
    }
  }

  return { ok: true, value: { format: isAtom ? 'atom' : 'rss', items } };
}

// ============================================================================
// Stable Cross-Language ID Normalization (aligned with pipeline/connectors.py)
// ============================================================================

function normalizeUrlForHash(url: string): string {
  try {
    const parsed = new URL(url.trim());
    const kept = new URLSearchParams();
    parsed.searchParams.forEach((v, k) => {
      if (!TRACKING_PARAMS.has(k.toLowerCase())) kept.append(k, v);
    });
    const pathClean = parsed.pathname.replace(/\/+$/, '') || '/';
    const qs = kept.toString();
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathClean}${qs ? `?${qs}` : ''}`;
  } catch {
    return url.trim();
  }
}

/** Deterministic 12-hex digest usable in both Browser & Node without crypto async overhead. */
function stableHash12(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0').slice(0, 4);
  return `${p1}${p2}`;
}

function slugifyId(prefix: string, raw: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '');
  if (clean.length > 64) {
    return `${prefix}-${clean.slice(0, 50).replace(/[-._]+$/, '')}-${stableHash12(raw).slice(0, 10)}`;
  }
  if (clean.length < 3) {
    return `${prefix}-item-${stableHash12(raw).slice(0, 10)}`;
  }
  return `${prefix}-${clean}`;
}

function extractArxivId(text: string): string | null {
  const m = text.match(ARXIV_ID_EXTRACT_RE);
  if (!m?.[1]) return null;
  return m[1].replace(/v\d+$/i, '');
}

function extractGithubRepo(text: string): string | null {
  const m = text.match(GITHUB_REPO_RE);
  if (!m?.[1]) return null;
  const repo = m[1].replace(/\/+$/, '').replace(/\.git$/i, '');
  const parts = repo.split('/');
  if (parts.length !== 2) return null;
  if (['topics', 'search', 'orgs', 'features', 'trending'].includes(parts[0].toLowerCase())) {
    return null;
  }
  return `https://github.com/${parts[0]}/${parts[1]}`;
}

function buildPaperItemBase(params: {
  id: string;
  date: string;
  itemType: NonNullable<PaperItem['item_type']>;
  sources: string[];
  sourceLabel: string;
  authorityScore: number;
  title: string;
  summary: string;
  authors: string[];
  publishedAt: string | null;
  links: PaperLinks;
  tags: string[];
  upvotes?: number;
  stars?: number;
  hnPoints?: number;
  comments?: number;
}): PaperItem {
  const {
    id,
    date,
    itemType,
    sources,
    sourceLabel,
    authorityScore,
    title,
    summary,
    authors,
    publishedAt,
    links,
    tags,
    upvotes = 0,
    stars = 0,
    hnPoints = 0,
    comments = 0,
  } = params;
  const oneLiner = summary.length > 160 ? `${summary.slice(0, 157)}...` : summary || title;
  const popBase =
    itemType === 'blog'
      ? Math.max(5.5, Math.min(8.2, authorityScore - 1.2))
      : stars > 0
        ? Math.min(10, (Math.log1p(stars) / Math.log1p(2500)) * 10)
        : hnPoints > 0
          ? Math.min(10, (Math.log1p(hnPoints) / Math.log1p(450)) * 10)
          : upvotes > 0
            ? Math.min(10, (Math.log1p(upvotes) / Math.log1p(120)) * 10)
            : 4.0;
  const total = Math.round((3.2 * 0.24 + popBase * 0.24 + 5.5 * 0.26 + 8.8 * 0.12 + authorityScore * 0.14) * 10) / 10;

  return {
    id,
    date,
    item_type: itemType,
    sources,
    source_label: sourceLabel,
    score_breakdown: {
      total,
      resonance: 3.2,
      popularity: Math.round(popBase * 10) / 10,
      topic_match: 5.5,
      freshness: 8.8,
      authority: authorityScore,
    },
    title_en: title,
    title_zh: title,
    authors: authors.length > 0 ? authors : [sourceLabel],
    published_at: publishedAt,
    metrics: {
      upvotes,
      github_stars: stars,
      hn_points: hnPoints,
      comments,
      relevance_score: total,
      source_count: sources.length,
    },
    links,
    tags: tags.slice(0, 6),
    hf_ai_summary: null,
    study_card: {
      one_liner_zh: oneLiner,
      pain_point: `来自自定义信息源「${sourceLabel}」的实时抓取条目。`,
      core_method: [oneLiner],
      key_results: summary.slice(0, 320) || title,
      limitations: '手机端实时抓取摘要版；可点击原文链接查看完整内容。',
      why_read: `由你订阅的「${sourceLabel}」同步入库。`,
    },
    content_source: itemType === 'repo' ? 'github_readme' : itemType === 'paper' ? 'abstract_only' : 'rss_summary',
    content_path: `content/${id}.md`,
    enrichment_source: 'fallback',
  };
}

// ============================================================================
// Transport Seam #2 Adapters (Android Proxy | Browser Direct)
// ============================================================================

function withTimeoutSignal(parentSignal: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

export class AndroidNativeFeedHttpAdapter implements FeedHttpAdapter {
  readonly kind = 'android_proxy' as const;

  async getText(
    url: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number; headers?: Record<string, string> },
  ): Promise<StudioResult<FeedHttpResponse>> {
    const target = proxiedFeedUrl(url);
    const { signal, cleanup } = withTimeoutSignal(opts?.signal, opts?.timeoutMs ?? 12000);
    try {
      const res = await fetch(target, {
        method: 'GET',
        headers: {
          Accept: 'application/rss+xml, application/atom+xml, application/xml, application/json, text/xml, */*',
          ...(opts?.headers ?? {}),
        },
        signal,
      });
      const proxyErr = res.headers.get('X-Proxy-Error');
      if (proxyErr === 'SSRF_BLOCKED') {
        return { ok: false, code: 'SSRF_BLOCKED', message: '原生安全代理拦截了非公网或非 HTTPS 地址' };
      }
      if (!res.ok) {
        return { ok: false, code: 'NETWORK', message: `源返回 HTTP ${res.status}` };
      }
      const body = await res.text();
      return {
        ok: true,
        value: {
          status: res.status,
          contentType: res.headers.get('content-type') ?? 'text/plain',
          body,
        },
      };
    } catch (err) {
      if (opts?.signal?.aborted) {
        return { ok: false, code: 'ABORTED', message: '抓取已取消' };
      }
      if (err instanceof Error && err.name === 'AbortError') {
        return { ok: false, code: 'TIMEOUT', message: '连接源站超时（12s）' };
      }
      return {
        ok: false,
        code: 'NETWORK',
        message: err instanceof Error ? err.message : '网络请求失败',
      };
    } finally {
      cleanup();
    }
  }
}

export class BrowserDirectFeedHttpAdapter implements FeedHttpAdapter {
  readonly kind = 'browser_direct' as const;

  async getText(
    url: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number; headers?: Record<string, string> },
  ): Promise<StudioResult<FeedHttpResponse>> {
    const { signal, cleanup } = withTimeoutSignal(opts?.signal, opts?.timeoutMs ?? 12000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        ...(opts?.headers ? { headers: opts.headers } : {}),
        signal,
      });
      if (!res.ok) {
        return { ok: false, code: 'NETWORK', message: `源返回 HTTP ${res.status}` };
      }
      const body = await res.text();
      return {
        ok: true,
        value: {
          status: res.status,
          contentType: res.headers.get('content-type') ?? 'text/plain',
          body,
        },
      };
    } catch (err) {
      if (opts?.signal?.aborted) {
        return { ok: false, code: 'ABORTED', message: '抓取已取消' };
      }
      if (err instanceof Error && err.name === 'AbortError') {
        return { ok: false, code: 'TIMEOUT', message: '请求超时（12s）' };
      }
      return {
        ok: false,
        code: 'CORS_BLOCKED',
        message: '浏览器受 CORS 跨域限制无法直连该源（在 Android App 内可直接抓取，或导出 sources.yaml 交由定时管道）',
      };
    } finally {
      cleanup();
    }
  }
}

export function createDefaultFeedHttpAdapter(): FeedHttpAdapter {
  return isNativeProxyAvailable()
    ? new AndroidNativeFeedHttpAdapter()
    : new BrowserDirectFeedHttpAdapter();
}

// ============================================================================
// Deep Module: SourceFetchPipeline
// ============================================================================

function todayDateStr(): string {
  return getLocalIsoDate();
}

export function createSourceFetchPipeline(
  httpAdapter: FeedHttpAdapter = createDefaultFeedHttpAdapter(),
): SourceFetchPipeline {
  async function fetchOne(
    source: IntelSourceRecord,
    opts?: { signal?: AbortSignal; limit?: number; date?: string; githubToken?: string },
  ): Promise<StudioResult<SourceFetchResult>> {
    const date = opts?.date && isValidIsoDate(opts.date) ? opts.date : todayDateStr();
    const fetchedAt = Date.now();
    const cfg = source.config;

    if (cfg.kind === 'rss_feed') {
      const res = await httpAdapter.getText(cfg.url, { signal: opts?.signal });
      if (!res.ok) return res;
      const rssLimit = opts?.limit ?? Math.min(Math.max(cfg.maxItems, 16), 30);
      const parsed = parseRssOrAtomXml(res.value.body, rssLimit);
      if (!parsed.ok) return parsed;
      const items: PaperItem[] = parsed.value.items.map((entry) => {
        const arxivId = extractArxivId(`${entry.link} ${entry.summary}`);
        const ghRepo = extractGithubRepo(`${entry.link} ${entry.summary}`);
        const normLink = normalizeUrlForHash(entry.link || `${cfg.slug}:${entry.title}`);
        const id = arxivId ?? slugifyId('rss', `${cfg.slug}-${stableHash12(normLink)}`);
        const itemType = arxivId ? 'paper' : cfg.itemType;
        const links: PaperLinks = arxivId
          ? {
              hf_url: `https://huggingface.co/papers/${arxivId}`,
              arxiv_url: `https://arxiv.org/abs/${arxivId}`,
              pdf_url: `https://arxiv.org/pdf/${arxivId}.pdf`,
              github_repo: ghRepo,
              project_page: entry.link || null,
              primary_url: entry.link || `https://arxiv.org/abs/${arxivId}`,
              discussion_url: null,
            }
          : {
              hf_url: null,
              arxiv_url: null,
              pdf_url: null,
              github_repo: ghRepo,
              project_page: entry.link || null,
              primary_url: entry.link || null,
              discussion_url: null,
            };
        const baseItem = buildPaperItemBase({
          id,
          date: clampFeedDate(entry.published, date),
          itemType,
          sources: [`rss:${cfg.slug}`],
          sourceLabel: source.name,
          authorityScore: source.authorityScore,
          title: entry.title,
          summary: entry.summary,
          authors: entry.author ? [entry.author] : [source.name],
          publishedAt: entry.published,
          links,
          tags: [source.name],
        });
        const identifiers =
          entry.doi || entry.pmcid
            ? {
                ...(entry.doi ? { doi: entry.doi } : {}),
                ...(entry.pmcid ? { pmcid: entry.pmcid } : {}),
              }
            : undefined;
        const isGoldOaSlug = GOLD_OA_RSS_SLUGS.has(cfg.slug.toLowerCase());
        if (cfg.discipline === 'medicine') {
          const journal = cfg.journal ?? source.name;
          const clinicalCard = extractClinicalEvidenceCard({
            title: entry.title,
            abstract: entry.summary,
            journal,
            sourceKind: 'rss_feed',
          });
          return {
            ...baseItem,
            discipline: 'medicine',
            journal,
            open_access: isGoldOaSlug,
            ...(identifiers ? { identifiers } : {}),
            clinical_card: clinicalCard,
            content_source: 'rss_summary',
          };
        }
        return {
          ...baseItem,
          ...(isGoldOaSlug ? { open_access: true } : {}),
          ...(identifiers ? { identifiers } : {}),
        };
      });
      return { ok: true, value: { sourceId: source.id, sourceLabel: source.name, fetchedAt, items } };
    }

    if (cfg.kind === 'arxiv_category') {
      const catQuery = cfg.categories.map((c) => `cat:${c}`).join(' OR ');
      const maxResults = Math.min(opts?.limit ?? cfg.maxResults, 50);
      const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(catQuery)}&sortBy=submittedDate&sortOrder=descending&max_results=${maxResults}`;
      const res = await httpAdapter.getText(url, { signal: opts?.signal });
      if (!res.ok) return res;
      const parsed = parseRssOrAtomXml(res.value.body, maxResults);
      if (!parsed.ok) return parsed;
      const items: PaperItem[] = [];
      for (const entry of parsed.value.items) {
        const arxivId = extractArxivId(entry.link) ?? extractArxivId(entry.summary);
        if (!arxivId) continue;
        items.push(
          buildPaperItemBase({
            id: arxivId,
            date: clampFeedDate(entry.published, date),
            itemType: 'paper',
            sources: ['arxiv'],
            sourceLabel: source.name,
            authorityScore: source.authorityScore,
            title: entry.title,
            summary: entry.summary,
            authors: entry.author ? [entry.author] : ['arXiv'],
            publishedAt: entry.published,
            links: {
              hf_url: `https://huggingface.co/papers/${arxivId}`,
              arxiv_url: `https://arxiv.org/abs/${arxivId}`,
              pdf_url: `https://arxiv.org/pdf/${arxivId}.pdf`,
              github_repo: extractGithubRepo(entry.summary),
              project_page: null,
              primary_url: `https://arxiv.org/abs/${arxivId}`,
              discussion_url: null,
            },
            tags: cfg.categories.slice(0, 3),
          }),
        );
      }
      return { ok: true, value: { sourceId: source.id, sourceLabel: source.name, fetchedAt, items } };
    }

    if (cfg.kind === 'github_trending' || cfg.kind === 'ossinsight_trends' || cfg.kind === 'github_query') {
      return fetchGitHubRadarSource(source, httpAdapter, opts);
    }

    if (cfg.kind === 'hacker_news') {
      const maxResults = Math.min(opts?.limit ?? cfg.maxResults, 30);
      const numericFilters = encodeURIComponent(`points>=${cfg.minPoints}`);
      const url = `https://hn.algolia.com/api/v1/search_by_date?tags=story&numericFilters=${numericFilters}&hitsPerPage=${Math.max(30, maxResults * 2)}`;
      const res = await httpAdapter.getText(url, { signal: opts?.signal });
      if (!res.ok) return res;
      let json: { hits?: Array<Record<string, unknown>> };
      try {
        json = JSON.parse(res.value.body) as { hits?: Array<Record<string, unknown>> };
      } catch {
        return { ok: false, code: 'INVALID_FEED', message: 'HN Algolia 返回非合法 JSON' };
      }
      const items: PaperItem[] = [];
      for (const hit of json.hits ?? []) {
        const title = String(hit.title ?? '').trim();
        if (!title) continue;
        const storyUrl = String(hit.url ?? '').trim();
        const objectId = String(hit.objectID ?? '').trim();
        const searchable = `${title} ${storyUrl}`.toLowerCase();
        if (cfg.keywords.length > 0 && !cfg.keywords.some((kw) => searchable.includes(kw))) {
          continue;
        }
        const hnUrl = objectId ? `https://news.ycombinator.com/item?id=${objectId}` : null;
        const arxivId = extractArxivId(`${storyUrl} ${title}`);
        const ghRepo = extractGithubRepo(storyUrl);
        const id = arxivId ?? (ghRepo ? slugifyId('gh', ghRepo.replace('https://github.com/', '')) : slugifyId('hn', objectId || title));
        const itemType = arxivId ? 'paper' : ghRepo ? 'repo' : 'discussion';
        const points = Number(hit.points ?? 0) || 0;
        const numComments = Number(hit.num_comments ?? 0) || 0;
        const createdAt = normalizeIsoDate(String(hit.created_at ?? ''));
        items.push(
          buildPaperItemBase({
            id,
            date: clampFeedDate(createdAt, date),
            itemType,
            sources: ['hn'],
            sourceLabel: source.name,
            authorityScore: source.authorityScore,
            title,
            summary: `Hacker News 讨论（${points} 赞，${numComments} 评论）：${title}`,
            authors: [String(hit.author ?? 'hn-user')],
            publishedAt: createdAt,
            links: {
              hf_url: arxivId ? `https://huggingface.co/papers/${arxivId}` : null,
              arxiv_url: arxivId ? `https://arxiv.org/abs/${arxivId}` : null,
              pdf_url: arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : null,
              github_repo: ghRepo,
              project_page: storyUrl || hnUrl,
              primary_url: storyUrl || hnUrl,
              discussion_url: hnUrl,
            },
            tags: ['Hacker News'],
            hnPoints: points,
            comments: numComments,
          }),
        );
        if (items.length >= maxResults) break;
      }
      return { ok: true, value: { sourceId: source.id, sourceLabel: source.name, fetchedAt, items } };
    }

    if (cfg.kind === 'pubmed_query' || cfg.kind === 'europe_pmc' || cfg.kind === 'biorxiv_medrxiv') {
      return fetchBiomedicalSource(source, httpAdapter, opts);
    }

    // hf_daily uses the existing HF Live API endpoint
    const hfUrl = `https://huggingface.co/api/daily_papers?limit=${Math.min(opts?.limit ?? cfg.limit, 60)}`;
    const res = await httpAdapter.getText(hfUrl, { signal: opts?.signal });
    if (!res.ok) return res;
    let list: Array<Record<string, unknown>>;
    try {
      const raw = JSON.parse(res.value.body) as unknown;
      list = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
    } catch {
      return { ok: false, code: 'INVALID_FEED', message: 'HF Daily Papers API 返回非合法 JSON' };
    }
    const items: PaperItem[] = [];
    for (const entry of list.slice(0, opts?.limit ?? cfg.limit)) {
      const paperObj = (entry.paper as Record<string, unknown> | undefined) ?? entry;
      const id = String(paperObj.id ?? '').trim();
      const title = String(paperObj.title ?? entry.title ?? '').trim();
      if (!id || !title) continue;
      const summary = String(paperObj.summary ?? entry.summary ?? title).trim();
      const upvotes = Number(paperObj.upvotes ?? entry.upvotes ?? 0) || 0;
      const publishedAt = normalizeIsoDate(String(paperObj.publishedAt ?? entry.publishedAt ?? ''));
      items.push(
        buildPaperItemBase({
          id,
          date: clampFeedDate(publishedAt, date),
          itemType: 'paper',
          sources: ['hf'],
          sourceLabel: source.name,
          authorityScore: source.authorityScore,
          title,
          summary,
          authors: ['HuggingFace'],
          publishedAt,
          links: {
            hf_url: `https://huggingface.co/papers/${id}`,
            arxiv_url: `https://arxiv.org/abs/${id}`,
            pdf_url: `https://arxiv.org/pdf/${id}.pdf`,
            github_repo: null,
            project_page: null,
            primary_url: `https://huggingface.co/papers/${id}`,
            discussion_url: null,
          },
          tags: ['HF Daily'],
          upvotes,
        }),
      );
    }
    return { ok: true, value: { sourceId: source.id, sourceLabel: source.name, fetchedAt, items } };
  }

  async function fetchAllEnabled(
    sources: IntelSourceRecord[],
    opts?: { signal?: AbortSignal; concurrency?: number; date?: string; githubToken?: string },
  ): Promise<SourceFetchBatchResult> {
    const active = sources.filter((s) => s.enabled && s.deletedAt === null);
    const succeeded: SourceFetchResult[] = [];
    const failed: Array<{ sourceId: string; sourceName: string; code: StudioErrorCode; message: string }> = [];
    const concurrency = Math.max(1, Math.min(4, opts?.concurrency ?? 3));

    let cursor = 0;
    const worker = async () => {
      while (cursor < active.length) {
        const idx = cursor;
        cursor += 1;
        const src = active[idx];
        const res = await fetchOne(src, {
          signal: opts?.signal,
          date: opts?.date,
          githubToken: opts?.githubToken,
        });
        if (res.ok) {
          succeeded.push(res.value);
        } else {
          failed.push({
            sourceId: src.id,
            sourceName: src.name,
            code: res.code,
            message: res.message,
          });
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, active.length) }, () => worker()));
    return { succeeded, failed };
  }

  return { fetchOne, fetchAllEnabled };
}
