import type { BiomedicalIdentifiers, PaperItem } from '../types/paper';
import type {
  FeedHttpAdapter,
  IntelSourceRecord,
  SourceFetchResult,
  StudioResult,
} from './contracts';
import { extractClinicalEvidenceCard, STUDY_DESIGN_META } from './clinicalCard';
import { clampFeedDate, getLocalIsoDate, isValidIsoDate } from './dateUtils';

const MONTHS_MAP: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

function decodeXmlEntities(str: string): string {
  if (!str) return '';
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#([0-9]+);/g, (_, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&thinsp;/g, ' ')
    .replace(/&mu;/g, 'μ')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&plusmn;/g, '±')
    .replace(/&amp;/g, '&');
}

function stripTags(raw: string): string {
  // WHY: Strip XML tags BEFORE decoding &lt;/&gt; entities so inequalities like
  // "p &lt; 0.05 and age &gt; 60" are preserved instead of eaten as fake HTML tags.
  return decodeXmlEntities(raw.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function firstTagContent(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = xml.match(re);
  return m?.[1] ? stripTags(m[1]) : '';
}

function allTagContents(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'gi');
  const out: string[] = [];
  for (const m of xml.matchAll(re)) {
    const cleaned = stripTags(m[1] ?? '');
    if (cleaned) out.push(cleaned);
  }
  return out;
}

function sanitizeIdSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'item'
  );
}

function formatPubDate(block: string, fallbackDate: string): { date: string; iso: string | null } {
  const pubDateMatch = block.match(/<PubDate\b[^>]*>([\s\S]*?)<\/PubDate>/i);
  const inner = pubDateMatch?.[1] ?? '';
  const year = firstTagContent(inner, 'Year');
  if (/^\d{4}$/.test(year)) {
    const rawMonth = firstTagContent(inner, 'Month').toLowerCase().slice(0, 3);
    const month =
      MONTHS_MAP[rawMonth] ??
      (/^\d{1,2}$/.test(rawMonth) ? rawMonth.padStart(2, '0') : '01');
    const rawDay = firstTagContent(inner, 'Day');
    const day = /^\d{1,2}$/.test(rawDay) ? rawDay.padStart(2, '0') : '01';
    const rawDate = `${year}-${month}-${day}`;
    const iso = isValidIsoDate(rawDate) ? `${rawDate}T00:00:00Z` : null;
    // WHY: PubMed often assigns ahead-of-print future journal issue dates (e.g. next year's Jan 01);
    // clamp the feed bucket date so future issues never sit ahead of today while preserving raw iso.
    const clamped = clampFeedDate(rawDate, fallbackDate);
    return { date: clamped, iso };
  }
  const medlineDate = firstTagContent(inner, 'MedlineDate');
  const medYear = medlineDate.match(/\b((?:19|20)\d{2})\b/)?.[1];
  if (medYear) {
    const monthToken = medlineDate.toLowerCase().match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/)?.[1];
    const month = monthToken ? MONTHS_MAP[monthToken] : '01';
    const rawDate = `${medYear}-${month}-01`;
    return {
      date: clampFeedDate(rawDate, fallbackDate),
      iso: isValidIsoDate(rawDate) ? `${rawDate}T00:00:00Z` : null,
    };
  }
  return { date: clampFeedDate(null, fallbackDate), iso: null };
}

function buildBiomedicalPaperItem(params: {
  id: string;
  date: string;
  title: string;
  abstract: string;
  authors: string[];
  publishedAt: string | null;
  journal: string | null;
  openAccess: boolean;
  identifiers: BiomedicalIdentifiers;
  meshTerms: string[];
  publicationTypes: string[];
  sourceKey: string;
  sourceLabel: string;
  sourceKind: string;
  authorityScore: number;
  primaryUrl: string;
  pdfUrl?: string | null;
  citedByCount?: number;
}): PaperItem {
  const clinicalCard = extractClinicalEvidenceCard({
    title: params.title,
    abstract: params.abstract,
    journal: params.journal,
    publicationTypes: params.publicationTypes,
    meshTerms: params.meshTerms,
    sourceKind: params.sourceKind,
  });

  const designMeta = STUDY_DESIGN_META[clinicalCard.study_design];
  const evidenceScoreMap: Record<string, number> = {
    I: 9.4,
    II: 8.2,
    III: 7.4,
    IV: 6.4,
    V: 6.2,
    basic: 7.6,
    preprint: 6.0,
  };
  const evidenceScore = evidenceScoreMap[clinicalCard.evidence_level] ?? 6.5;
  const oaAndCiteScore = Math.min(
    10,
    (params.openAccess ? 6.5 : 4.2) + Math.min(3.5, Math.log10((params.citedByCount ?? 0) + 1) * 1.4),
  );
  const authority = Math.max(1, Math.min(10, params.authorityScore));
  const total = Math.round((evidenceScore * 0.34 + authority * 0.24 + oaAndCiteScore * 0.16 + 7.2 * 0.26) * 100) / 100;

  const oneLinerParts = [
    `${designMeta.levelLabel} · ${designMeta.shortLabel}`,
    params.journal ? params.journal : null,
    clinicalCard.sample_size ? clinicalCard.sample_size : null,
    clinicalCard.clinical_takeaway,
  ].filter(Boolean);
  const oneLinerZh = oneLinerParts.join(' | ').slice(0, 118);

  const tags = Array.from(
    new Set([
      designMeta.shortLabel,
      ...(params.journal ? [params.journal] : []),
      ...params.meshTerms.slice(0, 4),
    ]),
  ).slice(0, 6);

  return {
    id: params.id,
    date: params.date,
    discipline: 'medicine',
    item_type: 'paper',
    sources: [params.sourceKey],
    source_label: params.sourceLabel,
    journal: params.journal,
    open_access: params.openAccess,
    identifiers: params.identifiers,
    mesh_terms: params.meshTerms,
    clinical_card: clinicalCard,
    score_breakdown: {
      total,
      resonance: evidenceScore,
      popularity: Math.round(oaAndCiteScore * 100) / 100,
      topic_match: 7.2,
      freshness: 8.4,
      authority,
      llm_score: null,
      why_recommended: `${designMeta.levelLabel} · ${designMeta.labelZh}${params.openAccess ? ' · OA 全文开放' : ''}`,
    },
    title_en: params.title,
    title_zh: params.title,
    authors: params.authors.length > 0 ? params.authors.slice(0, 8) : [params.journal || params.sourceLabel],
    published_at: params.publishedAt,
    metrics: {
      upvotes: params.citedByCount ?? 0,
      github_stars: 0,
      relevance_score: total,
      source_count: 1,
    },
    links: {
      hf_url: null,
      arxiv_url: null,
      pdf_url: params.pdfUrl ?? null,
      github_repo: null,
      project_page: params.identifiers.pmcid
        ? `https://europepmc.org/article/PMC/${params.identifiers.pmcid}`
        : null,
      primary_url: params.primaryUrl,
      discussion_url: params.identifiers.pmid
        ? `https://pubmed.ncbi.nlm.nih.gov/${params.identifiers.pmid}/`
        : null,
    },
    tags: tags.length > 0 ? tags : ['Biomedical'],
    hf_ai_summary: params.abstract ? params.abstract.slice(0, 4000) : null,
    study_card: {
      one_liner_zh: oneLinerZh || params.title.slice(0, 118),
      pain_point: clinicalCard.pico.population,
      core_method: [
        `研究设计：${designMeta.labelZh}（${designMeta.levelLabel}）`,
        `干预/靶点：${clinicalCard.pico.intervention}`,
        ...(clinicalCard.sample_size ? [`样本量：${clinicalCard.sample_size}`] : []),
      ],
      key_results: clinicalCard.primary_endpoint ?? clinicalCard.pico.outcome,
      limitations:
        clinicalCard.study_design === 'preprint'
          ? '预印本尚未经过同行评议，临床决策前须审慎核验。'
          : params.openAccess
            ? '基于开放获取全文与摘要结构化抽取，临床应用请结合完整方法与亚组分析。'
            : '期刊正文受版权保护，仅展示开放摘要与循证卡片，完整正文请跳转期刊官网。',
      why_read: `${params.journal ? `发表于 ${params.journal} · ` : ''}${designMeta.levelLabel} 循证文献${params.openAccess ? '（支持 PMC 开放全文精读）' : ''}`,
    },
    content_source: params.openAccess && params.identifiers.pmcid ? 'pmc_oa_fulltext' : 'pubmed_abstract',
    content_path: `content/${sanitizeIdSlug(params.id)}.md`,
    enrichment_source: 'fallback',
  };
}

// ============================================================================
// 1. PubMed E-utilities XML Parser (Pure Zero-DOM)
// ============================================================================

export function parsePubMedEfetchXml(
  xml: string,
  source: IntelSourceRecord,
  fallbackDate: string,
): PaperItem[] {
  if (!xml || !xml.includes('<PubmedArticle')) return [];
  const articles = Array.from(xml.matchAll(/<PubmedArticle\b[^>]*>([\s\S]*?)<\/PubmedArticle>/gi));
  const out: PaperItem[] = [];

  for (const m of articles) {
    const block = m[1] ?? '';
    const pmid = firstTagContent(block, 'PMID');
    const title = firstTagContent(block, 'ArticleTitle').replace(/\.$/, '').trim();
    if (!pmid || !title) continue;

    // Nested structured <AbstractText Label="METHODS">...</AbstractText>
    const abstractBlocks = Array.from(
      block.matchAll(/<AbstractText\b([^>]*)>([\s\S]*?)<\/AbstractText>/gi),
    );
    const abstractParts: string[] = [];
    for (const ab of abstractBlocks) {
      const attrs = ab[1] ?? '';
      const labelMatch = attrs.match(/\bLabel\s*=\s*["']([^"']+)["']/i);
      const label = labelMatch?.[1]?.trim();
      const body = stripTags(ab[2] ?? '');
      if (!body) continue;
      abstractParts.push(label ? `${label.toUpperCase()}: ${body}` : body);
    }
    const abstract = abstractParts.join('\n\n');

    // Identifiers: PMCID + DOI scoped strictly outside <ReferenceList> & <CommentsCorrectionsList>
    const headerScope = block
      .replace(/<ReferenceList\b[^>]*>[\s\S]*?<\/ReferenceList>/gi, '')
      .replace(/<CommentsCorrectionsList\b[^>]*>[\s\S]*?<\/CommentsCorrectionsList>/gi, '');
    let pmcid: string | null = null;
    let doi: string | null = null;
    for (const idMatch of headerScope.matchAll(/<ArticleId\b[^>]*IdType\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/ArticleId>/gi)) {
      const idType = (idMatch[1] ?? '').toLowerCase();
      const val = stripTags(idMatch[2] ?? '');
      if (idType === 'pmc' && val && !pmcid) pmcid = val.startsWith('PMC') ? val : `PMC${val}`;
      if (idType === 'doi' && val && !doi) doi = val;
    }

    const journalBlock = block.match(/<Journal\b[^>]*>([\s\S]*?)<\/Journal>/i)?.[1] ?? '';
    const journal =
      firstTagContent(journalBlock, 'ISOAbbreviation') ||
      firstTagContent(journalBlock, 'Title') ||
      null;

    const { date, iso } = formatPubDate(journalBlock || block, fallbackDate);

    // Authors
    const authors: string[] = [];
    for (const aMatch of block.matchAll(/<Author\b[^>]*>([\s\S]*?)<\/Author>/gi)) {
      const aBlock = aMatch[1] ?? '';
      const last = firstTagContent(aBlock, 'LastName');
      const fore = firstTagContent(aBlock, 'ForeName') || firstTagContent(aBlock, 'Initials');
      const collective = firstTagContent(aBlock, 'CollectiveName');
      const full = collective || [fore, last].filter(Boolean).join(' ').trim();
      if (full) authors.push(full);
      if (authors.length >= 8) break;
    }

    const meshTerms = Array.from(new Set(allTagContents(block, 'DescriptorName'))).slice(0, 8);
    const publicationTypes = Array.from(new Set(allTagContents(block, 'PublicationType')));

    const primaryUrl = pmcid
      ? `https://europepmc.org/article/PMC/${pmcid}`
      : doi
        ? `https://doi.org/${doi}`
        : `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;

    out.push(
      buildBiomedicalPaperItem({
        id: `pmid-${pmid}`,
        date,
        title,
        abstract,
        authors,
        publishedAt: iso,
        journal,
        openAccess: Boolean(pmcid),
        identifiers: { pmid, pmcid, doi },
        meshTerms,
        publicationTypes,
        sourceKey: 'pubmed',
        sourceLabel: source.name,
        sourceKind: source.kind,
        authorityScore: source.authorityScore,
        primaryUrl,
        pdfUrl: pmcid ? `https://europepmc.org/articles/${pmcid}?pdf=render` : null,
      }),
    );
  }

  return out;
}

// ============================================================================
// 2. Europe PMC JATS XML -> Clean IMRaD Markdown Converter (Pure Zero-DOM)
// ============================================================================

function convertJatsTableToMarkdown(tableXml: string): string {
  const caption = firstTagContent(tableXml, 'caption') || firstTagContent(tableXml, 'label');
  const rows: string[][] = [];
  for (const trMatch of tableXml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells: string[] = [];
    for (const cellMatch of (trMatch[1] ?? '').matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)) {
      cells.push(stripTags(cellMatch[1] ?? '').replace(/\|/g, '\\|'));
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) {
    return caption ? `> **Table:** ${caption}\n` : '';
  }
  const colCount = Math.max(...rows.map((r) => r.length));
  const normalizeRow = (r: string[]) =>
    `| ${Array.from({ length: colCount }, (_, i) => r[i] ?? '').join(' | ')} |`;
  const mdLines: string[] = [];
  if (caption) mdLines.push(`**${caption}**\n`);
  mdLines.push(normalizeRow(rows[0]));
  mdLines.push(`| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`);
  for (const row of rows.slice(1, 25)) {
    mdLines.push(normalizeRow(row));
  }
  return `${mdLines.join('\n')}\n`;
}

function renderJatsBlockContent(xmlFragment: string): string {
  // Replace table-wraps and figures with placeholder tokens first so nested <p> doesn't double-render
  const blocks: string[] = [];
  let working = xmlFragment;

  working = working.replace(/<table-wrap\b[^>]*>([\s\S]*?)<\/table-wrap>/gi, (_, inner: string) => {
    const idx = blocks.push(convertJatsTableToMarkdown(inner)) - 1;
    return `\n__JATS_BLOCK_${idx}__\n`;
  });

  working = working.replace(/<fig\b[^>]*>([\s\S]*?)<\/fig>/gi, (_, inner: string) => {
    const label = firstTagContent(inner, 'label');
    const caption = firstTagContent(inner, 'caption');
    const text = [label, caption].filter(Boolean).join(': ');
    const idx = blocks.push(text ? `> **${text}**\n` : '') - 1;
    return `\n__JATS_BLOCK_${idx}__\n`;
  });

  working = working.replace(/<list\b[^>]*>([\s\S]*?)<\/list>/gi, (_, inner: string) => {
    const items = Array.from(inner.matchAll(/<list-item\b[^>]*>([\s\S]*?)<\/list-item>/gi))
      .map((m) => stripTags(m[1] ?? ''))
      .filter(Boolean)
      .map((line) => `- ${line}`);
    const idx = blocks.push(items.join('\n')) - 1;
    return `\n__JATS_BLOCK_${idx}__\n`;
  });

  // Extract headings & paragraphs in document order
  const parts: string[] = [];
  const tokenRe =
    /__JATS_BLOCK_(\d+)__|<title\b[^>]*>([\s\S]*?)<\/title>|<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  for (const m of working.matchAll(tokenRe)) {
    if (m[1] !== undefined) {
      const rendered = blocks[Number(m[1])]?.trim();
      if (rendered) parts.push(rendered);
    } else if (m[2] !== undefined) {
      const heading = stripTags(m[2]);
      if (heading) parts.push(`## ${heading}`);
    } else if (m[3] !== undefined) {
      const para = stripTags(m[3]);
      if (para) parts.push(para);
    }
  }

  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function convertJatsXmlToMarkdown(jatsXml: string): string {
  if (!jatsXml || !jatsXml.includes('<')) return '';
  const cleaned = jatsXml.replace(/<!--[\s\S]*?-->/g, '');

  const title = firstTagContent(cleaned, 'article-title');
  const abstractMatch = cleaned.match(/<abstract\b[^>]*>([\s\S]*?)<\/abstract>/i);
  const bodyMatch = cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);

  const sections: string[] = [];
  if (title) {
    sections.push(`# ${title}`);
  }
  if (abstractMatch?.[1]) {
    const absMd = renderJatsBlockContent(abstractMatch[1]);
    if (absMd) {
      sections.push(`## Abstract\n\n${absMd}`);
    }
  }
  if (bodyMatch?.[1]) {
    const bodyMd = renderJatsBlockContent(bodyMatch[1]);
    if (bodyMd) {
      sections.push(bodyMd);
    }
  } else if (!abstractMatch) {
    const fallback = renderJatsBlockContent(cleaned);
    if (fallback) sections.push(fallback);
  }

  // Final safeguard: ensure zero stray XML tags remain
  return sections
    .join('\n\n')
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9:_-]*(?:\s+[^>]*)?>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function fetchEuropePmcFullTextMarkdown(
  pmcid: string,
  adapter: FeedHttpAdapter,
  signal?: AbortSignal,
): Promise<StudioResult<string>> {
  const cleanPmc = pmcid.trim().toUpperCase().replace(/^(?:PMC)?/, 'PMC');
  if (!/^PMC\d{4,}$/.test(cleanPmc)) {
    return { ok: false, code: 'VALIDATION_ERROR', message: `无效的 PMCID: ${pmcid}` };
  }
  const url = `https://www.ebi.ac.uk/europepmc/webservices/rest/${cleanPmc}/fullTextXML`;
  // WHY: Europe PMC periodically stalls or returns 503; cap wait at 7.5s and fall back to NCBI PMC JATS XML.
  const res = await adapter.getText(url, { signal, timeoutMs: 7_500 });
  if (res.ok) {
    const md = convertJatsXmlToMarkdown(res.value.body);
    if (md.length >= 120) {
      return { ok: true, value: md };
    }
  }
  // Fallback to official NCBI PMC Open-Access JATS XML when Europe PMC is unavailable or timed out
  if (adapter.kind !== 'stub' && !signal?.aborted) {
    const ncbiUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=${encodeURIComponent(cleanPmc)}&retmode=xml`;
    const ncbiRes = await fetchNcbiWithRateGuard(adapter, ncbiUrl, { signal, timeoutMs: 9_000 });
    if (ncbiRes.ok) {
      const md = convertJatsXmlToMarkdown(ncbiRes.value.body);
      if (md.length >= 120) {
        return { ok: true, value: md };
      }
    }
  }
  if (!res.ok) return res;
  return { ok: false, code: 'INVALID_FEED', message: `${cleanPmc} 未返回可用的 JATS OA 全文` };
}

// ============================================================================
// 3. Unified Biomedical Source Fetcher (PubMed / Europe PMC / bioRxiv & medRxiv)
// ============================================================================

let ncbiRateChain: Promise<void> = Promise.resolve();
let lastNcbiRequestAt = 0;
const NCBI_MIN_INTERVAL_MS = 400;

/**
 * Serializes live NCBI E-utilities requests (>= 400ms spacing) to stay safely under
 * NCBI's unauthenticated 3 req/s rate limit when multiple PubMed sources refresh together.
 * Skipped for deterministic unit-test `stub` adapters so offline tests stay instant.
 */
async function paceNcbiRequest(adapter: FeedHttpAdapter, signal?: AbortSignal): Promise<void> {
  if (adapter.kind === 'stub') return;
  const prev = ncbiRateChain;
  let release!: () => void;
  ncbiRateChain = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    const waitMs = lastNcbiRequestAt + NCBI_MIN_INTERVAL_MS - Date.now();
    if (waitMs > 0) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('aborted'));
          return;
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, waitMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    lastNcbiRequestAt = Date.now();
  } finally {
    release();
  }
}

async function fetchNcbiWithRateGuard(
  adapter: FeedHttpAdapter,
  url: string,
  opts: { signal?: AbortSignal; timeoutMs: number },
): Promise<StudioResult<{ status: number; contentType: string; body: string }>> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await paceNcbiRequest(adapter, opts.signal);
    } catch {
      return { ok: false, code: 'ABORTED', message: '抓取已取消' };
    }
    const res = await adapter.getText(url, opts);
    if (res.ok || adapter.kind === 'stub' || attempt === 1) {
      return res;
    }
    // Retry once on transient NCBI HTTP 429 rate-limit burst
    if (res.message.includes('429')) {
      await new Promise<void>((resolve) => setTimeout(resolve, 900));
      continue;
    }
    return res;
  }
  return { ok: false, code: 'NETWORK', message: 'PubMed 请求重试失败' };
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const ts = Date.parse(`${isoDate}T12:00:00Z`);
  if (!Number.isFinite(ts)) return isoDate;
  return new Date(ts + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

export async function fetchBiomedicalSource(
  source: IntelSourceRecord,
  adapter: FeedHttpAdapter,
  opts?: { signal?: AbortSignal; limit?: number; date?: string },
): Promise<StudioResult<SourceFetchResult>> {
  const cfg = source.config;
  const fetchedAt = Date.now();
  const fallbackDate = opts?.date && isValidIsoDate(opts.date) ? opts.date : getLocalIsoDate(fetchedAt);

  if (cfg.kind === 'pubmed_query') {
    const maxResults = Math.min(opts?.limit ?? cfg.maxResults, 40);
    const searchUrl =
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&retmode=json&sort=pub+date` +
      `&retmax=${maxResults}&reldate=${cfg.lookbackDays}&datetype=pdat&term=${encodeURIComponent(cfg.query)}`;
    const searchRes = await fetchNcbiWithRateGuard(adapter, searchUrl, {
      signal: opts?.signal,
      timeoutMs: 14_000,
    });
    if (!searchRes.ok) return searchRes;

    let ids: string[] = [];
    try {
      const parsed = JSON.parse(searchRes.value.body) as {
        esearchresult?: { idlist?: string[] };
      };
      ids = Array.isArray(parsed.esearchresult?.idlist)
        ? parsed.esearchresult!.idlist.filter((id) => /^\d+$/.test(id)).slice(0, maxResults)
        : [];
    } catch {
      return { ok: false, code: 'INVALID_FEED', message: 'PubMed ESearch 返回非合法 JSON' };
    }

    if (ids.length === 0) {
      return {
        ok: true,
        value: { sourceId: source.id, sourceLabel: source.name, fetchedAt, items: [] },
      };
    }

    const fetchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&retmode=xml&id=${ids.join(',')}`;
    const xmlRes = await fetchNcbiWithRateGuard(adapter, fetchUrl, {
      signal: opts?.signal,
      timeoutMs: 16_000,
    });
    if (!xmlRes.ok) return xmlRes;
    const items = parsePubMedEfetchXml(xmlRes.value.body, source, fallbackDate);
    return {
      ok: true,
      value: { sourceId: source.id, sourceLabel: source.name, fetchedAt, items },
    };
  }

  if (cfg.kind === 'europe_pmc') {
    const maxResults = Math.min(opts?.limit ?? cfg.maxResults, 40);
    const isIdLookup = /\b(EXT_ID|PMCID|DOI):/i.test(cfg.query);
    const dateWindowClause = isIdLookup
      ? ''
      : ` AND FIRST_PDATE:[${shiftIsoDate(fallbackDate, -45)} TO ${fallbackDate}]`;
    const fullQuery = cfg.openAccessOnly
      ? `(${cfg.query}) AND OPEN_ACCESS:Y${dateWindowClause}`
      : `(${cfg.query})${dateWindowClause}`;
    const url =
      `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(fullQuery)}` +
      `&format=json&resultType=core&pageSize=${maxResults}&sort=P_PDATE_D%20desc`;
    const res = await adapter.getText(url, { signal: opts?.signal, timeoutMs: 12_000 });
    if (!res.ok) {
      // WHY: EBI Europe PMC REST API intermittently returns HTTP 503 or times out during upstream
      // maintenance; fall back to NCBI PubMed free full text[sb] for feed queries so OA feeds keep flowing.
      if (!isIdLookup && adapter.kind !== 'stub' && (res.code === 'NETWORK' || res.code === 'TIMEOUT')) {
        const pubmedFallbackQuery = cfg.openAccessOnly
          ? `(${cfg.query}) AND free full text[sb]`
          : cfg.query;
        const fallbackSource: IntelSourceRecord = {
          ...source,
          kind: 'pubmed_query',
          config: {
            kind: 'pubmed_query',
            query: pubmedFallbackQuery,
            lookbackDays: 30,
            maxResults,
          },
        };
        const fb = await fetchBiomedicalSource(fallbackSource, adapter, opts);
        if (fb.ok) return fb;
      }
      return res;
    }

    let results: Array<Record<string, unknown>> = [];
    try {
      const parsed = JSON.parse(res.value.body) as {
        resultList?: { result?: Array<Record<string, unknown>> };
      };
      results = Array.isArray(parsed.resultList?.result) ? parsed.resultList!.result : [];
    } catch {
      return { ok: false, code: 'INVALID_FEED', message: 'Europe PMC API 返回非合法 JSON' };
    }

    const items: PaperItem[] = [];
    for (const row of results.slice(0, maxResults)) {
      const title = stripTags(String(row.title ?? '')).replace(/\.$/, '');
      if (!title) continue;
      const pmid = row.pmid ? String(row.pmid).trim() : null;
      const pmcid = row.pmcid ? String(row.pmcid).trim() : null;
      const doi = row.doi ? String(row.doi).trim() : null;
      const id = pmid
        ? `pmid-${pmid}`
        : pmcid
          ? `pmc-${pmcid.toLowerCase()}`
          : doi
            ? `doi-${sanitizeIdSlug(doi)}`
            : `pmc-${sanitizeIdSlug(title)}`;
      const openAccess = String(row.isOpenAccess ?? '').toUpperCase() === 'Y';
      const pubDate = String(row.firstPublicationDate ?? '').slice(0, 10);
      const date = clampFeedDate(pubDate, fallbackDate);
      const journalInfo = (row.journalInfo as Record<string, unknown> | undefined)?.journal as
        | Record<string, unknown>
        | undefined;
      const journal = String(journalInfo?.medlineAbbreviation ?? journalInfo?.title ?? row.journalTitle ?? '').trim() || null;
      const abstract = stripTags(String(row.abstractText ?? ''));
      const authorString = String(row.authorString ?? '').trim();
      const authors = authorString
        ? authorString
            .split(/,\s*/)
            .map((s) => s.replace(/\.$/, '').trim())
            .filter(Boolean)
            .slice(0, 8)
        : [];
      const pubTypesRaw = (row.pubTypeList as { pubType?: string[] } | undefined)?.pubType ?? [];
      const meshRaw =
        ((row.meshHeadingList as { meshHeading?: Array<{ descriptorName?: string }> } | undefined)
          ?.meshHeading ?? [])
          .map((h) => String(h.descriptorName ?? '').trim())
          .filter(Boolean);
      const citedByCount = Number(row.citedByCount ?? 0) || 0;

      items.push(
        buildBiomedicalPaperItem({
          id,
          date,
          title,
          abstract,
          authors,
          publishedAt: `${date}T00:00:00Z`,
          journal,
          openAccess,
          identifiers: { pmid, pmcid, doi },
          meshTerms: meshRaw.slice(0, 8),
          publicationTypes: Array.isArray(pubTypesRaw) ? pubTypesRaw.map(String) : [],
          sourceKey: 'europe_pmc',
          sourceLabel: source.name,
          sourceKind: source.kind,
          authorityScore: source.authorityScore,
          primaryUrl: pmcid
            ? `https://europepmc.org/article/PMC/${pmcid}`
            : pmid
              ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`
              : doi
                ? `https://doi.org/${doi}`
                : 'https://europepmc.org/',
          pdfUrl: pmcid ? `https://europepmc.org/articles/${pmcid}?pdf=render` : null,
          citedByCount,
        }),
      );
    }

    return {
      ok: true,
      value: { sourceId: source.id, sourceLabel: source.name, fetchedAt, items },
    };
  }

  if (cfg.kind === 'biorxiv_medrxiv') {
    const maxResults = Math.min(opts?.limit ?? cfg.maxResults, 40);
    const fromDate = shiftIsoDate(fallbackDate, -Math.max(1, cfg.lookbackDays));
    const url = `https://api.biorxiv.org/details/${cfg.server}/${fromDate}/${fallbackDate}/0/json`;
    const res = await adapter.getText(url, { signal: opts?.signal, timeoutMs: 12_000 });
    if (!res.ok) return res;

    let collection: Array<Record<string, unknown>> = [];
    try {
      const parsed = JSON.parse(res.value.body) as {
        collection?: Array<Record<string, unknown>>;
      };
      collection = Array.isArray(parsed.collection) ? parsed.collection : [];
    } catch {
      return { ok: false, code: 'INVALID_FEED', message: `${cfg.server} API 返回非合法 JSON` };
    }

    const catSet = new Set(cfg.categories.map((c) => c.toLowerCase()));
    const matchedRows =
      catSet.size > 0
        ? collection.filter((row) => {
            const category = String(row.category ?? '').trim().toLowerCase();
            return !category || catSet.has(category);
          })
        : collection;
    // WHY: bioRxiv/medRxiv page 0 returns only 100 papers across 50+ categories; when strict
    // category filtering yields too few hits, backfill from the remaining newest preprints.
    const orderedRows =
      catSet.size > 0 && matchedRows.length < Math.min(10, maxResults)
        ? [...matchedRows, ...collection.filter((row) => !matchedRows.includes(row))]
        : matchedRows;
    const items: PaperItem[] = [];
    for (const row of orderedRows) {
      const category = String(row.category ?? '').trim().toLowerCase();
      const title = stripTags(String(row.title ?? ''));
      const doi = String(row.doi ?? '').trim();
      if (!title || !doi) continue;
      const abstract = stripTags(String(row.abstract ?? ''));
      const dateStr = String(row.date ?? '').slice(0, 10);
      const date = clampFeedDate(dateStr, fallbackDate);
      const authors = String(row.authors ?? '')
        .split(/;\s*/)
        .map((a) => a.trim())
        .filter(Boolean)
        .slice(0, 8);
      const serverLabel = cfg.server === 'biorxiv' ? 'bioRxiv' : 'medRxiv';
      const version = String(row.version ?? '1').trim() || '1';
      const primaryUrl = `https://www.${cfg.server}.org/content/${doi}v${version}`;

      items.push(
        buildBiomedicalPaperItem({
          id: `${cfg.server}-${sanitizeIdSlug(doi)}`,
          date,
          title,
          abstract,
          authors,
          publishedAt: `${date}T00:00:00Z`,
          journal: serverLabel,
          openAccess: true,
          identifiers: { pmid: null, pmcid: null, doi },
          meshTerms: category ? [category] : [],
          publicationTypes: ['Preprint'],
          sourceKey: cfg.server,
          sourceLabel: source.name,
          sourceKind: cfg.kind,
          authorityScore: source.authorityScore,
          primaryUrl,
          pdfUrl: `${primaryUrl}.full.pdf`,
        }),
      );
      if (items.length >= maxResults) break;
    }

    return {
      ok: true,
      value: { sourceId: source.id, sourceLabel: source.name, fetchedAt, items },
    };
  }

  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: `不支持的医学信源类型: ${cfg.kind}`,
  };
}

/**
 * Helper used by Agent `verify_pubmed` & `import_pmid_or_doi` tools:
 * looks up a PMID, PMCID, DOI, or clinical title via Europe PMC open REST API.
 */
export async function lookupBiomedicalPaper(
  query: string,
  adapter: FeedHttpAdapter,
  signal?: AbortSignal,
): Promise<StudioResult<{ paper: PaperItem; markdown: string | null }>> {
  const clean = query.trim();
  if (!clean) {
    return { ok: false, code: 'VALIDATION_ERROR', message: '检索词 / PMID / DOI 不能为空' };
  }

  let epmcQuery = clean;
  const pmidMatch = clean.match(/^(?:pmid[:\s-]*)?(\d{6,9})$/i);
  const pmcMatch = clean.match(/^(PMC\d{4,})$/i);
  const doiMatch = clean.match(/(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/);
  if (pmidMatch?.[1]) {
    epmcQuery = `EXT_ID:${pmidMatch[1]} AND SRC:MED`;
  } else if (pmcMatch?.[1]) {
    epmcQuery = `PMCID:${pmcMatch[1].toUpperCase()}`;
  } else if (doiMatch?.[1]) {
    epmcQuery = `DOI:"${doiMatch[1]}"`;
  }

  const syntheticSource: IntelSourceRecord = {
    id: 'agent-epmc-lookup',
    workspaceId: 'medicine',
    name: 'Europe PMC / PubMed',
    kind: 'europe_pmc',
    enabled: true,
    authorityScore: 9.2,
    builtIn: false,
    config: {
      kind: 'europe_pmc',
      query: epmcQuery,
      openAccessOnly: false,
      maxResults: 3,
    },
    lastFetchedAt: null,
    lastItemCount: null,
    lastError: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    deletedAt: null,
  };

  const res = await fetchBiomedicalSource(syntheticSource, adapter, { signal, limit: 1 });
  if (!res.ok) return res;
  const paper = res.value.items[0];
  if (!paper) {
    return { ok: false, code: 'NOT_FOUND', message: `未在 PubMed / Europe PMC 找到「${clean}」` };
  }

  let markdown: string | null = null;
  if (paper.identifiers?.pmcid) {
    const full = await fetchEuropePmcFullTextMarkdown(paper.identifiers.pmcid, adapter, signal);
    if (full.ok) {
      markdown = full.value;
    }
  }
  if (!markdown) {
    markdown = `# ${paper.title_en}\n\n## Abstract\n\n${paper.hf_ai_summary || paper.study_card.key_results}\n\n${paper.links.primary_url ? `[前往原文页面](${paper.links.primary_url})` : ''}`;
  }
  return { ok: true, value: { paper, markdown } };
}
