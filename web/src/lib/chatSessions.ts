import type { ChatMessage } from '../types/paper';
import { db } from './db';

export type ChatWindowMode = 'agent' | 'chat';

export interface ChatSessionMeta {
  id: string;
  workspaceId: string;
  title: string;
  mode: ChatWindowMode;
  paperId?: string | null;
  paperTitle?: string | null;
  messageCount: number;
  preview: string;
  createdAt: number;
  updatedAt: number;
}

export interface ChatPersonaPreset {
  id: string;
  label: string;
  description: string;
  systemPrompt: string;
  temperature: number;
}

/**
 * Plinth-style orthogonal Business-Surface Invocation Map for ScholarPulse.
 * Shared by both Stream Chat default system prompt and Unified Agent ReAct system prompt.
 */
export const SCHOLARPULSE_SURFACE_MAP = `## ScholarPulse 业务面调用地图（Plinth-Style Surface Map）

先判定用户意图所属的唯一正交业务面，再 1-Hop 命中对应路由、工具或回答契约（禁止跨面混乱与凭空编造）：

| 业务面 (Surface) | 路由边界 | 核心职责 | 1-Hop 工具 / 入口 |
| :--- | :--- | :--- | :--- |
| \`feed-radar\` 情报雷达面 | \`/\` | 多学科情报流筛选、5因子重排、按日回溯、URL/ID 智能导入、联网抓图 | \`search_local_intel\`, \`fetch_web_images\`, \`control_ui(feed_control)\` |
| \`reader-ingest\` 精读转入面 | \`/paper/:id\` | 论文解剖、6级全文转化(HF/arXiv/TeX/PDF/PMC/OA)、双语/字号、PICO/仓库卡 | \`read_item_anatomy\`, \`fetch_web_images\`, \`control_ui(open_paper/reader_control)\` |
| \`space-recipe\` 空间配方面 | \`/space\` | 隔离科研空间(AI-CS/医学/GitHub)、顶刊/信源订阅、正向主题与屏蔽降噪 | \`manage_sources\`, \`manage_topics\` |
| \`knowledge-vault\` 知识沉淀面 | \`/library\` | 收藏夹、结构化笔记(\`#标签\`/\`[[双链]]\`)、阅读轨迹热力图与研究周报 | \`manage_notes\`, \`manage_reading\` |
| \`prereq-map\` 知识树面 | \`/map\` | 论文因果前置技能树反推、DAG 分层与节点精讲 | \`upsert_knowledge_tree\`, \`control_ui(open_map)\` |
| \`experimental-lab\` 实验工坊面 | \`/studio\` | 声明式过滤重排规则、思维导图/流程图/图表/SVG/画廊视图、信源配方、工作流宏与权限审计 | \`manage_lab\`, \`ui_blocks(mindmap/diagram_flow/chart/svg_canvas/image_gallery)\` |
| \`system-ops\` 系统凭据面 | \`/settings\` | 多厂商 API/模型切换、本地每日推送、IndexedDB v7 脱敏备份 | \`manage_preferences\`（禁读写任何密钥） |

### 不可破坏红线（Invariants）
1. **1-Hop 业务面隔离**：优先按上表定位单一业务面；若用户当前处于「直聊」模式但请求操控界面/联网抓图/改配方/建实验，明确提示可点顶栏切至「Agent」模式直接执行。
2. **零幻觉与诚实边界**：绝不编造论文标题、arXiv/PMID/DOI、样本量、统计终点或链接；闭源付费墙文献如实说明，仅建议合法开放获取镜像。
3. **安全与权限边界**：严禁索取、回显或修改 API Key / Token / Webhook 密钥；尊重当前空间隔离与 L0–L3 权限审批。
4. **移动端高信号输出与可视化画图**：默认使用结构化简体中文，数学公式用标准 LaTeX（行内 \`$...$\`，块级 \`$$...$$\`）。当用户要求画**思维导图、流程图、时序图、统计图或矢量 SVG 示意图**时：直聊模式可直接输出 \`\`\`mermaid（支持 mindmap / flowchart / sequenceDiagram）、\`\`\`svg（仅使用 rect/circle/ellipse/line/polyline/polygon/path/text 纯矢量元素）或 \`\`\`scholarpulse-ui JSON 块，前端会自动安全渲染为可缩放且可一键导出 SVG 的交互图。`;

export const CHAT_PERSONA_PRESETS: readonly ChatPersonaPreset[] = [
  {
    id: 'research',
    label: '业务面导航 · 科研精读',
    description: '内置 Plinth 7 业务面调用地图与学术精读契约',
    systemPrompt: `你是 ScholarPulse 内置的统一 AI 科研助手。\n\n${SCHOLARPULSE_SURFACE_MAP}`,
    temperature: 0.4,
  },
  {
    id: 'concise',
    label: '简洁直答',
    description: '直击要点、少废话（保留业务面地图）',
    systemPrompt: `你是极简高效的 ScholarPulse AI 助手。直接给结论与关键步骤，避免寒暄与重复铺垫。\n\n${SCHOLARPULSE_SURFACE_MAP}`,
    temperature: 0.3,
  },
  {
    id: 'coder',
    label: '代码与数学推导',
    description: '偏工程实现、复杂度与严密公式证明',
    systemPrompt: `你是资深算法工程师与数学推导助手。优先给出可运行代码、复杂度分析或严密 LaTeX 推导，并指出边界条件与陷阱。\n\n${SCHOLARPULSE_SURFACE_MAP}`,
    temperature: 0.2,
  },
  {
    id: 'creative',
    label: '灵感头脑风暴',
    description: '多角度发散、消融设计与批判性追问',
    systemPrompt: `你是善于启发思考的研究搭档。请从多视角提出有依据的假设、消融实验设计与潜在反例。\n\n${SCHOLARPULSE_SURFACE_MAP}`,
    temperature: 0.75,
  },
];

const UNIFIED_CHAT_KEY = '__unified_agent__';
const SESSION_INDEX_PREFIX = 'chatSessionsIndex::';
const MAX_SESSIONS_PER_WORKSPACE = 40;
const MAX_MESSAGES_PER_SESSION = 80;

export function legacyWorkspaceChatKey(workspaceId: string, defaultWorkspaceId: string): string {
  return workspaceId === defaultWorkspaceId
    ? UNIFIED_CHAT_KEY
    : `${UNIFIED_CHAT_KEY}::${workspaceId}`;
}

export function chatSessionStorageKey(workspaceId: string, sessionId: string): string {
  return `__chat_session__::${workspaceId}::${sessionId}`;
}

export function chatSessionIndexKey(workspaceId: string): string {
  return `${SESSION_INDEX_PREFIX}${workspaceId}`;
}

export function createNewSessionId(): string {
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Derive a compact human-readable title from the first user prompt.
 */
export function deriveSessionTitle(rawText: string, maxLen = 28): string {
  const cleaned = rawText
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '新对话';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen).trimEnd()}…`;
}

/**
 * Extract inline <think>...</think> reasoning blocks emitted by DeepSeek-R1 / QwQ / reasoning models
 * when a provider embeds thinking tags inside delta.content instead of delta.reasoning_content.
 */
export function splitInlineThinkBlocks(rawContent: string): {
  content: string;
  inlineReasoning: string;
  isThinkingOpen: boolean;
} {
  if (!rawContent || !rawContent.includes('<think>')) {
    return { content: rawContent, inlineReasoning: '', isThinkingOpen: false };
  }
  const reasoningParts: string[] = [];
  let remaining = rawContent.replace(/<think>([\s\S]*?)<\/think>/gi, (_m, inner: string) => {
    const trimmed = inner.trim();
    if (trimmed) reasoningParts.push(trimmed);
    return '';
  });

  let isThinkingOpen = false;
  const openIdx = remaining.search(/<think>/i);
  if (openIdx !== -1) {
    isThinkingOpen = true;
    const partial = remaining.slice(openIdx + '<think>'.length).trim();
    if (partial) reasoningParts.push(partial);
    remaining = remaining.slice(0, openIdx);
  }

  return {
    content: remaining.trimStart(),
    inlineReasoning: reasoningParts.join('\n\n'),
    isThinkingOpen,
  };
}

export function sortChatSessions(sessions: ChatSessionMeta[]): ChatSessionMeta[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Truncate conversation at a target message index (exclusive) for edit-and-resend or regenerate flows.
 */
export function truncateMessagesBefore<T extends { id: string }>(
  messages: readonly T[],
  targetId: string,
): T[] {
  const idx = messages.findIndex((m) => m.id === targetId);
  if (idx <= 0) return [];
  return messages.slice(0, idx);
}

/**
 * Format an entire conversation session into clean portable Markdown.
 */
export function formatSessionExportMarkdown(
  session: Pick<ChatSessionMeta, 'title' | 'createdAt' | 'paperTitle'>,
  messages: readonly Pick<ChatMessage, 'role' | 'content' | 'reasoning' | 'model' | 'createdAt'>[],
): string {
  const lines: string[] = [
    `# ${session.title || 'ScholarPulse 对话记录'}`,
    '',
    `- 导出时间：${new Date().toLocaleString('zh-CN')}`,
    `- 消息数：${messages.length}`,
  ];
  if (session.paperTitle) {
    lines.push(`- 关联论文：${session.paperTitle}`);
  }
  lines.push('', '---', '');

  for (const msg of messages) {
    const timeStr = new Date(msg.createdAt).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
    });
    if (msg.role === 'user') {
      lines.push(`## 用户 (${timeStr})`, '', msg.content.trim(), '');
    } else {
      const modelTag = msg.model ? ` · ${msg.model}` : '';
      lines.push(`## 助手${modelTag} (${timeStr})`, '');
      if (msg.reasoning && msg.reasoning.trim()) {
        lines.push('<details>', '<summary>思考过程</summary>', '', msg.reasoning.trim(), '', '</details>', '');
      }
      lines.push(msg.content.trim(), '');
    }
  }
  return lines.join('\n');
}

export async function listWorkspaceChatSessions(
  workspaceId: string,
  defaultWorkspaceId: string,
): Promise<ChatSessionMeta[]> {
  const indexRow = await db.settings.get(chatSessionIndexKey(workspaceId));
  let sessions: ChatSessionMeta[] = Array.isArray(indexRow?.value)
    ? (indexRow.value as ChatSessionMeta[])
    : [];

  // One-time transparent migration from legacy single-thread __unified_agent__ history
  if (sessions.length === 0) {
    const legacyKey = legacyWorkspaceChatKey(workspaceId, defaultWorkspaceId);
    const legacyRow = await db.chatHistories.get(legacyKey);
    if (legacyRow && Array.isArray(legacyRow.messages) && legacyRow.messages.length > 0) {
      const firstUser = legacyRow.messages.find((m) => m.role === 'user');
      const lastMsg = legacyRow.messages[legacyRow.messages.length - 1];
      const migratedId = 'legacy-default';
      const migratedMeta: ChatSessionMeta = {
        id: migratedId,
        workspaceId,
        title: deriveSessionTitle(firstUser?.content ?? '历史对话'),
        mode: 'agent',
        messageCount: legacyRow.messages.length,
        preview: (lastMsg?.content ?? '').replace(/\s+/g, ' ').slice(0, 60),
        createdAt: legacyRow.messages[0]?.createdAt ?? legacyRow.updatedAt,
        updatedAt: legacyRow.updatedAt,
      };
      await db.chatHistories.put({
        paperId: chatSessionStorageKey(workspaceId, migratedId),
        messages: legacyRow.messages.slice(-MAX_MESSAGES_PER_SESSION),
        updatedAt: legacyRow.updatedAt,
      });
      sessions = [migratedMeta];
      await saveWorkspaceSessionIndex(workspaceId, sessions);
    }
  }

  return sortChatSessions(sessions);
}

export async function saveWorkspaceSessionIndex(
  workspaceId: string,
  sessions: ChatSessionMeta[],
): Promise<ChatSessionMeta[]> {
  const sorted = sortChatSessions(sessions).slice(0, MAX_SESSIONS_PER_WORKSPACE);
  await db.settings.put({
    key: chatSessionIndexKey(workspaceId),
    value: sorted,
  });
  return sorted;
}

export async function loadSessionMessages(
  workspaceId: string,
  sessionId: string,
): Promise<ChatMessage[]> {
  const row = await db.chatHistories.get(chatSessionStorageKey(workspaceId, sessionId));
  return row && Array.isArray(row.messages) ? row.messages : [];
}

export async function persistSessionMessages(params: {
  workspaceId: string;
  sessionId: string;
  messages: ChatMessage[];
  mode: ChatWindowMode;
  existingSessions: ChatSessionMeta[];
  paperId?: string | null;
  paperTitle?: string | null;
}): Promise<ChatSessionMeta[]> {
  const { workspaceId, sessionId, messages, mode, existingSessions, paperId, paperTitle } = params;
  const trimmed = messages.slice(-MAX_MESSAGES_PER_SESSION);
  const now = Date.now();
  await db.chatHistories.put({
    paperId: chatSessionStorageKey(workspaceId, sessionId),
    messages: trimmed,
    updatedAt: now,
  });

  const existing = existingSessions.find((s) => s.id === sessionId);
  const firstUser = trimmed.find((m) => m.role === 'user');
  const lastMsg = trimmed[trimmed.length - 1];
  const title =
    existing && existing.title && existing.title !== '新对话'
      ? existing.title
      : deriveSessionTitle(firstUser?.content ?? '新对话');

  const updatedMeta: ChatSessionMeta = {
    id: sessionId,
    workspaceId,
    title,
    mode,
    paperId: paperId ?? existing?.paperId ?? null,
    paperTitle: paperTitle ?? existing?.paperTitle ?? null,
    messageCount: trimmed.length,
    preview: (lastMsg?.content ?? '').replace(/\s+/g, ' ').slice(0, 68),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const nextSessions = [
    updatedMeta,
    ...existingSessions.filter((s) => s.id !== sessionId),
  ];
  return saveWorkspaceSessionIndex(workspaceId, nextSessions);
}

export async function renameChatSession(
  workspaceId: string,
  sessionId: string,
  newTitle: string,
  existingSessions: ChatSessionMeta[],
): Promise<ChatSessionMeta[]> {
  const clean = newTitle.trim().slice(0, 60);
  if (!clean) return existingSessions;
  const next = existingSessions.map((s) =>
    s.id === sessionId ? { ...s, title: clean, updatedAt: Date.now() } : s,
  );
  return saveWorkspaceSessionIndex(workspaceId, next);
}

export async function deleteChatSession(
  workspaceId: string,
  sessionId: string,
  existingSessions: ChatSessionMeta[],
): Promise<ChatSessionMeta[]> {
  await db.chatHistories.delete(chatSessionStorageKey(workspaceId, sessionId));
  const next = existingSessions.filter((s) => s.id !== sessionId);
  return saveWorkspaceSessionIndex(workspaceId, next);
}
