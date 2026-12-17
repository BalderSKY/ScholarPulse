import type {
  AgentStepLog,
  ByokSettings,
  DependencyRelation,
  IndexPaperSummary,
  KnowledgeEdge,
  KnowledgeNode,
  KnowledgeTreeRecord,
  PaperItem,
} from '../types/paper';
import { extractPaperAnatomy, selectRelevantContext } from './paperAnatomy';
import { completeJsonWithFallback, hasLlmConfigured, streamChatCompletion } from './llmClient';
import { verifyPaperReference, type VerifiedPaperResult } from './academicSearch';

interface RawAgentNode {
  id: string;
  type: 'concept' | 'paper';
  depth: number;
  title_zh: string;
  title_en: string;
  summary: string;
  prerequisite_why: string;
  key_formula?: string | null;
  self_check_question?: string | null;
  tags?: string[];
  year?: string | null;
  arxiv_id?: string | null;
  search_query?: string | null;
}

interface RawAgentEdge {
  from: string;
  to: string;
  relation?: string;
  label?: string;
  causal_note?: string;
}

const VALID_RELATIONS = new Set<DependencyRelation>([
  'builds_on',
  'requires_math',
  'extends_method',
  'replaces_bottleneck',
  'evaluates_on',
]);

function normalizeRelation(raw?: string): DependencyRelation {
  if (raw && VALID_RELATIONS.has(raw as DependencyRelation)) {
    return raw as DependencyRelation;
  }
  return 'builds_on';
}

function slugNodeId(prefix: string, text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return `${prefix}:${slug || Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Enforce strict DAG (remove self-loops, dangling edges, and cycles via Kahn/DFS
 * back-edge pruning) and deduplicate nodes by arxivId or normalized title.
 */
export function sanitizeAndDeduplicateDag(
  nodes: KnowledgeNode[],
  edges: KnowledgeEdge[],
): { nodes: KnowledgeNode[]; edges: KnowledgeEdge[]; maxDepth: number } {
  const idRemap = new Map<string, string>();
  const dedupedByKey = new Map<string, KnowledgeNode>();

  for (const node of nodes) {
    const key =
      node.type === 'target'
        ? `target::${node.id}`
        : node.arxivId
          ? `arxiv::${node.arxivId.toLowerCase()}`
          : `${node.type}::${node.title_en.trim().toLowerCase()}`;

    const existing = dedupedByKey.get(key);
    if (existing) {
      idRemap.set(node.id, existing.id);
      // Merge richer metadata into existing node
      if (!existing.localPaperId && node.localPaperId) existing.localPaperId = node.localPaperId;
      if (existing.verificationStatus === 'unverified' && node.verificationStatus === 'verified') {
        existing.verificationStatus = 'verified';
        existing.arxivId = node.arxivId ?? existing.arxivId;
        existing.citationCount = node.citationCount ?? existing.citationCount;
        existing.externalUrl = node.externalUrl ?? existing.externalUrl;
      }
      existing.depth = Math.min(existing.depth, node.depth);
    } else {
      dedupedByKey.set(key, { ...node });
      idRemap.set(node.id, node.id);
    }
  }

  const finalNodes = Array.from(dedupedByKey.values());
  const nodeMap = new Map(finalNodes.map((n) => [n.id, n]));

  // Remap, drop self-loops/dangling, deduplicate edges
  const seenEdges = new Set<string>();
  const candidateEdges: KnowledgeEdge[] = [];
  for (const e of edges) {
    const from = idRemap.get(e.from) ?? e.from;
    const to = idRemap.get(e.to) ?? e.to;
    if (from === to || !nodeMap.has(from) || !nodeMap.has(to)) continue;
    const edgeKey = `${from}->${to}`;
    if (seenEdges.has(edgeKey)) continue;
    seenEdges.add(edgeKey);
    candidateEdges.push({ ...e, from, to });
  }

  // DFS cycle-breaker guaranteeing strict DAG
  const adj = new Map<string, string[]>();
  const safeEdges: KnowledgeEdge[] = [];
  const hasPath = (start: string, target: string): boolean => {
    const stack = [start];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === target) return true;
      if (visited.has(cur)) continue;
      visited.add(cur);
      for (const nxt of adj.get(cur) ?? []) {
        stack.push(nxt);
      }
    }
    return false;
  };

  for (const edge of candidateEdges) {
    // Adding from -> to creates a cycle iff to can already reach from
    if (hasPath(edge.to, edge.from)) continue;
    safeEdges.push(edge);
    const list = adj.get(edge.from) ?? [];
    list.push(edge.to);
    adj.set(edge.from, list);
  }

  const maxDepth = finalNodes.reduce((m, n) => Math.max(m, n.depth), 0);
  return { nodes: finalNodes, edges: safeEdges, maxDepth };
}

/**
 * Returns IDs of unmastered nodes whose incoming prerequisite nodes are ALL mastered
 * (or that have no incoming prerequisites), highlighting optimal next study steps.
 */
export function computeReadyNodeIds(
  nodes: KnowledgeNode[],
  edges: KnowledgeEdge[],
  masteredNodeIds: string[],
): Set<string> {
  const mastered = new Set(masteredNodeIds);
  const incoming = new Map<string, string[]>();
  for (const e of edges) {
    const list = incoming.get(e.to) ?? [];
    list.push(e.from);
    incoming.set(e.to, list);
  }
  const ready = new Set<string>();
  for (const node of nodes) {
    if (mastered.has(node.id)) continue;
    const prereqs = incoming.get(node.id) ?? [];
    if (prereqs.every((pid) => mastered.has(pid))) {
      ready.add(node.id);
    }
  }
  return ready;
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * Honest zero-LLM fallback built strictly from the current paper's real extracted
 * References / cited arXiv IDs + key technical terms + matching local papers.
 */
export function buildOfflineAnatomyTree(params: {
  paper?: PaperItem | null;
  markdown?: string;
  topic?: string;
  localPapers: IndexPaperSummary[];
}): KnowledgeTreeRecord {
  const now = Date.now();
  const { paper, markdown = '', localPapers } = params;

  if (paper) {
    const anatomy = extractPaperAnatomy(paper, markdown);
    const targetId = `target:${paper.id}`;
    const nodes: KnowledgeNode[] = [
      {
        id: targetId,
        type: 'target',
        depth: 0,
        title_zh: paper.title_zh,
        title_en: paper.title_en,
        summary: paper.study_card.one_liner_zh,
        prerequisite_why: '当前正在精读的目标论文（知识树终点）',
        tags: paper.tags,
        year: paper.date.slice(0, 4),
        arxivId: paper.id,
        localPaperId: paper.id,
        verificationStatus: 'local',
        externalUrl: paper.links.hf_url,
      },
    ];
    const edges: KnowledgeEdge[] = [];

    // Depth 1: key technical concepts extracted from this paper's actual body & math
    const termSeeds = anatomy.keyTerms.slice(0, 3);
    const conceptIds: string[] = [];
    termSeeds.forEach((term, idx) => {
      const cid = slugNodeId('concept', term);
      conceptIds.push(cid);
      nodes.push({
        id: cid,
        type: 'concept',
        depth: 1,
        title_zh: `${term} 核心机制`,
        title_en: term,
        summary: `本文高频出现的核心技术术语（可配置 BYOK Key 由 AI Agent 深度反推其直觉定义与数学前置）。`,
        prerequisite_why: `论文正文与方法章节反复依赖 ${term} 展开推导。`,
        key_formula: anatomy.mathSnippets[idx] ?? null,
        self_check_question: `你能否不看论文，用两句话说明 ${term} 在本文架构中的作用？`,
        tags: paper.tags.slice(0, 2),
        verificationStatus: 'concept',
      });
      edges.push({
        from: cid,
        to: targetId,
        relation: anatomy.mathSnippets[idx] ? 'requires_math' : 'builds_on',
        label: anatomy.mathSnippets[idx] ? '公式与概念' : '核心术语',
        causal_note: `正文方法章节直接建立在 ${term} 之上`,
      });
    });

    // Depth 2: real references / cited arXiv IDs extracted from this paper's markdown
    const localMap = new Map(localPapers.map((p) => [p.id, p]));
    const refSeeds = anatomy.references.slice(0, 3);
    refSeeds.forEach((ref, idx) => {
      const pid = ref.arxivId
        ? `paper:${ref.arxivId}`
        : slugNodeId('paper', ref.titleGuess || ref.raw.slice(0, 32));
      const localMatch = ref.arxivId ? localMap.get(ref.arxivId) : undefined;
      nodes.push({
        id: pid,
        type: 'paper',
        depth: 2,
        title_zh: localMatch?.title_zh ?? ref.titleGuess ?? (ref.arxivId ? `arXiv:${ref.arxivId}` : '正文参考文献'),
        title_en: localMatch?.title_en ?? ref.titleGuess ?? ref.raw.slice(0, 90),
        summary: localMatch?.one_liner_zh ?? ref.raw,
        prerequisite_why: '直接提取自当前论文正文的真实参考文献 / 引用锚点。',
        tags: localMatch?.tags ?? ['Reference'],
        year: ref.year,
        arxivId: ref.arxivId,
        localPaperId: localMatch?.id ?? null,
        verificationStatus: localMatch ? 'local' : ref.arxivId ? 'verified' : 'unverified',
        externalUrl: ref.arxivId
          ? `https://arxiv.org/abs/${ref.arxivId}`
          : `https://arxiv.org/search/?query=${encodeURIComponent(ref.titleGuess || ref.raw.slice(0, 60))}&searchtype=all`,
      });
      const parentTarget = conceptIds[idx % Math.max(1, conceptIds.length)] ?? targetId;
      edges.push({
        from: pid,
        to: parentTarget,
        relation: 'builds_on',
        label: '正文引用',
        causal_note: '论文原文直接引用了该前置工作',
      });
    });

    // Also link up to 2 related local papers by tag overlap if references were sparse
    if (refSeeds.length < 2) {
      const relatedLocals = localPapers
        .filter((p) => p.id !== paper.id)
        .map((p) => ({
          p,
          overlap: p.tags.filter((t) => paper.tags.includes(t)).length,
        }))
        .sort((a, b) => b.overlap - a.overlap || b.p.metrics.relevance_score - a.p.metrics.relevance_score)
        .slice(0, 2);

      relatedLocals.forEach(({ p }, idx) => {
        const pid = `paper:${p.id}`;
        nodes.push({
          id: pid,
          type: 'paper',
          depth: conceptIds.length > 0 ? 2 : 1,
          title_zh: p.title_zh,
          title_en: p.title_en,
          summary: p.one_liner_zh,
          prerequisite_why: `与当前论文共享主题标签（${p.tags.slice(0, 2).join(' / ')}），可作为同领域对照前置。`,
          tags: p.tags,
          year: p.date.slice(0, 4),
          arxivId: p.id,
          localPaperId: p.id,
          verificationStatus: 'local',
          externalUrl: p.links.hf_url,
        });
        edges.push({
          from: pid,
          to: conceptIds[idx % Math.max(1, conceptIds.length)] ?? targetId,
          relation: 'extends_method',
          label: '同域对照',
          causal_note: '同主题本地论文，便于横向对照理解设计取舍',
        });
      });
    }

    const dag = sanitizeAndDeduplicateDag(nodes, edges);
    return {
      id: `tree-${paper.id}`,
      rootPaperId: paper.id,
      topic: paper.title_zh,
      mode: 'offline_anatomy',
      maxDepth: dag.maxDepth,
      nodes: dag.nodes,
      edges: dag.edges,
      masteredNodeIds: [],
      agentTrace: [
        {
          step: 'anatomy',
          label: '本地解剖论文骨架与引用',
          status: 'done',
          detail: `提取 ${anatomy.sections.length} 个章节、${anatomy.keyTerms.length} 个术语、${anatomy.references.length} 条真实引用`,
        },
        {
          step: 'hypothesize',
          label: 'AI Agent 因果前置反推',
          status: 'degraded',
          detail: '未配置 BYOK API Key，已基于真实正文解剖生成基础骨架树',
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
  }

  // Topic-only fallback when opened from /map without a specific paperId
  const topic = (params.topic || 'AI Agent 前沿论文').trim();
  const terms = topic.toLowerCase().match(/[a-z0-9-]+|[\u4e00-\u9fa5]{2,}/g) ?? [];
  const ranked = localPapers
    .map((p) => {
      const hay = `${p.title_zh} ${p.title_en} ${p.one_liner_zh} ${p.tags.join(' ')}`.toLowerCase();
      let score = p.metrics.relevance_score * 0.4;
      for (const t of terms) {
        if (hay.includes(t)) score += 3;
      }
      return { p, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((x) => x.p);

  const rootPaper = ranked[0];
  const targetId = rootPaper ? `target:${rootPaper.id}` : slugNodeId('target', topic);
  const nodes: KnowledgeNode[] = [
    {
      id: targetId,
      type: 'target',
      depth: 0,
      title_zh: rootPaper ? rootPaper.title_zh : topic,
      title_en: rootPaper ? rootPaper.title_en : topic,
      summary: rootPaper ? rootPaper.one_liner_zh : `围绕「${topic}」构建的前置学习路径`,
      prerequisite_why: '主题目标节点（推荐进入任意论文精读页启动完整正文反推）',
      tags: rootPaper ? rootPaper.tags : [topic],
      year: rootPaper?.date.slice(0, 4) ?? null,
      arxivId: rootPaper?.id ?? null,
      localPaperId: rootPaper?.id ?? null,
      verificationStatus: rootPaper ? 'local' : 'concept',
      externalUrl: rootPaper?.links.hf_url ?? null,
    },
  ];
  const edges: KnowledgeEdge[] = [];

  ranked.slice(1, 5).forEach((p, idx) => {
    const pid = `paper:${p.id}`;
    const depth = idx < 2 ? 1 : 2;
    nodes.push({
      id: pid,
      type: 'paper',
      depth,
      title_zh: p.title_zh,
      title_en: p.title_en,
      summary: p.one_liner_zh,
      prerequisite_why: `与「${topic}」高相关（评分 ${p.metrics.relevance_score.toFixed(1)}）的本地前置阅读节点`,
      tags: p.tags,
      year: p.date.slice(0, 4),
      arxivId: p.id,
      localPaperId: p.id,
      verificationStatus: 'local',
      externalUrl: p.links.hf_url,
    });
    const toId = depth === 1 ? targetId : `paper:${ranked[1 + (idx % 2)].id}`;
    edges.push({
      from: pid,
      to: toId,
      relation: depth === 1 ? 'extends_method' : 'builds_on',
      label: depth === 1 ? '核心前置' : '基础铺垫',
      causal_note: '按主题语义相关度排序的前置阅读链路',
    });
  });

  const dag = sanitizeAndDeduplicateDag(nodes, edges);
  return {
    id: `tree-topic-${now.toString(36)}`,
    rootPaperId: rootPaper?.id ?? null,
    topic,
    mode: 'offline_anatomy',
    maxDepth: dag.maxDepth,
    nodes: dag.nodes,
    edges: dag.edges,
    masteredNodeIds: [],
    agentTrace: [
      {
        step: 'anatomy',
        label: '本地论文库主题检索',
        status: 'done',
        detail: `匹配 ${ranked.length} 篇相关本地论文`,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * 4-step Multi-Step AI Agent:
 * 1. Local paper anatomy (sections, math, real references)
 * 2. LLM causal prerequisite hypothesis (depth 1 + depth 2 hybrid concept/paper nodes)
 * 3. Semantic Scholar + arXiv tool verification (anti-hallucination)
 * 4. DAG cycle-breaking, deduplication, and structured record synthesis
 */
export async function buildPrerequisiteTree(params: {
  paper?: PaperItem | null;
  markdown?: string;
  topic?: string;
  localPapers: IndexPaperSummary[];
  settings: ByokSettings;
  signal?: AbortSignal;
  onProgress?: (steps: AgentStepLog[]) => void;
  fetchImpl?: typeof fetch;
}): Promise<{ tree: KnowledgeTreeRecord; notice: string | null }> {
  const {
    paper,
    markdown = '',
    topic,
    localPapers,
    settings,
    signal,
    onProgress,
    fetchImpl,
  } = params;

  const steps: AgentStepLog[] = [
    { step: 'anatomy', label: '1/4 解剖论文方法、公式与参考文献', status: 'running' },
    { step: 'hypothesize', label: '2/4 Agent 反推 2 层因果前置依赖', status: 'pending' },
    { step: 'verify', label: '3/4 联网检索 arXiv / Semantic Scholar 核验论文', status: 'pending' },
    { step: 'synthesize', label: '4/4 拓扑去重与构建前置知识树', status: 'pending' },
  ];
  const emit = () => onProgress?.(steps.map((s) => ({ ...s })));
  emit();

  const anatomy = paper ? extractPaperAnatomy(paper, markdown) : null;
  steps[0] = {
    ...steps[0],
    status: 'done',
    detail: anatomy
      ? `${anatomy.sections.length} 章节 · ${anatomy.mathSnippets.length} 公式 · ${anatomy.references.length} 条引用`
      : `基于主题「${topic || 'AI Agent'}」规划`,
  };
  emit();

  if (!hasLlmConfigured(settings)) {
    const offlineTree = buildOfflineAnatomyTree({ paper, markdown, topic, localPapers });
    steps[1] = { ...steps[1], status: 'degraded', detail: '未配置 BYOK Key，已切换本地解剖骨架' };
    steps[2] = { ...steps[2], status: 'degraded', detail: '跳过联网核验' };
    steps[3] = { ...steps[3], status: 'done', detail: `生成 ${offlineTree.nodes.length} 个骨架节点` };
    emit();
    return {
      tree: { ...offlineTree, agentTrace: steps },
      notice: '未配置 BYOK API Key：已基于论文真实正文与引用生成基础骨架树，前往设置填 Key 可解锁完整 Agent 因果反推与无限下钻。',
    };
  }

  try {
    // Step 2: Agent causal hypothesis
    steps[1] = { ...steps[1], status: 'running' };
    emit();

    const targetId = paper ? `target:${paper.id}` : 'target:topic';
    const targetTitle = paper ? `${paper.title_zh} (${paper.title_en})` : topic || 'AI Agent 前沿专题';
    const userPayload = paper
      ? {
          target_node_id: targetId,
          paper: {
            id: paper.id,
            title_en: paper.title_en,
            title_zh: paper.title_zh,
            tags: paper.tags,
            study_card: paper.study_card,
          },
          anatomy: {
            abstract: anatomy!.abstractExcerpt.slice(0, 1400),
            method: anatomy!.methodExcerpt.slice(0, 2600),
            math_snippets: anatomy!.mathSnippets.slice(0, 5),
            key_terms: anatomy!.keyTerms.slice(0, 10),
            extracted_references: anatomy!.references.slice(0, 12).map((r) => ({
              arxiv_id: r.arxivId,
              title_guess: r.titleGuess,
              year: r.year,
              raw: r.raw.slice(0, 160),
            })),
          },
        }
      : {
          target_node_id: targetId,
          topic: targetTitle,
          sample_local_papers: localPapers.slice(0, 15).map((p) => ({
            id: p.id,
            title_en: p.title_en,
            tags: p.tags,
          })),
        };

    const rawPlan = await completeJsonWithFallback<{
      nodes?: RawAgentNode[];
      edges?: RawAgentEdge[];
    }>({
      config: settings,
      temperature: 0.25,
      signal,
      fetchImpl,
      messages: [
        {
          role: 'system',
          content: [
            '你是顶尖 AI 论文知识图谱 Agent。你的任务是根据给定目标论文的真实方法、公式与引用，反推出一份严格因果的「前置知识树」（2 层深度，共 6-9 个前置节点）。',
            '规则：',
            `1. 目标论文节点 ID 固定为 "${targetId}"（不要重复在 nodes 中输出目标节点，edges 的终点可以指向 "${targetId}"）。`,
            '2. 反推两层前置：depth=1 为「直接前置」（3-4个，不理解它就看不懂本文核心方法）；depth=2 为「底层基石」（3-5个，支撑 depth=1 的经典论文或核心数学/系统概念）。',
            '3. 混合输出两类节点：type="concept"（核心概念/数学工具，尽量提供简短 LaTeX key_formula 和 1 道中文 self_check_question 自测题）和 type="paper"（真实奠基论文，优先采用 extracted_references 中真实被引用的工作，并给出准确英文原题 title_en、search_query 和可选 arxiv_id，严禁杜撰不存在的论文）。',
            '4. 每条边 from(先学) -> to(后学)，relation 取值 builds_on | requires_math | extends_method | replaces_bottleneck | evaluates_on，并给简短中文 label（<=6字）和一句 causal_note。',
            '严格输出合法 JSON：{"nodes":[{"id":"n1","type":"concept|paper","depth":1,"title_zh":"...","title_en":"...","summary":"...","prerequisite_why":"...","key_formula":"可选LaTeX或null","self_check_question":"可选中文自测题或null","tags":["..."],"year":"2023","arxiv_id":"可选或null","search_query":"英文精准检索词"}],"edges":[{"from":"n1","to":"' +
              targetId +
              '","relation":"builds_on","label":"核心前置","causal_note":"..."}]}',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify(userPayload),
        },
      ],
    });

    const rawNodes = Array.isArray(rawPlan.nodes) ? rawPlan.nodes.slice(0, 10) : [];
    if (rawNodes.length < 2) {
      throw new Error('Agent 未能生成足够的前置节点');
    }

    steps[1] = { ...steps[1], status: 'done', detail: `提出 ${rawNodes.length} 个前置候选节点` };
    steps[2] = { ...steps[2], status: 'running' };
    emit();

    // Step 3: Tool verification against Semantic Scholar & arXiv
    const localById = new Map(localPapers.map((p) => [p.id, p]));
    let verifiedPaperCount = 0;
    let totalPaperNodes = 0;

    const mappedNodes = await runWithConcurrency(rawNodes, 3, async (rn): Promise<KnowledgeNode> => {
      const depth = Math.max(1, Math.min(3, Number(rn.depth) || 1));
      const cleanId = (rn.id || slugNodeId(rn.type || 'node', rn.title_en || rn.title_zh)).trim();

      if (rn.type !== 'paper') {
        return {
          id: cleanId,
          type: 'concept',
          depth,
          title_zh: rn.title_zh || rn.title_en,
          title_en: rn.title_en || rn.title_zh,
          summary: rn.summary || rn.prerequisite_why || '',
          prerequisite_why: rn.prerequisite_why || '理解目标论文核心机制的必备概念前置',
          key_formula: rn.key_formula || null,
          self_check_question: rn.self_check_question || null,
          tags: Array.isArray(rn.tags) ? rn.tags.slice(0, 3) : [],
          verificationStatus: 'concept',
        };
      }

      totalPaperNodes += 1;
      const hintArxiv = rn.arxiv_id?.replace(/^arXiv:/i, '').trim() || null;
      if (hintArxiv && localById.has(hintArxiv)) {
        verifiedPaperCount += 1;
        const local = localById.get(hintArxiv)!;
        return {
          id: cleanId,
          type: 'paper',
          depth,
          title_zh: rn.title_zh || local.title_zh,
          title_en: local.title_en,
          summary: rn.summary || local.one_liner_zh,
          prerequisite_why: rn.prerequisite_why || '本地论文库中的直接前置工作',
          self_check_question: rn.self_check_question || null,
          tags: local.tags.slice(0, 3),
          year: local.date.slice(0, 4),
          arxivId: local.id,
          localPaperId: local.id,
          verificationStatus: 'local',
          externalUrl: local.links.hf_url,
        };
      }

      const verified: VerifiedPaperResult = await verifyPaperReference({
        title: rn.title_en || rn.title_zh,
        searchQuery: rn.search_query || rn.title_en || rn.title_zh,
        arxivId: hintArxiv,
        signal,
        fetchImpl,
      });

      if (verified.verified) verifiedPaperCount += 1;
      const localMatch = verified.arxivId ? localById.get(verified.arxivId) : undefined;

      return {
        id: cleanId,
        type: 'paper',
        depth,
        title_zh: rn.title_zh || verified.title,
        title_en: verified.verified ? verified.title : rn.title_en || rn.title_zh,
        summary: rn.summary || (verified.abstract ? verified.abstract.slice(0, 200) : ''),
        prerequisite_why: rn.prerequisite_why || '经学术溯源确认的关键前置文献',
        self_check_question: rn.self_check_question || null,
        tags: Array.isArray(rn.tags) ? rn.tags.slice(0, 3) : [],
        year: verified.year || rn.year || null,
        arxivId: verified.arxivId,
        localPaperId: localMatch?.id ?? null,
        citationCount: verified.citationCount,
        verificationStatus: localMatch ? 'local' : verified.verified ? 'verified' : 'unverified',
        externalUrl: verified.url,
      };
    });

    steps[2] = {
      ...steps[2],
      status: 'done',
      detail: `已实证校验 ${verifiedPaperCount}/${totalPaperNodes} 篇前置论文`,
    };
    steps[3] = { ...steps[3], status: 'running' };
    emit();

    // Step 4: Assemble root target node + edges + strict DAG synthesis
    const targetNode: KnowledgeNode = paper
      ? {
          id: targetId,
          type: 'target',
          depth: 0,
          title_zh: paper.title_zh,
          title_en: paper.title_en,
          summary: paper.study_card.one_liner_zh,
          prerequisite_why: '当前精读目标论文（所有前置路径最终汇聚于此）',
          tags: paper.tags,
          year: paper.date.slice(0, 4),
          arxivId: paper.id,
          localPaperId: paper.id,
          verificationStatus: 'local',
          externalUrl: paper.links.hf_url,
        }
      : {
          id: targetId,
          type: 'target',
          depth: 0,
          title_zh: topic || 'AI 专题前置知识树',
          title_en: topic || 'AI Topic Prerequisite Tree',
          summary: `围绕「${topic}」反推的多层前置知识依赖树`,
          prerequisite_why: '当前专题学习目标',
          tags: [topic || 'Topic'],
          verificationStatus: 'concept',
        };

    const rawEdges = Array.isArray(rawPlan.edges) ? rawPlan.edges : [];
    const mappedEdges: KnowledgeEdge[] = rawEdges
      .filter((e) => e && typeof e.from === 'string' && typeof e.to === 'string')
      .map((e) => ({
        from: e.from.trim(),
        to: e.to.trim(),
        relation: normalizeRelation(e.relation),
        label: (e.label || '前置').slice(0, 10),
        causal_note: e.causal_note || '前置因果依赖',
      }));

    // Ensure every depth-1 node connects to target if LLM omitted an edge
    const hasOutgoing = new Set(mappedEdges.map((e) => e.from));
    for (const n of mappedNodes) {
      if (n.depth === 1 && !hasOutgoing.has(n.id)) {
        mappedEdges.push({
          from: n.id,
          to: targetId,
          relation: 'builds_on',
          label: '直接前置',
          causal_note: n.prerequisite_why,
        });
      }
    }

    const dag = sanitizeAndDeduplicateDag([targetNode, ...mappedNodes], mappedEdges);
    steps[3] = {
      ...steps[3],
      status: 'done',
      detail: `构建完成：${dag.nodes.length} 节点 · ${dag.edges.length} 条因果边`,
    };
    emit();

    const now = Date.now();
    return {
      tree: {
        id: paper ? `tree-${paper.id}` : `tree-topic-${now.toString(36)}`,
        rootPaperId: paper?.id ?? null,
        topic: paper ? paper.title_zh : topic || 'AI 前置知识树',
        mode: 'agent_byok',
        maxDepth: dag.maxDepth,
        nodes: dag.nodes,
        edges: dag.edges,
        masteredNodeIds: [],
        agentTrace: steps,
        createdAt: now,
        updatedAt: now,
      },
      notice: `Agent 已完成 4 步反推与学术核验（${verifiedPaperCount}/${totalPaperNodes} 篇论文经 arXiv/S2 实证校验）。点击任意节点可继续向下钻取更深前置。`,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    const offlineTree = buildOfflineAnatomyTree({ paper, markdown, topic, localPapers });
    steps[1] = {
      ...steps[1],
      status: 'error',
      detail: err instanceof Error ? err.message : 'Agent 调用失败',
    };
    emit();
    return {
      tree: { ...offlineTree, agentTrace: steps },
      notice: `Agent 反推中断（${err instanceof Error ? err.message : '网络异常'}），已降级为本地真实正文解剖骨架树。`,
    };
  }
}

/**
 * Recursive drill-down: expand prerequisites for ANY selected node in an existing tree,
 * verify new paper nodes via arXiv/S2, and merge deduplicated depth+1 nodes into the DAG.
 */
export async function expandNodePrerequisites(params: {
  tree: KnowledgeTreeRecord;
  parentNode: KnowledgeNode;
  localPapers: IndexPaperSummary[];
  settings: ByokSettings;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<{ tree: KnowledgeTreeRecord; addedCount: number }> {
  const { tree, parentNode, localPapers, settings, signal, fetchImpl } = params;
  if (!hasLlmConfigured(settings)) {
    throw new Error('递归下钻需要配置 BYOK API Key，请前往设置页填写');
  }

  const nextDepth = parentNode.depth + 1;
  const existingTitles = tree.nodes.map((n) => `${n.title_zh} (${n.title_en})`);

  const rawPlan = await completeJsonWithFallback<{
    nodes?: RawAgentNode[];
    edges?: RawAgentEdge[];
  }>({
    config: settings,
    temperature: 0.25,
    signal,
    fetchImpl,
    messages: [
      {
        role: 'system',
        content: [
          '你是 AI 论文前置知识树递归下钻 Agent。',
          `用户正在深入学习「${tree.topic}」中的前置节点「${parentNode.title_zh} (${parentNode.title_en})」，需要你继续向下反推 2-3 个更底层的前置概念或经典论文（depth=${nextDepth}）。`,
          '严格避免与已有节点列表重复；每条边 from(新前置) -> to("' + parentNode.id + '")。',
          '严格输出 JSON：{"nodes":[{"id":"sub1","type":"concept|paper","depth":' +
            nextDepth +
            ',"title_zh":"...","title_en":"...","summary":"...","prerequisite_why":"...","key_formula":"可选LaTeX或null","self_check_question":"可选中文自测题或null","tags":["..."],"year":"2020","arxiv_id":"可选或null","search_query":"英文精准检索词"}],"edges":[{"from":"sub1","to":"' +
            parentNode.id +
            '","relation":"builds_on","label":"底层前置","causal_note":"..."}]}',
        ].join('\n'),
      },
      {
        role: 'user',
        content: JSON.stringify({
          target_topic: tree.topic,
          parent_node: {
            id: parentNode.id,
            title_zh: parentNode.title_zh,
            title_en: parentNode.title_en,
            summary: parentNode.summary,
            prerequisite_why: parentNode.prerequisite_why,
          },
          existing_nodes_to_avoid_duplicating: existingTitles,
        }),
      },
    ],
  });

  const rawNodes = Array.isArray(rawPlan.nodes) ? rawPlan.nodes.slice(0, 4) : [];
  if (rawNodes.length === 0) {
    throw new Error('该节点已是足够基础的底层概念，未发现更多前置依赖');
  }

  const localById = new Map(localPapers.map((p) => [p.id, p]));
  const prefix = `${parentNode.id.slice(0, 12)}-${Date.now().toString(36).slice(-4)}`;

  const verifiedChildren = await runWithConcurrency(rawNodes, 3, async (rn, ): Promise<KnowledgeNode> => {
    const cid = `${prefix}-${(rn.id || Math.random().toString(36).slice(2, 6)).trim()}`;
    if (rn.type !== 'paper') {
      return {
        id: cid,
        type: 'concept',
        depth: nextDepth,
        title_zh: rn.title_zh || rn.title_en,
        title_en: rn.title_en || rn.title_zh,
        summary: rn.summary || rn.prerequisite_why || '',
        prerequisite_why: rn.prerequisite_why || `理解 ${parentNode.title_zh} 的更底层前置概念`,
        key_formula: rn.key_formula || null,
        self_check_question: rn.self_check_question || null,
        tags: Array.isArray(rn.tags) ? rn.tags.slice(0, 3) : [],
        verificationStatus: 'concept',
      };
    }

    const verified = await verifyPaperReference({
      title: rn.title_en || rn.title_zh,
      searchQuery: rn.search_query || rn.title_en || rn.title_zh,
      arxivId: rn.arxiv_id || null,
      signal,
      fetchImpl,
    });
    const localMatch = verified.arxivId ? localById.get(verified.arxivId) : undefined;
    return {
      id: cid,
      type: 'paper',
      depth: nextDepth,
      title_zh: rn.title_zh || verified.title,
      title_en: verified.verified ? verified.title : rn.title_en || rn.title_zh,
      summary: rn.summary || (verified.abstract ? verified.abstract.slice(0, 200) : ''),
      prerequisite_why: rn.prerequisite_why || `奠基 ${parentNode.title_zh} 的前作论文`,
      self_check_question: rn.self_check_question || null,
      tags: Array.isArray(rn.tags) ? rn.tags.slice(0, 3) : [],
      year: verified.year || rn.year || null,
      arxivId: verified.arxivId,
      localPaperId: localMatch?.id ?? null,
      citationCount: verified.citationCount,
      verificationStatus: localMatch ? 'local' : verified.verified ? 'verified' : 'unverified',
      externalUrl: verified.url,
    };
  });

  const childEdges: KnowledgeEdge[] = verifiedChildren.map((child, idx) => {
    const rawEdge = rawPlan.edges?.[idx];
    return {
      from: child.id,
      to: parentNode.id,
      relation: normalizeRelation(rawEdge?.relation),
      label: (rawEdge?.label || '底层前置').slice(0, 10),
      causal_note: rawEdge?.causal_note || child.prerequisite_why,
    };
  });

  const updatedParents = tree.nodes.map((n) =>
    n.id === parentNode.id ? { ...n, expandedDepth: true } : n,
  );
  const beforeCount = tree.nodes.length;
  const dag = sanitizeAndDeduplicateDag(
    [...updatedParents, ...verifiedChildren],
    [...tree.edges, ...childEdges],
  );

  return {
    tree: {
      ...tree,
      maxDepth: dag.maxDepth,
      nodes: dag.nodes,
      edges: dag.edges,
      agentTrace: [
        ...tree.agentTrace,
        {
          step: 'expand',
          label: `下钻「${parentNode.title_zh.slice(0, 14)}」`,
          status: 'done',
          detail: `新增 ${Math.max(0, dag.nodes.length - beforeCount)} 个 Depth ${nextDepth} 前置节点`,
        },
      ],
      updatedAt: Date.now(),
    },
    addedCount: Math.max(0, dag.nodes.length - beforeCount),
  };
}

/**
 * Stream a crisp, human-friendly causal explanation of how a prerequisite node
 * connects to the target paper's mechanism.
 */
export async function explainNodeCausalLink(params: {
  tree: KnowledgeTreeRecord;
  node: KnowledgeNode;
  targetPaper?: PaperItem | null;
  targetMarkdown?: string;
  settings: ByokSettings;
  signal?: AbortSignal;
  onToken: (chunk: string) => void;
}): Promise<string> {
  const { tree, node, targetPaper, targetMarkdown = '', settings, signal, onToken } = params;
  if (!hasLlmConfigured(settings)) {
    throw new Error('AI 因果精讲需要配置 BYOK API Key');
  }

  const outgoingEdges = tree.edges.filter((e) => e.from === node.id);
  const paperContext = targetPaper
    ? selectRelevantContext(targetPaper, targetMarkdown, `${node.title_en} ${node.title_zh}`, 5000)
    : `目标专题：${tree.topic}`;

  const res = await streamChatCompletion({
    config: settings,
    temperature: 0.35,
    signal,
    onToken,
    messages: [
      {
        role: 'system',
        content: [
          '你是善于用清晰直觉讲透前沿论文前置知识的 AI 导师。请用简洁有力的简体中文回答，严格按以下 3 个小节输出 Markdown：',
          '### 1. 30 秒直觉（生活类比）',
          '### 2. 它如何支撑当前论文的核心机制',
          '### 3. 一句话自测（看懂了就能点「已掌握」）',
        ].join('\n'),
      },
      {
        role: 'user',
        content: [
          `【当前前置节点】${node.title_zh} (${node.title_en})`,
          `【节点摘要】${node.summary}`,
          `【因果定位】${node.prerequisite_why}`,
          node.key_formula ? `【核心公式】$${node.key_formula}$` : '',
          outgoingEdges.length > 0
            ? `【依赖边说明】${outgoingEdges.map((e) => `${e.label}: ${e.causal_note}`).join('；')}`
            : '',
          '',
          '【目标论文参考上下文】',
          paperContext,
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ],
  });

  return res.content.trim();
}
