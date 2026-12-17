import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ClipboardList,
  Flame,
  FlaskConical,
  Loader2,
  RefreshCw,
  RotateCcw,
  Rss,
  Settings2,
  Shield,
  Sparkles,
} from 'lucide-react';
import { fetchIndexManifest, invalidateDataClientCache, syncLiveHfPapers } from '../lib/dataClient';
import { getGitHubTokenSettings, saveCachedPapers } from '../lib/db';
import { getLocalTodayIsoDate } from '../lib/hfLiveClient';
import { downloadTextFile } from '../lib/exportMarkdown';
import { hapticSuccess, hapticTap } from '../lib/haptics';
import { localizeWorkspaceName, useAppLanguage } from '../lib/i18n';
import { DEFAULT_RANKING_WEIGHTS } from '../lib/ranking';
import { requestFloatingAgent, updateAgentViewportContext } from '../lib/agentUiBus';
import {
  createSourceFetchPipeline,
  defaultAgentAuditRepository,
  defaultLabRepository,
  defaultStudioRepository,
  defaultWorkspaceRepository,
  evaluateViewWidgetBlocks,
  exportWorkspaceConfigJson,
  getActiveWorkspaceId,
  getDisciplinePack,
  parseWorkspaceConfigJson,
  subscribeActiveWorkspaceChanges,
  subscribeAuditLogChanges,
  subscribeLabChanges,
  subscribeStudioProfileChanges,
  subscribeWorkspaceChanges,
  undoStudioPatchById,
  type AgentAuditLogRecord,
  type AgentPermissionPolicy,
  type DeclarativeUiBlock,
  type LabCommand,
  type LabExtensionRecord,
  type LabSnapshot,
  type LabUndoPatch,
  type StudioProfileSnapshot,
  type WorkspaceSnapshot,
} from '../studio';
import { PermissionsPanel } from '../components/studio/PermissionsPanel';
import { LabPanel } from '../components/studio/LabPanel';
import { ActionToast, type ActionToastTone } from '../components/ActionToast';
import { executeUnifiedTool } from '../lib/unifiedAgent';
import type { IndexPaperSummary } from '../types/paper';

type AgentStudioTab = 'lab' | 'permissions' | 'audit';

function parseTab(raw: string | null): AgentStudioTab {
  if (raw === 'permissions' || raw === 'audit') return raw;
  return 'lab';
}

const DECISION_BADGE: Record<AgentAuditLogRecord['decision'], { label: string; cls: string }> = {
  allowed: {
    label: '自动允许',
    cls: 'bg-[var(--tone-good-bg)] text-[var(--tone-good-text)] border-[var(--tone-good-border)]',
  },
  approved_once: {
    label: '单次批准',
    cls: 'bg-[var(--tone-info-bg)] text-[var(--tone-info-text)] border-[var(--tone-info-border)]',
  },
  approved_trusted: {
    label: '空间信任',
    cls: 'bg-[var(--tone-purple-bg)] text-[var(--tone-purple-text)] border-[var(--tone-purple-border)]',
  },
  denied: {
    label: '已拒绝',
    cls: 'bg-[var(--tone-danger-bg)] text-[var(--tone-danger-text)] border-[var(--tone-danger-border)]',
  },
};

/**
 * Pure Agent Studio (/studio): dedicated exclusively to Built-in Agent configuration and outputs:
 * - Tab 1: 🧪 实验产出 (Agent-authored filter rules, declarative view widgets, source recipes & workflows)
 * - Tab 2: 🛡️ 权限策略 (L0–L3 risk tiers, cross-workspace isolation, config JSON export/import)
 * - Tab 3: 📋 执行审计 (Tool execution audit trail with 1-click Undo)
 *
 * Legacy query redirects keep old deep links working seamlessly:
 * - ?tab=sources|topics -> /space?tab=...
 * - ?tab=notes|reading  -> /library?tab=...
 */
export function StudioPage() {
  const navigate = useNavigate();
  const { lang, t } = useAppLanguage();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<AgentStudioTab>(() => parseTab(searchParams.get('tab')));
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string>(() => getActiveWorkspaceId());
  const [workspacesSnap, setWorkspacesSnap] = useState<WorkspaceSnapshot | null>(null);
  const [profile, setProfile] = useState<StudioProfileSnapshot | null>(null);
  const [labSnap, setLabSnap] = useState<LabSnapshot>({ extensions: [], revision: 0 });
  const [busyLabId, setBusyLabId] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<AgentAuditLogRecord[]>([]);
  const [undoneAuditPatches, setUndoneAuditPatches] = useState<Record<string, boolean>>({});
  const [allItems, setAllItems] = useState<IndexPaperSummary[]>([]);
  const [busySync, setBusySync] = useState(false);
  const [toast, setToast] = useState<{
    text: string;
    tone: ActionToastTone;
    labUndoPatch?: LabUndoPatch;
  } | null>(null);

  const activeWorkspace = useMemo(
    () => workspacesSnap?.workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspacesSnap, activeWorkspaceId],
  );
  const activePack = useMemo(
    () =>
      getDisciplinePack(
        activeWorkspace?.discipline ??
          (activeWorkspaceId === 'medicine'
            ? 'medicine'
            : activeWorkspaceId === 'github-radar'
              ? 'github-radar'
              : 'ai-cs'),
      ),
    [activeWorkspace, activeWorkspaceId],
  );

  useEffect(() => {
    const raw = searchParams.get('tab');
    if (raw === 'sources' || raw === 'topics') {
      navigate(`/space?tab=${raw}`, { replace: true });
      return;
    }
    if (raw === 'notes' || raw === 'reading') {
      navigate(`/library?tab=${raw}`, { replace: true });
      return;
    }
    setActiveTab(parseTab(raw));
  }, [navigate, searchParams]);

  useEffect(() => {
    updateAgentViewportContext({ route: `/studio?tab=${activeTab}` });
  }, [activeTab]);

  useEffect(() => {
    let alive = true;
    void defaultWorkspaceRepository.loadWorkspaces().then((snap) => {
      if (alive) setWorkspacesSnap(snap);
    });
    const unsubWs = subscribeWorkspaceChanges((snap) => {
      if (alive) setWorkspacesSnap(snap);
    });
    const unsubActive = subscribeActiveWorkspaceChanges((nextId) => {
      if (alive) setActiveWorkspaceIdState(nextId);
    });
    return () => {
      alive = false;
      unsubWs();
      unsubActive();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void defaultStudioRepository.loadProfile().then((snap) => {
      if (alive) setProfile(snap);
    });
    void defaultLabRepository.loadLab().then((snap) => {
      if (alive) setLabSnap(snap);
    });
    void defaultAgentAuditRepository.listForWorkspace(activeWorkspaceId, 60).then((logs) => {
      if (alive) setAuditLogs(logs);
    });
    void fetchIndexManifest(false, activeWorkspaceId)
      .then((m) => {
        if (alive) setAllItems(m.recent_papers);
      })
      .catch(() => {
        if (alive) setAllItems([]);
      });
    const unsubProfile = subscribeStudioProfileChanges((snap, wsId) => {
      if (alive && (!wsId || wsId === activeWorkspaceId)) setProfile(snap);
    });
    const unsubLab = subscribeLabChanges((wsId) => {
      if (alive && wsId === activeWorkspaceId) {
        void defaultLabRepository.loadLab().then((snap) => {
          if (alive) setLabSnap(snap);
        });
      }
    });
    const unsubAudit = subscribeAuditLogChanges((wsId) => {
      if (alive && wsId === activeWorkspaceId) {
        void defaultAgentAuditRepository.listForWorkspace(activeWorkspaceId, 60).then((logs) => {
          if (alive) setAuditLogs(logs);
        });
      }
    });
    return () => {
      alive = false;
      unsubProfile();
      unsubLab();
      unsubAudit();
    };
  }, [activeWorkspaceId]);

  const showToast = useCallback(
    (text: string, tone: ActionToastTone = 'info', labUndoPatch?: LabUndoPatch) => {
      setToast({ text, tone, labUndoPatch });
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  const handleQuickSyncFeed = useCallback(async () => {
    if (busySync) return;
    setBusySync(true);
    try {
      const isAiWorkspace = !activeWorkspace || activeWorkspace.discipline === 'ai-cs';
      let hfCount = 0;
      let hfDates = 0;
      let customCount = 0;
      let failedCount = 0;

      if (isAiWorkspace) {
        const res = await syncLiveHfPapers(14);
        hfCount = res.fetchedCount;
        hfDates = res.datesCount;
      }

      const currentProfile = profile ?? (await defaultStudioRepository.loadProfile());
      const enabledSources = currentProfile.sources.filter(
        (s) => s.enabled && s.deletedAt === null && (!isAiWorkspace || s.kind !== 'hf_daily'),
      );
      if (enabledSources.length > 0) {
        const ghCfg = await getGitHubTokenSettings();
        const fetcher = createSourceFetchPipeline();
        const batch = await fetcher.fetchAllEnabled(enabledSources, {
          date: getLocalTodayIsoDate(),
          concurrency: 3,
          githubToken: ghCfg.token || undefined,
        });
        failedCount = batch.failed.length;
        const telemetryBatch = batch.succeeded.map((okRes) => ({
          sourceId: okRes.sourceId,
          fetchedAt: okRes.fetchedAt,
          itemCount: okRes.items.length,
          error: null as string | null,
        }));
        const papersToCache = batch.succeeded.flatMap((okRes) =>
          okRes.items.map((paper) => ({
            id: paper.id,
            workspaceId: activeWorkspaceId,
            date: paper.date,
            paper,
            markdown: null,
            source: 'live_custom' as const,
            updatedAt: okRes.fetchedAt,
          })),
        );
        customCount = papersToCache.length;
        if (telemetryBatch.length > 0) {
          if (defaultStudioRepository.recordFetchTelemetryBatch) {
            await defaultStudioRepository.recordFetchTelemetryBatch(telemetryBatch);
          } else {
            for (const t of telemetryBatch) {
              await defaultStudioRepository.recordFetchTelemetry(t.sourceId, t);
            }
          }
        }
        if (papersToCache.length > 0) {
          await saveCachedPapers(papersToCache);
        }
      }

      invalidateDataClientCache();
      const m = await fetchIndexManifest(true, activeWorkspaceId);
      setAllItems(m.recent_papers);
      const parts: string[] = [];
      if (hfCount > 0) parts.push(`HF 近 ${hfDates} 天 ${hfCount} 篇`);
      if (customCount > 0) parts.push(`启用源入库 ${customCount} 条`);
      if (failedCount > 0) parts.push(`${failedCount} 源失败`);
      hapticSuccess();
      showToast(
        parts.length > 0
          ? `已刷新「${activeWorkspace?.name ?? activePack.shortLabel}」：${parts.join(' · ')}`
          : `已刷新「${activeWorkspace?.name ?? activePack.shortLabel}」情报流（共 ${m.recent_papers.length} 条）`,
        failedCount > 0 ? 'warning' : 'success',
      );
    } catch (err) {
      showToast(`同步失败：${err instanceof Error ? err.message : '网络异常'}`, 'error');
    } finally {
      setBusySync(false);
    }
  }, [activePack.shortLabel, activeWorkspace, activeWorkspaceId, busySync, profile, showToast]);

  const handleTabChange = (tab: AgentStudioTab) => {
    hapticTap(5);
    setActiveTab(tab);
    setSearchParams({ tab }, { replace: true });
  };

  const handleExecuteLab = useCallback(
    async (cmd: LabCommand) => {
      hapticTap(8);
      const res = await defaultLabRepository.execute(cmd);
      if (!res.ok) {
        showToast(res.message, 'error');
        return;
      }
      hapticSuccess();
      setLabSnap(res.value.snapshot);
      showToast(res.value.undoPatch.summary, 'success', res.value.undoPatch);
    },
    [showToast],
  );

  const handleUndoLab = useCallback(async () => {
    if (!toast?.labUndoPatch) return;
    hapticTap(8);
    const res = await defaultLabRepository.undo(toast.labUndoPatch);
    if (res.ok) {
      hapticSuccess();
      setLabSnap(res.value);
      showToast('已撤销刚才的实验扩展变更', 'info');
    } else {
      showToast(res.message, 'error');
    }
  }, [showToast, toast]);

  const handleRunLabExtension = useCallback(
    async (ext: LabExtensionRecord) => {
      hapticTap(8);
      setBusyLabId(ext.id);
      try {
        const res = await executeUnifiedTool('manage_lab', { action: 'run_workflow', id: ext.id }, undefined, {
          workspaceId: activeWorkspaceId,
          discipline: activePack.id,
        });
        hapticSuccess();
        showToast(res.observation.split('\n')[0] || '实验运行完成', 'success');
        const nextSnap = await defaultLabRepository.loadLab();
        setLabSnap(nextSnap);
      } finally {
        setBusyLabId(null);
      }
    },
    [activePack.id, activeWorkspaceId, showToast],
  );

  const labPreviewBlocksById = useMemo(() => {
    const out: Record<string, DeclarativeUiBlock[]> = {};
    for (const ext of labSnap.extensions) {
      if (ext.payload.kind === 'view_widget') {
        out[ext.id] = evaluateViewWidgetBlocks(allItems, ext.payload);
      }
    }
    return out;
  }, [allItems, labSnap.extensions]);

  const handleUpdatePermissionPolicy = useCallback(
    async (policy: AgentPermissionPolicy) => {
      if (!activeWorkspace) return;
      const res = await defaultWorkspaceRepository.execute({
        type: 'update_permissions',
        workspaceId: activeWorkspace.id,
        policy,
      });
      if (res.ok) {
        hapticTap(6);
        setWorkspacesSnap(res.value);
        showToast('已更新当前空间 Agent 权限策略（即时生效）', 'success');
      } else {
        showToast(res.message, 'error');
      }
    },
    [activeWorkspace, showToast],
  );

  const handleUndoAuditPatch = useCallback(
    async (patchId: string) => {
      const res = await undoStudioPatchById(patchId);
      if (res.ok) {
        hapticSuccess();
        setUndoneAuditPatches((prev) => ({ ...prev, [patchId]: true }));
        setProfile(await defaultStudioRepository.loadProfile());
        setLabSnap(await defaultLabRepository.loadLab());
        showToast(`已撤销：${res.message}`, 'success');
      } else {
        showToast(res.message, 'error');
      }
    },
    [showToast],
  );

  const handleBuildWorkspaceConfigJson = useCallback((): string => {
    if (!activeWorkspace || !profile) return '{}';
    return exportWorkspaceConfigJson({
      workspace: activeWorkspace,
      profile,
      weights: DEFAULT_RANKING_WEIGHTS,
    });
  }, [activeWorkspace, profile]);

  const handleDownloadWorkspaceConfigJson = useCallback(() => {
    const json = handleBuildWorkspaceConfigJson();
    const slug = (activeWorkspace?.id ?? 'workspace').replace(/[^a-z0-9-_]/gi, '-');
    downloadTextFile(`paperpulse-workspace-${slug}.json`, json);
    showToast('已导出空间配置 JSON（零密钥脱敏）');
  }, [activeWorkspace, handleBuildWorkspaceConfigJson, showToast]);

  const handleImportWorkspaceConfigJson = useCallback(
    async (jsonText: string): Promise<{ ok: boolean; message: string }> => {
      const parsed = parseWorkspaceConfigJson(jsonText);
      if (!parsed.ok) return { ok: false, message: parsed.message };
      if (!activeWorkspace) return { ok: false, message: '未找到当前空间' };
      const bundle = parsed.value;
      const studioRes = await defaultStudioRepository.execute({
        type: 'import_bundle',
        bundle: { sources: bundle.sources, topics: bundle.topics, weights: bundle.weights },
        mode: 'merge',
      });
      if (studioRes.ok) setProfile(studioRes.value.snapshot);
      const wsRes = await defaultWorkspaceRepository.execute({
        type: 'update_permissions',
        workspaceId: activeWorkspace.id,
        policy: bundle.workspace.permissionPolicy,
      });
      if (wsRes.ok) setWorkspacesSnap(wsRes.value);
      showToast('已导入空间配置与 Agent 权限策略');
      return { ok: true, message: '导入成功' };
    },
    [activeWorkspace, showToast],
  );

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] pb-12">
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto max-w-2xl px-3 pt-2.5 pb-2 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Link
                to="/"
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] shrink-0"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>{t('首页', 'Home')}</span>
              </Link>
              <div className="min-w-0">
                <h1 className="text-[15px] font-bold truncate">{t('Agent 工作台', 'Agent Studio')}</h1>
                <p className="text-[10px] text-[var(--text-muted)] truncate">
                  {t('当前空间：', 'Space: ')}
                  {activeWorkspace
                    ? localizeWorkspaceName(activeWorkspace.id, activeWorkspace.name, lang)
                    : activePack.shortLabel}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                hapticTap(8);
                requestFloatingAgent({ state: 'half' });
              }}
              className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--btn-accent-text)] shrink-0 active:scale-95 transition-transform"
            >
              <Sparkles className="w-3 h-3" />
              <span>{t('唤起 Agent', 'Open Agent')}</span>
            </button>
          </div>

          <nav className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-muted)] p-1">
            {(
              [
                { id: 'lab', label: t(`实验产出 (${labSnap.extensions.length})`, `Lab (${labSnap.extensions.length})`), icon: FlaskConical },
                { id: 'permissions', label: t('权限策略', 'Permissions'), icon: Shield },
                { id: 'audit', label: t(`执行审计 (${auditLogs.length})`, `Audit (${auditLogs.length})`), icon: ClipboardList },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`studio-tab-${tab.id}`}
                  onClick={() => handleTabChange(tab.id)}
                  className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 px-1 text-[11px] font-semibold transition-colors min-w-0 ${
                    active
                      ? 'bg-[var(--surface)] text-[var(--accent-text)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-3 pt-3 space-y-3">
        {/* Current Space Quick-Action Grid (only on Studio home 'lab' tab to keep permissions/audit focused) */}
        {activeTab === 'lab' && (
          <section className="grid grid-cols-2 gap-2">
            <Link
              to="/space?tab=general"
              className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]/60 transition-colors"
            >
              <Settings2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span className="truncate">空间概览与设置</span>
            </Link>
            <Link
              to="/space?tab=sources"
              className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]/60 transition-colors"
            >
              <Rss className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span className="truncate">信息源（吃什么）</span>
            </Link>
            <Link
              to="/space?tab=topics"
              className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]/60 transition-colors"
            >
              <Flame className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <span className="truncate">主题与屏蔽（怎么排）</span>
            </Link>
            <button
              type="button"
              disabled={busySync}
              onClick={() => void handleQuickSyncFeed()}
              className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]/60 transition-colors text-left disabled:opacity-50"
            >
              {busySync ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)] shrink-0" />
              ) : (
                <RefreshCw className="w-4 h-4 text-[var(--accent)] shrink-0" />
              )}
              <span className="truncate">
                {!activeWorkspace || activeWorkspace.discipline === 'ai-cs'
                  ? '回溯 14 天并刷新'
                  : '刷新当前空间情报'}
              </span>
            </button>
          </section>
        )}

        {activeTab === 'lab' ? (
          <LabPanel
            extensions={labSnap.extensions}
            previewBlocksById={labPreviewBlocksById}
            busyExtensionId={busyLabId}
            onExecute={(cmd) => void handleExecuteLab(cmd)}
            onRunExtension={(ext) => void handleRunLabExtension(ext)}
            onAskAgentCreate={(prompt) => requestFloatingAgent({ state: 'half', prompt })}
            onOpenPaper={(paperId) => navigate(`/paper/${encodeURIComponent(paperId)}`)}
          />
        ) : activeTab === 'permissions' && activeWorkspace ? (
          <PermissionsPanel
            workspace={activeWorkspace}
            auditLogs={auditLogs}
            undonePatchIds={undoneAuditPatches}
            onUpdatePolicy={handleUpdatePermissionPolicy}
            onUndoAuditPatch={handleUndoAuditPatch}
            onBuildConfigJson={handleBuildWorkspaceConfigJson}
            onDownloadConfigJson={handleDownloadWorkspaceConfigJson}
            onImportConfigJson={handleImportWorkspaceConfigJson}
          />
        ) : (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between px-1">
              <p className="text-xs text-[var(--text-secondary)]">
                记录内置 Agent 在当前空间的全部工具调用、风险级别与审批裁决。
              </p>
            </div>
            {auditLogs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] p-8 text-center text-xs text-[var(--text-muted)]">
                当前空间暂无 Agent 执行记录。点击右侧 <strong className="text-[var(--accent)]">AGENT</strong> 悬浮按钮开始指挥 Agent。
              </div>
            ) : (
              auditLogs.map((log) => {
                const badge = DECISION_BADGE[log.decision];
                const patchId = log.undoPatchId;
                const isUndone = patchId ? Boolean(undoneAuditPatches[patchId]) : false;
                return (
                  <div
                    key={log.id}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-xs font-semibold text-[var(--text)] truncate">
                          {log.tool}:{log.action}
                        </span>
                        <span className="rounded border border-[var(--border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--text-muted)]">
                          {log.tier}
                        </span>
                      </div>
                      <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>
                    {log.argsSummary && (
                      <p className="text-[11px] text-[var(--text-secondary)] break-words">
                        {log.argsSummary}
                      </p>
                    )}
                    <div className="flex items-center justify-between pt-0.5 text-[10px] text-[var(--text-muted)]">
                      <span>{new Date(log.createdAt).toLocaleString()}</span>
                      {patchId && (
                        <button
                          type="button"
                          disabled={isUndone}
                          onClick={() => void handleUndoAuditPatch(patchId)}
                          className="inline-flex items-center gap-1 rounded border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-text)] disabled:opacity-40"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          <span>{isUndone ? '已撤销' : '一键撤销'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </main>

      {toast && (
        <ActionToast
          testId="studio-toast"
          message={toast.text}
          tone={toast.tone}
          onUndo={toast.labUndoPatch ? () => void handleUndoLab() : undefined}
          onDismiss={() => setToast(null)}
        />
      )}
    </div>
  );
}
