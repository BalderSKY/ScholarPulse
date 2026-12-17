import { db } from '../lib/db';
import type {
  ReadingCommand,
  ReadingCommandReceipt,
  ReadingQueueRecord,
  ReadingQueueStatus,
  ReadingRepository,
  ReadingSessionRecord,
  ReadingSnapshot,
  ReadingUndoPatch,
  StudioResult,
} from './contracts';
import { DEFAULT_WORKSPACE_ID, getActiveWorkspaceId } from './workspaceRepository';

const READING_MIGRATED_KEY = 'studio_reading_migrated_v1';
const READING_REVISION_KEY = 'studio_reading_revision_v1';

export const MIN_SESSION_DURATION_SEC = 3;
export const MAX_SESSION_DURATION_SEC = 1800;
export const AUTO_DONE_PROGRESS_PERCENT = 85;

const VALID_STATUSES: ReadonlySet<ReadingQueueStatus> = new Set([
  'inbox',
  'later',
  'reading',
  'done',
  'archived',
]);

const STATUS_LABELS: Record<ReadingQueueStatus, string> = {
  inbox: '收件箱',
  later: '稍后读',
  reading: '精读中',
  done: '已完读',
  archived: '已归档',
};

interface RawReadingState {
  queue: ReadingQueueRecord[];
  sessions: ReadingSessionRecord[];
  revision: number;
}

interface ReadStateMirrorPayload {
  paperId: string;
  isRead: boolean;
  progress: number;
  title: string;
  date: string;
  readAt: number;
}

export function getLocalTodayIsoDate(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function localNoonTimestamp(isoDay: string): number {
  const [y, m, d] = isoDay.split('-').map((n) => Number(n));
  return new Date(y, m - 1, d, 12, 0, 0, 0).getTime();
}

function normalizeIsoDay(day: string | undefined, now: number): string {
  if (day && /^\d{4}-\d{2}-\d{2}$/.test(day.trim())) {
    return day.trim();
  }
  return getLocalTodayIsoDate(new Date(now));
}

function clampPercent(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.round(Math.min(100, Math.max(0, value)));
}

function normalizeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = String(raw).trim();
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function cloneQueue(rows: ReadingQueueRecord[]): ReadingQueueRecord[] {
  return rows.map((r) => JSON.parse(JSON.stringify(r)) as ReadingQueueRecord);
}

function cloneSessions(rows: ReadingSessionRecord[]): ReadingSessionRecord[] {
  return rows.map((r) => JSON.parse(JSON.stringify(r)) as ReadingSessionRecord);
}

function buildSnapshot(state: RawReadingState): ReadingSnapshot {
  const activeQueue = state.queue
    .filter((q) => q.deletedAt === null)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.paperId.localeCompare(b.paperId));
  const activeSessions = state.sessions
    .filter((s) => s.deletedAt === null)
    .sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id));
  return {
    queue: cloneQueue(activeQueue),
    sessions: cloneSessions(activeSessions),
    revision: state.revision,
  };
}

/**
 * Pure single transactional command engine shared by BOTH InMemoryReadingRepository
 * and DexieReadingRepository so jitter guard, 1800s clamp, done-status preservation,
 * and atomic undo never drift between adapters.
 */
function applyReadingCommand(
  current: RawReadingState,
  command: ReadingCommand,
  now = Date.now(),
): StudioResult<{
  nextState: RawReadingState;
  receipt: ReadingCommandReceipt;
  readStateSync?: ReadStateMirrorPayload;
}> {
  const prevQueue = cloneQueue(current.queue);
  const prevSessions = cloneSessions(current.sessions);
  let nextQueue = cloneQueue(current.queue);
  const nextSessions = cloneSessions(current.sessions);
  let summary = '';
  let affectedPaperId = '';
  let readStateSync: ReadStateMirrorPayload | undefined;

  switch (command.type) {
    case 'set_status': {
      const paperId = (command.paperId ?? '').trim();
      if (!paperId) {
        return { ok: false, code: 'VALIDATION_ERROR', message: '论文 ID 不能为空' };
      }
      if (!VALID_STATUSES.has(command.status)) {
        return { ok: false, code: 'VALIDATION_ERROR', message: `不支持的阅读状态：${command.status}` };
      }

      const existing = nextQueue.find((q) => q.paperId === paperId);
      const todayIso = getLocalTodayIsoDate(new Date(now));
      const title = command.meta?.title?.trim() || existing?.title || paperId;
      const date = command.meta?.date?.trim() || existing?.date || todayIso;
      const tags = command.meta?.tags ? normalizeTags(command.meta.tags) : existing?.tags ?? [];

      let progressPercent = existing?.progressPercent ?? 0;
      if (command.status === 'done') {
        progressPercent = Math.max(progressPercent, clampPercent(command.meta?.progressPercent ?? 100));
      } else if (command.meta?.progressPercent !== undefined) {
        progressPercent = clampPercent(command.meta.progressPercent);
      }

      let finishedAt: number | null = existing?.finishedAt ?? null;
      if (command.status === 'done') {
        finishedAt = existing?.finishedAt ?? now;
      } else if (command.status !== 'archived') {
        finishedAt = null;
      }

      const lastReadAt =
        command.status === 'reading' || command.status === 'done'
          ? now
          : existing?.lastReadAt ?? null;

      const updatedRecord: ReadingQueueRecord = {
        id: paperId,
        paperId,
        title,
        date,
        tags,
        status: command.status,
        progressPercent,
        totalDurationSec: existing?.totalDurationSec ?? 0,
        sessionCount: existing?.sessionCount ?? 0,
        lastReadAt,
        finishedAt,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        deletedAt: null,
      };

      nextQueue = nextQueue.filter((q) => q.paperId !== paperId);
      nextQueue.push(updatedRecord);
      affectedPaperId = paperId;
      summary = `「${title.slice(0, 20)}」设为${STATUS_LABELS[command.status]}`;
      readStateSync = {
        paperId,
        isRead: command.status === 'done',
        progress: progressPercent,
        title,
        date,
        readAt: now,
      };
      break;
    }

    case 'log_session': {
      const paperId = (command.paperId ?? '').trim();
      if (!paperId) {
        return { ok: false, code: 'VALIDATION_ERROR', message: '论文 ID 不能为空' };
      }

      const validDay = normalizeIsoDay(command.day, now);
      const todayIso = getLocalTodayIsoDate(new Date(now));
      const eventTimestamp = validDay === todayIso ? now : localNoonTimestamp(validDay);

      const incomingProgress = clampPercent(command.progressPercent);
      const rawDuration = Number.isFinite(command.durationSec) ? Math.floor(command.durationSec) : 0;
      const isValidSession = rawDuration >= MIN_SESSION_DURATION_SEC;
      const clampedDuration = isValidSession
        ? Math.min(MAX_SESSION_DURATION_SEC, Math.max(1, rawDuration))
        : 0;

      const existing = nextQueue.find((q) => q.paperId === paperId);
      const prevStatus: ReadingQueueStatus =
        existing && existing.deletedAt === null ? existing.status : 'inbox';

      const title = command.meta?.title?.trim() || existing?.title || paperId;
      const date = command.meta?.date?.trim() || existing?.date || validDay;
      const tags = command.meta?.tags ? normalizeTags(command.meta.tags) : existing?.tags ?? [];
      const nextProgress = Math.max(existing?.progressPercent ?? 0, incomingProgress);

      // Re-reading a 'done' or 'archived' paper must NEVER downgrade its status back to 'reading'.
      let nextStatus: ReadingQueueStatus;
      if (prevStatus === 'done' || prevStatus === 'archived') {
        nextStatus = prevStatus;
      } else if (nextProgress >= AUTO_DONE_PROGRESS_PERCENT) {
        nextStatus = 'done';
      } else {
        nextStatus = 'reading';
      }

      const finishedAt =
        nextStatus === 'done' ? (existing?.finishedAt ?? eventTimestamp) : (existing?.finishedAt ?? null);

      const updatedRecord: ReadingQueueRecord = {
        id: paperId,
        paperId,
        title,
        date,
        tags,
        status: nextStatus,
        progressPercent: nextProgress,
        totalDurationSec: (existing?.totalDurationSec ?? 0) + clampedDuration,
        sessionCount: (existing?.sessionCount ?? 0) + (isValidSession ? 1 : 0),
        lastReadAt: isValidSession ? eventTimestamp : (existing?.lastReadAt ?? eventTimestamp),
        finishedAt,
        createdAt: existing?.createdAt ?? eventTimestamp,
        updatedAt: now,
        deletedAt: null,
      };

      nextQueue = nextQueue.filter((q) => q.paperId !== paperId);
      nextQueue.push(updatedRecord);

      if (isValidSession) {
        const sessionRecord: ReadingSessionRecord = {
          id: `sess-${now}-${Math.random().toString(36).slice(2, 6)}`,
          paperId,
          day: validDay,
          startedAt: Math.max(0, eventTimestamp - clampedDuration * 1000),
          endedAt: eventTimestamp,
          durationSec: clampedDuration,
          maxProgressPercent: nextProgress,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        };
        nextSessions.push(sessionRecord);
      }

      affectedPaperId = paperId;
      summary = isValidSession
        ? `记录「${title.slice(0, 18)}」精读 ${Math.max(1, Math.round(clampedDuration / 60))} 分钟`
        : `更新「${title.slice(0, 18)}」进度 ${nextProgress}%`;
      readStateSync = {
        paperId,
        isRead: nextStatus === 'done',
        progress: nextProgress,
        title,
        date,
        readAt: eventTimestamp,
      };
      break;
    }

    case 'remove_from_queue': {
      const paperId = (command.paperId ?? '').trim();
      const idx = nextQueue.findIndex((q) => q.paperId === paperId && q.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `队列中未找到论文 ${paperId}` };
      }
      const target = nextQueue[idx];
      nextQueue[idx] = { ...target, deletedAt: now, updatedAt: now };
      affectedPaperId = paperId;
      summary = `移出阅读队列「${target.title.slice(0, 20)}」`;
      break;
    }
  }

  const nextState: RawReadingState = {
    queue: nextQueue,
    sessions: nextSessions,
    revision: current.revision + 1,
  };
  const undoPatch: ReadingUndoPatch = {
    patchId: `undo-read-${now}-${Math.random().toString(36).slice(2, 7)}`,
    summary,
    createdAt: now,
    previousQueue: prevQueue,
    previousSessions: prevSessions,
  };
  return {
    ok: true,
    value: {
      nextState,
      readStateSync,
      receipt: {
        snapshot: buildSnapshot(nextState),
        affectedPaperId,
        undoPatch,
      },
    },
  };
}

// ============================================================================
// Adapter 1: InMemoryReadingRepository (zero-IO contract & agent testing)
// ============================================================================

export class InMemoryReadingRepository implements ReadingRepository {
  private state: RawReadingState;

  constructor(
    initialQueue: ReadingQueueRecord[] = [],
    initialSessions: ReadingSessionRecord[] = [],
  ) {
    this.state = {
      queue: cloneQueue(initialQueue),
      sessions: cloneSessions(initialSessions),
      revision: 1,
    };
  }

  async loadReading(): Promise<ReadingSnapshot> {
    return buildSnapshot(this.state);
  }

  async execute(command: ReadingCommand): Promise<StudioResult<ReadingCommandReceipt>> {
    const res = applyReadingCommand(this.state, command);
    if (!res.ok) return res;
    this.state = res.value.nextState;
    return { ok: true, value: res.value.receipt };
  }

  async undo(patch: ReadingUndoPatch): Promise<StudioResult<ReadingSnapshot>> {
    this.state = {
      queue: cloneQueue(patch.previousQueue),
      sessions: cloneSessions(patch.previousSessions),
      revision: this.state.revision + 1,
    };
    return { ok: true, value: buildSnapshot(this.state) };
  }
}

// ============================================================================
// Adapter 2: DexieReadingRepository (production IndexedDB v5 + legacy migration)
// ============================================================================

type ReadingChangeListener = (snapshot: ReadingSnapshot, workspaceId?: string) => void;
const readingListeners = new Set<ReadingChangeListener>();

export function subscribeReadingChanges(listener: ReadingChangeListener): () => void {
  readingListeners.add(listener);
  return () => {
    readingListeners.delete(listener);
  };
}

function notifyReadingChange(snapshot: ReadingSnapshot, workspaceId: string): void {
  for (const fn of readingListeners) {
    try {
      fn(snapshot, workspaceId);
    } catch {
      // ignore subscriber errors
    }
  }
}

export class DexieReadingRepository implements ReadingRepository {
  private readonly resolveWorkspaceId: () => string;

  constructor(workspaceId?: string | (() => string)) {
    this.resolveWorkspaceId =
      typeof workspaceId === 'function'
        ? workspaceId
        : workspaceId
          ? () => workspaceId
          : () => getActiveWorkspaceId();
  }

  private migratedKey(wsId: string): string {
    return wsId === DEFAULT_WORKSPACE_ID ? READING_MIGRATED_KEY : `${READING_MIGRATED_KEY}::${wsId}`;
  }

  private revisionKey(wsId: string): string {
    return wsId === DEFAULT_WORKSPACE_ID ? READING_REVISION_KEY : `${READING_REVISION_KEY}::${wsId}`;
  }

  private async readRawState(wsId: string): Promise<RawReadingState> {
    const [migratedRow, revRow, allQueueRows, allSessionRows, legacyReadStates] = await Promise.all([
      db.settings.get(this.migratedKey(wsId)),
      db.settings.get(this.revisionKey(wsId)),
      db.readingQueue.toArray(),
      db.readingSessions.toArray(),
      wsId === DEFAULT_WORKSPACE_ID ? db.readStates.toArray() : Promise.resolve([]),
    ]);

    const queueRows = allQueueRows.filter((q) => (q.workspaceId ?? DEFAULT_WORKSPACE_ID) === wsId);
    const sessionRows = allSessionRows.filter((s) => (s.workspaceId ?? DEFAULT_WORKSPACE_ID) === wsId);

    if (!migratedRow?.value) {
      const migratedQueue: ReadingQueueRecord[] = queueRows.map((q) => ({ ...q, workspaceId: wsId }));
      const existingPaperIds = new Set(migratedQueue.map((q) => q.paperId));
      const now = Date.now();
      for (const old of legacyReadStates) {
        if (!old.paperId || existingPaperIds.has(old.paperId)) continue;
        const progress = clampPercent(old.progress);
        const isDone = Boolean(old.isRead) || progress >= AUTO_DONE_PROGRESS_PERCENT;
        const status: ReadingQueueStatus = isDone ? 'done' : progress > 0 ? 'reading' : 'inbox';
        const ts = old.readAt || now;
        migratedQueue.push({
          id: old.paperId,
          workspaceId: wsId,
          paperId: old.paperId,
          title: old.title_zh || old.title_en || old.paperId,
          date: old.date || getLocalTodayIsoDate(new Date(ts)),
          tags: [],
          status,
          progressPercent: isDone ? Math.max(progress, 100) : progress,
          totalDurationSec: 0,
          sessionCount: isDone ? 1 : 0,
          lastReadAt: old.readAt || null,
          finishedAt: isDone ? ts : null,
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
        });
      }

      await db.transaction('rw', [db.readingQueue, db.settings], async () => {
        if (migratedQueue.length > 0) {
          await db.readingQueue.bulkPut(migratedQueue);
        }
        await db.settings.bulkPut([
          { key: this.migratedKey(wsId), value: true },
          { key: this.revisionKey(wsId), value: 1 },
        ]);
      });

      return { queue: migratedQueue, sessions: sessionRows, revision: 1 };
    }

    const revision = typeof revRow?.value === 'number' ? revRow.value : 1;
    return { queue: queueRows, sessions: sessionRows, revision };
  }

  private async writeRawState(
    wsId: string,
    next: RawReadingState,
    readStateSync?: ReadStateMirrorPayload,
    undoChangedPaperIds?: string[],
  ): Promise<void> {
    const stampedQueue = next.queue.map((q) => ({ ...q, workspaceId: wsId }));
    const stampedSessions = next.sessions.map((s) => ({ ...s, workspaceId: wsId }));
    await db.transaction(
      'rw',
      [db.readingQueue, db.readingSessions, db.settings, db.readStates],
      async () => {
        // Strictly workspace-scoped delete (NEVER table-wide clear!)
        await db.readingQueue.where('workspaceId').equals(wsId).delete();
        await db.readingSessions.where('workspaceId').equals(wsId).delete();
        if (wsId === DEFAULT_WORKSPACE_ID) {
          await db.readingQueue.filter((r) => !r.workspaceId).delete();
          await db.readingSessions.filter((r) => !r.workspaceId).delete();
        }
        if (stampedQueue.length > 0) {
          await db.readingQueue.bulkPut(stampedQueue);
        }
        if (stampedSessions.length > 0) {
          await db.readingSessions.bulkPut(stampedSessions);
        }
        await db.settings.bulkPut([
          { key: this.migratedKey(wsId), value: true },
          { key: this.revisionKey(wsId), value: next.revision },
        ]);

        // Mirror done/progress state to legacy db.readStates so Feed unread filter & Researcher XP stay aligned
        if (readStateSync) {
          const existing = await db.readStates.get(readStateSync.paperId);
          await db.readStates.put({
            paperId: readStateSync.paperId,
            date: existing?.date ?? readStateSync.date,
            title_zh: existing?.title_zh ?? readStateSync.title,
            title_en: existing?.title_en ?? readStateSync.title,
            one_liner_zh: existing?.one_liner_zh ?? '',
            isRead: readStateSync.isRead,
            progress: Math.max(existing?.progress ?? 0, readStateSync.progress),
            readAt: readStateSync.readAt,
          });
        }

        if (undoChangedPaperIds && undoChangedPaperIds.length > 0) {
          const byId = new Map(stampedQueue.filter((q) => q.deletedAt === null).map((q) => [q.paperId, q]));
          for (const pid of undoChangedPaperIds) {
            const restored = byId.get(pid);
            const existing = await db.readStates.get(pid);
            if (existing) {
              await db.readStates.put({
                ...existing,
                isRead: restored?.status === 'done',
                progress: restored?.progressPercent ?? 0,
              });
            }
          }
        }
      },
    );
  }

  async loadReading(): Promise<ReadingSnapshot> {
    const wsId = this.resolveWorkspaceId();
    const raw = await this.readRawState(wsId);
    return buildSnapshot(raw);
  }

  async execute(command: ReadingCommand): Promise<StudioResult<ReadingCommandReceipt>> {
    const wsId = this.resolveWorkspaceId();
    const current = await this.readRawState(wsId);
    const res = applyReadingCommand(current, command);
    if (!res.ok) return res;
    await this.writeRawState(wsId, res.value.nextState, res.value.readStateSync);
    notifyReadingChange(res.value.receipt.snapshot, wsId);
    return { ok: true, value: res.value.receipt };
  }

  async undo(patch: ReadingUndoPatch): Promise<StudioResult<ReadingSnapshot>> {
    const wsId = this.resolveWorkspaceId();
    const current = await this.readRawState(wsId);
    const changedIds = Array.from(
      new Set([
        ...current.queue.map((q) => q.paperId),
        ...patch.previousQueue.map((q) => q.paperId),
      ]),
    );
    const nextState: RawReadingState = {
      queue: cloneQueue(patch.previousQueue).map((q) => ({ ...q, workspaceId: wsId })),
      sessions: cloneSessions(patch.previousSessions).map((s) => ({ ...s, workspaceId: wsId })),
      revision: current.revision + 1,
    };
    await this.writeRawState(wsId, nextState, undefined, changedIds);
    const snap = buildSnapshot(nextState);
    notifyReadingChange(snap, wsId);
    return { ok: true, value: snap };
  }
}

export function getReadingRepositoryForWorkspace(workspaceId: string): ReadingRepository {
  return new DexieReadingRepository(workspaceId);
}

export const defaultReadingRepository: ReadingRepository = new DexieReadingRepository();
