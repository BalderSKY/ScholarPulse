import type { AgentViewportContext } from './agentUiBus';
import type { ChatWindowMode } from './chatSessions';

export type SkillCategoryId =
  | 'recommended'
  | 'visual'
  | 'crawl'
  | 'ui'
  | 'recipe'
  | 'notes'
  | 'lab';

export type SkillTriggerMode = 'instant' | 'prefill';

export interface AgentSkillCategoryMeta {
  id: SkillCategoryId;
  label: string;
  shortLabel: string;
  accentHex: string;
  pillClass: string;
}

export interface AgentSkillBubble {
  id: string;
  category: Exclude<SkillCategoryId, 'recommended'>;
  label: string;
  sublabel: string;
  emoji: string;
  trigger: SkillTriggerMode;
  prompt: string;
  /** True when the skill relies on Agent ReAct/tool execution (auto-switches from Chat -> Agent). */
  requiresAgentMode: boolean;
  /** Bubble visual theme key matching category color family. */
  toneClass: string;
  /** Priority boost when on a paper reader page. */
  paperPriority?: number;
  /** Priority boost when on non-paper pages (Feed/Studio/Library). */
  generalPriority?: number;
}

export const AGENT_SKILL_CATEGORIES: readonly AgentSkillCategoryMeta[] = [
  {
    id: 'recommended',
    label: '推荐气泡',
    shortLabel: '推荐',
    accentHex: '#38bdf8',
    pillClass: 'border-sky-400/50 bg-sky-500/15 text-sky-400',
  },
  {
    id: 'visual',
    label: '画图可视化',
    shortLabel: '画图',
    accentHex: '#22d3ee',
    pillClass: 'border-cyan-400/50 bg-cyan-500/15 text-cyan-400',
  },
  {
    id: 'crawl',
    label: '抓图与检索',
    shortLabel: '抓图',
    accentHex: '#60a5fa',
    pillClass: 'border-blue-400/50 bg-blue-500/15 text-blue-400',
  },
  {
    id: 'ui',
    label: '操控与图谱',
    shortLabel: '操控',
    accentHex: '#a78bfa',
    pillClass: 'border-violet-400/50 bg-violet-500/15 text-violet-400',
  },
  {
    id: 'recipe',
    label: '空间与配方',
    shortLabel: '配方',
    accentHex: '#34d399',
    pillClass: 'border-emerald-400/50 bg-emerald-500/15 text-emerald-400',
  },
  {
    id: 'notes',
    label: '笔记与周报',
    shortLabel: '笔记',
    accentHex: '#fbbf24',
    pillClass: 'border-amber-400/50 bg-amber-500/15 text-amber-400',
  },
  {
    id: 'lab',
    label: 'Studio 工坊',
    shortLabel: '工坊',
    accentHex: '#f472b6',
    pillClass: 'border-pink-400/50 bg-pink-500/15 text-pink-400',
  },
] as const;

const ARXIV_ID_RE = /^([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)$/i;

/**
 * Resolve a complete, context-aware catalog of Agent skill bubbles.
 * Pure TS zero-DOM function so it can be contract-tested offline in Node 24.
 */
export function buildAgentSkillCatalog(
  ctx: AgentViewportContext,
  chatMode: ChatWindowMode = 'agent',
): AgentSkillBubble[] {
  const onPaper = Boolean(ctx.route.startsWith('/paper/') && ctx.activePaperId);
  const paperId = ctx.activePaperId?.trim() ?? '';
  const isArxivPaper = Boolean(paperId && ARXIV_ID_RE.test(paperId));
  const useDirectVisualPrompt = chatMode === 'chat';

  const visualTone =
    'border-cyan-400/55 bg-gradient-to-br from-cyan-500/20 to-sky-600/15 text-cyan-200 hover:border-cyan-300';
  const crawlTone =
    'border-blue-400/55 bg-gradient-to-br from-blue-500/20 to-indigo-600/15 text-blue-200 hover:border-blue-300';
  const uiTone =
    'border-violet-400/55 bg-gradient-to-br from-violet-500/20 to-purple-600/15 text-violet-200 hover:border-violet-300';
  const recipeTone =
    'border-emerald-400/55 bg-gradient-to-br from-emerald-500/20 to-teal-600/15 text-emerald-200 hover:border-emerald-300';
  const notesTone =
    'border-amber-400/55 bg-gradient-to-br from-amber-500/20 to-orange-600/15 text-amber-200 hover:border-amber-300';
  const labTone =
    'border-pink-400/55 bg-gradient-to-br from-pink-500/20 to-rose-600/15 text-pink-200 hover:border-pink-300';

  return [
    // --- 1. Visual / Drawing ---
    {
      id: 'skill-mindmap',
      category: 'visual',
      label: '思维导图',
      sublabel: onPaper ? '本篇脉络' : '空间脉络',
      emoji: '🧠',
      trigger: 'instant',
      prompt: onPaper
        ? useDirectVisualPrompt
          ? '请用 Mermaid mindmap 思维导图梳理这篇论文的问题动机、核心方法、关键实验与局限性。'
          : '请为当前这篇论文绘制一张 mindmap 思维导图（通过 ui_blocks 输出），分层次梳理痛点、核心方法、实验结论与局限性。'
        : useDirectVisualPrompt
          ? '请用 Mermaid mindmap 思维导图梳理大模型推理加速的核心技术分支（KV Cache、量化、投机解码、并行调度）。'
          : '请检索当前空间高分论文并用 mindmap 思维导图（通过 ui_blocks 输出）梳理核心研究脉络与代表条目。',
      requiresAgentMode: !useDirectVisualPrompt,
      toneClass: visualTone,
      paperPriority: 100,
      generalPriority: 100,
    },
    {
      id: 'skill-flowchart',
      category: 'visual',
      label: '架构流程',
      sublabel: 'DAG / 时序',
      emoji: '🔀',
      trigger: 'instant',
      prompt: onPaper
        ? useDirectVisualPrompt
          ? '请用 Mermaid flowchart LR 画出这篇论文的方法架构流程图，标注关键模块与数据流向。'
          : '请用 diagram_flow 架构流程图（通过 ui_blocks 输出）画出当前这篇论文的核心方法流水线。'
        : useDirectVisualPrompt
          ? '请用 Mermaid flowchart LR 画一张现代 RAG + Agent 系统的标准架构流程图。'
          : '请用 diagram_flow 架构流程图（通过 ui_blocks 输出）展示当前空间核心技术路线与演进关系。',
      requiresAgentMode: !useDirectVisualPrompt,
      toneClass: visualTone,
      paperPriority: 84,
      generalPriority: 80,
    },
    {
      id: 'skill-svg-canvas',
      category: 'visual',
      label: '矢量 SVG',
      sublabel: '自由构图',
      emoji: '🎨',
      trigger: onPaper ? 'instant' : 'prefill',
      prompt: onPaper
        ? useDirectVisualPrompt
          ? '请用安全矢量 SVG（```svg 代码块，仅用 rect/circle/line/path/text）画一张这篇论文核心机制的原理示意图。'
          : '请用 svg_canvas 安全矢量画布（通过 ui_blocks 输出）绘制当前论文核心原理的清晰结构示意图。'
        : '用矢量 SVG 画一张示意图：',
      requiresAgentMode: false,
      toneClass: visualTone,
      paperPriority: 72,
      generalPriority: 74,
    },
    {
      id: 'skill-chart-compare',
      category: 'visual',
      label: '图表对比',
      sublabel: '柱状/矩阵',
      emoji: '📊',
      trigger: 'instant',
      prompt: onPaper
        ? '请整理这篇论文与主流基线的核心指标对比，输出 comparison_table 对比表与 chart 数据柱状图。'
        : '请对比当前空间评分最高的 6 篇情报，输出 comparison_table 对比表与 chart 评分柱状图。',
      requiresAgentMode: !useDirectVisualPrompt,
      toneClass: visualTone,
      paperPriority: 78,
      generalPriority: 92,
    },

    // --- 2. Web Image Crawling & Intel Search/Import ---
    {
      id: 'skill-crawl-page-images',
      category: 'crawl',
      label: '网页抓图',
      sublabel: isArxivPaper ? '本篇插图' : 'URL 抽图',
      emoji: '📷',
      trigger: isArxivPaper ? 'instant' : 'prefill',
      prompt: isArxivPaper
        ? `抓取 https://arxiv.org/abs/${paperId} 的配图`
        : '抓取 https:// 的配图',
      requiresAgentMode: true,
      toneClass: crawlTone,
      paperPriority: isArxivPaper ? 96 : 60,
      generalPriority: 76,
    },
    {
      id: 'skill-search-images',
      category: 'crawl',
      label: '图库搜图',
      sublabel: 'Wikimedia',
      emoji: '🖼️',
      trigger: 'prefill',
      prompt: '搜图：',
      requiresAgentMode: true,
      toneClass: crawlTone,
      paperPriority: 64,
      generalPriority: 95,
    },
    {
      id: 'skill-anatomy',
      category: 'crawl',
      label: onPaper ? '深度解剖' : '本地检索',
      sublabel: onPaper ? '方法/实验' : '搜论文仓',
      emoji: '🔬',
      trigger: onPaper ? 'instant' : 'prefill',
      prompt: onPaper
        ? '解剖这篇论文的核心方法、关键公式、实验结果与主要参考文献。'
        : '搜索本地情报：',
      requiresAgentMode: true,
      toneClass: crawlTone,
      paperPriority: 92,
      generalPriority: 68,
    },
    {
      id: 'skill-import-arxiv',
      category: 'crawl',
      label: '导入 arXiv',
      sublabel: '全文抓取',
      emoji: '📥',
      trigger: 'prefill',
      prompt: '导入 arXiv ',
      requiresAgentMode: true,
      toneClass: crawlTone,
      paperPriority: 40,
      generalPriority: 62,
    },
    {
      id: 'skill-import-med',
      category: 'crawl',
      label: '医学核验',
      sublabel: 'PMID/DOI',
      emoji: '🩺',
      trigger: 'prefill',
      prompt: '导入 ',
      requiresAgentMode: true,
      toneClass: crawlTone,
      paperPriority: 38,
      generalPriority: 52,
    },

    // --- 3. UI Control & Knowledge Tree ---
    {
      id: 'skill-prereq-tree',
      category: 'ui',
      label: '前置知识树',
      sublabel: '因果反推',
      emoji: '🌳',
      trigger: 'instant',
      prompt: onPaper ? '反推这篇的前置知识树' : '打开前置技能树',
      requiresAgentMode: true,
      toneClass: uiTone,
      paperPriority: 90,
      generalPriority: 72,
    },
    {
      id: 'skill-reader-sepia',
      category: 'ui',
      label: '护眼纯中文',
      sublabel: '一键排版',
      emoji: '📖',
      trigger: 'instant',
      prompt: '切护眼纯中文并放大字号',
      requiresAgentMode: true,
      toneClass: uiTone,
      paperPriority: 82,
      generalPriority: 44,
    },
    {
      id: 'skill-feed-oss',
      category: 'ui',
      label: '开源爆款榜',
      sublabel: '实时切流',
      emoji: '🚀',
      trigger: 'instant',
      prompt: '切开源频道按跨源爆款排',
      requiresAgentMode: true,
      toneClass: uiTone,
      paperPriority: 36,
      generalPriority: 84,
    },
    {
      id: 'skill-switch-theme',
      category: 'ui',
      label: '切亮/暗主题',
      sublabel: '界面偏好',
      emoji: '🌗',
      trigger: 'prefill',
      prompt: '把界面主题切换为 ',
      requiresAgentMode: true,
      toneClass: uiTone,
      paperPriority: 42,
      generalPriority: 46,
    },

    // --- 4. Workspace & Feed Recipe ---
    {
      id: 'skill-boost-topic',
      category: 'recipe',
      label: '关注主题',
      sublabel: '提权加分',
      emoji: '⭐',
      trigger: 'prefill',
      prompt: '关注主题 ',
      requiresAgentMode: true,
      toneClass: recipeTone,
      paperPriority: 48,
      generalPriority: 66,
    },
    {
      id: 'skill-mute-noise',
      category: 'recipe',
      label: '屏蔽噪音',
      sublabel: '一键降噪',
      emoji: '🔇',
      trigger: 'prefill',
      prompt: '屏蔽 ',
      requiresAgentMode: true,
      toneClass: recipeTone,
      paperPriority: 34,
      generalPriority: 64,
    },
    {
      id: 'skill-journal-catalog',
      category: 'recipe',
      label: '顶刊源目录',
      sublabel: '73 官方源',
      emoji: '📚',
      trigger: 'instant',
      prompt: '查看当前学科的精选顶刊源目录，并推荐可一键订阅的 A/B 级开放全文源。',
      requiresAgentMode: true,
      toneClass: recipeTone,
      paperPriority: 32,
      generalPriority: 70,
    },
    {
      id: 'skill-workspaces',
      category: 'recipe',
      label: '学科空间',
      sublabel: '查看/切换',
      emoji: '🗂️',
      trigger: 'instant',
      prompt: '列出当前所有科研空间并说明各空间状态。',
      requiresAgentMode: true,
      toneClass: recipeTone,
      paperPriority: 30,
      generalPriority: 54,
    },

    // --- 5. Notes & Reading Telemetry ---
    {
      id: 'skill-weekly-digest',
      category: 'notes',
      label: '本周周报',
      sublabel: '阅读复盘',
      emoji: '🗞️',
      trigger: 'instant',
      prompt: '生成本周研究简报',
      requiresAgentMode: true,
      toneClass: notesTone,
      paperPriority: 56,
      generalPriority: 88,
    },
    {
      id: 'skill-add-note',
      category: 'notes',
      label: '记一条笔记',
      sublabel: '#标签/双链',
      emoji: '✍️',
      trigger: 'prefill',
      prompt: '记一条笔记：',
      requiresAgentMode: true,
      toneClass: notesTone,
      paperPriority: 86,
      generalPriority: 60,
    },
    {
      id: 'skill-summarize-notes',
      category: 'notes',
      label: '汇总笔记',
      sublabel: '专题回顾',
      emoji: '📑',
      trigger: 'instant',
      prompt: '汇总我最近的笔记与摘录',
      requiresAgentMode: true,
      toneClass: notesTone,
      paperPriority: 50,
      generalPriority: 58,
    },
    {
      id: 'skill-profile',
      category: 'notes',
      label: '学习画像',
      sublabel: '收藏/进度',
      emoji: '🏅',
      trigger: 'instant',
      prompt: '查看我的收藏与学习进度',
      requiresAgentMode: true,
      toneClass: notesTone,
      paperPriority: 45,
      generalPriority: 56,
    },

    // --- 6. Studio Experimental Lab ---
    {
      id: 'skill-lab-list',
      category: 'lab',
      label: '实验工坊',
      sublabel: '扩展列表',
      emoji: '🧪',
      trigger: 'instant',
      prompt: '查看实验功能列表',
      requiresAgentMode: true,
      toneClass: labTone,
      paperPriority: 46,
      generalPriority: 86,
    },
    {
      id: 'skill-lab-pin-mindmap',
      category: 'lab',
      label: '钉选导图',
      sublabel: '存 Studio',
      emoji: '📌',
      trigger: 'instant',
      prompt:
        '请基于当前空间最新高分论文生成一张 mindmap 思维导图，并通过 manage_lab(action="upsert") 保存为 view_widget 钉选到 Studio 实验台。',
      requiresAgentMode: true,
      toneClass: labTone,
      paperPriority: 52,
      generalPriority: 78,
    },
    {
      id: 'skill-lab-rank-rule',
      category: 'lab',
      label: '自定排序',
      sublabel: '过滤规则',
      emoji: '⚡',
      trigger: 'instant',
      prompt:
        '帮我创建一个 filter_rank_rule 实验规则：把近 7 天内评分 >= 7 且含代码的条目加分 +1.5 并置顶。',
      requiresAgentMode: true,
      toneClass: labTone,
      paperPriority: 35,
      generalPriority: 65,
    },
    {
      id: 'skill-lab-workflow',
      category: 'lab',
      label: '工作流宏',
      sublabel: '多步串联',
      emoji: '🔗',
      trigger: 'instant',
      prompt:
        '帮我创建一个 workflow_macro 一键工作流：先搜索高分本地情报，再生成每周阅读统计简报。',
      requiresAgentMode: true,
      toneClass: labTone,
      paperPriority: 33,
      generalPriority: 61,
    },
  ];
}

/**
 * Filter bubbles for a selected category; `'recommended'` picks the top 8 context-aware skills.
 */
export function selectSkillBubblesForCategory(
  catalog: readonly AgentSkillBubble[],
  category: SkillCategoryId,
  ctx: AgentViewportContext,
  recommendedLimit = 8,
): AgentSkillBubble[] {
  if (category !== 'recommended') {
    return catalog.filter((item) => item.category === category);
  }
  const onPaper = Boolean(ctx.route.startsWith('/paper/') && ctx.activePaperId);
  return [...catalog]
    .sort((a, b) => {
      const pa = onPaper ? (a.paperPriority ?? 0) : (a.generalPriority ?? 0);
      const pb = onPaper ? (b.paperPriority ?? 0) : (b.generalPriority ?? 0);
      return pb - pa;
    })
    .slice(0, recommendedLimit);
}

/**
 * Merge a triggered skill prompt with any existing draft text already typed in the composer.
 * For `prefill` skills, if the user already typed a keyword (e.g. "Transformer"), auto-combine
 * into `"搜图：Transformer"` and execute immediately!
 */
export function resolveSkillExecution(
  skill: AgentSkillBubble,
  currentInput: string,
): { mode: 'send' | 'prefill'; text: string } {
  const draft = currentInput.trim();
  if (skill.trigger === 'instant') {
    return { mode: 'send', text: skill.prompt };
  }
  if (draft) {
    // User typed a keyword/URL first, then long-pressed Send to cast a skill on it!
    const combined = skill.prompt.endsWith(' ') || skill.prompt.endsWith('：')
      ? `${skill.prompt}${draft}`
      : `${skill.prompt} ${draft}`;
    return { mode: 'send', text: combined };
  }
  return { mode: 'prefill', text: skill.prompt };
}
