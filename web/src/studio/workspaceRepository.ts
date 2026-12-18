import { db } from '../lib/db';
import type { DisciplineId } from '../types/paper';
import type {
  StudioResult,
  WorkspaceCommand,
  WorkspaceIcon,
  WorkspaceRecord,
  WorkspaceRepository,
  WorkspaceSnapshot,
} from './contracts';
import { createDefaultPermissionPolicy } from './disciplinePacks';

export const DEFAULT_WORKSPACE_ID = 'ai-cs';
const ACTIVE_WS_STORAGE_KEY = 'hf_paper_pulse_active_workspace_v1';
const WS_SEEDED_KEY = 'studio_workspaces_seeded_v1';
const WS_REVISION_KEY = 'studio_workspaces_revision_v1';

interface RawWorkspaceState {
  workspaces: WorkspaceRecord[];
  revision: number;
}

function cloneWorkspaces(rows: WorkspaceRecord[]): WorkspaceRecord[] {
  return rows.map((r) => JSON.parse(JSON.stringify(r)) as WorkspaceRecord);
}

function createBuiltInWorkspaces(now = Date.now()): WorkspaceRecord[] {
  return [
    {
      id: 'ai-cs',
      name: 'AI / CS 科研情报',
      discipline: 'ai-cs',
      icon: 'cpu',
      builtIn: true,
      onboardingCompleted: true,
      selectedSubfields: ['ai-agents', 'ai-multimodal'],
      rankingPreset: 'balanced',
      permissionPolicy: createDefaultPermissionPolicy(),
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: 'github-radar',
      name: 'GitHub 开源雷达',
      discipline: 'github-radar',
      icon: 'github',
      builtIn: true,
      onboardingCompleted: false,
      selectedSubfields: [],
      rankingPreset: 'balanced',
      permissionPolicy: createDefaultPermissionPolicy(),
      createdAt: now + 1,
      updatedAt: now + 1,
      deletedAt: null,
    },
    {
      id: 'medicine',
      name: '医学循证科研',
      discipline: 'medicine',
      icon: 'stethoscope',
      builtIn: true,
      onboardingCompleted: false,
      selectedSubfields: [],
      rankingPreset: 'evidence_first',
      permissionPolicy: createDefaultPermissionPolicy(),
      createdAt: now + 2,
      updatedAt: now + 2,
      deletedAt: null,
    },
  ];
}

// WHY: Enforce explicit built-in workspace order (AI/CS -> GitHub Radar -> Medicine)
// even for existing installations whose IndexedDB rows still carry earlier createdAt values.
const BUILT_IN_WORKSPACE_ORDER: Record<string, number> = {
  'ai-cs': 0,
  'github-radar': 1,
  medicine: 2,
};

function workspaceSortRank(ws: WorkspaceRecord): number {
  if (!ws.builtIn) return 100;
  return BUILT_IN_WORKSPACE_ORDER[ws.id] ?? 50;
}

// ----------------------------------------------------------------------------
// Active Workspace State + Subscriptions (framework-free)
// ----------------------------------------------------------------------------

function readStoredActiveWorkspaceId(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(ACTIVE_WS_STORAGE_KEY)?.trim();
      if (saved) return saved;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_WORKSPACE_ID;
}

let activeWorkspaceIdState = readStoredActiveWorkspaceId();

type ActiveWorkspaceListener = (workspaceId: string) => void;
const activeWorkspaceListeners = new Set<ActiveWorkspaceListener>();

type WorkspaceSnapshotListener = (snapshot: WorkspaceSnapshot) => void;
const workspaceSnapshotListeners = new Set<WorkspaceSnapshotListener>();

export function getActiveWorkspaceId(): string {
  return activeWorkspaceIdState;
}

export function setActiveWorkspaceId(nextId: string): void {
  const clean = nextId.trim() || DEFAULT_WORKSPACE_ID;
  if (clean === activeWorkspaceIdState) return;
  activeWorkspaceIdState = clean;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(ACTIVE_WS_STORAGE_KEY, clean);
    }
  } catch {
    // ignore storage errors
  }
  for (const fn of activeWorkspaceListeners) {
    try {
      fn(clean);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribeActiveWorkspaceChanges(listener: ActiveWorkspaceListener): () => void {
  activeWorkspaceListeners.add(listener);
  return () => {
    activeWorkspaceListeners.delete(listener);
  };
}

export function subscribeWorkspaceChanges(listener: WorkspaceSnapshotListener): () => void {
  workspaceSnapshotListeners.add(listener);
  return () => {
    workspaceSnapshotListeners.delete(listener);
  };
}

function notifyWorkspaceSnapshot(snapshot: WorkspaceSnapshot): void {
  for (const fn of workspaceSnapshotListeners) {
    try {
      fn(snapshot);
    } catch {
      // ignore subscriber errors
    }
  }
}

function buildSnapshot(state: RawWorkspaceState, activeId = getActiveWorkspaceId()): WorkspaceSnapshot {
  const active = state.workspaces
    .filter((w) => w.deletedAt === null)
    .sort((a, b) => workspaceSortRank(a) - workspaceSortRank(b) || a.createdAt - b.createdAt);
  const resolvedActive = active.some((w) => w.id === activeId)
    ? activeId
    : active[0]?.id ?? DEFAULT_WORKSPACE_ID;
  return {
    workspaces: cloneWorkspaces(active),
    activeWorkspaceId: resolvedActive,
    revision: state.revision,
  };
}

function slugifyWorkspace(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);
  return cleaned || 'space';
}

function applyWorkspaceCommand(
  current: RawWorkspaceState,
  command: WorkspaceCommand,
  now = Date.now(),
): StudioResult<RawWorkspaceState> {
  const next = cloneWorkspaces(current.workspaces);

  switch (command.type) {
    case 'create_workspace': {
      const name = command.input.name.trim();
      if (!name || name.length > 40) {
        return { ok: false, code: 'VALIDATION_ERROR', message: '空间名称须为 1–40 个字符' };
      }
      const discipline: DisciplineId =
        command.input.discipline === 'medicine'
          ? 'medicine'
          : command.input.discipline === 'github-radar'
            ? 'github-radar'
            : 'ai-cs';
      const icon: WorkspaceIcon =
        command.input.icon ??
        (discipline === 'medicine'
          ? 'stethoscope'
          : discipline === 'github-radar'
            ? 'github'
            : 'cpu');
      const id = `ws-${slugifyWorkspace(name)}-${Math.random().toString(36).slice(2, 6)}`;
      next.push({
        id,
        name,
        discipline,
        icon,
        builtIn: false,
        onboardingCompleted: false,
        selectedSubfields: [],
        rankingPreset: discipline === 'medicine' ? 'evidence_first' : 'balanced',
        permissionPolicy: createDefaultPermissionPolicy(),
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
      return { ok: true, value: { workspaces: next, revision: current.revision + 1 } };
    }

    case 'complete_onboarding': {
      const idx = next.findIndex((w) => w.id === command.workspaceId && w.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `未找到空间 ${command.workspaceId}` };
      }
      next[idx] = {
        ...next[idx],
        onboardingCompleted: true,
        selectedSubfields: Array.from(new Set(command.selectedSubfields.map((s) => s.trim()).filter(Boolean))),
        rankingPreset: command.rankingPreset ?? next[idx].rankingPreset,
        updatedAt: now,
      };
      return { ok: true, value: { workspaces: next, revision: current.revision + 1 } };
    }

    case 'reopen_onboarding': {
      const idx = next.findIndex((w) => w.id === command.workspaceId && w.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `未找到空间 ${command.workspaceId}` };
      }
      next[idx] = { ...next[idx], onboardingCompleted: false, updatedAt: now };
      return { ok: true, value: { workspaces: next, revision: current.revision + 1 } };
    }

    case 'update_permissions': {
      const idx = next.findIndex((w) => w.id === command.workspaceId && w.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `未找到空间 ${command.workspaceId}` };
      }
      next[idx] = {
        ...next[idx],
        permissionPolicy: JSON.parse(JSON.stringify(command.policy)),
        updatedAt: now,
      };
      return { ok: true, value: { workspaces: next, revision: current.revision + 1 } };
    }

    case 'rename_workspace': {
      const name = command.name.trim();
      if (!name || name.length > 40) {
        return { ok: false, code: 'VALIDATION_ERROR', message: '空间名称须为 1–40 个字符' };
      }
      const idx = next.findIndex((w) => w.id === command.workspaceId && w.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `未找到空间 ${command.workspaceId}` };
      }
      next[idx] = { ...next[idx], name, updatedAt: now };
      return { ok: true, value: { workspaces: next, revision: current.revision + 1 } };
    }

    case 'remove_workspace': {
      const idx = next.findIndex((w) => w.id === command.workspaceId && w.deletedAt === null);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', message: `未找到空间 ${command.workspaceId}` };
      }
      if (next[idx].builtIn) {
        return { ok: false, code: 'VALIDATION_ERROR', message: '内置学科空间不可删除' };
      }
      next[idx] = { ...next[idx], deletedAt: now, updatedAt: now };
      return { ok: true, value: { workspaces: next, revision: current.revision + 1 } };
    }
  }
}

// ============================================================================
// Adapter 1: InMemoryWorkspaceRepository
// ============================================================================

export class InMemoryWorkspaceRepository implements WorkspaceRepository {
  private state: RawWorkspaceState;
  private activeId: string;

  constructor(initial?: WorkspaceRecord[], activeId = DEFAULT_WORKSPACE_ID) {
    this.state = {
      workspaces: initial ? cloneWorkspaces(initial) : createBuiltInWorkspaces(),
      revision: 1,
    };
    this.activeId = activeId;
  }

  async loadWorkspaces(): Promise<WorkspaceSnapshot> {
    return buildSnapshot(this.state, this.activeId);
  }

  async execute(command: WorkspaceCommand): Promise<StudioResult<WorkspaceSnapshot>> {
    const res = applyWorkspaceCommand(this.state, command);
    if (!res.ok) return res;
    this.state = res.value;
    return { ok: true, value: buildSnapshot(this.state, this.activeId) };
  }
}

// ============================================================================
// Adapter 2: DexieWorkspaceRepository (IndexedDB v6)
// ============================================================================

export class DexieWorkspaceRepository implements WorkspaceRepository {
  private static seedInFlight: Promise<void> | null = null;

  private async ensureBuiltInWorkspaces(): Promise<void> {
    if (DexieWorkspaceRepository.seedInFlight) {
      return DexieWorkspaceRepository.seedInFlight;
    }
    const task = (async () => {
      const [seededRow, revRow, rows] = await Promise.all([
        db.settings.get(WS_SEEDED_KEY),
        db.settings.get(WS_REVISION_KEY),
        db.workspaces.toArray(),
      ]);
      const builtIns = createBuiltInWorkspaces();
      const existingIds = new Set(rows.map((r) => r.id));
      const missingBuiltIns = builtIns.filter((b) => !existingIds.has(b.id));
      if (!seededRow?.value || rows.length === 0 || missingBuiltIns.length > 0) {
        const nextRev = typeof revRow?.value === 'number' ? revRow.value : 1;
        await db.transaction('rw', [db.workspaces, db.settings], async () => {
          if (missingBuiltIns.length > 0) {
            await db.workspaces.bulkPut(missingBuiltIns);
          }
          await db.settings.bulkPut([
            { key: WS_SEEDED_KEY, value: true },
            { key: WS_REVISION_KEY, value: nextRev },
          ]);
        });
      }
    })();
    DexieWorkspaceRepository.seedInFlight = task;
    try {
      await task;
    } finally {
      if (DexieWorkspaceRepository.seedInFlight === task) {
        DexieWorkspaceRepository.seedInFlight = null;
      }
    }
  }

  private async readRawState(): Promise<RawWorkspaceState> {
    await this.ensureBuiltInWorkspaces();
    const [revRow, rows] = await Promise.all([
      db.settings.get(WS_REVISION_KEY),
      db.workspaces.toArray(),
    ]);
    const revision = typeof revRow?.value === 'number' ? revRow.value : 1;
    return { workspaces: rows, revision };
  }

  private async writeRawState(next: RawWorkspaceState): Promise<void> {
    await db.transaction('rw', [db.workspaces, db.settings], async () => {
      if (next.workspaces.length > 0) {
        await db.workspaces.bulkPut(next.workspaces);
      }
      await db.settings.bulkPut([
        { key: WS_SEEDED_KEY, value: true },
        { key: WS_REVISION_KEY, value: next.revision },
      ]);
    });
  }

  async loadWorkspaces(): Promise<WorkspaceSnapshot> {
    const raw = await this.readRawState();
    return buildSnapshot(raw, getActiveWorkspaceId());
  }

  async execute(command: WorkspaceCommand): Promise<StudioResult<WorkspaceSnapshot>> {
    const current = await this.readRawState();
    const res = applyWorkspaceCommand(current, command);
    if (!res.ok) return res;
    await this.writeRawState(res.value);
    const snap = buildSnapshot(res.value, getActiveWorkspaceId());
    if (command.type === 'remove_workspace' && getActiveWorkspaceId() === command.workspaceId) {
      setActiveWorkspaceId(DEFAULT_WORKSPACE_ID);
    }
    notifyWorkspaceSnapshot(snap);
    return { ok: true, value: snap };
  }
}

export const defaultWorkspaceRepository: WorkspaceRepository = new DexieWorkspaceRepository();
