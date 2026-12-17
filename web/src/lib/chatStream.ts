import type { ByokSettings, ChatMessage, PaperItem } from '../types/paper';
import { selectRelevantContext } from './paperAnatomy';
import { streamChatCompletion, testByokConnection } from './llmClient';

export { testByokConnection };

export function buildPaperSystemPrompt(
  paper: PaperItem,
  markdownBody: string,
  userQuery = '',
): string {
  const context = selectRelevantContext(paper, markdownBody, userQuery, 14000);
  return [
    '你是 HF PaperPulse 的 AI 论文精读助手。请基于以下按章节筛选的论文精读卡、方法与实验正文，使用清晰、严谨的中文回答读者提问；若涉及论文未提及的细节请明确说明。',
    '',
    context,
  ].join('\n');
}

export async function streamPaperChat(params: {
  config: ByokSettings;
  systemPrompt: string;
  history: ChatMessage[];
  signal?: AbortSignal;
  onToken: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
}): Promise<{ content: string; reasoning: string }> {
  const { config, systemPrompt, history, signal, onToken, onReasoning } = params;
  return streamChatCompletion({
    config,
    signal,
    onToken,
    onReasoning,
    messages: [
      { role: 'system', content: systemPrompt },
      ...history.map((m) => ({ role: m.role, content: m.content })),
    ],
  });
}
