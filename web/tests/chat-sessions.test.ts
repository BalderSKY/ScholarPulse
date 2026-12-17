import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHAT_PERSONA_PRESETS,
  SCHOLARPULSE_SURFACE_MAP,
  deriveSessionTitle,
  formatSessionExportMarkdown,
  sortChatSessions,
  splitInlineThinkBlocks,
  truncateMessagesBefore,
  type ChatSessionMeta,
} from '../src/lib/chatSessions.ts';

test('deriveSessionTitle strips code fences, collapses whitespace, and caps length cleanly', () => {
  assert.equal(deriveSessionTitle('   '), '新对话');
  assert.equal(deriveSessionTitle('解释 Transformer 的注意力机制'), '解释 Transformer 的注意力机制');
  const fenced = '帮我看看这段代码 ```python\nprint(123)\n``` 哪里有 bug 为什么会越界崩溃呢请问一下';
  const title = deriveSessionTitle(fenced, 20);
  assert.ok(!title.includes('print(123)'));
  assert.ok(title.endsWith('…'));
  assert.ok(title.length <= 21);
});

test('splitInlineThinkBlocks handles closed, streaming-open, and plain responses accurately', () => {
  const plain = splitInlineThinkBlocks('直接给出最终回答');
  assert.equal(plain.content, '直接给出最终回答');
  assert.equal(plain.inlineReasoning, '');
  assert.equal(plain.isThinkingOpen, false);

  const closed = splitInlineThinkBlocks('<think>先推导公式 $a^2+b^2=c^2$</think>\n\n结论是勾股定理。');
  assert.equal(closed.inlineReasoning, '先推导公式 $a^2+b^2=c^2$');
  assert.equal(closed.content, '结论是勾股定理。');
  assert.equal(closed.isThinkingOpen, false);

  const streamingOpen = splitInlineThinkBlocks('<think>正在一步步分析注意力复杂度...');
  assert.equal(streamingOpen.inlineReasoning, '正在一步步分析注意力复杂度...');
  assert.equal(streamingOpen.content, '');
  assert.equal(streamingOpen.isThinkingOpen, true);
});

test('truncateMessagesBefore and sortChatSessions support branching and recency ordering', () => {
  const msgs = [
    { id: 'u1', role: 'user' },
    { id: 'a1', role: 'assistant' },
    { id: 'u2', role: 'user' },
    { id: 'a2', role: 'assistant' },
  ];
  assert.deepEqual(
    truncateMessagesBefore(msgs, 'u2').map((m) => m.id),
    ['u1', 'a1'],
  );
  assert.deepEqual(truncateMessagesBefore(msgs, 'u1'), []);

  const sessions: ChatSessionMeta[] = [
    {
      id: 's1',
      workspaceId: 'ai-cs',
      title: '旧对话',
      mode: 'chat',
      messageCount: 2,
      preview: 'old',
      createdAt: 1000,
      updatedAt: 2000,
    },
    {
      id: 's2',
      workspaceId: 'ai-cs',
      title: '新对话',
      mode: 'agent',
      messageCount: 4,
      preview: 'new',
      createdAt: 1500,
      updatedAt: 5000,
    },
  ];
  assert.deepEqual(
    sortChatSessions(sessions).map((s) => s.id),
    ['s2', 's1'],
  );
});

test('formatSessionExportMarkdown exports user/assistant turns, model tag, and collapsible reasoning', () => {
  const md = formatSessionExportMarkdown(
    { title: 'FlashMLA 精读', createdAt: 1700000000000, paperTitle: 'FlashMLA' },
    [
      { role: 'user', content: 'MLA 相比 GQA 省了什么？', createdAt: 1700000001000 },
      {
        role: 'assistant',
        content: '通过低秩联合压缩 KV 投影大幅降低 KV Cache 显存。',
        reasoning: '先回忆 DeepSeek-V2 的 MLA 矩阵分解维度...',
        model: 'gemini-3.8-flash',
        createdAt: 1700000005000,
      },
    ],
  );
  assert.match(md, /# FlashMLA 精读/);
  assert.match(md, /关联论文：FlashMLA/);
  assert.match(md, /gemini-3\.8-flash/);
  assert.match(md, /<summary>思考过程<\/summary>/);
  assert.match(md, /低秩联合压缩/);

  assert.ok(CHAT_PERSONA_PRESETS.length >= 4);
  for (const surface of [
    'feed-radar',
    'reader-ingest',
    'space-recipe',
    'knowledge-vault',
    'prereq-map',
    'experimental-lab',
    'system-ops',
  ]) {
    assert.ok(SCHOLARPULSE_SURFACE_MAP.includes(surface), `Surface map must include ${surface}`);
  }
  for (const p of CHAT_PERSONA_PRESETS) {
    assert.ok(p.systemPrompt.includes('feed-radar'), `${p.id} must embed ScholarPulse Surface Map`);
    assert.ok(p.temperature >= 0 && p.temperature <= 1);
  }
});
