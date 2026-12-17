import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  BellRing,
  Bookmark,
  Check,
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Languages,
  PlugZap,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ByokSettings,
  ReaderFontSize,
  ReaderPreferences,
  ReaderTheme,
  SavedApiProfilesMap,
  TranslationEngine,
} from '../types/paper';
import {
  clearReadingCache,
  db,
  DEFAULT_BYOK_SETTINGS,
  DEFAULT_READER_PREFS,
  exportAllLocalData,
  getByokSettings,
  getDataSourceSettings,
  getDeepLSettings,
  getGitHubTokenSettings,
  getReaderPrefs,
  getSavedApiProfiles,
  importLocalData,
  saveApiProfile,
  saveByokSettings,
  saveDataSourceSettings,
  saveDeepLSettings,
  saveGitHubTokenSettings,
  saveReaderPrefs,
  useLiveQuery,
  type LocalBackupPayload,
} from '../lib/db';
import { invalidateDataClientCache } from '../lib/dataClient';
import { getLocalTodayIsoDate } from '../lib/hfLiveClient';
import { testByokConnection } from '../lib/chatStream';
import {
  DEFAULT_MAGPIE_BASE_URL,
  fetchAvailableModels,
  findMatchingGatewayPreset,
  formatContextLength,
  getCachedAvailableModels,
  groupGatewayModels,
  hasLlmConfigured,
  isLocalLlmGatewayUrl,
  LLM_GATEWAY_PRESETS,
  pickPreferredMagpieModel,
  type GatewayModelInfo,
} from '../lib/llmClient';
import { computeResearcherRank } from '../components/AgentCommandDrawer';
import { DailyPushSettingsCard } from '../components/DailyPushSettingsCard';
import { testDeepLConnection } from '../lib/bilingual';
import { downloadTextFile } from '../lib/exportMarkdown';
import { applyTheme } from '../lib/theme';
import { localizeResearcherRankTitle, useAppLanguage } from '../lib/i18n';

export function SettingsPage() {
  const { lang, isEn, t, setLanguage } = useAppLanguage();
  const [apiBaseUrl, setApiBaseUrl] = useState(DEFAULT_BYOK_SETTINGS.apiBaseUrl);
  const [apiKey, setApiKey] = useState(DEFAULT_BYOK_SETTINGS.apiKey);
  const [model, setModel] = useState(DEFAULT_BYOK_SETTINGS.model);
  const [savedProfiles, setSavedProfiles] = useState<SavedApiProfilesMap>({});
  const [showKey, setShowKey] = useState(false);

  const [remoteBaseUrl, setRemoteBaseUrl] = useState('');
  const [sourceSaved, setSourceSaved] = useState(false);

  const [deeplKey, setDeeplKey] = useState('');
  const [showDeeplKey, setShowDeeplKey] = useState(false);
  const [deeplSaved, setDeeplSaved] = useState(false);
  const [testingDeepl, setTestingDeepl] = useState(false);
  const [deeplTestResult, setDeeplTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const [githubToken, setGithubToken] = useState('');
  const [showGithubToken, setShowGithubToken] = useState(false);
  const [githubTokenSaved, setGithubTokenSaved] = useState(false);
  const [testingGithubToken, setTestingGithubToken] = useState(false);
  const [githubTokenTestResult, setGithubTokenTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const [includeApiKeyInBackup, setIncludeApiKeyInBackup] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [gatewayModels, setGatewayModels] = useState<GatewayModelInfo[]>([]);
  const [selectedModelGroup, setSelectedModelGroup] = useState<string>('全部');
  const [modelSearchQuery, setModelSearchQuery] = useState('');
  const [loadingModels, setLoadingModels] = useState(false);
  const [connectingMagpie, setConnectingMagpie] = useState(false);
  const [modelSwitchToast, setModelSwitchToast] = useState<string | null>(null);
  const [dataNotice, setDataNotice] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const prefs = useLiveQuery<ReaderPreferences>(
    () => getReaderPrefs(),
    [],
    DEFAULT_READER_PREFS,
  );

  const stats = useLiveQuery(
    async () => {
      const [bookmarks, reads, notes, trees, cached] = await Promise.all([
        db.bookmarks.count(),
        db.readStates.count(),
        db.notes.count(),
        db.knowledgeTrees.count(),
        db.cachedPapers.count(),
      ]);
      return { bookmarks, reads, notes, trees, cached };
    },
    [],
    { bookmarks: 0, reads: 0, notes: 0, trees: 0, cached: 0 },
  );

  useEffect(() => {
    void getByokSettings().then((cfg) => {
      // WHY: Guard against async IndexedDB hydration overwriting fields the user already began editing.
      setApiBaseUrl((cur) => (cur === DEFAULT_BYOK_SETTINGS.apiBaseUrl ? cfg.apiBaseUrl : cur));
      setApiKey((cur) => (cur === '' ? cfg.apiKey : cur));
      setModel((cur) => (cur === DEFAULT_BYOK_SETTINGS.model ? cfg.model : cur));
      const cached = getCachedAvailableModels(cfg.apiBaseUrl);
      if (cached.length > 0) setGatewayModels(cached);
      if (hasLlmConfigured(cfg)) {
        void fetchAvailableModels(cfg, { timeoutMs: 5000 })
          .then((list) => setGatewayModels(list))
          .catch(() => {});
      }
    });
    void getSavedApiProfiles().then((profiles) => {
      setSavedProfiles(profiles);
    });
    void getDataSourceSettings().then((ds) => {
      setRemoteBaseUrl((cur) => (cur === '' ? ds.remoteBaseUrl : cur));
    });
    void getDeepLSettings().then((dl) => {
      setDeeplKey((cur) => (cur === '' ? dl.apiKey : cur));
    });
    void getGitHubTokenSettings().then((gh) => {
      setGithubToken((cur) => (cur === '' ? gh.token : cur));
    });
  }, []);

  const currentConfig: ByokSettings = { apiBaseUrl, apiKey, model };
  const activePreset = useMemo(() => findMatchingGatewayPreset(apiBaseUrl), [apiBaseUrl]);
  const cloudPresets = useMemo(
    () => LLM_GATEWAY_PRESETS.filter((p) => p.category === 'cloud'),
    [],
  );
  const localPresets = useMemo(
    () => LLM_GATEWAY_PRESETS.filter((p) => p.category === 'local'),
    [],
  );
  const llmReady = hasLlmConfigured(currentConfig);

  const persistCurrentProfile = async (cfg: ByokSettings, explicitPresetId?: string) => {
    const matchedId =
      explicitPresetId ??
      findMatchingGatewayPreset(cfg.apiBaseUrl)?.id ??
      (cfg.apiBaseUrl.trim() ? 'custom' : undefined);
    if (matchedId) {
      const nextMap = await saveApiProfile(matchedId, cfg);
      setSavedProfiles(nextMap);
    }
  };

  const handleSave = async () => {
    const saved = await saveByokSettings(currentConfig);
    await persistCurrentProfile(saved);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const handleSaveGithubToken = async () => {
    await saveGitHubTokenSettings({ token: githubToken });
    setGithubTokenSaved(true);
    setTimeout(() => setGithubTokenSaved(false), 2000);
  };

  const handleTestGithubToken = async () => {
    await saveGitHubTokenSettings({ token: githubToken });
    setTestingGithubToken(true);
    setGithubTokenTestResult(null);
    try {
      const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
      if (githubToken.trim()) {
        headers.Authorization = `Bearer ${githubToken.trim()}`;
      }
      const res = await fetch('https://api.github.com/rate_limit', { headers });
      if (!res.ok) {
        setGithubTokenTestResult({
          ok: false,
          message: `GitHub API 返回 HTTP ${res.status}，请检查 Token 是否有效`,
        });
        return;
      }
      const data = (await res.json()) as {
        resources?: { search?: { limit?: number; remaining?: number }; core?: { limit?: number; remaining?: number } };
      };
      const coreLimit = data.resources?.core?.limit ?? 60;
      const coreRem = data.resources?.core?.remaining ?? 0;
      const searchLimit = data.resources?.search?.limit ?? 10;
      setGithubTokenTestResult({
        ok: true,
        message: `连通成功 · Core 额度 ${coreRem}/${coreLimit}/h · Search ${searchLimit}/min`,
      });
    } catch (err) {
      setGithubTokenTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'GitHub 连通性测试失败',
      });
    } finally {
      setTestingGithubToken(false);
    }
  };

  const handleTest = async () => {
    const saved = await saveByokSettings(currentConfig);
    await persistCurrentProfile(saved);
    setTesting(true);
    setTestResult(null);
    const t0 = Date.now();
    const res = await testByokConnection(saved);
    const elapsed = Date.now() - t0;
    setTestResult({
      ok: res.ok,
      message: res.ok ? `${res.message}（耗时 ${elapsed}ms）` : res.message,
    });
    setTesting(false);
  };

  const handleFetchModels = async (overrideCfg?: ByokSettings) => {
    const cfg = overrideCfg ?? currentConfig;
    if (!hasLlmConfigured(cfg)) {
      setTestResult({
        ok: false,
        message: '请先填写当前服务商的 API Key（或切换至本机 Ollama / LM Studio / Magpie）后再拉取模型列表',
      });
      return [];
    }
    setLoadingModels(true);
    setTestResult(null);
    try {
      const list = await fetchAvailableModels(cfg, { timeoutMs: 8000 });
      setGatewayModels(list);
      setSelectedModelGroup('全部');
      setModelSearchQuery('');
      if (list.length === 0) {
        setTestResult({ ok: false, message: '接口已连通，但未返回可用文本模型列表（可手动填写 Model Name）' });
      } else {
        setTestResult({ ok: true, message: `已成功拉取 ${list.length} 个可用文本模型，点击即可切换` });
      }
      return list;
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? `拉取模型列表失败: ${err.message}` : '拉取模型列表失败',
      });
      return [];
    } finally {
      setLoadingModels(false);
    }
  };

  const handleConnectMagpie = async () => {
    setConnectingMagpie(true);
    setTestResult(null);
    const currentIsLocal = isLocalLlmGatewayUrl(apiBaseUrl);
    const magpieBase = currentIsLocal ? apiBaseUrl.trim() : DEFAULT_MAGPIE_BASE_URL;
    const magpieSavedKey = savedProfiles.magpie?.apiKey ?? '';
    setApiBaseUrl(magpieBase);
    setApiKey(magpieSavedKey);
    let discoveredList: GatewayModelInfo[] = [];
    try {
      discoveredList = await fetchAvailableModels(
        { apiBaseUrl: magpieBase, apiKey: magpieSavedKey },
        { timeoutMs: 8000 },
      );
      setGatewayModels(discoveredList);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接失败';
      setTestResult({
        ok: false,
        message: `无法连接 Magpie 网关（${magpieBase}）：${msg}。USB 拔插会重置隧道，请重新执行 adb reverse tcp:3425 tcp:3425，或在上方改填电脑局域网地址（如 http://192.168.x.x:3425/v1）。`,
      });
      setConnectingMagpie(false);
      return;
    }

    try {
      const nextModel =
        discoveredList.some((m) => m.id === model.trim())
          ? model.trim()
          : pickPreferredMagpieModel(discoveredList);
      setModel(nextModel);
      const nextCfg: ByokSettings = { apiBaseUrl: magpieBase, apiKey: magpieSavedKey, model: nextModel };
      await saveByokSettings(nextCfg);
      await persistCurrentProfile(nextCfg, 'magpie');
      const res = await testByokConnection(nextCfg);
      setTestResult({
        ok: true,
        message: res.ok
          ? `Magpie 接入成功 · 发现 ${discoveredList.length} 个模型 · ${res.message}`
          : `Magpie 网关已连通（发现 ${discoveredList.length} 个模型），当前所选模型 ${nextModel} 上游暂慢：${res.message}`,
      });
    } finally {
      setConnectingMagpie(false);
    }
  };

  const handleSelectGatewayModel = async (modelId: string) => {
    setModel(modelId);
    const nextCfg: ByokSettings = { apiBaseUrl, apiKey, model: modelId };
    await saveByokSettings(nextCfg);
    await persistCurrentProfile(nextCfg);
    const picked = gatewayModels.find((m) => m.id === modelId);
    setModelSwitchToast(
      picked ? `已切换至 ${picked.displayName}（${picked.providerGroup}）` : `已切换至 ${modelId}`,
    );
    setTimeout(() => setModelSwitchToast(null), 2200);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleSelectGatewayPreset = async (presetId: string) => {
    const preset = LLM_GATEWAY_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    // Save current provider's key & model before switching so users never lose keys across providers
    await persistCurrentProfile(currentConfig);

    if (preset.id === 'magpie') {
      await handleConnectMagpie();
      return;
    }

    const remembered = savedProfiles[preset.id];
    const nextKey = remembered?.apiKey ?? '';
    const nextModel = remembered?.model?.trim() || preset.defaultModel;
    const nextCfg: ByokSettings = {
      apiBaseUrl: preset.baseUrl,
      apiKey: nextKey,
      model: nextModel,
    };

    setApiBaseUrl(nextCfg.apiBaseUrl);
    setApiKey(nextCfg.apiKey);
    setModel(nextCfg.model);
    setSelectedModelGroup('全部');
    setModelSearchQuery('');
    setTestResult(null);
    setGatewayModels(getCachedAvailableModels(nextCfg.apiBaseUrl));
    await saveByokSettings(nextCfg);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const modelGroups = useMemo(() => groupGatewayModels(gatewayModels), [gatewayModels]);
  const activeGatewayModel = useMemo(
    () => gatewayModels.find((m) => m.id === model.trim()) ?? null,
    [gatewayModels, model],
  );
  const filteredGatewayModels = useMemo(() => {
    const q = modelSearchQuery.trim().toLowerCase();
    return gatewayModels.filter((m) => {
      if (selectedModelGroup !== '全部' && m.providerGroup !== selectedModelGroup) {
        return false;
      }
      if (!q) return true;
      const haystack = `${m.displayName} ${m.id} ${m.providerGroup} ${m.label} ${m.isFree ? 'free 免费' : ''} ${m.supportsReasoning ? 'reasoning 推理' : ''}`.toLowerCase();
      return q.split(/\s+/).every((term) => haystack.includes(term));
    });
  }, [gatewayModels, selectedModelGroup, modelSearchQuery]);

  const handleSaveDataSource = async () => {
    await saveDataSourceSettings({ remoteBaseUrl });
    invalidateDataClientCache();
    setSourceSaved(true);
    setTimeout(() => setSourceSaved(false), 2000);
  };

  const handleSaveDeepL = async () => {
    await saveDeepLSettings({ apiKey: deeplKey });
    if (deeplKey.trim()) {
      await saveReaderPrefs({ translationEngine: 'deepl' });
    }
    setDeeplSaved(true);
    setTimeout(() => setDeeplSaved(false), 2000);
  };

  const handleTestDeepL = async () => {
    await saveDeepLSettings({ apiKey: deeplKey });
    setTestingDeepl(true);
    setDeeplTestResult(null);
    const res = await testDeepLConnection(deeplKey);
    setDeeplTestResult({ ok: res.ok, message: res.message });
    setTestingDeepl(false);
  };

  const handleExportJson = async () => {
    const payload = await exportAllLocalData({ includeApiKey: includeApiKeyInBackup });
    const dateStamp = getLocalTodayIsoDate();
    const res = downloadTextFile(
      `hf-paperpulse-backup-${dateStamp}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8',
    );
    const keyTag = includeApiKeyInBackup ? '（含明文 API Key，请妥善保管）' : '（已自动脱敏隐藏 API Key）';
    setDataNotice(
      res.via === 'native' && res.location
        ? `已导出到 ${res.location} ${keyTag}`
        : `已导出本地 JSON 备份 ${keyTag}`,
    );
  };

  const handleImportJson = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as LocalBackupPayload;
      const summary = await importLocalData(parsed);
      const [nextByok, nextProfiles, nextPrefs] = await Promise.all([
        getByokSettings(),
        getSavedApiProfiles(),
        getReaderPrefs(),
      ]);
      setApiBaseUrl(nextByok.apiBaseUrl);
      setApiKey(nextByok.apiKey);
      setModel(nextByok.model);
      setSavedProfiles(nextProfiles);
      applyTheme(nextPrefs.theme);
      if (hasLlmConfigured(nextByok)) {
        void handleFetchModels(nextByok);
      }
      setDataNotice(
        `导入成功：收藏 ${summary.bookmarks} · 历史 ${summary.readStates} · 笔记 ${summary.notes} · 知识树 ${summary.knowledgeTrees}`,
      );
    } catch (err) {
      setDataNotice(err instanceof Error ? `导入失败：${err.message}` : '导入失败');
    } finally {
      e.target.value = '';
    }
  };

  const handleClearCache = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      setTimeout(() => setConfirmClear(false), 4000);
      return;
    }
    await clearReadingCache();
    invalidateDataClientCache();
    setConfirmClear(false);
    setDataNotice(
      t(
        '已清除阅读历史与实时拉取缓存（保留收藏、笔记、知识树与 API 配置）',
        'Cleared reading history & live cache (bookmarks, notes, knowledge trees, and API settings preserved)',
      ),
    );
  };

  const handleUpdatePrefs = async (partial: Partial<ReaderPreferences>) => {
    const next = await saveReaderPrefs(partial);
    applyTheme(next.theme);
  };

  const readCount = useLiveQuery(() => db.readStates.filter((r) => r.isRead).count(), [], 0);
  const bookmarkCount = useLiveQuery(() => db.bookmarks.count(), [], 0);
  const masteredNodesCount = useLiveQuery(
    async () => {
      const trees = await db.knowledgeTrees.toArray();
      return trees.reduce((sum, t) => sum + t.masteredNodeIds.length, 0);
    },
    [],
    0,
  );
  const rank = computeResearcherRank({
    readCount,
    masteredNodes: masteredNodesCount,
    bookmarkCount,
  });

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] pb-12">
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto max-w-2xl px-3 h-12 flex items-center justify-between gap-2">
          <Link
            to="/"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t('首页', 'Home')}</span>
          </Link>
          <h1 data-testid="settings-page-title" className="text-[15px] font-bold">
            {t('API 与设置', 'API & Settings')}
          </h1>
          <Link
            to="/library"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-xs text-[var(--text-secondary)]"
          >
            <Bookmark className="w-3.5 h-3.5" />
            <span>{t('收藏库', 'Library')}</span>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-3 pt-4 pb-10 space-y-4">
        {/* Quick Jump Pills for Mobile Ergonomics */}
        <nav className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {[
            { id: 'settings-language', label: t('界面语言', 'Language'), icon: Globe },
            { id: 'settings-ai-api', label: t('AI 模型 API', 'AI Model API'), icon: KeyRound },
            { id: 'settings-daily-push', label: t('每日推送', 'Daily Push'), icon: BellRing },
            { id: 'settings-translation', label: t('翻译与信源', 'Translation'), icon: Languages },
            { id: 'settings-backup', label: t('数据备份', 'Backup'), icon: Database },
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() =>
                  document.getElementById(tab.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
                className="shrink-0 inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
              >
                <Icon className="w-3 h-3 text-[var(--accent)]" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Researcher Profile & XP Card */}
        <section className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--surface)] p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--accent)]/50 bg-[var(--accent-soft)]">
                <Cpu className="w-5 h-5 text-[var(--accent)]" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-mono font-bold text-[var(--accent-text)]">
                    RESEARCHER
                  </span>
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-mono font-bold text-amber-400">
                    LV.{rank.level}
                  </span>
                </div>
                <div className="text-sm font-bold text-[var(--text)]">
                  {localizeResearcherRankTitle(rank.level, rank.title, lang)}
                </div>
              </div>
            </div>
            <div className="text-right text-[11px] font-mono text-[var(--text-muted)]">
              <div>XP {rank.xp}/{rank.nextXp}</div>
              <div className="text-[10px]">
                {t(
                  `已读 ${readCount} · 技能点 ${masteredNodesCount} · 收藏 ${bookmarkCount}`,
                  `Read ${readCount} · Nodes ${masteredNodesCount} · Saved ${bookmarkCount}`,
                )}
              </div>
            </div>
          </div>
          <div className="h-1.5 w-full rounded-full bg-[var(--surface-muted)] overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-all"
              style={{ width: `${Math.max(4, rank.progressPct)}%` }}
            />
          </div>
        </section>

        {/* Interface Language Switcher (Chinese / English) */}
        <section
          id="settings-language"
          data-testid="settings-language-section"
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <h2 className="text-sm font-semibold">
                  {t('界面语言 / Language', 'Interface Language / 界面语言')}
                </h2>
              </div>
              <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                {t(
                  '即时切换全局中文 / 英文界面与 AI 助手默认回复语言，持久化保存至本机。',
                  'Switch the entire app UI and default AI Assistant reply language instantly (saved locally).',
                )}
              </p>
            </div>
            <div className="inline-flex shrink-0 items-center rounded-xl bg-[var(--surface-muted)] p-0.5 border border-[var(--border)]">
              <button
                type="button"
                data-testid="settings-lang-zh"
                aria-pressed={lang === 'zh'}
                onClick={() => void setLanguage('zh')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  lang === 'zh'
                    ? 'bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                中文
              </button>
              <button
                type="button"
                data-testid="settings-lang-en"
                aria-pressed={lang === 'en'}
                onClick={() => void setLanguage('en')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  lang === 'en'
                    ? 'bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                English
              </button>
            </div>
          </div>
        </section>

        {/* Universal Public-Ready BYOK API Configuration */}
        <section
          id="settings-ai-api"
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[var(--accent)]" />
              <h2 className="text-sm font-semibold">
                {t('AI 模型与 API 配置（兼容任意 OpenAI 接口）', 'AI Model & API (OpenAI-Compatible)')}
              </h2>
            </div>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                llmReady
                  ? 'bg-emerald-500/15 text-emerald-600'
                  : 'bg-[var(--surface-muted)] text-[var(--text-muted)]'
              }`}
            >
              {llmReady ? t('AI 增强已就绪', 'AI Ready') : t('免费基础模式', 'Free Basic Mode')}
            </span>
          </div>

          {/* Quick Endpoint Presets (neutral, zero promotional copy) */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--text-muted)]">
              {t('快捷预设（支持任意 OpenAI 兼容接口，密钥仅存本机）', 'Quick Presets (any OpenAI-compatible API, keys stay local)')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {cloudPresets.map((preset) => {
                const active = activePreset?.id === preset.id;
                const hasSavedKey = Boolean(savedProfiles[preset.id]?.apiKey?.trim());
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`settings-preset-${preset.id}`}
                    onClick={() => void handleSelectGatewayPreset(preset.id)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-semibold'
                        : 'border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-secondary)] hover:border-[var(--accent)]'
                    }`}
                  >
                    {hasSavedKey && (
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-white' : 'bg-emerald-500'}`}
                        title="已保存该服务商 Key"
                      />
                    )}
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Local / Self-Hosted Gateways (Secondary for Advanced / Privacy Users) */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--text-muted)]">
              {t('本机私有模型 / 自建网关（免 Key）', 'Local / Self-Hosted Gateways (Keyless)')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {localPresets.map((preset) => {
                const active = activePreset?.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`settings-preset-${preset.id}`}
                    onClick={() => void handleSelectGatewayPreset(preset.id)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-semibold'
                        : 'border-[var(--border)] bg-[var(--surface-muted)]/40 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
                    }`}
                  >
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Core Credentials Form */}
          <div className="space-y-3">
            <div className="space-y-1">
              <label
                htmlFor="byok-base-url"
                className="text-xs font-medium text-[var(--text-secondary)]"
              >
                {t('API Base URL（支持任意 OpenAI 兼容中转站）', 'API Base URL (OpenAI-Compatible Endpoint)')}
              </label>
              <input
                id="byok-base-url"
                data-testid="settings-api-base-url"
                type="url"
                value={apiBaseUrl}
                onChange={(e) => setApiBaseUrl(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 px-3 py-2 text-sm text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="byok-api-key"
                className="text-xs font-medium text-[var(--text-secondary)]"
              >
                API Key {activePreset?.keyOptional ? t('（本机网关可留空）', '(optional for local gateway)') : ''}
              </label>
              <div className="relative">
                <input
                  id="byok-api-key"
                  data-testid="settings-api-key"
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={activePreset?.keyHint ?? 'sk-...（仅保存在本机设备）'}
                  autoComplete="off"
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 pl-3 pr-10 py-2 text-sm text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="byok-model"
                className="text-xs font-medium text-[var(--text-secondary)]"
              >
                {t('Model Name（可直接点选常用推荐或下方在线拉取全量列表）', 'Model Name (pick a preset or fetch full model list below)')}
              </label>
              <input
                id="byok-model"
                data-testid="settings-model"
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="deepseek-chat / gpt-4o-mini / qwen-plus"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 px-3 py-2 text-sm text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
              />
              {activePreset && activePreset.recommendedModels.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10.5px] text-[var(--text-muted)]">{t('常用模型：', 'Recommended:')}</span>
                  {activePreset.recommendedModels.map((recModel) => {
                    const isPicked = model.trim() === recModel;
                    return (
                      <button
                        key={recModel}
                        type="button"
                        onClick={() => void handleSelectGatewayModel(recModel)}
                        className={`rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition ${
                          isPicked
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                            : 'border-[var(--border)] bg-[var(--surface-muted)]/50 text-[var(--text-secondary)] hover:border-[var(--accent)]'
                        }`}
                      >
                        {recModel}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Universal Online Model Discovery & Full Selectable Directory */}
          <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span>{t('在线拉取与筛选可用模型', 'Fetch & Filter Available Models')}</span>
                  {isLocalLlmGatewayUrl(apiBaseUrl) && (
                    <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600">
                      {t('本地网关', 'Local Gateway')}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                  {isEn ? (
                    <>
                      Calls <code className="font-mono">/models</code> on the configured endpoint to sync all available text models with search & one-tap switching.
                    </>
                  ) : (
                    <>
                      自动调用当前接口的 <code className="font-mono">/models</code> 同步全部可用文本模型（支持分组筛选、搜索「免费/推理」与一键切换）。
                    </>
                  )}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="settings-fetch-models-btn"
                disabled={loadingModels}
                onClick={() => void handleFetchModels()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-medium text-[var(--btn-accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
                <span>{loadingModels ? t('拉取中…', 'Fetching…') : t('拉取全部可用模型', 'Fetch All Models')}</span>
              </button>
              {activePreset?.id === 'magpie' && (
                <button
                  type="button"
                  data-testid="settings-magpie-connect-btn"
                  disabled={connectingMagpie}
                  onClick={() => void handleConnectMagpie()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                >
                  <PlugZap className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>{connectingMagpie ? t('正在接入 Magpie…', 'Connecting Magpie…') : t('一键接入 Magpie', 'Connect Magpie')}</span>
                </button>
              )}
            </div>

            {gatewayModels.length > 0 && (
              <div className="pt-1.5 border-t border-[var(--accent)]/20 space-y-2">
                {/* Currently Selected Model Summary */}
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--accent)]/35 bg-[var(--surface)] px-2.5 py-1.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text)] truncate">
                      <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span className="truncate">
                        {activeGatewayModel ? activeGatewayModel.displayName : model.trim() || '未选择'}
                      </span>
                      {activeGatewayModel && (
                        <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-mono text-[var(--accent-text)]">
                          {activeGatewayModel.providerGroup}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] font-mono text-[var(--text-muted)] truncate pl-5">
                      {model.trim()}
                    </div>
                  </div>
                  <span className="shrink-0 text-[10px] font-mono text-[var(--text-muted)] tabular-nums">
                    共 {gatewayModels.length} 个
                  </span>
                </div>

                {modelSwitchToast && (
                  <div className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 text-[11px] font-medium text-emerald-600">
                    {modelSwitchToast}
                  </div>
                )}

                {/* Native Accessible Grouped Model Dropdown Selector */}
                <div className="space-y-1">
                  <label
                    htmlFor="settings-model-select"
                    className="text-[11px] font-medium text-[var(--text-secondary)]"
                  >
                    快速下拉选择 API / 模型
                  </label>
                  <select
                    id="settings-model-select"
                    data-testid="settings-model-select"
                    value={gatewayModels.some((m) => m.id === model.trim()) ? model.trim() : ''}
                    onChange={(e) => {
                      if (e.target.value) void handleSelectGatewayModel(e.target.value);
                    }}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
                  >
                    {!gatewayModels.some((m) => m.id === model.trim()) && (
                      <option value="">当前自定义模型：{model.trim() || '未设置'}</option>
                    )}
                    {modelGroups.map((grp) => (
                      <optgroup
                        key={grp.group}
                        label={`${grp.isRoutingGroup ? '★ ' : ''}${grp.group} (${grp.models.length})`}
                      >
                        {grp.models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.displayName} · {m.id}
                            {m.isFree ? ' [免费]' : ''}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>

                {/* Provider / Channel Group Filter Tabs */}
                <div
                  data-testid="settings-model-group-tabs"
                  className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5"
                >
                  <button
                    type="button"
                    onClick={() => setSelectedModelGroup('全部')}
                    className={`shrink-0 rounded-md border px-2 py-1 text-[10.5px] font-medium transition ${
                      selectedModelGroup === '全部'
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-semibold'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:border-[var(--accent)]'
                    }`}
                  >
                    全部 ({gatewayModels.length})
                  </button>
                  {modelGroups.map((grp) => {
                    const active = selectedModelGroup === grp.group;
                    return (
                      <button
                        key={grp.group}
                        type="button"
                        onClick={() => setSelectedModelGroup(grp.group)}
                        className={`shrink-0 rounded-md border px-2 py-1 text-[10.5px] font-medium transition ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-semibold'
                            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:border-[var(--accent)]'
                        }`}
                      >
                        {grp.isRoutingGroup ? `★ ${grp.group}` : grp.group} ({grp.models.length})
                      </button>
                    );
                  })}
                </div>

                {/* Search Input */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none" />
                  <input
                    type="search"
                    data-testid="settings-model-search"
                    value={modelSearchQuery}
                    onChange={(e) => setModelSearchQuery(e.target.value)}
                    placeholder="搜索模型名、ID、渠道或「免费 / 推理」..."
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] pl-8 pr-7 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  {modelSearchQuery && (
                    <button
                      type="button"
                      aria-label="清空模型搜索"
                      onClick={() => setModelSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Full Scrollable Selectable Model List (zero truncation!) */}
                <div
                  data-testid="settings-model-list"
                  role="listbox"
                  aria-label="可用 API 模型列表"
                  className="max-h-72 overflow-y-auto space-y-1.5 pr-0.5"
                >
                  {filteredGatewayModels.length === 0 ? (
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/70 py-4 text-center text-xs text-[var(--text-muted)]">
                      未找到匹配的模型，试试切换分组或清空搜索词
                    </div>
                  ) : (
                    filteredGatewayModels.map((m) => {
                      const active = model.trim() === m.id;
                      const ctxLabel = formatContextLength(m.contextLength);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-model-id={m.id}
                          onClick={() => void handleSelectGatewayModel(m.id)}
                          className={`w-full rounded-xl border px-2.5 py-2 text-left transition flex items-center justify-between gap-2 ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--surface)] ring-1 ring-[var(--accent)]/40'
                              : 'border-[var(--border)] bg-[var(--surface)]/85 hover:border-[var(--accent)]/70'
                          }`}
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`text-xs font-semibold ${
                                  active ? 'text-[var(--accent-text)]' : 'text-[var(--text)]'
                                }`}
                              >
                                {m.displayName}
                              </span>
                              <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--text-secondary)]">
                                {m.isRoutingGroup ? '★ 路由组' : m.providerGroup}
                              </span>
                              {m.isFree && (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-600">
                                  免费
                                </span>
                              )}
                              {m.supportsReasoning && (
                                <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-violet-600">
                                  推理
                                </span>
                              )}
                              {ctxLabel && (
                                <span className="text-[9.5px] font-mono text-[var(--text-muted)]">
                                  {ctxLabel}
                                </span>
                              )}
                            </div>
                            <div className="text-[10.5px] font-mono text-[var(--text-muted)] truncate">
                              {m.id}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 h-5 w-5 rounded-full border flex items-center justify-center ${
                              active
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                : 'border-[var(--border-strong)] bg-transparent'
                            }`}
                          >
                            {active && <Check className="w-3 h-3" />}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              data-testid="settings-save-btn"
              onClick={() => void handleSave()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2 text-sm font-medium text-[var(--btn-accent-text)] hover:bg-[var(--accent-hover)]"
            >
              {savedNotice ? <Check className="w-4 h-4" /> : null}
              <span>{savedNotice ? t('已保存', 'Saved') : t('保存配置', 'Save Settings')}</span>
            </button>

            <button
              type="button"
              data-testid="settings-test-btn"
              disabled={testing}
              onClick={() => void handleTest()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-sm font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
            >
              <PlugZap className="w-4 h-4 text-[var(--accent)]" />
              <span>{testing ? t('测试中...', 'Testing...') : t('测试连通性', 'Test Connection')}</span>
            </button>
          </div>

          {testResult && (
            <div
              data-testid="settings-test-result"
              className={`rounded-xl px-3 py-2 text-xs ${
                testResult.ok
                  ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-600'
                  : 'bg-red-500/10 border border-red-500/30 text-red-500'
              }`}
            >
              {testResult.message}
            </div>
          )}
        </section>

        {/* Universal Daily Push Notifications (Local System Alarm + Optional Remote Channels) */}
        <DailyPushSettingsCard />

        {/* Optional GitHub Personal Access Token (raises API limit 60/h -> 5000/h) */}
        <section
          data-testid="settings-github-token-section"
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold">
              {t('GitHub 开源雷达 Token（可选，免费提额）', 'GitHub OSS Radar Token (Optional, Higher Rate Limit)')}
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-[var(--text-muted)]">
            {t(
              '不填也能免 Key 抓取 GitHub Trending、OSS Insight 与公开搜索（60 次/小时）；填入免费 GitHub Personal Access Token（无需任何写权限）可将搜索限额提升至 5000 次/小时，默认仅存本机 IndexedDB 且导出备份时自动脱敏。',
              'Works keyless at 60 req/hr for GitHub Trending & search. Adding a read-only Personal Access Token raises the rate limit to 5,000 req/hr (stored locally & redacted on export).',
            )}
          </p>
          <div className="relative">
            <input
              id="github-pat-input"
              data-testid="settings-github-token-input"
              type={showGithubToken ? 'text' : 'password'}
              value={githubToken}
              onChange={(e) => setGithubToken(e.target.value)}
              placeholder="ghp_... 或 github_pat_...（留空则匿名抓取）"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 px-3 py-2 pr-10 text-sm text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
            />
            <button
              type="button"
              onClick={() => setShowGithubToken((v) => !v)}
              aria-label={showGithubToken ? '隐藏 GitHub Token' : '显示 GitHub Token'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              {showGithubToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              data-testid="settings-github-token-save-btn"
              onClick={() => void handleSaveGithubToken()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2 text-sm font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              {githubTokenSaved ? <Check className="w-4 h-4" /> : null}
              <span>{githubTokenSaved ? t('已保存', 'Saved') : t('保存 Token', 'Save Token')}</span>
            </button>
            <button
              type="button"
              data-testid="settings-github-token-test-btn"
              disabled={testingGithubToken}
              onClick={() => void handleTestGithubToken()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-sm font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
            >
              <PlugZap className="w-4 h-4 text-[var(--accent)]" />
              <span>{testingGithubToken ? t('查询额度...', 'Checking...') : t('测试额度', 'Check Quota')}</span>
            </button>
          </div>
          {githubTokenTestResult && (
            <div
              data-testid="settings-github-token-result"
              className={`rounded-xl px-3 py-2 text-xs ${
                githubTokenTestResult.ok
                  ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-500'
                  : 'bg-red-500/10 border border-red-500/30 text-red-500'
              }`}
            >
              {githubTokenTestResult.message}
            </div>
          )}
        </section>

        {/* DeepL & Free NMT Translation Configuration */}
        <section
          id="settings-translation"
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3.5"
        >
          <div className="flex items-center gap-2">
            <Languages className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold">
              {t('机器翻译引擎（免 Key + DeepL）', 'Translation Engine (Free NMT + DeepL)')}
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-[var(--text-muted)]">
            {t(
              '默认内置免 Key 神经机翻（Google NMT + MyMemory 自动容灾），无需配置即可翻译全文；填入 DeepL API Key 后可切换学术机翻天花板（支持 `:fx` 免费版每月 50 万字，XML 原生公式/代码保护）。',
              'Built-in keyless neural translation (Google NMT + MyMemory failover) works out of the box. Add a DeepL API Key (`:fx` free tier supported) for native XML math/code-preserving academic translation.',
            )}
          </p>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[var(--text-secondary)]">
              {t('默认翻译引擎', 'Default Engine')}
            </span>
            <div className="flex items-center gap-1.5">
              {(
                [
                  { value: 'deepl', label: 'DeepL' },
                  { value: 'free_nmt', label: t('免Key机翻', 'Free NMT') },
                  { value: 'byok', label: t('BYOK精译', 'BYOK LLM') },
                ] as Array<{ value: TranslationEngine; label: string }>
              ).map((eng) => (
                <button
                  key={eng.value}
                  type="button"
                  onClick={() => void handleUpdatePrefs({ translationEngine: eng.value })}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium border ${
                    (prefs.translationEngine ?? 'free_nmt') === eng.value
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)]'
                  }`}
                >
                  {eng.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="deepl-api-key"
              className="text-xs font-medium text-[var(--text-secondary)]"
            >
              DeepL API Key（自动识别 `:fx` 免费版 / 专业版）
            </label>
            <div className="relative">
              <input
                id="deepl-api-key"
                data-testid="settings-deepl-key"
                type={showDeeplKey ? 'text' : 'password'}
                value={deeplKey}
                onChange={(e) => setDeeplKey(e.target.value)}
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx"
                autoComplete="off"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 pl-3 pr-10 py-2 text-sm text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
              />
              <button
                type="button"
                onClick={() => setShowDeeplKey((v) => !v)}
                aria-label={showDeeplKey ? '隐藏 DeepL Key' : '显示 DeepL Key'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                {showDeeplKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              data-testid="settings-deepl-save-btn"
              onClick={() => void handleSaveDeepL()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
            >
              {deeplSaved ? <Check className="w-4 h-4" /> : null}
              <span>{deeplSaved ? t('已保存并启用', 'Saved & Enabled') : t('保存 DeepL Key', 'Save DeepL Key')}</span>
            </button>
            <button
              type="button"
              data-testid="settings-deepl-test-btn"
              disabled={testingDeepl}
              onClick={() => void handleTestDeepL()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
            >
              <PlugZap className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{testingDeepl ? t('测试中...', 'Testing...') : t('测试 DeepL', 'Test DeepL')}</span>
            </button>
          </div>

          {deeplTestResult && (
            <div
              className={`rounded-xl px-3 py-2 text-xs ${
                deeplTestResult.ok
                  ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-600'
                  : 'bg-red-500/10 border border-red-500/30 text-red-500'
              }`}
            >
              {deeplTestResult.message}
            </div>
          )}
        </section>

        {/* Remote Static Data Source */}
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold">
              {t('远程论文静态源（可选）', 'Remote Static Paper Mirror (Optional)')}
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-[var(--text-muted)]">
            {t(
              '默认支持首页一键直连 HuggingFace 实时拉取；若你部署了 GitHub Pages 定时精读站，可在此填入根地址自动拉取带中文精读卡的每日更新（留空则使用内置源 + 实时拉取）。',
              'Live HuggingFace sync works out of the box. Optionally set your GitHub Pages mirror URL to fetch scheduled daily briefings.',
            )}
          </p>
          <div className="flex items-center gap-2">
            <input
              type="url"
              data-testid="settings-remote-base-url"
              value={remoteBaseUrl}
              onChange={(e) => setRemoteBaseUrl(e.target.value)}
              placeholder="https://yourname.github.io/hf-paper-pulse"
              className="flex-1 min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 px-3 py-2 text-xs text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
            />
            <button
              type="button"
              onClick={() => void handleSaveDataSource()}
              className="shrink-0 rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-[var(--btn-accent-text)]"
            >
              {sourceSaved ? t('已保存', 'Saved') : t('应用源', 'Apply')}
            </button>
          </div>
        </section>

        {/* Appearance Preferences */}
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
          <h2 className="text-sm font-semibold">{t('阅读主题与字号', 'Theme & Typography')}</h2>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[var(--text-secondary)]">{t('默认主题', 'Theme')}</span>
            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              {(
                [
                  { value: 'tactical', label: t('战术暗', 'Tactical') },
                  { value: 'light', label: t('亮色', 'Light') },
                  { value: 'sepia', label: t('护眼', 'Sepia') },
                  { value: 'oled', label: t('纯黑', 'OLED') },
                ] as Array<{ value: ReaderTheme; label: string }>
              ).map((themeOpt) => (
                <button
                  key={themeOpt.value}
                  type="button"
                  onClick={() => void handleUpdatePrefs({ theme: themeOpt.value })}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium border ${
                    prefs.theme === themeOpt.value
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)]'
                  }`}
                >
                  {themeOpt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[var(--text-secondary)]">{t('精读字号', 'Font Size')}</span>
            <div className="flex items-center gap-1.5">
              {(['S', 'M', 'L'] as ReaderFontSize[]).map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => void handleUpdatePrefs({ fontSize: size })}
                  className={`min-w-[2.5rem] rounded-lg px-2.5 py-1 text-xs font-semibold ${
                    prefs.fontSize === size
                      ? 'bg-[var(--accent)] text-[var(--btn-accent-text)]'
                      : 'bg-[var(--surface-muted)] text-[var(--text-secondary)]'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Local Data Backup & Management */}
        <section
          id="settings-backup"
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3.5"
        >
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold">
              {t('本地数据管理 (IndexedDB v7)', 'Local Storage & Backup (IndexedDB v7)')}
            </h2>
          </div>

          <div className="grid grid-cols-5 gap-1.5 text-center">
            {[
              { label: t('收藏', 'Saved'), value: stats.bookmarks },
              { label: t('已读', 'Read'), value: stats.reads },
              { label: t('笔记', 'Notes'), value: stats.notes },
              { label: t('知识树', 'Trees'), value: stats.trees },
              { label: t('实时库', 'Cached'), value: stats.cached },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl bg-[var(--surface-muted)]/70 py-2 px-1"
              >
                <p className="text-sm font-bold tabular-nums">{item.value}</p>
                <p className="text-[10.5px] text-[var(--text-muted)]">{item.label}</p>
              </div>
            ))}
          </div>

          <label className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 px-3 py-2 text-xs text-[var(--text-secondary)] cursor-pointer">
            <input
              type="checkbox"
              data-testid="settings-include-apikey-checkbox"
              checked={includeApiKeyInBackup}
              onChange={(e) => setIncludeApiKeyInBackup(e.target.checked)}
              className="rounded border-[var(--border)]"
            />
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            <span>
              {t(
                '导出备份时包含明文 API Key 与推送 Webhook 密钥（默认关闭，保护凭据安全）',
                'Include plaintext API keys & webhook secrets in backup export (off by default)',
              )}
            </span>
          </label>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              data-testid="settings-export-json-btn"
              onClick={() => void handleExportJson()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface-muted)]"
            >
              <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{t('导出 JSON 备份', 'Export JSON')}</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface-muted)]"
            >
              <Upload className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{t('导入 JSON 恢复', 'Import JSON')}</span>
            </button>
            <input
              ref={fileInputRef}
              data-testid="settings-import-json-input"
              type="file"
              accept="application/json,.json"
              onChange={(e) => void handleImportJson(e)}
              className="hidden"
            />
          </div>

          <button
            type="button"
            data-testid="settings-clear-cache-btn"
            onClick={() => void handleClearCache()}
            className={`w-full inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
              confirmClear
                ? 'border-red-500 bg-red-500 text-white'
                : 'border-red-500/30 bg-red-500/5 text-red-500 hover:bg-red-500/10'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>
              {confirmClear
                ? t('再次点击确认清除阅读历史与实时论文缓存', 'Tap again to confirm clearing reading history & cache')
                : t('清除阅读历史与实时缓存', 'Clear Reading History & Live Cache')}
            </span>
          </button>

          {dataNotice && (
            <p
              data-testid="settings-data-notice"
              className="rounded-xl bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--accent-text)]"
            >
              {dataNotice}
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
