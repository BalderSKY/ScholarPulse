import { useEffect, useState } from 'react';
import Dexie, { liveQuery, type Table } from 'dexie';
import { DEFAULT_RANKING_WEIGHTS } from './ranking';
import type {
  AgentAuditLogRecord,
  IntelSourceRecord,
  InterestTopicRecord,
  LabExtensionRecord,
  ReadingQueueRecord,
  ReadingSessionRecord,
  StructuredNoteRecord,
  WorkspaceRecord,
} from '../studio/contracts';
import type {
  ByokSettings,
  ChatMessage,
  DailyPushSettings,
  DataSourceSettings,
  DeepLSettings,
  GitHubTokenSettings,
  IndexPaperSummary,
  KnowledgeEdge,
  KnowledgeNode,
  KnowledgeTreeRecord,
  LearningMapRecord,
  PaperItem,
  PaperLinks,
  PaperMetrics,
  ReaderPreferences,
  SavedApiProfilesMap,
} from '../types/paper';

export interface BookmarkRecord {
  paperId: string;
  date: string;
  title_zh: string;
  title_en: string;
  one_liner_zh: string;
  tags: string[];
  metrics: PaperMetrics;
  links: PaperLinks;
  createdAt: number;
}

export interface ReadStateRecord {
  paperId: string;
  date: string;
  title_zh: string;
  title_en: string;
  one_liner_zh: string;
  isRead: boolean;
  progress: number;
  readAt: number;
}

export interface NoteRecord {
  paperId: string;
  date: string;
  title_zh: string;
  title_en: string;
  content: string;
  updatedAt: number;
}

export interface ChatHistoryRecord {
  paperId: string;
  messages: ChatMessage[];
  updatedAt: number;
}

export interface SettingRecord {
  key: string;
  value: unknown;
}

export interface TranslationRecord {
  id: string;
  paperId: string;
  blockHash: string;
  zh: string;
  source: 'preset' | 'free_nmt' | 'deepl' | 'byok';
  updatedAt: number;
}

export interface CachedPaperRecord {
  id: string;
  workspaceId?: string;
  date: string;
  paper: PaperItem;
  markdown: string | null;
  source: 'live_hf' | 'imported_arxiv' | 'remote_static' | 'live_custom' | 'live_biomed' | 'imported_pmid';
  updatedAt: number;
}

export interface LocalBackupPayload {
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  exportedAt: string;
  apiKeyRedacted?: boolean;
  bookmarks: BookmarkRecord[];
  readStates: ReadStateRecord[];
  notes: NoteRecord[];
  chatHistories: ChatHistoryRecord[];
  settings: SettingRecord[];
  translations?: TranslationRecord[];
  learningMaps?: LearningMapRecord[];
  knowledgeTrees?: KnowledgeTreeRecord[];
  cachedPapers?: CachedPaperRecord[];
  intelSources?: IntelSourceRecord[];
  interestTopics?: InterestTopicRecord[];
  structuredNotes?: StructuredNoteRecord[];
  readingQueue?: ReadingQueueRecord[];
  readingSessions?: ReadingSessionRecord[];
  workspaces?: WorkspaceRecord[];
  agentAuditLogs?: AgentAuditLogRecord[];
  labExtensions?: LabExtensionRecord[];
}

export const DEFAULT_READER_PREFS: ReaderPreferences = {
  theme: 'light',
  fontSize: 'M',
  ttsRate: 1,
  bilingualMode: 'original',
  translationEngine: 'free_nmt',
  language: 'zh',
  translateFeedTitles: true,
  rankingPreset: 'balanced',
  rankingWeights: { ...DEFAULT_RANKING_WEIGHTS },
};

export const DEFAULT_BYOK_SETTINGS: ByokSettings = {
  apiBaseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
};

export const DEFAULT_DEEPL_SETTINGS: DeepLSettings = {
  apiKey: '',
};

export const DEFAULT_DATA_SOURCE_SETTINGS: DataSourceSettings = {
  remoteBaseUrl: '',
  preferLiveHf: true,
  lastSyncedAt: null,
};

export function convertLegacyMapToTree(legacy: LearningMapRecord): KnowledgeTreeRecord {
  const stageDepth: Record<string, number> = {
    frontier: 0,
    core: 1,
    foundation: 2,
  };
  const nodes: KnowledgeNode[] = legacy.nodes.map((n, idx) => ({
    id: n.id,
    type: n.paperId ? 'paper' : idx === 0 ? 'target' : 'paper',
    depth: stageDepth[n.stage] ?? 1,
    title_zh: n.title_zh,
    title_en: n.title_en,
    summary: n.summary,
    prerequisite_why: n.why_here,
    tags: n.tags ?? [],
    year: n.year ?? null,
    arxivId: n.paperId ?? null,
    localPaperId: n.paperId ?? null,
    verificationStatus: n.paperId ? 'local' : 'unverified',
    externalUrl: n.externalUrl ?? null,
  }));
  const edges: KnowledgeEdge[] = legacy.edges.map((e) => ({
    from: e.from,
    to: e.to,
    relation: 'builds_on',
    label: e.label ?? '前置',
    causal_note: e.label ?? '由旧版学习地图迁移',
  }));
  const maxDepth = nodes.reduce((acc, n) => Math.max(acc, n.depth), 0);
  return {
    id: legacy.id,
    rootPaperId: null,
    topic: legacy.topic,
    mode: legacy.mode === 'byok' ? 'agent_byok' : 'offline_anatomy',
    maxDepth,
    nodes,
    edges,
    masteredNodeIds: legacy.masteredNodeIds ?? [],
    agentTrace: [],
    createdAt: legacy.createdAt,
    updatedAt: legacy.updatedAt,
  };
}

class PaperPulseDB extends Dexie {
  bookmarks!: Table<BookmarkRecord, string>;
  readStates!: Table<ReadStateRecord, string>;
  notes!: Table<NoteRecord, string>;
  chatHistories!: Table<ChatHistoryRecord, string>;
  settings!: Table<SettingRecord, string>;
  translations!: Table<TranslationRecord, string>;
  learningMaps!: Table<LearningMapRecord, string>;
  cachedPapers!: Table<CachedPaperRecord, string>;
  knowledgeTrees!: Table<KnowledgeTreeRecord, string>;
  intelSources!: Table<IntelSourceRecord, string>;
  interestTopics!: Table<InterestTopicRecord, string>;
  structuredNotes!: Table<StructuredNoteRecord, string>;
  readingQueue!: Table<ReadingQueueRecord, string>;
  readingSessions!: Table<ReadingSessionRecord, string>;
  workspaces!: Table<WorkspaceRecord, string>;
  agentAuditLogs!: Table<AgentAuditLogRecord, string>;
  labExtensions!: Table<LabExtensionRecord, string>;

  constructor() {
    super('hf-paper-pulse-db');
    this.version(1).stores({
      bookmarks: '&paperId, createdAt, date',
      readStates: '&paperId, readAt, progress',
      notes: '&paperId, updatedAt',
      chatHistories: '&paperId, updatedAt',
      settings: '&key',
    });
    this.version(2).stores({
      bookmarks: '&paperId, createdAt, date',
      readStates: '&paperId, readAt, progress',
      notes: '&paperId, updatedAt',
      chatHistories: '&paperId, updatedAt',
      settings: '&key',
      translations: '&id, paperId, updatedAt',
      learningMaps: '&id, updatedAt',
    });
    this.version(3)
      .stores({
        bookmarks: '&paperId, createdAt, date',
        readStates: '&paperId, readAt, progress',
        notes: '&paperId, updatedAt',
        chatHistories: '&paperId, updatedAt',
        settings: '&key',
        translations: '&id, paperId, updatedAt',
        learningMaps: '&id, updatedAt',
        cachedPapers: '&id, date, source, updatedAt',
        knowledgeTrees: '&id, rootPaperId, updatedAt',
      })
      .upgrade(async (tx) => {
        const legacyMaps = await tx.table<LearningMapRecord>('learningMaps').toArray();
        if (legacyMaps.length > 0) {
          const trees = legacyMaps.map(convertLegacyMapToTree);
          await tx.table<KnowledgeTreeRecord>('knowledgeTrees').bulkPut(trees);
        }
      });
    this.version(4).stores({
      bookmarks: '&paperId, createdAt, date',
      readStates: '&paperId, readAt, progress',
      notes: '&paperId, updatedAt',
      chatHistories: '&paperId, updatedAt',
      settings: '&key',
      translations: '&id, paperId, updatedAt',
      learningMaps: '&id, updatedAt',
      cachedPapers: '&id, date, source, updatedAt',
      knowledgeTrees: '&id, rootPaperId, updatedAt',
      intelSources: '&id, kind, enabled, updatedAt, deletedAt',
      interestTopics: '&id, polarity, pinned, updatedAt, deletedAt',
    });
    this.version(5).stores({
      bookmarks: '&paperId, createdAt, date',
      readStates: '&paperId, readAt, progress',
      notes: '&paperId, updatedAt',
      chatHistories: '&paperId, updatedAt',
      settings: '&key',
      translations: '&id, paperId, updatedAt',
      learningMaps: '&id, updatedAt',
      cachedPapers: '&id, date, source, updatedAt',
      knowledgeTrees: '&id, rootPaperId, updatedAt',
      intelSources: '&id, kind, enabled, updatedAt, deletedAt',
      interestTopics: '&id, polarity, pinned, updatedAt, deletedAt',
      structuredNotes: '&id, kind, paperId, pinned, updatedAt, deletedAt',
      readingQueue: '&paperId, status, lastReadAt, updatedAt, deletedAt',
      readingSessions: '&id, paperId, day, startedAt, deletedAt',
    });
    this.version(6)
      .stores({
        bookmarks: '&paperId, createdAt, date',
        readStates: '&paperId, readAt, progress',
        notes: '&paperId, updatedAt',
        chatHistories: '&paperId, updatedAt',
        settings: '&key',
        translations: '&id, paperId, updatedAt',
        learningMaps: '&id, updatedAt',
        cachedPapers: '&id, workspaceId, date, source, updatedAt',
        knowledgeTrees: '&id, rootPaperId, updatedAt',
        intelSources: '&id, workspaceId, kind, enabled, updatedAt, deletedAt',
        interestTopics: '&id, workspaceId, polarity, pinned, updatedAt, deletedAt',
        structuredNotes: '&id, workspaceId, kind, paperId, pinned, updatedAt, deletedAt',
        readingQueue: '&paperId, workspaceId, status, lastReadAt, updatedAt, deletedAt',
        readingSessions: '&id, workspaceId, paperId, day, startedAt, deletedAt',
        workspaces: '&id, discipline, updatedAt, deletedAt',
        agentAuditLogs: '&id, workspaceId, tool, decision, createdAt',
      })
      .upgrade(async (tx) => {
        // Idempotent zero-loss backfill: assign all pre-v6 records to 'ai-cs' workspace
        const scopedTables = [
          'cachedPapers',
          'intelSources',
          'interestTopics',
          'structuredNotes',
          'readingQueue',
          'readingSessions',
        ];
        for (const tableName of scopedTables) {
          await tx
            .table(tableName)
            .toCollection()
            .modify((row: { workspaceId?: string }) => {
              if (!row.workspaceId) {
                row.workspaceId = 'ai-cs';
              }
            });
        }
      });
    this.version(7).stores({
      bookmarks: '&paperId, createdAt, date',
      readStates: '&paperId, readAt, progress',
      notes: '&paperId, updatedAt',
      chatHistories: '&paperId, updatedAt',
      settings: '&key',
      translations: '&id, paperId, updatedAt',
      learningMaps: '&id, updatedAt',
      cachedPapers: '&id, workspaceId, date, source, updatedAt',
      knowledgeTrees: '&id, rootPaperId, updatedAt',
      intelSources: '&id, workspaceId, kind, enabled, updatedAt, deletedAt',
      interestTopics: '&id, workspaceId, polarity, pinned, updatedAt, deletedAt',
      structuredNotes: '&id, workspaceId, kind, paperId, pinned, updatedAt, deletedAt',
      readingQueue: '&paperId, workspaceId, status, lastReadAt, updatedAt, deletedAt',
      readingSessions: '&id, workspaceId, paperId, day, startedAt, deletedAt',
      workspaces: '&id, discipline, updatedAt, deletedAt',
      agentAuditLogs: '&id, workspaceId, tool, decision, createdAt',
      labExtensions: '&id, workspaceId, kind, enabled, pinnedTo, deletedAt, updatedAt',
    });
  }
}

export const db = new PaperPulseDB();

export function useLiveQuery<T>(
  querier: () => Promise<T> | T,
  deps: readonly unknown[],
  defaultValue: T,
): T {
  const [value, setValue] = useState<T>(defaultValue);

  useEffect(() => {
    let active = true;
    const subscription = liveQuery(querier).subscribe({
      next: (result) => {
        if (active) setValue(result);
      },
      error: (err) => {
        console.error('[PaperPulseDB] liveQuery error:', err);
      },
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return value;
}

type PaperLike = IndexPaperSummary | PaperItem;

function getOneLiner(paper: PaperLike): string {
  return 'one_liner_zh' in paper ? paper.one_liner_zh : paper.study_card.one_liner_zh;
}

export async function toggleBookmark(paper: PaperLike): Promise<boolean> {
  const existing = await db.bookmarks.get(paper.id);
  if (existing) {
    await db.bookmarks.delete(paper.id);
    return false;
  }
  await db.bookmarks.put({
    paperId: paper.id,
    date: paper.date,
    title_zh: paper.title_zh,
    title_en: paper.title_en,
    one_liner_zh: getOneLiner(paper),
    tags: paper.tags,
    metrics: paper.metrics,
    links: paper.links,
    createdAt: Date.now(),
  });
  return true;
}

export async function markPaperRead(
  paper: PaperLike,
  progress?: number,
  isRead = true,
): Promise<void> {
  const existing = await db.readStates.get(paper.id);
  const clampedProgress =
    typeof progress === 'number'
      ? Math.max(0, Math.min(100, Math.round(progress)))
      : existing?.progress ?? 0;

  await db.readStates.put({
    paperId: paper.id,
    date: paper.date,
    title_zh: paper.title_zh,
    title_en: paper.title_en,
    one_liner_zh: getOneLiner(paper),
    isRead: isRead || Boolean(existing?.isRead),
    progress: clampedProgress,
    readAt: Date.now(),
  });
}

export async function setPaperReadState(paper: PaperLike, isRead: boolean): Promise<void> {
  if (!isRead) {
    await db.readStates.delete(paper.id);
    return;
  }
  const existing = await db.readStates.get(paper.id);
  await db.readStates.put({
    paperId: paper.id,
    date: paper.date,
    title_zh: paper.title_zh,
    title_en: paper.title_en,
    one_liner_zh: getOneLiner(paper),
    isRead: true,
    progress: existing?.progress ?? 100,
    readAt: Date.now(),
  });
}

export async function savePaperNote(paper: PaperLike, content: string): Promise<void> {
  const trimmed = content;
  if (!trimmed.trim()) {
    await db.notes.delete(paper.id);
    return;
  }
  await db.notes.put({
    paperId: paper.id,
    date: paper.date,
    title_zh: paper.title_zh,
    title_en: paper.title_en,
    content: trimmed,
    updatedAt: Date.now(),
  });
}

export async function saveChatHistory(paperId: string, messages: ChatMessage[]): Promise<void> {
  await db.chatHistories.put({
    paperId,
    messages,
    updatedAt: Date.now(),
  });
}

export async function clearChatHistory(paperId: string): Promise<void> {
  await db.chatHistories.delete(paperId);
}

export async function getReaderPrefs(): Promise<ReaderPreferences> {
  const row = await db.settings.get('readerPrefs');
  if (row && typeof row.value === 'object' && row.value !== null) {
    return { ...DEFAULT_READER_PREFS, ...(row.value as Partial<ReaderPreferences>) };
  }
  return DEFAULT_READER_PREFS;
}

export async function saveReaderPrefs(partial: Partial<ReaderPreferences>): Promise<ReaderPreferences> {
  const current = await getReaderPrefs();
  const next: ReaderPreferences = { ...current, ...partial };
  await db.settings.put({ key: 'readerPrefs', value: next });
  return next;
}

export async function getByokSettings(): Promise<ByokSettings> {
  const row = await db.settings.get('byok');
  if (row && typeof row.value === 'object' && row.value !== null) {
    return { ...DEFAULT_BYOK_SETTINGS, ...(row.value as Partial<ByokSettings>) };
  }
  return DEFAULT_BYOK_SETTINGS;
}

export async function saveByokSettings(settings: ByokSettings): Promise<ByokSettings> {
  const normalized: ByokSettings = {
    apiBaseUrl: settings.apiBaseUrl.trim() || DEFAULT_BYOK_SETTINGS.apiBaseUrl,
    apiKey: settings.apiKey.trim(),
    model: settings.model.trim() || DEFAULT_BYOK_SETTINGS.model,
  };
  await db.settings.put({ key: 'byok', value: normalized });
  return normalized;
}

export async function getSavedApiProfiles(): Promise<SavedApiProfilesMap> {
  const row = await db.settings.get('savedApiProfiles');
  if (row && typeof row.value === 'object' && row.value !== null && !Array.isArray(row.value)) {
    return row.value as SavedApiProfilesMap;
  }
  return {};
}

export async function saveApiProfile(
  presetId: string,
  settings: ByokSettings,
): Promise<SavedApiProfilesMap> {
  const cleanId = presetId.trim();
  const current = await getSavedApiProfiles();
  if (!cleanId) return current;
  const next: SavedApiProfilesMap = {
    ...current,
    [cleanId]: {
      apiBaseUrl: settings.apiBaseUrl.trim(),
      apiKey: settings.apiKey.trim(),
      model: settings.model.trim(),
    },
  };
  await db.settings.put({ key: 'savedApiProfiles', value: next });
  return next;
}

export const DEFAULT_DAILY_PUSH_SETTINGS: DailyPushSettings = {
  enabled: false,
  time: '08:30',
  secondTime: null,
  includeWeekends: true,
  workspaceId: 'all',
  minScore: 7.2,
  maxItems: 5,
  localNotificationEnabled: true,
  ntfyUrl: '',
  ntfyToken: '',
  barkUrl: '',
  feishuWebhookUrl: '',
  feishuSecret: '',
  dingtalkWebhookUrl: '',
  dingtalkSecret: '',
  wecomWebhookUrl: '',
  customWebhookUrl: '',
  customWebhookSecret: '',
  pwaBaseUrl: '',
  lastPushedAt: null,
  lastPushedDay: null,
};

function sanitizePushTime(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return fallback;
  }
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export async function getDailyPushSettings(): Promise<DailyPushSettings> {
  const row = await db.settings.get('dailyPush');
  if (row && typeof row.value === 'object' && row.value !== null) {
    const incoming = row.value as Partial<DailyPushSettings>;
    return {
      ...DEFAULT_DAILY_PUSH_SETTINGS,
      ...incoming,
      time: sanitizePushTime(incoming.time, DEFAULT_DAILY_PUSH_SETTINGS.time),
      secondTime: incoming.secondTime ? sanitizePushTime(incoming.secondTime, '20:30') : null,
      minScore:
        typeof incoming.minScore === 'number' && Number.isFinite(incoming.minScore)
          ? Math.max(0, Math.min(10, Math.round(incoming.minScore * 10) / 10))
          : DEFAULT_DAILY_PUSH_SETTINGS.minScore,
      maxItems:
        typeof incoming.maxItems === 'number' && Number.isFinite(incoming.maxItems)
          ? Math.max(1, Math.min(10, Math.round(incoming.maxItems)))
          : DEFAULT_DAILY_PUSH_SETTINGS.maxItems,
    };
  }
  return DEFAULT_DAILY_PUSH_SETTINGS;
}

export async function saveDailyPushSettings(
  partial: Partial<DailyPushSettings>,
): Promise<DailyPushSettings> {
  const current = await getDailyPushSettings();
  const next: DailyPushSettings = {
    ...current,
    ...partial,
    time: sanitizePushTime(partial.time ?? current.time, DEFAULT_DAILY_PUSH_SETTINGS.time),
    secondTime:
      partial.secondTime !== undefined
        ? partial.secondTime
          ? sanitizePushTime(partial.secondTime, '20:30')
          : null
        : current.secondTime,
    minScore: Math.max(
      0,
      Math.min(10, Math.round((partial.minScore ?? current.minScore) * 10) / 10),
    ),
    maxItems: Math.max(1, Math.min(10, Math.round(partial.maxItems ?? current.maxItems))),
    ntfyUrl: (partial.ntfyUrl ?? current.ntfyUrl).trim(),
    ntfyToken: (partial.ntfyToken ?? current.ntfyToken).trim(),
    barkUrl: (partial.barkUrl ?? current.barkUrl).trim(),
    feishuWebhookUrl: (partial.feishuWebhookUrl ?? current.feishuWebhookUrl).trim(),
    feishuSecret: (partial.feishuSecret ?? current.feishuSecret).trim(),
    dingtalkWebhookUrl: (partial.dingtalkWebhookUrl ?? current.dingtalkWebhookUrl).trim(),
    dingtalkSecret: (partial.dingtalkSecret ?? current.dingtalkSecret).trim(),
    wecomWebhookUrl: (partial.wecomWebhookUrl ?? current.wecomWebhookUrl).trim(),
    customWebhookUrl: (partial.customWebhookUrl ?? current.customWebhookUrl).trim(),
    customWebhookSecret: (partial.customWebhookSecret ?? current.customWebhookSecret).trim(),
    pwaBaseUrl: (partial.pwaBaseUrl ?? current.pwaBaseUrl).trim().replace(/\/+$/, ''),
  };
  await db.settings.put({ key: 'dailyPush', value: next });
  return next;
}

export async function getDeepLSettings(): Promise<DeepLSettings> {
  const row = await db.settings.get('deepl');
  if (row && typeof row.value === 'object' && row.value !== null) {
    return { ...DEFAULT_DEEPL_SETTINGS, ...(row.value as Partial<DeepLSettings>) };
  }
  return DEFAULT_DEEPL_SETTINGS;
}

export async function saveDeepLSettings(settings: DeepLSettings): Promise<DeepLSettings> {
  const normalized: DeepLSettings = {
    apiKey: settings.apiKey.trim(),
  };
  await db.settings.put({ key: 'deepl', value: normalized });
  return normalized;
}

export const DEFAULT_GITHUB_TOKEN_SETTINGS: GitHubTokenSettings = { token: '' };

export async function getGitHubTokenSettings(): Promise<GitHubTokenSettings> {
  const row = await db.settings.get('githubToken');
  if (row && typeof row.value === 'object' && row.value !== null) {
    return { ...DEFAULT_GITHUB_TOKEN_SETTINGS, ...(row.value as Partial<GitHubTokenSettings>) };
  }
  return DEFAULT_GITHUB_TOKEN_SETTINGS;
}

export async function saveGitHubTokenSettings(
  settings: GitHubTokenSettings,
): Promise<GitHubTokenSettings> {
  const normalized: GitHubTokenSettings = {
    token: settings.token.trim(),
  };
  await db.settings.put({ key: 'githubToken', value: normalized });
  return normalized;
}

export async function getDataSourceSettings(): Promise<DataSourceSettings> {
  const row = await db.settings.get('dataSource');
  if (row && typeof row.value === 'object' && row.value !== null) {
    return { ...DEFAULT_DATA_SOURCE_SETTINGS, ...(row.value as Partial<DataSourceSettings>) };
  }
  return DEFAULT_DATA_SOURCE_SETTINGS;
}

export async function saveDataSourceSettings(
  partial: Partial<DataSourceSettings>,
): Promise<DataSourceSettings> {
  const current = await getDataSourceSettings();
  const next: DataSourceSettings = {
    ...current,
    ...partial,
    remoteBaseUrl: (partial.remoteBaseUrl ?? current.remoteBaseUrl).trim().replace(/\/+$/, ''),
  };
  await db.settings.put({ key: 'dataSource', value: next });
  return next;
}

export async function getPaperTranslations(paperId: string): Promise<Record<string, string>> {
  const rows = await db.translations.where('paperId').equals(paperId).toArray();
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.blockHash] = row.zh;
  }
  return map;
}

export async function savePaperTranslations(
  paperId: string,
  entries: Array<{ blockHash: string; zh: string; source: 'preset' | 'free_nmt' | 'deepl' | 'byok' }>,
): Promise<void> {
  if (entries.length === 0) return;
  const now = Date.now();
  await db.translations.bulkPut(
    entries.map((entry) => ({
      id: `${paperId}::${entry.blockHash}`,
      paperId,
      blockHash: entry.blockHash,
      zh: entry.zh,
      source: entry.source,
      updatedAt: now,
    })),
  );
}

export async function clearPaperTranslations(paperId: string): Promise<void> {
  await db.translations.where('paperId').equals(paperId).delete();
}

export type CachedPaperMetaRecord = Omit<CachedPaperRecord, 'markdown'>;

interface WorkspaceCachedMetaEntry {
  totalCount: number;
  rows: CachedPaperMetaRecord[];
}

const cachedMetaByWorkspace = new Map<string, WorkspaceCachedMetaEntry>();

export function invalidateCachedPapersMetaCache(workspaceId?: string): void {
  if (workspaceId) {
    cachedMetaByWorkspace.delete(workspaceId);
  } else {
    cachedMetaByWorkspace.clear();
  }
}

export async function saveCachedPapers(records: CachedPaperRecord[]): Promise<void> {
  if (records.length === 0) return;
  // Preserve already-downloaded full-text markdown when metadata refreshes pass markdown: null/''
  const existingRows = await db.cachedPapers.bulkGet(records.map((r) => r.id));
  const merged = records.map((rec, idx) => {
    const prev = existingRows[idx];
    const hasIncomingMd = Boolean(rec.markdown && rec.markdown.trim().length > 0);
    const hasPrevGoodMd = Boolean(
      prev?.markdown &&
        prev.markdown.trim().length > 0 &&
        !/^\s*(?:<!doctype\s+html|<html\b)/i.test(prev.markdown),
    );
    if (!hasIncomingMd && hasPrevGoodMd && prev) {
      return {
        ...rec,
        paper: { ...rec.paper, content_source: prev.paper.content_source },
        markdown: prev.markdown,
      };
    }
    return rec;
  });
  await db.cachedPapers.bulkPut(merged);
  invalidateCachedPapersMetaCache();
}

export async function getCachedPaper(paperId: string): Promise<CachedPaperRecord | undefined> {
  return db.cachedPapers.get(paperId);
}

export async function getAllCachedPapers(): Promise<CachedPaperRecord[]> {
  return db.cachedPapers.toArray();
}

export async function getCachedPaperMetasForWorkspace(
  workspaceId: string,
  force = false,
): Promise<CachedPaperMetaRecord[]> {
  const totalCount = await db.cachedPapers.count();
  const cached = cachedMetaByWorkspace.get(workspaceId);
  if (!force && cached && cached.totalCount === totalCount) {
    return cached.rows;
  }
  const rows: CachedPaperMetaRecord[] = [];
  // WHY: Strip multi-hundred-KB markdown blobs at cursor time and memoize per workspace
  // so Feed loading and date switching stay sub-millisecond instead of deserializing MBs from IDB.
  if (workspaceId === 'ai-cs') {
    await db.cachedPapers.each((row) => {
      if ((row.workspaceId ?? 'ai-cs') !== 'ai-cs') return;
      const { markdown: _drop, ...meta } = row;
      rows.push(meta);
    });
  } else {
    await db.cachedPapers
      .where('workspaceId')
      .equals(workspaceId)
      .each((row) => {
        const { markdown: _drop, ...meta } = row;
        rows.push(meta);
      });
  }
  cachedMetaByWorkspace.set(workspaceId, { totalCount, rows });
  return rows;
}

export async function saveKnowledgeTree(tree: KnowledgeTreeRecord): Promise<void> {
  await db.knowledgeTrees.put({
    ...tree,
    updatedAt: Date.now(),
  });
}

export async function getKnowledgeTreeByRootPaper(
  paperId: string,
): Promise<KnowledgeTreeRecord | undefined> {
  const direct = await db.knowledgeTrees.get(`tree-${paperId}`);
  if (direct) return direct;
  return db.knowledgeTrees.where('rootPaperId').equals(paperId).first();
}

export async function deleteKnowledgeTree(treeId: string): Promise<void> {
  await db.knowledgeTrees.delete(treeId);
}

export async function toggleKnowledgeNodeMastered(
  treeId: string,
  nodeId: string,
): Promise<string[]> {
  const existing = await db.knowledgeTrees.get(treeId);
  if (!existing) return [];
  const has = existing.masteredNodeIds.includes(nodeId);
  const nextMastered = has
    ? existing.masteredNodeIds.filter((item) => item !== nodeId)
    : [...existing.masteredNodeIds, nodeId];
  await db.knowledgeTrees.put({
    ...existing,
    masteredNodeIds: nextMastered,
    updatedAt: Date.now(),
  });
  return nextMastered;
}

export async function updateKnowledgeNodeExplanation(
  treeId: string,
  nodeId: string,
  explanation: string,
): Promise<void> {
  const existing = await db.knowledgeTrees.get(treeId);
  if (!existing) return;
  const nextNodes = existing.nodes.map((n) =>
    n.id === nodeId ? { ...n, cachedExplanation: explanation } : n,
  );
  await db.knowledgeTrees.put({
    ...existing,
    nodes: nextNodes,
    updatedAt: Date.now(),
  });
}

export async function linkKnowledgeNodeLocalPaper(
  treeId: string,
  nodeId: string,
  localPaperId: string,
): Promise<void> {
  const existing = await db.knowledgeTrees.get(treeId);
  if (!existing) return;
  const nextNodes = existing.nodes.map((n) =>
    n.id === nodeId ? { ...n, localPaperId, verificationStatus: 'local' as const } : n,
  );
  await db.knowledgeTrees.put({
    ...existing,
    nodes: nextNodes,
    updatedAt: Date.now(),
  });
}

const SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|hf_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})\b/g;

function redactUrlSecrets(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    let mutated = false;
    for (const [k] of Array.from(parsed.searchParams.entries())) {
      if (/(?:key|token|secret|auth|password|sig)/i.test(k)) {
        parsed.searchParams.set(k, 'REDACTED');
        mutated = true;
      }
    }
    return mutated ? parsed.toString() : rawUrl;
  } catch {
    return rawUrl.replace(SECRET_TOKEN_RE, '[REDACTED]');
  }
}

function redactInlineSecrets(raw: string): string {
  return raw.replace(SECRET_TOKEN_RE, '[REDACTED]');
}

export function redactSettingsForExport(
  settings: SettingRecord[],
  includeApiKey: boolean,
): SettingRecord[] {
  if (includeApiKey) return settings;
  return settings.map((row) => {
    if ((row.key === 'byok' || row.key === 'deepl') && row.value && typeof row.value === 'object') {
      return {
        ...row,
        value: {
          ...(row.value as Record<string, unknown>),
          apiKey: '',
        },
      };
    }
    if (row.key === 'githubToken' && row.value && typeof row.value === 'object') {
      return {
        ...row,
        value: {
          ...(row.value as Record<string, unknown>),
          token: '',
        },
      };
    }
    if (row.key === 'savedApiProfiles' && row.value && typeof row.value === 'object') {
      const redactedProfiles: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row.value as Record<string, unknown>)) {
        if (v && typeof v === 'object') {
          redactedProfiles[k] = { ...(v as Record<string, unknown>), apiKey: '' };
        }
      }
      return { ...row, value: redactedProfiles };
    }
    if (row.key === 'dailyPush' && row.value && typeof row.value === 'object') {
      const dp = row.value as Record<string, unknown>;
      return {
        ...row,
        value: {
          ...dp,
          ntfyUrl: typeof dp.ntfyUrl === 'string' ? redactUrlSecrets(dp.ntfyUrl) : '',
          ntfyToken: '',
          barkUrl: '',
          feishuWebhookUrl: '',
          feishuSecret: '',
          dingtalkWebhookUrl: '',
          dingtalkSecret: '',
          wecomWebhookUrl: '',
          customWebhookUrl: '',
          customWebhookSecret: '',
        },
      };
    }
    return row;
  });
}

export async function exportAllLocalData(options?: {
  includeApiKey?: boolean;
}): Promise<LocalBackupPayload> {
  const includeApiKey = Boolean(options?.includeApiKey);
  const [
    bookmarks,
    readStates,
    notes,
    chatHistories,
    settings,
    translations,
    knowledgeTrees,
    cachedPapers,
    intelSources,
    interestTopics,
    structuredNotes,
    readingQueue,
    readingSessions,
    workspaces,
    agentAuditLogs,
    labExtensions,
  ] = await Promise.all([
    db.bookmarks.toArray(),
    db.readStates.toArray(),
    db.notes.toArray(),
    db.chatHistories.toArray(),
    db.settings.toArray(),
    db.translations.toArray(),
    db.knowledgeTrees.toArray(),
    db.cachedPapers.toArray(),
    db.intelSources.toArray(),
    db.interestTopics.toArray(),
    db.structuredNotes.toArray(),
    db.readingQueue.toArray(),
    db.readingSessions.toArray(),
    db.workspaces.toArray(),
    db.agentAuditLogs.toArray(),
    db.labExtensions.toArray(),
  ]);
  return {
    version: 7,
    exportedAt: new Date().toISOString(),
    apiKeyRedacted: !includeApiKey,
    bookmarks,
    readStates,
    notes,
    chatHistories,
    settings: redactSettingsForExport(settings, includeApiKey),
    translations,
    knowledgeTrees,
    cachedPapers,
    intelSources: includeApiKey
      ? intelSources
      : intelSources.map((s) =>
          s.config.kind === 'rss_feed'
            ? { ...s, config: { ...s.config, url: redactUrlSecrets(s.config.url) } }
            : s,
        ),
    interestTopics,
    structuredNotes,
    readingQueue,
    readingSessions,
    workspaces,
    agentAuditLogs: includeApiKey
      ? agentAuditLogs
      : agentAuditLogs.map((log) => ({
          ...log,
          argsSummary: redactInlineSecrets(log.argsSummary),
        })),
    labExtensions: includeApiKey
      ? labExtensions
      : labExtensions.map((ext) =>
          ext.payload.kind === 'source_recipe'
            ? {
                ...ext,
                payload: {
                  ...ext.payload,
                  endpointUrl: redactUrlSecrets(ext.payload.endpointUrl),
                },
              }
            : ext,
        ),
  };
}

export async function importLocalData(payload: LocalBackupPayload): Promise<{
  bookmarks: number;
  readStates: number;
  notes: number;
  chatHistories: number;
  knowledgeTrees: number;
}> {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.bookmarks)) {
    throw new Error('无效的备份 JSON 格式');
  }
  const [existingByok, existingDeepL, existingGithub, existingProfiles, existingDailyPush] =
    await Promise.all([
      getByokSettings(),
      getDeepLSettings(),
      getGitHubTokenSettings(),
      getSavedApiProfiles(),
      getDailyPushSettings(),
    ]);
  const mergedSettings = (payload.settings ?? []).map((row) => {
    if (row.key === 'byok' && row.value && typeof row.value === 'object') {
      const incoming = row.value as Partial<ByokSettings>;
      if (!incoming.apiKey?.trim() && existingByok.apiKey.trim()) {
        return {
          ...row,
          value: { ...incoming, apiKey: existingByok.apiKey },
        };
      }
    }
    if (row.key === 'deepl' && row.value && typeof row.value === 'object') {
      const incoming = row.value as Partial<DeepLSettings>;
      if (!incoming.apiKey?.trim() && existingDeepL.apiKey.trim()) {
        return {
          ...row,
          value: { ...incoming, apiKey: existingDeepL.apiKey },
        };
      }
    }
    if (row.key === 'githubToken' && row.value && typeof row.value === 'object') {
      const incoming = row.value as Partial<GitHubTokenSettings>;
      if (!incoming.token?.trim() && existingGithub.token.trim()) {
        return {
          ...row,
          value: { ...incoming, token: existingGithub.token },
        };
      }
    }
    if (row.key === 'savedApiProfiles' && row.value && typeof row.value === 'object') {
      const incoming = row.value as SavedApiProfilesMap;
      const merged: SavedApiProfilesMap = { ...existingProfiles };
      for (const [k, v] of Object.entries(incoming)) {
        if (!v || typeof v !== 'object') continue;
        const prev = existingProfiles[k];
        merged[k] = {
          apiBaseUrl: v.apiBaseUrl ?? prev?.apiBaseUrl ?? '',
          model: v.model ?? prev?.model ?? '',
          apiKey: v.apiKey?.trim() ? v.apiKey : (prev?.apiKey ?? ''),
        };
      }
      return { ...row, value: merged };
    }
    if (row.key === 'dailyPush' && row.value && typeof row.value === 'object') {
      const incoming = row.value as Partial<DailyPushSettings>;
      const preserve = (val: string | undefined, prev: string) => (val?.trim() ? val : prev);
      return {
        ...row,
        value: {
          ...incoming,
          ntfyUrl: preserve(incoming.ntfyUrl, existingDailyPush.ntfyUrl),
          ntfyToken: preserve(incoming.ntfyToken, existingDailyPush.ntfyToken),
          barkUrl: preserve(incoming.barkUrl, existingDailyPush.barkUrl),
          feishuWebhookUrl: preserve(incoming.feishuWebhookUrl, existingDailyPush.feishuWebhookUrl),
          feishuSecret: preserve(incoming.feishuSecret, existingDailyPush.feishuSecret),
          dingtalkWebhookUrl: preserve(
            incoming.dingtalkWebhookUrl,
            existingDailyPush.dingtalkWebhookUrl,
          ),
          dingtalkSecret: preserve(incoming.dingtalkSecret, existingDailyPush.dingtalkSecret),
          wecomWebhookUrl: preserve(incoming.wecomWebhookUrl, existingDailyPush.wecomWebhookUrl),
          customWebhookUrl: preserve(incoming.customWebhookUrl, existingDailyPush.customWebhookUrl),
          customWebhookSecret: preserve(
            incoming.customWebhookSecret,
            existingDailyPush.customWebhookSecret,
          ),
        },
      };
    }
    return row;
  });

  const treesToImport: KnowledgeTreeRecord[] = [
    ...(payload.knowledgeTrees ?? []),
    ...(payload.learningMaps && !payload.knowledgeTrees
      ? payload.learningMaps.map(convertLegacyMapToTree)
      : []),
  ];

  await db.transaction(
    'rw',
    [
      db.bookmarks,
      db.readStates,
      db.notes,
      db.chatHistories,
      db.settings,
      db.translations,
      db.knowledgeTrees,
      db.cachedPapers,
      db.intelSources,
      db.interestTopics,
      db.structuredNotes,
      db.readingQueue,
      db.readingSessions,
      db.workspaces,
      db.agentAuditLogs,
      db.labExtensions,
    ],
    async () => {
      if (Array.isArray(payload.bookmarks) && payload.bookmarks.length > 0) {
        await db.bookmarks.bulkPut(payload.bookmarks);
      }
      if (Array.isArray(payload.readStates) && payload.readStates.length > 0) {
        await db.readStates.bulkPut(payload.readStates);
      }
      if (Array.isArray(payload.notes) && payload.notes.length > 0) {
        await db.notes.bulkPut(payload.notes);
      }
      if (Array.isArray(payload.chatHistories) && payload.chatHistories.length > 0) {
        await db.chatHistories.bulkPut(payload.chatHistories);
      }
      if (mergedSettings.length > 0) {
        await db.settings.bulkPut(mergedSettings);
      }
      if (Array.isArray(payload.translations) && payload.translations.length > 0) {
        await db.translations.bulkPut(payload.translations);
      }
      if (treesToImport.length > 0) {
        await db.knowledgeTrees.bulkPut(treesToImport);
      }
      if (Array.isArray(payload.cachedPapers) && payload.cachedPapers.length > 0) {
        await db.cachedPapers.bulkPut(payload.cachedPapers);
      }
      if (Array.isArray(payload.intelSources) && payload.intelSources.length > 0) {
        await db.intelSources.bulkPut(payload.intelSources);
      }
      if (Array.isArray(payload.interestTopics) && payload.interestTopics.length > 0) {
        await db.interestTopics.bulkPut(payload.interestTopics);
      }
      if (Array.isArray(payload.structuredNotes) && payload.structuredNotes.length > 0) {
        await db.structuredNotes.bulkPut(payload.structuredNotes);
      }
      if (Array.isArray(payload.readingQueue) && payload.readingQueue.length > 0) {
        await db.readingQueue.bulkPut(payload.readingQueue);
      }
      if (Array.isArray(payload.readingSessions) && payload.readingSessions.length > 0) {
        await db.readingSessions.bulkPut(payload.readingSessions);
      }
      if (Array.isArray(payload.workspaces) && payload.workspaces.length > 0) {
        await db.workspaces.bulkPut(payload.workspaces);
      }
      if (Array.isArray(payload.agentAuditLogs) && payload.agentAuditLogs.length > 0) {
        await db.agentAuditLogs.bulkPut(payload.agentAuditLogs);
      }
      if (Array.isArray(payload.labExtensions) && payload.labExtensions.length > 0) {
        await db.labExtensions.bulkPut(payload.labExtensions);
      }
    },
  );
  invalidateCachedPapersMetaCache();
  return {
    bookmarks: payload.bookmarks?.length ?? 0,
    readStates: payload.readStates?.length ?? 0,
    notes: payload.notes?.length ?? 0,
    chatHistories: payload.chatHistories?.length ?? 0,
    knowledgeTrees: treesToImport.length,
  };
}

export async function clearReadingCache(workspaceId?: string): Promise<void> {
  if (workspaceId) {
    await db.cachedPapers.where('workspaceId').equals(workspaceId).delete();
  } else {
    await Promise.all([db.readStates.clear(), db.cachedPapers.clear()]);
  }
  invalidateCachedPapersMetaCache(workspaceId);
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const keys = await window.caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('paperpulse-'))
          .map((key) => window.caches.delete(key)),
      );
    } catch {
      // ignore Cache API errors in private contexts
    }
  }
}

// Keep legacy exports for transitional compatibility
export const saveLearningMap = saveKnowledgeTree;
export const deleteLearningMap = deleteKnowledgeTree;
export const toggleLearningMapNodeMastered = toggleKnowledgeNodeMastered;
