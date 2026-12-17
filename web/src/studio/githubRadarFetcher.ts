import type { PaperItem, RepoCategory, RepoIntelCard } from '../types/paper';
import type {
  FeedHttpAdapter,
  IntelSourceRecord,
  SourceFetchResult,
  StudioResult,
} from './contracts';
import { getLocalIsoDate, isValidIsoDate } from './dateUtils';

const ARXIV_URL_RE =
  /https?:\/\/arxiv\.org\/(?:abs|pdf|html)\/([0-9]{4}\.[0-9]{4,5}(?:v[0-9]+)?)(?:\.pdf)?/i;
const ARXIV_ID_TEXT_RE = /\barXiv[:\s]+([0-9]{4}\.[0-9]{4,5}(?:v[0-9]+)?)\b/i;
const PAPER_PDF_RE = /https?:\/\/[^\s)"'<>]+\.pdf(?:\?[^\s)"'<>]*)?/i;
const DOI_URL_RE = /https?:\/\/(?:dx\.)?doi\.org\/10\.\d{4,9}\/[^\s)"'<>]+/i;

export const REPO_CATEGORY_META: Record<
  RepoCategory,
  { label: string; shortLabel: string; tone: string }
> = {
  math_formal: {
    label: '数学 / 形式化证明',
    shortLabel: '数学/Lean',
    tone: 'border-violet-500/50 bg-violet-500/15 text-violet-300',
  },
  paper_code: {
    label: '学术论文与复现',
    shortLabel: '论文复现',
    tone: 'border-cyan-500/50 bg-cyan-500/15 text-cyan-300',
  },
  ai_system: {
    label: 'AI / 推理与模型',
    shortLabel: 'AI 系统',
    tone: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300',
  },
  science: {
    label: '计算科学 / 物理生信',
    shortLabel: '科学计算',
    tone: 'border-teal-500/50 bg-teal-500/15 text-teal-300',
  },
  devtools: {
    label: '开源工具与基础设施',
    shortLabel: '开发工具',
    tone: 'border-amber-500/50 bg-amber-500/15 text-amber-300',
  },
  general: {
    label: 'GitHub 热门项目',
    shortLabel: '开源项目',
    tone: 'border-slate-500/40 bg-slate-500/15 text-slate-300',
  },
};

function decodeHtmlEntities(raw: string): string {
  if (!raw) return '';
  return raw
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
    .replace(/&amp;/g, '&');
}

function stripTags(raw: string): string {
  // WHY: Strip HTML tags before decoding entities so "&lt;expr&gt;" in repo descriptions survives intact.
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function parseIntLoose(raw: string | number | null | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
  const cleaned = String(raw ?? '').replace(/[^0-9]/g, '');
  const n = parseInt(cleaned, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function slugifyGitHubRepoId(fullName: string): string {
  const clean = fullName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 68);
  return `gh-${clean || 'repo'}`;
}

export interface RepoExtractInput {
  fullName: string;
  description?: string | null;
  language?: string | null;
  license?: string | null;
  stars?: number;
  forks?: number;
  starsDelta?: number | null;
  deltaWindow?: 'daily' | 'weekly' | 'monthly' | null;
  homepage?: string | null;
  topics?: string[];
  readmeSnippet?: string | null;
}

export function extractRepoIntelCard(input: RepoExtractInput): RepoIntelCard {
  const fullName = input.fullName.trim();
  const desc = (input.description ?? '').trim();
  const homepage = (input.homepage ?? '').trim() || null;
  const language = (input.language ?? '').trim() || null;
  const license = (input.license ?? '').trim() || null;
  const topics = Array.from(
    new Set((input.topics ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)),
  ).slice(0, 12);
  const blob = `${fullName} ${desc} ${homepage ?? ''} ${topics.join(' ')} ${input.readmeSnippet ?? ''}`;
  const lower = blob.toLowerCase();

  let arxivUrl: string | null = null;
  const arxivUrlMatch = blob.match(ARXIV_URL_RE);
  if (arxivUrlMatch?.[1]) {
    arxivUrl = `https://arxiv.org/abs/${arxivUrlMatch[1]}`;
  } else {
    const arxivIdMatch = blob.match(ARXIV_ID_TEXT_RE);
    if (arxivIdMatch?.[1]) {
      arxivUrl = `https://arxiv.org/abs/${arxivIdMatch[1]}`;
    }
  }

  let paperUrl: string | null = arxivUrl;
  if (!paperUrl) {
    const doiMatch = blob.match(DOI_URL_RE);
    if (doiMatch?.[0]) paperUrl = doiMatch[0];
  }
  if (!paperUrl) {
    const pdfMatch = blob.match(PAPER_PDF_RE);
    if (pdfMatch?.[0]) paperUrl = pdfMatch[0];
  }

  const hasLeanBlueprint =
    /\b(lean4|lean-4|mathlib|leanblueprint|blueprint)\b/i.test(blob) &&
    (/\b(math|theorem|proof|formal|prime|conjecture|algebra|topology|number theory|blueprint)\b/i.test(blob) ||
      language?.toLowerCase() === 'lean');

  let category: RepoCategory = 'general';
  if (
    language?.toLowerCase() === 'lean' ||
    language?.toLowerCase() === 'coq' ||
    language?.toLowerCase() === 'agda' ||
    language?.toLowerCase() === 'isabelle' ||
    language?.toLowerCase() === 'tex' ||
    /\b(lean4|lean 4|mathlib|formaliz|theorem prov|coq|isabelle|agda|formal math|prime number|riemann|algebraic geometry|number theory|latex paper|mathematics paper)\b/i.test(
      lower,
    )
  ) {
    category = 'math_formal';
  } else if (
    arxivUrl ||
    paperUrl ||
    /\b(official implementation|paper code|papers with code|neurips|icml|iclr|cvpr|acl|emnlp|aaai|arxiv|benchmark paper)\b/i.test(
      lower,
    )
  ) {
    category = 'paper_code';
  } else if (
    /\b(llm|agent|vlm|transformer|diffusion|inference|vllm|cuda|triton|quantization|rag|mcp|multimodal|deep learning|machine learning|rlhf|rlvr)\b/i.test(
      lower,
    )
  ) {
    category = 'ai_system';
  } else if (
    /\b(physics|quantum|biology|genomics|protein|bioinformatics|chemistry|molecular|climate|neuroscience|scientific computing|cfd)\b/i.test(
      lower,
    )
  ) {
    category = 'science';
  } else if (
    /\b(cli|editor|compiler|runtime|database|framework|sdk|browser|terminal|mcp-server|devtools|kubernetes|rust)\b/i.test(
      lower,
    )
  ) {
    category = 'devtools';
  }

  return {
    full_name: fullName,
    language,
    license,
    stars: Math.max(0, Math.round(input.stars ?? 0)),
    forks: Math.max(0, Math.round(input.forks ?? 0)),
    stars_delta:
      typeof input.starsDelta === 'number' && Number.isFinite(input.starsDelta)
        ? Math.max(0, Math.round(input.starsDelta))
        : null,
    delta_window: input.deltaWindow ?? null,
    category,
    homepage,
    arxiv_url: arxivUrl,
    paper_url: paperUrl,
    has_lean_blueprint: hasLeanBlueprint,
    topics,
  };
}

export interface ParsedTrendingRepo {
  fullName: string;
  description: string;
  language: string | null;
  stars: number;
  forks: number;
  starsDelta: number | null;
}

/**
 * Pure zero-DOM parser for `https://github.com/trending` HTML pages.
 * Works identically in Node 24, browsers, and Android WebView proxy.
 */
export function parseGitHubTrendingHtml(
  html: string,
  maxResults = 25,
): StudioResult<ParsedTrendingRepo[], 'INVALID_FEED'> {
  if (!html || !html.includes('Box-row')) {
    return { ok: false, code: 'INVALID_FEED', message: 'GitHub Trending 页面未包含仓库榜单结构' };
  }
  const boundedHtml = html.length > 2_000_000 ? html.slice(0, 2_000_000) : html;
  const rawChunks = boundedHtml.split(/<article\b/i).slice(1);
  const repos: ParsedTrendingRepo[] = [];

  for (const rawChunk of rawChunks) {
    if (repos.length >= maxResults) break;
    const endIdx = rawChunk.search(/<\/article>/i);
    if (endIdx === -1) continue;
    const block = rawChunk.slice(0, Math.min(endIdx, 32_768));
    if (!block.includes('Box-row')) continue;

    const h2Match = block.match(/<h2\b[^>]*>[\s\S]*?<a\b[^>]*href="\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)"[^>]*>/i);
    if (!h2Match?.[1]) continue;
    const fullName = h2Match[1].trim();

    const pMatch = block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    const description = pMatch?.[1] ? stripTags(pMatch[1]) : '';

    const langMatch = block.match(/itemprop="programmingLanguage"[^>]*>([\s\S]*?)<\/span>/i);
    const language = langMatch?.[1] ? stripTags(langMatch[1]) || null : null;

    const starMatch = block.match(/href="\/[^"]+\/stargazers"[^>]*>([\s\S]*?)<\/a>/i);
    const stars = starMatch?.[1] ? parseIntLoose(stripTags(starMatch[1])) : 0;

    const forkMatch = block.match(/href="\/[^"]+\/forks"[^>]*>([\s\S]*?)<\/a>/i);
    const forks = forkMatch?.[1] ? parseIntLoose(stripTags(forkMatch[1])) : 0;

    const deltaMatch = block.match(/([0-9][0-9,]*)\s+stars?\s+(?:today|this week|this month)/i);
    const starsDelta = deltaMatch?.[1] ? parseIntLoose(deltaMatch[1]) : null;

    repos.push({
      fullName,
      description,
      language,
      stars,
      forks,
      starsDelta,
    });
  }

  if (repos.length === 0) {
    return { ok: false, code: 'INVALID_FEED', message: '未能从 GitHub Trending 页面解析出仓库条目' };
  }
  return { ok: true, value: repos };
}

export interface ParsedOssInsightRepo {
  fullName: string;
  description: string;
  language: string | null;
  stars: number;
  forks: number;
  starsDelta: number | null;
}

/**
 * Pure parser for OSS Insight public Trending Repos API (`https://api.ossinsight.io/v1/trends/repos`).
 */
export function parseOssInsightTrendsJson(
  jsonText: string,
  maxResults = 25,
): StudioResult<ParsedOssInsightRepo[], 'INVALID_FEED'> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, code: 'INVALID_FEED', message: 'OSS Insight 返回非合法 JSON' };
  }

  const root = parsed as { data?: { rows?: Array<Record<string, unknown>> } };
  const rows = Array.isArray(root?.data?.rows) ? root.data.rows : [];
  if (rows.length === 0) {
    return { ok: false, code: 'INVALID_FEED', message: 'OSS Insight 趋势榜单为空' };
  }

  const repos: ParsedOssInsightRepo[] = [];
  for (const row of rows) {
    if (repos.length >= maxResults) break;
    const fullName = String(row.repo_name ?? '').trim();
    if (!fullName || !fullName.includes('/')) continue;
    const description = String(row.description ?? '').trim();
    const language = String(row.primary_language ?? '').trim() || null;
    const stars = parseIntLoose(row.stars as string | number | undefined);
    const forks = parseIntLoose(row.forks as string | number | undefined);
    const starsDelta = row.stars != null ? parseIntLoose(row.stars as string | number) : null;
    repos.push({
      fullName,
      description,
      language,
      stars,
      forks,
      starsDelta,
    });
  }

  return { ok: true, value: repos };
}

function buildGitHubRadarPaperItem(params: {
  repoCard: RepoIntelCard;
  description: string;
  sourceLabel: string;
  sourceTag: string;
  authorityScore: number;
  date: string;
  publishedAt: string | null;
}): PaperItem {
  const { repoCard, description, sourceLabel, sourceTag, authorityScore, date, publishedAt } = params;
  const fullName = repoCard.full_name;
  const owner = fullName.split('/')[0] || 'GitHub';
  const htmlUrl = `https://github.com/${fullName}`;
  const id = slugifyGitHubRepoId(fullName);
  const catMeta = REPO_CATEGORY_META[repoCard.category];
  const deltaText =
    repoCard.stars_delta && repoCard.stars_delta > 0
      ? ` (+${repoCard.stars_delta} ${
          repoCard.delta_window === 'daily'
            ? '今日'
            : repoCard.delta_window === 'weekly'
              ? '本周'
              : '近期'
        })`
      : '';
  const summaryClean = description || `${fullName} — GitHub 热门开源仓库`;
  const oneLiner =
    `[${catMeta.shortLabel}${repoCard.language ? ` · ${repoCard.language}` : ''}] ${summaryClean}`.slice(0, 118);

  const popularity = Math.min(10, Math.round((Math.log10(Math.max(1, repoCard.stars) + 10) * 2.1 + (repoCard.stars_delta ? Math.min(2.5, Math.log10(repoCard.stars_delta + 1)) : 0)) * 10) / 10);
  const resonance = repoCard.arxiv_url || repoCard.has_lean_blueprint ? 8.6 : repoCard.stars_delta ? 7.8 : 6.2;
  const total = Math.min(
    10,
    Math.round((popularity * 0.34 + resonance * 0.24 + authorityScore * 0.2 + 8.2 * 0.22) * 10) / 10,
  );

  const tags = Array.from(
    new Set([
      catMeta.shortLabel,
      ...(repoCard.language ? [repoCard.language] : []),
      ...(repoCard.has_lean_blueprint ? ['Lean4 Blueprint'] : []),
      ...(repoCard.arxiv_url ? ['arXiv'] : []),
      ...(repoCard.topics ?? []).slice(0, 3),
    ]),
  ).slice(0, 6);

  return {
    id,
    date,
    discipline: 'github-radar',
    item_type: 'repo',
    sources: ['github', sourceTag],
    source_label: sourceLabel,
    repo_card: repoCard,
    score_breakdown: {
      total,
      resonance,
      popularity,
      topic_match: 7.2,
      freshness: 9.0,
      authority: authorityScore,
      llm_score: null,
      why_recommended: `${sourceLabel} · ★ ${repoCard.stars.toLocaleString()}${deltaText}`,
    },
    title_en: `${fullName}: ${summaryClean}`.slice(0, 180),
    title_zh: `${fullName} — ${summaryClean}`.slice(0, 180),
    authors: [owner],
    published_at: publishedAt,
    metrics: {
      upvotes: repoCard.stars_delta ?? 0,
      github_stars: repoCard.stars,
      relevance_score: total,
      source_count: 1,
    },
    links: {
      hf_url: null,
      arxiv_url: repoCard.arxiv_url ?? null,
      pdf_url: repoCard.paper_url && repoCard.paper_url.endsWith('.pdf') ? repoCard.paper_url : null,
      github_repo: htmlUrl,
      project_page: repoCard.homepage ?? htmlUrl,
      primary_url: htmlUrl,
      discussion_url: null,
    },
    tags: tags.length > 0 ? tags : ['GitHub'],
    hf_ai_summary: summaryClean,
    study_card: {
      one_liner_zh: oneLiner,
      pain_point: summaryClean,
      core_method: [
        `仓库：${fullName}（${repoCard.language ?? '多语言'} · ★ ${repoCard.stars.toLocaleString()}${deltaText}）`,
        ...(repoCard.has_lean_blueprint ? ['包含 Lean 4 / Mathlib 形式化证明或 Blueprint 结构'] : []),
        ...(repoCard.arxiv_url ? [`关联论文：${repoCard.arxiv_url}`] : []),
      ],
      key_results: `GitHub ★ ${repoCard.stars.toLocaleString()} · Forks ${repoCard.forks.toLocaleString()}${deltaText}`,
      limitations: '点开阅读页会自动拉取仓库最新 README.md，支持公式与架构图双语精读。',
      why_read: `${catMeta.label} · 来源：${sourceLabel}`,
    },
    content_source: 'github_readme',
    content_path: `content/${id}.md`,
    enrichment_source: 'fallback',
  };
}

/**
 * Rewrite relative Markdown image & file URLs inside a GitHub README to raw.githubusercontent.com
 * so embedded figures and diagrams render cleanly in the mobile reader.
 */
export function rewriteGithubRelativeMarkdownUrls(
  markdown: string,
  fullName: string,
  branch = 'HEAD',
): string {
  const rawBase = `https://raw.githubusercontent.com/${fullName}/${branch}/`;
  const blobBase = `https://github.com/${fullName}/blob/${branch}/`;

  // Protect fenced code blocks & inline code spans so Lean 4 / code syntax is never corrupted
  const protectedTokens: string[] = [];
  const masked = markdown
    .replace(/```[\s\S]*?```/g, (m) => {
      const idx = protectedTokens.push(m) - 1;
      return `@@GH_CODE_${idx}@@`;
    })
    .replace(/`[^`\n]+`/g, (m) => {
      const idx = protectedTokens.push(m) - 1;
      return `@@GH_CODE_${idx}@@`;
    });

  // Rewrite Markdown images ![alt](relative/path.png)
  let out = masked.replace(
    /!\[([^\]]*)\]\((?!https?:\/\/|data:|#|mailto:)([^)\s]+)(\s+"[^"]*")?\)/gi,
    (_m, alt: string, rel: string, title?: string) => {
      const cleanRel = rel.replace(/^\.?\//, '');
      return `![${alt}](${rawBase}${cleanRel}${title ?? ''})`;
    },
  );

  // Rewrite HTML <img src="relative/path.png">
  out = out.replace(
    /(<img\b[^>]*?\bsrc=["'])(?!https?:\/\/|data:)([^"']+)(["'])/gi,
    (_m, pre: string, rel: string, post: string) => {
      const cleanRel = rel.replace(/^\.?\//, '');
      return `${pre}${rawBase}${cleanRel}${post}`;
    },
  );

  // Rewrite relative markdown links [text](docs/paper.pdf)
  out = out.replace(
    /(?<!!)\[([^\]]+)\]\((?!https?:\/\/|#|mailto:|tel:)([^)\s]+)(\s+"[^"]*")?\)/gi,
    (_m, text: string, rel: string, title?: string) => {
      const cleanRel = rel.replace(/^\.?\//, '');
      return `[${text}](${blobBase}${cleanRel}${title ?? ''})`;
    },
  );

  return out.replace(/@@GH_CODE_(\d+)@@/g, (_m, idx: string) => protectedTokens[Number(idx)] ?? '');
}

/**
 * Fetch the full README.md of a GitHub repository directly from raw.githubusercontent.com
 * (falls back HEAD -> main -> master, and tries README.md / readme.md).
 */
export async function fetchGitHubRepoReadme(
  fullName: string,
  httpAdapter: FeedHttpAdapter,
  opts?: { signal?: AbortSignal },
): Promise<StudioResult<{ markdown: string; branch: string; rawUrl: string }>> {
  const cleanName = fullName.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleanName)) {
    return { ok: false, code: 'VALIDATION_ERROR', message: `无效的 GitHub 仓库名：${fullName}` };
  }

  const candidates = [
    { branch: 'HEAD', file: 'README.md' },
    { branch: 'main', file: 'README.md' },
    { branch: 'master', file: 'README.md' },
    { branch: 'HEAD', file: 'readme.md' },
  ];

  let lastErr: StudioResult<never> = {
    ok: false,
    code: 'NOT_FOUND',
    message: `未找到 ${cleanName} 的 README.md`,
  };

  for (const c of candidates) {
    const rawUrl = `https://raw.githubusercontent.com/${cleanName}/${c.branch}/${c.file}`;
    const res = await httpAdapter.getText(rawUrl, { signal: opts?.signal, timeoutMs: 12000 });
    if (res.ok && res.value.body.trim().length > 20) {
      const rewritten = rewriteGithubRelativeMarkdownUrls(res.value.body, cleanName, c.branch);
      return {
        ok: true,
        value: {
          markdown: rewritten,
          branch: c.branch,
          rawUrl,
        },
      };
    }
    if (!res.ok) {
      lastErr = res;
    }
  }

  return lastErr;
}

/**
 * Unified fetcher for GitHub Radar sources (`github_trending`, `ossinsight_trends`, and enhanced `github_query`).
 */
export async function fetchGitHubRadarSource(
  source: IntelSourceRecord,
  httpAdapter: FeedHttpAdapter,
  opts?: { signal?: AbortSignal; limit?: number; date?: string; githubToken?: string },
): Promise<StudioResult<SourceFetchResult>> {
  const fetchedAt = Date.now();
  const date = opts?.date && isValidIsoDate(opts.date) ? opts.date : getLocalIsoDate(fetchedAt);
  const cfg = source.config;

  if (cfg.kind === 'github_trending') {
    const maxResults = Math.min(opts?.limit ?? cfg.maxResults, 30);
    const langPath = cfg.language.trim() ? `/${encodeURIComponent(cfg.language.trim().toLowerCase())}` : '';
    const url = `https://github.com/trending${langPath}?since=${cfg.since}`;
    const res = await httpAdapter.getText(url, { signal: opts?.signal, timeoutMs: 15000 });
    if (!res.ok) return res;

    const parsed = parseGitHubTrendingHtml(res.value.body, maxResults);
    if (!parsed.ok) return parsed;

    const items = parsed.value.map((repo) => {
      const repoCard = extractRepoIntelCard({
        fullName: repo.fullName,
        description: repo.description,
        language: repo.language,
        stars: repo.stars,
        forks: repo.forks,
        starsDelta: repo.starsDelta,
        deltaWindow: cfg.since,
      });
      return buildGitHubRadarPaperItem({
        repoCard,
        description: repo.description,
        sourceLabel: source.name,
        sourceTag: `gh-trending-${cfg.since}`,
        authorityScore: source.authorityScore,
        date,
        publishedAt: new Date(fetchedAt).toISOString(),
      });
    });

    return { ok: true, value: { sourceId: source.id, sourceLabel: source.name, fetchedAt, items } };
  }

  if (cfg.kind === 'ossinsight_trends') {
    const maxResults = Math.min(opts?.limit ?? cfg.maxResults, 30);
    const langParam = cfg.language.trim() || 'All';
    const deltaWindow =
      cfg.period === 'past_24_hours' ? 'daily' : cfg.period === 'past_7_days' ? 'weekly' : 'monthly';
    const days = cfg.period === 'past_24_hours' ? 7 : cfg.period === 'past_7_days' ? 14 : 30;
    const sinceDate = getLocalIsoDate(fetchedAt - days * 86400 * 1000);
    const langClause =
      langParam && langParam.toLowerCase() !== 'all' ? ` language:${langParam}` : '';
    // WHY: OSS Insight shut down its public API (HTTP 410) on Dec 4, 2026; query GitHub's official
    // newly-created high-velocity repositories API directly so rising-star feeds work reliably.
    const risingQuery = `created:>=${sinceDate}${langClause} stars:>=15`;
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
    if (opts?.githubToken?.trim()) {
      headers.Authorization = `Bearer ${opts.githubToken.trim()}`;
    }
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(risingQuery)}&sort=stars&order=desc&per_page=${maxResults}`;
    const res = await httpAdapter.getText(url, { signal: opts?.signal, timeoutMs: 15000, headers });
    if (!res.ok) return res;

    let json: { items?: Array<Record<string, unknown>> };
    try {
      json = JSON.parse(res.value.body) as { items?: Array<Record<string, unknown>> };
    } catch {
      return { ok: false, code: 'INVALID_FEED', message: 'GitHub 新星飙升榜返回非合法 JSON' };
    }

    const items = (json.items ?? []).slice(0, maxResults).map((repo) => {
      const fullName = String(repo.full_name ?? '').trim();
      const desc = String(repo.description ?? '').trim();
      const stars = parseIntLoose(repo.stargazers_count as number | undefined);
      const forks = parseIntLoose(repo.forks_count as number | undefined);
      const language = String(repo.language ?? '').trim() || null;
      const licenseObj = repo.license as { spdx_id?: string; name?: string } | null | undefined;
      const license =
        licenseObj?.spdx_id && licenseObj.spdx_id !== 'NOASSERTION'
          ? licenseObj.spdx_id
          : licenseObj?.name ?? null;
      const homepage = String(repo.homepage ?? '').trim() || null;
      const topics = Array.isArray(repo.topics)
        ? repo.topics.map((t) => String(t)).filter(Boolean)
        : [];
      const repoCard = extractRepoIntelCard({
        fullName,
        description: desc,
        language,
        license,
        stars,
        forks,
        starsDelta: stars,
        deltaWindow,
        homepage,
        topics,
      });
      return buildGitHubRadarPaperItem({
        repoCard,
        description: desc,
        sourceLabel: source.name,
        sourceTag: 'gh-rising',
        authorityScore: source.authorityScore,
        date,
        publishedAt: new Date(fetchedAt).toISOString(),
      });
    });

    return { ok: true, value: { sourceId: source.id, sourceLabel: source.name, fetchedAt, items } };
  }

  if (cfg.kind === 'github_query') {
    const maxResults = Math.min(opts?.limit ?? cfg.maxResults, 25);
    const queries = cfg.queries.slice(0, 3);
    const perQuery = Math.max(5, Math.ceil(maxResults / Math.max(1, queries.length)));
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
    };
    if (opts?.githubToken?.trim()) {
      headers.Authorization = `Bearer ${opts.githubToken.trim()}`;
    }

    const dedup = new Map<string, PaperItem>();
    let lastError: StudioResult<never> | null = null;

    for (const rawQuery of queries) {
      const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(rawQuery)}&sort=stars&order=desc&per_page=${perQuery}`;
      const res = await httpAdapter.getText(url, { signal: opts?.signal, timeoutMs: 15000, headers });
      if (!res.ok) {
        lastError = res;
        continue;
      }
      let json: { items?: Array<Record<string, unknown>> };
      try {
        json = JSON.parse(res.value.body) as { items?: Array<Record<string, unknown>> };
      } catch {
        lastError = { ok: false, code: 'INVALID_FEED', message: 'GitHub API 返回非合法 JSON' };
        continue;
      }

      for (const repo of json.items ?? []) {
        const fullName = String(repo.full_name ?? '').trim();
        if (!fullName) continue;
        const id = slugifyGitHubRepoId(fullName);
        if (dedup.has(id)) continue;

        const desc = String(repo.description ?? '').trim();
        const stars = parseIntLoose(repo.stargazers_count as number | undefined);
        const forks = parseIntLoose(repo.forks_count as number | undefined);
        const language = String(repo.language ?? '').trim() || null;
        const licenseObj = repo.license as { spdx_id?: string; name?: string } | null | undefined;
        const license =
          licenseObj?.spdx_id && licenseObj.spdx_id !== 'NOASSERTION'
            ? licenseObj.spdx_id
            : licenseObj?.name ?? null;
        const homepage = String(repo.homepage ?? '').trim() || null;
        const pushedRaw = String(repo.pushed_at ?? repo.updated_at ?? '').trim();
        const pushedTs = Date.parse(pushedRaw);
        const publishedAt = Number.isFinite(pushedTs)
          ? new Date(pushedTs).toISOString().replace(/\.\d{3}Z$/, 'Z')
          : null;
        const topics = Array.isArray(repo.topics)
          ? repo.topics.map((t) => String(t)).filter(Boolean)
          : [];

        const repoCard = extractRepoIntelCard({
          fullName,
          description: desc,
          language,
          license,
          stars,
          forks,
          homepage,
          topics,
        });

        // WHY: Star-sorted GitHub search returns classic repos whose last push may be years old.
        // Bucket them under today's fetch date so the daily mission ribbon stays coherent, while
        // preserving the repo's exact push timestamp in `published_at`.
        const item = buildGitHubRadarPaperItem({
          repoCard,
          description: desc,
          sourceLabel: source.name,
          sourceTag: 'github-search',
          authorityScore: source.authorityScore,
          date,
          publishedAt,
        });
        dedup.set(id, item);
        if (dedup.size >= maxResults) break;
      }
      if (dedup.size >= maxResults) break;
    }

    if (dedup.size === 0 && lastError) {
      return lastError;
    }

    return {
      ok: true,
      value: {
        sourceId: source.id,
        sourceLabel: source.name,
        fetchedAt,
        items: Array.from(dedup.values()),
      },
    };
  }

  return {
    ok: false,
    code: 'VALIDATION_ERROR',
    message: `不支持的 GitHub 雷达源类型：${source.kind}`,
  };
}
