import { titleTokenSimilarity } from '../lib/academicSearch';
import { decodeHtmlEntities } from '../lib/mediaMarkdown';
import type {
  HtmlProbeMetadata,
  IngestionTransport,
  OaDiscoveryResult,
  SourceIdentifiers,
} from './contracts';
import {
  getFullTextAggregatorConfig,
  isAggregatorActive,
  resolveAggregatorPriority,
  type FullTextAggregatorConfig,
  type FullTextAggregatorId,
} from './aggregatorConfig';
import {
  normalizeArxivId,
  normalizeDoi,
  normalizePmcid,
  normalizePmid,
} from './sourceAnalyzer';

const POLITE_EMAIL = 'scholarpulse@users.noreply.github.com';

function resolveHttpsRelative(rawUrl: string | null | undefined, baseUrl: string): string | null {
  if (!rawUrl) return null;
  const trimmed = decodeHtmlEntities(rawUrl.trim());
  if (!trimmed || /^(?:javascript:|data:|mailto:|tel:|#)/i.test(trimmed)) return null;
  try {
    const resolved = new URL(trimmed, baseUrl);
    // WHY: Reject explicit plaintext http:// URLs instead of silently rewriting so insecure links are never trusted.
    if (resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function extractAttr(tag: string, attrName: string): string | null {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = tag.match(re);
  if (!m) return null;
  const val = (m[1] ?? m[2] ?? m[3] ?? '').trim();
  return val ? decodeHtmlEntities(val) : null;
}

function pushUnique(arr: string[], value: string | null | undefined): void {
  if (value && !arr.includes(value)) arr.push(value);
}

function resolvePdfViewerOrUrl(rawUrl: string | null | undefined, baseUrl: string): string | null {
  const resolved = resolveHttpsRelative(rawUrl, baseUrl);
  if (!resolved) return null;
  // Unwrap PDF.js viewer URLs like `/pdfjs/web/viewer.html?file=%2Fpapers%2Ffoo.pdf`
  try {
    const parsed = new URL(resolved);
    if (/viewer\.html?$/i.test(parsed.pathname) || /pdfjs|pdf\.js/i.test(parsed.pathname)) {
      const fileParam = parsed.searchParams.get('file') ?? parsed.searchParams.get('url');
      if (fileParam) {
        const inner = resolveHttpsRelative(fileParam, resolved);
        if (inner) return inner;
      }
    }
  } catch {
    // keep resolved
  }
  return resolved;
}

const SKIP_ANCHOR_PDF_RE = /(?:privacy|terms|cookie|license|copyright|brochure|flyer|poster|supplement|slides|consent|ethics|conflict|cover[-_]?letter|author[-_]?guidelines|instructions)/i;

/**
 * Reconstructs readable abstract text from OpenAlex's inverted index map
 * `{ "word": [0, 14], ... }` without external dependencies.
 */
export function reconstructOpenAlexAbstract(
  invertedIndex: Record<string, number[]> | null | undefined,
): string | undefined {
  if (!invertedIndex || typeof invertedIndex !== 'object') return undefined;
  const tokens: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === 'number' && Number.isFinite(pos) && pos >= 0 && pos < 10000) {
        tokens.push([pos, word]);
      }
    }
  }
  if (tokens.length === 0) return undefined;
  tokens.sort((a, b) => a[0] - b[0]);
  return tokens.map(([, w]) => w).join(' ').replace(/\s+/g, ' ').trim();
}

const ANTI_BOT_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /<title[^>]*>\s*Just a moment\.\.\.\s*<\/title>/i, reason: 'Cloudflare 人机校验页' },
  { re: /cf-browser-verification|challenge-platform\/h\/|turnstile/i, reason: 'Cloudflare 反爬验证' },
  { re: /ChallengeRequiredError|openreview\.net\/challenge/i, reason: '站方人机验证挑战' },
  { re: /verify you are human|are you a robot|captcha|recaptcha|hcaptcha/i, reason: '站方验证码门禁' },
  { re: /enable javascript and cookies to continue/i, reason: '站方浏览器校验页' },
  { re: /access to this page has been denied/i, reason: '源站拒绝自动访问' },
];

const PAYWALL_PATTERNS: RegExp[] = [
  /subscribe\s+to\s+(?:read|continue|view|access)/i,
  /buy\s+this\s+article/i,
  /rent\s+or\s+buy\s+this\s+article/i,
  /get\s+full\s+access\s+to\s+this\s+article/i,
  /access\s+through\s+your\s+institution/i,
  /purchase\s+(?:access|pdf|instant\s+access)/i,
  /sign\s+in\s+to\s+(?:view|read)\s+(?:the\s+)?full\s+text/i,
  /this\s+article\s+is\s+(?:only\s+)?available\s+to\s+subscribers/i,
  /institutional\s+login|shibboleth|openathens/i,
];

function collectJsonLdSignals(
  node: unknown,
  baseUrl: string,
  out: {
    articleBody?: string;
    title?: string;
    description?: string;
    authors: string[];
    pdfUrls: string[];
    doi?: string;
    arxivId?: string;
  },
): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdSignals(item, baseUrl, out);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (Array.isArray(obj['@graph'])) {
    collectJsonLdSignals(obj['@graph'], baseUrl, out);
  }
  if (typeof obj.articleBody === 'string' && obj.articleBody.trim().length > (out.articleBody?.length ?? 0)) {
    out.articleBody = decodeHtmlEntities(obj.articleBody.trim());
  }
  if (!out.title && typeof obj.headline === 'string' && obj.headline.trim()) {
    out.title = decodeHtmlEntities(obj.headline.trim());
  }
  if (!out.title && typeof obj.name === 'string' && obj.name.trim()) {
    const t = String(obj['@type'] ?? '');
    if (/Article|Scholarly|Blog|Posting|Preprint|Report/i.test(t)) {
      out.title = decodeHtmlEntities(obj.name.trim());
    }
  }
  if (!out.description && typeof obj.description === 'string' && obj.description.trim()) {
    out.description = decodeHtmlEntities(obj.description.trim());
  }
  if (obj.author) {
    const authors = Array.isArray(obj.author) ? obj.author : [obj.author];
    for (const a of authors) {
      if (typeof a === 'string' && a.trim()) {
        pushUnique(out.authors, decodeHtmlEntities(a.trim()));
      } else if (a && typeof a === 'object' && typeof (a as Record<string, unknown>).name === 'string') {
        pushUnique(out.authors, decodeHtmlEntities(String((a as Record<string, unknown>).name).trim()));
      }
    }
  }
  // Check identifier / sameAs for DOI / arXiv ID
  for (const field of ['identifier', 'sameAs', 'url']) {
    const val = obj[field];
    const items = Array.isArray(val) ? val : val ? [val] : [];
    for (const item of items) {
      const str =
        typeof item === 'string'
          ? item
          : item && typeof item === 'object' && typeof (item as Record<string, unknown>).value === 'string'
            ? String((item as Record<string, unknown>).value)
            : '';
      if (!str) continue;
      if (!out.doi) {
        const d = normalizeDoi(str);
        if (d) out.doi = d;
      }
      if (!out.arxivId) {
        const ax = normalizeArxivId(str);
        if (ax) out.arxivId = ax;
      }
    }
  }
  // Check encoding / associatedMedia for PDF contentUrl
  for (const field of ['encoding', 'associatedMedia']) {
    const val = obj[field];
    const items = Array.isArray(val) ? val : val ? [val] : [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const fmt = String(rec.encodingFormat ?? rec.fileFormat ?? '');
      const urlRaw = typeof rec.contentUrl === 'string' ? rec.contentUrl : typeof rec.url === 'string' ? rec.url : '';
      if (urlRaw && (/pdf/i.test(fmt) || /\.pdf(?:[?#]|$)/i.test(urlRaw))) {
        pushUnique(out.pdfUrls, resolveHttpsRelative(urlRaw, baseUrl));
      }
    }
  }
}

/**
 * Pure TS HTML metadata, academic citation tags, JSON-LD, and paywall/anti-bot probe.
 * Never bypasses CAPTCHAs or paywalls; instead surfaces structured diagnostics so the
 * orchestrator can pivot cleanly to legal Open-Access mirrors.
 */
export function probeHtmlDocument(
  html: string,
  baseUrl: string,
  httpStatus = 200,
): HtmlProbeMetadata {
  const result: HtmlProbeMetadata = {
    authors: [],
    alternatePdfUrls: [],
    jsonLdPdfUrls: [],
    paywallDetected: httpStatus === 401 || httpStatus === 402,
    antiBotBlocked: false,
  };

  if (!html || !html.trim()) {
    if (httpStatus === 403) {
      result.antiBotBlocked = true;
      result.blockReason = 'HTTP 403 拒绝访问';
    }
    return result;
  }

  // 1. Check explicit anti-bot / challenge gates first
  const headSample = html.slice(0, 24000);
  for (const { re, reason } of ANTI_BOT_PATTERNS) {
    if (re.test(headSample)) {
      result.antiBotBlocked = true;
      result.blockReason = reason;
      break;
    }
  }
  if (!result.antiBotBlocked && httpStatus === 403) {
    result.antiBotBlocked = true;
    result.blockReason = 'HTTP 403（可能为付费墙或反爬限制）';
  }

  // 2. Parse <meta> tags (Highwire Press citation_*, Dublin Core, OpenGraph)
  const metaRe = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(html)) !== null) {
    const tag = m[0];
    const key = (extractAttr(tag, 'name') ?? extractAttr(tag, 'property') ?? '').toLowerCase();
    const content = extractAttr(tag, 'content');
    if (!key || !content) continue;

    if (
      key === 'citation_pdf_url' ||
      key === 'bepress_citation_pdf_url' ||
      key === 'eprints.document_url' ||
      key === 'wkhealth_pdf_url' ||
      key === 'citation_fulltext_pdf_url'
    ) {
      const resolved = resolvePdfViewerOrUrl(content, baseUrl);
      if (resolved && !result.citationPdfUrl) result.citationPdfUrl = resolved;
      else if (resolved) pushUnique(result.alternatePdfUrls, resolved);
    } else if (key === 'citation_fulltext_html_url') {
      const resolved = resolveHttpsRelative(content, baseUrl);
      if (resolved && !result.citationFullTextHtmlUrl) result.citationFullTextHtmlUrl = resolved;
    } else if (key === 'citation_arxiv_id') {
      const ax = normalizeArxivId(content);
      if (ax && !result.citationArxivId) result.citationArxivId = ax;
    } else if (key === 'citation_doi' || key === 'dc.identifier' || key === 'dc.identifier.doi' || key === 'prism.doi') {
      const d = normalizeDoi(content);
      if (d && !result.citationDoi) result.citationDoi = d;
      const ax = normalizeArxivId(content);
      if (ax && !result.citationArxivId) result.citationArxivId = ax;
    } else if (key === 'citation_pmid') {
      const pmid = normalizePmid(content);
      if (pmid && !result.citationPmid) result.citationPmid = pmid;
    } else if (key === 'citation_title' || key === 'dc.title' || key === 'og:title') {
      if (!result.title || key === 'citation_title') result.title = content;
    } else if (key === 'citation_author' || key === 'dc.creator') {
      if (result.authors.length < 10) pushUnique(result.authors, content);
    } else if (key === 'description' || key === 'og:description' || key === 'dc.description') {
      if (!result.description || content.length > result.description.length) {
        result.description = content;
      }
    }
  }

  // 3. Parse <link rel="alternate" type="application/pdf" href="...">
  const linkRe = /<link\b[^>]*>/gi;
  while ((m = linkRe.exec(html)) !== null) {
    const tag = m[0];
    const rel = (extractAttr(tag, 'rel') ?? '').toLowerCase();
    const type = (extractAttr(tag, 'type') ?? '').toLowerCase();
    const href = extractAttr(tag, 'href');
    if (href && (type.includes('pdf') || (rel.includes('alternate') && /\.pdf(?:[?#]|$)/i.test(href)))) {
      pushUnique(result.alternatePdfUrls, resolvePdfViewerOrUrl(href, baseUrl));
    }
  }

  // 3.5 Parse embedded PDF viewers (<embed>, <object>, <iframe> with PDF src/data or PDF.js viewer?file=...)
  const embedRe = /<(?:embed|object|iframe)\b[^>]*>/gi;
  while ((m = embedRe.exec(html)) !== null) {
    const tag = m[0];
    const type = (extractAttr(tag, 'type') ?? '').toLowerCase();
    const rawSrc = extractAttr(tag, 'src') ?? extractAttr(tag, 'data');
    if (!rawSrc) continue;
    const isPdfEmbed =
      type.includes('pdf') ||
      /\.pdf(?:[?#]|$)/i.test(rawSrc) ||
      /viewer\.html?\?.*file=/i.test(rawSrc) ||
      /\/(?:pdf|pdfdirect|article-pdf)\b/i.test(rawSrc);
    if (isPdfEmbed) {
      pushUnique(result.alternatePdfUrls, resolvePdfViewerOrUrl(rawSrc, baseUrl));
    }
  }

  // 3.6 Parse explicit PDF download anchor links (<a href="...pdf">, data-pdf-url, or "Download PDF" links)
  const anchorPdfCandidates: string[] = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]{0,240}?)<\/a>/gi;
  while ((m = anchorRe.exec(html)) !== null && anchorPdfCandidates.length < 6) {
    const attrs = m[1];
    const innerText = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    const dataPdf = extractAttr(attrs, 'data-pdf-url') ?? extractAttr(attrs, 'data-article-pdf');
    if (dataPdf) {
      const resolved = resolvePdfViewerOrUrl(dataPdf, baseUrl);
      if (resolved) pushUnique(anchorPdfCandidates, resolved);
      continue;
    }
    const href = extractAttr(attrs, 'href');
    if (!href) continue;
    const titleAttr = (extractAttr(attrs, 'title') ?? '') + ' ' + (extractAttr(attrs, 'aria-label') ?? '');
    const labelText = `${innerText} ${titleAttr}`.trim();
    const looksLikePdfHref =
      /\.pdf(?:[?#]|$)/i.test(href) ||
      /viewer\.html?\?.*file=/i.test(href) ||
      /(?:^|[?&])(?:format|type|output|name)=pdf(?:&|$)/i.test(href) ||
      /\/(?:pdf|pdfdirect|article-pdf|download-pdf)\b/i.test(href);
    const looksLikePdfAction =
      /\b(?:download\s+pdf|full\s*text\s*pdf|view\s+pdf|read\s+pdf|get\s+pdf|pdf\s*\(\d|open\s+pdf)\b/i.test(labelText) ||
      /(?:下载\s*pdf|下载全文|查看\s*pdf|pdf\s*全文|原文\s*pdf)/i.test(labelText);

    if (looksLikePdfHref || looksLikePdfAction) {
      if (SKIP_ANCHOR_PDF_RE.test(href) || SKIP_ANCHOR_PDF_RE.test(labelText)) continue;
      const resolved = resolvePdfViewerOrUrl(href, baseUrl);
      if (resolved) pushUnique(anchorPdfCandidates, resolved);
    }
  }
  for (const u of anchorPdfCandidates) {
    if (result.alternatePdfUrls.length >= 8) break;
    pushUnique(result.alternatePdfUrls, u);
  }

  // 4. Fallback <title>
  if (!result.title) {
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch?.[1]) {
      const t = decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim());
      if (t && !/just a moment|attention required|access denied/i.test(t)) {
        result.title = t;
      }
    }
  }

  // 5. Parse JSON-LD <script type="application/ld+json">
  const ldRe = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const ldSignals = {
    articleBody: undefined as string | undefined,
    title: undefined as string | undefined,
    description: undefined as string | undefined,
    authors: [] as string[],
    pdfUrls: [] as string[],
    doi: undefined as string | undefined,
    arxivId: undefined as string | undefined,
  };
  while ((m = ldRe.exec(html)) !== null) {
    const rawJson = m[1]?.trim();
    if (!rawJson || rawJson.length > 500_000) continue;
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      collectJsonLdSignals(parsed, baseUrl, ldSignals);
    } catch {
      // Ignore malformed JSON-LD script blocks
    }
  }
  if (ldSignals.articleBody && ldSignals.articleBody.length >= 400) {
    result.jsonLdArticleBody = ldSignals.articleBody;
  }
  if (!result.title && ldSignals.title) result.title = ldSignals.title;
  if (!result.description && ldSignals.description) result.description = ldSignals.description;
  for (const a of ldSignals.authors) {
    if (result.authors.length < 10) pushUnique(result.authors, a);
  }
  for (const u of ldSignals.pdfUrls) pushUnique(result.jsonLdPdfUrls, u);
  if (!result.citationDoi && ldSignals.doi) result.citationDoi = ldSignals.doi;
  if (!result.citationArxivId && ldSignals.arxivId) result.citationArxivId = ldSignals.arxivId;

  // 6. Paywall detection (only if not already flagged as anti-bot and no full JSON-LD body present)
  if (!result.antiBotBlocked && !result.paywallDetected && !result.jsonLdArticleBody) {
    const textSample = html.slice(0, 80000);
    let paywallHits = 0;
    for (const re of PAYWALL_PATTERNS) {
      if (re.test(textSample)) paywallHits += 1;
    }
    if (paywallHits >= 1 && !result.citationPdfUrl && result.alternatePdfUrls.length === 0) {
      result.paywallDetected = true;
      result.blockReason = '源站存在订阅/付费墙限制';
    }
  }

  return result;
}

/**
 * Discovers legal Open-Access full-text mirrors (PMC OA, arXiv preprints, repository OA PDFs)
 * via OpenAlex, Semantic Scholar, NCBI PMC IDConv, and strictly-verified arXiv title lookup.
 * Strictly zero paywall bypass — only returns legitimate indexed OA copies.
 */
export async function discoverLegalOaMirrors(
  params: {
    identifiers: SourceIdentifiers;
    title?: string;
    allowArxivTitleSearch?: boolean;
    signal?: AbortSignal;
    aggregatorConfig?: FullTextAggregatorConfig;
    preferredProvider?: FullTextAggregatorId;
  },
  transport: IngestionTransport,
): Promise<OaDiscoveryResult> {
  const {
    identifiers,
    title,
    allowArxivTitleSearch = true,
    signal,
    preferredProvider,
  } = params;
  const aggConfig = params.aggregatorConfig ?? getFullTextAggregatorConfig();
  const useProvider = (id: FullTextAggregatorId) =>
    isAggregatorActive(id, aggConfig, preferredProvider);

  const out: OaDiscoveryResult = {
    pmcid: identifiers.pmcid,
    pmid: identifiers.pmid,
    doi: identifiers.doi,
    arxivId: identifiers.arxivId,
    oaPdfUrls: [],
    oaLandingUrls: [],
    sourcesQueried: [],
    matchedSources: [],
  };

  // Track PDFs tagged by provider so we sort final oaPdfUrls by configured priority / preferredProvider
  const taggedPdfs: Array<{ provider: FullTextAggregatorId; url: string }> = [];
  const addPdf = (provider: FullTextAggregatorId, url: string) => {
    if (!/^https:\/\//i.test(url)) return;
    if (!taggedPdfs.some((item) => item.url === url)) {
      taggedPdfs.push({ provider, url });
    }
    pushUnique(out.oaPdfUrls, url);
  };

  const tasks: Array<Promise<void>> = [];

  // 1. NCBI PMC ID Converter (PMID / DOI -> PMCID in ~250ms)
  if (useProvider('europe_pmc') && !out.pmcid && (identifiers.pmid || identifiers.doi)) {
    const queryId = identifiers.pmid ?? identifiers.doi!;
    const url = `https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/?ids=${encodeURIComponent(queryId)}&format=json&tool=scholarpulse&email=${encodeURIComponent(POLITE_EMAIL)}`;
    out.sourcesQueried.push('NCBI PMC IDConv');
    tasks.push(
      transport
        .getText(url, { signal, timeoutMs: 6_000 })
        .then((res) => {
          if (!res.ok) return;
          try {
            const data = JSON.parse(res.body) as {
              records?: Array<{ pmcid?: string; pmid?: string | number; doi?: string }>;
            };
            const rec = data.records?.[0];
            if (!rec) return;
            const pmc = normalizePmcid(rec.pmcid);
            if (pmc && !out.pmcid) {
              out.pmcid = pmc;
              pushUnique(out.matchedSources, 'NCBI PMC IDConv');
            }
            if (rec.pmid && !out.pmid) {
              const p = normalizePmid(String(rec.pmid));
              if (p) out.pmid = p;
            }
            if (rec.doi && !out.doi) {
              const d = normalizeDoi(rec.doi);
              if (d) out.doi = d;
            }
          } catch {
            // ignore non-JSON
          }
        })
        .catch(() => {}),
    );
  }

  // 2. OpenAlex Direct Work Lookup (by DOI or PMID -> OA PDF, PMCID, arXiv mirror, abstract)
  if (useProvider('openalex') && (identifiers.doi || identifiers.pmid)) {
    const workId = identifiers.doi
      ? `https://doi.org/${encodeURIComponent(identifiers.doi).replace(/%2F/gi, '/')}`
      : `pmid:${encodeURIComponent(identifiers.pmid!)}`;
    const url = `https://api.openalex.org/works/${workId}?select=id,doi,title,ids,open_access,best_oa_location,locations,authorships,abstract_inverted_index&mailto=${encodeURIComponent(POLITE_EMAIL)}`;
    out.sourcesQueried.push('OpenAlex');
    tasks.push(
      transport
        .getText(url, { signal, timeoutMs: 6_500 })
        .then((res) => {
          if (!res.ok) return;
          try {
            const data = JSON.parse(res.body) as {
              title?: string;
              ids?: { doi?: string; pmid?: string; pmcid?: string };
              open_access?: { is_oa?: boolean; oa_status?: string; oa_url?: string | null };
              best_oa_location?: { pdf_url?: string | null; landing_page_url?: string | null } | null;
              locations?: Array<{
                is_oa?: boolean;
                pdf_url?: string | null;
                landing_page_url?: string | null;
              }>;
              authorships?: Array<{ author?: { display_name?: string } }>;
              abstract_inverted_index?: Record<string, number[]> | null;
            };
            let matched = false;
            if (data.title && !out.title) out.title = data.title;
            if (Array.isArray(data.authorships) && !out.authors) {
              const names = data.authorships
                .map((a) => a.author?.display_name?.trim())
                .filter((n): n is string => Boolean(n))
                .slice(0, 8);
              if (names.length > 0) out.authors = names;
            }
            if (data.abstract_inverted_index && !out.abstractText) {
              out.abstractText = reconstructOpenAlexAbstract(data.abstract_inverted_index);
            }
            if (data.open_access) {
              out.isOa = Boolean(data.open_access.is_oa);
              if (data.open_access.oa_status) out.oaStatus = data.open_access.oa_status;
            }
            const pmc = normalizePmcid(data.ids?.pmcid);
            if (pmc && !out.pmcid) {
              out.pmcid = pmc;
              matched = true;
            }
            const pmid = normalizePmid(data.ids?.pmid);
            if (pmid && !out.pmid) out.pmid = pmid;
            const doi = normalizeDoi(data.ids?.doi);
            if (doi && !out.doi) out.doi = doi;

            const inspectLoc = (loc?: { pdf_url?: string | null; landing_page_url?: string | null } | null) => {
              if (!loc) return;
              for (const raw of [loc.pdf_url, loc.landing_page_url]) {
                if (!raw) continue;
                const ax = normalizeArxivId(raw);
                if (ax && !out.arxivId) {
                  out.arxivId = ax;
                  matched = true;
                }
                const pmcFromLoc = normalizePmcid(raw);
                if (pmcFromLoc && !out.pmcid) {
                  out.pmcid = pmcFromLoc;
                  matched = true;
                }
              }
              if (loc.pdf_url && /^https:\/\//i.test(loc.pdf_url)) {
                addPdf('openalex', loc.pdf_url);
                matched = true;
              }
              if (loc.landing_page_url && /^https:\/\//i.test(loc.landing_page_url)) {
                pushUnique(out.oaLandingUrls, loc.landing_page_url);
              }
            };

            inspectLoc(data.best_oa_location);
            if (data.open_access?.oa_url && /\.pdf(?:[?#]|$)/i.test(data.open_access.oa_url)) {
              addPdf('openalex', data.open_access.oa_url);
              matched = true;
            }
            for (const loc of data.locations ?? []) {
              if (loc.is_oa || loc.pdf_url) inspectLoc(loc);
            }
            if (matched) pushUnique(out.matchedSources, 'OpenAlex');
          } catch {
            // ignore malformed JSON
          }
        })
        .catch(() => {}),
    );
  }

  // 3. Semantic Scholar Graph API (DOI / PMID -> openAccessPdf + externalIds.ArXiv + PubMedCentral)
  if (useProvider('semantic_scholar') && (identifiers.doi || identifiers.pmid)) {
    const s2Key = identifiers.doi
      ? `DOI:${encodeURIComponent(identifiers.doi)}`
      : `PMID:${encodeURIComponent(identifiers.pmid!)}`;
    const url = `https://api.semanticscholar.org/graph/v1/paper/${s2Key}?fields=title,openAccessPdf,externalIds,abstract,authors`;
    out.sourcesQueried.push('Semantic Scholar');
    tasks.push(
      transport
        .getText(url, { signal, timeoutMs: 6_500 })
        .then((res) => {
          if (!res.ok) return;
          try {
            const data = JSON.parse(res.body) as {
              title?: string;
              abstract?: string | null;
              authors?: Array<{ name?: string }>;
              openAccessPdf?: { url?: string | null; status?: string | null } | null;
              externalIds?: {
                ArXiv?: string;
                PubMedCentral?: string;
                PubMed?: string;
                DOI?: string;
              };
            };
            let matched = false;
            if (data.title && !out.title) out.title = data.title;
            if (data.abstract && !out.abstractText) out.abstractText = data.abstract.trim();
            if (Array.isArray(data.authors) && !out.authors) {
              const names = data.authors
                .map((a) => a.name?.trim())
                .filter((n): n is string => Boolean(n))
                .slice(0, 8);
              if (names.length > 0) out.authors = names;
            }
            const ax = normalizeArxivId(data.externalIds?.ArXiv);
            if (ax && !out.arxivId) {
              out.arxivId = ax;
              matched = true;
            }
            const pmc = normalizePmcid(data.externalIds?.PubMedCentral);
            if (pmc && !out.pmcid) {
              out.pmcid = pmc;
              matched = true;
            }
            const pmid = normalizePmid(data.externalIds?.PubMed);
            if (pmid && !out.pmid) out.pmid = pmid;
            const doi = normalizeDoi(data.externalIds?.DOI);
            if (doi && !out.doi) out.doi = doi;
            if (data.openAccessPdf?.url && /^https:\/\//i.test(data.openAccessPdf.url)) {
              addPdf('semantic_scholar', data.openAccessPdf.url);
              out.isOa = true;
              matched = true;
            }
            if (matched) pushUnique(out.matchedSources, 'Semantic Scholar');
          } catch {
            // ignore malformed JSON
          }
        })
        .catch(() => {}),
    );
  }

  // 3.5. Europe PMC Search (by DOI or PMID -> discovers bioRxiv/medRxiv JATS PMCID & OA PDFs)
  if (useProvider('europe_pmc') && !out.pmcid && (identifiers.doi || identifiers.pmid)) {
    const epmcQuery = identifiers.doi
      ? `DOI:"${identifiers.doi}"`
      : `EXT_ID:${identifiers.pmid!}`;
    const url = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(epmcQuery)}&format=json&resultType=core&pageSize=2`;
    out.sourcesQueried.push('Europe PMC');
    tasks.push(
      transport
        .getText(url, { signal, timeoutMs: 6_500 })
        .then((res) => {
          if (!res.ok) return;
          try {
            const data = JSON.parse(res.body) as {
              resultList?: {
                result?: Array<{
                  pmcid?: string;
                  pmid?: string;
                  doi?: string;
                  title?: string;
                  abstractText?: string;
                  isOpenAccess?: string;
                  pubYear?: string;
                  firstPublicationDate?: string;
                  citedByCount?: number;
                  journalInfo?: { journal?: { title?: string } };
                  authorList?: {
                    author?: Array<{
                      fullName?: string;
                      authorAffiliationDetailsList?: {
                        authorAffiliation?: Array<{ affiliation?: string }>;
                      };
                    }>;
                  };
                  keywordList?: { keyword?: string[] };
                  meshHeadingList?: {
                    meshHeading?: Array<{ descriptorName?: string }>;
                  };
                  grantsList?: {
                    grant?: Array<{ agency?: string; grantId?: string }>;
                  };
                  fullTextUrlList?: {
                    fullTextUrl?: Array<{
                      availabilityCode?: string;
                      documentStyle?: string;
                      url?: string;
                    }>;
                  };
                }>;
              };
            };
            const hit = data.resultList?.result?.[0];
            if (!hit) return;
            let matched = false;
            if (hit.title && !out.title) out.title = hit.title.trim();
            if (hit.abstractText && !out.abstractText) {
              out.abstractText = decodeHtmlEntities(hit.abstractText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
            }
            if (hit.journalInfo?.journal?.title && !out.journal) {
              out.journal = hit.journalInfo.journal.title.trim();
            }
            if ((hit.firstPublicationDate || hit.pubYear) && !out.pubDate) {
              out.pubDate = (hit.firstPublicationDate || hit.pubYear || '').trim();
            }
            if (typeof hit.citedByCount === 'number' && out.citedByCount === undefined) {
              out.citedByCount = hit.citedByCount;
            }
            if (Array.isArray(hit.authorList?.author) && !out.affiliations) {
              const affs = Array.from(
                new Set(
                  hit.authorList.author
                    .flatMap((a) => a.authorAffiliationDetailsList?.authorAffiliation ?? [])
                    .map((x) => x.affiliation?.trim())
                    .filter((s): s is string => Boolean(s)),
                ),
              ).slice(0, 4);
              if (affs.length > 0) out.affiliations = affs;
            }
            if (Array.isArray(hit.keywordList?.keyword) && !out.keywords) {
              const kws = hit.keywordList.keyword
                .map((k) => k?.trim())
                .filter((s): s is string => Boolean(s))
                .slice(0, 10);
              if (kws.length > 0) out.keywords = kws;
            }
            if (Array.isArray(hit.meshHeadingList?.meshHeading) && !out.meshTerms) {
              const mesh = hit.meshHeadingList.meshHeading
                .map((m) => m.descriptorName?.trim())
                .filter((s): s is string => Boolean(s))
                .slice(0, 10);
              if (mesh.length > 0) out.meshTerms = mesh;
            }
            if (Array.isArray(hit.grantsList?.grant) && !out.grants) {
              const grants = hit.grantsList.grant
                .map((g) => [g.agency?.trim(), g.grantId?.trim()].filter(Boolean).join(' · '))
                .filter(Boolean)
                .slice(0, 6);
              if (grants.length > 0) out.grants = grants;
            }
            const pmc = normalizePmcid(hit.pmcid);
            if (pmc && !out.pmcid) {
              out.pmcid = pmc;
              out.isOa = true;
              matched = true;
            }
            const pmid = normalizePmid(hit.pmid);
            if (pmid && !out.pmid) out.pmid = pmid;
            const doi = normalizeDoi(hit.doi);
            if (doi && !out.doi) out.doi = doi;
            for (const ft of hit.fullTextUrlList?.fullTextUrl ?? []) {
              if (!ft.url || !/^https:\/\//i.test(ft.url)) continue;
              if (ft.availabilityCode === 'OA' || ft.availabilityCode === 'F') {
                if (ft.documentStyle === 'pdf' || /\.pdf(?:[?#]|$)/i.test(ft.url)) {
                  addPdf('europe_pmc', ft.url);
                  out.isOa = true;
                  matched = true;
                } else if (ft.documentStyle === 'html') {
                  pushUnique(out.oaLandingUrls, ft.url);
                }
              }
            }
            if (matched) pushUnique(out.matchedSources, 'Europe PMC');
          } catch {
            // ignore malformed JSON
          }
        })
        .catch(() => {}),
    );
  }

  // 3.6. Unpaywall API (by DOI -> discovers institutional repository & journal legal OA PDFs)
  if (useProvider('unpaywall') && identifiers.doi) {
    const url = `https://api.unpaywall.org/v2/${encodeURIComponent(identifiers.doi)}?email=${encodeURIComponent(POLITE_EMAIL)}`;
    out.sourcesQueried.push('Unpaywall');
    tasks.push(
      transport
        .getText(url, { signal, timeoutMs: 6_000 })
        .then((res) => {
          if (!res.ok) return;
          try {
            const data = JSON.parse(res.body) as {
              title?: string;
              is_oa?: boolean;
              oa_status?: string;
              best_oa_location?: {
                url_for_pdf?: string | null;
                url_for_landing_page?: string | null;
                pmh_id?: string | null;
              } | null;
              oa_locations?: Array<{
                url_for_pdf?: string | null;
                url_for_landing_page?: string | null;
                pmh_id?: string | null;
              }>;
            };
            let matched = false;
            if (data.title && !out.title) out.title = data.title.trim();
            if (data.is_oa) out.isOa = true;
            if (data.oa_status && !out.oaStatus) out.oaStatus = data.oa_status;
            const inspectUnpaywallLoc = (
              loc?: {
                url_for_pdf?: string | null;
                url_for_landing_page?: string | null;
                pmh_id?: string | null;
              } | null,
            ) => {
              if (!loc) return;
              for (const raw of [loc.url_for_pdf, loc.url_for_landing_page, loc.pmh_id]) {
                if (!raw) continue;
                const ax = normalizeArxivId(raw);
                if (ax && !out.arxivId) {
                  out.arxivId = ax;
                  matched = true;
                }
                const pmc = normalizePmcid(raw);
                if (pmc && !out.pmcid) {
                  out.pmcid = pmc;
                  matched = true;
                }
              }
              if (loc.url_for_pdf && /^https:\/\//i.test(loc.url_for_pdf)) {
                addPdf('unpaywall', loc.url_for_pdf);
                out.isOa = true;
                matched = true;
              }
              if (loc.url_for_landing_page && /^https:\/\//i.test(loc.url_for_landing_page)) {
                pushUnique(out.oaLandingUrls, loc.url_for_landing_page);
              }
            };
            inspectUnpaywallLoc(data.best_oa_location);
            for (const loc of data.oa_locations ?? []) {
              inspectUnpaywallLoc(loc);
            }
            if (matched) pushUnique(out.matchedSources, 'Unpaywall');
          } catch {
            // ignore malformed JSON
          }
        })
        .catch(() => {}),
    );
  }

  // 3.7. CORE API v3 (by DOI or title -> institutional repository OA PDFs)
  if (useProvider('core') && (identifiers.doi || (title && title.trim().length >= 12))) {
    const coreQuery = identifiers.doi ? `doi:"${identifiers.doi}"` : `title:"${title!.replace(/["]/g, ' ').trim().slice(0, 140)}"`;
    const keyPart = aggConfig.coreApiKey
      ? `&api_key=${encodeURIComponent(aggConfig.coreApiKey)}`
      : '';
    const url = `https://api.core.ac.uk/v3/search/works/?q=${encodeURIComponent(coreQuery)}&limit=3${keyPart}`;
    out.sourcesQueried.push('CORE');
    tasks.push(
      transport
        .getText(url, { signal, timeoutMs: 6_000 })
        .then((res) => {
          if (!res.ok) return;
          try {
            const data = JSON.parse(res.body) as {
              results?: Array<{
                title?: string;
                doi?: string;
                fullText?: string | null;
                downloadUrl?: string | null;
                sourceFulltextUrls?: string[] | null;
                links?: Array<{ type?: string; url?: string }>;
              }>;
            };
            const cleanRefTitle = (title ?? out.title ?? '').trim();
            for (const hit of data.results ?? []) {
              const doiMatch =
                Boolean(identifiers.doi && hit.doi) &&
                normalizeDoi(hit.doi) === normalizeDoi(identifiers.doi);
              const titleMatch =
                Boolean(cleanRefTitle && hit.title) &&
                titleTokenSimilarity(cleanRefTitle, hit.title!) >= 0.78;
              if (!doiMatch && !titleMatch) continue;
              let matched = false;
              if (
                typeof hit.fullText === 'string' &&
                hit.fullText.trim().length >= 1000 &&
                (!out.coreFullText || hit.fullText.trim().length > out.coreFullText.length)
              ) {
                out.coreFullText = hit.fullText.trim();
                out.isOa = true;
                matched = true;
              }
              const candidates: string[] = [];
              if (hit.downloadUrl) candidates.push(hit.downloadUrl);
              for (const u of hit.sourceFulltextUrls ?? []) {
                if (u) candidates.push(u);
              }
              for (const lnk of hit.links ?? []) {
                if (lnk.url && (lnk.type === 'download' || /\.pdf(?:[?#]|$)/i.test(lnk.url))) {
                  candidates.push(lnk.url);
                }
              }
              for (const u of candidates) {
                if (/^https:\/\//i.test(u)) {
                  addPdf('core', u);
                  out.isOa = true;
                  matched = true;
                }
              }
              if (matched) {
                pushUnique(out.matchedSources, 'CORE');
                break;
              }
            }
          } catch {
            // ignore malformed JSON
          }
        })
        .catch(() => {}),
    );
  }

  await Promise.all(tasks);

  // 4. OpenAlex Title Search fallback (for RSS/blog/journal/OpenReview papers lacking DOI/PMID)
  const cleanTitle = (title ?? out.title ?? '')
    .replace(/["'“”‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const isUrlTitle = /^https?:\/\//i.test(cleanTitle);
  const titleWordCount = isUrlTitle
    ? 0
    : cleanTitle.split(/\s+/).filter((w) => w.length >= 2).length;
  const hasCjkTitle = /[\u2e80-\u9fff\uf900-\ufaff]/.test(cleanTitle);

  if (
    useProvider('openalex') &&
    !out.arxivId &&
    !out.pmcid &&
    out.oaPdfUrls.length === 0 &&
    (titleWordCount >= 4 || (hasCjkTitle && cleanTitle.length >= 6)) &&
    !signal?.aborted
  ) {
    const searchUrl = `https://api.openalex.org/works?search=${encodeURIComponent(cleanTitle.slice(0, 160))}&per-page=3&select=id,doi,title,ids,open_access,best_oa_location,locations,abstract_inverted_index&mailto=${encodeURIComponent(POLITE_EMAIL)}`;
    out.sourcesQueried.push('OpenAlex 标题镜像');
    try {
      const res = await transport.getText(searchUrl, { signal, timeoutMs: 6_500 });
      if (res.ok) {
        const data = JSON.parse(res.body) as {
          results?: Array<{
            title?: string;
            ids?: { doi?: string; pmid?: string; pmcid?: string };
            open_access?: { is_oa?: boolean; oa_status?: string; oa_url?: string | null };
            best_oa_location?: { pdf_url?: string | null; landing_page_url?: string | null } | null;
            locations?: Array<{ is_oa?: boolean; pdf_url?: string | null; landing_page_url?: string | null }>;
            abstract_inverted_index?: Record<string, number[]> | null;
          }>;
        };
        for (const hit of data.results ?? []) {
          if (!hit.title || titleTokenSimilarity(cleanTitle, hit.title) < 0.78) continue;
          let matched = false;
          if (hit.abstract_inverted_index && !out.abstractText) {
            out.abstractText = reconstructOpenAlexAbstract(hit.abstract_inverted_index);
          }
          const pmc = normalizePmcid(hit.ids?.pmcid);
          if (pmc && !out.pmcid) {
            out.pmcid = pmc;
            matched = true;
          }
          const doi = normalizeDoi(hit.ids?.doi);
          if (doi && !out.doi) out.doi = doi;
          const pmid = normalizePmid(hit.ids?.pmid);
          if (pmid && !out.pmid) out.pmid = pmid;
          const inspect = (loc?: { pdf_url?: string | null; landing_page_url?: string | null } | null) => {
            if (!loc) return;
            for (const raw of [loc.pdf_url, loc.landing_page_url]) {
              if (!raw) continue;
              const ax = normalizeArxivId(raw);
              if (ax && !out.arxivId) {
                out.arxivId = ax;
                matched = true;
              }
              const pmcLoc = normalizePmcid(raw);
              if (pmcLoc && !out.pmcid) {
                out.pmcid = pmcLoc;
                matched = true;
              }
            }
            if (loc.pdf_url && /^https:\/\//i.test(loc.pdf_url)) {
              addPdf('openalex', loc.pdf_url);
              matched = true;
            }
            if (loc.landing_page_url && /^https:\/\//i.test(loc.landing_page_url)) {
              pushUnique(out.oaLandingUrls, loc.landing_page_url);
            }
          };
          inspect(hit.best_oa_location);
          for (const loc of hit.locations ?? []) {
            if (loc.is_oa || loc.pdf_url) inspect(loc);
          }
          if (matched) {
            out.isOa = true;
            pushUnique(out.matchedSources, 'OpenAlex 标题镜像');
            break;
          }
        }
      }
    } catch {
      // ignore OpenAlex title search failure
    }
  }

  // 4.5. Europe PMC Title Search fallback (for biomedical papers missing PMCID/OA PDF)
  if (
    useProvider('europe_pmc') &&
    !out.pmcid &&
    out.oaPdfUrls.length === 0 &&
    titleWordCount >= 4 &&
    !signal?.aborted
  ) {
    const epmcTitleUrl = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(`TITLE:"${cleanTitle.slice(0, 140)}" AND OPEN_ACCESS:y`)}&format=json&resultType=core&pageSize=3`;
    out.sourcesQueried.push('Europe PMC 标题镜像');
    try {
      const res = await transport.getText(epmcTitleUrl, { signal, timeoutMs: 6_000 });
      if (res.ok) {
        const data = JSON.parse(res.body) as {
          resultList?: {
            result?: Array<{
              pmcid?: string;
              pmid?: string;
              doi?: string;
              title?: string;
              fullTextUrlList?: {
                fullTextUrl?: Array<{
                  availabilityCode?: string;
                  documentStyle?: string;
                  url?: string;
                }>;
              };
            }>;
          };
        };
        for (const hit of data.resultList?.result ?? []) {
          if (!hit.title || titleTokenSimilarity(cleanTitle, hit.title) < 0.78) continue;
          let matched = false;
          const pmc = normalizePmcid(hit.pmcid);
          if (pmc && !out.pmcid) {
            out.pmcid = pmc;
            out.isOa = true;
            matched = true;
          }
          for (const ft of hit.fullTextUrlList?.fullTextUrl ?? []) {
            if (!ft.url || !/^https:\/\//i.test(ft.url)) continue;
            if (ft.availabilityCode === 'OA' || ft.availabilityCode === 'F') {
              if (ft.documentStyle === 'pdf' || /\.pdf(?:[?#]|$)/i.test(ft.url)) {
                addPdf('europe_pmc', ft.url);
                out.isOa = true;
                matched = true;
              }
            }
          }
          if (matched) {
            pushUnique(out.matchedSources, 'Europe PMC 标题镜像');
            break;
          }
        }
      }
    } catch {
      // ignore Europe PMC title search failure
    }
  }

  // 5. arXiv Title Lookup fallback (when still no arXiv ID & no PMCID, find legal arXiv preprint by exact title)
  if (
    useProvider('arxiv') &&
    allowArxivTitleSearch &&
    !out.arxivId &&
    !out.pmcid &&
    titleWordCount >= 4 &&
    !signal?.aborted
  ) {
    const queryUrl = `https://export.arxiv.org/api/query?search_query=ti:%22${encodeURIComponent(cleanTitle.slice(0, 140))}%22&max_results=3`;
    out.sourcesQueried.push('arXiv 标题镜像');
    try {
      const res = await transport.getText(queryUrl, { signal, timeoutMs: 6_500 });
      if (res.ok && res.body.includes('<entry>')) {
        const entryRe = /<entry>([\s\S]*?)<\/entry>/gi;
        let em: RegExpExecArray | null;
        while ((em = entryRe.exec(res.body)) !== null) {
          const entry = em[1];
          const idMatch = entry.match(/<id>([\s\S]*?)<\/id>/i);
          const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/i);
          const candidateId = normalizeArxivId(idMatch?.[1]);
          const candidateTitle = decodeHtmlEntities((titleMatch?.[1] ?? '').replace(/\s+/g, ' ').trim());
          if (!candidateId || !candidateTitle) continue;
          // WHY: High Jaccard threshold (>=0.80) prevents attaching an unrelated similarly-named paper.
          if (titleTokenSimilarity(cleanTitle, candidateTitle) >= 0.8) {
            out.arxivId = candidateId;
            out.isOa = true;
            pushUnique(out.matchedSources, 'arXiv 标题镜像');
            break;
          }
        }
      }
    } catch {
      // ignore arXiv lookup failure
    }
  }

  // 6. ChinaXiv In-App Probe (for Chinese/biomedical papers or when explicitly preferred)
  if (
    useProvider('chinaxiv') &&
    !out.pmcid &&
    !out.arxivId &&
    out.oaPdfUrls.length === 0 &&
    cleanTitle.length >= 6 &&
    (hasCjkTitle || preferredProvider === 'chinaxiv') &&
    !signal?.aborted
  ) {
    const chinaxivSearchUrl = `https://chinaxiv.org/user/search.htm?searchWords=${encodeURIComponent(cleanTitle.slice(0, 80))}`;
    out.sourcesQueried.push('ChinaXiv');
    try {
      const res = await transport.getText(chinaxivSearchUrl, { signal, timeoutMs: 6_000 });
      if (res.ok && res.body) {
        const probe = probeHtmlDocument(res.body, chinaxivSearchUrl);
        for (const pdfUrl of [
          probe.citationPdfUrl,
          ...probe.alternatePdfUrls,
          ...probe.jsonLdPdfUrls,
        ]) {
          if (pdfUrl && /^https:\/\//i.test(pdfUrl)) {
            addPdf('chinaxiv', pdfUrl);
            out.isOa = true;
            pushUnique(out.matchedSources, 'ChinaXiv');
          }
        }
      }
    } catch {
      // ignore ChinaXiv probe failure
    }
  }

  // Reorder discovered OA PDFs according to configured priority / preferredProvider
  if (taggedPdfs.length > 1) {
    const priorityOrder = resolveAggregatorPriority(aggConfig, preferredProvider);
    const rankOf = (provider: FullTextAggregatorId) => {
      const idx = priorityOrder.indexOf(provider);
      return idx >= 0 ? idx : 999;
    };
    taggedPdfs.sort((a, b) => rankOf(a.provider) - rankOf(b.provider));
    out.oaPdfUrls = taggedPdfs.map((item) => item.url);
  }

  return out;
}
