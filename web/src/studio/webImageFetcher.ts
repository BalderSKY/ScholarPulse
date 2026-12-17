import type { FeedHttpAdapter, ImageGalleryItem, StudioResult } from './contracts';
import { sanitizeDeclarativeHttpUrl, sanitizeDeclarativeImageUrl } from './uiProtocol';

const DEFAULT_MAX_IMAGES = 8;
const MAX_ALLOWED_IMAGES = 12;
const ALLOWED_RASTER_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);
const DIRECT_RASTER_EXT_RE = /\.(?:png|jpe?g|webp|gif)(?:[?#].*)?$/i;
const NOISE_IMG_URL_RE =
  /(?:favicon|apple-touch-icon|sprite|pixel|tracking|spacer|1x1|blank\.gif|img\.shields\.io|badgen\.net|codecov\.io\/gh\/.*badge|github\.com\/.*\/workflows\/.*badge|gravatar\.com\/avatar|doubleclick|googlesyndication|ads\.|analytics)/i;
const ANTI_BOT_HTML_RE =
  /(?:cf-browser-verification|challenges\.cloudflare\.com|just a moment\.\.\.|verify you are human|captcha|px-captcha|datadome)/i;

function decodeHtmlText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTagAttrs(attrStr: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    out[m[1]!.toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').trim();
  }
  return out;
}

function pickBestFromSrcset(srcset: string): string {
  const candidates = srcset
    .split(',')
    .map((part) => {
      const tokens = part.trim().split(/\s+/);
      const url = tokens[0] ?? '';
      const desc = tokens[1] ?? '';
      const score = desc.endsWith('w')
        ? Number.parseFloat(desc) || 0
        : desc.endsWith('x')
          ? (Number.parseFloat(desc) || 1) * 800
          : 400;
      return { url, score };
    })
    .filter((c) => Boolean(c.url));
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.url ?? '';
}

function resolveHttpsImageUrl(rawSrc: string, baseUrl: string): string | undefined {
  const trimmed = rawSrc.trim();
  if (!trimmed || /^data:/i.test(trimmed) || /^javascript:/i.test(trimmed)) return undefined;
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol === 'http:') {
      resolved.protocol = 'https:';
    }
    if (resolved.protocol !== 'https:') return undefined;
    // Block remote SVG URLs to keep gallery strictly raster-safe
    if (/\.svg(?:[?#].*)?$/i.test(resolved.pathname)) return undefined;
    return sanitizeDeclarativeImageUrl(resolved.toString());
  } catch {
    return undefined;
  }
}

function isLikelyNoiseImage(url: string, alt: string, width?: number, height?: number): boolean {
  if (NOISE_IMG_URL_RE.test(url)) return true;
  if (width !== undefined && width > 0 && width < 72) return true;
  if (height !== undefined && height > 0 && height < 56) return true;
  if (/\b(?:icon|logo|badge|avatar|emoji|spinner|loading)\b/i.test(alt) && !width) return true;
  return false;
}

/**
 * Pure-TS zero-DOM HTML image extractor.
 * Prioritizes <figure><img>+<figcaption>, then substantive <img> tags, then og:image/twitter:image.
 */
export function extractImagesFromHtml(
  html: string,
  baseUrl: string,
  options?: { maxImages?: number; sourceLabel?: string },
): { pageTitle?: string; items: ImageGalleryItem[] } {
  const maxImages = Math.max(1, Math.min(MAX_ALLOWED_IMAGES, options?.maxImages ?? DEFAULT_MAX_IMAGES));
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? decodeHtmlText(titleMatch[1] ?? '').slice(0, 120) : undefined;
  let hostLabel = options?.sourceLabel;
  if (!hostLabel) {
    try {
      hostLabel = new URL(baseUrl).hostname.replace(/^www\./, '');
    } catch {
      hostLabel = '网页';
    }
  }

  const prioritized: Array<{ item: ImageGalleryItem; priority: number }> = [];
  const seen = new Set<string>();

  const pushCandidate = (
    rawSrc: string,
    alt: string,
    caption: string | undefined,
    priority: number,
    width?: number,
    height?: number,
  ) => {
    const url = resolveHttpsImageUrl(rawSrc, baseUrl);
    if (!url || seen.has(url)) return;
    if (priority < 3 && isLikelyNoiseImage(url, alt, width, height)) return;
    seen.add(url);
    prioritized.push({
      priority,
      item: {
        url,
        alt: (alt || caption || pageTitle || '网页插图').slice(0, 120),
        caption: caption ? caption.slice(0, 220) : undefined,
        sourceUrl: sanitizeDeclarativeHttpUrl(baseUrl),
        sourceLabel: hostLabel,
        width,
        height,
      },
    });
  };

  // 1. <figure> blocks (highest signal: papers, arXiv HTML, PMC, blogs)
  const figureRe = /<figure\b[^>]*>([\s\S]*?)<\/figure>/gi;
  let figMatch: RegExpExecArray | null;
  while ((figMatch = figureRe.exec(html)) !== null) {
    const body = figMatch[1] ?? '';
    const capMatch = body.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
    const caption = capMatch ? decodeHtmlText(capMatch[1] ?? '') : undefined;
    const imgMatch = body.match(/<img\b([^>]*)>/i);
    if (imgMatch) {
      const attrs = parseTagAttrs(imgMatch[1] ?? '');
      const rawSrc =
        attrs['data-src'] ||
        attrs['data-original'] ||
        attrs['data-lazy-src'] ||
        (attrs.srcset ? pickBestFromSrcset(attrs.srcset) : '') ||
        attrs.src ||
        '';
      const w = attrs.width ? Number.parseInt(attrs.width, 10) : undefined;
      const h = attrs.height ? Number.parseInt(attrs.height, 10) : undefined;
      pushCandidate(
        rawSrc,
        decodeHtmlText(attrs.alt ?? ''),
        caption || decodeHtmlText(attrs.title ?? '') || undefined,
        3,
        Number.isFinite(w) ? w : undefined,
        Number.isFinite(h) ? h : undefined,
      );
    }
  }

  // 2. General <img> tags
  const imgRe = /<img\b([^>]*)>/gi;
  let imgMatch: RegExpExecArray | null;
  while ((imgMatch = imgRe.exec(html)) !== null) {
    const attrs = parseTagAttrs(imgMatch[1] ?? '');
    const rawSrc =
      attrs['data-src'] ||
      attrs['data-original'] ||
      attrs['data-lazy-src'] ||
      (attrs.srcset ? pickBestFromSrcset(attrs.srcset) : '') ||
      attrs.src ||
      '';
    const w = attrs.width ? Number.parseInt(attrs.width, 10) : undefined;
    const h = attrs.height ? Number.parseInt(attrs.height, 10) : undefined;
    const alt = decodeHtmlText(attrs.alt ?? attrs.title ?? '');
    pushCandidate(
      rawSrc,
      alt,
      alt.length >= 12 ? alt : undefined,
      2,
      Number.isFinite(w) ? w : undefined,
      Number.isFinite(h) ? h : undefined,
    );
  }

  // 3. OpenGraph / Twitter Card hero images
  const metaRe = /<meta\b([^>]*)>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRe.exec(html)) !== null) {
    const attrs = parseTagAttrs(metaMatch[1] ?? '');
    const prop = (attrs.property || attrs.name || '').toLowerCase();
    if (prop === 'og:image' || prop === 'og:image:secure_url' || prop === 'twitter:image') {
      const content = attrs.content ?? '';
      pushCandidate(content, pageTitle || '页面主图', pageTitle, 1);
    }
  }

  prioritized.sort((a, b) => b.priority - a.priority);
  return {
    pageTitle,
    items: prioritized.slice(0, maxImages).map((p) => p.item),
  };
}

function normalizeImageTargetUrl(rawUrl: string): { fetchUrls: string[]; displayUrl: string } | null {
  const safe = sanitizeDeclarativeImageUrl(rawUrl);
  if (!safe) return null;
  try {
    const u = new URL(safe);
    const host = u.hostname.toLowerCase();
    // Reject localhost / private / raw IP literals at TS layer too
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
      host.startsWith('[')
    ) {
      return null;
    }

    // Rewrite arXiv abs/pdf URLs to arXiv HTML / ar5iv HTML to get actual paper figures
    const arxivMatch = safe.match(
      /^https:\/\/(?:arxiv\.org|export\.arxiv\.org)\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)(?:\.pdf)?/i,
    );
    if (arxivMatch) {
      const id = arxivMatch[1]!;
      return {
        fetchUrls: [
          `https://arxiv.org/html/${id}`,
          `https://ar5iv.labs.arxiv.org/html/${id}`,
        ],
        displayUrl: safe,
      };
    }

    return { fetchUrls: [safe], displayUrl: safe };
  } catch {
    return null;
  }
}

/**
 * Fetch and extract raster images from a public HTTPS webpage, arXiv paper, or direct image URL.
 */
export async function fetchWebImagesFromUrl(
  rawUrl: string,
  adapter: FeedHttpAdapter,
  options?: { maxImages?: number },
): Promise<StudioResult<{ sourceUrl: string; pageTitle?: string; items: ImageGalleryItem[] }>> {
  const normalized = normalizeImageTargetUrl(rawUrl);
  if (!normalized) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: '仅允许抓取合法公开的 https:// 网页或图片链接（拒绝私网/明文 HTTP）。',
    };
  }

  // Direct raster image URL: return as 1-item gallery without parsing as HTML
  if (DIRECT_RASTER_EXT_RE.test(normalized.displayUrl)) {
    let hostLabel = '图片';
    try {
      hostLabel = new URL(normalized.displayUrl).hostname.replace(/^www\./, '');
    } catch {
      // keep default
    }
    return {
      ok: true,
      value: {
        sourceUrl: normalized.displayUrl,
        items: [
          {
            url: normalized.displayUrl,
            alt: '直连图片',
            sourceUrl: normalized.displayUrl,
            sourceLabel: hostLabel,
          },
        ],
      },
    };
  }

  let lastErr = '网页请求失败';
  for (const candidateUrl of normalized.fetchUrls) {
    const res = await adapter.getText(candidateUrl, { timeoutMs: 12_000 });
    if (!res.ok) {
      lastErr = res.message;
      continue;
    }
    const { status, body, contentType } = res.value;
    if (status < 200 || status >= 300) {
      lastErr = `HTTP ${status}`;
      continue;
    }
    const lowerCt = (contentType || '').toLowerCase();
    if (lowerCt.startsWith('image/') && !lowerCt.includes('svg')) {
      return {
        ok: true,
        value: {
          sourceUrl: normalized.displayUrl,
          items: [
            {
              url: candidateUrl,
              alt: '网页直连图片',
              sourceUrl: normalized.displayUrl,
            },
          ],
        },
      };
    }
    if (ANTI_BOT_HTML_RE.test(body.slice(0, 6000))) {
      return {
        ok: false,
        code: 'NETWORK',
        message: '目标站点存在人机验证或防爬挑战页，遵循安全红线不予绕过。',
      };
    }
    const extracted = extractImagesFromHtml(body, candidateUrl, {
      maxImages: options?.maxImages,
    });
    if (extracted.items.length > 0) {
      return {
        ok: true,
        value: {
          sourceUrl: candidateUrl,
          pageTitle: extracted.pageTitle,
          items: extracted.items,
        },
      };
    }
    lastErr = '页面未提取到可用的公开配图';
  }

  return {
    ok: false,
    code: 'NOT_FOUND',
    message: `未能从目标页面提取可用图片：${lastErr}`,
  };
}

interface WikimediaPageInfo {
  title?: string;
  imageinfo?: Array<{
    url?: string;
    thumburl?: string;
    descriptionurl?: string;
    width?: number;
    height?: number;
    mime?: string;
    extmetadata?: {
      ImageDescription?: { value?: string };
      LicenseShortName?: { value?: string };
      Artist?: { value?: string };
    };
  }>;
}

/**
 * Search legal open-licensed scientific/technical raster images via Wikimedia Commons API (no key, CORS-safe).
 */
export async function searchOpenWebImages(
  rawQuery: string,
  adapter: FeedHttpAdapter,
  options?: { maxImages?: number },
): Promise<StudioResult<{ query: string; items: ImageGalleryItem[] }>> {
  const query = rawQuery.trim().slice(0, 120);
  if (!query) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: '请提供要搜索的图片关键词。',
    };
  }
  const maxImages = Math.max(1, Math.min(MAX_ALLOWED_IMAGES, options?.maxImages ?? 6));
  const fetchLimit = Math.min(20, maxImages * 2 + 4);
  const endpoint =
    `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
    `&gsrsearch=${encodeURIComponent(query)}` +
    `&gsrnamespace=6&gsrlimit=${fetchLimit}` +
    `&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=1200&format=json&origin=*`;

  const res = await adapter.getText(endpoint, { timeoutMs: 12_000 });
  if (!res.ok) {
    return { ok: false, code: 'NETWORK', message: `Wikimedia 搜图请求失败：${res.message}` };
  }
  if (res.value.status < 200 || res.value.status >= 300) {
    return {
      ok: false,
      code: 'NETWORK',
      message: `Wikimedia 搜图返回 HTTP ${res.value.status}`,
    };
  }

  let parsed: { query?: { pages?: Record<string, WikimediaPageInfo> } };
  try {
    parsed = JSON.parse(res.value.body) as { query?: { pages?: Record<string, WikimediaPageInfo> } };
  } catch {
    return { ok: false, code: 'INVALID_FEED', message: 'Wikimedia 响应 JSON 解析失败' };
  }

  const pages = Object.values(parsed.query?.pages ?? {});
  const items: ImageGalleryItem[] = [];
  const seen = new Set<string>();

  for (const page of pages) {
    if (items.length >= maxImages) break;
    const info = page.imageinfo?.[0];
    if (!info) continue;
    const mime = (info.mime ?? '').toLowerCase();
    if (!ALLOWED_RASTER_MIMES.has(mime)) continue;
    const rawUrl = info.thumburl || info.url || '';
    const safeUrl = sanitizeDeclarativeImageUrl(rawUrl);
    if (!safeUrl || seen.has(safeUrl)) continue;
    seen.add(safeUrl);

    const cleanTitle = (page.title ?? '')
      .replace(/^File:/i, '')
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/_/g, ' ')
      .trim();
    const desc = info.extmetadata?.ImageDescription?.value
      ? decodeHtmlText(info.extmetadata.ImageDescription.value)
      : '';
    const license = info.extmetadata?.LicenseShortName?.value
      ? decodeHtmlText(info.extmetadata.LicenseShortName.value)
      : 'Wikimedia Commons';

    items.push({
      url: safeUrl,
      alt: (cleanTitle || query).slice(0, 120),
      caption: (desc || cleanTitle || query).slice(0, 220),
      sourceUrl: sanitizeDeclarativeHttpUrl(info.descriptionurl),
      sourceLabel: `Wikimedia · ${license}`.slice(0, 64),
      width: info.width,
      height: info.height,
    });
  }

  if (items.length === 0) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `未在 Wikimedia Commons 找到匹配「${query}」的公开位图，建议换用英文学术关键词重试。`,
    };
  }

  return { ok: true, value: { query, items } };
}
