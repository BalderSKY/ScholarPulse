import { db } from '../lib/db';
import type { DisciplineId } from '../types/paper';
import type {
  IntelSourceConfigPayload,
  IntelSourceRecord,
  InterestTopicRecord,
  SourceUpsertInput,
  StudioCommand,
  StudioCommandReceipt,
  StudioProfileSnapshot,
  StudioRepository,
  StudioResult,
  StudioUndoPatch,
  TopicColor,
  TopicUpsertInput,
} from './contracts';
import { createDefaultSources, createDefaultTopics } from './defaults';
import { extractPositiveTerms } from './keywordQueryEngine';
import { buildOnboardingBundle } from './disciplinePacks';
import { DEFAULT_WORKSPACE_ID, getActiveWorkspaceId } from './workspaceRepository';

const SEEDED_SETTING_KEY = 'studio_seeded_v1';
const REVISION_SETTING_KEY = 'studio_revision_v1';

const VALID_COLORS = new Set<TopicColor>(['cyan', 'emerald', 'amber', 'violet', 'rose', 'slate']);

interface RawStudioState {
  sources: IntelSourceRecord[];
  topics: InterestTopicRecord[];
  revision: number;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.round(Math.min(max, Math.max(min, val)) * 10) / 10;
}

function cloneRecords<T>(rows: T[]): T[] {
  return rows.map((r) => JSON.parse(JSON.stringify(r)) as T);
}

function slugifyToken(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return s || `item-${Math.random().toString(36).slice(2, 8)}`;
}

function validateAndNormalizeSourceConfig(
  kind: SourceUpsertInput['kind'],
  config: IntelSourceConfigPayload,
): StudioResult<IntelSourceConfigPayload> {
  if (config.kind !== kind) {
    return { ok: false, code: 'VALIDATION_ERROR', message: `源类型 ${kind} 与配置 ${config.kind} 不匹配` };
  }
  switch (config.kind) {
    case 'hf_daily':
      return { ok: true, value: { kind: 'hf_daily', limit: Math.max(5, Math.min(200, Math.round(config.limit || 60))) } };
    case 'arxiv_category': {
      const cats = Array.from(new Set(config.categories.map((c) => c.trim()).filter(Boolean)));
      if (cats.length === 0) {
        return { ok: false, code: 'VALIDATION_ERROR', message: 'arXiv 源至少需要 1 个分类（如 cs.AI）' };
      }
      return {
        ok: true,
        value: {
          kind: 'arxiv_category',
          categories: cats,
          maxResults: Math.max(5, Math.min(100, Math.round(config.maxResults || 40))),
        },
      };
    }
    case 'github_query': {
      const queries = Array.from(new Set(config.queries.map((q) => q.trim()).filter(Boolean)));
      if (queries.length === 0) {
        return { ok: false, code: 'VALIDATION_ERROR', message: 'GitHub 源至少需要 1 条搜索语句' };
      }
      return {
        ok: true,
        value: {
          kind: 'github_query',
          queries,
          lookbackDays: Math.max(1, Math.min(90, Math.round(config.lookbackDays || 14))),
          maxResults: Math.max(5, Math.min(60, Math.round(config.maxResults || 25))),
        },
      };
    }
    case 'github_trending': {
      const since =
        config.since === 'weekly' || config.since === 'monthly' ? config.since : 'daily';
      return {
        ok: true,
        value: {
          kind: 'github_trending',
          since,
          language: (config.language ?? '').trim().slice(0, 32),
          maxResults: Math.max(5, Math.min(30, Math.round(config.maxResults || 20))),
        },
      };
    }
    case 'ossinsight_trends': {
      const period =
        config.period === 'past_7_days' || config.period === 'past_28_days'
          ? config.period
          : 'past_24_hours';
      return {
        ok: true,
        value: {
          kind: 'ossinsight_trends',
          period,
          language: (config.language ?? 'All').trim().slice(0, 32) || 'All',
          maxResults: Math.max(5, Math.min(30, Math.round(config.maxResults || 20))),
        },
      };
    }
    case 'hacker_news': {
      const kws = Array.from(new Set(config.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean)));
      return {
        ok: true,
        value: {
          kind: 'hacker_news',
          minPoints: Math.max(1, Math.min(500, Math.round(config.minPoints || 45))),
          keywords: kws,
          maxResults: Math.max(5, Math.min(60, Math.round(config.maxResults || 30))),
        },
      };
    }
    case 'rss_feed': {
      const urlRaw = config.url.trim();
      let parsed: URL;
      try {
        parsed = new URL(urlRaw);
      } catch {
        return { ok: false, code: 'VALIDATION_ERROR', message: 'RSS 订阅地址必须是合法的 HTTPS URL' };
      }
      if (parsed.protocol !== 'https:') {
        return { ok: false, code: 'VALIDATION_ERROR', message: '出于安全限制，RSS 源仅支持 https:// 协议' };
      }
      const slug = slugifyToken(config.slug || parsed.hostname.replace(/^www\./, ''));
      const itemType =
        config.itemType === 'paper' || config.itemType === 'discussion' ? config.itemType : 'blog';
      return {
        ok: true,
        value: {
          kind: 'rss_feed',
          url: parsed.toString(),
          slug,
          itemType,
          maxItems: Math.max(1, Math.min(30, Math.round(config.maxItems || 8))),
          ...(config.discipline ? { discipline: config.discipline } : {}),
          ...(config.journal ? { journal: config.journal.trim() } : {}),
        },
      };
    }
    case 'pubmed_query': {
      const q = (config.query ?? '').trim();
      if (!q) {
        return { ok: false, code: 'VALIDATION_ERROR', message: 'PubMed 检索式不能为空' };
      }
      return {
        ok: true,
        value: {
          kind: 'pubmed_query',
          query: q,
          lookbackDays: Math.max(1, Math.min(90, Math.round(config.lookbackDays || 14))),
          maxResults: Math.max(3, Math.min(40, Math.round(config.maxResults || 15))),
        },
      };
    }
    case 'europe_pmc': {
      const q = (config.query ?? '').trim();
      if (!q) {
        return { ok: false, code: 'VALIDATION_ERROR', message: 'Europe PMC 检索式不能为空' };
      }
      return {
        ok: true,
        value: {
          kind: 'europe_pmc',
          query: q,
          openAccessOnly: config.openAccessOnly !== false,
          maxResults: Math.max(3, Math.min(30, Math.round(config.maxResults || 12))),
        },
      };
    }
    case 'biorxiv_medrxiv': {
      const server = config.server === 'biorxiv' ? 'biorxiv' : 'medrxiv';
      const categories = Array.from(
        new Set((config.categories ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean)),
      );
      return {
        ok: true,
        value: {
          kind: 'biorxiv_medrxiv',
          server,
          categories,
          lookbackDays: Math.max(1, Math.min(30, Math.round(config.lookbackDays || 7))),
          maxResults: Math.max(3, Math.min(30, Math.round(config.maxResults || 12))),
        },
      };
    }
  }
}

function normalizeKeywords(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = item.trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function buildSnapshot(state: RawStudioState): StudioProfileSnapshot {
  const activeSources = state.sources
    .filter((s) => s.deletedAt === null)
    .sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const activeTopics = state.topics
    .filter((t) => t.deletedAt === null)
    .sort((a, b) => {
      if (a.polarity !== b.polarity) return a.polarity === 'boost' ? -1 : 1;
      if (a.pinned !== b.pinned) return Number(b.pinned) - Number(a.pinned);
      if (b.weight !== a.weight) return b.weight - a.weight;
      return a.label.localeCompare(b.label);
    });
  return {
    sources: cloneRecords(activeSources),
    topics: cloneRecords(activeTopics),
    revision: state.revision,
  };
}

function stampWorkspaceId<T extends { workspaceId?: string }>(rows: T[], workspaceId: string): T[] {
  return rows.map((r) => ({ ...r, workspaceId }));
}

function scopeIdForCustomWorkspace(workspaceId: string, rawId: string): string {
  if (workspaceId === 'ai-cs' || workspaceId === 'medicine') return rawId;
  if (rawId.startsWith(`${workspaceId}::`)) return rawId;
  return `${workspaceId}::${rawId}`;
}

function upsertSourceIntoList(
  list: IntelSourceRecord[],
  input: SourceUpsertInput,
  now: number,
  workspaceId = DEFAULT_WORKSPACE_ID,
): StudioResult<{ nextList: IntelSourceRecord[]; record: IntelSourceRecord }> {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, code: 'VALIDATION_ERROR', message: '信息源名称不能为空' };
  }
  const cfgRes = validateAndNormalizeSourceConfig(input.kind, input.config);
  if (!cfgRes.ok) return cfgRes;
  const normalizedCfg = cfgRes.value;

  const scopedInputId = input.id?.trim()
    ? scopeIdForCustomWorkspace(workspaceId, input.id.trim())
    : undefined;
  const existingById = input.id
    ? list.find((s) => s.id === input.id || (scopedInputId !== undefined && s.id === scopedInputId))
    : undefined;
  const existingByRssSlug =
    !existingById && normalizedCfg.kind === 'rss_feed'
      ? list.find(
          (s) =>
            s.deletedAt === null &&
            s.config.kind === 'rss_feed' &&
            (s.config.url === normalizedCfg.url || s.config.slug === normalizedCfg.slug),
        )
      : undefined;
  const target = existingById ?? existingByRssSlug;

  const rawId =
    target?.id ??
    input.id?.trim() ??
    (normalizedCfg.kind === 'rss_feed'
      ? `src-rss-${normalizedCfg.slug}`
      : `src-${input.kind}-${slugifyToken(name)}`);
  const id = target?.id ?? scopeIdForCustomWorkspace(workspaceId, rawId);

  const record: IntelSourceRecord = {
    id,
    workspaceId,
    name,
    kind: input.kind,
    enabled: input.enabled ?? target?.enabled ?? true,
    authorityScore: clamp(input.authorityScore ?? target?.authorityScore ?? 8.0, 1.0, 10.0),
    builtIn: input.builtIn ?? target?.builtIn ?? false,
    config: normalizedCfg,
    lastFetchedAt: target?.lastFetchedAt ?? null,
    lastItemCount: target?.lastItemCount ?? null,
    lastError: target?.lastError ?? null,
    createdAt: target?.createdAt ?? now,
    updatedAt: now,
    deletedAt: null,
  };

  const nextList = list.filter((s) => s.id !== id);
  nextList.push(record);
  return { ok: true, value: { nextList, record } };
}

function upsertTopicIntoList(
  list: InterestTopicRecord[],
  input: TopicUpsertInput,
  now: number,
  workspaceId = DEFAULT_WORKSPACE_ID,
): StudioResult<{ nextList: InterestTopicRecord[]; record: InterestTopicRecord }> {
  const label = input.label.trim();
  if (!label) {
    return { ok: false, code: 'VALIDATION_ERROR', message: '主题名称不能为空' };
  }
  const rawQuery = input.query?.trim();
  const derivedKeywords =
    input.keywords.length > 0
      ? normalizeKeywords(input.keywords)
      : rawQuery
        ? normalizeKeywords(extractPositiveTerms(rawQuery))
        : [];
  const normalizedAuthors = (input.authors ?? []).map((a) => a.trim()).filter(Boolean);
  const normalizedJournals = (input.journals ?? []).map((j) => j.trim()).filter(Boolean);
  const keywords =
    derivedKeywords.length > 0
      ? derivedKeywords
      : normalizedAuthors.length > 0
        ? normalizeKeywords(normalizedAuthors)
        : normalizedJournals.length > 0
          ? normalizeKeywords(normalizedJournals)
          : [];
  if (keywords.length === 0) {
    return { ok: false, code: 'VALIDATION_ERROR', message: '主题至少需要 1 个非空关键词、作者或期刊' };
  }

  const scopedInputId = input.id?.trim()
    ? scopeIdForCustomWorkspace(workspaceId, input.id.trim())
    : undefined;
  const existingById = input.id
    ? list.find((t) => t.id === input.id || (scopedInputId !== undefined && t.id === scopedInputId))
    : undefined;
  const existingByLabel = !existingById
    ? list.find(
        (t) =>
          t.deletedAt === null &&
          t.polarity === input.polarity &&
          t.label.toLowerCase() === label.toLowerCase(),
      )
    : undefined;
  const target = existingById ?? existingByLabel;

  const rawId =
    target?.id ??
    input.id?.trim() ??
    `topic-${input.polarity === 'mute' ? 'mute-' : ''}${slugifyToken(label)}`;
  const id = target?.id ?? scopeIdForCustomWorkspace(workspaceId, rawId);

  const weight =
    input.polarity === 'mute' ? 0 : clamp(input.weight ?? target?.weight ?? 2.2, 0.5, 5.0);
  const muteBehavior =
    input.muteBehavior === 'demote' ? 'demote' : target?.muteBehavior ?? 'hide';
  const color: TopicColor =
    input.color && VALID_COLORS.has(input.color)
      ? input.color
      : target?.color ?? (input.polarity === 'mute' ? 'rose' : 'cyan');

  const nextQuery = input.query !== undefined ? (input.query.trim() || undefined) : target?.query;
  const nextAuthors =
    input.authors !== undefined
      ? normalizedAuthors.length > 0
        ? normalizedAuthors
        : undefined
      : target?.authors;
  const nextJournals =
    input.journals !== undefined
      ? normalizedJournals.length > 0
        ? normalizedJournals
        : undefined
      : target?.journals;
  const nextLiveFetch =
    input.polarity === 'mute'
      ? false
      : input.liveFetch !== undefined
        ? input.liveFetch
        : (target?.liveFetch ?? true);

  const record: InterestTopicRecord = {
    id,
    workspaceId,
    label,
    keywords,
    ...(nextQuery ? { query: nextQuery } : {}),
    ...(nextAuthors ? { authors: nextAuthors } : {}),
    ...(nextJournals ? { journals: nextJournals } : {}),
    liveFetch: nextLiveFetch,
    lastFetchedAt: input.lastFetchedAt !== undefined ? input.lastFetchedAt : (target?.lastFetchedAt ?? null),
    lastSeenAt: input.lastSeenAt !== undefined ? input.lastSeenAt : (target?.lastSeenAt ?? null),
    ...(input.lastFetchedIds !== undefined
      ? { lastFetchedIds: input.lastFetchedIds.slice(0, 40) }
      : target?.lastFetchedIds
        ? { lastFetchedIds: target.lastFetchedIds }
        : {}),
    polarity: input.polarity,
    weight,
    muteBehavior: input.polarity === 'mute' ? muteBehavior : 'hide',
    color,
    pinned: input.polarity === 'mute' ? false : Boolean(input.pinned ?? target?.pinned ?? false),
    createdAt: target?.createdAt ?? now,
    updatedAt: now,
    deletedAt: null,
  };

  const nextList = list.filter((t) => t.id !== id);
  nextList.push(record);
  return { ok: true, value: { nextList, record } };
}

/**
 * Pure single transactional command engine shared by BOTH InMemoryStudioRepository
 * and DexieStudioRepository so validation, soft-delete, and undo semantics never drift.
 */
function applyStudioCommand(
  current: RawStudioState,
  command: StudioCommand,
  now = Date.now(),
  workspaceId = DEFAULT_WORKSPACE_ID,
): StudioResult<{ nextState: RawStudioState; receipt: StudioCommandReceipt }> {
  const prevSources = cloneRecords(current.sources);
  const prevTopics = cloneRecords(current.topics);
  let nextSources = stampWorkspaceId(cloneRecords(current.sources), workspaceId);
  let nextTopics = stampWorkspaceId(cloneRecords(current.topics), workspaceId);
  let affectedId: string | null = null;
  let summary = '';

  switch (command.type) {
    case 'upsert_source': {
      const res = upsertSourceIntoList(nextSources, command.input, now, workspaceId);
      if (!res.ok) return res;
      nextSources = res.value.nextList;
      affectedId = res.value.record.id;
      summary = `保存信息源「${res.value.record.name}」`;
      break;
    }
    case 'toggle_source': {
      const idx = nextSources.findIndex((s) => s.id === command.id && s.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `未找到信息源 ${command.id}` };
      }
      const target = nextSources[idx];
      nextSources[idx] = { ...target, workspaceId, enabled: command.enabled, updatedAt: now };
      affectedId = target.id;
      summary = `${command.enabled ? '启用' : '关闭'}信息源「${target.name}」`;
      break;
    }
    case 'remove_source': {
      const idx = nextSources.findIndex((s) => s.id === command.id && s.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `未找到信息源 ${command.id}` };
      }
      const target = nextSources[idx];
      nextSources[idx] = { ...target, workspaceId, enabled: false, deletedAt: now, updatedAt: now };
      affectedId = target.id;
      summary = `删除信息源「${target.name}」`;
      break;
    }
    case 'upsert_topic': {
      const res = upsertTopicIntoList(nextTopics, command.input, now, workspaceId);
      if (!res.ok) return res;
      nextTopics = res.value.nextList;
      affectedId = res.value.record.id;
      summary =
        res.value.record.polarity === 'mute'
          ? `保存屏蔽词「${res.value.record.label}」`
          : `保存关注主题「${res.value.record.label}」(×${res.value.record.weight})`;
      break;
    }
    case 'remove_topic': {
      const idx = nextTopics.findIndex((t) => t.id === command.id && t.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `未找到主题 ${command.id}` };
      }
      const target = nextTopics[idx];
      nextTopics[idx] = { ...target, workspaceId, deletedAt: now, updatedAt: now };
      affectedId = target.id;
      summary = `删除主题「${target.label}」`;
      break;
    }
    case 'import_bundle': {
      if (command.mode === 'replace') {
        nextSources = nextSources.map((s) => ({ ...s, workspaceId, deletedAt: now, updatedAt: now }));
        nextTopics = nextTopics.map((t) => ({ ...t, workspaceId, deletedAt: now, updatedAt: now }));
      }
      for (const srcInput of command.bundle.sources) {
        const res = upsertSourceIntoList(nextSources, srcInput, now, workspaceId);
        if (!res.ok) return res;
        nextSources = res.value.nextList;
      }
      for (const topicInput of command.bundle.topics) {
        const res = upsertTopicIntoList(nextTopics, topicInput, now, workspaceId);
        if (!res.ok) return res;
        nextTopics = res.value.nextList;
      }
      summary = `导入配置（${command.bundle.sources.length} 源 / ${command.bundle.topics.length} 主题）`;
      break;
    }
  }

  const nextState: RawStudioState = {
    sources: nextSources,
    topics: nextTopics,
    revision: current.revision + 1,
  };
  const undoPatch: StudioUndoPatch = {
    patchId: `undo-${now}-${Math.random().toString(36).slice(2, 7)}`,
    summary,
    createdAt: now,
    previousSources: prevSources,
    previousTopics: prevTopics,
  };
  return {
    ok: true,
    value: {
      nextState,
      receipt: {
        snapshot: buildSnapshot(nextState),
        affectedId,
        undoPatch,
      },
    },
  };
}

// ============================================================================
// Adapter 1: InMemoryStudioRepository (zero-IO contract & unit testing)
// ============================================================================

function buildInitialSeedForWorkspace(
  workspaceId: string,
  discipline: DisciplineId,
  now = Date.now(),
): { sources: IntelSourceRecord[]; topics: InterestTopicRecord[] } {
  if (discipline === 'ai-cs') {
    return {
      sources: createDefaultSources(now).map((s) => ({
        ...s,
        id: scopeIdForCustomWorkspace(workspaceId, s.id),
        workspaceId,
      })),
      topics: createDefaultTopics(now).map((t) => ({
        ...t,
        id: scopeIdForCustomWorkspace(workspaceId, t.id),
        workspaceId,
      })),
    };
  }
  const bundle =
    discipline === 'github-radar'
      ? buildOnboardingBundle('github-radar', [], [], 'balanced')
      : buildOnboardingBundle('medicine', [], [], 'balanced');
  const seededState: RawStudioState = { sources: [], topics: [], revision: 0 };
  const imported = applyStudioCommand(
    seededState,
    { type: 'import_bundle', bundle, mode: 'replace' },
    now,
    workspaceId,
  );
  if (imported.ok) {
    return {
      sources: imported.value.nextState.sources,
      topics: imported.value.nextState.topics,
    };
  }
  return { sources: [], topics: [] };
}

export class InMemoryStudioRepository implements StudioRepository {
  private seeded = false;
  private state: RawStudioState = { sources: [], topics: [], revision: 0 };
  private readonly workspaceId: string;
  private readonly discipline: DisciplineId;

  constructor(opts?: { workspaceId?: string; discipline?: DisciplineId }) {
    this.workspaceId = opts?.workspaceId ?? DEFAULT_WORKSPACE_ID;
    this.discipline =
      opts?.discipline ??
      (this.workspaceId === 'medicine'
        ? 'medicine'
        : this.workspaceId === 'github-radar'
          ? 'github-radar'
          : 'ai-cs');
  }

  private ensureSeeded(): void {
    if (this.seeded) return;
    const now = Date.now();
    const init = buildInitialSeedForWorkspace(this.workspaceId, this.discipline, now);
    this.state = {
      sources: init.sources,
      topics: init.topics,
      revision: 1,
    };
    this.seeded = true;
  }

  async loadProfile(): Promise<StudioProfileSnapshot> {
    this.ensureSeeded();
    return buildSnapshot(this.state);
  }

  async execute(command: StudioCommand): Promise<StudioResult<StudioCommandReceipt>> {
    this.ensureSeeded();
    const res = applyStudioCommand(this.state, command, Date.now(), this.workspaceId);
    if (!res.ok) return res;
    this.state = res.value.nextState;
    return { ok: true, value: res.value.receipt };
  }

  async undo(patch: StudioUndoPatch): Promise<StudioResult<StudioProfileSnapshot>> {
    this.ensureSeeded();
    this.state = {
      sources: stampWorkspaceId(cloneRecords(patch.previousSources), this.workspaceId),
      topics: stampWorkspaceId(cloneRecords(patch.previousTopics), this.workspaceId),
      revision: this.state.revision + 1,
    };
    return { ok: true, value: buildSnapshot(this.state) };
  }

  async recordFetchTelemetry(
    sourceId: string,
    telemetry: { fetchedAt: number; itemCount: number | null; error: string | null },
  ): Promise<void> {
    await this.recordFetchTelemetryBatch([{ sourceId, ...telemetry }]);
  }

  async recordFetchTelemetryBatch(
    entries: Array<{
      sourceId: string;
      fetchedAt: number;
      itemCount: number | null;
      error: string | null;
    }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    this.ensureSeeded();
    const byId = new Map(entries.map((e) => [e.sourceId, e]));
    this.state.sources = this.state.sources.map((s) => {
      const t = byId.get(s.id);
      return t
        ? {
            ...s,
            lastFetchedAt: t.fetchedAt,
            lastItemCount: t.itemCount,
            lastError: t.error,
          }
        : s;
    });
  }
}

// ============================================================================
// Adapter 2: DexieStudioRepository (workspace-scoped IndexedDB v6)
// ============================================================================

type StudioChangeListener = (snapshot: StudioProfileSnapshot, workspaceId?: string) => void;
const changeListeners = new Set<StudioChangeListener>();

export function subscribeStudioProfileChanges(listener: StudioChangeListener): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

function notifyStudioChange(snapshot: StudioProfileSnapshot, workspaceId: string): void {
  for (const fn of changeListeners) {
    try {
      fn(snapshot, workspaceId);
    } catch {
      // ignore subscriber errors
    }
  }
}

export class DexieStudioRepository implements StudioRepository {
  private readonly resolveWorkspaceId: () => string;

  constructor(workspaceId?: string | (() => string)) {
    this.resolveWorkspaceId =
      typeof workspaceId === 'function'
        ? workspaceId
        : workspaceId
          ? () => workspaceId
          : () => getActiveWorkspaceId();
  }

  private seededKey(wsId: string): string {
    return wsId === DEFAULT_WORKSPACE_ID ? SEEDED_SETTING_KEY : `${SEEDED_SETTING_KEY}::${wsId}`;
  }

  private revisionKey(wsId: string): string {
    return wsId === DEFAULT_WORKSPACE_ID ? REVISION_SETTING_KEY : `${REVISION_SETTING_KEY}::${wsId}`;
  }

  private async resolveDiscipline(wsId: string): Promise<DisciplineId> {
    if (wsId === 'medicine') return 'medicine';
    if (wsId === 'github-radar') return 'github-radar';
    if (wsId === 'ai-cs') return 'ai-cs';
    const ws = await db.workspaces.get(wsId);
    if (ws?.discipline === 'medicine') return 'medicine';
    if (ws?.discipline === 'github-radar') return 'github-radar';
    return 'ai-cs';
  }

  private async readRawState(wsId: string): Promise<RawStudioState> {
    const [seededRow, revRow, allSources, allTopics] = await Promise.all([
      db.settings.get(this.seededKey(wsId)),
      db.settings.get(this.revisionKey(wsId)),
      db.intelSources.toArray(),
      db.interestTopics.toArray(),
    ]);

    const sources = allSources.filter((s) => (s.workspaceId ?? DEFAULT_WORKSPACE_ID) === wsId);
    const topics = allTopics.filter((t) => (t.workspaceId ?? DEFAULT_WORKSPACE_ID) === wsId);

    if (!seededRow?.value && sources.length === 0 && topics.length === 0) {
      const now = Date.now();
      const discipline = await this.resolveDiscipline(wsId);
      const init = buildInitialSeedForWorkspace(wsId, discipline, now);
      await db.transaction('rw', [db.intelSources, db.interestTopics, db.settings], async () => {
        if (init.sources.length > 0) await db.intelSources.bulkPut(init.sources);
        if (init.topics.length > 0) await db.interestTopics.bulkPut(init.topics);
        await db.settings.bulkPut([
          { key: this.seededKey(wsId), value: true },
          { key: this.revisionKey(wsId), value: 1 },
        ]);
      });
      return { sources: init.sources, topics: init.topics, revision: 1 };
    }

    // One-time cleanup: remove deprecated built-in math-formal sources/topics from existing github-radar workspaces
    const mathCleanupKey = `studio_prune_math_formal_v1::${wsId}`;
    const mathCleanupDone = await db.settings.get(mathCleanupKey);
    if (!mathCleanupDone?.value) {
      const legacyMathSourceIds = new Set([
        'gh-src-query-math-formal',
        'gh-src-tex-math',
        'gh-src-trending-lean',
        'ob-gh-query-math-formal',
        'ob-gh-trending-lean',
      ]);
      const legacyMathTopicLabels = new Set(['Lean 4 / 形式化数学', '数学与物理论文仓']);
      const now = Date.now();
      let changed = false;
      const cleanedSources = sources.map((s) => {
        if (s.deletedAt === null && (legacyMathSourceIds.has(s.id) || s.id.endsWith('::gh-src-query-math-formal') || s.id.includes('math-formal'))) {
          changed = true;
          return { ...s, enabled: false, deletedAt: now, updatedAt: now };
        }
        return s;
      });
      const cleanedTopics = topics.map((t) => {
        if (t.deletedAt === null && legacyMathTopicLabels.has(t.label)) {
          changed = true;
          return { ...t, deletedAt: now, updatedAt: now };
        }
        return t;
      });
      await db.transaction('rw', [db.intelSources, db.interestTopics, db.settings], async () => {
        if (changed) {
          if (cleanedSources.length > 0) await db.intelSources.bulkPut(cleanedSources);
          if (cleanedTopics.length > 0) await db.interestTopics.bulkPut(cleanedTopics);
        }
        await db.settings.put({ key: mathCleanupKey, value: true });
      });
      if (changed) {
        const revision = typeof revRow?.value === 'number' ? revRow.value : 1;
        return { sources: cleanedSources, topics: cleanedTopics, revision };
      }
    }

    const revision = typeof revRow?.value === 'number' ? revRow.value : 1;
    return { sources, topics, revision };
  }

  private async writeRawState(wsId: string, next: RawStudioState): Promise<void> {
    const stampedSources = stampWorkspaceId(next.sources, wsId);
    const stampedTopics = stampWorkspaceId(next.topics, wsId);
    await db.transaction('rw', [db.intelSources, db.interestTopics, db.settings], async () => {
      // Strictly workspace-scoped delete (NEVER table-wide clear!)
      await db.intelSources.where('workspaceId').equals(wsId).delete();
      await db.interestTopics.where('workspaceId').equals(wsId).delete();
      if (wsId === DEFAULT_WORKSPACE_ID) {
        await db.intelSources.filter((r) => !r.workspaceId).delete();
        await db.interestTopics.filter((r) => !r.workspaceId).delete();
      }
      if (stampedSources.length > 0) {
        await db.intelSources.bulkPut(stampedSources);
      }
      if (stampedTopics.length > 0) {
        await db.interestTopics.bulkPut(stampedTopics);
      }
      await db.settings.bulkPut([
        { key: this.seededKey(wsId), value: true },
        { key: this.revisionKey(wsId), value: next.revision },
      ]);
    });
  }

  async loadProfile(): Promise<StudioProfileSnapshot> {
    const wsId = this.resolveWorkspaceId();
    const raw = await this.readRawState(wsId);
    return buildSnapshot(raw);
  }

  async execute(command: StudioCommand): Promise<StudioResult<StudioCommandReceipt>> {
    const wsId = this.resolveWorkspaceId();
    const current = await this.readRawState(wsId);
    const res = applyStudioCommand(current, command, Date.now(), wsId);
    if (!res.ok) return res;
    await this.writeRawState(wsId, res.value.nextState);
    notifyStudioChange(res.value.receipt.snapshot, wsId);
    return { ok: true, value: res.value.receipt };
  }

  async undo(patch: StudioUndoPatch): Promise<StudioResult<StudioProfileSnapshot>> {
    const wsId = this.resolveWorkspaceId();
    const current = await this.readRawState(wsId);
    const nextState: RawStudioState = {
      sources: stampWorkspaceId(cloneRecords(patch.previousSources), wsId),
      topics: stampWorkspaceId(cloneRecords(patch.previousTopics), wsId),
      revision: current.revision + 1,
    };
    await this.writeRawState(wsId, nextState);
    const snap = buildSnapshot(nextState);
    notifyStudioChange(snap, wsId);
    return { ok: true, value: snap };
  }

  async recordFetchTelemetry(
    sourceId: string,
    telemetry: { fetchedAt: number; itemCount: number | null; error: string | null },
  ): Promise<void> {
    await this.recordFetchTelemetryBatch([{ sourceId, ...telemetry }]);
  }

  async recordFetchTelemetryBatch(
    entries: Array<{
      sourceId: string;
      fetchedAt: number;
      itemCount: number | null;
      error: string | null;
    }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    const wsId = this.resolveWorkspaceId();
    const existing = await db.intelSources.bulkGet(entries.map((e) => e.sourceId));
    const updates: IntelSourceRecord[] = [];
    for (let i = 0; i < entries.length; i++) {
      const row = existing[i];
      const telemetry = entries[i];
      if (!row || (row.workspaceId ?? DEFAULT_WORKSPACE_ID) !== wsId) continue;
      updates.push({
        ...row,
        workspaceId: wsId,
        lastFetchedAt: telemetry.fetchedAt,
        lastItemCount: telemetry.itemCount,
        lastError: telemetry.error,
      });
    }
    if (updates.length === 0) return;
    await db.intelSources.bulkPut(updates);
    const snap = await this.loadProfile();
    notifyStudioChange(snap, wsId);
  }
}

export function getStudioRepositoryForWorkspace(workspaceId: string): StudioRepository {
  return new DexieStudioRepository(workspaceId);
}

export const defaultStudioRepository: StudioRepository = new DexieStudioRepository();
