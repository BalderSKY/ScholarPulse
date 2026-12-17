import { proxiedAcademicUrl } from './nativeBridge';

export interface VerifiedPaperResult {
  verified: boolean;
  title: string;
  arxivId: string | null;
  year: string | null;
  citationCount: number | null;
  abstract: string | null;
  url: string;
  source: 'semantic_scholar' | 'arxiv' | 'none';
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'for', 'in', 'on', 'to', 'with', 'and', 'or', 'by', 'from', 'via', 'using', 'towards',
]);

export function tokenizeTitle(title: string): Set<string> {
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return new Set(words);
}

export function titleTokenSimilarity(a: string, b: string): number {
  const setA = tokenizeTitle(a);
  const setB = tokenizeTitle(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

function withTimeout(parentSignal?: AbortSignal, timeoutMs = 8000): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', onAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onAbort);
    },
  };
}

export async function fetchArxivMetadataById(
  arxivId: string,
  options?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<VerifiedPaperResult | null> {
  const cleanId = arxivId.replace(/^arXiv:/i, '').trim();
  if (!/^[0-9]{4}\.[0-9]{4,5}(v[0-9]+)?$/.test(cleanId)) return null;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const { signal, cleanup } = withTimeout(options?.signal, 8000);
  try {
    const url = proxiedAcademicUrl(
      `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(cleanId)}`,
    );
    const res = await fetchImpl(url, { signal });
    if (!res.ok) return null;
    const xml = await res.text();
    const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1];
    if (!entry) return null;
    const title = entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim();
    if (!title || /^Error$/i.test(title)) return null;
    const summary = entry.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1]?.replace(/\s+/g, ' ').trim() ?? null;
    const published = entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1]?.trim() ?? '';
    return {
      verified: true,
      title,
      arxivId: cleanId.replace(/v\d+$/, ''),
      year: published ? published.slice(0, 4) : null,
      citationCount: null,
      abstract: summary,
      url: `https://arxiv.org/abs/${cleanId}`,
      source: 'arxiv',
    };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

export async function searchSemanticScholar(
  query: string,
  expectedTitle: string,
  options?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<VerifiedPaperResult | null> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const { signal, cleanup } = withTimeout(options?.signal, 7500);
  try {
    const target = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}&fields=title,year,citationCount,externalIds,url,abstract&limit=3`;
    const res = await fetchImpl(proxiedAcademicUrl(target), { signal });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: Array<{
        title?: string;
        year?: number;
        citationCount?: number;
        externalIds?: { ArXiv?: string };
        url?: string;
        abstract?: string;
      }>;
    };
    const candidates = json.data ?? [];
    let best: { item: (typeof candidates)[number]; score: number } | null = null;
    for (const item of candidates) {
      if (!item.title) continue;
      const sim = Math.max(
        titleTokenSimilarity(expectedTitle, item.title),
        titleTokenSimilarity(query, item.title),
      );
      if (!best || sim > best.score) {
        best = { item, score: sim };
      }
    }
    if (!best || best.score < 0.45) return null;

    const arxivId = best.item.externalIds?.ArXiv?.trim() || null;
    return {
      verified: true,
      title: best.item.title!,
      arxivId,
      year: best.item.year ? String(best.item.year) : null,
      citationCount: typeof best.item.citationCount === 'number' ? best.item.citationCount : null,
      abstract: best.item.abstract ?? null,
      url: arxivId ? `https://arxiv.org/abs/${arxivId}` : best.item.url || `https://arxiv.org/search/?query=${encodeURIComponent(best.item.title!)}&searchtype=all`,
      source: 'semantic_scholar',
    };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

export async function searchArxivByTitle(
  query: string,
  expectedTitle: string,
  options?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<VerifiedPaperResult | null> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const { signal, cleanup } = withTimeout(options?.signal, 8000);
  try {
    const cleanQuery = query.replace(/["']/g, ' ').trim();
    const target = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(cleanQuery)}&max_results=3`;
    const res = await fetchImpl(proxiedAcademicUrl(target), { signal });
    if (!res.ok) return null;
    const xml = await res.text();
    const entries = Array.from(xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)).map((m) => m[1]);

    let best: {
      title: string;
      arxivId: string;
      year: string | null;
      summary: string | null;
      score: number;
    } | null = null;

    for (const entry of entries) {
      const title = entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim();
      const idUrl = entry.match(/<id>([\s\S]*?)<\/id>/i)?.[1]?.trim() ?? '';
      const idMatch = idUrl.match(/([0-9]{4}\.[0-9]{4,5})/);
      if (!title || !idMatch) continue;
      const score = Math.max(
        titleTokenSimilarity(expectedTitle, title),
        titleTokenSimilarity(query, title),
      );
      if (!best || score > best.score) {
        const published = entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1]?.trim() ?? '';
        const summary = entry.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1]?.replace(/\s+/g, ' ').trim() ?? null;
        best = {
          title,
          arxivId: idMatch[1],
          year: published ? published.slice(0, 4) : null,
          summary,
          score,
        };
      }
    }

    if (!best || best.score < 0.45) return null;
    return {
      verified: true,
      title: best.title,
      arxivId: best.arxivId,
      year: best.year,
      citationCount: null,
      abstract: best.summary,
      url: `https://arxiv.org/abs/${best.arxivId}`,
      source: 'arxiv',
    };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

export async function verifyPaperReference(params: {
  title: string;
  searchQuery?: string;
  arxivId?: string | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<VerifiedPaperResult> {
  const { title, searchQuery, arxivId, signal, fetchImpl } = params;
  const query = (searchQuery || title).trim();

  if (arxivId) {
    const byId = await fetchArxivMetadataById(arxivId, { signal, fetchImpl });
    // WHY: Guard against LLM-grafted hallucinated arXiv IDs by verifying title similarity
    // whenever a non-ID title was supplied alongside the arXiv ID.
    if (byId) {
      const titleIsJustId = title.trim().toLowerCase().replace(/^arxiv:/i, '') === arxivId.toLowerCase();
      if (titleIsJustId || titleTokenSimilarity(title, byId.title) >= 0.45) {
        return byId;
      }
    }
  }

  const s2 = await searchSemanticScholar(query, title, { signal, fetchImpl });
  if (s2) return s2;

  const arxiv = await searchArxivByTitle(query, title, { signal, fetchImpl });
  if (arxiv) return arxiv;

  return {
    verified: false,
    title,
    arxivId: null,
    year: null,
    citationCount: null,
    abstract: null,
    url: `https://arxiv.org/search/?query=${encodeURIComponent(query)}&searchtype=all`,
    source: 'none',
  };
}
