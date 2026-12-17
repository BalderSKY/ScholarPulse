import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Circle,
  Download,
  ExternalLink,
  FileText,
  GitBranchPlus,
  Loader2,
  MessageSquareHeart,
  Network,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  AgentStepLog,
  IndexPaperSummary,
  KnowledgeNode,
  KnowledgeTreeRecord,
  PaperItem,
} from '../types/paper';
import { fetchIndexManifest, fetchPaperDetail, invalidateDataClientCache } from '../lib/dataClient';
import { importExternalArxivPaper } from '../lib/hfLiveClient';
import {
  db,
  deleteKnowledgeTree,
  getByokSettings,
  getKnowledgeTreeByRootPaper,
  linkKnowledgeNodeLocalPaper,
  saveCachedPapers,
  saveKnowledgeTree,
  toggleKnowledgeNodeMastered,
  updateKnowledgeNodeExplanation,
  useLiveQuery,
} from '../lib/db';
import {
  buildPrerequisiteTree,
  computeReadyNodeIds,
  expandNodePrerequisites,
  explainNodeCausalLink,
} from '../lib/prereqAgent';
import { exportTreeMarkdown, exportTreeSvg, type TreeDirection } from '../lib/treeLayout';
import { downloadTextFile } from '../lib/exportMarkdown';
import { safeUrlTransform } from '../lib/markdown';
import { BezierMapCanvas } from '../components/BezierMapCanvas';
import { useAppLanguage } from '../lib/i18n';

export function LearningMapPage() {
  const navigate = useNavigate();
  const { isEn, t } = useAppLanguage();
  const [searchParams] = useSearchParams();
  const initialPaperId = searchParams.get('paperId');
  const initialTopicParam = searchParams.get('topic') ?? '';

  const [localPapers, setLocalPapers] = useState<IndexPaperSummary[]>([]);
  const [loadingPapers, setLoadingPapers] = useState(true);
  const [selectedPaperId, setSelectedPaperId] = useState<string>(initialPaperId ?? '');
  const [topicInput, setTopicInput] = useState(initialTopicParam);

  const [runningAgent, setRunningAgent] = useState(false);
  const [agentSteps, setAgentSteps] = useState<AgentStepLog[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeTreeId, setActiveTreeId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [direction, setDirection] = useState<TreeDirection>('learning_flow');

  const [expandingNodeId, setExpandingNodeId] = useState<string | null>(null);
  const [explainingNodeId, setExplainingNodeId] = useState<string | null>(null);
  const [streamingExplanation, setStreamingExplanation] = useState('');
  const [importingNodeId, setImportingNodeId] = useState<string | null>(null);

  const agentAbortRef = useRef<AbortController | null>(null);
  const explainAbortRef = useRef<AbortController | null>(null);
  const autoTriggeredRef = useRef(false);

  const savedTrees = useLiveQuery<KnowledgeTreeRecord[]>(
    () => db.knowledgeTrees.orderBy('updatedAt').reverse().toArray(),
    [],
    [],
  );

  useEffect(() => {
    let active = true;
    setLoadingPapers(true);
    fetchIndexManifest()
      .then((manifest) => {
        if (!active) return;
        setLocalPapers(manifest.recent_papers);
        if (!initialPaperId && !selectedPaperId && manifest.recent_papers[0]) {
          setSelectedPaperId(manifest.recent_papers[0].id);
        }
        setLoadingPapers(false);
      })
      .catch(() => {
        if (active) setLoadingPapers(false);
      });
    return () => {
      active = false;
      agentAbortRef.current?.abort();
      explainAbortRef.current?.abort();
    };
  }, [initialPaperId]);

  const runBuildForPaperOrTopic = async (opts: {
    paperId?: string | null;
    topic?: string;
    forceRebuild?: boolean;
  }) => {
    const targetPaperId = opts.paperId?.trim() || null;
    const customTopic = opts.topic?.trim() || '';
    if (!targetPaperId && !customTopic) return;

    // Fast path: open existing tree for this paper unless forceRebuild
    if (targetPaperId && !opts.forceRebuild) {
      const existing = await getKnowledgeTreeByRootPaper(targetPaperId);
      if (existing) {
        setActiveTreeId(existing.id);
        setSelectedNodeId(existing.nodes[0]?.id ?? null);
        setAgentSteps(existing.agentTrace ?? []);
        setNotice('已加载本地缓存的前置知识树（点右上「重算」可用当前模型重新反推）。');
        return;
      }
    }

    agentAbortRef.current?.abort();
    const controller = new AbortController();
    agentAbortRef.current = controller;

    setRunningAgent(true);
    setNotice(null);
    setAgentSteps([]);

    try {
      let paper: PaperItem | null = null;
      let markdown = '';
      if (targetPaperId) {
        const detail = await fetchPaperDetail(targetPaperId);
        paper = detail.paper;
        markdown = detail.markdown;
      }
      const settings = await getByokSettings();
      const { tree, notice: genNotice } = await buildPrerequisiteTree({
        paper,
        markdown,
        topic: customTopic || paper?.title_zh || '',
        localPapers,
        settings,
        signal: controller.signal,
        onProgress: (steps) => setAgentSteps(steps),
      });
      await saveKnowledgeTree(tree);
      setActiveTreeId(tree.id);
      setSelectedNodeId(tree.nodes.find((n) => n.depth === 1)?.id ?? tree.nodes[0]?.id ?? null);
      setNotice(genNotice);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setNotice('已手动中止 Agent 反推');
      } else {
        setNotice(err instanceof Error ? err.message : '生成前置知识树失败');
      }
    } finally {
      setRunningAgent(false);
      agentAbortRef.current = null;
    }
  };

  // Auto-open or auto-generate tree on mount
  useEffect(() => {
    if (loadingPapers || localPapers.length === 0 || autoTriggeredRef.current) return;

    if (initialPaperId) {
      autoTriggeredRef.current = true;
      setSelectedPaperId(initialPaperId);
      void runBuildForPaperOrTopic({ paperId: initialPaperId, topic: initialTopicParam });
      return;
    }

    if (initialTopicParam.trim()) {
      autoTriggeredRef.current = true;
      void runBuildForPaperOrTopic({ topic: initialTopicParam });
      return;
    }

    if (savedTrees.length > 0) {
      autoTriggeredRef.current = true;
      setActiveTreeId((prev) => prev ?? savedTrees[0].id);
      return;
    }

    const timer = setTimeout(() => {
      if (autoTriggeredRef.current) return;
      autoTriggeredRef.current = true;
      void db.knowledgeTrees.count().then((count) => {
        if (count > 0) return;
        const firstPaper = localPapers[0];
        if (firstPaper) {
          void runBuildForPaperOrTopic({ paperId: firstPaper.id });
        }
      });
    }, 180);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingPapers, localPapers, initialPaperId, savedTrees.length]);

  const activeTree = useMemo<KnowledgeTreeRecord | null>(() => {
    if (savedTrees.length === 0) return null;
    if (activeTreeId) {
      const found = savedTrees.find((t) => t.id === activeTreeId);
      if (found) return found;
    }
    return savedTrees[0];
  }, [savedTrees, activeTreeId]);

  const selectedNode = useMemo<KnowledgeNode | null>(() => {
    if (!activeTree) return null;
    if (selectedNodeId) {
      const found = activeTree.nodes.find((n) => n.id === selectedNodeId);
      if (found) return found;
    }
    return activeTree.nodes[0] ?? null;
  }, [activeTree, selectedNodeId]);

  const readySet = useMemo(
    () =>
      activeTree
        ? computeReadyNodeIds(activeTree.nodes, activeTree.edges, activeTree.masteredNodeIds)
        : new Set<string>(),
    [activeTree],
  );

  const masteredPercent = useMemo(() => {
    if (!activeTree || activeTree.nodes.length === 0) return 0;
    return Math.round((activeTree.masteredNodeIds.length / activeTree.nodes.length) * 100);
  }, [activeTree]);

  const handleExpandNode = async (node: KnowledgeNode) => {
    if (!activeTree || expandingNodeId) return;
    setExpandingNodeId(node.id);
    setNotice(null);
    try {
      const settings = await getByokSettings();
      const { tree: updated, addedCount } = await expandNodePrerequisites({
        tree: activeTree,
        parentNode: node,
        localPapers,
        settings,
      });
      await saveKnowledgeTree(updated);
      setAgentSteps(updated.agentTrace);
      setNotice(
        addedCount > 0
          ? `已继续向「${node.title_zh}」下钻反推，新增 ${addedCount} 个更底层前置节点。`
          : '新反推的前置节点已在当前知识树中存在（已自动去重合并）。',
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '下钻反推失败');
    } finally {
      setExpandingNodeId(null);
    }
  };

  const handleExplainNode = async (node: KnowledgeNode) => {
    if (!activeTree || explainingNodeId) return;
    explainAbortRef.current?.abort();
    const controller = new AbortController();
    explainAbortRef.current = controller;

    setExplainingNodeId(node.id);
    setStreamingExplanation('');
    setNotice(null);
    try {
      const settings = await getByokSettings();
      let targetPaper: PaperItem | null = null;
      let targetMarkdown = '';
      if (activeTree.rootPaperId) {
        try {
          const detail = await fetchPaperDetail(activeTree.rootPaperId);
          targetPaper = detail.paper;
          targetMarkdown = detail.markdown;
        } catch {
          // proceed with tree metadata only
        }
      }
      let assembled = '';
      const full = await explainNodeCausalLink({
        tree: activeTree,
        node,
        targetPaper,
        targetMarkdown,
        settings,
        signal: controller.signal,
        onToken: (chunk) => {
          assembled += chunk;
          setStreamingExplanation(assembled);
        },
      });
      const finalExplanation = full || assembled;
      if (finalExplanation) {
        await updateKnowledgeNodeExplanation(activeTree.id, node.id, finalExplanation);
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        setNotice(err instanceof Error ? err.message : 'AI 讲解失败');
      }
    } finally {
      setExplainingNodeId(null);
      setStreamingExplanation('');
      explainAbortRef.current = null;
    }
  };

  const handleImportExternalPaper = async (node: KnowledgeNode) => {
    if (!activeTree || !node.arxivId || importingNodeId) return;
    setImportingNodeId(node.id);
    setNotice(null);
    try {
      const record = await importExternalArxivPaper({
        arxivId: node.arxivId,
        hintTitle: node.title_en || node.title_zh,
        hintSummary: node.summary,
        hintYear: node.year,
      });
      await saveCachedPapers([record]);
      invalidateDataClientCache();
      await linkKnowledgeNodeLocalPaper(activeTree.id, node.id, record.id);
      navigate(`/paper/${record.id}`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '导入外部论文失败');
    } finally {
      setImportingNodeId(null);
    }
  };

  const handleToggleMastered = async (nodeId: string) => {
    if (!activeTree) return;
    await toggleKnowledgeNodeMastered(activeTree.id, nodeId);
  };

  const handleDeleteTree = async (treeId: string) => {
    await deleteKnowledgeTree(treeId);
    if (activeTreeId === treeId) {
      setActiveTreeId(null);
    }
  };

  const handleExportSvg = () => {
    if (!activeTree) return;
    const svg = exportTreeSvg(activeTree, direction);
    const slug = activeTree.topic.replace(/[^\p{L}\p{N}-]+/gu, '-').slice(0, 24) || 'prereq-tree';
    const res = downloadTextFile(`${slug}-prereq-tree.svg`, svg, 'image/svg+xml;charset=utf-8');
    if (res.via === 'native' && res.location) {
      setNotice(`已导出 SVG 到 ${res.location}`);
    }
  };

  const handleExportMd = () => {
    if (!activeTree) return;
    const md = exportTreeMarkdown(activeTree);
    const slug = activeTree.topic.replace(/[^\p{L}\p{N}-]+/gu, '-').slice(0, 24) || 'prereq-tree';
    const res = downloadTextFile(`${slug}-prereq-roadmap.md`, md);
    if (res.via === 'native' && res.location) {
      setNotice(`已导出 Markdown 大纲到 ${res.location}`);
    }
  };

  const isSelectedMastered = Boolean(
    activeTree && selectedNode && activeTree.masteredNodeIds.includes(selectedNode.id),
  );
  const isSelectedReady = Boolean(selectedNode && readySet.has(selectedNode.id));
  const activeExplanation =
    selectedNode && explainingNodeId === selectedNode.id
      ? streamingExplanation
      : selectedNode?.cachedExplanation ?? '';

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] pb-12">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto max-w-2xl px-3 h-12 flex items-center justify-between gap-2 min-w-0">
          <Link
            to="/"
            data-testid="map-back-btn"
            className="shrink-0 inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t('列表', 'Feed')}</span>
          </Link>

          <div className="flex items-center gap-1.5 min-w-0">
            <Network className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <h1 className="text-sm font-bold truncate">
              {t('AI Agent 前置知识树', 'Prerequisite Knowledge Tree')}
            </h1>
          </div>

          {activeTree ? (
            <span
              data-testid="map-mastery-badge"
              className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums"
            >
              {activeTree.masteredNodeIds.length}/{activeTree.nodes.length} ({masteredPercent}%)
            </span>
          ) : (
            <span className="w-10" />
          )}
        </div>
        {activeTree && (
          <div className="h-[2px] w-full bg-[var(--surface-muted)]">
            <div
              className="h-full bg-emerald-500 transition-[width] duration-200"
              style={{ width: `${masteredPercent}%` }}
            />
          </div>
        )}
      </header>

      <main className="mx-auto max-w-2xl px-3 pt-3.5 space-y-3.5 min-w-0">
        {/* Agent Trigger Panel */}
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{t('基于论文正文与引用 · 反推前置知识树', 'Derive Prerequisite Tree from Paper & Citations')}</span>
            </div>
            {activeTree?.rootPaperId && !runningAgent && (
              <button
                type="button"
                data-testid="map-rebuild-btn"
                onClick={() =>
                  void runBuildForPaperOrTopic({
                    paperId: activeTree.rootPaperId,
                    forceRebuild: true,
                  })
                }
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{t('重算当前论文', 'Rebuild')}</span>
              </button>
            )}
          </div>

          {/* Paper Picker Row */}
          {localPapers.length > 0 && (
            <div className="flex items-center gap-2 min-w-0">
              <select
                data-testid="map-paper-selector"
                aria-label={t('选择目标论文', 'Select paper')}
                value={selectedPaperId}
                onChange={(e) => setSelectedPaperId(e.target.value)}
                className="flex-1 min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-2 text-xs text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
              >
                {localPapers.slice(0, 60).map((p) => (
                  <option key={p.id} value={p.id} className="bg-[var(--surface)] text-[var(--text)]">
                    [{p.id}] {(isEn ? p.title_en : p.title_zh).slice(0, 52)}
                  </option>
                ))}
              </select>
              {runningAgent ? (
                <button
                  type="button"
                  data-testid="map-abort-btn"
                  onClick={() => agentAbortRef.current?.abort()}
                  className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-red-500 px-3 py-2 text-xs font-semibold text-white"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>{t('中止', 'Abort')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="map-analyze-paper-btn"
                  disabled={!selectedPaperId}
                  onClick={() =>
                    void runBuildForPaperOrTopic({ paperId: selectedPaperId, forceRebuild: true })
                  }
                  className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-[var(--btn-accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{t('反推该论文', 'Analyze')}</span>
                </button>
              )}
            </div>
          )}

          {/* Topic Input Row (also supports custom topic / E2E compatibility) */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runBuildForPaperOrTopic({ topic: topicInput, forceRebuild: true });
            }}
            className="flex items-center gap-2 min-w-0"
          >
            <input
              type="text"
              data-testid="map-topic-input"
              value={topicInput}
              onChange={(e) => setTopicInput(e.target.value)}
              placeholder={t(
                '或输入自定义专题反推前置知识树（如 Diffusion Transformer）...',
                'Or enter a custom topic (e.g. Diffusion Transformer)...',
              )}
              className="flex-1 min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 px-3 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
            />
            <button
              type="submit"
              data-testid="map-generate-btn"
              disabled={runningAgent || !topicInput.trim()}
              className="shrink-0 inline-flex items-center gap-1 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-text)] disabled:opacity-50"
            >
              <span>{t('按专题生成', 'Generate')}</span>
            </button>
          </form>

          {/* Live 4-Step Agent Execution Timeline */}
          {agentSteps.length > 0 && (
            <div
              data-testid="agent-step-timeline"
              className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 p-2.5 space-y-1.5"
            >
              {agentSteps.slice(-5).map((s, idx) => (
                <div key={`${s.step}-${idx}`} className="flex items-start gap-2 text-[11px]">
                  {s.status === 'running' ? (
                    <Loader2 className="w-3.5 h-3.5 mt-0.5 animate-spin text-[var(--accent)] shrink-0" />
                  ) : s.status === 'done' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 text-emerald-500 shrink-0" />
                  ) : s.status === 'error' || s.status === 'degraded' ? (
                    <AlertCircle className="w-3.5 h-3.5 mt-0.5 text-amber-500 shrink-0" />
                  ) : (
                    <Circle className="w-3.5 h-3.5 mt-0.5 text-[var(--text-muted)] shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <span className="font-semibold text-[var(--text)]">{s.label}</span>
                    {s.detail && (
                      <span className="ml-1.5 text-[var(--text-muted)]">· {s.detail}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {notice && (
            <p data-testid="map-notice" className="text-[11px] text-[var(--text-muted)] leading-relaxed">
              {notice}
            </p>
          )}
        </section>

        {/* Saved Trees Switcher */}
        {savedTrees.length > 0 && (
          <div
            data-testid="saved-maps-bar"
            className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5"
          >
            {savedTrees.map((t) => {
              const isActive = activeTree?.id === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  data-testid="saved-map-pill"
                  onClick={() => {
                    setActiveTreeId(t.id);
                    setSelectedNodeId(t.nodes[0]?.id ?? null);
                    setAgentSteps(t.agentTrace ?? []);
                  }}
                  className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    isActive
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]'
                  }`}
                >
                  <span className="max-w-[150px] truncate">{t.topic}</span>
                  <span className="text-[10px] opacity-75 tabular-nums">
                    {t.masteredNodeIds.length}/{t.nodes.length}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Interactive Multi-Depth Bézier DAG Canvas */}
        {activeTree ? (
          <>
            <BezierMapCanvas
              nodes={activeTree.nodes}
              edges={activeTree.edges}
              masteredNodeIds={activeTree.masteredNodeIds}
              selectedNodeId={selectedNode?.id ?? null}
              direction={direction}
              onToggleDirection={() =>
                setDirection((d) => (d === 'learning_flow' ? 'reverse_top_down' : 'learning_flow'))
              }
              onSelectNode={(node) => setSelectedNodeId(node.id)}
            />

            {/* Selected Node Detail + Agent Actions */}
            {selectedNode && (
              <section
                data-testid="map-node-detail"
                className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 shadow-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-text)]">
                        {selectedNode.type === 'target'
                          ? 'TARGET 目标论文'
                          : selectedNode.type === 'concept'
                            ? `L${selectedNode.depth} 概念前置`
                            : `L${selectedNode.depth} 论文前置`}
                      </span>
                      {selectedNode.type === 'paper' && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            selectedNode.verificationStatus === 'verified' ||
                            selectedNode.verificationStatus === 'local'
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {selectedNode.verificationStatus === 'local'
                            ? `✓ 本地库 ${selectedNode.arxivId ?? ''}`
                            : selectedNode.verificationStatus === 'verified'
                              ? `✓ arXiv/S2 已校验 ${selectedNode.year ?? ''}`
                              : '待核验文献'}
                        </span>
                      )}
                      {typeof selectedNode.citationCount === 'number' &&
                        selectedNode.citationCount > 0 && (
                          <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)] tabular-nums">
                            引用 {selectedNode.citationCount.toLocaleString()}
                          </span>
                        )}
                      {isSelectedReady && selectedNode.type !== 'target' && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                          ★ 推荐下一步攻克
                        </span>
                      )}
                    </div>
                    <h2 className="text-sm font-bold text-[var(--text)] leading-snug break-words">
                      {selectedNode.title_zh}
                    </h2>
                    {selectedNode.title_en.trim() !== selectedNode.title_zh.trim() && (
                      <p className="text-[11px] text-[var(--text-muted)] break-words">
                        {selectedNode.title_en}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    data-testid="map-toggle-mastered-btn"
                    onClick={() => void handleToggleMastered(selectedNode.id)}
                    className={`shrink-0 inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
                      isSelectedMastered
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                        : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)] hover:border-[var(--accent)]'
                    }`}
                  >
                    {isSelectedMastered ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>已掌握</span>
                      </>
                    ) : (
                      <>
                        <Circle className="w-3.5 h-3.5" />
                        <span>标记掌握</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Causal explanation & optional LaTeX formula + self-check */}
                <div className="rounded-xl bg-[var(--surface-muted)]/70 p-3 space-y-2 text-xs leading-relaxed">
                  <p className="text-[var(--text-secondary)]">
                    <span className="font-semibold text-[var(--text)]">为何必学：</span>
                    {selectedNode.prerequisite_why}
                  </p>
                  {selectedNode.summary && (
                    <p className="text-[var(--text-secondary)]">
                      <span className="font-semibold text-[var(--text)]">核心摘要：</span>
                      {selectedNode.summary}
                    </p>
                  )}
                  {selectedNode.key_formula && (
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 overflow-x-auto">
                      <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>
                        {`$$${selectedNode.key_formula}$$`}
                      </ReactMarkdown>
                    </div>
                  )}
                  {selectedNode.self_check_question && (
                    <p className="rounded-lg bg-[var(--accent-soft)]/70 px-2.5 py-1.5 text-[var(--accent-text)]">
                      <span className="font-semibold">自测题：</span>
                      {selectedNode.self_check_question}
                    </p>
                  )}
                </div>

                {/* Node-Level Agent Actions */}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {selectedNode.type !== 'target' && (
                    <button
                      type="button"
                      data-testid="map-drilldown-btn"
                      disabled={Boolean(expandingNodeId)}
                      onClick={() => void handleExpandNode(selectedNode)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-text)] hover:opacity-90 disabled:opacity-50"
                    >
                      {expandingNodeId === selectedNode.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <GitBranchPlus className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {expandingNodeId === selectedNode.id ? '正在下钻反推...' : '继续反推它的前置'}
                      </span>
                    </button>
                  )}

                  {selectedNode.type !== 'target' && (
                    <button
                      type="button"
                      data-testid="map-explain-node-btn"
                      disabled={Boolean(explainingNodeId)}
                      onClick={() => void handleExplainNode(selectedNode)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-semibold text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                    >
                      {explainingNodeId === selectedNode.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                      ) : (
                        <MessageSquareHeart className="w-3.5 h-3.5 text-[var(--accent)]" />
                      )}
                      <span>
                        {explainingNodeId === selectedNode.id
                          ? 'AI 精讲中...'
                          : selectedNode.cachedExplanation
                            ? '重新 AI 讲解'
                            : 'AI 讲解与本文关系'}
                      </span>
                    </button>
                  )}

                  {selectedNode.localPaperId ? (
                    <Link
                      to={`/paper/${selectedNode.localPaperId}`}
                      data-testid="map-open-paper-btn"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>进入精读页</span>
                    </Link>
                  ) : selectedNode.arxivId ? (
                    <button
                      type="button"
                      data-testid="map-import-paper-btn"
                      disabled={Boolean(importingNodeId)}
                      onClick={() => void handleImportExternalPaper(selectedNode)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                    >
                      {importingNodeId === selectedNode.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {importingNodeId === selectedNode.id ? '拉取正文中...' : '导入本地精读'}
                      </span>
                    </button>
                  ) : null}

                  {selectedNode.externalUrl && (
                    <a
                      href={selectedNode.externalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="map-open-external-btn"
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent)]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>arXiv</span>
                    </a>
                  )}
                </div>

                {/* Streaming / Cached AI Causal Explanation */}
                {activeExplanation && (
                  <div
                    data-testid="map-node-explanation"
                    className="rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/35 p-3 text-xs leading-relaxed text-[var(--text)] reader-prose"
                  >
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm, remarkMath]}
                      rehypePlugins={[rehypeKatex]}
                      urlTransform={safeUrlTransform}
                    >
                      {activeExplanation}
                    </ReactMarkdown>
                  </div>
                )}
              </section>
            )}

            {/* Map Export & Management Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="map-export-svg-btn"
                  onClick={handleExportSvg}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>导出 SVG</span>
                </button>
                <button
                  type="button"
                  data-testid="map-export-md-btn"
                  onClick={handleExportMd}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  <FileText className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>导出大纲 .md</span>
                </button>
              </div>

              {savedTrees.length > 1 && (
                <button
                  type="button"
                  data-testid="map-delete-btn"
                  onClick={() => void handleDeleteTree(activeTree.id)}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs text-red-500 hover:bg-red-500/10"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>删除</span>
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-8 text-center text-xs text-[var(--text-muted)]">
            {runningAgent ? 'AI Agent 正在反推前置知识树...' : '正在加载论文索引与前置知识树...'}
          </div>
        )}
      </main>
    </div>
  );
}
