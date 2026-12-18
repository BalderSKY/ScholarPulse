import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Database,
  Globe,
  Link2,
  Plus,
  Rss,
  Search,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { DisciplineId } from '../../types/paper';
import type { SourceUpsertInput, WorkspaceIcon } from '../../studio/contracts';
import { JOURNAL_CATALOG, SOURCE_ACCESS_TIER_META } from '../../studio/journalCatalog';

export type CustomEngineId =
  | 'openalex'
  | 'europe_pmc'
  | 'pubmed'
  | 'arxiv'
  | 'biorxiv_medrxiv'
  | 'hf_daily'
  | 'github'
  | 'hacker_news';

export interface CustomWorkspaceSubscriptionDraft {
  id: string;
  query: string;
  authors: string[];
  journals: string[];
}

export interface CustomExternalSourceDraft {
  id: string;
  name: string;
  url: string;
  mode: 'rss' | 'search_template';
}

export interface CreateWorkspaceFullInput {
  name: string;
  icon: WorkspaceIcon;
  discipline: DisciplineId;
  engines: CustomEngineId[];
  selectedJournalSources: SourceUpsertInput[];
  customRssUrls: string[];
  customExternalSources: CustomExternalSourceDraft[];
  subscriptions: CustomWorkspaceSubscriptionDraft[];
  rankingPreset: 'balanced' | 'evidence_first' | 'frontier_science';
}

export interface CreateWorkspaceModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (input: CreateWorkspaceFullInput) => Promise<void> | void;
}

const ICON_OPTIONS: Array<{ id: WorkspaceIcon; emoji: string; label: string }> = [
  { id: 'flask', emoji: '🧪', label: '科研' },
  { id: 'book', emoji: '📚', label: '文献' },
  { id: 'cpu', emoji: '⚡', label: '理工' },
  { id: 'stethoscope', emoji: '🩺', label: '医学' },
  { id: 'github', emoji: '🐙', label: '开源' },
];

const ENGINE_OPTIONS: Array<{
  id: CustomEngineId;
  label: string;
  tier: 'A' | 'D';
  desc: string;
}> = [
  { id: 'openalex', label: 'OpenAlex 全学科图谱', tier: 'A', desc: '2.5亿+ 理工/医学/社科/经管文献 + 被引数 + OA 直链' },
  { id: 'europe_pmc', label: 'Europe PMC', tier: 'A', desc: '生物医学开放全文 XML/PDF + 临床顶刊 + 被引数' },
  { id: 'pubmed', label: 'PubMed (NCBI)', tier: 'A', desc: '全球生物医学权威题录与 MeSH 主题词检索' },
  { id: 'arxiv', label: 'arXiv 预印本', tier: 'A', desc: 'AI/CS、物理、数学、定量生物与量化金融前沿' },
  { id: 'biorxiv_medrxiv', label: 'bioRxiv / medRxiv', tier: 'A', desc: '生命科学与临床医学最新开放预印本' },
  { id: 'hf_daily', label: 'HuggingFace Daily Papers', tier: 'A', desc: 'AI 社区每日高赞论文与开源权重' },
  { id: 'github', label: 'GitHub 开源雷达', tier: 'A', desc: 'Trending 趋势榜、论文官方代码与高星框架' },
  { id: 'hacker_news', label: 'Hacker News 讨论', tier: 'D', desc: '硅谷工程、AI 与独立技术博客讨论' },
];

const CARD_LAYOUT_OPTIONS: Array<{
  id: DisciplineId;
  label: string;
  desc: string;
}> = [
  { id: 'ai-cs', label: '通用科研卡片', desc: '适合理工/社科/跨学科' },
  { id: 'medicine', label: '循证医学卡片', desc: '自动提取 PICO 与证据等级' },
  { id: 'github-radar', label: '开源代码卡片', desc: '展示 Star/语言/许可证' },
];

type SourceTab = 'engines' | 'journals' | 'custom';

export function CreateWorkspaceModal({
  open,
  onClose,
  onSubmit,
}: CreateWorkspaceModalProps) {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<WorkspaceIcon>('flask');
  const [discipline, setDiscipline] = useState<DisciplineId>('ai-cs');
  const [sourceTab, setSourceTab] = useState<SourceTab>('engines');
  const [engines, setEngines] = useState<CustomEngineId[]>(['openalex', 'arxiv']);
  const [selectedJournalSlugs, setSelectedJournalSlugs] = useState<string[]>([]);
  const [sourceSearch, setSourceSearch] = useState('');
  const [journalFilter, setJournalFilter] = useState<'all' | 'oa' | 'CNS' | 'Q1'>('all');

  const [extName, setExtName] = useState('');
  const [extUrl, setExtUrl] = useState('');
  const [extMode, setExtMode] = useState<'rss' | 'search_template'>('rss');
  const [customExternals, setCustomExternals] = useState<CustomExternalSourceDraft[]>([]);

  const [queryDraft, setQueryDraft] = useState('');
  const [authorDraft, setAuthorDraft] = useState('');
  const [journalDraft, setJournalDraft] = useState('');
  const [subscriptions, setSubscriptions] = useState<CustomWorkspaceSubscriptionDraft[]>([]);
  const [rankingPreset, setRankingPreset] = useState<'balanced' | 'evidence_first' | 'frontier_science'>('balanced');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    setIcon('flask');
    setDiscipline('ai-cs');
    setSourceTab('engines');
    setEngines(['openalex', 'arxiv']);
    setSelectedJournalSlugs([]);
    setSourceSearch('');
    setJournalFilter('all');
    setExtName('');
    setExtUrl('');
    setExtMode('rss');
    setCustomExternals([]);
    setQueryDraft('');
    setAuthorDraft('');
    setJournalDraft('');
    setSubscriptions([]);
    setRankingPreset('balanced');
    setError(null);
  }, [open]);

  const filteredEngines = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    if (!q) return ENGINE_OPTIONS;
    return ENGINE_OPTIONS.filter(
      (e) =>
        e.label.toLowerCase().includes(q) ||
        e.desc.toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q),
    );
  }, [sourceSearch]);

  const filteredJournals = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    return JOURNAL_CATALOG.filter((entry) => {
      if (journalFilter === 'oa' && entry.accessTier !== 'A' && entry.accessTier !== 'B') {
        return false;
      }
      if (journalFilter === 'CNS' && entry.tier !== 'CNS') return false;
      if (journalFilter === 'Q1' && entry.tier !== 'Q1') return false;
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.shortName.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q) ||
        entry.slug.toLowerCase().includes(q)
      );
    });
  }, [sourceSearch, journalFilter]);

  const filteredCustomExternals = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    if (!q) return customExternals;
    return customExternals.filter(
      (c) => c.name.toLowerCase().includes(q) || c.url.toLowerCase().includes(q),
    );
  }, [sourceSearch, customExternals]);

  if (!open) return null;

  const toggleEngine = (id: CustomEngineId) => {
    setEngines((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const toggleJournal = (slug: string) => {
    setSelectedJournalSlugs((prev) =>
      prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug],
    );
  };

  const handleAddExternalSource = () => {
    const cleanUrl = extUrl.trim();
    if (!/^https:\/\//i.test(cleanUrl)) {
      setError('自定义源地址需以 https:// 开头');
      return;
    }
    setError(null);
    let fallbackName = '自定义源';
    try {
      fallbackName = new URL(cleanUrl).hostname.replace(/^www\./, '');
    } catch {
      // keep fallback
    }
    setCustomExternals((prev) => [
      ...prev,
      {
        id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: extName.trim() || fallbackName,
        url: cleanUrl,
        mode: extMode,
      },
    ]);
    setExtName('');
    setExtUrl('');
  };

  const buildDraftFromInputs = (): CustomWorkspaceSubscriptionDraft | null => {
    const q = queryDraft.trim();
    const authors = authorDraft
      .split(/[,，;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const journals = journalDraft
      .split(/[,，;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!q && authors.length === 0 && journals.length === 0) return null;
    return {
      id: `draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      query: q,
      authors,
      journals,
    };
  };

  const handleAddDraft = () => {
    const draft = buildDraftFromInputs();
    if (!draft) return;
    setSubscriptions((prev) => [...prev, draft]);
    setQueryDraft('');
    setAuthorDraft('');
    setJournalDraft('');
  };

  const handleRemoveDraft = (id: string) => {
    setSubscriptions((prev) => prev.filter((item) => item.id !== id));
  };

  const totalSelectedSources =
    engines.length + selectedJournalSlugs.length + customExternals.length;

  const handleSubmit = async () => {
    if (submitting) return;
    const cleanName = name.trim();
    if (!cleanName) {
      setError('请先填写空间名称');
      return;
    }
    if (totalSelectedSources === 0 && !extUrl.trim()) {
      setError('请至少选择 1 个数据源、期刊或自定义源');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const pendingDraft = buildDraftFromInputs();
      const allSubs = pendingDraft ? [...subscriptions, pendingDraft] : subscriptions;
      const allExternals = [...customExternals];
      if (/^https:\/\//i.test(extUrl.trim())) {
        let fallbackName = '自定义源';
        try {
          fallbackName = new URL(extUrl.trim()).hostname.replace(/^www\./, '');
        } catch {
          // keep fallback
        }
        allExternals.push({
          id: `ext-pending-${Date.now()}`,
          name: extName.trim() || fallbackName,
          url: extUrl.trim(),
          mode: extMode,
        });
      }

      const selectedJournalSources = JOURNAL_CATALOG.filter((j) =>
        selectedJournalSlugs.includes(j.slug),
      ).map((j) => j.source);

      const effectiveDiscipline: DisciplineId =
        discipline === 'ai-cs' &&
        (engines.includes('europe_pmc') || engines.includes('pubmed') || engines.includes('biorxiv_medrxiv')) &&
        !engines.includes('arxiv')
          ? 'medicine'
          : discipline === 'ai-cs' && engines.length === 1 && engines[0] === 'github'
            ? 'github-radar'
            : discipline;

      await onSubmit({
        name: cleanName,
        icon,
        discipline: effectiveDiscipline,
        engines,
        selectedJournalSources,
        customRssUrls: allExternals.filter((e) => e.mode === 'rss').map((e) => e.url),
        customExternalSources: allExternals,
        subscriptions: allSubs,
        rankingPreset,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建空间失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="create-workspace-modal"
      role="dialog"
      aria-modal="true"
      aria-label="新建自定义科研空间"
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs p-2 sm:p-4"
    >
      <div className="w-full max-w-xl max-h-[92dvh] flex flex-col rounded-2xl border border-[var(--accent)]/45 bg-[var(--surface)] text-[var(--text)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border)] bg-[var(--surface-muted)]/75 flex items-start justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[10.5px] font-mono font-bold text-[var(--accent-text)] uppercase tracking-wider">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>CUSTOM RESEARCH SPACE · 自由选源与订阅</span>
            </div>
            <h2 className="mt-1 text-[16px] font-extrabold tracking-tight text-[var(--text)]">
              新建自定义科研空间
            </h2>
            <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
              内置 8 大开放引擎 + {JOURNAL_CATALOG.length} 本顶刊/OA 期刊目录 + 自定义任意 RSS/检索源模板
            </p>
          </div>
          <button
            type="button"
            data-testid="create-workspace-close"
            onClick={onClose}
            aria-label="关闭窗口"
            className="shrink-0 rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3 space-y-4">
          {/* 1. Space Name & Icon */}
          <section className="space-y-2">
            <label className="block text-[12px] font-bold text-[var(--text)]">
              1. 空间名称与图标
            </label>
            <input
              type="text"
              data-testid="create-workspace-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="自由命名，如：心血管顶刊 / 固态电池 / 量化因子 / 肿瘤免疫"
              className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            <div className="flex items-center gap-1.5 flex-wrap">
              {ICON_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setIcon(opt.id)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                    icon === opt.id
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border)] bg-[var(--surface-muted)]/50 text-[var(--text-secondary)]'
                  }`}
                >
                  <span>{opt.emoji}</span>
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </section>

          {/* 2. Categorized Source Directory (8 APIs + 40+ Journal Catalog + Custom BYO Source) */}
          <section className="space-y-2.5 pt-2 border-t border-[var(--border)]">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-[var(--text)]">
                <Database className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>2. 搜索与自定义数据来源（已选 {totalSelectedSources} 项）</span>
              </span>
            </div>

            {/* Unified Search Across ALL Sources (Engines + 40+ Journals + Custom) */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                data-testid="create-ws-source-search"
                value={sourceSearch}
                onChange={(e) => setSourceSearch(e.target.value)}
                placeholder="搜索全部来源（引擎 / 期刊 / 学科 / 自定义源名）..."
                className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg)] pl-8 pr-8 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              {sourceSearch && (
                <button
                  type="button"
                  onClick={() => setSourceSearch('')}
                  aria-label="清空来源搜索"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {sourceSearch.trim() && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-[var(--accent)]/45 bg-[var(--accent-soft)]/35 px-2.5 py-1.5 text-[11px]">
                <span className="text-[var(--text-secondary)] truncate">
                  命中：{filteredEngines.length} 引擎 · {filteredJournals.length} 期刊 · {filteredCustomExternals.length} 自定义
                </span>
                <button
                  type="button"
                  data-testid="create-ws-quick-custom-from-search"
                  onClick={() => {
                    setExtName(sourceSearch.trim());
                    setExtMode('search_template');
                    setSourceTab('custom');
                  }}
                  className="shrink-0 inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2 py-0.5 text-[10.5px] font-bold text-[var(--btn-accent-text)]"
                >
                  <Plus className="w-3 h-3" />
                  <span>自定义添加「{sourceSearch.trim().slice(0, 12)}」</span>
                </button>
              </div>
            )}

            {/* 3 Source Tabs */}
            <div className="grid grid-cols-3 gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-1">
              <button
                type="button"
                data-testid="create-ws-tab-engines"
                onClick={() => setSourceTab('engines')}
                className={`rounded-lg py-1.5 text-[11px] font-bold transition-colors ${
                  sourceTab === 'engines'
                    ? 'bg-[var(--accent)] text-[var(--btn-accent-text)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                开放引擎 ({engines.length}/{ENGINE_OPTIONS.length})
              </button>
              <button
                type="button"
                data-testid="create-ws-tab-journals"
                onClick={() => setSourceTab('journals')}
                className={`rounded-lg py-1.5 text-[11px] font-bold transition-colors ${
                  sourceTab === 'journals'
                    ? 'bg-[var(--accent)] text-[var(--btn-accent-text)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                顶刊/OA目录 ({selectedJournalSlugs.length}/{JOURNAL_CATALOG.length})
              </button>
              <button
                type="button"
                data-testid="create-ws-tab-custom"
                onClick={() => setSourceTab('custom')}
                className={`rounded-lg py-1.5 text-[11px] font-bold transition-colors ${
                  sourceTab === 'custom'
                    ? 'bg-[var(--accent)] text-[var(--btn-accent-text)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                自定义源 ({customExternals.length})
              </button>
            </div>

            {/* Tab 1: 8 Open Academic/Code API Engines */}
            {sourceTab === 'engines' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-56 overflow-y-auto pr-0.5">
                {filteredEngines.map((eng) => {
                  const selected = engines.includes(eng.id);
                  return (
                    <button
                      key={eng.id}
                      type="button"
                      data-testid={`create-ws-engine-${eng.id}`}
                      aria-pressed={selected}
                      onClick={() => toggleEngine(eng.id)}
                      className={`text-left rounded-xl border p-2 transition-all ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border)] bg-[var(--surface-muted)]/40 hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[11.5px] font-bold text-[var(--text)] truncate">
                          {eng.label}
                        </span>
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                            selected
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[#05101a]'
                              : 'border-[var(--border-strong)]'
                          }`}
                        >
                          {selected && <Check className="w-3 h-3 stroke-[3]" />}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[10px] text-[var(--text-secondary)] leading-snug line-clamp-2">
                        {eng.desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Tab 2: Browsable 40+ Journal & OA Catalog */}
            {sourceTab === 'journals' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[10.5px] text-[var(--text-muted)]">
                    显示 {filteredJournals.length} / {JOURNAL_CATALOG.length} 本期刊
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {(
                      [
                        ['all', '全部'],
                        ['oa', '可直读OA'],
                        ['CNS', 'CNS'],
                        ['Q1', 'Q1'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setJournalFilter(id)}
                        className={`rounded-md border px-1.5 py-1 text-[10px] font-semibold ${
                          journalFilter === id
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'border-[var(--border)] text-[var(--text-muted)]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="max-h-48 overflow-y-auto space-y-1 pr-0.5">
                  {filteredJournals.map((entry) => {
                    const selected = selectedJournalSlugs.includes(entry.slug);
                    const tierMeta = SOURCE_ACCESS_TIER_META[entry.accessTier];
                    return (
                      <button
                        key={entry.slug}
                        type="button"
                        data-testid={`create-ws-journal-${entry.slug}`}
                        aria-pressed={selected}
                        onClick={() => toggleJournal(entry.slug)}
                        className={`w-full flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                          selected
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border)] bg-[var(--surface-muted)]/35 hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[11.5px] font-semibold text-[var(--text)] truncate">
                              {entry.name}
                            </span>
                            <span className="rounded bg-[var(--surface)] border border-[var(--border)] px-1 py-0 text-[9px] font-mono text-[var(--text-secondary)]">
                              {entry.tier}
                            </span>
                            <span
                              className={`rounded px-1 py-0 text-[9px] font-mono ${
                                entry.accessTier === 'A' || entry.accessTier === 'B'
                                  ? 'bg-emerald-500/15 text-emerald-400'
                                  : 'bg-amber-500/15 text-amber-400'
                              }`}
                            >
                              {tierMeta.shortLabel}
                            </span>
                          </div>
                          <div className="text-[10px] text-[var(--text-muted)] truncate">
                            {entry.category}
                          </div>
                        </div>
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                            selected
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[#05101a]'
                              : 'border-[var(--border-strong)]'
                          }`}
                        >
                          {selected && <Check className="w-3 h-3 stroke-[3]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Tab 3: Custom User-Defined RSS / External Search Template */}
            {sourceTab === 'custom' && (
              <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/35 p-2.5">
                <div className="flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setExtMode('rss')}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-semibold ${
                      extMode === 'rss'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border)] text-[var(--text-muted)]'
                    }`}
                  >
                    <Rss className="w-3 h-3" />
                    <span>RSS / Atom 订阅源</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExtMode('search_template')}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-semibold ${
                      extMode === 'search_template'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border)] text-[var(--text-muted)]'
                    }`}
                  >
                    <Link2 className="w-3 h-3" />
                    <span>自定义外部检索模板</span>
                  </button>
                </div>

                <input
                  type="text"
                  data-testid="create-ws-custom-name"
                  value={extName}
                  onChange={(e) => setExtName(e.target.value)}
                  placeholder={extMode === 'rss' ? '源名称（如 Nature 官网 / 某博客）' : '检索站名称（如 学校图书馆 OPAC / PubScholar / 自定义站）'}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <input
                  type="url"
                  data-testid="create-ws-custom-url"
                  value={extUrl}
                  onChange={(e) => setExtUrl(e.target.value)}
                  placeholder={
                    extMode === 'rss'
                      ? 'https://www.nature.com/nature.rss'
                      : 'https://example.org/search?q={query}（用 {query} 代表关键词）'
                  }
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs font-mono text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] text-[var(--text-muted)]">
                    App 仅内置合法开放学术源；用户可按标准协议自配任意 HTTPS 源
                  </span>
                  <button
                    type="button"
                    data-testid="create-ws-custom-add-btn"
                    disabled={!extUrl.trim()}
                    onClick={handleAddExternalSource}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-text)] disabled:opacity-40"
                  >
                    <Plus className="w-3 h-3" />
                    <span>添加源</span>
                  </button>
                </div>

                {filteredCustomExternals.length > 0 && (
                  <div className="space-y-1 pt-1">
                    {filteredCustomExternals.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px]"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-semibold text-[var(--text)]">{item.name}</span>
                          <span className="ml-1.5 text-[10px] font-mono text-[var(--text-muted)]">
                            {item.mode === 'rss' ? 'RSS' : '检索模板'} · {item.url}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setCustomExternals((prev) => prev.filter((x) => x.id !== item.id))
                          }
                          className="shrink-0 text-rose-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 3. Stork Keyword Subscriptions */}
          <section className="space-y-2 pt-2 border-t border-[var(--border)]">
            <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--text)]">
              <Tag className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>3. 关键词订阅（支持布尔式 / 作者 / 期刊）</span>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 p-2.5 space-y-2">
              <input
                type="text"
                data-testid="create-ws-sub-query"
                value={queryDraft}
                onChange={(e) => setQueryDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddDraft();
                  }
                }}
                placeholder='关键词或布尔式，如：GLP-1 AND obesity / "solid state battery" NOT review'
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] px-2.5 py-1.5 text-xs font-mono text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  data-testid="create-ws-sub-author"
                  value={authorDraft}
                  onChange={(e) => setAuthorDraft(e.target.value)}
                  placeholder="可选：作者/机构"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <input
                  type="text"
                  data-testid="create-ws-sub-journal"
                  value={journalDraft}
                  onChange={(e) => setJournalDraft(e.target.value)}
                  placeholder="可选：指定期刊如 NEJM, Nature"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-[var(--text-muted)]">
                  可连续添加多条，或填完后直接点底部创建
                </span>
                <button
                  type="button"
                  data-testid="create-ws-add-sub-btn"
                  disabled={!queryDraft.trim() && !authorDraft.trim() && !journalDraft.trim()}
                  onClick={handleAddDraft}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-text)] disabled:opacity-40"
                >
                  <Plus className="w-3 h-3" />
                  <span>加入列表</span>
                </button>
              </div>
            </div>

            {subscriptions.length > 0 && (
              <div className="space-y-1.5">
                {subscriptions.map((sub) => (
                  <div
                    key={sub.id}
                    data-testid="create-ws-sub-item"
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)]/50 px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="min-w-0 truncate font-mono text-[var(--text)]">
                      {sub.query || '(按作者/期刊追踪)'}
                      {sub.authors.length > 0 && (
                        <span className="ml-1.5 text-[10px] text-cyan-400">
                          作者:{sub.authors.join(',')}
                        </span>
                      )}
                      {sub.journals.length > 0 && (
                        <span className="ml-1.5 text-[10px] text-amber-400">
                          刊:{sub.journals.join(',')}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveDraft(sub.id)}
                      className="shrink-0 text-rose-400 hover:text-rose-300"
                      aria-label="移除该条订阅"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 4. Card Layout & Ranking */}
          <section className="space-y-2 pt-2 border-t border-[var(--border)]">
            <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--text)]">
              <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>4. 卡片视图与排序风格</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {CARD_LAYOUT_OPTIONS.map((opt) => {
                const active = discipline === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`create-ws-layout-${opt.id}`}
                    onClick={() => setDiscipline(opt.id)}
                    className={`rounded-xl border px-2 py-1.5 text-left transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border)] bg-[var(--surface-muted)]/45 text-[var(--text-secondary)]'
                    }`}
                  >
                    <div className="text-[11px] font-bold truncate">{opt.label}</div>
                    <div className="mt-0.5 text-[9.5px] text-[var(--text-muted)] line-clamp-1">
                      {opt.desc}
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'balanced', label: '综合智能' },
                  { id: 'evidence_first', label: '权威/循证优先' },
                  { id: 'frontier_science', label: '最新前沿优先' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setRankingPreset(p.id)}
                  className={`flex-1 rounded-lg border px-2 py-1 text-[11px] font-semibold ${
                    rankingPreset === p.id
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--btn-accent-text)]'
                      : 'border-[var(--border)] bg-[var(--surface-muted)]/45 text-[var(--text-secondary)]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </section>

          {error && <p className="text-xs font-medium text-rose-400">{error}</p>}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-[var(--border)] bg-[var(--surface-muted)]/75 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px] font-semibold text-[var(--text-secondary)]"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="create-workspace-submit-btn"
            disabled={submitting || !name.trim()}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-[12.5px] font-bold text-[#05101a] shadow-sm active:scale-[0.98] transition-transform disabled:opacity-45"
          >
            <Globe className="w-4 h-4" />
            <span>{submitting ? '正在创建并拉取...' : '创建空间并立即拉取'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
