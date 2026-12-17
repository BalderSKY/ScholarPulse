import type { DisciplineId, IndexPaperSummary, IntelItemType, PaperItem } from '../types/paper';
import type {
  DeclarativeUiBlock,
  FeedHttpAdapter,
  LabCondition,
  LabConditionField,
  LabConditionOp,
  LabExtensionPayload,
  LabExtensionRecord,
  LabFilterRankRulePayload,
  LabSourceRecipePayload,
  LabViewWidgetPayload,
  LabWorkflowMacroPayload,
  StudioResult,
} from './contracts';
import { getCapabilitySpec } from './capabilityRegistry';
import { sanitizeDeclarativeHttpUrl, sanitizeDeclarativeUiBlocks } from './uiProtocol';
import { parseRssOrAtomXml } from './sourceFetcher';

export const LAB_MAX_CONDITIONS = 12;
export const LAB_MAX_WORKFLOW_STEPS = 6;
export const LAB_MAX_SOURCE_ITEMS = 25;
export const LAB_MAX_VIEW_ITEMS = 15;
export const LAB_RULE_DELTA_MIN = -3;
export const LAB_RULE_DELTA_MAX = 3;

const ALLOWED_FIELDS = new Set<LabConditionField>([
  'title',
  'tags',
  'item_type',
  'sources',
  'score',
  'age_days',
  'has_code',
  'is_open_access',
  'evidence_level',
  'study_design',
  'github_stars',
  'stars_per_day',
  'language',
]);

const ALLOWED_OPS = new Set<LabConditionOp>([
  'contains',
  'not_contains',
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
]);

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);
const ALLOWED_ITEM_TYPES = new Set<IntelItemType>(['paper', 'repo', 'blog', 'discussion']);

export function isSafeDotPath(path: string): boolean {
  if (!path || path.length > 120) return false;
  const parts = path.split('.');
  if (parts.length > 8) return false;
  return parts.every((seg) => seg.length > 0 && !FORBIDDEN_PATH_SEGMENTS.has(seg));
}

export function safeGetByDotPath(root: unknown, path?: string): unknown {
  if (!path) return root;
  if (!isSafeDotPath(path)) return undefined;
  let cur: unknown = root;
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function validateConditions(conditions: unknown): string | null {
  if (!Array.isArray(conditions)) return 'conditions 必须为数组';
  if (conditions.length > LAB_MAX_CONDITIONS) {
    return `conditions 最多允许 ${LAB_MAX_CONDITIONS} 条`;
  }
  for (const raw of conditions) {
    if (!raw || typeof raw !== 'object') return 'condition 必须为对象';
    const c = raw as Partial<LabCondition>;
    if (!c.field || !ALLOWED_FIELDS.has(c.field)) {
      return `不支持的条件字段：${String(c.field)}`;
    }
    if (!c.op || !ALLOWED_OPS.has(c.op)) {
      return `不支持的运算符：${String(c.op)}`;
    }
    if (c.value === undefined || c.value === null) {
      return `条件 ${c.field} 缺少比较值`;
    }
  }
  return null;
}

export function validateLabPayload(payload: unknown): StudioResult<LabExtensionPayload> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, code: 'VALIDATION_ERROR', message: 'payload 必须为对象' };
  }
  const obj = payload as Record<string, unknown>;
  const kind = obj.kind;

  if (kind === 'filter_rank_rule') {
    const condErr = validateConditions(obj.conditions);
    if (condErr) return { ok: false, code: 'VALIDATION_ERROR', message: condErr };
    const match = obj.match === 'any' ? 'any' : 'all';
    const action = obj.action;
    if (action !== 'hide' && action !== 'boost' && action !== 'demote' && action !== 'pin_top') {
      return { ok: false, code: 'VALIDATION_ERROR', message: '无效的规则动作' };
    }
    let delta: number | undefined;
    if (action === 'boost' || action === 'demote') {
      const rawDelta =
        typeof obj.delta === 'number' && Number.isFinite(obj.delta)
          ? obj.delta
          : action === 'boost'
            ? 1.2
            : -1.2;
      delta = Math.max(LAB_RULE_DELTA_MIN, Math.min(LAB_RULE_DELTA_MAX, rawDelta));
    }
    const normalized: LabFilterRankRulePayload = {
      kind: 'filter_rank_rule',
      match,
      conditions: obj.conditions as LabCondition[],
      action,
      delta,
    };
    return { ok: true, value: normalized };
  }

  if (kind === 'view_widget') {
    const mode = obj.mode === 'live_query' ? 'live_query' : 'static_blocks';
    if (mode === 'static_blocks') {
      const blocks = sanitizeDeclarativeUiBlocks(obj.blocks);
      if (blocks.length === 0) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          message: 'static_blocks 模式至少需要 1 个有效声明式积木',
        };
      }
      const normalized: LabViewWidgetPayload = {
        kind: 'view_widget',
        mode: 'static_blocks',
        blocks,
      };
      return { ok: true, value: normalized };
    }
    const lq = obj.liveQuery as Record<string, unknown> | undefined;
    if (!lq || typeof lq !== 'object') {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'live_query 模式缺少 liveQuery 配置' };
    }
    const condErr = validateConditions(lq.conditions ?? []);
    if (condErr) return { ok: false, code: 'VALIDATION_ERROR', message: condErr };
    const sortBy = lq.sortBy === 'date' || lq.sortBy === 'stars' ? lq.sortBy : 'score';
    const layout =
      lq.layout === 'metric_grid' || lq.layout === 'comparison_table' ? lq.layout : 'paper_list';
    const rawLimit = typeof lq.limit === 'number' && Number.isFinite(lq.limit) ? Math.floor(lq.limit) : 6;
    const limit = Math.max(1, Math.min(LAB_MAX_VIEW_ITEMS, rawLimit));
    const normalized: LabViewWidgetPayload = {
      kind: 'view_widget',
      mode: 'live_query',
      liveQuery: {
        match: lq.match === 'any' ? 'any' : 'all',
        conditions: (lq.conditions as LabCondition[]) ?? [],
        sortBy,
        limit,
        layout,
        title: typeof lq.title === 'string' ? lq.title.trim().slice(0, 80) : undefined,
      },
    };
    return { ok: true, value: normalized };
  }

  if (kind === 'source_recipe') {
    const rawUrl = typeof obj.endpointUrl === 'string' ? obj.endpointUrl.trim() : '';
    const safeUrl = sanitizeDeclarativeHttpUrl(rawUrl);
    if (!safeUrl || !safeUrl.startsWith('https://')) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message: 'source_recipe 的 endpointUrl 必须为合法的 https:// 地址',
      };
    }
    const format = obj.format === 'rss_atom' ? 'rss_atom' : 'json_api';
    const itemType =
      typeof obj.itemType === 'string' && ALLOWED_ITEM_TYPES.has(obj.itemType as IntelItemType)
        ? (obj.itemType as IntelItemType)
        : 'paper';
    const maxItems = Math.max(
      1,
      Math.min(
        LAB_MAX_SOURCE_ITEMS,
        typeof obj.maxItems === 'number' && Number.isFinite(obj.maxItems) ? Math.floor(obj.maxItems) : 12,
      ),
    );
    const authorityScore = Math.max(
      1,
      Math.min(
        10,
        typeof obj.authorityScore === 'number' && Number.isFinite(obj.authorityScore)
          ? Math.round(obj.authorityScore)
          : 7,
      ),
    );
    if (format === 'json_api') {
      const itemsPath = typeof obj.itemsPath === 'string' ? obj.itemsPath.trim() : '';
      if (itemsPath && !isSafeDotPath(itemsPath)) {
        return { ok: false, code: 'VALIDATION_ERROR', message: `不安全的 itemsPath：${itemsPath}` };
      }
      const fm = obj.fieldMap as Record<string, unknown> | undefined;
      if (!fm || typeof fm !== 'object' || typeof fm.id !== 'string' || typeof fm.title !== 'string' || typeof fm.url !== 'string') {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          message: 'json_api 配方必须声明 fieldMap.{id, title, url}',
        };
      }
      const paths = [fm.id, fm.title, fm.url, fm.summary, fm.date, fm.tags].filter(
        (v): v is string => typeof v === 'string' && v.length > 0,
      );
      for (const p of paths) {
        if (!isSafeDotPath(p)) {
          return { ok: false, code: 'VALIDATION_ERROR', message: `不安全的字段路径：${p}` };
        }
      }
      const normalized: LabSourceRecipePayload = {
        kind: 'source_recipe',
        endpointUrl: safeUrl,
        format: 'json_api',
        itemsPath: itemsPath || undefined,
        fieldMap: {
          id: fm.id,
          title: fm.title,
          url: fm.url,
          summary: typeof fm.summary === 'string' && fm.summary ? fm.summary : undefined,
          date: typeof fm.date === 'string' && fm.date ? fm.date : undefined,
          tags: typeof fm.tags === 'string' && fm.tags ? fm.tags : undefined,
        },
        itemType,
        maxItems,
        authorityScore,
      };
      return { ok: true, value: normalized };
    }

    const normalized: LabSourceRecipePayload = {
      kind: 'source_recipe',
      endpointUrl: safeUrl,
      format: 'rss_atom',
      itemType,
      maxItems,
      authorityScore,
    };
    return { ok: true, value: normalized };
  }

  if (kind === 'workflow_macro') {
    if (!Array.isArray(obj.steps) || obj.steps.length === 0) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'workflow_macro 至少需要 1 个步骤' };
    }
    if (obj.steps.length > LAB_MAX_WORKFLOW_STEPS) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message: `workflow_macro 最多允许 ${LAB_MAX_WORKFLOW_STEPS} 步`,
      };
    }
    const cleanSteps: LabWorkflowMacroPayload['steps'] = [];
    for (let i = 0; i < obj.steps.length; i += 1) {
      const raw = obj.steps[i] as Record<string, unknown> | undefined;
      if (!raw || typeof raw !== 'object') {
        return { ok: false, code: 'VALIDATION_ERROR', message: `第 ${i + 1} 步格式无效` };
      }
      const tool = typeof raw.tool === 'string' ? raw.tool.trim() : '';
      if (!tool || !getCapabilitySpec(tool)) {
        return { ok: false, code: 'VALIDATION_ERROR', message: `工作流引用了未知能力：${tool}` };
      }
      const args =
        raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args)
          ? (raw.args as Record<string, unknown>)
          : {};
      if (tool === 'manage_lab' && String(args.action ?? '').toLowerCase() === 'run_workflow') {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          message: '安全红线：禁止工作流递归调用 run_workflow',
        };
      }
      cleanSteps.push({
        id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `step-${i + 1}`,
        label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 60) : tool,
        tool,
        args,
      });
    }
    return { ok: true, value: { kind: 'workflow_macro', steps: cleanSteps } };
  }

  return { ok: false, code: 'VALIDATION_ERROR', message: `未知的实验扩展类型：${String(kind)}` };
}

function getItemScore(item: IndexPaperSummary): number {
  return item.score_breakdown?.total ?? item.metrics.relevance_score ?? 0;
}

function computeAgeDays(itemDate: string, referenceDate?: string): number {
  const refMs = referenceDate ? Date.parse(`${referenceDate}T12:00:00Z`) : Date.now();
  const itemMs = Date.parse(`${itemDate}T12:00:00Z`);
  if (!Number.isFinite(refMs) || !Number.isFinite(itemMs)) return 999;
  return Math.max(0, Math.floor((refMs - itemMs) / 86_400_000));
}

function readFieldValue(
  item: IndexPaperSummary,
  field: LabConditionField,
  referenceDate?: string,
): string | number | boolean | string[] {
  switch (field) {
    case 'title':
      return `${item.title_en} ${item.title_zh} ${item.one_liner_zh}`.toLowerCase();
    case 'tags':
      return item.tags.map((t) => t.toLowerCase());
    case 'item_type':
      return item.item_type ?? 'paper';
    case 'sources':
      return (item.sources ?? ['hf']).map((s) => s.toLowerCase());
    case 'score':
      return getItemScore(item);
    case 'age_days':
      return computeAgeDays(item.date, referenceDate);
    case 'has_code':
      return (item.repo_card?.stars ?? item.metrics.github_stars) > 0 || item.item_type === 'repo';
    case 'is_open_access':
      return Boolean(item.open_access);
    case 'evidence_level':
      return item.clinical_card?.evidence_level ?? '';
    case 'study_design':
      return item.clinical_card?.study_design ?? '';
    case 'github_stars':
      return item.repo_card?.stars ?? item.metrics.github_stars ?? 0;
    case 'stars_per_day':
      return item.repo_card?.stars_delta ?? 0;
    case 'language':
      return (item.repo_card?.language ?? '').toLowerCase();
  }
}

export function evaluateLabCondition(
  item: IndexPaperSummary,
  cond: LabCondition,
  referenceDate?: string,
): boolean {
  const actual = readFieldValue(item, cond.field, referenceDate);
  const expected = cond.value;

  if (cond.op === 'contains' || cond.op === 'not_contains') {
    const needle = String(expected).toLowerCase();
    let hit = false;
    if (Array.isArray(actual)) {
      hit = actual.some((entry) => entry.includes(needle));
    } else {
      hit = String(actual).toLowerCase().includes(needle);
    }
    return cond.op === 'contains' ? hit : !hit;
  }

  if (cond.op === 'in') {
    const list = Array.isArray(expected)
      ? expected.map((v) => String(v).toLowerCase())
      : [String(expected).toLowerCase()];
    if (Array.isArray(actual)) {
      return actual.some((entry) => list.includes(entry.toLowerCase()));
    }
    return list.includes(String(actual).toLowerCase());
  }

  if (cond.op === 'eq' || cond.op === 'neq') {
    const isEq =
      typeof actual === 'boolean' || typeof expected === 'boolean'
        ? Boolean(actual) === Boolean(expected)
        : typeof actual === 'number' && typeof expected === 'number'
          ? actual === expected
          : String(actual).toLowerCase() === String(expected).toLowerCase();
    return cond.op === 'eq' ? isEq : !isEq;
  }

  const numActual = typeof actual === 'number' ? actual : Number(actual);
  const numExpected = typeof expected === 'number' ? expected : Number(expected);
  if (!Number.isFinite(numActual) || !Number.isFinite(numExpected)) return false;
  switch (cond.op) {
    case 'gt':
      return numActual > numExpected;
    case 'gte':
      return numActual >= numExpected;
    case 'lt':
      return numActual < numExpected;
    case 'lte':
      return numActual <= numExpected;
    default:
      return false;
  }
}

export function matchesLabConditions(
  item: IndexPaperSummary,
  match: 'all' | 'any',
  conditions: LabCondition[],
  referenceDate?: string,
): boolean {
  if (conditions.length === 0) return true;
  if (match === 'any') {
    return conditions.some((c) => evaluateLabCondition(item, c, referenceDate));
  }
  return conditions.every((c) => evaluateLabCondition(item, c, referenceDate));
}

export interface AppliedLabRulesOutcome {
  hidden: boolean;
  delta: number;
  pinned: boolean;
  matched: Array<{ id: string; name: string }>;
  errors: Array<{ extensionId: string; message: string }>;
}

export function applyFilterRankRulesToItem(
  item: IndexPaperSummary,
  rules: LabExtensionRecord[],
  referenceDate?: string,
): AppliedLabRulesOutcome {
  let hidden = false;
  let delta = 0;
  let pinned = false;
  const matched: Array<{ id: string; name: string }> = [];
  const errors: Array<{ extensionId: string; message: string }> = [];

  for (const ext of rules) {
    if (!ext.enabled || ext.deletedAt !== null || ext.payload.kind !== 'filter_rank_rule') continue;
    try {
      const rule = ext.payload;
      if (!matchesLabConditions(item, rule.match, rule.conditions, referenceDate)) continue;
      matched.push({ id: ext.id, name: ext.name });
      if (rule.action === 'hide') {
        hidden = true;
      } else if (rule.action === 'pin_top') {
        pinned = true;
      } else if (rule.action === 'boost') {
        const d = typeof rule.delta === 'number' && Number.isFinite(rule.delta) ? rule.delta : 1.0;
        delta += Math.max(0, Math.min(LAB_RULE_DELTA_MAX, Math.abs(d)));
      } else if (rule.action === 'demote') {
        const d = typeof rule.delta === 'number' && Number.isFinite(rule.delta) ? rule.delta : -1.0;
        delta -= Math.max(0, Math.min(LAB_RULE_DELTA_MAX, Math.abs(d)));
      }
    } catch (err) {
      errors.push({
        extensionId: ext.id,
        message: err instanceof Error ? err.message : '规则执行异常',
      });
    }
  }

  return {
    hidden,
    delta: Math.max(LAB_RULE_DELTA_MIN * 2, Math.min(LAB_RULE_DELTA_MAX * 2, delta)),
    pinned,
    matched,
    errors,
  };
}

export function evaluateViewWidgetBlocks(
  items: IndexPaperSummary[],
  payload: LabViewWidgetPayload,
  referenceDate?: string,
): DeclarativeUiBlock[] {
  if (payload.mode === 'static_blocks') {
    return sanitizeDeclarativeUiBlocks(payload.blocks ?? []);
  }
  const lq = payload.liveQuery;
  if (!lq) return [];

  const filtered = items.filter((item) =>
    matchesLabConditions(item, lq.match, lq.conditions, referenceDate),
  );
  const sorted = [...filtered].sort((a, b) => {
    if (lq.sortBy === 'date') return b.date.localeCompare(a.date);
    if (lq.sortBy === 'stars') {
      return (b.repo_card?.stars ?? b.metrics.github_stars) - (a.repo_card?.stars ?? a.metrics.github_stars);
    }
    return getItemScore(b) - getItemScore(a);
  });
  const top = sorted.slice(0, Math.max(1, Math.min(LAB_MAX_VIEW_ITEMS, lq.limit)));

  if (lq.layout === 'metric_grid') {
    const avgScore =
      top.length > 0
        ? (top.reduce((s, i) => s + getItemScore(i), 0) / top.length).toFixed(1)
        : '0.0';
    const oaCount = filtered.filter((i) => i.open_access).length;
    const repoCount = filtered.filter((i) => i.item_type === 'repo').length;
    return [
      {
        type: 'metric_grid',
        title: lq.title ?? '实验统计看板',
        items: [
          { label: '命中条目', value: `${filtered.length}`, tone: filtered.length > 0 ? 'good' : 'default' },
          { label: 'Top 均分', value: avgScore, tone: 'default' },
          { label: 'OA / 开源', value: `${oaCount + repoCount}`, tone: 'good' },
          { label: '展示上限', value: `${top.length}/${lq.limit}`, tone: 'default' },
        ],
      },
    ];
  }

  if (lq.layout === 'comparison_table') {
    return [
      {
        type: 'comparison_table',
        title: lq.title ?? '实验对比表',
        columns: ['标题', '日期', '评分', '标签'],
        rows: top.map((item) => ({
          paperId: item.id,
          cells: [
            (item.title_zh || item.title_en).slice(0, 48),
            item.date,
            `${getItemScore(item).toFixed(1)}`,
            item.tags.slice(0, 2).join(', ') || '—',
          ],
        })),
      },
    ];
  }

  return [
    {
      type: 'paper_list',
      title: lq.title ?? '实验精选列表',
      items: top.map((item) => ({
        paperId: item.id,
        title: item.title_zh || item.title_en,
        badge: item.clinical_card?.evidence_level ?? item.repo_card?.language ?? item.item_type ?? 'paper',
        subtitle: item.one_liner_zh,
        score: getItemScore(item),
      })),
    },
  ];
}

function slugifyId(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function buildLabPaperItem(params: {
  id: string;
  title: string;
  summary: string;
  date: string;
  safeLink: string;
  sourceLabel: string;
  tags: string[];
  itemType: IntelItemType;
  discipline: DisciplineId;
  authorityScore: number;
}): PaperItem {
  return {
    id: params.id,
    title_en: params.title,
    title_zh: params.title,
    date: params.date,
    published_at: `${params.date}T00:00:00Z`,
    authors: [params.sourceLabel],
    tags: ['lab-recipe', ...params.tags].slice(0, 6),
    item_type: params.itemType,
    discipline: params.discipline,
    sources: ['rss:lab'],
    hf_ai_summary: params.summary || params.title,
    content_source: 'abstract_only',
    content_path: `content/${params.id}.md`,
    metrics: {
      upvotes: 0,
      github_stars: 0,
      comments: 0,
      relevance_score: params.authorityScore,
    },
    links: {
      hf_url: null,
      arxiv_url: null,
      pdf_url: null,
      github_repo: null,
      project_page: null,
      primary_url: params.safeLink,
    },
    study_card: {
      one_liner_zh: (params.summary || params.title).slice(0, 140),
      pain_point: params.sourceLabel,
      core_method: [(params.summary || '来自实验信源配方抓取。').slice(0, 260)],
      key_results: '详见原链接。',
      limitations: '实验信源自动提取，未做全量核验。',
      why_read: `来自实验信源「${params.sourceLabel}」`,
    },
    enrichment_source: 'fallback',
  };
}

export async function executeSourceRecipe(
  recipe: LabSourceRecipePayload,
  httpAdapter: FeedHttpAdapter,
  discipline: DisciplineId,
  opts?: { signal?: AbortSignal; sourceName?: string; date?: string },
): Promise<StudioResult<PaperItem[]>> {
  const validated = validateLabPayload(recipe);
  if (!validated.ok || validated.value.kind !== 'source_recipe') {
    return validated.ok
      ? { ok: false, code: 'VALIDATION_ERROR', message: '非 source_recipe 载荷' }
      : validated;
  }
  const clean = validated.value;
  const res = await httpAdapter.getText(clean.endpointUrl, {
    timeoutMs: 12_000,
    signal: opts?.signal,
    headers: {
      Accept: clean.format === 'json_api' ? 'application/json' : 'application/rss+xml, application/xml, text/xml',
    },
  });
  if (!res.ok) return res;

  const fallbackDate = opts?.date ?? new Date().toISOString().slice(0, 10);
  const sourceLabel = opts?.sourceName ?? '实验信源';

  if (clean.format === 'rss_atom') {
    const parsed = parseRssOrAtomXml(res.value.body, clean.maxItems);
    if (!parsed.ok) return parsed;
    const items: PaperItem[] = parsed.value.items.slice(0, clean.maxItems).map((entry, idx) => {
      const safeLink = sanitizeDeclarativeHttpUrl(entry.link) ?? clean.endpointUrl;
      const id = `rss-lab-${slugifyId(entry.link || entry.title || String(idx))}`;
      const dateStr = entry.published ? entry.published.slice(0, 10) : fallbackDate;
      return buildLabPaperItem({
        id,
        title: entry.title,
        summary: entry.summary,
        date: /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : fallbackDate,
        safeLink,
        sourceLabel: entry.author || sourceLabel,
        tags: [],
        itemType: clean.itemType,
        discipline,
        authorityScore: clean.authorityScore,
      });
    });
    return { ok: true, value: items };
  }

  let json: unknown;
  try {
    json = JSON.parse(res.value.body);
  } catch {
    return { ok: false, code: 'INVALID_FEED', message: '目标接口返回的不是有效 JSON' };
  }

  const listNode = clean.itemsPath ? safeGetByDotPath(json, clean.itemsPath) : json;
  if (!Array.isArray(listNode)) {
    return {
      ok: false,
      code: 'INVALID_FEED',
      message: `路径「${clean.itemsPath || '$'}」未指向数组`,
    };
  }

  const fm = clean.fieldMap!;
  const out: PaperItem[] = [];
  for (let i = 0; i < Math.min(listNode.length, clean.maxItems); i += 1) {
    const row = listNode[i];
    const rawId = String(safeGetByDotPath(row, fm.id) ?? '').trim();
    const title = String(safeGetByDotPath(row, fm.title) ?? '').trim();
    const rawLink = String(safeGetByDotPath(row, fm.url) ?? '').trim();
    const safeLink = sanitizeDeclarativeHttpUrl(rawLink);
    if (!title || !safeLink) continue;
    const summary = fm.summary ? String(safeGetByDotPath(row, fm.summary) ?? '').trim() : '';
    const rawDate = fm.date ? String(safeGetByDotPath(row, fm.date) ?? '').trim().slice(0, 10) : '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : fallbackDate;
    const rawTags = fm.tags ? safeGetByDotPath(row, fm.tags) : [];
    const tags = Array.isArray(rawTags)
      ? rawTags.map((t) => String(t).trim()).filter(Boolean)
      : [];
    const id = `rss-lab-${slugifyId(rawId || title || String(i))}`;
    out.push(
      buildLabPaperItem({
        id,
        title,
        summary,
        date,
        safeLink,
        sourceLabel,
        tags,
        itemType: clean.itemType,
        discipline,
        authorityScore: clean.authorityScore,
      }),
    );
  }
  return { ok: true, value: out };
}
