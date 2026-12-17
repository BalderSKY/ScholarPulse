import { db } from '../lib/db';
import type {
  LabCommand,
  LabCommandReceipt,
  LabExtensionRecord,
  LabRepository,
  LabSnapshot,
  LabUndoPatch,
  StudioResult,
} from './contracts';
import { validateLabPayload } from './labEngine';
import { DEFAULT_WORKSPACE_ID, getActiveWorkspaceId } from './workspaceRepository';

const MAX_HISTORY_VERSIONS = 5;
const CIRCUIT_BREAKER_THRESHOLD = 2;

const labListeners = new Set<(workspaceId: string) => void>();

export function subscribeLabChanges(listener: (workspaceId: string) => void): () => void {
  labListeners.add(listener);
  return () => {
    labListeners.delete(listener);
  };
}

function notifyLabChanged(workspaceId: string): void {
  for (const listener of labListeners) {
    listener(workspaceId);
  }
}

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function makeExtensionId(workspaceId: string, kind: string, name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  const rand = Math.random().toString(36).slice(2, 6);
  const prefix = workspaceId === DEFAULT_WORKSPACE_ID ? '' : `${workspaceId}::`;
  return `${prefix}lab-${kind.slice(0, 4)}-${slug || 'ext'}-${rand}`;
}

interface RawLabState {
  extensions: LabExtensionRecord[];
  revision: number;
}

function applyLabCommandPure(
  workspaceId: string,
  state: RawLabState,
  command: LabCommand,
  nowMs: number,
): StudioResult<{
  nextState: RawLabState;
  affectedId: string;
  undoPatch: LabUndoPatch;
}> {
  const nowIso = new Date(nowMs).toISOString();
  const prevClone = deepClone(state.extensions);
  const next = deepClone(state.extensions);
  let affectedId = '';
  let summary = '';

  if (command.type === 'upsert_extension') {
    const name = command.input.name.trim();
    if (!name) {
      return { ok: false, code: 'VALIDATION_ERROR', message: '实验扩展名称不能为空' };
    }
    const validated = validateLabPayload(command.input.payload);
    if (!validated.ok) return validated;

    const existingIdx = command.input.id
      ? next.findIndex((e) => e.id === command.input.id && e.workspaceId === workspaceId)
      : -1;

    if (existingIdx >= 0) {
      const existing = next[existingIdx]!;
      const nextHistory = [
        {
          version: existing.version,
          savedAt: new Date(existing.updatedAt).toISOString(),
          note: command.input.note ?? `v${existing.version} 快照`,
          payload: deepClone(existing.payload),
        },
        ...existing.history,
      ].slice(0, MAX_HISTORY_VERSIONS);
      const updated: LabExtensionRecord = {
        ...existing,
        kind: validated.value.kind,
        name,
        description: (command.input.description ?? existing.description).trim(),
        enabled: command.input.enabled ?? existing.enabled,
        pinnedTo: command.input.pinnedTo ?? existing.pinnedTo,
        version: existing.version + 1,
        history: nextHistory,
        payload: validated.value,
        deletedAt: null,
        updatedAt: nowMs,
        circuitBreaker: {
          consecutiveErrors: 0,
          lastError: null,
          lastRunAt: existing.circuitBreaker.lastRunAt,
          trippedAt: null,
        },
      };
      next[existingIdx] = updated;
      affectedId = updated.id;
      summary = `更新实验扩展「${name}」(v${updated.version})`;
    } else {
      const id = command.input.id?.trim() || makeExtensionId(workspaceId, validated.value.kind, name);
      const created: LabExtensionRecord = {
        id,
        workspaceId,
        kind: validated.value.kind,
        name,
        description: (command.input.description ?? '').trim(),
        enabled: command.input.enabled ?? true,
        pinnedTo: command.input.pinnedTo ?? 'none',
        version: 1,
        history: [],
        payload: validated.value,
        circuitBreaker: {
          consecutiveErrors: 0,
          lastError: null,
          lastRunAt: null,
          trippedAt: null,
        },
        createdAt: nowMs,
        updatedAt: nowMs,
        deletedAt: null,
      };
      next.unshift(created);
      affectedId = created.id;
      summary = `创建实验扩展「${name}」`;
    }
  } else if (command.type === 'toggle_extension') {
    const target = next.find((e) => e.id === command.id && e.deletedAt === null);
    if (!target) {
      return { ok: false, code: 'NOT_FOUND', message: `未找到实验扩展 ${command.id}` };
    }
    target.enabled = command.enabled;
    if (command.enabled && target.circuitBreaker.trippedAt) {
      target.circuitBreaker = {
        ...target.circuitBreaker,
        consecutiveErrors: 0,
        trippedAt: null,
      };
    }
    target.updatedAt = nowMs;
    affectedId = target.id;
    summary = `${command.enabled ? '启用' : '停用'}实验扩展「${target.name}」`;
  } else if (command.type === 'pin_extension') {
    const target = next.find((e) => e.id === command.id && e.deletedAt === null);
    if (!target) {
      return { ok: false, code: 'NOT_FOUND', message: `未找到实验扩展 ${command.id}` };
    }
    target.pinnedTo = command.pinnedTo;
    target.updatedAt = nowMs;
    affectedId = target.id;
    summary = `将「${target.name}」挂载到 ${command.pinnedTo}`;
  } else if (command.type === 'rollback_extension') {
    const target = next.find((e) => e.id === command.id && e.deletedAt === null);
    if (!target) {
      return { ok: false, code: 'NOT_FOUND', message: `未找到实验扩展 ${command.id}` };
    }
    if (target.history.length === 0) {
      return { ok: false, code: 'VALIDATION_ERROR', message: '该实验扩展暂无历史版本可回滚' };
    }
    const snap =
      command.targetVersion !== undefined
        ? target.history.find((h) => h.version === command.targetVersion)
        : target.history[0];
    if (!snap) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: `未找到历史版本 v${command.targetVersion}`,
      };
    }
    const restoredHistory = [
      {
        version: target.version,
        savedAt: new Date(target.updatedAt).toISOString(),
        note: `回滚前 v${target.version}`,
        payload: deepClone(target.payload),
      },
      ...target.history.filter((h) => h.version !== snap.version),
    ].slice(0, MAX_HISTORY_VERSIONS);
    target.payload = deepClone(snap.payload);
    target.kind = snap.payload.kind;
    target.version += 1;
    target.history = restoredHistory;
    target.circuitBreaker = {
      consecutiveErrors: 0,
      lastError: null,
      lastRunAt: target.circuitBreaker.lastRunAt,
      trippedAt: null,
    };
    target.updatedAt = nowMs;
    affectedId = target.id;
    summary = `回滚「${target.name}」至 v${snap.version} 内容`;
  } else if (command.type === 'reset_circuit_breaker') {
    const target = next.find((e) => e.id === command.id && e.deletedAt === null);
    if (!target) {
      return { ok: false, code: 'NOT_FOUND', message: `未找到实验扩展 ${command.id}` };
    }
    target.circuitBreaker = {
      consecutiveErrors: 0,
      lastError: null,
      lastRunAt: target.circuitBreaker.lastRunAt,
      trippedAt: null,
    };
    target.enabled = true;
    target.updatedAt = nowMs;
    affectedId = target.id;
    summary = `重置「${target.name}」熔断并重新启用`;
  } else if (command.type === 'record_run_result') {
    const target = next.find((e) => e.id === command.id && e.deletedAt === null);
    if (!target) {
      return { ok: false, code: 'NOT_FOUND', message: `未找到实验扩展 ${command.id}` };
    }
    if (command.ok) {
      target.circuitBreaker = {
        consecutiveErrors: 0,
        lastError: null,
        lastRunAt: nowIso,
        trippedAt: null,
      };
    } else {
      const nextErrs = target.circuitBreaker.consecutiveErrors + 1;
      const tripped = nextErrs >= CIRCUIT_BREAKER_THRESHOLD;
      target.circuitBreaker = {
        consecutiveErrors: nextErrs,
        lastError: (command.error ?? '执行失败').slice(0, 240),
        lastRunAt: nowIso,
        trippedAt: tripped ? nowIso : target.circuitBreaker.trippedAt,
      };
      if (tripped) {
        target.enabled = false;
      }
    }
    target.updatedAt = nowMs;
    affectedId = target.id;
    summary = `记录「${target.name}」运行结果`;
  } else if (command.type === 'remove_extension') {
    const target = next.find((e) => e.id === command.id && e.deletedAt === null);
    if (!target) {
      return { ok: false, code: 'NOT_FOUND', message: `未找到实验扩展 ${command.id}` };
    }
    target.deletedAt = nowMs;
    target.enabled = false;
    target.pinnedTo = 'none';
    target.updatedAt = nowMs;
    affectedId = target.id;
    summary = `删除实验扩展「${target.name}」`;
  }

  const nextRevision = state.revision + 1;
  const undoPatch: LabUndoPatch = {
    patchId: `lab-undo-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
    summary,
    createdAt: nowMs,
    previousExtensions: prevClone,
  };
  return {
    ok: true,
    value: {
      nextState: { extensions: next, revision: nextRevision },
      affectedId,
      undoPatch,
    },
  };
}

function toPublicSnapshot(state: RawLabState): LabSnapshot {
  return {
    extensions: deepClone(state.extensions.filter((e) => e.deletedAt === null)),
    revision: state.revision,
  };
}

export class InMemoryLabRepository implements LabRepository {
  private state: RawLabState;
  private readonly workspaceId: string;

  constructor(workspaceId: string = DEFAULT_WORKSPACE_ID, initial: LabExtensionRecord[] = []) {
    this.workspaceId = workspaceId;
    this.state = {
      extensions: deepClone(initial),
      revision: 0,
    };
  }

  async loadLab(): Promise<LabSnapshot> {
    return toPublicSnapshot(this.state);
  }

  async execute(command: LabCommand): Promise<StudioResult<LabCommandReceipt>> {
    const res = applyLabCommandPure(this.workspaceId, this.state, command, Date.now());
    if (!res.ok) return res;
    this.state = res.value.nextState;
    return {
      ok: true,
      value: {
        snapshot: toPublicSnapshot(this.state),
        affectedId: res.value.affectedId,
        undoPatch: res.value.undoPatch,
      },
    };
  }

  async undo(patch: LabUndoPatch): Promise<StudioResult<LabSnapshot>> {
    this.state = {
      extensions: deepClone(patch.previousExtensions),
      revision: this.state.revision + 1,
    };
    return { ok: true, value: toPublicSnapshot(this.state) };
  }
}

export class DexieLabRepository implements LabRepository {
  private readonly workspaceId?: string;

  constructor(workspaceId?: string) {
    this.workspaceId = workspaceId;
  }

  private resolveWorkspaceId(): string {
    return this.workspaceId ?? getActiveWorkspaceId();
  }

  private async readRaw(wsId: string): Promise<RawLabState> {
    const [rows, revRow] = await Promise.all([
      db.labExtensions.where('workspaceId').equals(wsId).toArray(),
      db.settings.get(`lab_revision::${wsId}`),
    ]);
    rows.sort((a, b) => b.updatedAt - a.updatedAt);
    return {
      extensions: rows,
      revision: typeof revRow?.value === 'number' ? revRow.value : 0,
    };
  }

  private async writeRaw(wsId: string, state: RawLabState): Promise<void> {
    await db.transaction('rw', [db.labExtensions, db.settings], async () => {
      // Strictly scoped by workspaceId — never call table.clear()
      await db.labExtensions.where('workspaceId').equals(wsId).delete();
      if (state.extensions.length > 0) {
        await db.labExtensions.bulkPut(state.extensions);
      }
      await db.settings.put({ key: `lab_revision::${wsId}`, value: state.revision });
    });
  }

  async loadLab(): Promise<LabSnapshot> {
    const wsId = this.resolveWorkspaceId();
    const raw = await this.readRaw(wsId);
    return toPublicSnapshot(raw);
  }

  async execute(command: LabCommand): Promise<StudioResult<LabCommandReceipt>> {
    const wsId = this.resolveWorkspaceId();
    const raw = await this.readRaw(wsId);
    const res = applyLabCommandPure(wsId, raw, command, Date.now());
    if (!res.ok) return res;
    await this.writeRaw(wsId, res.value.nextState);
    notifyLabChanged(wsId);
    return {
      ok: true,
      value: {
        snapshot: toPublicSnapshot(res.value.nextState),
        affectedId: res.value.affectedId,
        undoPatch: res.value.undoPatch,
      },
    };
  }

  async undo(patch: LabUndoPatch): Promise<StudioResult<LabSnapshot>> {
    const wsId = this.resolveWorkspaceId();
    const raw = await this.readRaw(wsId);
    const nextState: RawLabState = {
      extensions: deepClone(patch.previousExtensions),
      revision: raw.revision + 1,
    };
    await this.writeRaw(wsId, nextState);
    notifyLabChanged(wsId);
    return { ok: true, value: toPublicSnapshot(nextState) };
  }
}

export const defaultLabRepository: LabRepository = new DexieLabRepository();

export function getLabRepositoryForWorkspace(workspaceId: string): LabRepository {
  return new DexieLabRepository(workspaceId);
}
