import { db } from '../lib/db';
import type {
  NoteUpsertInput,
  NotesCommand,
  NotesCommandReceipt,
  NotesRepository,
  NotesSnapshot,
  NotesUndoPatch,
  StructuredNoteRecord,
  StudioResult,
} from './contracts';
import {
  extractHashtagsFromMarkdown,
  extractWikiLinksFromMarkdown,
} from './notesQuery';
import { DEFAULT_WORKSPACE_ID, getActiveWorkspaceId } from './workspaceRepository';

const NOTES_MIGRATED_KEY = 'studio_notes_migrated_v1';
const NOTES_REVISION_KEY = 'studio_notes_revision_v1';

interface RawNotesState {
  notes: StructuredNoteRecord[];
  revision: number;
}

function cloneNotes(rows: StructuredNoteRecord[]): StructuredNoteRecord[] {
  return rows.map((r) => JSON.parse(JSON.stringify(r)) as StructuredNoteRecord);
}

function normalizeTagList(explicit: string[] | undefined, bodyMarkdown: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...(explicit ?? []), ...extractHashtagsFromMarkdown(bodyMarkdown)]) {
    const clean = raw.replace(/^#+/, '').trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function deriveNoteTitle(input: NoteUpsertInput): string {
  const explicit = input.title?.trim();
  if (explicit) return explicit.slice(0, 120);
  if (input.kind === 'highlight') {
    const base = (input.quoteZh || input.quote || input.paperTitle || '段落摘录').replace(/\s+/g, ' ').trim();
    return base.length > 48 ? `${base.slice(0, 46)}…` : base;
  }
  if (input.kind === 'paper_note') {
    return input.paperTitle?.trim() || `论文笔记 ${input.paperId ?? ''}`.trim();
  }
  const firstLine = input.bodyMarkdown
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find(Boolean);
  return (firstLine || '未命名主题笔记').slice(0, 60);
}

function buildSnapshot(state: RawNotesState): NotesSnapshot {
  const active = state.notes
    .filter((n) => n.deletedAt === null)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return {
    notes: cloneNotes(active),
    revision: state.revision,
  };
}

/**
 * Pure single transactional command engine shared by BOTH InMemoryNotesRepository
 * and DexieNotesRepository so validation, deduplication, soft-delete, and undo never drift.
 */
function applyNotesCommand(
  current: RawNotesState,
  command: NotesCommand,
  now = Date.now(),
): StudioResult<{ nextState: RawNotesState; receipt: NotesCommandReceipt; upserted?: StructuredNoteRecord }> {
  const prevNotes = cloneNotes(current.notes);
  let nextNotes = cloneNotes(current.notes);
  let affectedId = '';
  let summary = '';
  let upserted: StructuredNoteRecord | undefined;

  switch (command.type) {
    case 'upsert_note': {
      const inp = command.input;
      const body = (inp.bodyMarkdown ?? '').trim();
      const quote = inp.quote?.trim() || null;
      const quoteZh = inp.quoteZh?.trim() || null;
      if (!body && !quote) {
        return { ok: false, code: 'VALIDATION_ERROR', message: '笔记正文与摘录不能同时为空' };
      }
      if ((inp.kind === 'paper_note' || inp.kind === 'highlight') && !inp.paperId?.trim()) {
        return { ok: false, code: 'VALIDATION_ERROR', message: '论文笔记与摘录必须关联有效的 paperId' };
      }

      const paperId = inp.kind === 'topic_note' ? null : inp.paperId!.trim();
      const blockHash = inp.blockHash?.trim() || null;

      // Deduplicate highlight by (paperId, blockHash) so tapping quick-quote twice updates cleanly
      const existingById = inp.id ? nextNotes.find((n) => n.id === inp.id) : undefined;
      const existingByHighlightAnchor =
        !existingById && inp.kind === 'highlight' && paperId && blockHash
          ? nextNotes.find(
              (n) =>
                n.deletedAt === null &&
                n.kind === 'highlight' &&
                n.paperId === paperId &&
                n.blockHash === blockHash,
            )
          : undefined;
      const target = existingById ?? existingByHighlightAnchor;

      const id =
        target?.id ??
        inp.id?.trim() ??
        `note-${inp.kind === 'highlight' ? 'hl' : inp.kind === 'topic_note' ? 'tp' : 'pp'}-${now}-${Math.random().toString(36).slice(2, 6)}`;

      const mergedBody = body || target?.bodyMarkdown || '';
      const mergedQuote = quote ?? target?.quote ?? null;
      const mergedQuoteZh = quoteZh ?? target?.quoteZh ?? null;
      const tags = normalizeTagList(inp.tags ?? target?.tags, `${mergedBody}\n${mergedQuote ?? ''}`);
      const linkedPaperIds = extractWikiLinksFromMarkdown(mergedBody);
      const topicIds = Array.from(new Set((inp.topicIds ?? target?.topicIds ?? []).map((t) => t.trim()).filter(Boolean)));

      const record: StructuredNoteRecord = {
        id,
        kind: inp.kind,
        paperId,
        paperTitle: inp.paperTitle ?? target?.paperTitle ?? null,
        topicIds,
        tags,
        linkedPaperIds,
        quote: mergedQuote,
        quoteZh: mergedQuoteZh,
        blockHash: blockHash ?? target?.blockHash ?? null,
        title: deriveNoteTitle({ ...inp, quote: mergedQuote, quoteZh: mergedQuoteZh, bodyMarkdown: mergedBody }),
        bodyMarkdown: mergedBody,
        pinned: Boolean(inp.pinned ?? target?.pinned ?? false),
        createdAt: target?.createdAt ?? now,
        updatedAt: now,
        deletedAt: null,
      };

      nextNotes = nextNotes.filter((n) => n.id !== id);
      nextNotes.push(record);
      affectedId = id;
      upserted = record;
      summary =
        record.kind === 'highlight'
          ? `摘录段落「${record.title.slice(0, 24)}」`
          : `保存笔记「${record.title.slice(0, 24)}」`;
      break;
    }

    case 'remove_note': {
      const idx = nextNotes.findIndex((n) => n.id === command.id && n.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `未找到笔记 ${command.id}` };
      }
      const target = nextNotes[idx];
      nextNotes[idx] = { ...target, deletedAt: now, updatedAt: now };
      affectedId = target.id;
      summary = `删除笔记「${target.title.slice(0, 24)}」`;
      break;
    }

    case 'toggle_pin': {
      const idx = nextNotes.findIndex((n) => n.id === command.id && n.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `未找到笔记 ${command.id}` };
      }
      const target = nextNotes[idx];
      nextNotes[idx] = { ...target, pinned: command.pinned, updatedAt: now };
      affectedId = target.id;
      summary = `${command.pinned ? '置顶' : '取消置顶'}笔记「${target.title.slice(0, 20)}」`;
      break;
    }
  }

  const nextState: RawNotesState = {
    notes: nextNotes,
    revision: current.revision + 1,
  };
  const undoPatch: NotesUndoPatch = {
    patchId: `undo-note-${now}-${Math.random().toString(36).slice(2, 7)}`,
    summary,
    createdAt: now,
    previousNotes: prevNotes,
  };
  return {
    ok: true,
    value: {
      nextState,
      upserted,
      receipt: {
        snapshot: buildSnapshot(nextState),
        affectedId,
        undoPatch,
      },
    },
  };
}

// ============================================================================
// Adapter 1: InMemoryNotesRepository (zero-IO contract & agent testing)
// ============================================================================

export class InMemoryNotesRepository implements NotesRepository {
  private state: RawNotesState;

  constructor(initialNotes: StructuredNoteRecord[] = []) {
    this.state = { notes: cloneNotes(initialNotes), revision: 1 };
  }

  async loadNotes(): Promise<NotesSnapshot> {
    return buildSnapshot(this.state);
  }

  async execute(command: NotesCommand): Promise<StudioResult<NotesCommandReceipt>> {
    const res = applyNotesCommand(this.state, command);
    if (!res.ok) return res;
    this.state = res.value.nextState;
    return { ok: true, value: res.value.receipt };
  }

  async undo(patch: NotesUndoPatch): Promise<StudioResult<NotesSnapshot>> {
    this.state = {
      notes: cloneNotes(patch.previousNotes),
      revision: this.state.revision + 1,
    };
    return { ok: true, value: buildSnapshot(this.state) };
  }
}

// ============================================================================
// Adapter 2: DexieNotesRepository (production IndexedDB v5 + legacy migration)
// ============================================================================

type NotesChangeListener = (snapshot: NotesSnapshot, workspaceId?: string) => void;
const notesListeners = new Set<NotesChangeListener>();

export function subscribeNotesChanges(listener: NotesChangeListener): () => void {
  notesListeners.add(listener);
  return () => {
    notesListeners.delete(listener);
  };
}

function notifyNotesChange(snapshot: NotesSnapshot, workspaceId: string): void {
  for (const fn of notesListeners) {
    try {
      fn(snapshot, workspaceId);
    } catch {
      // ignore subscriber errors
    }
  }
}

export class DexieNotesRepository implements NotesRepository {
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
    return wsId === DEFAULT_WORKSPACE_ID ? NOTES_MIGRATED_KEY : `${NOTES_MIGRATED_KEY}::${wsId}`;
  }

  private revisionKey(wsId: string): string {
    return wsId === DEFAULT_WORKSPACE_ID ? NOTES_REVISION_KEY : `${NOTES_REVISION_KEY}::${wsId}`;
  }

  private async readRawState(wsId: string): Promise<RawNotesState> {
    const [migratedRow, revRow, allStructured, legacyNotes] = await Promise.all([
      db.settings.get(this.migratedKey(wsId)),
      db.settings.get(this.revisionKey(wsId)),
      db.structuredNotes.toArray(),
      wsId === DEFAULT_WORKSPACE_ID ? db.notes.toArray() : Promise.resolve([]),
    ]);

    const structured = allStructured.filter((n) => (n.workspaceId ?? DEFAULT_WORKSPACE_ID) === wsId);

    if (!migratedRow?.value) {
      const migrated: StructuredNoteRecord[] = structured.map((n) => ({ ...n, workspaceId: wsId }));
      const existingIds = new Set(migrated.map((n) => n.id));
      for (const old of legacyNotes) {
        const body = old.content?.trim();
        if (!body) continue;
        const id = `note-legacy-${old.paperId}`;
        if (existingIds.has(id)) continue;
        migrated.push({
          id,
          workspaceId: wsId,
          kind: 'paper_note',
          paperId: old.paperId,
          paperTitle: old.title_zh || old.title_en,
          topicIds: [],
          tags: extractHashtagsFromMarkdown(body),
          linkedPaperIds: extractWikiLinksFromMarkdown(body),
          quote: null,
          quoteZh: null,
          blockHash: null,
          title: old.title_zh || old.title_en || `论文笔记 ${old.paperId}`,
          bodyMarkdown: body,
          pinned: false,
          createdAt: old.updatedAt || Date.now(),
          updatedAt: old.updatedAt || Date.now(),
          deletedAt: null,
        });
      }
      await db.transaction('rw', [db.structuredNotes, db.settings], async () => {
        if (migrated.length > 0) {
          await db.structuredNotes.bulkPut(migrated);
        }
        await db.settings.bulkPut([
          { key: this.migratedKey(wsId), value: true },
          { key: this.revisionKey(wsId), value: 1 },
        ]);
      });
      return { notes: migrated, revision: 1 };
    }

    const revision = typeof revRow?.value === 'number' ? revRow.value : 1;
    return { notes: structured, revision };
  }

  private async writeRawState(
    wsId: string,
    next: RawNotesState,
    upserted?: StructuredNoteRecord,
  ): Promise<void> {
    const stamped = next.notes.map((n) => ({ ...n, workspaceId: wsId }));
    await db.transaction('rw', [db.structuredNotes, db.settings, db.notes], async () => {
      // Strictly workspace-scoped delete (NEVER table-wide clear!)
      await db.structuredNotes.where('workspaceId').equals(wsId).delete();
      if (wsId === DEFAULT_WORKSPACE_ID) {
        await db.structuredNotes.filter((r) => !r.workspaceId).delete();
      }
      if (stamped.length > 0) {
        await db.structuredNotes.bulkPut(stamped);
      }
      await db.settings.bulkPut([
        { key: this.migratedKey(wsId), value: true },
        { key: this.revisionKey(wsId), value: next.revision },
      ]);
      // Mirror paper_note to legacy db.notes for LibraryPage & E2E continuity
      if (upserted && upserted.kind === 'paper_note' && upserted.paperId && upserted.bodyMarkdown.trim()) {
        const existingLegacy = await db.notes.get(upserted.paperId);
        await db.notes.put({
          paperId: upserted.paperId,
          date: existingLegacy?.date ?? new Date(upserted.updatedAt).toISOString().slice(0, 10),
          title_zh: upserted.paperTitle ?? existingLegacy?.title_zh ?? upserted.title,
          title_en: existingLegacy?.title_en ?? upserted.paperTitle ?? upserted.title,
          content: upserted.bodyMarkdown,
          updatedAt: upserted.updatedAt,
        });
      }
    });
  }

  async loadNotes(): Promise<NotesSnapshot> {
    const wsId = this.resolveWorkspaceId();
    const raw = await this.readRawState(wsId);
    return buildSnapshot(raw);
  }

  async execute(command: NotesCommand): Promise<StudioResult<NotesCommandReceipt>> {
    const wsId = this.resolveWorkspaceId();
    const current = await this.readRawState(wsId);
    const res = applyNotesCommand(current, command);
    if (!res.ok) return res;
    await this.writeRawState(wsId, res.value.nextState, res.value.upserted);
    notifyNotesChange(res.value.receipt.snapshot, wsId);
    return { ok: true, value: res.value.receipt };
  }

  async undo(patch: NotesUndoPatch): Promise<StudioResult<NotesSnapshot>> {
    const wsId = this.resolveWorkspaceId();
    const current = await this.readRawState(wsId);
    const nextState: RawNotesState = {
      notes: cloneNotes(patch.previousNotes).map((n) => ({ ...n, workspaceId: wsId })),
      revision: current.revision + 1,
    };
    await this.writeRawState(wsId, nextState);
    const snap = buildSnapshot(nextState);
    notifyNotesChange(snap, wsId);
    return { ok: true, value: snap };
  }
}

export function getNotesRepositoryForWorkspace(workspaceId: string): NotesRepository {
  return new DexieNotesRepository(workspaceId);
}

export const defaultNotesRepository: NotesRepository = new DexieNotesRepository();
