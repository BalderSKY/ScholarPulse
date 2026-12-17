import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  Flame,
  Loader2,
  RefreshCw,
  Rss,
  Settings2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  clearReadingCache,
  db,
  getGitHubTokenSettings,
  getReaderPrefs,
  saveCachedPapers,
  saveReaderPrefs,
  useLiveQuery,
} from '../lib/db';
import { fetchIndexManifest, invalidateDataClientCache } from '../lib/dataClient';
import { downloadTextFile } from '../lib/exportMarkdown';
import { hapticSuccess, hapticTap } from '../lib/haptics';
import { localizeWorkspaceName, useAppLanguage } from '../lib/i18n';
import { DEFAULT_RANKING_WEIGHTS, RANKING_PRESETS } from '../lib/ranking';
import { dispatchAgentUiCommand, updateAgentViewportContext } from '../lib/agentUiBus';
import {
  BIOMEDICAL_RANKING_PRESETS,
  buildOnboardingBundle,
  createSourceFetchPipeline,
  DEFAULT_WORKSPACE_ID,
  defaultStudioRepository,
  defaultWorkspaceRepository,
  evaluateFeedWithProfile,
  getActiveWorkspaceId,
  getDisciplinePack,
  parseSourcesYamlToBundle,
  serializeProfileToSourcesYaml,
  setActiveWorkspaceId,
  subscribeActiveWorkspaceChanges,
  subscribeStudioProfileChanges,
  subscribeWorkspaceChanges,
  type IntelSourceRecord,
  type StudioCommand,
  type StudioProfileSnapshot,
  type StudioUndoPatch,
  type WorkspaceSnapshot,
} from '../studio';
import { SourcesPanel } from '../components/studio/SourcesPanel';
import { TopicsPanel } from '../components/studio/TopicsPanel';
import { OnboardingModal, type OnboardingRankingChoice } from '../components/studio/OnboardingModal';
import { ActionToast, type ActionToastTone } from '../components/ActionToast';
import type { IndexPaperSummary, RankingPresetId } from '../types/paper';

type SpaceConfigTab = 'general' | 'sources' | 'topics';

function parseTab(raw: string | null): SpaceConfigTab {
  if (raw === 'sources' || raw === 'topics') return raw;
  return 'general';
}

/**
 * Full Space Configuration Center (/space), reached from the Feed header or Left Workspace Drawer.
 * Covers the complete lifecycle of a Research Workspace:
 * - Tab 1: 概览与设置 (KPI overview, rename, default ranking preset, onboarding wizard, cache clear, delete custom space)
 * - Tab 2: 信息源 (built-in/custom sources, CNS/Q1/Q2 catalog, YAML import/export, live fetch)
 * - Tab 3: 主题与屏蔽 (boost topics, mute/demote rules, topic lens)
 */
export function WorkspaceConfigPage() {
  const navigate = useNavigate();
  const { lang, t } = useAppLanguage();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<SpaceConfigTab>(() => parseTab(searchParams.get('tab')));
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string>(() => getActiveWorkspaceId());
  const [workspacesSnap, setWorkspacesSnap] = useState<WorkspaceSnapshot | null>(null);
  const [reopenOnboarding, setReopenOnboarding] = useState(false);
  const [profile, setProfile] = useState<StudioProfileSnapshot | null>(null);
  const [allItems, setAllItems] = useState<IndexPaperSummary[]>([]);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [fetchingAll, setFetchingAll] = useState(false);
  const [renameInput, setRenameInput] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [currentRankingPreset, setCurrentRankingPreset] = useState<RankingPresetId>('balanced');
  const [toast, setToast] = useState<{
    text: string;
    tone: ActionToastTone;
    undoPatch?: StudioUndoPatch;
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

  const workspaceCachedCount = useLiveQuery(
    () => db.cachedPapers.where('workspaceId').equals(activeWorkspaceId).count(),
    [activeWorkspaceId],
    0,
  );

  useEffect(() => {
    setActiveTab(parseTab(searchParams.get('tab')));
  }, [searchParams]);

  useEffect(() => {
    updateAgentViewportContext({ route: `/space?tab=${activeTab}` });
  }, [activeTab]);

  useEffect(() => {
    if (activeWorkspace) {
      setRenameInput(activeWorkspace.name);
      setConfirmDelete(false);
    }
  }, [activeWorkspace]);

  useEffect(() => {
    void getReaderPrefs().then((p) => {
      setCurrentRankingPreset(p.rankingPreset ?? 'balanced');
    });
  }, [activeWorkspaceId]);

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
    return () => {
      alive = false;
      unsubProfile();
    };
  }, [activeWorkspaceId]);

  const showToast = useCallback(
    (text: string, undoPatch?: StudioUndoPatch, tone: ActionToastTone = 'info') => {
      setToast({ text, undoPatch, tone });
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const handleTabChange = (tab: SpaceConfigTab) => {
    hapticTap(5);
    setActiveTab(tab);
    setSearchParams({ tab }, { replace: true });
  };

  const handleRenameWorkspace = async () => {
    if (!activeWorkspace || savingName) return;
    const trimmed = renameInput.trim();
    if (!trimmed || trimmed === activeWorkspace.name) return;
    setSavingName(true);
    try {
      const res = await defaultWorkspaceRepository.execute({
        type: 'rename_workspace',
        workspaceId: activeWorkspace.id,
        name: trimmed,
      });
      if (res.ok) {
        hapticSuccess();
        setWorkspacesSnap(res.value);
        showToast(`空间已重命名为「${trimmed}」`, undefined, 'success');
      } else {
        showToast(res.message, undefined, 'error');
      }
    } finally {
      setSavingName(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!activeWorkspace || activeWorkspace.builtIn) return;
    const res = await defaultWorkspaceRepository.execute({
      type: 'remove_workspace',
      workspaceId: activeWorkspace.id,
    });
    if (res.ok) {
      hapticSuccess();
      setWorkspacesSnap(res.value);
      setActiveWorkspaceId(DEFAULT_WORKSPACE_ID);
      navigate('/', { replace: true });
    } else {
      showToast(res.message, undefined, 'error');
    }
  };

  const handleSelectRankingPreset = async (presetId: Exclude<RankingPresetId, 'custom'>) => {
    const preset = RANKING_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    hapticTap(6);
    const prefs = await getReaderPrefs();
    await saveReaderPrefs({
      ...prefs,
      rankingPreset: preset.id,
      rankingWeights: { ...preset.weights },
    });
    setCurrentRankingPreset(preset.id);
    showToast(`已切换排序策略为「${preset.label}」`, undefined, 'success');
  };

  const handleClearSpaceCache = async () => {
    if (clearingCache) return;
    setClearingCache(true);
    setConfirmClearCache(false);
    try {
      await clearReadingCache(activeWorkspaceId);
      invalidateDataClientCache();
      hapticSuccess();
      showToast(`已清空「${activeWorkspace?.name ?? activeWorkspaceId}」本地抓取缓存`, undefined, 'success');
    } finally {
      setClearingCache(false);
    }
  };

  const handleExecute = useCallback(
    async (cmd: StudioCommand): Promise<{ ok: boolean; error?: string }> => {
      hapticTap(6);
      const res = await defaultStudioRepository.execute(cmd);
      if (!res.ok) {
        showToast(res.message, undefined, 'error');
        return { ok: false, error: res.message };
      }
      hapticSuccess();
      setProfile(res.value.snapshot);
      showToast(res.value.undoPatch.summary, res.value.undoPatch, 'success');
      return { ok: true };
    },
    [showToast],
  );

  const handleUndo = useCallback(async () => {
    if (toast?.undoPatch) {
      hapticTap(8);
      const res = await defaultStudioRepository.undo(toast.undoPatch);
      if (res.ok) {
        hapticSuccess();
        setProfile(res.value);
        setToast({ text: '已恢复至修改前状态', tone: 'info' });
      }
    }
  }, [toast]);

  const handleFetchOne = useCallback(
    async (source: IntelSourceRecord) => {
      setBusySourceId(source.id);
      try {
        const ghCfg = await getGitHubTokenSettings();
        const fetcher = createSourceFetchPipeline();
        const res = await fetcher.fetchOne(source, { githubToken: ghCfg.token || undefined });
        if (res.ok) {
          await defaultStudioRepository.recordFetchTelemetry(source.id, {
            fetchedAt: res.value.fetchedAt,
            itemCount: res.value.items.length,
            error: null,
          });
          if (res.value.items.length > 0) {
            await saveCachedPapers(
              res.value.items.map((paper) => ({
                id: paper.id,
                workspaceId: activeWorkspaceId,
                date: paper.date,
                paper,
                markdown: null,
                source: 'live_custom' as const,
                updatedAt: res.value.fetchedAt,
              })),
            );
            invalidateDataClientCache();
          }
          showToast(`「${source.name}」抓取成功：入库 ${res.value.items.length} 条情报`);
        } else {
          await defaultStudioRepository.recordFetchTelemetry(source.id, {
            fetchedAt: Date.now(),
            itemCount: null,
            error: res.message,
          });
          showToast(`「${source.name}」抓取失败：${res.message}`);
        }
        setProfile(await defaultStudioRepository.loadProfile());
      } finally {
        setBusySourceId(null);
      }
    },
    [activeWorkspaceId, showToast],
  );

  const handleFetchAll = useCallback(async () => {
    if (!profile) return;
    setFetchingAll(true);
    try {
      const ghCfg = await getGitHubTokenSettings();
      const fetcher = createSourceFetchPipeline();
      const batch = await fetcher.fetchAllEnabled(profile.sources, {
        concurrency: 4,
        githubToken: ghCfg.token || undefined,
      });
      let totalItems = 0;
      const toCache: Array<{
        id: string;
        workspaceId: string;
        date: string;
        paper: (typeof batch.succeeded)[number]['items'][number];
        markdown: string | null;
        source: 'live_custom';
        updatedAt: number;
      }> = [];
      const telemetryBatch: Array<{
        sourceId: string;
        fetchedAt: number;
        itemCount: number | null;
        error: string | null;
      }> = [];
      for (const okRes of batch.succeeded) {
        totalItems += okRes.items.length;
        telemetryBatch.push({
          sourceId: okRes.sourceId,
          fetchedAt: okRes.fetchedAt,
          itemCount: okRes.items.length,
          error: null,
        });
        for (const paper of okRes.items) {
          toCache.push({
            id: paper.id,
            workspaceId: activeWorkspaceId,
            date: paper.date,
            paper,
            markdown: null,
            source: 'live_custom',
            updatedAt: okRes.fetchedAt,
          });
        }
      }
      for (const failRes of batch.failed) {
        telemetryBatch.push({
          sourceId: failRes.sourceId,
          fetchedAt: Date.now(),
          itemCount: null,
          error: failRes.message,
        });
      }
      if (telemetryBatch.length > 0) {
        if (defaultStudioRepository.recordFetchTelemetryBatch) {
          await defaultStudioRepository.recordFetchTelemetryBatch(telemetryBatch);
        } else {
          for (const t of telemetryBatch) {
            await defaultStudioRepository.recordFetchTelemetry(t.sourceId, t);
          }
        }
      }
      if (toCache.length > 0) {
        await saveCachedPapers(toCache);
        invalidateDataClientCache();
      }
      setProfile(await defaultStudioRepository.loadProfile());
      showToast(
        `情报流已刷新：${batch.succeeded.length} 源成功（${totalItems} 条）${batch.failed.length > 0 ? `，${batch.failed.length} 源受限` : ''}`,
      );
    } finally {
      setFetchingAll(false);
    }
  }, [activeWorkspaceId, profile, showToast]);

  const handleBuildYaml = useCallback((): string => {
    if (!profile) return '';
    return serializeProfileToSourcesYaml(profile, DEFAULT_RANKING_WEIGHTS);
  }, [profile]);

  const handleDownloadYaml = useCallback(() => {
    const yaml = handleBuildYaml();
    downloadTextFile('sources.yaml', yaml);
    showToast('已下载 sources.yaml');
  }, [handleBuildYaml, showToast]);

  const handleImportYaml = useCallback(
    async (yamlText: string): Promise<{ ok: boolean; message: string }> => {
      const parsed = parseSourcesYamlToBundle(yamlText);
      if (!parsed.ok) return { ok: false, message: parsed.message };
      const res = await defaultStudioRepository.execute({
        type: 'import_bundle',
        bundle: parsed.value,
        mode: 'merge',
      });
      if (!res.ok) return { ok: false, message: res.message };
      if (parsed.value.weights) {
        const prefs = await getReaderPrefs();
        await saveReaderPrefs({
          ...prefs,
          rankingPreset: 'custom',
          rankingWeights: { ...DEFAULT_RANKING_WEIGHTS, ...parsed.value.weights },
        });
      }
      setProfile(res.value.snapshot);
      showToast(res.value.undoPatch.summary, res.value.undoPatch);
      return { ok: true, message: res.value.undoPatch.summary };
    },
    [showToast],
  );

  const handleOpenTopicLens = useCallback(
    (topicId: string) => {
      const label = profile?.topics.find((t) => t.id === topicId)?.label ?? topicId;
      dispatchAgentUiCommand({
        type: 'feed_control',
        payload: { focusTopicId: topicId, itemType: 'all', timeTab: 'all' },
        label: `专题视角：${label}`,
      });
      navigate('/');
    },
    [navigate, profile?.topics],
  );

  const handleCompleteOnboarding = useCallback(
    async (params: {
      selectedSubfields: string[];
      customKeywords: string[];
      rankingPreset: OnboardingRankingChoice;
    }) => {
      if (!activeWorkspace) return;
      const bundle = buildOnboardingBundle(
        activeWorkspace.discipline,
        params.selectedSubfields,
        params.customKeywords,
      );
      const res = await defaultStudioRepository.execute({
        type: 'import_bundle',
        bundle,
        mode: 'merge',
      });
      if (res.ok) setProfile(res.value.snapshot);
      const wsRes = await defaultWorkspaceRepository.execute({
        type: 'complete_onboarding',
        workspaceId: activeWorkspace.id,
        selectedSubfields: params.selectedSubfields,
        rankingPreset: params.rankingPreset,
      });
      if (wsRes.ok) setWorkspacesSnap(wsRes.value);
      const bioPreset = BIOMEDICAL_RANKING_PRESETS[params.rankingPreset];
      if (bioPreset) {
        const prefs = await getReaderPrefs();
        await saveReaderPrefs({
          ...prefs,
          rankingPreset: 'custom',
          rankingWeights: { ...bioPreset.weights },
        });
      }
      setReopenOnboarding(false);
      showToast(`已装配「${activeWorkspace.name}」专属源与关注主题`);
    },
    [activeWorkspace, showToast],
  );

  const topicMatchCounts = useMemo(() => {
    if (!profile || allItems.length === 0) return {};
    return evaluateFeedWithProfile(allItems, profile).topicMatchCounts;
  }, [profile, allItems]);

  const enabledSourceCount = profile?.sources.filter((s) => s.enabled && s.deletedAt === null).length ?? 0;
  const activeTopicCount = profile?.topics.filter((t) => t.deletedAt === null).length ?? 0;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] pb-12">
      {activeWorkspace && reopenOnboarding && (
        <OnboardingModal
          open
          workspace={activeWorkspace}
          pack={activePack}
          onComplete={handleCompleteOnboarding}
          onSkip={async () => setReopenOnboarding(false)}
        />
      )}

      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto max-w-2xl px-3 pt-2.5 pb-2 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
              className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{t('返回', 'Back')}</span>
            </button>
            <div className="text-center min-w-0">
              <h1 className="text-sm font-bold truncate">
                {activeWorkspace
                  ? localizeWorkspaceName(activeWorkspace.id, activeWorkspace.name, lang)
                  : t('当前空间', 'Workspace')}{' '}
                · {t('空间设置', 'Settings')}
              </h1>
              <p className="text-[10px] text-[var(--text-muted)]">
                {activePack.shortLabel} · {enabledSourceCount} {t('源', 'sources')} · {activeTopicCount} {t('主题', 'topics')}
              </p>
            </div>
            <button
              type="button"
              disabled={fetchingAll || !profile}
              onClick={() => void handleFetchAll()}
              className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--btn-accent-text)] shrink-0 disabled:opacity-50 active:scale-95 transition-transform"
            >
              {fetchingAll ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <RefreshCw className="w-3 h-3" />
              )}
              <span>{fetchingAll ? t('刷新中…', 'Syncing…') : t('刷新情报', 'Sync Feed')}</span>
            </button>
          </div>

          <nav className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-muted)] p-1">
            {(
              [
                { id: 'general', label: t('概览与设置', 'Overview'), icon: Settings2 },
                { id: 'sources', label: t(`信息源 (${enabledSourceCount})`, `Sources (${enabledSourceCount})`), icon: Rss },
                { id: 'topics', label: t(`主题屏蔽 (${activeTopicCount})`, `Topics (${activeTopicCount})`), icon: Flame },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`space-tab-${tab.id}`}
                  onClick={() => handleTabChange(tab.id)}
                  className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-semibold transition-colors ${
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

      <main className="mx-auto max-w-2xl px-3 pt-3">
        {!profile ? (
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center text-xs text-[var(--text-muted)]">
            正在加载空间配置...
          </div>
        ) : activeTab === 'general' ? (
          <div className="space-y-4">
            {/* 4-KPI Space Overview */}
            <section className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                <div className="text-[10px] text-[var(--text-muted)]">学科范式</div>
                <div className="mt-1 text-sm font-bold text-[var(--accent-text)]">
                  {activePack.shortLabel}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleTabChange('sources')}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left hover:border-[var(--accent)]/50"
              >
                <div className="text-[10px] text-[var(--text-muted)]">启用信息源</div>
                <div className="mt-1 text-sm font-bold tabular-nums">{enabledSourceCount} 个</div>
              </button>
              <button
                type="button"
                onClick={() => handleTabChange('topics')}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left hover:border-[var(--accent)]/50"
              >
                <div className="text-[10px] text-[var(--text-muted)]">主题/屏蔽规则</div>
                <div className="mt-1 text-sm font-bold tabular-nums">{activeTopicCount} 条</div>
              </button>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                <div className="text-[10px] text-[var(--text-muted)]">本空间缓存条目</div>
                <div className="mt-1 text-sm font-bold tabular-nums">{workspaceCachedCount} 篇</div>
              </div>
            </section>

            {/* Space Identity & Rename */}
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">基础信息</h2>
                <span className="rounded-md bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-mono text-[var(--text-muted)]">
                  ID: {activeWorkspaceId}
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={renameInput}
                  onChange={(e) => setRenameInput(e.target.value)}
                  maxLength={40}
                  placeholder="输入空间名称"
                  className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 px-3 py-2 text-xs text-[var(--text)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
                <button
                  type="button"
                  disabled={
                    savingName ||
                    !renameInput.trim() ||
                    renameInput.trim() === activeWorkspace?.name
                  }
                  onClick={() => void handleRenameWorkspace()}
                  className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-bold text-[var(--btn-accent-text)] disabled:opacity-40 active:scale-95 transition-transform"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>保存名称</span>
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1 text-xs text-[var(--text-secondary)]">
                <span>需要按学科子方向一键重装推荐顶刊与关键词？</span>
                <button
                  type="button"
                  onClick={() => setReopenOnboarding(true)}
                  className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-text)]"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>重配方向向导</span>
                </button>
              </div>
            </section>

            {/* Default Feed Ranking Strategy */}
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
              <div>
                <h2 className="text-sm font-semibold">全局默认排序策略</h2>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  决定各空间在「情报」页未单独调权时的默认 5 因子权重分配。
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {RANKING_PRESETS.map((preset) => {
                  const selected = currentRankingPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => void handleSelectRankingPreset(preset.id)}
                      className={`rounded-xl border p-2.5 text-left transition-colors ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border)] bg-[var(--surface-muted)]/40 hover:border-[var(--accent)]/50'
                      }`}
                    >
                      <div className="text-xs font-semibold text-[var(--text)]">{preset.label}</div>
                      <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)] line-clamp-2">
                        {preset.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Data Maintenance & Danger Zone */}
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
              <h2 className="text-sm font-semibold">数据维护与生命周期</h2>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={fetchingAll}
                  onClick={() => void handleFetchAll()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-text)] disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${fetchingAll ? 'animate-spin' : ''}`} />
                  <span>拉取全部启用源并刷新情报流</span>
                </button>
                {!confirmClearCache ? (
                  <button
                    type="button"
                    disabled={clearingCache}
                    onClick={() => {
                      hapticTap(6);
                      setConfirmClearCache(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text)] active:scale-95 transition-all"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{clearingCache ? '清理中…' : '清空本空间缓存'}</span>
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--tone-warn-border)] bg-[var(--tone-warn-bg)] px-2.5 py-1.5 text-xs">
                    <span className="font-medium text-[var(--tone-warn-text)]">确认清空 {workspaceCachedCount} 篇缓存？</span>
                    <button
                      type="button"
                      onClick={() => setConfirmClearCache(false)}
                      className="rounded-lg px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleClearSpaceCache()}
                      className="rounded-lg bg-amber-600 px-2.5 py-0.5 text-[11px] font-bold text-white active:scale-95 transition-transform"
                    >
                      清空
                    </button>
                  </div>
                )}
              </div>

              {activeWorkspace && !activeWorkspace.builtIn ? (
                <div className="pt-2 border-t border-[var(--border)] flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--tone-danger-text)]">
                    删除此自定义空间（不影响其他空间数据）
                  </span>
                  {!confirmDelete ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="shrink-0 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--tone-danger-text)] active:scale-95 transition-transform"
                    >
                      删除空间
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="rounded-lg px-2 py-1 text-xs text-[var(--text-muted)]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteWorkspace()}
                        className="rounded-lg bg-rose-500 px-3 py-1 text-xs font-semibold text-white"
                      >
                        确认删除
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <p className="pt-2 border-t border-[var(--border)] text-[11px] text-[var(--text-muted)]">
                  当前为内置核心科研空间，支持自由修改名称、信息源与主题，不可删除。
                </p>
              )}
            </section>
          </div>
        ) : activeTab === 'sources' ? (
          <SourcesPanel
            discipline={activePack.id}
            sources={profile.sources}
            busySourceId={busySourceId}
            fetchingAll={fetchingAll}
            onExecute={handleExecute}
            onFetchOne={handleFetchOne}
            onFetchAll={handleFetchAll}
            onBuildYaml={handleBuildYaml}
            onDownloadYaml={handleDownloadYaml}
            onImportYaml={handleImportYaml}
          />
        ) : (
          <TopicsPanel
            topics={profile.topics}
            topicMatchCounts={topicMatchCounts}
            onExecute={handleExecute}
            onOpenTopicLens={handleOpenTopicLens}
          />
        )}
      </main>

      {toast && (
        <ActionToast
          testId="space-toast"
          message={toast.text}
          tone={toast.tone}
          onUndo={toast.undoPatch ? () => void handleUndo() : undefined}
          onDismiss={() => setToast(null)}
        />
      )}
    </div>
  );
}
