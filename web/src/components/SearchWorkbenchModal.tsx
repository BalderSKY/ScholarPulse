import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  BookmarkPlus,
  FileText,
  GitBranch,
  Globe,
  Loader2,
  Search,
  Sparkles,
  TrendingUp,
  Wand2,
  X,
} from 'lucide-react';
import type { DisciplineId, IndexPaperSummary, PaperItem } from '../types/paper';
import {
  buildDeepResearchSynthesis,
  compileNaturalLanguageToSearchSpec,
  createDefaultFeedHttpAdapter,
  executeFederatedSearch,
  fetchCitationSnowball,
  type CitationSnowballResult,
  type DeepResearchSynthesis,
  type FederatedSearchResult,
  type FederatedSearchSpec,
  type SearchSortMode,
} from '../studio';
import { saveCachedPapers } from '../lib/db';
import { invalidateDataClientCache } from '../lib/dataClient';
import { requestFloatingAgent } from '../lib/agentUiBus';

export interface SearchWorkbenchModalProps {
  open: boolean;
  initialQuery?: string;
  initialMode?: 'fast' | 'deep';
  workspaceId: string;
  discipline: DisciplineId;
  localPapers: readonly IndexPaperSummary[];
  onClose: () => void;
  onOpenPaper: (paperId: string) => void;
  onSaveSubscription: (spec: FederatedSearchSpec) => Promise<void> | void;
  onPapersCached?: () => void;
}

export function SearchWorkbenchModal({
  open,
  initialQuery = '',
  initialMode = 'fast',
  workspaceId,
  discipline,
  localPapers,
  onClose,
  onOpenPaper,
  onSaveSubscription,
  onPapersCached,
}: SearchWorkbenchModalProps) {
  const [mode, setMode] = useState<'fast' | 'deep'>(initialMode);
  const [rawInput, setRawInput] = useState(initialQuery);
  const [compiledQuery, setCompiledQuery] = useState('');
  const [authorsText, setAuthorsText] = useState('');
  const [journalsText, setJournalsText] = useState('');
  const [yearFrom, setYearFrom] = useState<number | null>(null);
  const [minCitations, setMinCitations] = useState<number>(0);
  const [oaOnly, setOaOnly] = useState(false);
  const [sortBy, setSortBy] = useState<SearchSortMode>('relevance');
  const [explanation, setExplanation] = useState('');

  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<FederatedSearchResult | null>(null);
  const [synthesis, setSynthesis] = useState<DeepResearchSynthesis | null>(null);
  const [snowballById, setSnowballById] = useState<Record<string, CitationSnowballResult>>({});
  const [snowballBusyId, setSnowballBusyId] = useState<string | null>(null);
  const [savingSub, setSavingSub] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const currentYear = new Date().getUTCFullYear();

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setRawInput(initialQuery);
    setSavedNotice(null);
    if (initialQuery.trim()) {
      const spec = compileNaturalLanguageToSearchSpec(initialQuery);
      setCompiledQuery(spec.query);
      setAuthorsText(spec.authors.join(', '));
      setJournalsText(spec.journals.join(', '));
      setYearFrom(spec.yearFrom);
      setMinCitations(spec.minCitations);
      setOaOnly(spec.oaOnly);
      setSortBy(spec.sortBy);
      setExplanation(spec.explanation);
    } else {
      setCompiledQuery('');
      setAuthorsText('');
      setJournalsText('');
      setYearFrom(null);
      setMinCitations(0);
      setOaOnly(false);
      setSortBy('relevance');
      setExplanation('');
    }
  }, [open, initialQuery, initialMode]);

  if (!open) return null;

  const handleCompileNl = () => {
    const spec = compileNaturalLanguageToSearchSpec(rawInput);
    setCompiledQuery(spec.query);
    setAuthorsText(spec.authors.join(', '));
    setJournalsText(spec.journals.join(', '));
    setYearFrom(spec.yearFrom);
    setMinCitations(spec.minCitations);
    setOaOnly(spec.oaOnly);
    setSortBy(spec.sortBy);
    setExplanation(spec.explanation);
  };

  const buildCurrentSpec = (): FederatedSearchSpec => {
    const autoCompiled = compileNaturalLanguageToSearchSpec(rawInput);
    const effectiveQuery = compiledQuery.trim() || autoCompiled.query;
    const authors = authorsText
      .split(/[,，;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const journals = journalsText
      .split(/[,，;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      rawInput: rawInput.trim() || effectiveQuery,
      query: effectiveQuery,
      authors: authors.length > 0 ? authors : autoCompiled.authors,
      journals: journals.length > 0 ? journals : autoCompiled.journals,
      yearFrom,
      minCitations,
      oaOnly,
      studyDesign: autoCompiled.studyDesign,
      sortBy,
      explanation: explanation || autoCompiled.explanation,
    };
  };

  const handleRunSearch = async (targetMode: 'fast' | 'deep' = mode) => {
    if (loading) return;
    const spec = buildCurrentSpec();
    if (!spec.query && spec.authors.length === 0 && spec.journals.length === 0) return;
    setMode(targetMode);
    setCompiledQuery(spec.query);
    setExplanation(spec.explanation);
    setLoading(true);
    setSavedNotice(null);
    try {
      const http = createDefaultFeedHttpAdapter();
      const fedRes = await executeFederatedSearch({
        spec,
        discipline,
        localPapers,
        http,
        includeRemote: true,
        maxPerSource: 12,
        timeoutMs: 12_000,
      });
      setResult(fedRes);

      const remoteToCache = fedRes.hits
        .filter((h) => h.origin === 'remote' || h.origin === 'both')
        .map((h) => ({
          id: h.paper.id,
          workspaceId,
          date: h.paper.date,
          paper: h.paper,
          markdown: null,
          source: 'live_custom' as const,
          updatedAt: fedRes.executedAt,
        }));
      if (remoteToCache.length > 0) {
        await saveCachedPapers(remoteToCache);
        invalidateDataClientCache();
        onPapersCached?.();
      }

      const syn = buildDeepResearchSynthesis(spec, fedRes.hits);
      setSynthesis(syn);
    } finally {
      setLoading(false);
    }
  };

  const handleSnowball = async (paper: PaperItem) => {
    if (snowballBusyId) return;
    setSnowballBusyId(paper.id);
    try {
      const sb = await fetchCitationSnowball({
        title: paper.title_en,
        doi: paper.identifiers?.doi,
        http: createDefaultFeedHttpAdapter(),
        limit: 6,
      });
      setSnowballById((prev) => ({ ...prev, [paper.id]: sb }));
      const discovered = [...sb.citedBy, ...sb.references];
      if (discovered.length > 0) {
        await saveCachedPapers(
          discovered.map((p) => ({
            id: p.id,
            workspaceId,
            date: p.date,
            paper: p,
            markdown: null,
            source: 'live_custom' as const,
            updatedAt: sb.fetchedAt,
          })),
        );
        invalidateDataClientCache();
        onPapersCached?.();
      }
    } finally {
      setSnowballBusyId(null);
    }
  };

  const handleSaveAsSub = async () => {
    if (savingSub) return;
    const spec = buildCurrentSpec();
    if (!spec.query && spec.authors.length === 0 && spec.journals.length === 0) return;
    setSavingSub(true);
    try {
      await onSaveSubscription(spec);
      setSavedNotice(`已将「${spec.query || spec.rawInput}」保存为实时关键词订阅`);
    } finally {
      setSavingSub(false);
    }
  };

  const handleSendToAgent = () => {
    const spec = buildCurrentSpec();
    const topTitles = (result?.hits ?? [])
      .slice(0, 5)
      .map((h, i) => `${i + 1}. ${h.paper.title_en} (${h.paper.date.slice(0, 4)}, 引用 ${h.paper.metrics.citations ?? 0})`)
      .join('\n');
    onClose();
    requestFloatingAgent({
      state: 'half',
      prompt: `请基于以下联邦检索结果，为我做深度文献综述、方法对比与下一步研究建议：\n检索主题：${spec.rawInput}\n检索式：${spec.query}\n${topTitles ? `核心命中：\n${topTitles}` : ''}`,
    });
  };

  return (
    <div
      data-testid="search-workbench-modal"
      role="dialog"
      aria-modal="true"
      aria-label="联邦搜索与 AI 深度调研工作台"
      className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs p-1.5 sm:p-4"
    >
      <div className="w-full max-w-2xl max-h-[92dvh] flex flex-col rounded-2xl border border-[var(--accent)]/45 bg-[var(--surface)] text-[var(--text)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border)] bg-[var(--surface-muted)]/75 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[10.5px] font-mono font-bold text-[var(--accent-text)] uppercase tracking-wider">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>FEDERATED SEARCH & DEEP RESEARCH</span>
            </div>
            <h2 className="text-[15px] font-extrabold text-[var(--text)] truncate">
              联邦搜索引擎 · AI 深度调研台
            </h2>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                data-testid="sw-mode-fast"
                onClick={() => setMode('fast')}
                className={`rounded-md px-2 py-1 transition-colors ${
                  mode === 'fast'
                    ? 'bg-[var(--accent)] text-[var(--btn-accent-text)]'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                联邦快搜
              </button>
              <button
                type="button"
                data-testid="sw-mode-deep"
                onClick={() => setMode('deep')}
                className={`rounded-md px-2 py-1 transition-colors ${
                  mode === 'deep'
                    ? 'bg-[var(--accent)] text-[var(--btn-accent-text)]'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                AI 深度调研
              </button>
            </div>
            <button
              type="button"
              data-testid="sw-close-btn"
              onClick={onClose}
              aria-label="关闭搜索工作台"
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Query & Filter Controls */}
        <div className="px-4 py-2.5 border-b border-[var(--border)] bg-[var(--surface)] space-y-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                data-testid="sw-query-input"
                value={rawInput}
                onChange={(e) => setRawInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleRunSearch(mode);
                  }
                }}
                placeholder="输入人话（如：近2年 NEJM 上 GLP-1 排除小鼠的高引 RCT）或布尔式..."
                className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg)] pl-8 pr-2.5 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <button
              type="button"
              data-testid="sw-nl-compile-btn"
              onClick={handleCompileNl}
              title="将自然语言自动编译为结构化布尔式与筛选芯片"
              className="shrink-0 inline-flex items-center gap-1 rounded-xl border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-2.5 py-2 text-[11px] font-semibold text-[var(--accent-text)]"
            >
              <Wand2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">转布尔式</span>
            </button>
            <button
              type="button"
              data-testid="sw-run-btn"
              disabled={loading || (!rawInput.trim() && !compiledQuery.trim())}
              onClick={() => void handleRunSearch(mode)}
              className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-bold text-[#05101a] disabled:opacity-45"
            >
              {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}
              <span>{loading ? '检索中' : mode === 'deep' ? '深度调研' : '联邦搜'}</span>
            </button>
          </div>

          {/* Compiled Boolean Expression + Filter Chips */}
          {compiledQuery && (
            <div
              data-testid="sw-compiled-preview"
              className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/45 px-2.5 py-1 text-[11px]"
            >
              <span className="shrink-0 font-semibold text-[var(--text-muted)]">布尔式:</span>
              <input
                type="text"
                value={compiledQuery}
                onChange={(e) => setCompiledQuery(e.target.value)}
                className="flex-1 min-w-0 bg-transparent font-mono text-[var(--accent-text)] focus:outline-none"
              />
              {explanation && (
                <span className="hidden sm:inline shrink-0 text-[10px] text-[var(--text-muted)]">
                  {explanation}
                </span>
              )}
            </div>
          )}

          {/* Compact Filter & Sort Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 text-[10.5px]">
            <select
              aria-label="时间窗"
              value={yearFrom ?? ''}
              onChange={(e) => setYearFrom(e.target.value ? Number(e.target.value) : null)}
              className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[10.5px] font-semibold text-[var(--text-secondary)]"
            >
              <option value="">时间: 全部</option>
              <option value={currentYear - 1}>近 1 年</option>
              <option value={currentYear - 2}>近 2 年</option>
              <option value={currentYear - 3}>近 3 年</option>
            </select>

            <select
              aria-label="被引门槛"
              value={minCitations}
              onChange={(e) => setMinCitations(Number(e.target.value))}
              className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[10.5px] font-semibold text-[var(--text-secondary)]"
            >
              <option value={0}>被引: 不限</option>
              <option value={10}>被引 ≥ 10</option>
              <option value={50}>被引 ≥ 50</option>
              <option value={100}>被引 ≥ 100</option>
            </select>

            <button
              type="button"
              data-testid="sw-oa-toggle"
              aria-pressed={oaOnly}
              onClick={() => setOaOnly((v) => !v)}
              className={`shrink-0 inline-flex items-center gap-1 rounded-md border px-2 py-1 font-semibold ${
                oaOnly
                  ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                  : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)]'
              }`}
            >
              <FileText className="w-3 h-3" />
              <span>仅 OA 全文</span>
            </button>

            <select
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SearchSortMode)}
              className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[10.5px] font-semibold text-[var(--text-secondary)]"
            >
              <option value="relevance">综合相关</option>
              <option value="citations">高引优先</option>
              <option value="latest">最新发布</option>
            </select>

            <button
              type="button"
              data-testid="sw-save-sub-btn"
              disabled={savingSub || (!rawInput.trim() && !compiledQuery.trim())}
              onClick={() => void handleSaveAsSub()}
              className="shrink-0 ml-auto inline-flex items-center gap-1 rounded-md border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-2 py-1 font-semibold text-[var(--accent-text)] disabled:opacity-40"
            >
              <BookmarkPlus className="w-3 h-3" />
              <span>存为订阅</span>
            </button>
          </div>

          {savedNotice && (
            <div className="text-[11px] font-medium text-emerald-400">{savedNotice}</div>
          )}
        </div>

        {/* Scrollable Results Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3 space-y-3">
          {!result && !loading && (
            <div className="rounded-xl border border-dashed border-[var(--border)] p-5 text-center space-y-2">
              <p className="text-xs font-semibold text-[var(--text)]">
                本地知识库 + 多源学术引擎联邦检索
              </p>
              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                直接输入研究问题或布尔表达式，点「转布尔式」自动解析时间/期刊/被引条件，或切到「AI 深度调研」一键生成横向对比矩阵与引文综述。
              </p>
            </div>
          )}

          {loading && (
            <div className="flex flex-col items-center justify-center py-10 gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="w-5 h-5 animate-spin text-[var(--accent)]" />
              <span>正在并行检索本地库与开放学术 API（OpenAlex / Europe PMC / arXiv）...</span>
            </div>
          )}

          {result && !loading && mode === 'deep' && synthesis && (
            <div data-testid="sw-deep-research-view" className="space-y-3">
              {/* KPI Strip */}
              <div className="grid grid-cols-4 gap-1.5 text-center">
                {[
                  { label: '命中总数', value: result.hits.length },
                  { label: '本地已有', value: result.localCount },
                  { label: '全网发现', value: result.remoteCount },
                  { label: '可直读OA', value: synthesis.matrix.filter((r) => r.openAccess).length },
                ].map((k) => (
                  <div
                    key={k.label}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/45 p-2"
                  >
                    <div className="text-sm font-extrabold font-mono text-[var(--accent-text)]">
                      {k.value}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">{k.label}</div>
                  </div>
                ))}
              </div>

              {/* Comparison Matrix Table */}
              {synthesis.matrix.length > 0 && (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
                  <div className="px-3 py-2 border-b border-[var(--border)] bg-[var(--surface-muted)]/50 flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-bold text-[var(--text)]">
                      横向证据与方法对比矩阵（Top {synthesis.matrix.length}）
                    </span>
                    <button
                      type="button"
                      data-testid="sw-send-to-agent-btn"
                      onClick={handleSendToAgent}
                      className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2 py-0.5 text-[10.5px] font-bold text-[#05101a]"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>交给 Agent 深度追问</span>
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px] border-collapse">
                      <thead>
                        <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/30 text-[var(--text-muted)] font-mono">
                          <th className="px-2 py-1.5">#</th>
                          <th className="px-2 py-1.5">文献（点击直达原文）</th>
                          <th className="px-2 py-1.5">年份</th>
                          <th className="px-2 py-1.5">来源/期刊</th>
                          <th className="px-2 py-1.5">被引</th>
                          <th className="px-2 py-1.5">OA</th>
                        </tr>
                      </thead>
                      <tbody>
                        {synthesis.matrix.map((row) => (
                          <tr
                            key={row.paperId}
                            className="border-b border-[var(--border)]/50 hover:bg-[var(--surface-muted)]/35"
                          >
                            <td className="px-2 py-1.5 font-mono text-[var(--text-muted)]">
                              [{row.index}]
                            </td>
                            <td className="px-2 py-1.5 max-w-[220px]">
                              <button
                                type="button"
                                onClick={() => {
                                  onClose();
                                  onOpenPaper(row.paperId);
                                }}
                                className="text-left font-semibold text-[var(--accent-text)] hover:underline line-clamp-2"
                              >
                                {row.title}
                              </button>
                            </td>
                            <td className="px-2 py-1.5 font-mono">{row.year}</td>
                            <td className="px-2 py-1.5 text-[var(--text-secondary)] truncate max-w-[110px]">
                              {row.venue}
                            </td>
                            <td className="px-2 py-1.5 font-mono font-bold text-emerald-400">
                              {row.citations}
                            </td>
                            <td className="px-2 py-1.5">
                              {row.openAccess ? (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-400">
                                  可直读
                                </span>
                              ) : (
                                <span className="text-[9.5px] text-[var(--text-muted)]">题录</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {result && !loading && mode === 'fast' && (
            <div data-testid="sw-fast-results-list" className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                <span>
                  共命中 <strong className="text-[var(--text)]">{result.hits.length}</strong> 篇（本地 {result.localCount} · 全网 {result.remoteCount}）
                </span>
                <button
                  type="button"
                  onClick={() => setMode('deep')}
                  className="inline-flex items-center gap-1 text-[var(--accent-text)] font-semibold hover:underline"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>查看对比矩阵</span>
                </button>
              </div>

              {result.hits.map((hit) => {
                const p = hit.paper;
                const sb = snowballById[p.id];
                const isSnowballing = snowballBusyId === p.id;
                return (
                  <article
                    key={p.id}
                    data-testid="sw-hit-card"
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/30 p-3 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono">
                          <span
                            className={`rounded px-1.5 py-0.5 font-bold ${
                              hit.origin === 'local'
                                ? 'bg-cyan-500/15 text-cyan-400'
                                : hit.origin === 'both'
                                  ? 'bg-emerald-500/15 text-emerald-400'
                                  : 'bg-violet-500/15 text-violet-400'
                            }`}
                          >
                            {hit.origin === 'local' ? '本地已有' : hit.origin === 'both' ? '本地+全网' : '全网新发现'}
                          </span>
                          <span>{p.date.slice(0, 10)}</span>
                          {p.journal && <span className="text-[var(--text-secondary)]">{p.journal}</span>}
                          {(p.metrics.citations ?? 0) > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-emerald-400 font-bold">
                              <TrendingUp className="w-2.5 h-2.5" />
                              引用 {p.metrics.citations}
                            </span>
                          )}
                          {(p.open_access || p.links.pdf_url || p.links.arxiv_url) && (
                            <span className="rounded bg-emerald-500/15 px-1 text-emerald-400">OA</span>
                          )}
                        </div>
                        <h3 className="text-[13px] font-bold text-[var(--text)] leading-snug">
                          {p.title_zh !== p.title_en ? p.title_zh : p.title_en}
                        </h3>
                        {p.title_zh !== p.title_en && (
                          <p className="text-[11.5px] text-[var(--text-secondary)] leading-snug">
                            {p.title_en}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenPaper(p.id);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-bold text-[#05101a]"
                      >
                        <span>原生排版阅读</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        data-testid="sw-snowball-btn"
                        disabled={isSnowballing}
                        onClick={() => void handleSnowball(p)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] disabled:opacity-50"
                      >
                        {isSnowballing ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <GitBranch className="w-3 h-3" />
                        )}
                        <span>{isSnowballing ? '扩展引文中...' : '引文滚雪球'}</span>
                      </button>
                    </div>

                    {/* Inline Citation Snowball Expansion */}
                    {sb && (
                      <div
                        data-testid="sw-snowball-panel"
                        className="mt-2 rounded-lg border border-[var(--accent)]/35 bg-[var(--surface)] p-2.5 space-y-2 text-[11px]"
                      >
                        {sb.errors.length > 0 && (
                          <p className="text-amber-400 text-[10.5px]">{sb.errors.join('；')}</p>
                        )}
                        <div>
                          <div className="font-bold text-[var(--accent-text)] mb-1">
                            前向引用（谁引用了它 · {sb.citedBy.length}）
                          </div>
                          {sb.citedBy.length === 0 ? (
                            <p className="text-[10.5px] text-[var(--text-muted)]">暂无前向引用</p>
                          ) : (
                            <ul className="space-y-1">
                              {sb.citedBy.slice(0, 4).map((cp) => (
                                <li key={cp.id} className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onClose();
                                      onOpenPaper(cp.id);
                                    }}
                                    className="text-left text-[var(--text)] hover:text-[var(--accent-text)] hover:underline truncate"
                                  >
                                    • {cp.title_en}
                                  </button>
                                  <span className="shrink-0 font-mono text-[10px] text-emerald-400">
                                    引 {cp.metrics.citations ?? 0}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                        <div>
                          <div className="font-bold text-violet-400 mb-1">
                            后向参考（关键参考文献 · {sb.references.length}）
                          </div>
                          {sb.references.length === 0 ? (
                            <p className="text-[10.5px] text-[var(--text-muted)]">暂无后向参考</p>
                          ) : (
                            <ul className="space-y-1">
                              {sb.references.slice(0, 4).map((rp) => (
                                <li key={rp.id} className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onClose();
                                      onOpenPaper(rp.id);
                                    }}
                                    className="text-left text-[var(--text)] hover:text-[var(--accent-text)] hover:underline truncate"
                                  >
                                    • {rp.title_en}
                                  </button>
                                  <span className="shrink-0 font-mono text-[10px] text-emerald-400">
                                    引 {rp.metrics.citations ?? 0}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
