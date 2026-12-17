import type { ContentSource, PaperItem } from '../types/paper';
import { fetchBinaryViaProxy, proxiedAcademicUrl } from './nativeBridge';
import { normalizeRichMediaMarkdown } from './mediaMarkdown';
import { convertLatexSourceToMarkdown, extractMainTexFromArchive } from './texToMarkdown';
import { extractMarkdownFromPdfBytes } from './pdfToMarkdown';
import type { CachedPaperRecord } from './db';

const ARXIV_ID_RE = /^[0-9]{4}\.[0-9]{4,5}(v[0-9]+)?$/;

const TAG_RULES: ReadonlyArray<readonly [string, string]> = [
  ['coding agent', 'Coding Agent'],
  ['multi-agent', 'Multi-Agent'],
  ['tool use', 'Tool Use'],
  ['context engineering', 'Context Engineering'],
  ['context management', 'Context Management'],
  ['memory', 'Memory'],
  ['reasoning', 'Reasoning'],
  ['benchmark', 'Benchmark'],
  ['harness', 'Harness'],
  ['agent', 'AI Agent'],
  ['diffusion', 'Diffusion'],
  ['multimodal', 'Multimodal'],
  ['embodied', 'Embodied AI'],
];

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

function deriveTagsAndScore(
  title: string,
  summary: string,
  aiSummary: string,
  aiKeywords: string[],
  upvotes: number,
  stars: number,
): { tags: string[]; score: number } {
  const searchable = `${title} ${summary} ${aiSummary} ${aiKeywords.join(' ')}`.toLowerCase();
  const tags: string[] = [];
  let matched = 0;
  for (const [kw, label] of TAG_RULES) {
    if (searchable.includes(kw)) {
      matched += 1;
      if (!tags.includes(label)) tags.push(label);
    }
  }
  if (tags.length === 0) {
    for (const kw of aiKeywords) {
      const c = kw.trim();
      if (c && !tags.includes(c)) tags.push(c.slice(0, 32));
      if (tags.length >= 3) break;
    }
  }
  if (tags.length === 0) tags.push('AI Research');

  const rawScore =
    4.2 +
    Math.min(matched, 3) * 1.1 +
    Math.min(upvotes / 25, 1.8) +
    Math.min(stars / 200, 0.7);
  const score = Math.round(Math.min(10, Math.max(0, rawScore)) * 10) / 10;
  return { tags: tags.slice(0, 4), score };
}

function buildPaperFromHfRaw(item: Record<string, unknown>, targetDate: string): PaperItem | null {
  const nested = (item.paper && typeof item.paper === 'object'
    ? (item.paper as Record<string, unknown>)
    : {}) as Record<string, unknown>;

  const pick = (...keys: string[]): unknown => {
    for (const src of [nested, item]) {
      for (const k of keys) {
        const v = src[k];
        if (v !== undefined && v !== null && !(typeof v === 'string' && !v.trim())) {
          return v;
        }
      }
    }
    return undefined;
  };

  const id = String(pick('id') ?? '').trim();
  if (!ARXIV_ID_RE.test(id)) return null;

  const titleEn = String(pick('title', 'title_en') ?? `Paper ${id}`).trim();
  const summary = String(pick('summary') ?? '').trim();
  const aiSummary = String(pick('ai_summary', 'aiSummary') ?? '').trim();
  const upvotes = Math.max(0, Number(pick('upvotes') ?? 0) || 0);
  const stars = Math.max(0, Number(pick('githubStars', 'github_stars') ?? 0) || 0);
  const githubRepo = pick('githubRepo', 'github_repo')
    ? String(pick('githubRepo', 'github_repo')).trim()
    : null;
  const projectPage = pick('projectPage', 'project_page')
    ? String(pick('projectPage', 'project_page')).trim()
    : null;
  const publishedAt = pick('publishedAt', 'published_at')
    ? String(pick('publishedAt', 'published_at')).trim()
    : null;

  const rawAuthors = pick('authors');
  const authors: string[] = Array.isArray(rawAuthors)
    ? rawAuthors
        .map((a) => {
          if (typeof a === 'string') return a.trim();
          if (a && typeof a === 'object') {
            const obj = a as Record<string, unknown>;
            if (typeof obj.name === 'string' && obj.name.trim()) return obj.name.trim();
            const user = obj.user as Record<string, unknown> | undefined;
            if (typeof user?.fullname === 'string' && user.fullname.trim()) return user.fullname.trim();
          }
          return '';
        })
        .filter(Boolean)
    : [];

  const rawKeywords = pick('ai_keywords', 'aiKeywords');
  const aiKeywords: string[] = Array.isArray(rawKeywords)
    ? rawKeywords.map((k) => String(k).trim()).filter(Boolean)
    : [];

  const { tags, score } = deriveTagsAndScore(titleEn, summary, aiSummary, aiKeywords, upvotes, stars);
  const primary = aiSummary || summary || titleEn;
  const sentences = primary
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?。！？])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const coreMethod =
    sentences.length >= 2
      ? sentences.slice(1, 3).map((s) => truncateText(s, 220))
      : aiKeywords.length > 0
        ? [`核心关键词：${aiKeywords.slice(0, 5).join('、')}`]
        : [truncateText(primary, 220)];

  return {
    id,
    date: targetDate,
    item_type: 'paper',
    sources: ['hf'],
    source_label: 'HuggingFace',
    title_en: titleEn,
    title_zh: titleEn,
    authors,
    published_at: publishedAt,
    metrics: {
      upvotes,
      github_stars: stars,
      relevance_score: score,
    },
    links: {
      hf_url: `https://huggingface.co/papers/${id}`,
      arxiv_url: `https://arxiv.org/abs/${id}`,
      pdf_url: `https://arxiv.org/pdf/${id}.pdf`,
      github_repo: githubRepo,
      project_page: projectPage,
    },
    tags,
    hf_ai_summary: aiSummary || null,
    study_card: {
      one_liner_zh: truncateText(sentences[0] || primary, 118),
      pain_point: truncateText(sentences[0] || `聚焦 ${titleEn} 解决的核心瓶颈。`, 340),
      core_method: coreMethod,
      key_results:
        sentences.length >= 3
          ? truncateText(sentences[sentences.length - 1], 280)
          : '详见正文实验章节与评测结果（手机端实时抓取摘要）。',
      limitations: '当前卡片由手机端实时拉取生成；开启双语或使用伴读助手可深度解析正文。',
      why_read: `命中标签 ${tags.slice(0, 3).join(' / ')}（▲ ${upvotes} · ★ ${stars}），支持按需拉取全文与反推前置知识树。`,
    },
    content_source: 'hf_md',
    content_path: `content/${id}.md`,
    enrichment_source: 'fallback',
  };
}

function formatLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getLocalTodayIsoDate(now = new Date()): string {
  return formatLocalIsoDate(now);
}

function recentIsoDates(days: number): string[] {
  const seen = new Set<string>();
  const now = new Date();
  for (let i = 0; i < days; i += 1) {
    const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    seen.add(formatLocalIsoDate(d));
    seen.add(d.toISOString().slice(0, 10));
  }
  return Array.from(seen).sort((a, b) => b.localeCompare(a));
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  parentSignal?: AbortSignal,
  timeoutMs = 10000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await fetchImpl(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onAbort);
  }
}

export async function fetchLiveHfDailyPapers(params?: {
  days?: number;
  dates?: string[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<CachedPaperRecord[]> {
  const days = params?.days ?? 3;
  const targetDates = params?.dates ?? recentIsoDates(days);
  const fetchImpl = params?.fetchImpl ?? fetch;
  const now = Date.now();
  const byId = new Map<string, CachedPaperRecord>();

  // Fetch recent dates in small parallel batches with strict per-request timeouts
  const fetchDate = async (date: string): Promise<CachedPaperRecord[]> => {
    const url = proxiedAcademicUrl(
      `https://huggingface.co/api/daily_papers?date=${encodeURIComponent(date)}&limit=100`,
    );
    try {
      const res = await fetchWithTimeout(fetchImpl, url, params?.signal, 10000);
      if (!res.ok) return [];
      const payload = (await res.json()) as unknown;
      if (!Array.isArray(payload)) return [];
      const rows: CachedPaperRecord[] = [];
      for (const item of payload) {
        if (!item || typeof item !== 'object') continue;
        const paper = buildPaperFromHfRaw(item as Record<string, unknown>, date);
        if (!paper) continue;
        rows.push({
          id: paper.id,
          date: paper.date,
          paper,
          markdown: null,
          source: 'live_hf',
          updatedAt: now,
        });
      }
      return rows;
    } catch {
      return [];
    }
  };

  const batchResults = await Promise.all(targetDates.map((d) => fetchDate(d)));
  // Process newest date first so paper keeps the latest daily appearance date
  for (const rows of batchResults) {
    for (const rec of rows) {
      if (!byId.has(rec.id)) {
        byId.set(rec.id, rec);
      }
    }
  }

  // Fallback to un-dated latest endpoint if the newest local date had 0 dated results
  const newestTarget = targetDates[0];
  const hasNewest = newestTarget ? Array.from(byId.values()).some((r) => r.date === newestTarget) : true;
  if (!hasNewest || byId.size === 0) {
    try {
      const latestUrl = proxiedAcademicUrl('https://huggingface.co/api/daily_papers?limit=60');
      const res = await fetchWithTimeout(fetchImpl, latestUrl, params?.signal, 10000);
      if (res.ok) {
        const payload = (await res.json()) as unknown;
        if (Array.isArray(payload)) {
          const fallbackDate = newestTarget || getLocalTodayIsoDate();
          for (const item of payload) {
            if (!item || typeof item !== 'object') continue;
            const raw = item as Record<string, unknown>;
            const paper = buildPaperFromHfRaw(raw, fallbackDate);
            if (!paper || byId.has(paper.id)) continue;
            byId.set(paper.id, {
              id: paper.id,
              date: paper.date,
              paper,
              markdown: null,
              source: 'live_hf',
              updatedAt: now,
            });
          }
        }
      }
    } catch {
      // ignore fallback network error
    }
  }

  return Array.from(byId.values());
}

const BLOCK_HTML_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
]);

function serializeInlineNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? '';
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (tag === 'br') return '\n';
  if (tag === 'img') {
    const src = el.getAttribute('src')?.trim();
    if (!src) return '';
    const alt = (el.getAttribute('alt') ?? 'Figure').replace(/[\[\]]/g, '').replace(/\s+/g, ' ').trim();
    return ` ![${alt}](${src}) `;
  }
  if (tag === 'a') {
    const href = el.getAttribute('href')?.trim();
    const label = Array.from(el.childNodes).map(serializeInlineNode).join('').replace(/\s+/g, ' ').trim();
    if (!label) return '';
    if (href && /^https?:\/\//i.test(href)) {
      return `[${label}](${href})`;
    }
    return label;
  }
  if (tag === 'code') {
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    return text ? `\`${text}\`` : '';
  }
  if (tag === 'strong' || tag === 'b') {
    const inner = Array.from(el.childNodes).map(serializeInlineNode).join('').trim();
    return inner ? `**${inner}**` : '';
  }
  if (tag === 'em' || tag === 'i') {
    const inner = Array.from(el.childNodes).map(serializeInlineNode).join('').trim();
    return inner ? `*${inner}*` : '';
  }
  return Array.from(el.childNodes).map(serializeInlineNode).join('');
}

function resolveElementRelativeUrls(root: Element, baseUrl: string): void {
  root.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src')?.trim() || img.getAttribute('data-src')?.trim();
    if (!src) return;
    if (src.startsWith('//')) {
      img.setAttribute('src', `https:${src}`);
    } else if (!/^(https?:|data:)/i.test(src)) {
      try {
        img.setAttribute('src', new URL(src, baseUrl).toString());
      } catch {
        // ignore invalid relative path
      }
    } else {
      img.setAttribute('src', src);
    }
  });
  root.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href')?.trim();
    if (!href || href.startsWith('#') || /^(?:mailto:|tel:|javascript:)/i.test(href)) return;
    if (href.startsWith('//')) {
      a.setAttribute('href', `https:${href}`);
    } else if (!/^https?:\/\//i.test(href)) {
      try {
        a.setAttribute('href', new URL(href, baseUrl).toString());
      } catch {
        // ignore
      }
    }
  });
}

function extractBlocksFromDomRoot(root: Element): string[] {
  const blocks: string[] = [];

  const flushInline = (buf: string[]) => {
    const text = buf.join('').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();
    buf.length = 0;
    if (text) blocks.push(text);
  };

  const walk = (el: Element) => {
    const tag = el.tagName.toLowerCase();

    if (/^h[1-6]$/.test(tag)) {
      const level = Math.min(3, Math.max(1, Number(tag[1])));
      const text = Array.from(el.childNodes).map(serializeInlineNode).join('').replace(/\s+/g, ' ').trim();
      if (text) blocks.push(`${'#'.repeat(level)} ${text}`);
      return;
    }
    if (tag === 'img') {
      const src = el.getAttribute('src')?.trim();
      const alt = (el.getAttribute('alt') ?? 'Figure').replace(/[\[\]]/g, '').replace(/\s+/g, ' ').trim();
      if (src) blocks.push(`![${alt}](${src})`);
      return;
    }
    if (tag === 'pre') {
      const code = (el.textContent ?? '').trim();
      if (code) blocks.push(`\`\`\`\n${code}\n\`\`\``);
      return;
    }
    if (tag === 'table') {
      const rowEls = Array.from(el.querySelectorAll('tr'));
      const rows: string[][] = [];
      for (const tr of rowEls) {
        if (tr.closest('table') !== el) continue;
        const cells = Array.from(tr.children)
          .filter((c) => c.tagName.toLowerCase() === 'td' || c.tagName.toLowerCase() === 'th')
          .map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim());
        if (cells.some((c) => c.length > 0)) rows.push(cells);
      }
      const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
      if (rows.length >= 2 && maxCols >= 2) {
        const pad = (r: string[]) => `| ${[...r, ...Array(Math.max(0, maxCols - r.length)).fill('')].join(' | ')} |`;
        const divider = `| ${Array.from({ length: maxCols }, () => '---').join(' | ')} |`;
        blocks.push([pad(rows[0]), divider, ...rows.slice(1).map(pad)].join('\n'));
        return;
      }
    }
    if (tag === 'figcaption') {
      const text = Array.from(el.childNodes).map(serializeInlineNode).join('').replace(/\s+/g, ' ').trim();
      if (text) blocks.push(`*${text}*`);
      return;
    }
    if (tag === 'blockquote') {
      const text = Array.from(el.childNodes).map(serializeInlineNode).join('').replace(/\s+/g, ' ').trim();
      if (text) blocks.push(`> ${text}`);
      return;
    }
    if (tag === 'li') {
      const text = Array.from(el.childNodes).map(serializeInlineNode).join('').replace(/\s+/g, ' ').trim();
      if (text) blocks.push(`- ${text}`);
      return;
    }
    if (tag === 'hr') {
      blocks.push('---');
      return;
    }

    // For <p>, <div class="ltx_p">, <section>, etc.: preserve inline text nodes alongside nested blocks
    const inlineBuf: string[] = [];
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        inlineBuf.push(child.textContent ?? '');
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const childEl = child as Element;
        const childTag = childEl.tagName.toLowerCase();
        if (BLOCK_HTML_TAGS.has(childTag) || childTag === 'img') {
          flushInline(inlineBuf);
          walk(childEl);
        } else {
          inlineBuf.push(serializeInlineNode(childEl));
        }
      }
    }
    flushInline(inlineBuf);
  };

  walk(root);
  return blocks;
}

/**
 * Browser-side arXiv HTML -> Markdown cleaner preserving <math> TeX annotations,
 * LaTeXML `.ltx_p` paragraphs, tables, captions, and rewriting relative figure/link URLs.
 */
export function cleanArxivHtmlToMarkdown(html: string, paperId: string): string {
  const baseUrl = `https://arxiv.org/html/${paperId}/`;
  if (typeof DOMParser === 'undefined') {
    return normalizeRichMediaMarkdown(html).trim();
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const sel of [
    'nav',
    'header',
    'footer',
    'script',
    'style',
    'noscript',
    'svg',
    '.ltx_page_navbar',
    '.ltx_page_footer',
    '.ltx_note_mark',
  ]) {
    doc.querySelectorAll(sel).forEach((el) => el.remove());
  }

  const root =
    doc.querySelector('article.ltx_document') ||
    doc.querySelector('article') ||
    doc.querySelector('main') ||
    doc.querySelector('.ltx_page_main') ||
    doc.body;

  if (!root) return '';

  // Preserve TeX math annotations before walking text nodes
  root.querySelectorAll('math').forEach((mathEl) => {
    const tex = mathEl.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    const isBlock = mathEl.getAttribute('display') === 'block';
    const replacement = tex
      ? isBlock
        ? `\n\n$$\n${tex}\n$$\n\n`
        : `$${tex}$`
      : mathEl.textContent?.trim() ?? '';
    mathEl.replaceWith(doc.createTextNode(replacement));
  });

  resolveElementRelativeUrls(root, baseUrl);
  const blocks = extractBlocksFromDomRoot(root);
  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Extracts readable full-article Markdown from a general web blog / news / journal HTML page.
 * Works both in browser (via DOMParser) and Node tests (via HTML-to-Markdown normalization fallback).
 */
export function extractReadableWebArticleMarkdown(html: string, pageUrl: string): string {
  if (!html || !html.trim()) return '';
  if (typeof DOMParser === 'undefined') {
    const bodyMatch =
      html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] ??
      html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ??
      html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ??
      html;
    return normalizeRichMediaMarkdown(bodyMatch).trim();
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const sel of [
    'script',
    'style',
    'noscript',
    'svg',
    'iframe',
    'form',
    'nav',
    'body > header',
    'footer',
    'aside',
    '[role="navigation"]',
    '[role="banner"]',
    '[role="contentinfo"]',
    '.sidebar',
    '.comments',
    '.comment-list',
    '.newsletter',
    '.share-buttons',
    '.related-posts',
    '.c-article-references',
  ]) {
    doc.querySelectorAll(sel).forEach((el) => el.remove());
  }

  const candidates = [
    doc.querySelector('.c-article-body'),
    doc.querySelector('.article__body, .article-body, [data-component="article-body"], #bodymatter, .fulltext-view'),
    doc.querySelector('.available-content, .post-body, .post-content, .article-content, .entry-content, .prose, .markdown-body, .RichText'),
    doc.querySelector('article'),
    doc.querySelector('main'),
    doc.querySelector('[role="main"]'),
    doc.body,
  ].filter((el): el is Element => Boolean(el));

  let bestRoot = candidates[0] ?? doc.body;
  let bestScore = -1;
  for (const cand of candidates) {
    const len = (cand.textContent ?? '').replace(/\s+/g, ' ').trim().length;
    if (len > bestScore && (cand !== doc.body || bestScore < 400)) {
      bestScore = len;
      bestRoot = cand;
    }
  }
  if (!bestRoot) return '';

  // Preserve MathML <math> TeX annotations on academic publisher pages as well
  bestRoot.querySelectorAll('math').forEach((mathEl) => {
    const tex = mathEl.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    const isBlock = mathEl.getAttribute('display') === 'block';
    const replacement = tex
      ? isBlock
        ? `\n\n$$\n${tex}\n$$\n\n`
        : `$${tex}$`
      : mathEl.textContent?.trim() ?? '';
    mathEl.replaceWith(doc.createTextNode(replacement));
  });

  resolveElementRelativeUrls(bestRoot, pageUrl);
  const titleText = doc.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim() || doc.title?.trim() || '';
  const blocks = extractBlocksFromDomRoot(bestRoot);
  if (titleText && blocks[0] && !blocks[0].startsWith('#')) {
    blocks.unshift(`# ${titleText}`);
  }
  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function fetchLivePaperContent(params: {
  paperId: string;
  title: string;
  summary: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<{ markdown: string; contentSource: ContentSource }> {
  const { paperId, title, summary, signal, fetchImpl = fetch } = params;

  // Tier 1: HuggingFace hosted Markdown
  try {
    const hfRes = await fetchWithTimeout(
      fetchImpl,
      proxiedAcademicUrl(`https://huggingface.co/papers/${paperId}.md`),
      signal,
      12000,
    );
    if (hfRes.ok) {
      const md = (await hfRes.text()).trim();
      const looksLikeHtmlPage = /^\s*(?:<!doctype\s+html|<html\b)/i.test(md);
      if (md.length >= 500 && !looksLikeHtmlPage) {
        return { markdown: md, contentSource: 'hf_md' };
      }
    }
  } catch {
    // fall through to arXiv HTML
  }

  // Tier 2: Official arXiv HTML (LaTeXML)
  try {
    const arxivRes = await fetchWithTimeout(
      fetchImpl,
      proxiedAcademicUrl(`https://arxiv.org/html/${paperId}`),
      signal,
      15000,
    );
    if (arxivRes.ok) {
      const html = await arxivRes.text();
      const md = cleanArxivHtmlToMarkdown(html, paperId);
      if (md.length >= 500) {
        return { markdown: md, contentSource: 'arxiv_html' };
      }
    }
  } catch {
    // fall through to ar5iv HTML
  }

  // Tier 3: ar5iv HTML mirror (broad coverage for papers lacking official arXiv HTML)
  try {
    const ar5ivRes = await fetchWithTimeout(
      fetchImpl,
      proxiedAcademicUrl(`https://ar5iv.labs.arxiv.org/html/${paperId}`),
      signal,
      15000,
    );
    if (ar5ivRes.ok) {
      const html = await ar5ivRes.text();
      const md = cleanArxivHtmlToMarkdown(html, paperId);
      if (md.length >= 500) {
        return { markdown: md, contentSource: 'ar5iv_html' };
      }
    }
  } catch {
    // fall through to TeX source archive
  }

  // Tier 4: Direct arXiv e-print TeX source (.tar.gz / .tex) -> lossless Markdown + native KaTeX
  try {
    const rawArchive = await fetchBinaryViaProxy(`https://arxiv.org/e-print/${paperId}`, {
      signal,
      timeoutMs: 22000,
      fetchImpl,
    });
    if (rawArchive && rawArchive.byteLength >= 128) {
      const extracted = await extractMainTexFromArchive(rawArchive);
      if (extracted?.kind === 'tex') {
        const md = convertLatexSourceToMarkdown(extracted.source);
        if (md.length >= 400) {
          return { markdown: md, contentSource: 'arxiv_tex' };
        }
      } else if (extracted?.kind === 'pdf') {
        const pdfMd = await extractMarkdownFromPdfBytes(extracted.bytes, { title });
        if (pdfMd.length >= 400) {
          return { markdown: pdfMd, contentSource: 'pdf_extracted' };
        }
      }
    }
  } catch {
    // fall through to direct PDF extraction
  }

  // Tier 5: Direct arXiv PDF -> structured Markdown extraction
  try {
    const pdfBytes = await fetchBinaryViaProxy(`https://arxiv.org/pdf/${paperId}.pdf`, {
      signal,
      timeoutMs: 24000,
      fetchImpl,
    });
    if (pdfBytes && pdfBytes.byteLength >= 512) {
      const pdfMd = await extractMarkdownFromPdfBytes(pdfBytes, { title });
      if (pdfMd.length >= 400) {
        return { markdown: pdfMd, contentSource: 'pdf_extracted' };
      }
    }
  } catch {
    // fall through to abstract fallback
  }

  // Tier 6: Abstract fallback
  const fallbackMd = [
    `# ${title || `Paper ${paperId}`}`,
    '',
    '## Abstract',
    '',
    summary || '暂无在线全文，请点击上方 arXiv / PDF 链接查看原文。',
  ].join('\n');
  return { markdown: fallbackMd, contentSource: 'abstract_only' };
}

export async function importExternalArxivPaper(params: {
  arxivId: string;
  hintTitle?: string;
  hintSummary?: string;
  hintYear?: string | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<CachedPaperRecord> {
  const cleanId = params.arxivId.replace(/^arXiv:/i, '').trim();
  const fetchImpl = params.fetchImpl ?? fetch;

  let title = params.hintTitle?.trim() || `arXiv:${cleanId}`;
  let summary = params.hintSummary?.trim() || '';
  let authors: string[] = [];
  let publishedAt: string | null = null;

  // Try arXiv Atom API for authoritative title, authors, abstract
  try {
    const res = await fetchImpl(
      proxiedAcademicUrl(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(cleanId)}`),
      { signal: params.signal },
    );
    if (res.ok) {
      const xml = await res.text();
      const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/i);
      if (entryMatch) {
        const entry = entryMatch[1];
        const t = entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim();
        const s = entry.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1]?.replace(/\s+/g, ' ').trim();
        const p = entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1]?.trim();
        if (t) title = t;
        if (s) summary = s;
        if (p) publishedAt = p;
        const authorMatches = Array.from(entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/gi));
        authors = authorMatches.map((m) => m[1].replace(/\s+/g, ' ').trim()).filter(Boolean);
      }
    }
  } catch {
    // proceed with hint metadata
  }

  const { markdown, contentSource } = await fetchLivePaperContent({
    paperId: cleanId,
    title,
    summary,
    signal: params.signal,
    fetchImpl,
  });

  const dateStr = publishedAt
    ? publishedAt.slice(0, 10)
    : params.hintYear && /^\d{4}$/.test(params.hintYear)
      ? `${params.hintYear}-01-01`
      : new Date().toISOString().slice(0, 10);

  const paper: PaperItem = {
    id: cleanId,
    date: dateStr,
    title_en: title,
    title_zh: title,
    authors,
    published_at: publishedAt,
    metrics: { upvotes: 0, github_stars: 0, relevance_score: 8.5 },
    links: {
      hf_url: `https://huggingface.co/papers/${cleanId}`,
      arxiv_url: `https://arxiv.org/abs/${cleanId}`,
      pdf_url: `https://arxiv.org/pdf/${cleanId}.pdf`,
      github_repo: null,
      project_page: null,
    },
    tags: ['Prerequisite', 'Imported'],
    hf_ai_summary: summary || null,
    study_card: {
      one_liner_zh: truncateText(summary || title, 118),
      pain_point: truncateText(summary || `从前置知识树导入的关键参考论文 ${title}。`, 340),
      core_method: [truncateText(summary || title, 220)],
      key_results: '已从 arXiv/HF 导入本地知识库，支持双语精读、伴读提问与继续反推前置知识树。',
      limitations: '外部导入论文未经过批量 LLM 摘要，可在阅读页使用双语翻译与伴读助手。',
      why_read: '作为前置知识树关键奠基论文导入本地精读。',
    },
    content_source: contentSource,
    content_path: `content/${cleanId}.md`,
    enrichment_source: 'fallback',
  };

  return {
    id: cleanId,
    date: dateStr,
    paper,
    markdown,
    source: 'imported_arxiv',
    updatedAt: Date.now(),
  };
}
