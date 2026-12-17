import { db } from '../lib/db';
import type { DisciplineId, RankingWeights } from '../types/paper';
import type {
  AgentAuditLogRecord,
  AgentPermissionPolicy,
  PermissionDecision,
  PermissionRiskTier,
  SourceUpsertInput,
  StudioProfileSnapshot,
  StudioResult,
  TopicUpsertInput,
  WorkspaceRecord,
} from './contracts';
import { createDefaultPermissionPolicy } from './disciplinePacks';
import { extractNormalizedAction, resolveCapabilityRiskTier } from './capabilityRegistry';

export const PERMISSION_TIER_META: Record<
  PermissionRiskTier,
  { label: string; description: string; examples: string }
> = {
  L0_READ: {
    label: 'L0 · 只读检索',
    description: '本地文献检索、论文解剖、阅读统计与学术核验',
    examples: 'search_local_intel / read_item_anatomy / verify_pubmed',
  },
  L1_UI: {
    label: 'L1 · 界面操控',
    description: '切换频道、时间窗、主题排版、打开论文或知识树',
    examples: 'control_ui / focus_topic / upsert_knowledge_tree',
  },
  L2_WRITE: {
    label: 'L2 · 本地可逆写入',
    description: '添加/修改主题、信源、笔记、阅读队列或导入文献（支持一键撤销）',
    examples: 'manage_topics / manage_notes / import_pmid_or_doi',
  },
  L3_HIGH_RISK: {
    label: 'L3 · 高风险操作',
    description: '删除信源/主题/笔记/队列条目，或触发外部实时全量抓取',
    examples: 'remove / fetch_now',
  },
};

function extractActionName(_tool: string, args?: Record<string, unknown>): string {
  return extractNormalizedAction(args);
}

export function resolveToolRiskTier(
  tool: string,
  args?: Record<string, unknown>,
): PermissionRiskTier {
  return resolveCapabilityRiskTier(tool, args);
}

function buildHumanActionSummary(tool: string, action: string, args?: Record<string, unknown>): string {
  const hint =
    (typeof args?.label === 'string' && args.label) ||
    (typeof args?.title === 'string' && args.title) ||
    (typeof args?.name === 'string' && args.name) ||
    (typeof args?.query === 'string' && args.query) ||
    (typeof args?.paperId === 'string' && args.paperId) ||
    (typeof args?.arxivId === 'string' && args.arxivId) ||
    (typeof args?.identifier === 'string' && args.identifier) ||
    '';
  const suffix = hint ? `「${hint.slice(0, 36)}」` : '';
  return `${tool}:${action}${suffix}`;
}

export interface PermissionEvaluation {
  decision: PermissionDecision;
  tier: PermissionRiskTier;
  action: string;
  reason: string;
  summary: string;
}

export function evaluateAgentToolPermission(
  policy: AgentPermissionPolicy,
  req: {
    tool: string;
    args?: Record<string, unknown>;
    activeWorkspaceId: string;
    targetWorkspaceId?: string;
  },
): PermissionEvaluation {
  const action = extractActionName(req.tool, req.args);
  const tier = resolveToolRiskTier(req.tool, req.args);
  const summary = buildHumanActionSummary(req.tool, action, req.args);

  // 1. Cross-workspace isolation boundary (never bypassed!)
  if (req.targetWorkspaceId && req.targetWorkspaceId !== req.activeWorkspaceId) {
    if (!policy.allowCrossWorkspaceRead) {
      return {
        decision: 'deny',
        tier,
        action,
        summary,
        reason: `当前空间禁止跨空间访问「${req.targetWorkspaceId}」（可在研究工作台 → 权限面板开启跨空间只读）`,
      };
    }
    if (tier !== 'L0_READ') {
      return {
        decision: 'deny',
        tier,
        action,
        summary,
        reason: `严禁跨空间执行写入或高风险操作（目标空间 ${req.targetWorkspaceId}）`,
      };
    }
    return {
      decision: 'ask',
      tier,
      action,
      summary,
      reason: `跨空间只读请求（目标空间 ${req.targetWorkspaceId}）需人工确认`,
    };
  }

  // 2. Per-tool:action override -> Per-tool override (cannot downgrade L3_HIGH_RISK) -> Risk-tier policy
  const scopedKey = `${req.tool}:${action}`;
  const overrides = policy.toolOverrides ?? {};
  const exactOverride = Object.prototype.hasOwnProperty.call(overrides, scopedKey)
    ? overrides[scopedKey]
    : undefined;
  const parentOverride = Object.prototype.hasOwnProperty.call(overrides, req.tool)
    ? overrides[req.tool]
    : undefined;
  const effectiveParent =
    tier === 'L3_HIGH_RISK' && parentOverride === 'allow' ? undefined : parentOverride;
  const override = exactOverride ?? effectiveParent;
  const decision: PermissionDecision = override ?? policy.tiers?.[tier] ?? 'ask';

  const reason =
    decision === 'deny'
      ? `当前空间权限策略已禁用 ${PERMISSION_TIER_META[tier].label}（${scopedKey}）`
      : decision === 'ask'
        ? `${PERMISSION_TIER_META[tier].label} 操作需要你的当面确认后方可执行`
        : `当前空间策略允许自动执行 ${PERMISSION_TIER_META[tier].label}`;

  return { decision, tier, action, reason, summary };
}

/**
 * Physically prunes tools that are strictly denied by policy from BOTH validTools
 * and REACT_SYSTEM_PROMPT so prompt-injection cannot even invoke them.
 */
export function buildPermittedToolSet<T extends string>(
  allTools: readonly T[],
  policy: AgentPermissionPolicy,
): Set<T> {
  const permitted = new Set<T>();
  for (const tool of allTools) {
    if (policy.toolOverrides?.[tool] === 'deny') {
      continue;
    }
    // Multi-action studio tools remain available as long as at least one action isn't denied
    if (
      tool === 'manage_sources' ||
      tool === 'manage_topics' ||
      tool === 'manage_notes' ||
      tool === 'manage_reading'
    ) {
      const sampleActions =
        tool === 'manage_sources'
          ? ['list', 'toggle', 'remove']
          : tool === 'manage_topics'
            ? ['list', 'focus_topic', 'upsert_boost', 'remove']
            : tool === 'manage_notes'
              ? ['search', 'add_topic_note', 'remove']
              : ['stats', 'set_status', 'remove'];
      const anyAllowed = sampleActions.some((act) => {
        const tier = resolveToolRiskTier(tool, { action: act });
        const ov = policy.toolOverrides?.[`${tool}:${act}`];
        return (ov ?? policy.tiers?.[tier] ?? 'ask') !== 'deny';
      });
      if (anyAllowed) permitted.add(tool);
      continue;
    }

    const tier = resolveToolRiskTier(tool, {});
    if ((policy.tiers?.[tier] ?? 'ask') !== 'deny') {
      permitted.add(tool);
    }
  }
  return permitted;
}

// ============================================================================
// Audit Log Repository (InMemory + Dexie v6)
// ============================================================================

export interface AgentAuditRepository {
  append(record: Omit<AgentAuditLogRecord, 'id' | 'createdAt'> & { id?: string; createdAt?: number }): Promise<AgentAuditLogRecord>;
  listForWorkspace(workspaceId: string, limit?: number): Promise<AgentAuditLogRecord[]>;
}

type AuditListener = (workspaceId: string) => void;
const auditListeners = new Set<AuditListener>();

export function subscribeAuditLogChanges(listener: AuditListener): () => void {
  auditListeners.add(listener);
  return () => {
    auditListeners.delete(listener);
  };
}

function notifyAuditChange(workspaceId: string): void {
  for (const fn of auditListeners) {
    try {
      fn(workspaceId);
    } catch {
      // ignore subscriber errors
    }
  }
}

export class InMemoryAgentAuditRepository implements AgentAuditRepository {
  private logs: AgentAuditLogRecord[] = [];

  async append(
    record: Omit<AgentAuditLogRecord, 'id' | 'createdAt'> & { id?: string; createdAt?: number },
  ): Promise<AgentAuditLogRecord> {
    const now = record.createdAt ?? Date.now();
    const full: AgentAuditLogRecord = {
      ...record,
      id: record.id ?? `audit-${now}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: now,
    };
    this.logs.unshift(full);
    if (this.logs.length > 200) this.logs.length = 200;
    notifyAuditChange(full.workspaceId);
    return full;
  }

  async listForWorkspace(workspaceId: string, limit = 50): Promise<AgentAuditLogRecord[]> {
    return this.logs
      .filter((l) => l.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }
}

export class DexieAgentAuditRepository implements AgentAuditRepository {
  async append(
    record: Omit<AgentAuditLogRecord, 'id' | 'createdAt'> & { id?: string; createdAt?: number },
  ): Promise<AgentAuditLogRecord> {
    const now = record.createdAt ?? Date.now();
    const full: AgentAuditLogRecord = {
      ...record,
      id: record.id ?? `audit-${now}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: now,
    };
    await db.agentAuditLogs.put(full);
    notifyAuditChange(full.workspaceId);
    return full;
  }

  async listForWorkspace(workspaceId: string, limit = 50): Promise<AgentAuditLogRecord[]> {
    const rows = await db.agentAuditLogs.where('workspaceId').equals(workspaceId).toArray();
    return rows.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }
}

export const defaultAgentAuditRepository: AgentAuditRepository = new DexieAgentAuditRepository();

// ============================================================================
// Workspace Config Portable Export / Import (STRICTLY ZERO SECRETS)
// ============================================================================

export interface WorkspaceConfigExportBundle {
  schema: 'paperpulse-workspace-config/v1';
  exportedAt: string;
  workspace: {
    name: string;
    discipline: DisciplineId;
    selectedSubfields: string[];
    rankingPreset: string;
    permissionPolicy: AgentPermissionPolicy;
  };
  sources: SourceUpsertInput[];
  topics: TopicUpsertInput[];
  weights?: Partial<RankingWeights>;
}

export function exportWorkspaceConfigJson(params: {
  workspace: WorkspaceRecord;
  profile: StudioProfileSnapshot;
  weights?: Partial<RankingWeights>;
  exportedAt?: string;
}): string {
  const payload: WorkspaceConfigExportBundle = {
    schema: 'paperpulse-workspace-config/v1',
    exportedAt: params.exportedAt ?? new Date().toISOString(),
    workspace: {
      name: params.workspace.name,
      discipline: params.workspace.discipline,
      selectedSubfields: [...params.workspace.selectedSubfields],
      rankingPreset: params.workspace.rankingPreset,
      permissionPolicy: JSON.parse(JSON.stringify(params.workspace.permissionPolicy)) as AgentPermissionPolicy,
    },
    sources: params.profile.sources.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      enabled: s.enabled,
      authorityScore: s.authorityScore,
      builtIn: s.builtIn,
      config: JSON.parse(JSON.stringify(s.config)),
    })),
    topics: params.profile.topics.map((t) => ({
      id: t.id,
      label: t.label,
      keywords: [...t.keywords],
      polarity: t.polarity,
      weight: t.weight,
      muteBehavior: t.muteBehavior,
      color: t.color,
      pinned: t.pinned,
    })),
    ...(params.weights ? { weights: { ...params.weights } } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

const VALID_DECISIONS = new Set<PermissionDecision>(['allow', 'ask', 'deny']);

function sanitizePolicy(raw: unknown): AgentPermissionPolicy {
  const def = createDefaultPermissionPolicy();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Partial<AgentPermissionPolicy>;
  const tiers = { ...def.tiers };
  if (obj.tiers && typeof obj.tiers === 'object') {
    for (const k of ['L0_READ', 'L1_UI', 'L2_WRITE', 'L3_HIGH_RISK'] as const) {
      const v = obj.tiers[k];
      if (v && VALID_DECISIONS.has(v)) tiers[k] = v;
    }
  }
  const toolOverrides: Record<string, PermissionDecision> = {};
  if (obj.toolOverrides && typeof obj.toolOverrides === 'object') {
    for (const [k, v] of Object.entries(obj.toolOverrides)) {
      if (VALID_DECISIONS.has(v)) toolOverrides[k] = v;
    }
  }
  return {
    tiers,
    toolOverrides,
    allowCrossWorkspaceRead: Boolean(obj.allowCrossWorkspaceRead),
    allowedDomainsMode: obj.allowedDomainsMode === 'strict_list' ? 'strict_list' : 'pack_default',
    customAllowedDomains: Array.isArray(obj.customAllowedDomains)
      ? obj.customAllowedDomains.map(String).filter(Boolean)
      : [],
  };
}

export function parseWorkspaceConfigJson(raw: string): StudioResult<WorkspaceConfigExportBundle> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'VALIDATION_ERROR', message: '空间配置 JSON 格式无效' };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, code: 'VALIDATION_ERROR', message: '空间配置必须是 JSON 对象' };
  }
  const obj = parsed as Partial<WorkspaceConfigExportBundle>;
  if (obj.schema !== 'paperpulse-workspace-config/v1' || !obj.workspace) {
    return { ok: false, code: 'VALIDATION_ERROR', message: '不支持的空间配置版本或缺少 workspace 字段' };
  }
  const discipline: DisciplineId = obj.workspace.discipline === 'medicine' ? 'medicine' : 'ai-cs';
  return {
    ok: true,
    value: {
      schema: 'paperpulse-workspace-config/v1',
      exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
      workspace: {
        name: String(obj.workspace.name ?? '导入空间').trim() || '导入空间',
        discipline,
        selectedSubfields: Array.isArray(obj.workspace.selectedSubfields)
          ? obj.workspace.selectedSubfields.map(String)
          : [],
        rankingPreset: String(obj.workspace.rankingPreset ?? 'balanced'),
        permissionPolicy: sanitizePolicy(obj.workspace.permissionPolicy),
      },
      sources: Array.isArray(obj.sources) ? obj.sources : [],
      topics: Array.isArray(obj.topics) ? obj.topics : [],
      ...(obj.weights && typeof obj.weights === 'object' ? { weights: obj.weights } : {}),
    },
  };
}
