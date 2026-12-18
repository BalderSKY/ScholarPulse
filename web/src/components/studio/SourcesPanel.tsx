import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Link2,
  Loader2,
  Plus,
  Radar,
  RefreshCw,
  RotateCcw,
  Rss,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  addCustomSearchTemplate,
  loadCustomSearchTemplates,
  removeCustomSearchTemplate,
  subscribeCustomSearchTemplates,
  type CustomSearchTemplate,
} from '../../lib/customSearchTemplates';
import { getActiveWorkspaceId } from '../../studio/workspaceRepository';
import {
  getAggregatorsForDiscipline,
  getAggregatorDescriptor,
  getFullTextAggregatorConfig,
  resetFullTextAggregatorConfig,
  saveFullTextAggregatorConfig,
  subscribeAggregatorConfigChanges,
  type FullTextAggregatorConfig,
  type FullTextAggregatorId,
} from '../../ingestion/index';
import type {
  IntelSourceKind,
  IntelSourceRecord,
  StudioCommand,
} from '../../studio/contracts';
import {
  SOURCE_ACCESS_TIER_META,
  buildJournalTierImportBundle,
  buildOpenAccessImportBundle,
  classifySourceAccessTier,
  getJournalCatalog,
  type JournalTier,
  type SourceAccessTier,
} from '../../studio/journalCatalog';
import type { DisciplineId } from '../../types/paper';

interface SourcesPanelProps {
  discipline?: DisciplineId;
  sources: IntelSourceRecord[];
  busySourceId: string | null;
  fetchingAll: boolean;
  onExecute: (cmd: StudioCommand) => Promise<{ ok: boolean; error?: string }>;
  onFetchOne: (source: IntelSourceRecord) => Promise<void>;
  onFetchAll: () => Promise<void>;
  onBuildYaml: () => string;
  onDownloadYaml: (yaml: string) => void;
  onImportYaml: (yamlText: string, mode: 'merge' | 'replace') => Promise<{ ok: boolean; message: string }>;
}

const ACCESS_TIER_BADGE: Record<SourceAccessTier, { label: string; tone: string }> = {
  A: {
    label: SOURCE_ACCESS_TIER_META.A.shortLabel,
    tone: 'text-emerald-400 border-emerald-500/45 bg-emerald-500/12',
  },
  B: {
    label: SOURCE_ACCESS_TIER_META.B.shortLabel,
    tone: 'text-cyan-400 border-cyan-500/45 bg-cyan-500/12',
  },
  C: {
    label: SOURCE_ACCESS_TIER_META.C.shortLabel,
    tone: 'text-amber-400 border-amber-500/45 bg-amber-500/12',
  },
  D: {
    label: SOURCE_ACCESS_TIER_META.D.shortLabel,
    tone: 'text-violet-400 border-violet-500/45 bg-violet-500/12',
  },
};

const KIND_BADGE: Record<IntelSourceKind, { label: string; tone: string }> = {
  hf_daily: { label: 'HF', tone: 'text-cyan-400 border-cyan-500/40 bg-cyan-500/10' },
  arxiv_category: { label: 'arXiv', tone: 'text-violet-400 border-violet-500/40 bg-violet-500/10' },
  github_query: { label: 'GH Search', tone: 'text-emerald-400 border-emerald-500/40 bg-emerald-500/10' },
  github_trending: { label: 'GH Trend', tone: 'text-fuchsia-400 border-fuchsia-500/40 bg-fuchsia-500/10' },
  ossinsight_trends: { label: 'OSS Insight', tone: 'text-sky-400 border-sky-500/40 bg-sky-500/10' },
  hacker_news: { label: 'HN', tone: 'text-orange-400 border-orange-500/40 bg-orange-500/10' },
  rss_feed: { label: 'RSS', tone: 'text-amber-400 border-amber-500/40 bg-amber-500/10' },
  pubmed_query: { label: 'PubMed', tone: 'text-teal-400 border-teal-500/40 bg-teal-500/10' },
  europe_pmc: { label: 'PMC OA', tone: 'text-sky-400 border-sky-500/40 bg-sky-500/10' },
  biorxiv_medrxiv: { label: 'Preprint', tone: 'text-rose-400 border-rose-500/40 bg-rose-500/10' },
};

function describeConfig(s: IntelSourceRecord): string {
  const c = s.config;
  if (c.kind === 'rss_feed') return c.url;
  if (c.kind === 'arxiv_category') return `分类：${c.categories.join(', ')}`;
  if (c.kind === 'github_query') return `查询：${c.queries[0] ?? ''}`;
  if (c.kind === 'github_trending') {
    const win = c.since === 'daily' ? '日榜' : c.since === 'weekly' ? '周榜' : '月榜';
    return `GitHub Trending · ${c.language ? c.language.toUpperCase() : '全站'} ${win}`;
  }
  if (c.kind === 'ossinsight_trends') {
    const win =
      c.period === 'past_24_hours' ? '24h' : c.period === 'past_7_days' ? '7天' : '28天';
    return `OSS Insight · ${c.language || 'All'} ${win}飙升`;
  }
  if (c.kind === 'hacker_news') return `最低赞 ${c.minPoints} · ${c.keywords.length} 个关键词`;
  if (c.kind === 'pubmed_query') return `PubMed：${c.query.slice(0, 48)}`;
  if (c.kind === 'europe_pmc') return `Europe PMC (${c.openAccessOnly ? '仅OA全文' : '全库'})：${c.query.slice(0, 40)}`;
  if (c.kind === 'biorxiv_medrxiv') return `${c.server}：${c.categories.length > 0 ? c.categories.join(', ') : '全部分区'}`;
  return `每日上限 ${c.limit} 篇`;
}

export function SourcesPanel({
  discipline = 'ai-cs',
  sources,
  busySourceId,
  fetchingAll,
  onExecute,
  onFetchOne,
  onFetchAll,
  onBuildYaml,
  onDownloadYaml,
  onImportYaml,
}: SourcesPanelProps) {
  const isMed = discipline === 'medicine';
  const isGithub = discipline === 'github-radar';
  const [aggConfig, setAggConfig] = useState<FullTextAggregatorConfig>(() =>
    getFullTextAggregatorConfig(),
  );
  const [aggExpanded, setAggExpanded] = useState(() => aggConfig.mode === 'custom');
  const [showCrossDomainAgg, setShowCrossDomainAgg] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [sourceSearchQuery, setSourceSearchQuery] = useState('');
  const [customTemplates, setCustomTemplates] = useState<CustomSearchTemplate[]>(() =>
    loadCustomSearchTemplates(getActiveWorkspaceId()),
  );
  const [tplName, setTplName] = useState('');
  const [tplUrl, setTplUrl] = useState('');
  const [tplError, setTplError] = useState<string | null>(null);

  useEffect(() => subscribeAggregatorConfigChanges(setAggConfig), []);
  useEffect(() => {
    const refresh = () => setCustomTemplates(loadCustomSearchTemplates(getActiveWorkspaceId()));
    refresh();
    return subscribeCustomSearchTemplates(refresh);
  }, []);

  const filteredSources = sources.filter((src) => {
    const q = sourceSearchQuery.trim().toLowerCase();
    if (!q) return true;
    const desc = describeConfig(src).toLowerCase();
    return (
      src.name.toLowerCase().includes(q) ||
      src.kind.toLowerCase().includes(q) ||
      desc.includes(q)
    );
  });

  const handleAddTemplate = () => {
    setTplError(null);
    try {
      const next = addCustomSearchTemplate(getActiveWorkspaceId(), {
        name: tplName,
        urlTemplate: tplUrl,
      });
      setCustomTemplates(next);
      setTplName('');
      setTplUrl('');
    } catch (err) {
      setTplError(err instanceof Error ? err.message : '添加失败');
    }
  };

  const domainAggIds = new Set(getAggregatorsForDiscipline(discipline).map((d) => d.id));
  const visibleAggOrder = showCrossDomainAgg
    ? aggConfig.priorityOrder
    : aggConfig.priorityOrder.filter((id) => domainAggIds.has(id));

  const enabledAggCount = visibleAggOrder.filter((id) =>
    aggConfig.mode === 'auto_best' ? true : aggConfig.enabled[id],
  ).length;

  const handleAggModeChange = (mode: 'auto_best' | 'custom') => {
    const next = saveFullTextAggregatorConfig({ mode });
    setAggConfig(next);
    if (mode === 'custom') setAggExpanded(true);
  };

  const handleToggleAgg = (id: FullTextAggregatorId) => {
    const nextEnabled = {
      ...aggConfig.enabled,
      [id]: !aggConfig.enabled[id],
    };
    const next = saveFullTextAggregatorConfig({
      mode: 'custom',
      enabled: nextEnabled,
    });
    setAggConfig(next);
  };

  const handleMoveAgg = (id: FullTextAggregatorId, delta: -1 | 1) => {
    const order = [...aggConfig.priorityOrder];
    const idx = order.indexOf(id);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= order.length) return;
    [order[idx], order[targetIdx]] = [order[targetIdx], order[idx]];
    const next = saveFullTextAggregatorConfig({
      mode: 'custom',
      priorityOrder: order,
    });
    setAggConfig(next);
  };

  const handleResetAgg = () => {
    const fresh = resetFullTextAggregatorConfig();
    setAggConfig(fresh);
  };
  const [showCatalog, setShowCatalog] = useState(false);
  const [catalogTier, setCatalogTier] = useState<'ALL' | JournalTier>('ALL');
  const [catalogAccessTier, setCatalogAccessTier] = useState<'ALL' | SourceAccessTier>('ALL');
  const [addKind, setAddKind] = useState<
    | 'rss_feed'
    | 'arxiv_category'
    | 'github_query'
    | 'github_trending'
    | 'ossinsight_trends'
    | 'pubmed_query'
    | 'europe_pmc'
    | 'biorxiv_medrxiv'
  >(isMed ? 'pubmed_query' : isGithub ? 'github_trending' : 'rss_feed');
  const catalogEntries = getJournalCatalog(discipline);
  const filteredCatalog = catalogEntries.filter(
    (j) =>
      (catalogTier === 'ALL' || j.tier === catalogTier) &&
      (catalogAccessTier === 'ALL' || j.accessTier === catalogAccessTier),
  );
  const subscribedIdSet = new Set(sources.map((s) => s.id));
  const subscribedUrlSet = new Set(
    sources
      .map((s) => (s.config.kind === 'rss_feed' ? s.config.url : ''))
      .filter(Boolean),
  );
  const [addName, setAddName] = useState('');
  const [addValue, setAddValue] = useState('');
  const [addAuthority, setAddAuthority] = useState(8.5);
  const [formError, setFormError] = useState<string | null>(null);

  const [showYaml, setShowYaml] = useState(false);
  const [yamlText, setYamlText] = useState('');
  const [yamlMode, setYamlMode] = useState<'export' | 'import'>('export');
  const [copiedYaml, setCopiedYaml] = useState(false);
  const [yamlNotice, setYamlNotice] = useState<string | null>(null);

  const enabledCount = sources.filter((s) => s.enabled).length;

  const handleAddSubmit = async () => {
    setFormError(null);
    const name = addName.trim();
    const raw = addValue.trim();
    if (!raw) {
      setFormError('请填写订阅地址、arXiv 分类或 GitHub 搜索词');
      return;
    }

    let cmd: StudioCommand;
    if (addKind === 'rss_feed') {
      let fallbackHost = 'rss';
      try {
        fallbackHost = new URL(raw).hostname.replace(/^www\./, '');
      } catch {
        // validation handled by repository
      }
      cmd = {
        type: 'upsert_source',
        input: {
          name: name || fallbackHost,
          kind: 'rss_feed',
          authorityScore: addAuthority,
          config: {
            kind: 'rss_feed',
            url: raw,
            slug: fallbackHost.split('.')[0] || 'custom',
            itemType: isMed ? 'paper' : 'blog',
            maxItems: 8,
            ...(isMed ? { discipline: 'medicine' as const, journal: name || fallbackHost } : {}),
          },
        },
      };
    } else if (addKind === 'pubmed_query') {
      cmd = {
        type: 'upsert_source',
        input: {
          name: name || `PubMed (${raw.slice(0, 18)})`,
          kind: 'pubmed_query',
          authorityScore: addAuthority,
          config: { kind: 'pubmed_query', query: raw, lookbackDays: 14, maxResults: 15 },
        },
      };
    } else if (addKind === 'europe_pmc') {
      cmd = {
        type: 'upsert_source',
        input: {
          name: name || `Europe PMC OA (${raw.slice(0, 16)})`,
          kind: 'europe_pmc',
          authorityScore: addAuthority,
          config: { kind: 'europe_pmc', query: raw, openAccessOnly: true, maxResults: 12 },
        },
      };
    } else if (addKind === 'biorxiv_medrxiv') {
      const cats = raw
        .split(/[,，]+/)
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean);
      cmd = {
        type: 'upsert_source',
        input: {
          name: name || `medRxiv (${cats.slice(0, 2).join('/') || '全部分区'})`,
          kind: 'biorxiv_medrxiv',
          authorityScore: addAuthority,
          config: { kind: 'biorxiv_medrxiv', server: 'medrxiv', categories: cats, lookbackDays: 7, maxResults: 12 },
        },
      };
    } else if (addKind === 'arxiv_category') {
      const cats = raw
        .split(/[,，\s]+/)
        .map((c) => c.trim())
        .filter(Boolean);
      cmd = {
        type: 'upsert_source',
        input: {
          name: name || `arXiv (${cats.slice(0, 2).join('/')})`,
          kind: 'arxiv_category',
          authorityScore: addAuthority,
          config: { kind: 'arxiv_category', categories: cats, maxResults: 25 },
        },
      };
    } else if (addKind === 'github_trending') {
      const lang = raw === 'all' || raw === '全部' ? '' : raw.toLowerCase();
      cmd = {
        type: 'upsert_source',
        input: {
          name: name || `GitHub Trending (${lang ? lang.toUpperCase() : '全站'} 周榜)`,
          kind: 'github_trending',
          authorityScore: addAuthority,
          config: { kind: 'github_trending', since: 'weekly', language: lang, maxResults: 20 },
        },
      };
    } else if (addKind === 'ossinsight_trends') {
      const lang = raw === 'all' || raw === '全部' ? 'All' : raw;
      cmd = {
        type: 'upsert_source',
        input: {
          name: name || `OSS Insight (${lang} 24h 飙升)`,
          kind: 'ossinsight_trends',
          authorityScore: addAuthority,
          config: { kind: 'ossinsight_trends', period: 'past_24_hours', language: lang, maxResults: 20 },
        },
      };
    } else {
      const queries = raw
        .split(/\n+/)
        .map((q) => q.trim())
        .filter(Boolean);
      cmd = {
        type: 'upsert_source',
        input: {
          name: name || `GitHub (${queries[0].slice(0, 18)})`,
          kind: 'github_query',
          authorityScore: addAuthority,
          config: { kind: 'github_query', queries, lookbackDays: 14, maxResults: 20 },
        },
      };
    }

    const res = await onExecute(cmd);
    if (!res.ok) {
      setFormError(res.error ?? '保存失败');
      return;
    }
    setAddName('');
    setAddValue('');
    setShowAdd(false);
  };

  const handleOpenYamlExport = () => {
    setYamlText(onBuildYaml());
    setYamlMode('export');
    setYamlNotice(null);
    setShowYaml(true);
  };

  const handleOpenYamlImport = () => {
    setYamlText('');
    setYamlMode('import');
    setYamlNotice(null);
    setShowYaml(true);
  };

  const handleCopyYaml = async () => {
    try {
      await navigator.clipboard.writeText(yamlText);
      setCopiedYaml(true);
      setTimeout(() => setCopiedYaml(false), 1600);
    } catch {
      setYamlNotice('剪贴板受限，请直接长按全选或点击下载');
    }
  };

  const handleRunImport = async (mode: 'merge' | 'replace') => {
    const res = await onImportYaml(yamlText, mode);
    setYamlNotice(res.message);
    if (res.ok) {
      setTimeout(() => setShowYaml(false), 900);
    }
  };

  return (
    <section data-testid="studio-sources-panel" className="space-y-3">
      {/* Configurable In-App Full-Text Crawl & OA Aggregation System */}
      <div
        data-testid="sources-aggregator-config"
        className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2.5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <Radar className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <p className="text-xs font-semibold text-[var(--text)]">
                App 内全文爬取聚合系统
              </p>
              <span
                data-testid="aggregator-mode-badge"
                className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                  aggConfig.mode === 'auto_best'
                    ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-500 dark:text-emerald-300'
                    : 'border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent-text)]'
                }`}
              >
                {aggConfig.mode === 'auto_best'
                  ? '自动选取最佳（默认）'
                  : `自定义 · ${enabledAggCount}/${visibleAggOrder.length} 启用`}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
              {isGithub
                ? '仅针对仓库关联论文启用 App 内直抓正文（项目 README 由 GitHub 直出，已隔离非开源领域源）'
                : isMed
                  ? '仅展示生物医学相关聚合源（Europe PMC / medRxiv / OpenAlex / OA 镜像），已隔离非医学源'
                  : '仅展示 AI/CS 通用科研聚合源（arXiv / OpenAlex / S2 / OA 机构库），已隔离医学专属源'}
            </p>
          </div>
          <button
            type="button"
            data-testid="aggregator-expand-btn"
            onClick={() => setAggExpanded((v) => !v)}
            className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]"
          >
            <span>{aggExpanded ? '收起' : '配置'}</span>
            {aggExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[var(--surface-muted)] p-1">
          <button
            type="button"
            data-testid="aggregator-mode-auto"
            aria-pressed={aggConfig.mode === 'auto_best'}
            onClick={() => handleAggModeChange('auto_best')}
            className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
              aggConfig.mode === 'auto_best'
                ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm border border-[var(--border)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
          >
            自动选取最佳（默认）
          </button>
          <button
            type="button"
            data-testid="aggregator-mode-custom"
            aria-pressed={aggConfig.mode === 'custom'}
            onClick={() => handleAggModeChange('custom')}
            className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
              aggConfig.mode === 'custom'
                ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm border border-[var(--border)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
          >
            自定义源与优先级
          </button>
        </div>

        {aggExpanded && (
          <div data-testid="aggregator-provider-list" className="space-y-2 pt-1 border-t border-[var(--border)]/60">
            <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
              <span>
                {aggConfig.mode === 'auto_best'
                  ? `当前领域已匹配 ${visibleAggOrder.length} 个聚合源；切换任一开关将转为自定义模式`
                  : '按以下优先顺序在 App 内依次尝试抓取全文'}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowCrossDomainAgg((v) => !v)}
                  className="rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]"
                >
                  {showCrossDomainAgg ? '仅看本领域' : '展开跨领域'}
                </button>
                {aggConfig.mode === 'custom' && (
                  <button
                    type="button"
                    data-testid="aggregator-reset-btn"
                    onClick={handleResetAgg}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent)]"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    <span>恢复自动最佳</span>
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              {visibleAggOrder.map((id, idx) => {
                const desc = getAggregatorDescriptor(id);
                const active = aggConfig.mode === 'auto_best' ? true : Boolean(aggConfig.enabled[id]);
                const capClass =
                  desc.capability === 'in_app_api'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                    : desc.capability === 'in_app_probe'
                      ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-600 dark:text-cyan-300'
                      : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]';
                return (
                  <div
                    key={id}
                    data-testid={`aggregator-row-${id}`}
                    className={`rounded-xl border px-2.5 py-2 transition ${
                      active
                        ? 'border-[var(--border)] bg-[var(--surface-muted)]/35'
                        : 'border-[var(--border)]/50 bg-[var(--surface-muted)]/15 opacity-60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] text-[var(--text-muted)] w-4">
                            {idx + 1}.
                          </span>
                          <span className="text-[11.5px] font-semibold text-[var(--text)]">
                            {desc.name}
                          </span>
                          <span className={`rounded border px-1.5 py-0.5 text-[9.5px] font-mono font-semibold ${capClass}`}>
                            {desc.badgeZh}
                          </span>
                        </div>
                        <p className="mt-0.5 pl-5 text-[10.5px] text-[var(--text-muted)] leading-snug">
                          {desc.descZh}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {aggConfig.mode === 'custom' && (
                          <>
                            <button
                              type="button"
                              aria-label={`上移 ${desc.name}`}
                              data-testid={`aggregator-up-${id}`}
                              disabled={idx === 0}
                              onClick={() => handleMoveAgg(id, -1)}
                              className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--text-secondary)] disabled:opacity-30"
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={`下移 ${desc.name}`}
                              data-testid={`aggregator-down-${id}`}
                              disabled={idx === visibleAggOrder.length - 1}
                              onClick={() => handleMoveAgg(id, 1)}
                              className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--text-secondary)] disabled:opacity-30"
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          role="switch"
                          aria-checked={active}
                          data-testid={`aggregator-toggle-${id}`}
                          onClick={() => handleToggleAgg(id)}
                          className={`rounded-full px-2.5 py-1 text-[10px] font-semibold border transition ${
                            active
                              ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                              : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'
                          }`}
                        >
                          {active ? '已启用' : '已关闭'}
                        </button>
                      </div>
                    </div>

                    {id === 'core' && active && (
                      <div className="mt-2 pl-5 flex items-center gap-1.5">
                        <input
                          type="password"
                          value={aggConfig.coreApiKey ?? ''}
                          onChange={(e) => {
                            const next = saveFullTextAggregatorConfig({ coreApiKey: e.target.value });
                            setAggConfig(next);
                          }}
                          data-testid="aggregator-core-key-input"
                          placeholder="可选：CORE 免费 API Key（留空自动免 Key 尝试）"
                          className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[10.5px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Top Action Strip */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-[var(--text)]">
              已启用 {enabledCount} / {sources.length} 个信息源
            </p>
            <p className="text-[11px] text-[var(--text-muted)]">
              关闭的源会立刻从首页隐藏；自定义 RSS/arXiv/GitHub 可在手机端直连抓取入库
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="studio-add-source-btn"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-semibold text-white active:scale-95"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新增订阅源</span>
          </button>

          <button
            type="button"
            data-testid="studio-fetch-all-btn"
            disabled={fetchingAll}
            onClick={() => void onFetchAll()}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] disabled:opacity-60"
          >
            {fetchingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>{fetchingAll ? '抓取中...' : '刷新已启用源'}</span>
          </button>

          <button
            type="button"
            data-testid="studio-journal-catalog-btn"
            onClick={() => setShowCatalog((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
              showCatalog
                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:border-emerald-400'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>
              {isGithub ? `GitHub 开源精选库 (${catalogEntries.length})` : `一/二区顶刊库 (${catalogEntries.length})`}
            </span>
          </button>

          <button
            type="button"
            data-testid="studio-export-yaml-btn"
            onClick={handleOpenYamlExport}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)]"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>导出 YAML</span>
          </button>

          <button
            type="button"
            data-testid="studio-import-yaml-btn"
            onClick={handleOpenYamlImport}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)]"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>导入 YAML</span>
          </button>
        </div>
      </div>

      {/* Curated CAS Q1 / Q2 & CNS Top Journal Catalog Drawer */}
      {showCatalog && (
        <div
          data-testid="studio-journal-catalog"
          className="rounded-2xl border border-emerald-500/40 bg-[var(--surface-elevated)] p-3.5 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <div className="text-[12.5px] font-extrabold text-[var(--text)]">
                {isMed
                  ? '医学中科院一区 / 二区 & CNS 顶刊库'
                  : isGithub
                    ? 'GitHub 热门飙升榜 / AI 论文复现 & 开源工具雷达库'
                    : 'AI / CS 中科院一区 / 二区 & CCF-A 顶刊库'}
              </div>
              <p className="text-[10.5px] text-[var(--text-muted)]">
                {isGithub
                  ? '一键订阅 GitHub Trending、OSS Insight、顶会复现与开源工具通道'
                  : '一键订阅官方开放 RSS 与 PubMed 顶刊聚合通道，无需手动找链接'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                data-testid="studio-subscribe-all-oa-btn"
                onClick={() => {
                  const bundle = buildOpenAccessImportBundle(discipline, ['A', 'B']);
                  void onExecute({ type: 'import_bundle', bundle, mode: 'merge' });
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-2.5 py-1.5 text-[11px] font-bold text-cyan-300"
              >
                <span>一键订阅 A/B 开放全文源</span>
              </button>
              <button
                type="button"
                data-testid="studio-subscribe-all-q1-btn"
                onClick={() => {
                  const bundle = buildJournalTierImportBundle(discipline, ['CNS', 'Q1']);
                  void onExecute({ type: 'import_bundle', bundle, mode: 'merge' });
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-[#05101a]"
              >
                <Sparkles className="w-3 h-3" />
                <span>一键订阅全部一区顶刊</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1 flex-wrap">
            {(isMed
              ? ([
                  { id: 'ALL', label: `全部 (${catalogEntries.length})` },
                  { id: 'CNS', label: 'CNS / 四大临床' },
                  { id: 'Q1', label: '中科院一区 (Q1)' },
                  { id: 'Q2', label: '中科院二区 / OA' },
                ] as const)
              : isGithub
                ? ([
                    { id: 'ALL', label: `全部 (${catalogEntries.length})` },
                    { id: 'CNS', label: '核心飙升' },
                    { id: 'Q1', label: '专题与语言榜' },
                    { id: 'Q2', label: '系统与开发' },
                  ] as const)
                : ([
                    { id: 'ALL', label: `全部 (${catalogEntries.length})` },
                    { id: 'Q1', label: '中科院一区 / CCF-A' },
                    { id: 'Q2', label: '中科院二区 (Q2)' },
                    { id: 'TOP_LAB', label: '旗舰 AI 实验室' },
                  ] as const)
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setCatalogTier(f.id)}
                className={`rounded-md border px-2 py-0.5 text-[10.5px] font-semibold ${
                  catalogTier === f.id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div
            data-testid="studio-catalog-access-filter"
            className="flex items-center gap-1 flex-wrap text-[10px]"
          >
            <span className="text-[var(--text-muted)] mr-0.5">全文等级：</span>
            {(
              [
                { id: 'ALL', label: '全部' },
                { id: 'A', label: SOURCE_ACCESS_TIER_META.A.shortLabel },
                { id: 'B', label: SOURCE_ACCESS_TIER_META.B.shortLabel },
                { id: 'C', label: SOURCE_ACCESS_TIER_META.C.shortLabel },
                { id: 'D', label: SOURCE_ACCESS_TIER_META.D.shortLabel },
              ] as const
            ).map((af) => (
              <button
                key={af.id}
                type="button"
                data-testid={`studio-access-filter-${af.id}`}
                onClick={() => setCatalogAccessTier(af.id)}
                className={`rounded-md border px-1.5 py-0.5 font-mono font-semibold ${
                  catalogAccessTier === af.id
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'
                }`}
              >
                {af.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-72 overflow-y-auto pr-0.5">
            {filteredCatalog.map((item) => {
              const isSubscribed =
                subscribedIdSet.has(item.source.id ?? '') ||
                (item.source.config.kind === 'rss_feed' && subscribedUrlSet.has(item.source.config.url));
              const tierCls =
                item.tier === 'CNS'
                  ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                  : item.tier === 'Q1'
                    ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                    : item.tier === 'Q2'
                      ? 'border-cyan-500/45 bg-cyan-500/15 text-cyan-300'
                      : 'border-violet-500/45 bg-violet-500/15 text-violet-300';
              return (
                <div
                  key={item.slug}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-[11.5px] font-bold text-[var(--text)] truncate">
                      {item.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 flex-wrap">
                      <span
                        title={SOURCE_ACCESS_TIER_META[item.accessTier].description}
                        className={`rounded border px-1 py-0.2 text-[9.5px] font-mono font-bold ${ACCESS_TIER_BADGE[item.accessTier].tone}`}
                      >
                        {ACCESS_TIER_BADGE[item.accessTier].label}
                      </span>
                      <span className={`rounded border px-1 py-0.2 text-[9.5px] font-mono font-bold ${tierCls}`}>
                        {item.tierLabel}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)]">{item.category}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isSubscribed}
                    onClick={() => void onExecute({ type: 'upsert_source', input: item.source })}
                    className={`shrink-0 rounded-lg px-2 py-1 text-[10.5px] font-semibold border ${
                      isSubscribed
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400'
                        : 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent-text)] hover:border-[var(--accent)]'
                    }`}
                  >
                    {isSubscribed ? '已订阅' : '+ 订阅'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Add Source Drawer Card */}
      {showAdd && (
        <div
          data-testid="studio-add-source-form"
          className="rounded-2xl border border-[var(--accent)]/50 bg-[var(--surface-elevated)] p-3.5 space-y-2.5"
        >
          <div className="flex items-center gap-1.5 flex-wrap">
            {(isMed
              ? ([
                  { id: 'pubmed_query', label: 'PubMed 检索式' },
                  { id: 'europe_pmc', label: 'Europe PMC OA' },
                  { id: 'biorxiv_medrxiv', label: 'medRxiv 学科' },
                  { id: 'rss_feed', label: '医学期刊 RSS' },
                ] as const)
              : isGithub
                ? ([
                    { id: 'github_trending', label: 'GitHub Trending' },
                    { id: 'ossinsight_trends', label: 'OSS Insight 飙升' },
                    { id: 'github_query', label: 'GitHub 专题检索' },
                    { id: 'rss_feed', label: 'RSS / Atom' },
                  ] as const)
                : ([
                    { id: 'rss_feed', label: 'RSS / Atom 博客' },
                    { id: 'arxiv_category', label: 'arXiv 分类' },
                    { id: 'github_query', label: 'GitHub 查询' },
                  ] as const)
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setAddKind(opt.id);
                  setFormError(null);
                }}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold border transition-colors ${
                  addKind === opt.id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <input
            type="text"
            data-testid="studio-source-name-input"
            value={addName}
            onChange={(e) => setAddName(e.target.value)}
            placeholder={
              isMed
                ? '源名称（可选，如 PubMed CAR-T / NEJM RSS）'
                : '源名称（可选，如 Anthropic News / arXiv cs.RO）'
            }
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)]"
          />

          <input
            type="text"
            data-testid="studio-source-value-input"
            value={addValue}
            onChange={(e) => setAddValue(e.target.value)}
            placeholder={
              addKind === 'pubmed_query'
                ? '如：("CAR-T"[tiab] OR "GLP-1"[tiab]) AND Randomized Controlled Trial[pt]'
                : addKind === 'europe_pmc'
                  ? '如：clinical trial AND immunotherapy'
                  : addKind === 'biorxiv_medrxiv'
                    ? '如：oncology, cardiology, health informatics（逗号分隔）'
                    : addKind === 'github_trending'
                      ? '输入语言名如 lean / python / rust（填 all 抓全站）'
                      : addKind === 'ossinsight_trends'
                        ? '输入语言名如 All / Python / Rust / TypeScript'
                        : addKind === 'rss_feed'
                          ? 'https://example.com/rss.xml（仅支持 https://）'
                          : addKind === 'arxiv_category'
                            ? 'cs.RO, cs.CV（逗号分隔）'
                            : 'topic:lean4 OR language:Lean stars:>=15'
            }
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)]"
          />

          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-[var(--text-muted)]">权威度权重：{addAuthority.toFixed(1)}</span>
            <input
              type="range"
              min={1}
              max={10}
              step={0.5}
              value={addAuthority}
              onChange={(e) => setAddAuthority(Number(e.target.value))}
              className="w-36 accent-[var(--accent)]"
            />
          </div>

          {formError && <p className="text-[11px] text-rose-400">{formError}</p>}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-[var(--text-muted)]"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="studio-source-save-btn"
              onClick={() => void handleAddSubmit()}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-white"
            >
              保存并启用
            </button>
          </div>
        </div>
      )}

      {/* YAML Export / Import Modal Inline Panel */}
      {showYaml && (
        <div
          data-testid="studio-yaml-panel"
          className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--surface-elevated)] p-3.5 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[var(--text)]">
              {yamlMode === 'export' ? '标准 pipeline/sources.yaml（可直接同步至定时管道）' : '粘贴 sources.yaml 导入到手机'}
            </span>
            <button
              type="button"
              onClick={() => setShowYaml(false)}
              className="text-xs text-[var(--text-muted)]"
            >
              关闭
            </button>
          </div>

          <textarea
            data-testid="studio-yaml-textarea"
            rows={10}
            value={yamlText}
            readOnly={yamlMode === 'export'}
            onChange={(e) => setYamlText(e.target.value)}
            placeholder="粘贴完整的 sources.yaml 内容..."
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text)]"
          />

          {yamlNotice && <p className="text-[11px] text-[var(--accent-text)]">{yamlNotice}</p>}

          <div className="flex flex-wrap items-center justify-end gap-2">
            {yamlMode === 'export' ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleCopyYaml()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium"
                >
                  {copiedYaml ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedYaml ? '已复制' : '复制 YAML'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDownloadYaml(yamlText)}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>下载 sources.yaml</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleRunImport('merge')}
                  className="rounded-lg border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-text)]"
                >
                  合并导入
                </button>
                <button
                  type="button"
                  onClick={() => void handleRunImport('replace')}
                  className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white"
                >
                  覆盖导入
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Searchable Source Filter */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
        <input
          type="text"
          data-testid="sources-search-input"
          value={sourceSearchQuery}
          onChange={(e) => setSourceSearchQuery(e.target.value)}
          placeholder={`搜索本空间信源（共 ${sources.length} 个，按名称 / 类型 / URL 过滤）...`}
          className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] pl-8 pr-8 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
        />
        {sourceSearchQuery && (
          <button
            type="button"
            onClick={() => setSourceSearchQuery('')}
            aria-label="清空信源搜索"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Custom External Search Templates (BYO HTTPS URL Templates) */}
      <div
        data-testid="custom-search-templates-panel"
        className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--text)]">
            <Link2 className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>自定义外部检索源模板 ({customTemplates.length})</span>
          </div>
          <span className="text-[10px] text-[var(--text-muted)]">
            支持任意 HTTPS 检索站，在主页搜索栏一键直达
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-5 gap-1.5">
          <input
            type="text"
            data-testid="sources-custom-tpl-name"
            value={tplName}
            onChange={(e) => setTplName(e.target.value)}
            placeholder="源名称（如 图书馆/PubScholar）"
            className="sm:col-span-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <input
            type="url"
            data-testid="sources-custom-tpl-url"
            value={tplUrl}
            onChange={(e) => setTplUrl(e.target.value)}
            placeholder="https://example.org/search?q={query}"
            className="sm:col-span-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs font-mono text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <button
            type="button"
            data-testid="sources-custom-tpl-add"
            disabled={!tplUrl.trim()}
            onClick={handleAddTemplate}
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-bold text-[#05101a] disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加</span>
          </button>
        </div>
        {tplError && <p className="text-[11px] text-rose-400">{tplError}</p>}
        {customTemplates.length > 0 && (
          <div className="space-y-1">
            {customTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-[11px]"
              >
                <div className="min-w-0 truncate">
                  <span className="font-semibold text-[var(--text)]">{tpl.name}</span>
                  <span className="ml-2 font-mono text-[10px] text-[var(--text-muted)]">
                    {tpl.urlTemplate}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setCustomTemplates(removeCustomSearchTemplate(getActiveWorkspaceId(), tpl.id))
                  }
                  className="shrink-0 text-rose-400 hover:text-rose-300"
                  aria-label={`删除 ${tpl.name}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Source Cards */}
      <div className="space-y-2">
        {filteredSources.map((src) => {
          const badge = KIND_BADGE[src.kind];
          const accessTier = classifySourceAccessTier(src);
          const accessBadge = ACCESS_TIER_BADGE[accessTier];
          const isBusy = busySourceId === src.id;
          return (
            <article
              key={src.id}
              data-testid={`studio-source-card-${src.id}`}
              className={`rounded-2xl border p-3 transition-colors space-y-2 ${
                src.enabled
                  ? 'border-[var(--border)] bg-[var(--surface)]'
                  : 'border-[var(--border)]/60 bg-[var(--surface-muted)]/50 opacity-75'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${badge.tone}`}>
                      {badge.label}
                    </span>
                    <span
                      title={SOURCE_ACCESS_TIER_META[accessTier].description}
                      className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-bold ${accessBadge.tone}`}
                    >
                      {accessBadge.label}
                    </span>
                    <h3 className="text-xs font-bold text-[var(--text)] truncate">{src.name}</h3>
                    {src.builtIn && (
                      <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                        内置
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] truncate">{describeConfig(src)}</p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={src.enabled}
                  data-testid={`studio-source-toggle-${src.id}`}
                  onClick={() => void onExecute({ type: 'toggle_source', id: src.id, enabled: !src.enabled })}
                  className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold border transition-colors ${
                    src.enabled
                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-400'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'
                  }`}
                >
                  {src.enabled ? '已开启' : '已关闭'}
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border)]/60">
                <label className="inline-flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                  <span>权威 {src.authorityScore.toFixed(1)}</span>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    step={0.5}
                    value={src.authorityScore}
                    onChange={(e) =>
                      void onExecute({
                        type: 'upsert_source',
                        input: {
                          id: src.id,
                          name: src.name,
                          kind: src.kind,
                          enabled: src.enabled,
                          builtIn: src.builtIn,
                          authorityScore: Number(e.target.value),
                          config: src.config,
                        },
                      })
                    }
                    className="w-24 accent-[var(--accent)]"
                  />
                </label>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isBusy}
                    data-testid={`studio-source-fetch-${src.id}`}
                    onClick={() => void onFetchOne(src)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] disabled:opacity-60"
                  >
                    {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Rss className="w-3 h-3" />}
                    <span>{isBusy ? '抓取中' : '立即抓取'}</span>
                  </button>

                  {src.config.kind === 'rss_feed' && (
                    <a
                      href={src.config.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="打开源地址"
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-1 text-[var(--text-muted)]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}

                  {!src.builtIn && (
                    <button
                      type="button"
                      aria-label={`删除 ${src.name}`}
                      onClick={() => void onExecute({ type: 'remove_source', id: src.id })}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1 text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {(src.lastFetchedAt || src.lastError) && (
                <p
                  className={`text-[10.5px] ${
                    src.lastError ? 'text-amber-400' : 'text-[var(--text-muted)]'
                  }`}
                >
                  {src.lastError
                    ? `最近异常：${src.lastError}`
                    : `最近抓取：入库 ${src.lastItemCount ?? 0} 条 · ${new Date(src.lastFetchedAt!).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`}
                </p>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
