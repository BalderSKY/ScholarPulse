import type {
  BilingualMode,
  ByokSettings,
  DisciplineId,
  IndexPaperSummary,
  IntelItemType,
  RankingPresetId,
  ReaderFontSize,
  ReaderTheme,
} from '../types/paper';
import {
  db,
  getByokSettings,
  getReaderPrefs,
  saveCachedPapers,
  savePaperNote,
  saveReaderPrefs,
} from './db';
import { fetchIndexManifest, fetchPaperDetail, invalidateDataClientCache } from './dataClient';
import { importExternalArxivPaper } from './hfLiveClient';
import { extractPaperAnatomy, selectRelevantContext } from './paperAnatomy';
import { verifyPaperReference } from './academicSearch';
import { completeJsonWithFallback, hasLlmConfigured, LlmJsonParseError } from './llmClient';
import { SCHOLARPULSE_SURFACE_MAP, splitInlineThinkBlocks } from './chatSessions';
import { applyTheme } from './theme';
import { getCurrentLanguage } from './i18n';
import { computeWeightedScore, DEFAULT_RANKING_WEIGHTS, RANKING_PRESETS } from './ranking';
import {
  dispatchAgentUiCommand,
  getAgentViewportContext,
  type AgentUiCommand,
  type AgentViewportContext,
  type FeedControlPayload,
  type ReaderControlPayload,
} from './agentUiBus';
import {
  buildDeepResearchSynthesis,
  buildJournalTierImportBundle,
  buildPermittedToolSet,
  compileNaturalLanguageToSearchSpec,
  createDefaultFeedHttpAdapter,
  createDefaultPermissionPolicy,
  DECLARATIVE_UI_PROMPT_GUIDE,
  defaultAgentAuditRepository,
  defaultWorkspaceRepository,
  evaluateAgentToolPermission,
  evaluateViewWidgetBlocks,
  executeFederatedSearch,
  executeManageNotesTool,
  executeManageReadingTool,
  executeManageSourcesTool,
  executeManageTopicsTool,
  executeSourceRecipe,
  fetchCitationSnowball,
  fetchWebImagesFromUrl,
  getActiveWorkspaceId,
  getDisciplinePack,
  getJournalCatalog,
  getLabRepositoryForWorkspace,
  getNotesRepositoryForWorkspace,
  getReadingRepositoryForWorkspace,
  getStudioRepositoryForWorkspace,
  lookupBiomedicalPaper,
  normalizeCapabilityArgs,
  registerLabUndoPatch,
  registerStudioUndoPatch,
  renderPermittedToolDocs,
  sanitizeDeclarativeUiBlocks,
  searchOpenWebImages,
  setActiveWorkspaceId,
  validateCapabilityArgs,
  validateLabPayload,
  type AgentApprovalRequest,
  type AgentApprovalResolution,
  type AgentAuditRepository,
  type AgentPermissionPolicy,
  type DeclarativeUiBlock,
  type FeedHttpAdapter,
  type JournalTier,
  type LabExtensionPayload,
  type LabPinTarget,
  type LabRepository,
  type NotesRepository,
  type ReadingRepository,
  type StudioRepository,
} from '../studio/index';

export const MAX_AGENT_STEPS = 6;

export const ALL_UNIFIED_TOOLS = [
  'search_local_intel',
  'read_item_anatomy',
  'read_user_profile',
  'search_academic',
  'federated_deep_search',
  'citation_snowball',
  'import_arxiv_paper',
  'verify_pubmed',
  'import_pmid_or_doi',
  'fetch_web_images',
  'upsert_knowledge_tree',
  'save_research_note',
  'control_ui',
  'manage_sources',
  'manage_topics',
  'manage_notes',
  'manage_reading',
  'manage_workspaces',
  'manage_catalog',
  'manage_preferences',
  'manage_lab',
] as const;

export type UnifiedToolName = (typeof ALL_UNIFIED_TOOLS)[number];

export interface AgentTraceStep {
  id: string;
  step: number;
  thought: string;
  tool?: UnifiedToolName;
  argsSummary?: string;
  status: 'running' | 'done' | 'error';
  observation?: string;
  uiActionLabel?: string;
}

export interface UnifiedAgentTurnResult {
  answer: string;
  steps: AgentTraceStep[];
  uiActions: AgentUiCommand[];
  uiBlocks?: DeclarativeUiBlock[];
  mode: 'react_byok' | 'lite_offline';
}

export interface AgentHistoryEntry {
  role: 'user' | 'assistant';
  content: string;
}

const ARXIV_ID_EXTRACT_RE =
  /(?:arXiv[:\s/]+|arxiv\.org\/(?:abs|pdf|html)\/|huggingface\.co\/papers\/)?([0-9]{4}\.[0-9]{4,5}(?:v[0-9]+)?)/i;

const LEGACY_TOOL_ALIASES: Record<string, { tool: UnifiedToolName; defaultAction?: string }> = {
  search_papers: { tool: 'search_local_intel' },
  search_feed: { tool: 'search_local_intel' },
  list_papers: { tool: 'search_local_intel' },
  read_paper_context: { tool: 'read_item_anatomy' },
  read_paper: { tool: 'read_item_anatomy' },
  get_paper_detail: { tool: 'read_item_anatomy' },
  build_prereq_tree: { tool: 'upsert_knowledge_tree' },
  knowledge_tree: { tool: 'upsert_knowledge_tree' },
  open_knowledge_tree: { tool: 'upsert_knowledge_tree' },
  get_reading_progress: { tool: 'manage_reading', defaultAction: 'stats' },
  reading_stats: { tool: 'manage_reading', defaultAction: 'stats' },
  weekly_digest: { tool: 'manage_reading', defaultAction: 'weekly_digest' },
  search_images: { tool: 'fetch_web_images', defaultAction: 'search_open_media' },
  web_images: { tool: 'fetch_web_images', defaultAction: 'search_open_media' },
  extract_images: { tool: 'fetch_web_images', defaultAction: 'extract_from_url' },
  switch_workspace: { tool: 'manage_workspaces', defaultAction: 'switch' },
  list_workspaces: { tool: 'manage_workspaces', defaultAction: 'list' },
  list_sources: { tool: 'manage_sources', defaultAction: 'list' },
  list_topics: { tool: 'manage_topics', defaultAction: 'list' },
  list_notes: { tool: 'manage_notes', defaultAction: 'search' },
  search_notes: { tool: 'manage_notes', defaultAction: 'search' },
};

const ALL_TOOL_SET: ReadonlySet<string> = new Set(ALL_UNIFIED_TOOLS);

export type ResolvedToolInvocation =
  | { ok: true; tool: UnifiedToolName; args: Record<string, unknown> }
  | { ok: false; rawAction: string; reason: 'empty' | 'unknown' | 'not_permitted' };

/**
 * Normalizes LLM tool invocations:
 * - Splits "tool:subaction" / "tool.subaction" / "tool/subaction" into { tool, args.action }
 * - Maps legacy/common aliases to canonical UnifiedToolName
 * - Runs normalizeCapabilityArgs so permission checks and executors share canonical args
 */
export function resolveModelToolInvocation(
  rawAction: string,
  rawArgs: Record<string, unknown>,
  permittedTools: ReadonlySet<UnifiedToolName>,
): ResolvedToolInvocation {
  const cleaned = rawAction
    .trim()
    .replace(/^[`'"\s]+|[`'"\s]+$/g, '')
    .toLowerCase();
  if (!cleaned) {
    return { ok: false, rawAction, reason: 'empty' };
  }

  let candidateTool = cleaned;
  let inferredAction: string | undefined;

  // Support "manage_lab:list", "fetch_web_images.search_open_media", "control_ui/feed_control"
  const splitMatch = cleaned.match(/^([a-z0-9_]+)[:./]([a-z0-9_]+)$/);
  if (splitMatch) {
    candidateTool = splitMatch[1];
    inferredAction = splitMatch[2];
  }

  if (!ALL_TOOL_SET.has(candidateTool)) {
    const alias = LEGACY_TOOL_ALIASES[candidateTool];
    if (alias) {
      candidateTool = alias.tool;
      if (!inferredAction && alias.defaultAction) {
        inferredAction = alias.defaultAction;
      }
    }
  }

  if (!ALL_TOOL_SET.has(candidateTool)) {
    return { ok: false, rawAction, reason: 'unknown' };
  }

  const canonicalTool = candidateTool as UnifiedToolName;
  if (!permittedTools.has(canonicalTool)) {
    return { ok: false, rawAction, reason: 'not_permitted' };
  }

  const mergedArgs: Record<string, unknown> = { ...rawArgs };
  if (inferredAction && (mergedArgs.action === undefined || mergedArgs.action === '')) {
    mergedArgs.action = inferredAction;
  }

  return {
    ok: true,
    tool: canonicalTool,
    args: normalizeCapabilityArgs(canonicalTool, mergedArgs),
  };
}

function buildReactSystemPrompt(
  permittedTools: Set<UnifiedToolName>,
  discipline: DisciplineId,
): string {
  const pack = getDisciplinePack(discipline);
  const toolLines = renderPermittedToolDocs(permittedTools);
  return [
    `You are the single unified Research Agent living inside ScholarPulse (${pack.label}).`,
    pack.agentSystemAddon,
    '',
    SCHOLARPULSE_SURFACE_MAP,
    '',
    'Available permitted tools (choose EXACTLY ONE per step; tools omitted below are forbidden):',
    ...toolLines,
    '',
    'Output STRICT valid JSON only (NO markdown fences). Choose ONE of:',
    '- Tool step: { "thought": "简短中文思考（注明命中哪个业务面）", "action": "<tool_name>", "args": { ... } }',
    '- Final response: { "thought": "简短总结", "final_answer": "清晰、结构化的简体中文回复（支持 Markdown 表格与 LaTeX 公式）", "ui_blocks"?: [...] }',
    '',
    DECLARATIVE_UI_PROMPT_GUIDE,
    '',
    'Rules:',
    '- Route via the Business-Surface Map above first; never fabricate paper titles, PMIDs, sample sizes, clinical endpoints, or metrics.',
    '- When the user asks to view, filter, rank, switch theme/mode, or open content, ALWAYS call control_ui so their screen visibly updates.',
    '- When the user asks to create/modify experimental features (custom filter/rank rule, declarative view card, custom source recipe, or multi-step workflow), use manage_lab.',
    '- When the user asks to fetch/crawl images from a webpage/paper or search scientific illustrations online, call fetch_web_images (extract_from_url or search_open_media) so real images render in an interactive image_gallery.',
    '- When the user asks to draw a mind map, flowchart, chart, or SVG vector illustration, emit mindmap / diagram_flow / chart / svg_canvas inside "ui_blocks" (and optionally save to Studio via manage_lab view_widget).',
    '- Keep responses concise and mobile-friendly.',
  ].join('\n');
}

function summarizeArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .slice(0, 4)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v.slice(0, 32) : JSON.stringify(v)}`);
  return entries.join(', ');
}

function buildUiCommandFromArgs(args: Record<string, unknown>): AgentUiCommand | null {
  const action = String(args.action || '').trim();

  if (action === 'open_paper' && typeof args.paperId === 'string' && args.paperId.trim()) {
    const pid = args.paperId.trim();
    const headingId = typeof args.headingId === 'string' && args.headingId.trim() ? args.headingId.trim() : undefined;
    return {
      type: 'open_paper',
      paperId: pid,
      headingId,
      label: headingId ? `打开 ${pid} 并定位章节` : `打开条目 ${pid}`,
    };
  }

  if (action === 'open_map') {
    const paperId = typeof args.paperId === 'string' && args.paperId.trim() ? args.paperId.trim() : undefined;
    const topic = typeof args.topic === 'string' && args.topic.trim() ? args.topic.trim() : undefined;
    return {
      type: 'open_map',
      paperId,
      topic,
      label: topic ? `展开知识树：${topic}` : paperId ? `反推 ${paperId} 前置树` : '打开前置技能树',
    };
  }

  if (action === 'navigate' && typeof args.path === 'string' && args.path.startsWith('/')) {
    return { type: 'navigate', path: args.path, label: `跳转页面 ${args.path}` };
  }

  if (action === 'reader_control') {
    const payload: ReaderControlPayload = {};
    const bits: string[] = [];
    if (args.bilingualMode === 'original' || args.bilingualMode === 'bilingual' || args.bilingualMode === 'zh') {
      payload.bilingualMode = args.bilingualMode;
      bits.push(args.bilingualMode === 'zh' ? '纯中文' : args.bilingualMode === 'bilingual' ? '双语对照' : '英文原文');
    }
    if (args.fontSize === 'S' || args.fontSize === 'M' || args.fontSize === 'L') {
      payload.fontSize = args.fontSize;
      bits.push(`字号 ${args.fontSize}`);
    }
    if (args.theme === 'tactical' || args.theme === 'light' || args.theme === 'sepia' || args.theme === 'oled') {
      payload.theme = args.theme;
      const tMap: Record<ReaderTheme, string> = { tactical: '战术暗', light: '亮色', sepia: '护眼', oled: '纯黑' };
      bits.push(tMap[args.theme]);
    }
    if (typeof args.headingId === 'string' && args.headingId.trim()) {
      payload.headingId = args.headingId.trim();
      bits.push(`定位 ${payload.headingId}`);
    }
    if (bits.length === 0) return null;
    return { type: 'reader_control', payload, label: `阅读视图：${bits.join(' · ')}` };
  }

  // Default: feed_control
  const payload: FeedControlPayload = {};
  const bits: string[] = [];
  if (args.itemType && ['all', 'paper', 'repo', 'blog', 'discussion'].includes(String(args.itemType))) {
    payload.itemType = args.itemType as 'all' | IntelItemType;
    const m: Record<string, string> = { all: '全源', paper: '论文', repo: '开源', blog: '博客', discussion: '社区' };
    bits.push(m[payload.itemType]);
  }
  if (args.timeTab && ['today', 'trending', 'month', 'all'].includes(String(args.timeTab))) {
    payload.timeTab = args.timeTab as 'today' | 'trending' | 'month' | 'all';
    const m: Record<string, string> = { today: '当日', trending: '7日', month: '30日', all: '全量' };
    bits.push(m[payload.timeTab]);
  }
  if (typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date)) {
    payload.date = args.date;
    bits.push(args.date);
  }
  if (typeof args.tag === 'string' && args.tag.trim()) {
    payload.tag = args.tag.trim();
    bits.push(`#${payload.tag}`);
  }
  if (typeof args.search === 'string') {
    payload.search = args.search;
    if (args.search.trim()) bits.push(`搜“${args.search.trim()}”`);
  }
  if (typeof args.unreadOnly === 'boolean') {
    payload.unreadOnly = args.unreadOnly;
    bits.push(args.unreadOnly ? '仅未读' : '含已读');
  }
  if (
    args.rankingPreset &&
    ['balanced', 'resonance', 'academic', 'opensource'].includes(String(args.rankingPreset))
  ) {
    payload.rankingPreset = args.rankingPreset as Exclude<RankingPresetId, 'custom'>;
    const presetObj = RANKING_PRESETS.find((p) => p.id === payload.rankingPreset);
    if (presetObj) {
      payload.rankingWeights = { ...presetObj.weights };
      bits.push(presetObj.label);
    }
  }
  if (typeof args.translateTitles === 'boolean') {
    payload.translateTitles = args.translateTitles;
    bits.push(args.translateTitles ? '标题翻译开' : '标题原文');
  }
  if (typeof args.openWeightTuner === 'boolean') {
    payload.openWeightTuner = args.openWeightTuner;
    if (args.openWeightTuner) bits.push('展开调权');
  }
  if (bits.length === 0) return null;
  return { type: 'feed_control', payload, label: `首页呈现：${bits.join(' · ')}` };
}

export interface UnifiedToolDeps {
  workspaceId?: string;
  discipline?: DisciplineId;
  studioRepo?: StudioRepository;
  notesRepo?: NotesRepository;
  readingRepo?: ReadingRepository;
  labRepo?: LabRepository;
  feedHttpAdapter?: FeedHttpAdapter;
  /** Internal recursion depth guard for workflow_macro execution. */
  workflowDepth?: number;
}

export async function executeUnifiedTool(
  tool: UnifiedToolName,
  rawArgs: Record<string, unknown>,
  signal?: AbortSignal,
  deps?: UnifiedToolDeps,
): Promise<{
  observation: string;
  uiCommand?: AgentUiCommand;
  undoPatchId?: string;
  uiBlocks?: DeclarativeUiBlock[];
}> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const argCheck = validateCapabilityArgs(tool, rawArgs);
  if (!argCheck.ok) {
    return { observation: `PARAMETER_ERROR: ${argCheck.error}` };
  }
  const args = argCheck.normalizedArgs ?? rawArgs;
  const wsId = deps?.workspaceId ?? getActiveWorkspaceId();
  const studioRepo = deps?.studioRepo ?? getStudioRepositoryForWorkspace(wsId);
  const notesRepo = deps?.notesRepo ?? getNotesRepositoryForWorkspace(wsId);
  const readingRepo = deps?.readingRepo ?? getReadingRepositoryForWorkspace(wsId);
  const labRepo = deps?.labRepo ?? getLabRepositoryForWorkspace(wsId);

  switch (tool) {
    case 'search_local_intel': {
      const manifest = await fetchIndexManifest(false, wsId);
      const prefs = await getReaderPrefs();
      const weights = prefs.rankingWeights ?? DEFAULT_RANKING_WEIGHTS;
      const query = String(args.query || '').trim().toLowerCase();
      const itemType = String(args.itemType || 'all');
      const limit = Math.max(1, Math.min(12, Number(args.limit) || 6));

      const terms = query ? query.split(/\s+/).filter(Boolean) : [];
      const matches: IndexPaperSummary[] = manifest.recent_papers
        .filter((p) => {
          if (itemType !== 'all' && (p.item_type ?? 'paper') !== itemType) return false;
          if (terms.length === 0) return true;
          const hay = `${p.title_zh} ${p.title_en} ${p.one_liner_zh} ${p.tags.join(' ')} ${p.id}`.toLowerCase();
          return terms.every((t) => hay.includes(t));
        })
        .sort((a, b) => computeWeightedScore(b, weights) - computeWeightedScore(a, weights))
        .slice(0, limit);

      if (matches.length === 0) {
        return { observation: `本地库未找到匹配 "${query}" (type=${itemType}) 的条目。` };
      }
      const lines = matches.map(
        (m, i) =>
          `${i + 1}. [${m.id}] (${m.item_type ?? 'paper'}, ${m.date}, 分=${computeWeightedScore(m, weights).toFixed(1)}, 源=${(m.sources ?? ['hf']).join('+')}) ${m.title_zh} — ${m.one_liner_zh.slice(0, 80)}`,
      );
      return {
        observation: `命中 ${matches.length} 条本地情报（总库 ${manifest.recent_papers.length} 条）：\n${lines.join('\n')}`,
      };
    }

    case 'federated_deep_search': {
      const rawQuery = String(args.query || '').trim();
      if (!rawQuery) return { observation: '缺少检索关键词或研究问题。' };
      const mode = String(args.mode || 'deep') === 'fast' ? 'fast' : 'deep';
      const baseSpec = compileNaturalLanguageToSearchSpec(rawQuery);
      const spec = {
        ...baseSpec,
        oaOnly: typeof args.oaOnly === 'boolean' ? args.oaOnly : baseSpec.oaOnly,
        minCitations:
          typeof args.minCitations === 'number' && Number.isFinite(args.minCitations)
            ? Math.max(0, args.minCitations)
            : baseSpec.minCitations,
        yearFrom:
          typeof args.yearFrom === 'number' && Number.isFinite(args.yearFrom)
            ? args.yearFrom
            : baseSpec.yearFrom,
      };
      const manifest = await fetchIndexManifest(false, wsId);
      const wsSnap = await defaultWorkspaceRepository.loadWorkspaces();
      const discipline = wsSnap.workspaces.find((w) => w.id === wsId)?.discipline ?? 'ai-cs';
      const http = createDefaultFeedHttpAdapter();
      const fedRes = await executeFederatedSearch({
        spec,
        discipline,
        localPapers: manifest.recent_papers,
        http,
        includeRemote: true,
        maxPerSource: 10,
        timeoutMs: 12_000,
      });

      const remoteToCache = fedRes.hits
        .filter((h) => h.origin === 'remote' || h.origin === 'both')
        .map((h) => ({
          id: h.paper.id,
          workspaceId: wsId,
          date: h.paper.date,
          paper: h.paper,
          markdown: null,
          source: 'live_custom' as const,
          updatedAt: fedRes.executedAt,
        }));
      if (remoteToCache.length > 0) {
        await saveCachedPapers(remoteToCache);
        invalidateDataClientCache();
      }

      if (fedRes.hits.length === 0) {
        return {
          observation: `联邦搜索「${rawQuery}」（解析式: ${spec.query}）未命中结果。可放宽年份或被引门槛后重试。`,
        };
      }

      if (mode === 'fast') {
        const lines = fedRes.hits.slice(0, 8).map(
          (h, i) =>
            `${i + 1}. [${h.paper.id}] (${h.origin}, 引用=${h.paper.metrics.citations ?? 0}, ${h.paper.journal ?? h.paper.source_label ?? 'Preprint'}) ${h.paper.title_en}`,
        );
        return {
          observation: `联邦搜索命中 ${fedRes.hits.length} 篇（本地 ${fedRes.localCount} + 全网 ${fedRes.remoteCount}，检索式: ${spec.query}）：\n${lines.join('\n')}`,
        };
      }

      const synthesis = buildDeepResearchSynthesis(spec, fedRes.hits);
      const uiBlocks: DeclarativeUiBlock[] = [
        {
          type: 'metric_grid',
          items: [
            { label: '命中总数', value: String(fedRes.hits.length), tone: 'good' },
            { label: '本地已有', value: String(fedRes.localCount) },
            { label: '全网新发现', value: String(fedRes.remoteCount), tone: 'good' },
            {
              label: '可直读OA',
              value: String(synthesis.matrix.filter((r) => r.openAccess).length),
            },
          ],
        },
        {
          type: 'comparison_table',
          title: `深度调研对比矩阵 · ${spec.query || rawQuery}`,
          columns: ['#', '文献', '年份', '期刊/来源', '被引', 'OA'],
          rows: synthesis.matrix.map((r) => ({
            paperId: r.paperId,
            cells: [
              String(r.index),
              r.title.slice(0, 44),
              r.year,
              r.venue.slice(0, 18),
              String(r.citations),
              r.openAccess ? '可直读' : '题录',
            ],
          })),
        },
      ];

      return {
        observation: `${synthesis.markdownReport}\n\n\`\`\`mermaid\n${synthesis.mermaidMindmap}\n\`\`\``,
        uiBlocks,
      };
    }

    case 'citation_snowball': {
      const title = String(args.title || '').trim();
      const doi = typeof args.doi === 'string' ? args.doi.trim() : undefined;
      const limit = typeof args.limit === 'number' ? args.limit : 6;
      if (!title && !doi) return { observation: '请提供种子文献标题或 DOI。' };
      const http = createDefaultFeedHttpAdapter();
      const snowball = await fetchCitationSnowball({
        title: title || doi || '',
        doi,
        http,
        limit,
      });
      const allDiscovered = [...snowball.citedBy, ...snowball.references];
      if (allDiscovered.length > 0) {
        await saveCachedPapers(
          allDiscovered.map((paper) => ({
            id: paper.id,
            workspaceId: wsId,
            date: paper.date,
            paper,
            markdown: null,
            source: 'live_custom' as const,
            updatedAt: snowball.fetchedAt,
          })),
        );
        invalidateDataClientCache();
      }
      const citedLines = snowball.citedBy
        .slice(0, 6)
        .map((p, i) => `${i + 1}. **[${p.title_en}](#/paper/${encodeURIComponent(p.id)})** (${p.date.slice(0, 4)}, 引用 ${p.metrics.citations ?? 0})`);
      const refLines = snowball.references
        .slice(0, 6)
        .map((p, i) => `${i + 1}. **[${p.title_en}](#/paper/${encodeURIComponent(p.id)})** (${p.date.slice(0, 4)}, 引用 ${p.metrics.citations ?? 0})`);
      return {
        observation: [
          `## 引文滚雪球：${snowball.seedTitle}`,
          snowball.errors.length > 0 ? `> 提示：${snowball.errors.join('；')}` : '',
          `### 前向引用（谁引用了它 · ${snowball.citedBy.length} 篇）`,
          citedLines.length > 0 ? citedLines.join('\n') : '暂无前向引用记录',
          `### 后向参考（它引用了哪些奠基论文 · ${snowball.references.length} 篇）`,
          refLines.length > 0 ? refLines.join('\n') : '暂无后向参考记录',
        ]
          .filter(Boolean)
          .join('\n\n'),
      };
    }

    case 'read_item_anatomy': {
      const pid = String(args.paperId || getAgentViewportContext().activePaperId || '').trim();
      if (!pid) return { observation: '缺少 paperId，请先指定条目 ID。' };
      const { paper, markdown } = await fetchPaperDetail(pid, undefined, deps?.workspaceId);
      const question = String(args.question || '').trim();
      if (question) {
        const excerpt = selectRelevantContext(paper, markdown, question, 2600);
        return {
          observation: `条目 [${paper.id}]《${paper.title_zh}》与问题相关的核心节选：\n${excerpt.slice(0, 2600)}`,
        };
      }
      const anatomy = extractPaperAnatomy(paper, markdown);
      const summary = [
        `条目 [${paper.id}]《${paper.title_zh}》(${paper.title_en})`,
        `一句话：${paper.study_card.one_liner_zh}`,
        `痛点：${paper.study_card.pain_point}`,
        `核心方法：${paper.study_card.core_method.join('；')}`,
        `关键结果：${paper.study_card.key_results}`,
        anatomy.methodExcerpt ? `方法节选：${anatomy.methodExcerpt.slice(0, 900)}` : '',
        anatomy.experimentExcerpt ? `实验节选：${anatomy.experimentExcerpt.slice(0, 700)}` : '',
        anatomy.citedArxivIds.length > 0 ? `引用 arXiv：${anatomy.citedArxivIds.slice(0, 6).join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      return { observation: summary.slice(0, 3000) };
    }

    case 'read_user_profile': {
      const [bookmarks, reads, notes, trees, prefs] = await Promise.all([
        db.bookmarks.toArray(),
        db.readStates.toArray(),
        db.notes.count(),
        db.knowledgeTrees.toArray(),
        getReaderPrefs(),
      ]);
      const readCount = reads.filter((r) => r.isRead).length;
      const masteredCount = trees.reduce((s, t) => s + t.masteredNodeIds.length, 0);
      const topTags = Array.from(new Set(bookmarks.flatMap((b) => b.tags))).slice(0, 8);
      return {
        observation: JSON.stringify(
          {
            bookmarksCount: bookmarks.length,
            recentBookmarks: bookmarks.slice(0, 5).map((b) => ({ id: b.paperId, title: b.title_zh })),
            readCount,
            notesCount: notes,
            knowledgeTreesCount: trees.length,
            masteredNodesCount: masteredCount,
            preferredTags: topTags,
            theme: prefs.theme,
            bilingualMode: prefs.bilingualMode,
            rankingPreset: prefs.rankingPreset ?? 'balanced',
          },
          null,
          2,
        ),
      };
    }

    case 'search_academic': {
      const q = String(args.query || '').trim();
      if (!q) return { observation: '缺少查询词 query。' };
      const idMatch = q.match(ARXIV_ID_EXTRACT_RE);
      const hit = await verifyPaperReference({
        title: q,
        searchQuery: q,
        arxivId: idMatch?.[1] ?? null,
        signal,
      });
      if (!hit.verified) return { observation: `arXiv / Semantic Scholar 未检索到匹配 "${q}" 的论文。` };
      return {
        observation: `学术核验命中：${hit.title} (${hit.year ?? 'n/a'}) | arXiv: ${hit.arxivId ?? '无'} | 引用数: ${hit.citationCount ?? '未知'} | URL: ${hit.url ?? ''}\n摘要：${(hit.abstract ?? '').slice(0, 420)}`,
      };
    }

    case 'import_arxiv_paper': {
      const rawId = String(args.arxivId || '').trim();
      const match = rawId.match(ARXIV_ID_EXTRACT_RE);
      const cleanId = match?.[1] ?? rawId;
      if (!cleanId) return { observation: '无效的 arXiv ID。' };
      const rec = await importExternalArxivPaper({ arxivId: cleanId, signal });
      await saveCachedPapers([{ ...rec, workspaceId: deps?.workspaceId ?? getActiveWorkspaceId() }]);
      invalidateDataClientCache();
      const uiCommand: AgentUiCommand = {
        type: 'open_paper',
        paperId: rec.id,
        label: `已导入并打开 arXiv:${rec.id}`,
      };
      dispatchAgentUiCommand(uiCommand);
      return {
        observation: `成功抓取并入库 arXiv:${rec.id}《${rec.paper.title_en}》，已自动在主界面打开。`,
        uiCommand,
      };
    }

    case 'upsert_knowledge_tree': {
      const paperId =
        typeof args.paperId === 'string' && args.paperId.trim()
          ? args.paperId.trim()
          : getAgentViewportContext().activePaperId || undefined;
      const topic = typeof args.topic === 'string' && args.topic.trim() ? args.topic.trim() : undefined;
      const uiCommand: AgentUiCommand = {
        type: 'open_map',
        paperId,
        topic,
        label: topic ? `启动前置树：${topic}` : paperId ? `反推 ${paperId} 前置知识树` : '打开前置技能树',
      };
      dispatchAgentUiCommand(uiCommand);
      return {
        observation: `已派发至前置技能树视图（paperId=${paperId ?? 'none'}, topic=${topic ?? 'none'}）。`,
        uiCommand,
      };
    }

    case 'save_research_note': {
      const pid = String(args.paperId || getAgentViewportContext().activePaperId || '').trim();
      const appendText = String(args.appendText || '').trim();
      if (!pid || !appendText) {
        return { observation: '需要提供 paperId 和 appendText。' };
      }
      const { paper } = await fetchPaperDetail(pid, undefined, deps?.workspaceId);
      const existing = await db.notes.get(pid);
      const merged = existing?.content
        ? `${existing.content.trim()}\n\n---\n**[Agent 笔记]**\n${appendText}`
        : `**[Agent 笔记]**\n${appendText}`;
      await savePaperNote(paper, merged);
      return { observation: `已将研究摘要安全追加至 [${pid}] 的个人笔记中（原有笔记已保留）。` };
    }

    case 'control_ui': {
      const cmd = buildUiCommandFromArgs(args);
      if (!cmd) {
        return { observation: '未识别到有效的 UI 控制参数。' };
      }
      // Persist preference-backed controls immediately so state survives navigation
      if (cmd.type === 'reader_control') {
        const prefPatch: Partial<{
          theme: ReaderTheme;
          fontSize: ReaderFontSize;
          bilingualMode: BilingualMode;
        }> = {};
        if (cmd.payload.theme) {
          prefPatch.theme = cmd.payload.theme;
          applyTheme(cmd.payload.theme);
        }
        if (cmd.payload.fontSize) prefPatch.fontSize = cmd.payload.fontSize;
        if (cmd.payload.bilingualMode) prefPatch.bilingualMode = cmd.payload.bilingualMode;
        if (Object.keys(prefPatch).length > 0) {
          await saveReaderPrefs(prefPatch);
        }
      } else if (cmd.type === 'feed_control') {
        const prefPatch: Record<string, unknown> = {};
        if (cmd.payload.rankingPreset && cmd.payload.rankingWeights) {
          prefPatch.rankingPreset = cmd.payload.rankingPreset;
          prefPatch.rankingWeights = cmd.payload.rankingWeights;
        }
        if (typeof cmd.payload.translateTitles === 'boolean') {
          prefPatch.translateTitles = cmd.payload.translateTitles;
        }
        if (Object.keys(prefPatch).length > 0) {
          await saveReaderPrefs(prefPatch);
        }
      }
      dispatchAgentUiCommand(cmd);
      return { observation: `界面操控成功：${cmd.label}`, uiCommand: cmd };
    }

    case 'verify_pubmed': {
      const query = String(args.query || args.identifier || '').trim();
      if (!query) return { observation: '缺少 PubMed 检索词或 PMID/DOI。' };
      const adapter = createDefaultFeedHttpAdapter();
      const res = await lookupBiomedicalPaper(query, adapter, signal);
      if (!res.ok) {
        return { observation: `PubMed / Europe PMC 核验未命中：${res.message}` };
      }
      const p = res.value.paper;
      const cc = p.clinical_card;
      const lines = [
        `核验命中：[${p.id}]《${p.title_en}》`,
        `期刊/日期：${p.journal ?? '未知'} (${p.date}) · OA=${p.open_access ? '是' : '否'}`,
        p.identifiers?.pmid ? `PMID: ${p.identifiers.pmid}` : '',
        p.identifiers?.pmcid ? `PMCID: ${p.identifiers.pmcid}` : '',
        p.identifiers?.doi ? `DOI: ${p.identifiers.doi}` : '',
        cc ? `循证分级：Level ${cc.evidence_level} (${cc.study_design})${cc.sample_size ? ` · ${cc.sample_size}` : ''}` : '',
        cc?.primary_endpoint ? `主要终点：${cc.primary_endpoint}` : '',
      ].filter(Boolean);
      return { observation: lines.join('\n') };
    }

    case 'import_pmid_or_doi': {
      const identifier = String(args.identifier || args.query || '').trim();
      if (!identifier) return { observation: '缺少有效的 PMID / PMCID / DOI 编号。' };
      const adapter = createDefaultFeedHttpAdapter();
      const res = await lookupBiomedicalPaper(identifier, adapter, signal);
      if (!res.ok) {
        return { observation: `导入医学文献失败：${res.message}` };
      }
      const { paper, markdown } = res.value;
      await saveCachedPapers([
        {
          id: paper.id,
          workspaceId: wsId,
          date: paper.date,
          paper,
          markdown: markdown ?? `# ${paper.title_en}\n\n${paper.hf_ai_summary ?? ''}`,
          source: 'live_custom',
          updatedAt: Date.now(),
        },
      ]);
      invalidateDataClientCache();
      const cmd: AgentUiCommand = {
        type: 'open_paper',
        paperId: paper.id,
        label: `导入并打开 ${paper.id}`,
      };
      dispatchAgentUiCommand(cmd);
      return {
        observation: `已导入医学文献 [${paper.id}]《${paper.title_en}》${paper.identifiers?.pmcid ? `（已拉取 ${paper.identifiers.pmcid} OA 全文）` : '（开放摘要）'}，并跳转阅读页。`,
        uiCommand: cmd,
      };
    }

    case 'fetch_web_images': {
      const action = String(args.action || (args.url ? 'extract_from_url' : 'search_open_media')).toLowerCase();
      const adapter = deps?.feedHttpAdapter ?? createDefaultFeedHttpAdapter();
      const maxImages =
        typeof args.maxImages === 'number' && Number.isFinite(args.maxImages)
          ? Math.max(1, Math.min(12, Math.floor(args.maxImages)))
          : 6;

      if (action === 'extract_from_url') {
        const url = String(args.url || '').trim();
        if (!url) {
          return { observation: '缺少要抓取图片的公开 https:// 网页或论文链接。' };
        }
        const res = await fetchWebImagesFromUrl(url, adapter, { maxImages });
        if (!res.ok) {
          return { observation: `网页图片提取失败：${res.message}` };
        }
        const { sourceUrl, pageTitle, items } = res.value;
        const galleryBlock: DeclarativeUiBlock = {
          type: 'image_gallery',
          title: pageTitle ? `网页配图 · ${pageTitle.slice(0, 48)}` : '网页配图抓取结果',
          items,
        };
        const previewLines = items
          .map((it, i) => `${i + 1}. ${it.alt}${it.caption ? ` — ${it.caption.slice(0, 80)}` : ''} (${it.url})`)
          .join('\n');
        return {
          observation: `已从 ${sourceUrl} 提取 ${items.length} 张公开配图：\n${previewLines}`,
          uiBlocks: [galleryBlock],
        };
      }

      if (action === 'search_open_media') {
        const query = String(args.query || '').trim();
        if (!query) {
          return { observation: '缺少要搜索的图片关键词。' };
        }
        const res = await searchOpenWebImages(query, adapter, { maxImages });
        if (!res.ok) {
          return { observation: `公开图库检索失败：${res.message}` };
        }
        const { items } = res.value;
        const galleryBlock: DeclarativeUiBlock = {
          type: 'image_gallery',
          title: `公开图库 · ${query.slice(0, 44)}`,
          items,
        };
        const previewLines = items
          .map((it, i) => `${i + 1}. ${it.alt} [${it.sourceLabel ?? 'Wikimedia'}] (${it.url})`)
          .join('\n');
        return {
          observation: `已在 Wikimedia Commons 找到 ${items.length} 张开放许可配图：\n${previewLines}`,
          uiBlocks: [galleryBlock],
        };
      }

      return { observation: `fetch_web_images 不支持动作 ${action}` };
    }

    case 'manage_sources': {
      const res = await executeManageSourcesTool(args, {
        repo: studioRepo,
        signal,
        workspaceId: deps?.workspaceId,
      });
      const uiCommand: AgentUiCommand | undefined = res.uiActionLabel
        ? {
            type: 'studio_mutation',
            label: res.uiActionLabel,
            undoPatchId: res.undoPatchId,
          }
        : undefined;
      return { observation: res.observation, uiCommand, undoPatchId: res.undoPatchId };
    }

    case 'manage_topics': {
      const res = await executeManageTopicsTool(args, { repo: studioRepo });
      if (res.focusTopicId) {
        const uiCommand: AgentUiCommand = {
          type: 'feed_control',
          payload: { focusTopicId: res.focusTopicId, itemType: 'all', timeTab: 'all' },
          label: res.uiActionLabel ?? '切换专题视角',
        };
        dispatchAgentUiCommand(uiCommand);
        return { observation: res.observation, uiCommand };
      }
      const uiCommand: AgentUiCommand | undefined = res.uiActionLabel
        ? {
            type: 'studio_mutation',
            label: res.uiActionLabel,
            undoPatchId: res.undoPatchId,
          }
        : undefined;
      return { observation: res.observation, uiCommand, undoPatchId: res.undoPatchId };
    }

    case 'manage_notes': {
      const res = await executeManageNotesTool(args, { notesRepo, studioRepo });
      const uiCommand: AgentUiCommand | undefined = res.uiActionLabel
        ? {
            type: 'studio_mutation',
            label: res.uiActionLabel,
            undoPatchId: res.undoPatchId,
          }
        : undefined;
      return { observation: res.observation, uiCommand, undoPatchId: res.undoPatchId };
    }

    case 'manage_reading': {
      const res = await executeManageReadingTool(args, { readingRepo, notesRepo, studioRepo });
      const uiCommand: AgentUiCommand | undefined = res.uiActionLabel
        ? {
            type: 'studio_mutation',
            label: res.uiActionLabel,
            undoPatchId: res.undoPatchId,
          }
        : undefined;
      return { observation: res.observation, uiCommand, undoPatchId: res.undoPatchId };
    }

    case 'manage_workspaces': {
      const action = String(args.action || 'list').toLowerCase();
      const snap = await defaultWorkspaceRepository.loadWorkspaces();
      if (action === 'list') {
        const lines = snap.workspaces.map(
          (w) => `- [${w.id}] ${w.name} (${w.discipline})${w.id === wsId ? ' ← 当前' : ''}`,
        );
        return { observation: `当前共有 ${snap.workspaces.length} 个隔离空间：\n${lines.join('\n')}` };
      }
      if (action === 'switch') {
        const targetId = String(args.workspaceId || '').trim();
        const found = snap.workspaces.find((w) => w.id === targetId);
        if (!found) {
          return { observation: `未找到空间「${targetId}」，可用空间：${snap.workspaces.map((w) => w.id).join(', ')}` };
        }
        setActiveWorkspaceId(found.id);
        const uiCommand: AgentUiCommand = {
          type: 'navigate',
          path: '/',
          label: `已切换空间：${found.name}`,
        };
        dispatchAgentUiCommand(uiCommand);
        return { observation: `已切换至隔离空间「${found.name}」(${found.discipline})。`, uiCommand };
      }
      if (action === 'create') {
        const name = String(args.name || '').trim();
        const discipline = (String(args.discipline || 'ai-cs') as DisciplineId);
        const res = await defaultWorkspaceRepository.execute({
          type: 'create_workspace',
          input: { name, discipline },
        });
        if (!res.ok) return { observation: `创建空间失败：${res.message}` };
        return { observation: `已创建新的隔离空间「${name}」(${discipline})。` };
      }
      return { observation: `manage_workspaces 不支持动作 ${action}` };
    }

    case 'manage_catalog': {
      const action = String(args.action || 'search').toLowerCase();
      const discipline = (String(args.discipline || deps?.discipline || 'ai-cs') as DisciplineId);
      const tier = typeof args.tier === 'string' ? (args.tier as JournalTier) : undefined;
      if (action === 'search') {
        const q = String(args.query || '').trim().toLowerCase();
        const entries = getJournalCatalog(discipline).filter((e) => {
          if (tier && e.tier !== tier) return false;
          if (!q) return true;
          return `${e.name} ${e.shortName} ${e.category} ${e.tierLabel}`.toLowerCase().includes(q);
        });
        if (entries.length === 0) {
          return { observation: `未在 ${discipline} 目录中找到匹配的精选源。` };
        }
        const lines = entries
          .slice(0, 12)
          .map((e) => `- [${e.tier}] ${e.name} (${e.category}) — ${e.tierLabel}`);
        return { observation: `命中 ${entries.length} 个精选官方源（展示前 ${Math.min(12, entries.length)} 项）：\n${lines.join('\n')}` };
      }
      if (action === 'subscribe_tier') {
        const targetTier = (String(args.tier || 'Q1') as JournalTier);
        const bundle = buildJournalTierImportBundle(discipline, [targetTier]);
        if (bundle.sources.length === 0) {
          return { observation: `${discipline} 空间暂无 ${targetTier} 分级源包。` };
        }
        const res = await studioRepo.execute({
          type: 'import_bundle',
          bundle,
          mode: 'merge',
        });
        if (!res.ok) return { observation: `批量订阅失败：${res.message}` };
        const undoPatchId = registerStudioUndoPatch(res.value.undoPatch, studioRepo);
        const uiCommand: AgentUiCommand = {
          type: 'studio_mutation',
          label: `已订阅 ${targetTier} 精选源（${bundle.sources.length} 个）`,
          undoPatchId,
        };
        return {
          observation: `已为当前空间批量订阅 ${bundle.sources.length} 个 ${targetTier} 精选官方源（支持一键撤销）。`,
          uiCommand,
          undoPatchId,
        };
      }
      return { observation: `manage_catalog 不支持动作 ${action}` };
    }

    case 'manage_preferences': {
      const action = String(args.action || 'get').toLowerCase();
      const prefs = await getReaderPrefs();
      if (action === 'get') {
        return {
          observation: `当前非密钥偏好：theme=${prefs.theme}, fontSize=${prefs.fontSize}, bilingualMode=${prefs.bilingualMode}, ttsRate=${prefs.ttsRate}, translateFeedTitles=${prefs.translateFeedTitles}, rankingPreset=${prefs.rankingPreset}`,
        };
      }
      if (action === 'update') {
        const next = { ...prefs };
        if (typeof args.theme === 'string') {
          next.theme = args.theme as ReaderTheme;
          applyTheme(next.theme);
        }
        if (typeof args.fontSize === 'string') next.fontSize = args.fontSize as ReaderFontSize;
        if (typeof args.bilingualMode === 'string') next.bilingualMode = args.bilingualMode as BilingualMode;
        if (typeof args.ttsRate === 'number' && Number.isFinite(args.ttsRate)) {
          const validRates = [1, 1.25, 1.5] as const;
          const nearest = validRates.reduce((best, r) =>
            Math.abs(r - (args.ttsRate as number)) < Math.abs(best - (args.ttsRate as number)) ? r : best,
          );
          next.ttsRate = nearest;
        }
        if (typeof args.translateFeedTitles === 'boolean') next.translateFeedTitles = args.translateFeedTitles;
        if (typeof args.rankingPreset === 'string') {
          const presetObj = RANKING_PRESETS.find((p) => p.id === args.rankingPreset);
          if (presetObj) {
            next.rankingPreset = presetObj.id as RankingPresetId;
            next.rankingWeights = { ...presetObj.weights };
          }
        }
        await saveReaderPrefs(next);
        const uiCommand: AgentUiCommand = {
          type: 'reader_control',
          payload: { theme: next.theme, fontSize: next.fontSize, bilingualMode: next.bilingualMode },
          label: `已更新偏好（${next.theme} / ${next.fontSize}）`,
        };
        dispatchAgentUiCommand(uiCommand);
        return { observation: '已更新非密钥阅读与界面偏好并立即生效。', uiCommand };
      }
      return { observation: `manage_preferences 不支持动作 ${action}` };
    }

    case 'manage_lab': {
      const action = String(args.action || 'list').toLowerCase();
      if (action === 'list') {
        const snap = await labRepo.loadLab();
        const kindFilter = typeof args.kind === 'string' ? args.kind : '';
        const list = kindFilter ? snap.extensions.filter((e) => e.kind === kindFilter) : snap.extensions;
        if (list.length === 0) {
          return { observation: '当前空间暂无实验功能扩展。你可以通过自然语言让我创建一个过滤规则、对比视图、信源配方或一键工作流。' };
        }
        const lines = list.map(
          (e) =>
            `- [${e.id}] (${e.kind}, v${e.version}, ${e.enabled ? '已启用' : '已停用'}, 挂载=${e.pinnedTo}${e.circuitBreaker.trippedAt ? ', ⚠️已熔断' : ''}) ${e.name}${e.description ? ` — ${e.description}` : ''}`,
        );
        return { observation: `当前空间共有 ${list.length} 个实验功能：\n${lines.join('\n')}` };
      }

      if (action === 'preview') {
        const validated = validateLabPayload(args.payload);
        if (!validated.ok) return { observation: `预览校验失败：${validated.message}` };
        const manifest = await fetchIndexManifest(false, wsId);
        if (validated.value.kind === 'view_widget') {
          const blocks = evaluateViewWidgetBlocks(manifest.recent_papers, validated.value);
          return {
            observation: `预览成功：生成 ${blocks.length} 个声明式视图积木（未写入持久化库）。`,
            uiBlocks: blocks,
          };
        }
        return {
          observation: `预览校验通过（类型：${validated.value.kind}），确认后可调用 manage_lab:upsert 保存生效。`,
        };
      }

      if (action === 'upsert') {
        const payload = args.payload as LabExtensionPayload;
        const res = await labRepo.execute({
          type: 'upsert_extension',
          input: {
            id: typeof args.id === 'string' ? args.id : undefined,
            name: String(args.name || '').trim(),
            description: typeof args.description === 'string' ? args.description : '',
            enabled: typeof args.enabled === 'boolean' ? args.enabled : true,
            pinnedTo: (typeof args.pinnedTo === 'string' ? args.pinnedTo : 'none') as LabPinTarget,
            payload,
          },
        });
        if (!res.ok) return { observation: `保存实验功能失败：${res.message}` };
        const undoPatchId = registerLabUndoPatch(res.value.undoPatch, labRepo);
        const created = res.value.snapshot.extensions.find((e) => e.id === res.value.affectedId);
        let uiBlocks: DeclarativeUiBlock[] | undefined;
        if (created?.payload.kind === 'view_widget') {
          const manifest = await fetchIndexManifest(false, wsId);
          uiBlocks = evaluateViewWidgetBlocks(manifest.recent_papers, created.payload);
        }
        const uiCommand: AgentUiCommand = {
          type: 'studio_mutation',
          label: res.value.undoPatch.summary,
          undoPatchId,
        };
        return {
          observation: `已${res.value.undoPatch.summary}（ID: ${res.value.affectedId}，支持一键撤销与版本回滚）。`,
          uiCommand,
          undoPatchId,
          uiBlocks,
        };
      }

      if (action === 'toggle') {
        const res = await labRepo.execute({
          type: 'toggle_extension',
          id: String(args.id || ''),
          enabled: Boolean(args.enabled),
        });
        if (!res.ok) return { observation: `切换失败：${res.message}` };
        const undoPatchId = registerLabUndoPatch(res.value.undoPatch, labRepo);
        return {
          observation: res.value.undoPatch.summary,
          uiCommand: { type: 'studio_mutation', label: res.value.undoPatch.summary, undoPatchId },
          undoPatchId,
        };
      }

      if (action === 'pin') {
        const res = await labRepo.execute({
          type: 'pin_extension',
          id: String(args.id || ''),
          pinnedTo: String(args.pinnedTo || 'none') as LabPinTarget,
        });
        if (!res.ok) return { observation: `挂载失败：${res.message}` };
        const undoPatchId = registerLabUndoPatch(res.value.undoPatch, labRepo);
        return {
          observation: res.value.undoPatch.summary,
          uiCommand: { type: 'studio_mutation', label: res.value.undoPatch.summary, undoPatchId },
          undoPatchId,
        };
      }

      if (action === 'rollback') {
        const res = await labRepo.execute({
          type: 'rollback_extension',
          id: String(args.id || ''),
          targetVersion: typeof args.targetVersion === 'number' ? args.targetVersion : undefined,
        });
        if (!res.ok) return { observation: `回滚失败：${res.message}` };
        const undoPatchId = registerLabUndoPatch(res.value.undoPatch, labRepo);
        return {
          observation: res.value.undoPatch.summary,
          uiCommand: { type: 'studio_mutation', label: res.value.undoPatch.summary, undoPatchId },
          undoPatchId,
        };
      }

      if (action === 'remove') {
        const res = await labRepo.execute({
          type: 'remove_extension',
          id: String(args.id || ''),
        });
        if (!res.ok) return { observation: `删除失败：${res.message}` };
        const undoPatchId = registerLabUndoPatch(res.value.undoPatch, labRepo);
        return {
          observation: res.value.undoPatch.summary,
          uiCommand: { type: 'studio_mutation', label: res.value.undoPatch.summary, undoPatchId },
          undoPatchId,
        };
      }

      if (action === 'run_workflow') {
        if ((deps?.workflowDepth ?? 0) >= 1) {
          return { observation: '安全红线：禁止嵌套递归运行实验工作流。' };
        }
        const snap = await labRepo.loadLab();
        const ext = snap.extensions.find((e) => e.id === String(args.id || ''));
        if (!ext) return { observation: `未找到实验扩展 ${String(args.id || '')}` };
        if (ext.circuitBreaker.trippedAt) {
          return { observation: `实验扩展「${ext.name}」已触发熔断保护，请先在「工作台 → 🧪 实验」重置或回滚。` };
        }

        if (ext.payload.kind === 'source_recipe') {
          const adapter = createDefaultFeedHttpAdapter();
          const disc = deps?.discipline ?? (wsId === 'medicine' ? 'medicine' : wsId === 'github-radar' ? 'github-radar' : 'ai-cs');
          const fetched = await executeSourceRecipe(ext.payload, adapter, disc, {
            signal,
            sourceName: ext.name,
          });
          if (!fetched.ok) {
            await labRepo.execute({ type: 'record_run_result', id: ext.id, ok: false, error: fetched.message });
            return { observation: `实验信源「${ext.name}」抓取失败：${fetched.message}` };
          }
          if (fetched.value.length > 0) {
            await saveCachedPapers(
              fetched.value.map((paper) => ({
                id: paper.id,
                workspaceId: wsId,
                date: paper.date,
                paper,
                markdown: null,
                source: 'live_custom' as const,
                updatedAt: Date.now(),
              })),
            );
            invalidateDataClientCache();
          }
          await labRepo.execute({ type: 'record_run_result', id: ext.id, ok: true });
          return {
            observation: `实验信源「${ext.name}」运行成功：抓取并入库 ${fetched.value.length} 条情报。`,
            uiCommand: { type: 'studio_mutation', label: `实验信源入库 ${fetched.value.length} 条` },
          };
        }

        if (ext.payload.kind !== 'workflow_macro') {
          return { observation: `扩展「${ext.name}」类型为 ${ext.payload.kind}，不支持 run_workflow 执行。` };
        }

        const stepLogs: string[] = [];
        const collectedBlocks: DeclarativeUiBlock[] = [];
        for (const step of ext.payload.steps) {
          if (step.tool === 'manage_lab' && String(step.args.action ?? '').toLowerCase() === 'run_workflow') {
            await labRepo.execute({ type: 'record_run_result', id: ext.id, ok: false, error: '递归工作流被拦截' });
            return { observation: '安全红线：工作流步骤尝试递归调用 run_workflow，已中止。' };
          }
          try {
            const stepRes = await executeUnifiedTool(
              step.tool as UnifiedToolName,
              step.args,
              signal,
              { ...deps, workflowDepth: (deps?.workflowDepth ?? 0) + 1 },
            );
            stepLogs.push(`✓ ${step.label}: ${stepRes.observation.slice(0, 180)}`);
            if (stepRes.uiBlocks) collectedBlocks.push(...stepRes.uiBlocks);
          } catch (err) {
            const msg = err instanceof Error ? err.message : '步骤执行异常';
            await labRepo.execute({ type: 'record_run_result', id: ext.id, ok: false, error: msg });
            return { observation: `工作流「${ext.name}」在「${step.label}」失败：${msg}` };
          }
        }
        await labRepo.execute({ type: 'record_run_result', id: ext.id, ok: true });
        return {
          observation: `工作流「${ext.name}」全部 ${ext.payload.steps.length} 步执行完成：\n${stepLogs.join('\n')}`,
          uiBlocks: collectedBlocks.length > 0 ? sanitizeDeclarativeUiBlocks(collectedBlocks) : undefined,
        };
      }

      return { observation: `manage_lab 不支持动作 ${action}` };
    }
  }
}

/**
 * Deterministic offline natural-language intent parser so the floating Agent can immediately
 * manipulate the UI, search local intel, and import arXiv papers even without a BYOK LLM key.
 */
export function parseOfflineDeterministicPlan(
  userPrompt: string,
  ctx: AgentViewportContext,
): Array<{ tool: UnifiedToolName; args: Record<string, unknown>; thought: string }> {
  const text = userPrompt.trim();
  const lower = text.toLowerCase();
  const plan: Array<{ tool: UnifiedToolName; args: Record<string, unknown>; thought: string }> = [];

  // 0. Web image crawling (URL figure extraction or Wikimedia open media search)
  const webImgUrlMatch = text.match(/https:\/\/[^\s"'<>]+/i);
  if (webImgUrlMatch && /(抓图|爬图|图片|配图|插图|figure|image)/i.test(text)) {
    plan.push({
      tool: 'fetch_web_images',
      args: { action: 'extract_from_url', url: webImgUrlMatch[0], maxImages: 6 },
      thought: `联网抓取 ${webImgUrlMatch[0]} 中的公开配图`,
    });
    return plan;
  }
  const searchImgMatch = text.match(
    /(?:搜(?:索)?图(?:片)?|找(?:一下)?(?:配图|插图|示意图|图片)|爬(?:取)?(?:关于)?(?:的)?图片)[：:\s]+([^\n]{2,80})/i,
  );
  if (searchImgMatch && searchImgMatch[1]) {
    const q = searchImgMatch[1].replace(/(?:图片|配图|插图|示意图)$/g, '').trim();
    if (q) {
      plan.push({
        tool: 'fetch_web_images',
        args: { action: 'search_open_media', query: q, maxImages: 6 },
        thought: `从 Wikimedia Commons 开放图库搜索「${q}」相关配图`,
      });
      return plan;
    }
  }

  // 0.5 Deep Research / Federated Search / Citation Snowball (works offline & online without BYOK!)
  const deepResearchMatch = text.match(
    /(?:深度调研|文献调研|全面调研|全网搜索|联邦搜索|deep\s*research|deep\s*search)[：:\s]*(.{2,160})/i,
  );
  if (deepResearchMatch?.[1]) {
    const q = deepResearchMatch[1].trim();
    plan.push({
      tool: 'federated_deep_search',
      args: { query: q, mode: 'deep' },
      thought: `启动联邦多源深度调研「${q}」并生成对比矩阵与引文综述`,
    });
    return plan;
  }
  const snowballMatch = text.match(
    /(?:引文滚雪球|滚雪球|展开引文|谁引用了|参考文献追踪|citation\s*snowball)[：:\s]*(.{2,140})/i,
  );
  if (snowballMatch?.[1]) {
    const target = snowballMatch[1].trim();
    plan.push({
      tool: 'citation_snowball',
      args: { title: target, limit: 6 },
      thought: `基于 OpenAlex 引文图谱为「${target}」展开前向引用与后向参考文献`,
    });
    return plan;
  }

  // 1. Direct arXiv ID import & open
  const arxivMatch = text.match(ARXIV_ID_EXTRACT_RE);
  if (arxivMatch && arxivMatch[1] && /(导入|打开|抓|看|import|open|arxiv)/i.test(text)) {
    plan.push({
      tool: 'import_arxiv_paper',
      args: { arxivId: arxivMatch[1] },
      thought: `识别到 arXiv 编号 ${arxivMatch[1]}，直接抓取并打开`,
    });
    return plan;
  }

  // 1.1 Direct PMID / PMCID / DOI biomedical verify or import
  const pmidOrPmcMatch = text.match(/\b(PMID[:\s-]?\d{6,9}|PMC\d{4,}|10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/i);
  if (pmidOrPmcMatch?.[1]) {
    const token = pmidOrPmcMatch[1];
    if (/(导入|打开|精读|下载|import|open)/i.test(text)) {
      plan.push({
        tool: 'import_pmid_or_doi',
        args: { identifier: token },
        thought: `识别到医学文献编号 ${token}，从 Europe PMC / PubMed 导入开放全文`,
      });
      return plan;
    }
    plan.push({
      tool: 'verify_pubmed',
      args: { query: token },
      thought: `在 PubMed / Europe PMC 核验 ${token} 元数据与循证等级`,
    });
    return plan;
  }

  // 1.4 Phase 3 Reading Telemetry & Weekly Research Digest (offline deterministic routing)
  if (/(本周研究简报|每周简报|阅读周报|研究周报|本周简报|weekly\s*digest)/i.test(text)) {
    plan.push({
      tool: 'manage_reading',
      args: { action: 'weekly_digest' },
      thought: '聚合最近 7 天完读论文、精读耗时与结构化笔记，生成本周研究简报',
    });
    return plan;
  }

  if (/(加入稍后读|放到稍后读|稍后读这篇|标记已完读|标为已完读|标记完读|归档这篇)/i.test(text)) {
    const pid = arxivMatch?.[1] ?? ctx.activePaperId ?? '';
    if (pid) {
      const status = /(已完读|完读)/.test(text)
        ? 'done'
        : /(归档)/.test(text)
          ? 'archived'
          : 'later';
      plan.push({
        tool: 'manage_reading',
        args: {
          action: 'set_status',
          paperId: pid,
          status,
          title: ctx.activePaperTitle ?? undefined,
        },
        thought: `更新条目 ${pid} 阅读队列状态为 ${status}`,
      });
      return plan;
    }
  }

  if (/(阅读轨迹|打开阅读|稍后读队列|稍后读列表)/i.test(text) && /(打开|看|进入|跳转|管理)/.test(text)) {
    plan.push({
      tool: 'control_ui',
      args: { action: 'navigate', path: '/library?tab=reading' },
      thought: '导航至知识库阅读轨迹与热力图面板',
    });
    return plan;
  }

  if (/(阅读记录|阅读统计|阅读时长|阅读热力图|连续学习|稍后读有多少)/i.test(text)) {
    plan.push({
      tool: 'manage_reading',
      args: { action: 'stats' },
      thought: '统计最近 30 天阅读时长、连续天数与主题时间分布',
    });
    return plan;
  }

  // 1.5 Research Studio & Experimental Lab (offline deterministic routing)
  if (/(打开实验|实验实验室|实验面板|管理实验|实验功能列表|查看实验)/i.test(text)) {
    if (/(列表|查看|有哪些)/.test(text)) {
      plan.push({
        tool: 'manage_lab',
        args: { action: 'list' },
        thought: '列出当前空间已创建的实验功能扩展',
      });
    } else {
      plan.push({
        tool: 'control_ui',
        args: { action: 'navigate', path: '/studio?tab=lab' },
        thought: '打开「工作台 → 🧪 实验」面板',
      });
    }
    return plan;
  }

  if (/(对比|比较).*(论文|条目|项目|当前|今天|Top)/i.test(text)) {
    plan.push({
      tool: 'manage_lab',
      args: {
        action: 'preview',
        payload: {
          kind: 'view_widget',
          mode: 'live_query',
          liveQuery: {
            match: 'all',
            conditions: [],
            sortBy: 'score',
            limit: 6,
            layout: 'comparison_table',
            title: '当前空间高分情报对比表',
          },
        },
      },
      thought: '生成当前空间 Top 6 情报的结构化声明式对比表预览',
    });
    return plan;
  }

  if (/(研究工作台|打开工作台|管理信息源|管理源|管理主题|管理订阅|笔记中心|打开笔记|阅读轨迹|studio)/i.test(text)) {
    if (/(阅读轨迹)/i.test(text)) {
      plan.push({
        tool: 'control_ui',
        args: { action: 'navigate', path: '/library?tab=reading' },
        thought: '导航至知识库（阅读轨迹）',
      });
      return plan;
    }
    if (/(笔记)/i.test(text)) {
      plan.push({
        tool: 'control_ui',
        args: { action: 'navigate', path: '/library?tab=notes' },
        thought: '导航至知识库（笔记中心）',
      });
      return plan;
    }
    if (/(信息源|管理源|订阅|主题|画像|屏蔽)/i.test(text)) {
      const tab = /(主题|画像|屏蔽)/i.test(text) ? 'topics' : 'sources';
      plan.push({
        tool: 'control_ui',
        args: { action: 'navigate', path: `/space?tab=${tab}` },
        thought: `导航至当前空间信息流配方（${tab === 'topics' ? '主题与屏蔽' : '信息源'}）`,
      });
      return plan;
    }
    const studioTab = /(审计)/i.test(text) ? 'audit' : /(权限)/i.test(text) ? 'permissions' : 'lab';
    plan.push({
      tool: 'control_ui',
      args: { action: 'navigate', path: `/studio?tab=${studioTab}` },
      thought: `导航至 Agent 工作台（${studioTab === 'audit' ? '执行审计' : studioTab === 'permissions' ? '权限策略' : '实验产出'}）`,
    });
    return plan;
  }

  const addNoteMatch = text.match(/(?:记一条|写一条|新建|记录)\s*(?:主题)?笔记[：:\s]+([\s\S]{2,300})/);
  if (addNoteMatch && addNoteMatch[1]) {
    const content = addNoteMatch[1].trim();
    plan.push({
      tool: 'manage_notes',
      args: ctx.activePaperId && !/主题笔记/.test(text)
        ? { action: 'add_paper_note', paperId: ctx.activePaperId, bodyMarkdown: content }
        : { action: 'add_topic_note', bodyMarkdown: content },
      thought: '将你的观点写入结构化笔记库并自动解析 #标签 与 [[引用]]',
    });
    return plan;
  }

  if (/(汇总|总结|复盘).*(笔记|摘录)/i.test(text)) {
    const topicHint = text.match(/(?:关于|下|的)\s*([A-Za-z0-9\u4e00-\u9fff._\- ]{2,24}?)\s*(?:的?(?:笔记|摘录|专题))/)?.[1]?.trim() ?? '';
    plan.push({
      tool: 'manage_notes',
      args: { action: 'summarize_topic_notes', topic: topicHint },
      thought: `汇总${topicHint ? `「${topicHint}」相关` : '全部'}结构化笔记与摘录`,
    });
    return plan;
  }

  const searchNotesMatch = text.match(/(?:查(?:一下)?|搜(?:索)?|找(?:一下)?)\s*(?:我?(?:记过|写的)?(?:关于)?\s*([A-Za-z0-9\u4e00-\u9fff._\- ]{2,24}?)\s*(?:的)?笔记|笔记[：:\s]+([A-Za-z0-9\u4e00-\u9fff._\- ]{2,24}))/);
  if (searchNotesMatch) {
    const q = (searchNotesMatch[1] || searchNotesMatch[2] || '').trim();
    plan.push({
      tool: 'manage_notes',
      args: { action: 'search', query: q },
      thought: `在本地笔记库中检索「${q}」`,
    });
    return plan;
  }

  const rssUrlMatch = text.match(/https:\/\/[^\s"'<>]+/i);
  if (rssUrlMatch && /(订阅|添加|新增|加个|rss|atom|源)/i.test(text)) {
    plan.push({
      tool: 'manage_sources',
      args: { action: 'add_rss', url: rssUrlMatch[0] },
      thought: `将 ${rssUrlMatch[0]} 添加为自定义 RSS 订阅源`,
    });
    return plan;
  }

  const toggleSrcMatch = text.match(
    /(关闭|停用|禁用|取消|开启|启用|打开)\s*(hacker\s*news|\bhn\b|github|arxiv|hugging\s*face|\bhf\b|openai|deepmind|simonw|hf\s*blog)(?:来源|信息源|源)?/i,
  );
  if (toggleSrcMatch) {
    const enable = /(开启|启用|打开)/.test(toggleSrcMatch[1]);
    plan.push({
      tool: 'manage_sources',
      args: { action: 'toggle', query: toggleSrcMatch[2].trim(), enabled: enable },
      thought: `${enable ? '启用' : '关闭'}信息源「${toggleSrcMatch[2].trim()}」`,
    });
    return plan;
  }

  const muteMatch = text.match(
    /(?:屏蔽|过滤(?:掉)?|拉黑|不想看|降噪)\s*(?:掉|含|包含)?\s*[「“"']?([A-Za-z0-9\u4e00-\u9fff._\- ]{2,28})[」”"']?/,
  );
  if (muteMatch && muteMatch[1]) {
    const kw = muteMatch[1].replace(/(?:的?(?:条目|内容|论文|项目|新闻|噪音).*$)/, '').trim();
    if (kw.length >= 2) {
      const behavior = /(沉底|降权)/.test(text) ? 'demote' : 'hide';
      plan.push({
        tool: 'manage_topics',
        args: { action: 'add_mute', label: kw, keywords: [kw], behavior },
        thought: `添加屏蔽规则「${kw}」（${behavior === 'hide' ? '默认隐藏' : '降权沉底'}）`,
      });
      return plan;
    }
  }

  const boostMatch =
    text.match(
      /(?:把|将)\s*[「“"']?([A-Za-z0-9\u4e00-\u9fff._\- ]{2,28})[」”"']?\s*(?:加入|加到|设为|添加(?:到|为)?)\s*(?:关注主题|关注|兴趣主题|高优主题|主题)/,
    ) ||
    text.match(
      /(?:关注主题|新增主题|添加主题|多关注|拉高主题)\s*[「“"']?([A-Za-z0-9\u4e00-\u9fff._\- ]{2,28})[」”"']?/,
    );
  if (boostMatch && boostMatch[1]) {
    const topicLabel = boostMatch[1].replace(/(?:权重.*$)/, '').trim();
    const weightMatch = text.match(/([0-5](?:\.[0-9])?)\s*(?:倍|x|×|分)/i);
    const weight = weightMatch ? Number(weightMatch[1]) : /(拉高|最高|重点|强)/.test(text) ? 4.5 : 3.6;
    if (topicLabel.length >= 2) {
      plan.push({
        tool: 'manage_topics',
        args: { action: 'upsert_boost', label: topicLabel, keywords: [topicLabel], weight },
        thought: `将「${topicLabel}」加入关注主题并设权重 ×${weight}`,
      });
      return plan;
    }
  }

  // 2. Reader / Theme / Bilingual visual controls
  const readerArgs: Record<string, unknown> = { action: 'reader_control' };
  let hasReaderCtrl = false;
  if (/(护眼|羊皮纸|sepia)/i.test(text)) {
    readerArgs.theme = 'sepia';
    hasReaderCtrl = true;
  } else if (/(战术暗|暗黑|深色|tactical)/i.test(text)) {
    readerArgs.theme = 'tactical';
    hasReaderCtrl = true;
  } else if (/(纯黑|oled)/i.test(text)) {
    readerArgs.theme = 'oled';
    hasReaderCtrl = true;
  } else if (/(亮色|浅色|白天|light)/i.test(text)) {
    readerArgs.theme = 'light';
    hasReaderCtrl = true;
  }
  if (/(纯中文|仅中文|只看中文)/i.test(text)) {
    readerArgs.bilingualMode = 'zh';
    hasReaderCtrl = true;
  } else if (/(双语|中英对照)/i.test(text)) {
    readerArgs.bilingualMode = 'bilingual';
    hasReaderCtrl = true;
  } else if (/(切回原文|纯英文|仅原文)/i.test(text)) {
    readerArgs.bilingualMode = 'original';
    hasReaderCtrl = true;
  }
  if (/(大字|字号调大|放大字)/i.test(text)) {
    readerArgs.fontSize = 'L';
    hasReaderCtrl = true;
  } else if (/(小字|字号调小)/i.test(text)) {
    readerArgs.fontSize = 'S';
    hasReaderCtrl = true;
  } else if (/(中字号|默认字号)/i.test(text)) {
    readerArgs.fontSize = 'M';
    hasReaderCtrl = true;
  }
  if (hasReaderCtrl) {
    plan.push({ tool: 'control_ui', args: readerArgs, thought: '按你的要求调整界面主题与阅读排版' });
  }

  // 3. Feed Channel / Time / Weight / Search controls
  const feedArgs: Record<string, unknown> = { action: 'feed_control' };
  let hasFeedCtrl = false;
  if (/(开源|仓库|github|repo)/i.test(text)) {
    feedArgs.itemType = 'repo';
    hasFeedCtrl = true;
  } else if (/(博客|官方文章|blog|rss)/i.test(text)) {
    feedArgs.itemType = 'blog';
    hasFeedCtrl = true;
  } else if (/(社区|hacker\s*news|\bhn\b|讨论)/i.test(text)) {
    feedArgs.itemType = 'discussion';
    hasFeedCtrl = true;
  } else if (/(全源|全部频道|所有来源|混合)/i.test(text)) {
    feedArgs.itemType = 'all';
    hasFeedCtrl = true;
  } else if (/(切论文|看论文|论文频道|(?:搜|找|查|看|筛选)[^。！？\n]{0,16}论文)/i.test(text)) {
    feedArgs.itemType = 'paper';
    hasFeedCtrl = true;
  }

  if (/(30\s*[天日]|近一月|一个月|月榜)/i.test(text)) {
    feedArgs.timeTab = 'month';
    hasFeedCtrl = true;
  } else if (/(7\s*[天日]|一周|周榜)/i.test(text)) {
    feedArgs.timeTab = 'trending';
    hasFeedCtrl = true;
  } else if (/(全量|所有日期|全部历史)/i.test(text)) {
    feedArgs.timeTab = 'all';
    hasFeedCtrl = true;
  } else if (/(当日|今天|今日)/i.test(text) && /(切|看|只看|回)/i.test(text)) {
    feedArgs.timeTab = 'today';
    hasFeedCtrl = true;
  }

  if (/(跨源|爆款|共振)/i.test(text)) {
    feedArgs.rankingPreset = 'resonance';
    hasFeedCtrl = true;
  } else if (/(硬核|学术权重|按学术)/i.test(text)) {
    feedArgs.rankingPreset = 'academic';
    hasFeedCtrl = true;
  } else if (/(开源工程|工程权重)/i.test(text)) {
    feedArgs.rankingPreset = 'opensource';
    hasFeedCtrl = true;
  } else if (/(均衡|恢复默认权重)/i.test(text)) {
    feedArgs.rankingPreset = 'balanced';
    hasFeedCtrl = true;
  }

  if (/(仅未读|只看未读)/i.test(text)) {
    feedArgs.unreadOnly = true;
    hasFeedCtrl = true;
  }
  if (/(调权|打开权重|权重面板)/i.test(text)) {
    feedArgs.openWeightTuner = true;
    hasFeedCtrl = true;
  }

  // Search keyword extraction
  const searchMatch = text.match(/(?:搜(?:索)?|查(?:找)?|找(?:一下)?|筛选|关于)\s*[「“"']?([A-Za-z0-9\u4e00-\u9fff._\- ]{2,28})[」”"']?/);
  const extractedQuery = searchMatch?.[1]
    ?.replace(/(?:的?(?:论文|开源|博客|文章|项目|内容|情报).*$)/, '')
    .trim();
  if (extractedQuery && extractedQuery.length >= 2) {
    feedArgs.search = extractedQuery;
    hasFeedCtrl = true;
    plan.push({
      tool: 'search_local_intel',
      args: { query: extractedQuery, itemType: feedArgs.itemType ?? 'all', limit: 6 },
      thought: `在本地多源库中检索“${extractedQuery}”`,
    });
  }

  if (hasFeedCtrl) {
    plan.push({ tool: 'control_ui', args: feedArgs, thought: '实时更新首页频道、时间尺度与算法排序' });
  }

  // 4. Prerequisite knowledge tree
  if (/(前置树|知识树|技能树|前置知识|学习路径)/i.test(text)) {
    plan.push({
      tool: 'upsert_knowledge_tree',
      args: ctx.activePaperId ? { paperId: ctx.activePaperId } : { topic: extractedQuery || text },
      thought: '打开前置技能树视图并构建依赖图谱',
    });
  }

  // 5. User profile / stats
  if (/(收藏|我的档案|学习进度|已读多少|我的笔记)/i.test(text)) {
    plan.push({ tool: 'read_user_profile', args: {}, thought: '读取你的本地阅读档案与收藏记录' });
  }

  // 6. Current paper quick anatomy when on ReaderPage and no other plan matched
  if (plan.length === 0 && ctx.activePaperId) {
    plan.push({
      tool: 'read_item_anatomy',
      args: { paperId: ctx.activePaperId, question: text },
      thought: `读取当前正在阅读的条目 ${ctx.activePaperId} 相关章节`,
    });
  } else if (plan.length === 0 && lower.length >= 2) {
    plan.push({
      tool: 'search_local_intel',
      args: { query: text.slice(0, 32), itemType: 'all', limit: 5 },
      thought: '在本地多源情报库检索最相关条目',
    });
  }

  return plan;
}

export async function runUnifiedAgentTurn(params: {
  userPrompt: string;
  history: AgentHistoryEntry[];
  byokOverride?: ByokSettings;
  workspaceId?: string;
  workspaceName?: string;
  discipline?: DisciplineId;
  permissionPolicy?: AgentPermissionPolicy;
  onRequestApproval?: (req: AgentApprovalRequest) => Promise<AgentApprovalResolution>;
  auditRepo?: AgentAuditRepository;
  studioRepo?: StudioRepository;
  notesRepo?: NotesRepository;
  readingRepo?: ReadingRepository;
  labRepo?: LabRepository;
  signal?: AbortSignal;
  onStep?: (steps: AgentTraceStep[]) => void;
}): Promise<UnifiedAgentTurnResult> {
  const { userPrompt, history, signal, onStep, onRequestApproval } = params;
  const byok = params.byokOverride ?? (await getByokSettings());
  const ctx = getAgentViewportContext();
  const wsId = params.workspaceId ?? getActiveWorkspaceId();
  let wsName = params.workspaceName ?? (wsId === 'medicine' ? '医学循证科研' : 'AI / CS 科研情报');
  let discipline: DisciplineId = params.discipline ?? (wsId === 'medicine' ? 'medicine' : 'ai-cs');
  let effectivePolicy: AgentPermissionPolicy;

  if (params.permissionPolicy) {
    effectivePolicy = JSON.parse(JSON.stringify(params.permissionPolicy)) as AgentPermissionPolicy;
  } else {
    try {
      const wsSnap = await defaultWorkspaceRepository.loadWorkspaces();
      const wsRec = wsSnap.workspaces.find((w) => w.id === wsId);
      if (wsRec) {
        wsName = wsRec.name;
        discipline = wsRec.discipline;
        effectivePolicy = JSON.parse(JSON.stringify(wsRec.permissionPolicy)) as AgentPermissionPolicy;
      } else {
        effectivePolicy = createDefaultPermissionPolicy();
      }
    } catch {
      effectivePolicy = createDefaultPermissionPolicy();
    }
  }

  const auditRepo: AgentAuditRepository = params.auditRepo ?? defaultAgentAuditRepository;
  const toolDeps: UnifiedToolDeps = {
    workspaceId: wsId,
    discipline,
    studioRepo: params.studioRepo,
    notesRepo: params.notesRepo,
    readingRepo: params.readingRepo,
    labRepo: params.labRepo,
  };

  const steps: AgentTraceStep[] = [];
  const uiActions: AgentUiCommand[] = [];
  const collectedUiBlocks: DeclarativeUiBlock[] = [];
  const emit = () => onStep?.([...steps]);

  const executeGuardedTool = async (
    tool: UnifiedToolName,
    rawArgs: Record<string, unknown>,
  ): Promise<{
    observation: string;
    uiCommand?: AgentUiCommand;
    uiBlocks?: DeclarativeUiBlock[];
    denied?: boolean;
  }> => {
    const args = normalizeCapabilityArgs(tool, rawArgs);
    const targetWorkspaceId =
      typeof args.targetWorkspaceId === 'string' && args.targetWorkspaceId.trim()
        ? args.targetWorkspaceId.trim()
        : undefined;

    const evalRes = evaluateAgentToolPermission(effectivePolicy, {
      tool,
      args,
      activeWorkspaceId: wsId,
      targetWorkspaceId,
    });
    const argsSummary = summarizeArgs(args) || evalRes.summary;

    const safeAppendAudit = async (
      decision: 'allowed' | 'approved_once' | 'approved_trusted' | 'denied',
      undoPatchId?: string | null,
    ) => {
      try {
        await auditRepo.append({
          workspaceId: wsId,
          tool,
          action: evalRes.action,
          tier: evalRes.tier,
          decision,
          argsSummary,
          undoPatchId: undoPatchId ?? null,
        });
      } catch {
        // never fail tool result solely due to audit write in headless environments
      }
    };

    if (evalRes.decision === 'deny') {
      await safeAppendAudit('denied');
      return {
        denied: true,
        observation: `PERMISSION_DENIED: ${evalRes.reason}`,
      };
    }

    let auditDecision: 'allowed' | 'approved_once' | 'approved_trusted' = 'allowed';
    if (evalRes.decision === 'ask') {
      if (!onRequestApproval) {
        await safeAppendAudit('denied');
        return {
          denied: true,
          observation: `PERMISSION_DENIED: ${evalRes.reason}（当前无交互确认通道，已默认拒绝）`,
        };
      }
      const resolution = await onRequestApproval({
        requestId: `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        workspaceId: wsId,
        workspaceName: wsName,
        tool,
        action: evalRes.action,
        tier: evalRes.tier,
        summary: evalRes.summary,
        reason: evalRes.reason,
      });
      if (resolution === 'deny') {
        await safeAppendAudit('denied');
        return {
          denied: true,
          observation: `PERMISSION_DENIED: 你已拒绝执行 ${evalRes.summary}，未修改任何数据。`,
        };
      }
      if (resolution === 'trust_workspace') {
        auditDecision = 'approved_trusted';
        const scopedKey = `${tool}:${evalRes.action}`;
        effectivePolicy = {
          ...effectivePolicy,
          toolOverrides: {
            ...effectivePolicy.toolOverrides,
            [scopedKey]: 'allow',
          },
        };
        try {
          await defaultWorkspaceRepository.execute({
            type: 'update_permissions',
            workspaceId: wsId,
            policy: effectivePolicy,
          });
        } catch {
          // ignore if running in memory-only test harness
        }
      } else {
        auditDecision = 'approved_once';
      }
    }

    const res = await executeUnifiedTool(tool, args, signal, toolDeps);
    await safeAppendAudit(auditDecision, res.undoPatchId ?? res.uiCommand?.undoPatchId ?? null);
    return { observation: res.observation, uiCommand: res.uiCommand, uiBlocks: res.uiBlocks };
  };

  // Offline / LITE deterministic path when neither BYOK key nor local Magpie gateway is configured
  if (!hasLlmConfigured(byok)) {
    const plan = parseOfflineDeterministicPlan(userPrompt, ctx);
    const observations: string[] = [];

    for (let idx = 0; idx < plan.length; idx += 1) {
      const item = plan[idx];
      const trace: AgentTraceStep = {
        id: `s-${Date.now()}-${idx}`,
        step: idx + 1,
        thought: item.thought,
        tool: item.tool,
        argsSummary: summarizeArgs(item.args),
        status: 'running',
      };
      steps.push(trace);
      emit();

      try {
        const res = await executeGuardedTool(item.tool, item.args);
        trace.status = res.denied ? 'error' : 'done';
        trace.observation = res.observation;
        if (res.uiCommand) {
          trace.uiActionLabel = res.uiCommand.label;
          uiActions.push(res.uiCommand);
        }
        if (res.uiBlocks && res.uiBlocks.length > 0) {
          collectedUiBlocks.push(...res.uiBlocks);
        }
        observations.push(res.observation);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        trace.status = 'error';
        trace.observation = err instanceof Error ? err.message : '工具执行失败';
        observations.push(`执行失败：${trace.observation}`);
      }
      emit();
    }

    const isEn = getCurrentLanguage() === 'en';
    const answer = [
      observations.join('\n\n'),
      '',
      isEn
        ? '> Running in **Agent LITE (Offline Direct Mode)** under your workspace permission policy; configure an OpenAI-compatible API key in Settings to unlock multi-step reasoning.'
        : '> 当前运行在 **Agent LITE（离线直控模式）**，已按当前空间权限策略执行；前往「设置页」填入任意 OpenAI 兼容模型 Key 后可解锁多轮深度推理。',
    ].join('\n');

    return {
      answer,
      steps,
      uiActions,
      uiBlocks: collectedUiBlocks.length > 0 ? sanitizeDeclarativeUiBlocks(collectedUiBlocks) : undefined,
      mode: 'lite_offline',
    };
  }

  // Full ReAct BYOK Loop (max 6 steps) with physically pruned permitted tools
  const validTools = buildPermittedToolSet(ALL_UNIFIED_TOOLS, effectivePolicy);
  const langSuffix =
    getCurrentLanguage() === 'en'
      ? '\n\nUI LANGUAGE: The user has switched ScholarPulse to English mode. Respond in clear, idiomatic English unless the user writes in another language.'
      : '';
  const systemPrompt = `${buildReactSystemPrompt(validTools, discipline)}${langSuffix}`;
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: systemPrompt },
    ...history.slice(-6).map((h) => ({ role: h.role, content: h.content })),
    {
      role: 'user',
      content: JSON.stringify({
        workspace_id: wsId,
        discipline,
        viewport_context: ctx,
        user_request: userPrompt,
      }),
    },
  ];

  let jsonFormatRetries = 0;
  let invalidToolRetries = 0;

  const ENVELOPE_META_KEYS = new Set([
    'thought',
    'reasoning',
    'action',
    'tool',
    'tool_name',
    'name',
    'args',
    'arguments',
    'parameters',
    'input',
    'final_answer',
    'finalAnswer',
    'answer',
    'response',
    'ui_blocks',
    'uiBlocks',
  ]);

  const extractToolArgsFromParsed = (obj: Record<string, unknown>): Record<string, unknown> => {
    const rawCandidate = obj.args ?? obj.arguments ?? obj.parameters ?? obj.input;
    if (rawCandidate && typeof rawCandidate === 'object' && !Array.isArray(rawCandidate)) {
      return rawCandidate as Record<string, unknown>;
    }
    if (typeof rawCandidate === 'string' && rawCandidate.trim().startsWith('{')) {
      try {
        const parsedStr = JSON.parse(rawCandidate);
        if (parsedStr && typeof parsedStr === 'object' && !Array.isArray(parsedStr)) {
          return parsedStr as Record<string, unknown>;
        }
      } catch {
        // fall through to top-level scan
      }
    }
    const flattened: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (!ENVELOPE_META_KEYS.has(k) && v !== undefined) {
        flattened[k] = v;
      }
    }
    return flattened;
  };

  for (let stepNum = 1; stepNum <= MAX_AGENT_STEPS; stepNum += 1) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    let parsed: Record<string, unknown>;
    try {
      const resObj = await completeJsonWithFallback<unknown>({
        config: byok,
        messages,
        temperature: 0.2,
        signal,
      });
      if (!resObj || typeof resObj !== 'object' || Array.isArray(resObj)) {
        throw new LlmJsonParseError('模型返回非 JSON 对象', JSON.stringify(resObj), JSON.stringify(resObj));
      }
      parsed = resObj as Record<string, unknown>;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      if (err instanceof LlmJsonParseError) {
        const cleanedProse = splitInlineThinkBlocks(err.rawText).content.trim();
        // If model answered directly in clean Markdown prose instead of JSON envelope, return it gracefully
        if (cleanedProse && !cleanedProse.startsWith('{') && !cleanedProse.startsWith('```json')) {
          const finalBlocks = sanitizeDeclarativeUiBlocks(collectedUiBlocks);
          return {
            answer: cleanedProse,
            steps,
            uiActions,
            uiBlocks: finalBlocks.length > 0 ? finalBlocks : undefined,
            mode: 'react_byok',
          };
        }
        if (jsonFormatRetries < 1 && stepNum < MAX_AGENT_STEPS) {
          jsonFormatRetries += 1;
          messages.push({ role: 'assistant', content: err.rawText.slice(0, 600) });
          messages.push({
            role: 'user',
            content:
              'FORMAT_ERROR: Your previous output was not valid JSON. Reply with ONE valid compact JSON object ONLY: either {"thought":"...","action":"<tool_name>","args":{...}} or {"thought":"...","final_answer":"..."}. Escape all backslashes (e.g. \\\\alpha) inside JSON strings.',
          });
          continue;
        }
      }
      throw err;
    }

    const thought = String(parsed.thought ?? parsed.reasoning ?? '思考下一步操作').trim();
    const rawFinalAnswer = parsed.final_answer ?? parsed.finalAnswer ?? parsed.answer ?? parsed.response;
    const rawAction = String(parsed.action ?? parsed.tool ?? parsed.tool_name ?? parsed.name ?? '').trim();
    const rawUiBlocks = parsed.ui_blocks ?? parsed.uiBlocks;

    const isExplicitFinal =
      (typeof rawFinalAnswer === 'string' && rawFinalAnswer.trim().length > 0) &&
      (!rawAction || ['final_answer', 'finish', 'done', 'reply', 'answer'].includes(rawAction.toLowerCase()));

    if (isExplicitFinal && typeof rawFinalAnswer === 'string') {
      const finalBlocks = sanitizeDeclarativeUiBlocks([
        ...collectedUiBlocks,
        ...(Array.isArray(rawUiBlocks) ? rawUiBlocks : []),
      ]);
      return {
        answer: rawFinalAnswer.trim(),
        steps,
        uiActions,
        uiBlocks: finalBlocks.length > 0 ? finalBlocks : undefined,
        mode: 'react_byok',
      };
    }

    const rawToolArgs = extractToolArgsFromParsed(parsed);
    const resolved = resolveModelToolInvocation(rawAction, rawToolArgs, validTools);
    if (!resolved.ok) {
      if (resolved.reason === 'empty' && thought && steps.length > 0) {
        const finalBlocks = sanitizeDeclarativeUiBlocks(collectedUiBlocks);
        return {
          answer: thought,
          steps,
          uiActions,
          uiBlocks: finalBlocks.length > 0 ? finalBlocks : undefined,
          mode: 'react_byok',
        };
      }
      if (invalidToolRetries < 2 && stepNum < MAX_AGENT_STEPS) {
        invalidToolRetries += 1;
        const allowedList = Array.from(validTools).join(', ');
        const reasonText =
          resolved.reason === 'not_permitted'
            ? `Tool "${rawAction}" is disabled by current workspace permissions.`
            : `Unknown tool "${rawAction || '(empty)'}".`;
        messages.push({
          role: 'assistant',
          content: JSON.stringify({ thought, action: rawAction, args: rawToolArgs }),
        });
        messages.push({
          role: 'user',
          content: `TOOL_OBSERVATION (error): ${reasonText} Permitted tools: ${allowedList}. Pick one permitted tool (pass sub-action inside args.action, NOT as "tool:action") or output {"thought":"...","final_answer":"..."}.`,
        });
        continue;
      }
      const finalBlocks = sanitizeDeclarativeUiBlocks(collectedUiBlocks);
      return {
        answer: thought || '已完成分析。',
        steps,
        uiActions,
        uiBlocks: finalBlocks.length > 0 ? finalBlocks : undefined,
        mode: 'react_byok',
      };
    }

    const toolName = resolved.tool;
    const toolArgs = resolved.args;
    const trace: AgentTraceStep = {
      id: `react-${Date.now()}-${stepNum}`,
      step: stepNum,
      thought,
      tool: toolName,
      argsSummary: summarizeArgs(toolArgs),
      status: 'running',
    };
    steps.push(trace);
    emit();

    let obs = '';
    try {
      const res = await executeGuardedTool(toolName, toolArgs);
      const isParamErr = res.observation.startsWith('PARAMETER_ERROR:');
      trace.status = res.denied || isParamErr ? 'error' : 'done';
      trace.observation = res.observation;
      obs = res.observation;
      if (res.uiCommand) {
        trace.uiActionLabel = res.uiCommand.label;
        uiActions.push(res.uiCommand);
      }
      if (res.uiBlocks && res.uiBlocks.length > 0) {
        collectedUiBlocks.push(...res.uiBlocks);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      trace.status = 'error';
      trace.observation = err instanceof Error ? err.message : '工具调用异常';
      obs = `ERROR: ${trace.observation}`;
    }
    emit();

    messages.push({
      role: 'assistant',
      content: JSON.stringify({ thought, action: toolName, args: toolArgs }),
    });
    const retryHint = obs.startsWith('PARAMETER_ERROR:')
      ? '\nFix the invalid/missing parameter according to the tool schema and retry, or answer with final_answer JSON.'
      : '\nContinue to next tool or output final_answer JSON.';
    messages.push({
      role: 'user',
      content: `TOOL_OBSERVATION (${toolName}):\n${obs.slice(0, 3200)}${retryHint}`,
    });
  }

  // Synthesize final answer if step budget reached
  const summaryLines = steps
    .filter((s) => s.observation)
    .map((s) => `- **${s.tool}**：${(s.observation ?? '').slice(0, 260)}`);
  const finalBlocks = sanitizeDeclarativeUiBlocks(collectedUiBlocks);
  return {
    answer: `已达到本轮最大工具步数（${MAX_AGENT_STEPS} 步），以下是收集到的全部结果：\n\n${summaryLines.join('\n')}`,
    steps,
    uiActions,
    uiBlocks: finalBlocks.length > 0 ? finalBlocks : undefined,
    mode: 'react_byok',
  };
}
