import type { RankingWeights } from '../types/paper';
import { DEFAULT_RANKING_WEIGHTS, normalizeWeights } from '../lib/ranking';
import type {
  IntelSourceRecord,
  SourceUpsertInput,
  StudioImportBundle,
  StudioProfileSnapshot,
  StudioResult,
  TopicUpsertInput,
} from './contracts';

function yamlStr(val: string): string {
  return JSON.stringify(val);
}

function yamlNum(val: number): string {
  return Number.isFinite(val) ? String(Math.round(val * 100) / 100) : '0';
}

/**
 * Serializes a StudioProfileSnapshot + 5-factor weights into a valid YAML 1.2 document
 * 100% compatible with `apps/hf-paper-pulse/pipeline/sources.yaml` and `pipeline/ranker.py`.
 */
export function serializeProfileToSourcesYaml(
  profile: StudioProfileSnapshot,
  weights?: Partial<RankingWeights> | null,
): string {
  const w = normalizeWeights(weights ?? DEFAULT_RANKING_WEIGHTS);
  const sources = profile.sources.filter((s) => s.deletedAt === null);
  const hf = sources.find((s) => s.kind === 'hf_daily');
  const arxiv = sources.find((s) => s.kind === 'arxiv_category');
  const gh = sources.find((s) => s.kind === 'github_query');
  const hn = sources.find((s) => s.kind === 'hacker_news');
  const rssList = sources.filter(
    (s): s is IntelSourceRecord & { config: Extract<IntelSourceRecord['config'], { kind: 'rss_feed' }> } =>
      s.config.kind === 'rss_feed' && s.enabled,
  );
  const boostTopics = profile.topics.filter((t) => t.polarity === 'boost' && t.deletedAt === null);
  const muteTopics = profile.topics.filter((t) => t.polarity === 'mute' && t.deletedAt === null);

  const lines: string[] = [
    '# Exported by HF PaperPulse Research Studio (compatible with pipeline/sources.yaml)',
    '',
    'sources:',
  ];

  // hf_daily
  const hfLimit = hf?.config.kind === 'hf_daily' ? hf.config.limit : 60;
  lines.push(
    '  hf_daily:',
    `    enabled: ${hf ? String(hf.enabled) : 'false'}`,
    `    label: ${yamlStr(hf?.name ?? 'HuggingFace')}`,
    `    limit: ${hfLimit}`,
    `    authority_score: ${yamlNum(hf?.authorityScore ?? 8.5)}`,
    '',
  );

  // arxiv_api
  const arxivCats =
    arxiv?.config.kind === 'arxiv_category' ? arxiv.config.categories : ['cs.AI', 'cs.CL', 'cs.LG'];
  const arxivMax = arxiv?.config.kind === 'arxiv_category' ? arxiv.config.maxResults : 40;
  lines.push(
    '  arxiv_api:',
    `    enabled: ${arxiv ? String(arxiv.enabled) : 'false'}`,
    `    label: ${yamlStr(arxiv?.name ?? 'arXiv')}`,
    '    categories:',
    ...arxivCats.map((c) => `      - ${yamlStr(c)}`),
    `    max_results: ${arxivMax}`,
    `    authority_score: ${yamlNum(arxiv?.authorityScore ?? 7.5)}`,
    '',
  );

  // github_trending
  const ghQueries =
    gh?.config.kind === 'github_query' ? gh.config.queries : ['topic:ai-agent stars:>=30'];
  const ghDays = gh?.config.kind === 'github_query' ? gh.config.lookbackDays : 14;
  const ghMax = gh?.config.kind === 'github_query' ? gh.config.maxResults : 25;
  lines.push(
    '  github_trending:',
    `    enabled: ${gh ? String(gh.enabled) : 'false'}`,
    `    label: ${yamlStr(gh?.name ?? 'GitHub')}`,
    '    queries:',
    ...ghQueries.map((q) => `      - ${yamlStr(q)}`),
    `    lookback_days: ${ghDays}`,
    `    max_results: ${ghMax}`,
    `    authority_score: ${yamlNum(gh?.authorityScore ?? 8.2)}`,
    '',
  );

  // hacker_news
  const hnPoints = hn?.config.kind === 'hacker_news' ? hn.config.minPoints : 45;
  const hnMax = hn?.config.kind === 'hacker_news' ? hn.config.maxResults : 30;
  const hnKeywords = hn?.config.kind === 'hacker_news' ? hn.config.keywords : ['llm', 'agent', 'ai'];
  lines.push(
    '  hacker_news:',
    `    enabled: ${hn ? String(hn.enabled) : 'false'}`,
    `    label: ${yamlStr(hn?.name ?? 'Hacker News')}`,
    `    min_points: ${hnPoints}`,
    `    max_results: ${hnMax}`,
    '    keywords:',
    ...hnKeywords.map((k) => `      - ${yamlStr(k)}`),
    `    authority_score: ${yamlNum(hn?.authorityScore ?? 8.0)}`,
    '',
  );

  // rss_feeds
  if (rssList.length === 0) {
    lines.push('  rss_feeds: []', '');
  } else {
    lines.push('  rss_feeds:');
    for (const r of rssList) {
      lines.push(
        `    - id: ${yamlStr(r.config.slug)}`,
        `      name: ${yamlStr(r.name)}`,
        `      url: ${yamlStr(r.config.url)}`,
        `      item_type: ${yamlStr(r.config.itemType)}`,
        `      authority_score: ${yamlNum(r.authorityScore)}`,
        `      max_items: ${r.config.maxItems}`,
      );
    }
    lines.push('');
  }

  // ranking
  lines.push(
    'ranking:',
    '  weights:',
    `    resonance: ${yamlNum(w.resonance)}`,
    `    popularity: ${yamlNum(w.popularity)}`,
    `    topic_match: ${yamlNum(w.topic_match)}`,
    `    freshness: ${yamlNum(w.freshness)}`,
    `    authority: ${yamlNum(w.authority)}`,
    '  freshness_half_life_hours: 36',
    '  llm_rerank_top_k: 30',
    '  llm_blend_alpha: 0.45',
    '  max_daily_items: 45',
  );

  if (boostTopics.length === 0) {
    lines.push('  interest_topics: []');
  } else {
    lines.push('  interest_topics:');
    for (const t of boostTopics) {
      const primary = t.keywords[0] ?? t.label.toLowerCase();
      lines.push(
        `    - keyword: ${yamlStr(primary)}`,
        '      keywords:',
        ...t.keywords.map((kw) => `        - ${yamlStr(kw)}`),
        `      label: ${yamlStr(t.label)}`,
        `      weight: ${yamlNum(t.weight)}`,
      );
    }
  }

  if (muteTopics.length > 0) {
    lines.push('  mute_topics:');
    for (const m of muteTopics) {
      lines.push(
        `    - label: ${yamlStr(m.label)}`,
        `      behavior: ${yamlStr(m.muteBehavior)}`,
        '      keywords:',
        ...m.keywords.map((kw) => `        - ${yamlStr(kw)}`),
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

// ============================================================================
// Focused Subset YAML Parser for `sources.yaml` Round-Trip Import
// ============================================================================

function parseScalar(raw: string): string | number | boolean | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null' || trimmed === '~') return null;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  return trimmed;
}

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

interface YamlLine {
  indent: number;
  text: string;
}

function parseYamlSubsetTree(yamlText: string): Record<string, unknown> {
  const lines: YamlLine[] = yamlText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((raw) => {
      const noComment = stripInlineComment(raw).replace(/\s+$/, '');
      const indent = noComment.length - noComment.trimStart().length;
      return { indent, text: noComment.trimStart() };
    })
    .filter((l) => l.text.length > 0);

  let idx = 0;

  function parseBlock(minIndent: number): unknown {
    if (idx >= lines.length || lines[idx].indent < minIndent) return {};
    const first = lines[idx];
    if (first.text.startsWith('- ') || first.text === '-') {
      return parseSeq(first.indent);
    }
    return parseMap(first.indent);
  }

  function parseSeq(seqIndent: number): unknown[] {
    const arr: unknown[] = [];
    while (idx < lines.length && lines[idx].indent === seqIndent && (lines[idx].text.startsWith('- ') || lines[idx].text === '-')) {
      const rest = lines[idx].text.slice(1).trim();
      idx += 1;
      if (!rest) {
        arr.push(parseBlock(seqIndent + 1));
        continue;
      }
      const colonIdx = findKeyColon(rest);
      if (colonIdx > 0) {
        const obj: Record<string, unknown> = {};
        const key = rest.slice(0, colonIdx).trim();
        const valPart = rest.slice(colonIdx + 1).trim();
        if (valPart === '[]') obj[key] = [];
        else if (valPart) obj[key] = parseScalar(valPart);
        else obj[key] = parseBlock(seqIndent + 2);
        // Parse sibling properties indented past seqIndent
        while (idx < lines.length && lines[idx].indent > seqIndent) {
          const line = lines[idx];
          const cIdx = findKeyColon(line.text);
          if (cIdx <= 0) break;
          const k = line.text.slice(0, cIdx).trim();
          const v = line.text.slice(cIdx + 1).trim();
          idx += 1;
          if (v === '[]') obj[k] = [];
          else if (v) obj[k] = parseScalar(v);
          else obj[k] = parseBlock(line.indent + 1);
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(rest));
      }
    }
    return arr;
  }

  function parseMap(mapIndent: number): Record<string, unknown> {
    const map: Record<string, unknown> = {};
    while (idx < lines.length && lines[idx].indent === mapIndent) {
      const line = lines[idx];
      if (line.text.startsWith('- ')) break;
      const cIdx = findKeyColon(line.text);
      if (cIdx <= 0) {
        idx += 1;
        continue;
      }
      const key = line.text.slice(0, cIdx).trim();
      const valPart = line.text.slice(cIdx + 1).trim();
      idx += 1;
      if (valPart === '[]') {
        map[key] = [];
      } else if (valPart) {
        map[key] = parseScalar(valPart);
      } else if (idx < lines.length && lines[idx].indent > mapIndent) {
        map[key] = parseBlock(lines[idx].indent);
      } else {
        map[key] = null;
      }
    }
    return map;
  }

  function findKeyColon(text: string): number {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === ':' && !inSingle && !inDouble && (i + 1 === text.length || text[i + 1] === ' ')) {
        return i;
      }
    }
    return -1;
  }

  const root = parseBlock(0);
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw new Error('YAML 根节点必须是对象');
  }
  return root as Record<string, unknown>;
}

export function parseSourcesYamlToBundle(
  yamlText: string,
): StudioResult<StudioImportBundle, 'INVALID_YAML'> {
  if (!yamlText || !yamlText.trim()) {
    return { ok: false, code: 'INVALID_YAML', message: 'YAML 内容为空' };
  }
  let root: Record<string, unknown>;
  try {
    root = parseYamlSubsetTree(yamlText);
  } catch (err) {
    return {
      ok: false,
      code: 'INVALID_YAML',
      message: err instanceof Error ? err.message : 'YAML 语法无法解析',
    };
  }

  const sourcesObj = (root.sources as Record<string, unknown> | undefined) ?? {};
  const rankingObj = (root.ranking as Record<string, unknown> | undefined) ?? {};
  if (Object.keys(sourcesObj).length === 0 && Object.keys(rankingObj).length === 0) {
    return { ok: false, code: 'INVALID_YAML', message: '未找到 sources 或 ranking 顶层字段' };
  }

  const sources: SourceUpsertInput[] = [];

  if (sourcesObj.hf_daily && typeof sourcesObj.hf_daily === 'object') {
    const s = sourcesObj.hf_daily as Record<string, unknown>;
    sources.push({
      id: 'src-hf-daily',
      name: String(s.label ?? 'HuggingFace Daily Papers'),
      kind: 'hf_daily',
      enabled: s.enabled !== false,
      authorityScore: Number(s.authority_score ?? 8.5),
      builtIn: true,
      config: { kind: 'hf_daily', limit: Number(s.limit ?? 60) },
    });
  }

  if (sourcesObj.arxiv_api && typeof sourcesObj.arxiv_api === 'object') {
    const s = sourcesObj.arxiv_api as Record<string, unknown>;
    const cats = Array.isArray(s.categories) ? s.categories.map((c) => String(c)).filter(Boolean) : ['cs.AI'];
    sources.push({
      id: 'src-arxiv-api',
      name: String(s.label ?? 'arXiv'),
      kind: 'arxiv_category',
      enabled: s.enabled !== false,
      authorityScore: Number(s.authority_score ?? 7.5),
      builtIn: true,
      config: { kind: 'arxiv_category', categories: cats, maxResults: Number(s.max_results ?? 40) },
    });
  }

  if (sourcesObj.github_trending && typeof sourcesObj.github_trending === 'object') {
    const s = sourcesObj.github_trending as Record<string, unknown>;
    const qs = Array.isArray(s.queries) ? s.queries.map((q) => String(q)).filter(Boolean) : ['topic:ai-agent stars:>=30'];
    sources.push({
      id: 'src-github-trending',
      name: String(s.label ?? 'GitHub'),
      kind: 'github_query',
      enabled: s.enabled !== false,
      authorityScore: Number(s.authority_score ?? 8.2),
      builtIn: true,
      config: {
        kind: 'github_query',
        queries: qs,
        lookbackDays: Number(s.lookback_days ?? 14),
        maxResults: Number(s.max_results ?? 25),
      },
    });
  }

  if (sourcesObj.hacker_news && typeof sourcesObj.hacker_news === 'object') {
    const s = sourcesObj.hacker_news as Record<string, unknown>;
    const kws = Array.isArray(s.keywords) ? s.keywords.map((k) => String(k)).filter(Boolean) : [];
    sources.push({
      id: 'src-hacker-news',
      name: String(s.label ?? 'Hacker News'),
      kind: 'hacker_news',
      enabled: s.enabled !== false,
      authorityScore: Number(s.authority_score ?? 8.0),
      builtIn: true,
      config: {
        kind: 'hacker_news',
        minPoints: Number(s.min_points ?? 45),
        maxResults: Number(s.max_results ?? 30),
        keywords: kws,
      },
    });
  }

  if (Array.isArray(sourcesObj.rss_feeds)) {
    for (const rawFeed of sourcesObj.rss_feeds) {
      if (!rawFeed || typeof rawFeed !== 'object') continue;
      const f = rawFeed as Record<string, unknown>;
      const url = String(f.url ?? '').trim();
      const slug = String(f.id ?? '').trim();
      if (!url || !slug) continue;
      const itemType =
        f.item_type === 'paper' || f.item_type === 'discussion' ? f.item_type : 'blog';
      sources.push({
        id: `src-rss-${slug.toLowerCase()}`,
        name: String(f.name ?? slug),
        kind: 'rss_feed',
        enabled: true,
        authorityScore: Number(f.authority_score ?? 8.5),
        builtIn: ['openai', 'deepmind', 'hfblog', 'simonw'].includes(slug.toLowerCase()),
        config: {
          kind: 'rss_feed',
          slug: slug.toLowerCase(),
          url,
          itemType,
          maxItems: Number(f.max_items ?? 8),
        },
      });
    }
  }

  const topics: TopicUpsertInput[] = [];
  if (Array.isArray(rankingObj.interest_topics)) {
    for (const rawTopic of rankingObj.interest_topics) {
      if (!rawTopic || typeof rawTopic !== 'object') continue;
      const t = rawTopic as Record<string, unknown>;
      const kwList = Array.isArray(t.keywords)
        ? t.keywords.map((k) => String(k)).filter(Boolean)
        : t.keyword
          ? [String(t.keyword)]
          : [];
      if (kwList.length === 0) continue;
      topics.push({
        label: String(t.label ?? kwList[0]),
        keywords: kwList,
        polarity: 'boost',
        weight: Number(t.weight ?? 2.0),
      });
    }
  }

  if (Array.isArray(rankingObj.mute_topics)) {
    for (const rawMute of rankingObj.mute_topics) {
      if (!rawMute || typeof rawMute !== 'object') continue;
      const m = rawMute as Record<string, unknown>;
      const kwList = Array.isArray(m.keywords)
        ? m.keywords.map((k) => String(k)).filter(Boolean)
        : m.keyword
          ? [String(m.keyword)]
          : [];
      if (kwList.length === 0) continue;
      topics.push({
        label: String(m.label ?? kwList[0]),
        keywords: kwList,
        polarity: 'mute',
        weight: 0,
        muteBehavior: m.behavior === 'demote' ? 'demote' : 'hide',
      });
    }
  }

  let weights: Partial<RankingWeights> | undefined;
  if (rankingObj.weights && typeof rankingObj.weights === 'object') {
    const rw = rankingObj.weights as Record<string, unknown>;
    weights = {
      resonance: typeof rw.resonance === 'number' ? rw.resonance : undefined,
      popularity: typeof rw.popularity === 'number' ? rw.popularity : undefined,
      topic_match: typeof rw.topic_match === 'number' ? rw.topic_match : undefined,
      freshness: typeof rw.freshness === 'number' ? rw.freshness : undefined,
      authority: typeof rw.authority === 'number' ? rw.authority : undefined,
    };
  }

  return { ok: true, value: { sources, topics, weights } };
}
