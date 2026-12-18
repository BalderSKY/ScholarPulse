import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, gzipSync } from 'node:zlib';

import {
  completeJsonWithFallback,
  DEFAULT_MAGPIE_BASE_URL,
  extractJsonFromLlmText,
  fetchAvailableModels,
  formatContextLength,
  groupGatewayModels,
  hasLlmConfigured,
  isLocalLlmGatewayUrl,
  normalizeChatEndpoint,
  normalizeModelsEndpoint,
  parseLlmJson,
  pickPreferredMagpieModel,
  streamChatCompletion,
} from '../src/lib/llmClient.ts';
import {
  collectSectionPriorityHashes,
  collectTocHeadingHashes,
  findActiveHeadingId,
  formatReadableZhText,
  isValidTranslationText,
  mergePriorityTranslationQueue,
  parseGoogleBatchTranslateResponse,
  parseMarkdownBlocks,
  postProcessAcademicZh,
  protectInlineTokens,
  protectInlineTokensXml,
  resetFreeNmtCooldowns,
  restoreInlineTokens,
  restoreInlineTokensXml,
  sanitizeTranslatedText,
  sanitizeTranslationMap,
  splitLongParagraphIntoChunks,
  stripMarkdownPrefix,
  translateBlocksWithFreeNmt,
} from '../src/lib/bilingual.ts';
import { extractTocHeadings } from '../src/lib/markdown.ts';
import { extractPaperAnatomy, selectRelevantContext } from '../src/lib/paperAnatomy.ts';
import { titleTokenSimilarity } from '../src/lib/academicSearch.ts';
import { computeReadyNodeIds, sanitizeAndDeduplicateDag } from '../src/lib/prereqAgent.ts';
import { DEFAULT_READER_PREFS, redactSettingsForExport } from '../src/lib/db.ts';
import {
  localizeResearcherRankTitle,
  localizeWorkspaceName,
  normalizeAppLanguage,
  pickLocalized,
} from '../src/lib/i18n.ts';
import { proxyPostText, proxyPushHttpRequest } from '../src/lib/nativeBridge.ts';
import {
  buildOrganizedFeedTags,
  normalizeFeedTagKey,
  paperMatchesSelectedTag,
  resolveFullTextCapability,
} from '../src/lib/feedTags.ts';
import { buildLegalOaMirrorSites } from '../src/ingestion/oaMirrors.ts';
import { discoverLegalOaMirrors } from '../src/ingestion/oaDiscovery.ts';
import {
  createDefaultAggregatorConfig,
  isAggregatorActive,
  resolveAggregatorPriority,
} from '../src/ingestion/aggregatorConfig.ts';
import { formatStructuredTextToNativeMarkdown } from '../src/ingestion/ingestionEngine.ts';
import { getInitialTheme } from '../src/lib/theme.ts';
import {
  extractCitationPdfUrl,
  isPollutedOrStubMarkdown,
  looksLikeHtmlFallback,
  resolveEffectiveCachedDate,
  resolvePreprintBaseUrl,
} from '../src/lib/dataClient.ts';
import {
  extractReadableWebArticleMarkdown,
  fetchLivePaperContent,
} from '../src/lib/hfLiveClient.ts';
import {
  convertLatexSourceToMarkdown,
  extractMainTexFromArchive,
  hasPdfMagic,
} from '../src/lib/texToMarkdown.ts';
import {
  extractMarkdownFromPdfBytes,
  extractPdfWithDiagnostics,
  parseToUnicodeCMap,
} from '../src/lib/pdfToMarkdown.ts';
import {
  buildLocalTagAffinity,
  computeWeightedScore,
  RANKING_PRESETS,
} from '../src/lib/ranking.ts';
import {
  classifyVideoUrl,
  decodeHtmlEntities,
  normalizeRichMediaMarkdown,
  parseVideoBlock,
  recoverBareLatexMath,
  resolveRepoAssetUrl,
} from '../src/lib/mediaMarkdown.ts';
import {
  consumePendingFeedControl,
  dispatchAgentUiCommand,
  getAgentViewportContext,
  updateAgentViewportContext,
} from '../src/lib/agentUiBus.ts';
import { parseOfflineDeterministicPlan } from '../src/lib/unifiedAgent.ts';
import type { IndexPaperSummary, KnowledgeEdge, KnowledgeNode, PaperItem } from '../src/types/paper.ts';

test('llmClient strips <think> blocks and markdown code fences before JSON.parse', () => {
  const raw = `<think>Let me analyze the prerequisites carefully.</think>
Here is the structured output:
\`\`\`json
{"nodes": [{"id": "n1", "type": "concept"}], "edges": []}
\`\`\`
Hope this helps!`;

  const extracted = extractJsonFromLlmText(raw);
  assert.ok(extracted.startsWith('{') && extracted.endsWith('}'));
  const parsed = parseLlmJson<{ nodes: Array<{ id: string }> }>(raw);
  assert.equal(parsed.nodes.length, 1);
  assert.equal(parsed.nodes[0].id, 'n1');
});

test('parseMarkdownBlocks computes identical headingId anchors to extractTocHeadings', () => {
  const md = [
    '# Paper Title',
    '',
    '## 1. Introduction',
    'Intro paragraph.',
    '',
    '### 2.1 Attention & Relevance Scoring',
    'Method details.',
    '',
    '## 3. Experimental Results',
    'Table details.',
    '',
    '## 3. Experimental Results',
    'Duplicate heading check.',
  ].join('\n');

  const toc = extractTocHeadings(md);
  const blocks = parseMarkdownBlocks(md).filter((b) => b.headingId);

  assert.equal(blocks.length, toc.length);
  for (let i = 0; i < toc.length; i += 1) {
    assert.equal(blocks[i].headingId, toc[i].id);
  }
});

test('paperAnatomy extracts Method/Experiments, math, and real arXiv references', () => {
  const paper: PaperItem = {
    id: '2612.99999',
    date: '2026-12-08',
    title_en: 'TestAgent: Verified Memory Routing',
    title_zh: 'TestAgent：验证记忆路由',
    authors: ['Alice'],
    published_at: null,
    metrics: { upvotes: 10, github_stars: 50, relevance_score: 9.0 },
    links: {
      hf_url: 'https://huggingface.co/papers/2612.99999',
      arxiv_url: 'https://arxiv.org/abs/2612.99999',
      pdf_url: 'https://arxiv.org/pdf/2612.99999.pdf',
      github_repo: null,
      project_page: null,
    },
    tags: ['Memory', 'AI Agent'],
    hf_ai_summary: null,
    study_card: {
      one_liner_zh: '测试卡片',
      pain_point: '上下文遗忘',
      core_method: ['MemGraph 路由'],
      key_results: '+12% accuracy',
      limitations: '需要更多算力',
      why_read: '测试必读',
    },
    content_source: 'hf_md',
    content_path: 'content/2612.99999.md',
  };

  const filler = 'Filler introduction paragraph about background history. '.repeat(260);
  const md = [
    '# TestAgent: Verified Memory Routing',
    '## 1. Introduction',
    filler,
    '## 2. Method Architecture',
    'We build MemGraph routing with KV-Cache compaction using $\\alpha_t = \\text{softmax}(Q K^T / \\sqrt{d})$.',
    'Building on ReAct (arXiv:2210.03629) and MemGPT (https://arxiv.org/abs/2310.08560).',
    '## 3. Experiments',
    'On SWE-bench our VerifiedRouter improves pass@1 from 41.0% to 53.2%.',
    '## References',
    '[1] Shunyu Yao et al. "ReAct: Synergizing Reasoning and Acting in Language Models." arXiv:2210.03629, 2022.',
    '[2] Charles Packer et al. "MemGPT: Towards LLMs as Operating Systems." 2023.',
  ].join('\n\n');

  const anatomy = extractPaperAnatomy(paper, md);
  assert.ok(anatomy.citedArxivIds.includes('2210.03629'));
  assert.ok(anatomy.citedArxivIds.includes('2310.08560'));
  assert.ok(anatomy.references.length >= 2);
  assert.ok(anatomy.mathSnippets.length >= 1);
  assert.ok(anatomy.methodExcerpt.includes('MemGraph'));
  assert.ok(anatomy.experimentExcerpt.includes('53.2%'));

  // Section-aware context keeps Method + Experiments even when Introduction is >14k chars
  const ctx = selectRelevantContext(paper, md, 'SWE-bench pass@1', 12000);
  assert.ok(ctx.includes('MemGraph'));
  assert.ok(ctx.includes('53.2%'));
});

test('prereqAgent breaks cycles, deduplicates by arxivId, and computes ready next-step nodes', () => {
  const nodes: KnowledgeNode[] = [
    {
      id: 'target:1',
      type: 'target',
      depth: 0,
      title_zh: '目标论文',
      title_en: 'Target Paper',
      summary: 's',
      prerequisite_why: 'w',
      tags: [],
      verificationStatus: 'local',
    },
    {
      id: 'p1',
      type: 'paper',
      depth: 1,
      title_zh: 'ReAct',
      title_en: 'ReAct',
      summary: 's',
      prerequisite_why: 'w',
      tags: [],
      arxivId: '2210.03629',
      verificationStatus: 'verified',
    },
    {
      id: 'p1-dup',
      type: 'paper',
      depth: 2,
      title_zh: 'ReAct Duplicate',
      title_en: 'ReAct Duplicate',
      summary: 's',
      prerequisite_why: 'w',
      tags: [],
      arxivId: '2210.03629',
      verificationStatus: 'unverified',
    },
    {
      id: 'c1',
      type: 'concept',
      depth: 2,
      title_zh: '思维链',
      title_en: 'Chain of Thought',
      summary: 's',
      prerequisite_why: 'w',
      tags: [],
      verificationStatus: 'concept',
    },
  ];
  const edges: KnowledgeEdge[] = [
    { from: 'c1', to: 'p1', relation: 'builds_on', label: '前置', causal_note: 'n' },
    { from: 'p1-dup', to: 'target:1', relation: 'builds_on', label: '直接前置', causal_note: 'n' },
    // Malicious cycle edge: target -> c1
    { from: 'target:1', to: 'c1', relation: 'builds_on', label: '环', causal_note: 'cycle' },
  ];

  const dag = sanitizeAndDeduplicateDag(nodes, edges);
  assert.equal(dag.nodes.length, 3);
  assert.equal(dag.edges.length, 2);
  assert.equal(dag.edges.some((e) => e.from === 'target:1' && e.to === 'c1'), false);

  // Initially only c1 (no incoming prereqs) is ready
  const ready0 = computeReadyNodeIds(dag.nodes, dag.edges, []);
  assert.deepEqual(Array.from(ready0), ['c1']);

  // Once c1 is mastered, p1 becomes ready!
  const ready1 = computeReadyNodeIds(dag.nodes, dag.edges, ['c1']);
  assert.deepEqual(Array.from(ready1), ['p1']);
});

test('academicSearch titleTokenSimilarity separates real matches from hallucinations', () => {
  const match = titleTokenSimilarity(
    'ReAct: Synergizing Reasoning and Acting in Language Models',
    'ReAct: Synergizing Reasoning and Acting in Language Models',
  );
  const mismatch = titleTokenSimilarity(
    'ReAct: Synergizing Reasoning and Acting in Language Models',
    'Quantum Chromodynamics Lattice Simulations in 2025',
  );
  assert.ok(match >= 0.9);
  assert.ok(mismatch < 0.2);
});

test('redactSettingsForExport strips BYOK apiKey unless explicitly opted in', () => {
  const settings = [
    { key: 'byok', value: { apiBaseUrl: 'https://api.openai.com/v1', apiKey: 'dummy-test-key-value', model: 'gpt-4o-mini' } },
    { key: 'deepl', value: { apiKey: 'dummy-deepl-test-key:fx' } },
    { key: 'readerPrefs', value: { theme: 'oled' } },
  ];

  const redacted = redactSettingsForExport(settings, false);
  const redactedByok = redacted.find((r) => r.key === 'byok')?.value as { apiKey: string; model: string };
  const redactedDeepL = redacted.find((r) => r.key === 'deepl')?.value as { apiKey: string };
  assert.equal(redactedByok.apiKey, '');
  assert.equal(redactedByok.model, 'gpt-4o-mini');
  assert.equal(redactedDeepL.apiKey, '');

  const optedIn = redactSettingsForExport(settings, true);
  const optedByok = optedIn.find((r) => r.key === 'byok')?.value as { apiKey: string };
  const optedDeepL = optedIn.find((r) => r.key === 'deepl')?.value as { apiKey: string };
  assert.equal(optedByok.apiKey, 'dummy-test-key-value');
  assert.equal(optedDeepL.apiKey, 'dummy-deepl-test-key:fx');
});

test('bilingual XML protection, markdown prefix stripping, and academic term post-processing', () => {
  const { prefix, body } = stripMarkdownPrefix('## 2.1 Attention when x < y & $O(n^2)$');
  assert.equal(prefix, '## ');
  const prot = protectInlineTokensXml(body);
  assert.ok(prot.masked.includes('&lt;'));
  assert.ok(prot.masked.includes('&amp;'));
  assert.ok(prot.masked.includes('<x id="0"/>'));
  const restored = restoreInlineTokensXml('2.1 当 x &lt; y &amp; <x id="0"/> 时的注意力', prot.tokens);
  assert.equal(restored, '2.1 当 x < y & $O(n^2)$ 时的注意力');
  assert.equal(postProcessAcademicZh('降低 63% 代币使用量，节省 100 个代币'), '降低 63% token 使用量，节省 100 个 token');
});

test('long paragraphs split into sentence-aligned chunks, protect citation URLs, and format readable Chinese', () => {
  const longPara = [
    'Training acceleration and distributed systems have produced mature techniques covering compute, memory, and communication [[16](https://arxiv.org/html/2611.25460#bib.bib16), [23](https://arxiv.org/html/2611.25460#bib.bib23)].',
    'At the distributed level, Megatron-LM [[47](https://arxiv.org/html/2611.25460#bib.bib47)] introduced tensor parallelism while ZeRO [[44](https://arxiv.org/html/2611.25460#bib.bib44)] eliminated redundant optimizer states across GPUs.',
    'FlashAttention (see Fig. 2 and Dao et al. 2023) further reordered attention IO so intermediate matrices stay in SRAM with $O(N)$ memory complexity.',
    'Together these innovations reduce end-to-end training wall-clock time by over 4.2x without sacrificing convergence stability on multi-billion parameter models.',
  ].join(' ');

  const chunks = splitLongParagraphIntoChunks(longPara, 420);
  assert.ok(chunks.length >= 2, `Expected >=2 chunks, got ${chunks.length}`);
  assert.ok(chunks.every((c) => !c.endsWith('et al.') && !c.endsWith('Fig.')));
  assert.equal(chunks.join(' '), longPara);

  // Citation links stay protected in both XML (DeepL) and bracket (Free NMT) modes
  const xmlProt = protectInlineTokensXml(chunks[0]);
  assert.equal(xmlProt.masked.includes('https://arxiv.org'), false);
  assert.equal(restoreInlineTokensXml(xmlProt.masked, xmlProt.tokens), chunks[0]);

  const nmtProt = protectInlineTokens(chunks[0]);
  assert.equal(nmtProt.masked.includes('https://arxiv.org'), false);
  assert.equal(restoreInlineTokens(nmtProt.masked, nmtProt.tokens), chunks[0]);

  // Cached broken Chinese full-width link punctuation repairs automatically and long zh breaks into sub-paragraphs
  const longZh =
    '训练加速与分布式系统已经形成了覆盖计算、显存与通信的成熟优化体系[[16]（https://arxiv.org/html/2611.25460#bib.bib16）]。' +
    '在分布式层面，Megatron-LM 引入了张量与流水线并行策略以突破单卡显存墙。' +
    '与此同时，ZeRO 通过在数据并行组内分片优化器状态与梯度，大幅消除了冗余内存占用。' +
    'FlashAttention 进一步重构了注意力算子的片上访存顺序，使中间矩阵无需落盘到 HBM。' +
    '上述多项系统优化叠加后，在数十亿参数规模的模型训练中将端到端耗时缩短四倍以上，且未牺牲收敛稳定性。';
  const formatted = formatReadableZhText(longZh, 'paragraph');
  assert.ok(formatted.includes('[[16](https://arxiv.org/html/2611.25460#bib.bib16)]'));
  assert.ok(formatted.includes('\n\n'), 'Long Chinese paragraph should split into readable visual sub-paragraphs');

  // Giant bibliography list is skipped from auto-translation
  const bibLines = Array.from(
    { length: 30 },
    (_, i) => `* [${i + 1}] Author Name ${i + 1}. A Very Long Academic Paper Title About Distributed Machine Learning Systems and Evaluation Benchmarks. arXiv preprint arXiv:2501.${String(10000 + i)}, 2025.`,
  ).join('\n');
  const parsedBib = parseMarkdownBlocks(bibLines);
  assert.equal(parsedBib.length, 1);
  assert.equal(parsedBib[0].kind, 'list');
  assert.equal(parsedBib[0].translatable, false);
});

test('parseMarkdownBlocks skips authors, institutions, scraper metadata, acknowledgments, and references', () => {
  const md = [
    'Title: Demo Paper',
    '',
    'URL Source: https://arxiv.org/html/2611.99999',
    '',
    'Published Time: Wed, 02 Dec 2026 03:21:46 GMT',
    '',
    'Markdown Content:',
    'Willi Poh ††thanks: Equal contribution. Kevin Rösch Affiliation: FZI Research Center for Information Technology Email: kevin@fzi.de',
    '',
    'Zihao He Songhua Liu∗',
    '',
    'School of Artificial Intelligence, Shanghai Jiao Tong University',
    '',
    '![Image 1: [Uncaptioned image]](https://arxiv.org/html/2611.99999/teaser.png)',
    '',
    '###### Abstract',
    '',
    'We propose a novel graph compaction method that improves long-horizon coding agent accuracy by 7.6 percentage points.',
    '',
    'Official page: <https://example.org/demo>',
    '',
    '††footnotetext: †Corresponding authors.',
    '',
    '## 1 Introduction',
    '',
    'Long-horizon agents accumulate massive logs across dozens of tool calls.',
    '',
    '## Acknowledgments',
    '',
    'This work was supported by National Science Foundation Grant 12345.',
    '',
    '## 9 Authors',
    '',
    'Zeyu Zhang, Xianghao Kong, Songlin Yang',
    '',
    '## References',
    '',
    '* [1] Alice Smith. Demo reference. 2024.',
    '',
    '## Appendix A Additional Details',
    '',
    'We evaluate additional hyperparameter sweeps across three benchmarks.',
  ].join('\n');

  const blocks = parseMarkdownBlocks(md);
  const translatableTexts = blocks.filter((b) => b.translatable).map((b) => b.raw);

  // Body sections & Appendix prose ARE translated
  assert.ok(translatableTexts.some((t) => t.includes('We propose a novel graph compaction method')));
  assert.ok(translatableTexts.some((t) => t.includes('Long-horizon agents accumulate massive logs')));
  assert.ok(translatableTexts.some((t) => t.includes('We evaluate additional hyperparameter sweeps')));

  // Authors, institutions, emails, URLs, footnotes, scraper artifacts, Acknowledgments, Authors, References are NOT translated
  assert.equal(translatableTexts.some((t) => t.includes('Willi Poh')), false);
  assert.equal(translatableTexts.some((t) => t.includes('Zihao He')), false);
  assert.equal(translatableTexts.some((t) => t.includes('Shanghai Jiao Tong University')), false);
  assert.equal(translatableTexts.some((t) => t.includes('URL Source:')), false);
  assert.equal(translatableTexts.some((t) => t.includes('Official page:')), false);
  assert.equal(translatableTexts.some((t) => t.includes('Corresponding authors')), false);
  assert.equal(translatableTexts.some((t) => t.includes('National Science Foundation')), false);
  assert.equal(translatableTexts.some((t) => t.includes('Zeyu Zhang')), false);
  assert.equal(translatableTexts.some((t) => t.includes('Alice Smith')), false);
  assert.equal(translatableTexts.some((t) => t.includes('teaser.png')), false);
});

test('client ranking engine re-scores items dynamically across presets and local tag affinity', () => {
  const resonantItem: IndexPaperSummary = {
    id: '2612.11111',
    date: '2026-12-08',
    item_type: 'paper',
    sources: ['hf', 'arxiv', 'hn'],
    source_label: 'HuggingFace',
    score_breakdown: {
      total: 8.4,
      resonance: 9.5,
      popularity: 8.8,
      topic_match: 7.0,
      freshness: 9.0,
      authority: 7.5,
      llm_score: null,
      why_recommended: '跨源共振(HF+arXiv+HN)',
    },
    title_en: 'Resonant Paper',
    title_zh: '跨源爆款论文',
    authors: ['Alice'],
    published_at: '2026-12-08T01:00:00Z',
    metrics: { upvotes: 90, github_stars: 400, relevance_score: 8.4, hn_points: 250, source_count: 3 },
    links: { hf_url: 'https://huggingface.co/papers/2612.11111', arxiv_url: 'https://arxiv.org/abs/2612.11111', pdf_url: 'https://arxiv.org/pdf/2612.11111.pdf', github_repo: null, project_page: null },
    tags: ['AI Agent'],
    one_liner_zh: '跨源爆款',
    content_source: 'hf_md',
    content_path: 'content/2612.11111.md',
  };

  const nicheAcademic: IndexPaperSummary = {
    ...resonantItem,
    id: '2612.22222',
    sources: ['arxiv'],
    score_breakdown: {
      total: 7.6,
      resonance: 3.2,
      popularity: 3.5,
      topic_match: 9.9,
      freshness: 8.0,
      authority: 9.8,
      llm_score: null,
      why_recommended: '深度主题匹配',
    },
    metrics: { upvotes: 5, github_stars: 0, relevance_score: 7.6, source_count: 1 },
    tags: ['Coding Agent'],
  };

  const resonancePreset = RANKING_PRESETS.find((p) => p.id === 'resonance')!.weights;
  const academicPreset = RANKING_PRESETS.find((p) => p.id === 'academic')!.weights;

  assert.ok(
    computeWeightedScore(resonantItem, resonancePreset) >
      computeWeightedScore(nicheAcademic, resonancePreset),
  );

  // Under academic preset + Coding Agent bookmark affinity, nicheAcademic rises sharply
  const affinity = buildLocalTagAffinity(['Coding Agent'], []);
  const academicScoreNiche = computeWeightedScore(nicheAcademic, academicPreset, affinity);
  const resonanceScoreNiche = computeWeightedScore(nicheAcademic, resonancePreset);
  assert.ok(academicScoreNiche > resonanceScoreNiche + 1.5);
});

test('mediaMarkdown converts GitHub HTML videos/images, resolves relative repo assets, and detects video blocks', () => {
  const repo = 'https://github.com/zhayujie/CowAgent';
  assert.equal(
    resolveRepoAssetUrl('./images/demo.png', repo),
    'https://raw.githubusercontent.com/zhayujie/CowAgent/HEAD/images/demo.png',
  );

  const rawMd = [
    '<p align="center"><img src="assets/logo.png" alt="Logo" width="420" /></p>',
    '',
    '<p align="center"><video src="https://github.com/user-attachments/assets/8625a19f-615c-4343-8be8-3707ce4d4d4e" controls muted playsinline></video></p>',
    '',
    'https://omp.sh/clips/dap.mp4',
    '',
    'https://www.bilibili.com/video/BV11FEb66EXG/',
    '',
    'https://youtu.be/dQw4w9WgXcQ',
    '',
    '```html',
    '<video src="should-stay-inside-code-block.mp4"></video>',
    '```',
  ].join('\n');

  const normalized = normalizeRichMediaMarkdown(rawMd, repo);
  assert.ok(normalized.includes('![Logo](https://raw.githubusercontent.com/zhayujie/CowAgent/HEAD/assets/logo.png)'));
  assert.ok(normalized.includes(':::video[https://github.com/user-attachments/assets/8625a19f-615c-4343-8be8-3707ce4d4d4e]'));
  assert.ok(normalized.includes('<video src="should-stay-inside-code-block.mp4"></video>'));

  const blocks = parseMarkdownBlocks(rawMd, repo);
  const videos = blocks.filter((b) => b.kind === 'video');
  assert.equal(videos.length, 4);
  assert.ok(videos.every((v) => v.translatable === false));

  assert.equal(parseVideoBlock(videos[0].raw)?.provider, 'github_asset');
  assert.equal(parseVideoBlock(videos[1].raw)?.provider, 'direct');
  assert.equal(parseVideoBlock(videos[2].raw)?.provider, 'bilibili');
  assert.equal(classifyVideoUrl('https://youtu.be/dQw4w9WgXcQ')?.provider, 'youtube');
});

test('unifiedAgent deterministic UI planner and agentUiBus handoff work cleanly offline', () => {
  updateAgentViewportContext({ route: '/', activePaperId: null, activeChannel: 'paper' });
  assert.equal(getAgentViewportContext().route, '/');

  const plan = parseOfflineDeterministicPlan(
    '切开源频道按跨源爆款排，看近30天，切护眼纯中文',
    getAgentViewportContext(),
  );
  assert.equal(plan.length, 2);
  assert.equal(plan[0].tool, 'control_ui');
  assert.equal(plan[0].args.theme, 'sepia');
  assert.equal(plan[0].args.bilingualMode, 'zh');
  assert.equal(plan[1].tool, 'control_ui');
  assert.equal(plan[1].args.itemType, 'repo');
  assert.equal(plan[1].args.rankingPreset, 'resonance');
  assert.equal(plan[1].args.timeTab, 'month');

  const paperSearchPlan = parseOfflineDeterministicPlan(
    '看近30天搜 Agent 论文',
    getAgentViewportContext(),
  );
  assert.equal(paperSearchPlan.length, 2);
  assert.equal(paperSearchPlan[0].tool, 'search_local_intel');
  assert.equal(paperSearchPlan[0].args.itemType, 'paper');
  assert.equal(paperSearchPlan[0].args.query, 'Agent');
  assert.equal(paperSearchPlan[1].tool, 'control_ui');
  assert.equal(paperSearchPlan[1].args.itemType, 'paper');
  assert.equal(paperSearchPlan[1].args.timeTab, 'month');
  assert.equal(paperSearchPlan[1].args.search, 'Agent');

  dispatchAgentUiCommand({
    type: 'feed_control',
    payload: { itemType: 'repo', rankingPreset: 'resonance' },
    label: '首页呈现：开源 · 跨源爆款',
  });
  const pending = consumePendingFeedControl();
  assert.equal(pending?.itemType, 'repo');
  assert.equal(pending?.rankingPreset, 'resonance');
  assert.equal(consumePendingFeedControl(), null);
});

test('mediaMarkdown strips HTML comments/tags, converts HTML tables & headings, preserves inline sub/sup & code, and decodes entities', () => {
  const htmlMd = [
    '<!-- top banner comment -->',
    '<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="dark.png"><img alt="Banner" src="docs/logo.png" width="50%"></picture></p>',
    '<h3 align="center">Fast &amp; Clean &mdash; H<sub>2</sub>O &amp; 10<sup>3</sup>&times; Speedup</h3>',
    '<p>Use <kbd>Ctrl+K</kbd> or <b>Bold</b> and <i>Italic</i> with `<div>literal code</div>` and Rust Vec<T>.</p>',
    '<table><thead><tr><th>Model</th><th>Score</th></tr></thead><tbody><tr><td>A</td><td>91.2%</td></tr><tr><td>B</td><td>88.5%</td></tr></tbody></table>',
  ].join('\n');

  const out = normalizeRichMediaMarkdown(htmlMd, 'https://github.com/org/demo');
  assert.equal(out.includes('<!--'), false);
  assert.equal(/<\/?(?:h3|p|picture|source|b|i|kbd|sub|sup|table|tr|td|th)\b/i.test(out), false);
  assert.ok(out.includes('![Banner](https://raw.githubusercontent.com/org/demo/HEAD/docs/logo.png)'));
  assert.ok(out.includes('### Fast & Clean — H2O & 103× Speedup'));
  assert.ok(out.includes('`Ctrl+K`'));
  assert.ok(out.includes('**Bold**'));
  assert.ok(out.includes('*Italic*'));
  assert.ok(out.includes('`<div>literal code</div>`'));
  assert.ok(out.includes('Vec<T>'));
  assert.ok(out.includes('| Model | Score |'));
  assert.ok(out.includes('| A | 91.2% |'));
  assert.equal(decodeHtmlEntities('p &le; 0.05 &mdash; 10&plusmn;2 &#x2019;ok&#39;'), "p ≤ 0.05 — 10±2 ’ok'");
});

test('recoverBareLatexMath restores HF bare equations & inline LaTeX without breaking italics or links', () => {
  const raw = [
    'For an orthonormal spectral transform \\Phi (_e.g_., Fourier[[18](https://arxiv.org/html/2612.10446#bib.bib18)]), a network \\mathbf{v}_{\\theta}(\\mathbf{x}_{t},t) predicts \\dot{\\mathbf{x}}_{t}=\\boldsymbol{\\epsilon}-\\mathbf{x}_{0}.',
    '',
    '\\mathrm{FLOPs}_{\\mathrm{block}}\\approx\\underbrace{4N^{2}D}_{\\text{attn}}+24ND^{2},(2)',
    '',
    '\\begin{split}\\ell(\\theta)&=\\frac{1}{T}\\sum_{t=1}^{T}D_{\\mathrm{KL}}\\\\\n&+\\lambda\\|\\theta\\|_{2}^{2}\\end{split}(4)',
    '',
    'And standard delimiters \\(a+b\\) and \\[c^{2}=a^{2}+b^{2}\\].',
  ].join('\n');

  const recovered = recoverBareLatexMath(raw);
  assert.ok(recovered.includes('$\\Phi$ (_e.g_.,'));
  assert.ok(recovered.includes('$\\mathbf{v}_{\\theta}(\\mathbf{x}_{t},t)$'));
  assert.ok(recovered.includes('$\\dot{\\mathbf{x}}_{t}=\\boldsymbol{\\epsilon}-\\mathbf{x}_{0}$'));
  assert.ok(recovered.includes('$$\n\\mathrm{FLOPs}_{\\mathrm{block}}'));
  assert.ok(recovered.includes('\\tag{2}'));
  assert.ok(recovered.includes('\\begin{aligned}'));
  assert.ok(recovered.includes('\\tag{4}'));
  assert.ok(recovered.includes('$a+b$'));
  assert.ok(recovered.includes('$$\nc^{2}=a^{2}+b^{2}\n$$'));

  // Recovered math blocks are parsed as non-translatable math_block and inline math stays protected
  const blocks = parseMarkdownBlocks(raw);
  const mathBlocks = blocks.filter((b) => b.kind === 'math_block');
  assert.ok(mathBlocks.length >= 3);
  assert.ok(mathBlocks.every((b) => b.translatable === false));
});

test('ScholarPulse defaults to light theme', () => {
  assert.equal(DEFAULT_READER_PREFS.theme, 'light');
  assert.equal(getInitialTheme(), 'light');
});

test('dataClient detects SPA index.html pollution, legacy 2-line stubs, and extracts readable web articles', () => {
  const dummyPaper: PaperItem = {
    id: '2612.04978',
    date: '2026-12-08',
    title_en: 'Test Paper',
    title_zh: '测试论文',
    authors: ['Alice'],
    published_at: null,
    metrics: { upvotes: 10, github_stars: 0, relevance_score: 8.5 },
    links: {
      hf_url: 'https://huggingface.co/papers/2612.04978',
      arxiv_url: 'https://arxiv.org/abs/2612.04978',
      pdf_url: null,
      github_repo: null,
      project_page: null,
      primary_url: 'https://arxiv.org/abs/2612.04978',
    },
    tags: ['AI'],
    hf_ai_summary: 'Summary',
    study_card: {
      one_liner_zh: '测试',
      pain_point: '痛点',
      core_method: ['方法'],
      key_results: '结果',
      limitations: '局限',
      why_read: '必读',
    },
    content_source: 'hf_md',
    content_path: 'content/2612.04978.md',
  };

  assert.equal(
    looksLikeHtmlFallback('<!doctype html><html lang="zh-CN"><head><title>ScholarPulse</title></head><body><div id="root"></div></body></html>'),
    true,
  );
  assert.equal(looksLikeHtmlFallback('# Real Paper\n\n## Introduction\n\nBody paragraph.'), false);
  assert.equal(
    isPollutedOrStubMarkdown('<!doctype html><html><body><div id="root"></div></body></html>', dummyPaper, 'live_hf'),
    true,
  );
  assert.equal(
    isPollutedOrStubMarkdown('# Test Paper\n\n结果\n\n[查看原文](https://arxiv.org/abs/2612.04978)', dummyPaper, 'live_custom'),
    true,
  );
  assert.equal(
    isPollutedOrStubMarkdown('# Test Paper\n\n## 1. Introduction\n\n' + 'Long real full-text paragraph. '.repeat(40), dummyPaper, 'live_hf'),
    false,
  );

  const webHtml = '<html><body><nav>Home | About</nav><article><h1>Deep Blog Post</h1><p>This is a full research article explaining memory scaling laws in detail.</p><p>Second paragraph with <b>bold</b> findings.</p></article><footer>Copyright</footer></body></html>';
  const extracted = extractReadableWebArticleMarkdown(webHtml, 'https://example.org/blog/post');
  assert.ok(extracted.includes('# Deep Blog Post'));
  assert.ok(extracted.includes('**bold** findings'));
  assert.equal(extracted.includes('Copyright'), false);
});

function buildPosixTar(entries: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const blocks: Uint8Array[] = [];
  for (const entry of entries) {
    const data = encoder.encode(entry.content);
    const header = new Uint8Array(512);
    header.set(encoder.encode(entry.name.slice(0, 100)), 0);
    header.set(encoder.encode('0000644\0'), 100);
    header.set(encoder.encode('0000000\0'), 108);
    header.set(encoder.encode('0000000\0'), 116);
    const sizeOctal = `${data.byteLength.toString(8).padStart(11, '0')}\0`;
    header.set(encoder.encode(sizeOctal), 124);
    header.set(encoder.encode('00000000000\0'), 136);
    header.fill(0x20, 148, 156);
    header[156] = '0'.charCodeAt(0);
    header.set(encoder.encode('ustar\0'), 257);
    header.set(encoder.encode('00'), 263);
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    const chk = `${sum.toString(8).padStart(6, '0')}\0 `;
    header.set(encoder.encode(chk), 148);
    blocks.push(header);
    const paddedSize = Math.ceil(data.byteLength / 512) * 512;
    const dataBlock = new Uint8Array(paddedSize);
    dataBlock.set(data);
    blocks.push(dataBlock);
  }
  blocks.push(new Uint8Array(1024));
  const total = blocks.reduce((acc, b) => acc + b.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const b of blocks) {
    out.set(b, offset);
    offset += b.byteLength;
  }
  return out;
}

function buildTestFlatePdf(contentStream: string, toUnicodeCMap?: string): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const pushStr = (s: string) => parts.push(encoder.encode(s));

  pushStr('%PDF-1.4\n');
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  pushStr('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  pushStr('3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>\nendobj\n');
  if (toUnicodeCMap) {
    pushStr('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 5 0 R >>\nendobj\n');
    const cmapDeflated = deflateSync(Buffer.from(toUnicodeCMap, 'utf8'));
    pushStr(`5 0 obj\n<< /Filter /FlateDecode /Length ${cmapDeflated.byteLength} >>\nstream\n`);
    parts.push(new Uint8Array(cmapDeflated));
    pushStr('\nendstream\nendobj\n');
  } else {
    pushStr('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  }
  const streamDeflated = deflateSync(Buffer.from(contentStream, 'utf8'));
  pushStr(`6 0 obj\n<< /Filter /FlateDecode /Length ${streamDeflated.byteLength} >>\nstream\n`);
  parts.push(new Uint8Array(streamDeflated));
  pushStr('\nendstream\nendobj\n%%EOF\n');

  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

test('texToMarkdown unpacks .tar.gz archives, resolves \\input safely, and preserves KaTeX math & tables', async () => {
  const mainTex = [
    '\\documentclass{article}',
    '\\title{Sparse Attention Scaling Laws}',
    '\\begin{document}',
    '\\maketitle',
    '\\begin{abstract}',
    'We analyze sparse routing with complexity $\\mathcal{O}(n \\log n)$ and achieve \\textbf{94.2\\%} accuracy.',
    '\\end{abstract}',
    '% \\section{CommentedOutSection}',
    '\\section{Introduction}',
    'Modern transformers require careful scaling \\cite{vaswani2017} for Schr\\"odinger-like dynamics and caf\\\'e latency.',
    '\\input{sections/method}',
    '\\section{Experiments}',
    '\\begin{equation}',
    '\\mathcal{L}(\\theta) = \\sum_{i=1}^{N} \\ell(f_\\theta(x_i), y_i)',
    '\\end{equation}',
    '\\begin{tabular}{lcc}',
    '\\toprule',
    'Model & Acc & Latency \\\\',
    '\\midrule',
    'Baseline & 88.1 & 12ms \\\\',
    'Ours & 94.2 & 4ms \\\\',
    '\\bottomrule',
    '\\end{tabular}',
    '\\begin{theorem}',
    'Under bounded variance, the routing error vanishes at rate $O(1/\\sqrt{T})$.',
    '\\end{theorem}',
    '\\begin{figure}',
    '\\caption{Overview of hierarchical sparse attention routing.}',
    '\\end{figure}',
    '\\end{document}',
  ].join('\n');

  const methodTex = [
    '\\subsection{Hierarchical Routing}',
    'We partition tokens into hierarchical buckets with \\emph{adaptive} thresholds.',
    '\\begin{itemize}',
    '\\item Coarse block selection across long sequences.',
    '\\item Fine-grained token refinement.',
    '\\end{itemize}',
    '\\input{main}', // Cycle guard test: must not infinitely recurse
  ].join('\n');

  const tarBytes = buildPosixTar([
    { name: 'main.tex', content: mainTex },
    { name: 'sections/method.tex', content: methodTex },
  ]);
  const tarGzBytes = new Uint8Array(gzipSync(Buffer.from(tarBytes)));

  const extracted = await extractMainTexFromArchive(tarGzBytes);
  assert.ok(extracted && extracted.kind === 'tex');
  assert.ok(extracted.source.includes('Hierarchical Routing'));

  const md = convertLatexSourceToMarkdown(extracted.source);
  assert.ok(md.includes('# Sparse Attention Scaling Laws'));
  assert.ok(md.includes('## Abstract'));
  assert.ok(md.includes('## Introduction'));
  assert.ok(md.includes('### Hierarchical Routing'));
  assert.ok(md.includes('$\\mathcal{O}(n \\log n)$'));
  assert.ok(md.includes('**94.2%**'));
  assert.ok(md.includes('$$'));
  assert.ok(md.includes('\\mathcal{L}(\\theta)'));
  assert.ok(md.includes('| Model | Acc | Latency |'));
  assert.ok(md.includes('| Ours | 94.2 | 4ms |'));
  assert.ok(md.includes('Theorem'));
  assert.ok(md.includes('Overview of hierarchical sparse attention routing.'));
  assert.ok(md.includes('- Coarse block selection across long sequences.'));
  assert.equal(md.includes('CommentedOutSection'), false);

  // PDF-only e-print payload should be detected cleanly as kind='pdf'
  const pdfStub = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
  assert.equal(hasPdfMagic(pdfStub), true);
  const extractedPdf = await extractMainTexFromArchive(pdfStub);
  assert.ok(extractedPdf && extractedPdf.kind === 'pdf');
});

test('pdfToMarkdown parses ToUnicode CMap, inflates FlateDecode streams, preserves 2-column order, and de-hyphenates', async () => {
  const sampleCMap = [
    'begincmap',
    '2 beginbfchar',
    '<01> <FB01>',
    '<02> <0041>',
    'endbfchar',
    '1 beginbfrange',
    '<10> <12> <0061>',
    'endbfrange',
    'endcmap',
  ].join('\n');
  const map = parseToUnicodeCMap(sampleCMap);
  assert.equal(map.get('01'), '\uFB01');
  assert.equal(map.get('02'), 'A');
  assert.equal(map.get('10'), 'a');
  assert.equal(map.get('12'), 'c');

  const contentStream = [
    'BT',
    '/F1 18 Tf 1 0 0 1 72 760 Tm (Efficient Long-Context Reasoning in Practice) Tj',
    '/F1 13 Tf 1 0 0 1 60 700 Tm (1. Introduction) Tj',
    '/F1 10 Tf 1 0 0 1 60 676 Tm (Left column explains how memory optimiza-) Tj',
    '/F1 10 Tf 1 0 0 1 60 662 Tm (tion improves throughput across long contexts.) Tj',
    '/F1 10 Tf 1 0 0 1 60 648 Tm (We also benchmark multi-step planning carefully.) Tj',
    '/F1 10 Tf 1 0 0 1 60 634 Tm (Each left paragraph completes before column two.) Tj',
    '/F1 10 Tf 1 0 0 1 60 620 Tm (Additional architectural details remain readable here.) Tj',
    '/F1 13 Tf 1 0 0 1 330 700 Tm (2. Experimental Evaluation) Tj',
    '/F1 10 Tf 1 0 0 1 330 676 Tm (Right column presents the evaluation benchmark.) Tj',
    '/F1 10 Tf 1 0 0 1 330 662 Tm (Accuracy reaches 95.4 percent with lower latency.) Tj',
    '/F1 10 Tf 1 0 0 1 330 648 Tm (Ablation studies confirm every module contributes.) Tj',
    '/F1 10 Tf 1 0 0 1 330 634 Tm (Tables and appendices support full reproducibility.) Tj',
    '/F1 10 Tf 1 0 0 1 330 620 Tm (Concluding remarks summarize future directions.) Tj',
    '/F1 9 Tf 1 0 0 1 295 30 Tm (1) Tj',
    'ET',
  ].join('\n');

  const pdfBytes = buildTestFlatePdf(contentStream);
  const md = await extractMarkdownFromPdfBytes(pdfBytes);

  assert.ok(md.includes('Efficient Long-Context Reasoning in Practice'));
  assert.ok(md.includes('## 1. Introduction'));
  assert.ok(md.includes('## 2. Experimental Evaluation'));
  assert.ok(md.includes('optimization improves throughput'));
  // Left column text MUST appear before right column heading despite identical Y coordinates
  assert.ok(
    md.indexOf('Left column explains') < md.indexOf('2. Experimental Evaluation'),
    '2-column reading order must place left column before right column',
  );
  assert.ok(
    md.indexOf('Additional architectural details') < md.indexOf('Right column presents'),
    'left column tail must precede right column body',
  );

  // End-to-end ToUnicode hex glyph + ligature normalization inside a FlateDecode PDF
  const cmapPdf = buildTestFlatePdf(
    'BT /F1 12 Tf 1 0 0 1 72 720 Tm <01> Tj (nal ) Tj <02> Tj <101112> Tj ET',
    sampleCMap,
  );
  const cmapMd = await extractMarkdownFromPdfBytes(cmapPdf);
  assert.ok(cmapMd.includes('final'), `expected ligature 'fi' + 'nal' -> 'final', got: ${cmapMd}`);
  assert.ok(cmapMd.includes('Aabc'), `expected CMap bfrange decode 'Aabc', got: ${cmapMd}`);
});

test('fetchLivePaperContent falls through to Tier 4 arXiv TeX and Tier 5 PDF, and dataClient resolves preprint/citation PDFs', async () => {
  const longTexBody = [
    '\\documentclass{article}',
    '\\title{Full Source Paper}',
    '\\begin{document}',
    '\\section{Introduction}',
    'Detailed introduction paragraph explaining the theoretical foundation and empirical evaluation of scalable attention mechanisms in large reasoning models. '.repeat(4),
    '\\section{Method}',
    'Our objective $\\min_\\theta \\mathbb{E}[\\mathcal{L}(\\theta)]$ converges rapidly across all benchmarks.',
    '\\end{document}',
  ].join('\n');
  const tarGz = new Uint8Array(gzipSync(Buffer.from(buildPosixTar([{ name: 'paper.tex', content: longTexBody }]))));

  // Tier 4 test: HF / arXiv HTML / ar5iv return 404 -> falls back to e-print TeX
  const texRes = await fetchLivePaperContent({
    paperId: '2612.99991',
    title: 'Full Source Paper',
    summary: 'Short summary',
    fetchImpl: (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/e-print/2612.99991')) {
        return new Response(tarGz, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch,
  });
  assert.equal(texRes.contentSource, 'arxiv_tex');
  assert.ok(texRes.markdown.includes('## Introduction'));
  assert.ok(texRes.markdown.includes('$\\min_\\theta'));

  // Tier 5 test: Tiers 1-4 fail -> falls back to direct arXiv PDF extraction
  const longPdfStream = [
    'BT',
    '/F1 16 Tf 1 0 0 1 72 740 Tm (Direct PDF Converted Paper) Tj',
    '/F1 12 Tf 1 0 0 1 72 700 Tm (1. Background and Motivation) Tj',
    '/F1 10 Tf 1 0 0 1 72 676 Tm (This paper is only distributed as a compiled PDF document without TeX source or HTML mirror.) Tj',
    '/F1 10 Tf 1 0 0 1 72 660 Tm (Our native browser extractor decompresses FlateDecode page streams and reconstructs clean paragraphs.) Tj',
    '/F1 10 Tf 1 0 0 1 72 644 Tm (Extensive empirical results across multiple scientific benchmarks demonstrate consistent reliability and speed.) Tj',
    '/F1 10 Tf 1 0 0 1 72 628 Tm (Every section heading and flowing sentence is preserved directly inside the mobile reading canvas.) Tj',
    '/F1 10 Tf 1 0 0 1 72 612 Tm (Readers no longer have to jump out to external PDF viewers just to inspect technical findings.) Tj',
    'ET',
  ].join('\n');
  const pdfBytes = buildTestFlatePdf(longPdfStream);

  const pdfRes = await fetchLivePaperContent({
    paperId: '2612.99992',
    title: 'Direct PDF Converted Paper',
    summary: 'Short summary',
    fetchImpl: (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/pdf/2612.99992.pdf')) {
        return new Response(pdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch,
  });
  assert.equal(pdfRes.contentSource, 'pdf_extracted');
  assert.ok(pdfRes.markdown.includes('## 1. Background and Motivation'));
  assert.ok(pdfRes.markdown.includes('reconstructs clean paragraphs'));

  // Preprint & citation_pdf_url resolution helpers
  const medPreprint = {
    id: 'medrxiv-10.1101-2026.12.01.26318001',
    date: '2026-12-08',
    title_en: 'Preprint Trial',
    title_zh: '预印本试验',
    authors: [],
    published_at: null,
    metrics: { upvotes: 0, github_stars: 0, relevance_score: 7 },
    links: {
      hf_url: null,
      arxiv_url: null,
      pdf_url: 'https://www.medrxiv.org/content/10.1101/2026.12.01.26318001v1.full.pdf',
      github_repo: null,
      project_page: null,
      primary_url: 'https://www.medrxiv.org/content/10.1101/2026.12.01.26318001v1',
    },
    tags: [],
    hf_ai_summary: null,
    study_card: {
      one_liner_zh: 'x',
      pain_point: 'x',
      core_method: ['x'],
      key_results: 'x',
      limitations: 'x',
      why_read: 'x',
    },
    content_source: 'pubmed_abstract' as const,
    content_path: 'content/medrxiv-10.1101-2026.12.01.26318001.md',
  };
  assert.equal(
    resolvePreprintBaseUrl(medPreprint),
    'https://www.medrxiv.org/content/10.1101/2026.12.01.26318001v1',
  );
  assert.equal(
    extractCitationPdfUrl(
      '<html><head><meta name="citation_pdf_url" content="/papers/2026/demo.pdf"></head></html>',
      'https://proceedings.mlr.press/v250/demo.html',
    ),
    'https://proceedings.mlr.press/papers/2026/demo.pdf',
  );
  assert.equal(
    extractCitationPdfUrl(
      '<html><head><meta name="citation_pdf_url" content="http://insecure.example/a.pdf"></head></html>',
      'https://example.org/p',
    ),
    null,
  );
});

test('llmClient supports keyless local Magpie gateway, /v1/models discovery, and SSE streaming', async () => {
  assert.equal(isLocalLlmGatewayUrl(DEFAULT_MAGPIE_BASE_URL), true);
  assert.equal(isLocalLlmGatewayUrl('http://localhost:3425'), true);
  assert.equal(isLocalLlmGatewayUrl('http://127.0.0.1:80/v1'), false);
  assert.equal(isLocalLlmGatewayUrl('https://api.openai.com/v1'), false);

  assert.equal(hasLlmConfigured({ apiBaseUrl: DEFAULT_MAGPIE_BASE_URL, apiKey: '' }), true);
  assert.equal(hasLlmConfigured({ apiBaseUrl: 'https://api.openai.com/v1', apiKey: '' }), false);
  assert.equal(hasLlmConfigured({ apiBaseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test' }), true);

  assert.equal(normalizeChatEndpoint('http://127.0.0.1:3425'), 'http://127.0.0.1:3425/v1/chat/completions');
  assert.equal(normalizeModelsEndpoint('http://127.0.0.1:3425/v1/chat/completions'), 'http://127.0.0.1:3425/v1/models');

  // Verify /v1/models filters out image-only models and ranks routing groups first
  const discovered = await fetchAvailableModels(
    { apiBaseUrl: DEFAULT_MAGPIE_BASE_URL, apiKey: '' },
    {
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        assert.equal(headers.Authorization, undefined, 'keyless local Magpie must not send empty Bearer header');
        return new Response(
          JSON.stringify({
            data: [
              { id: 'doubao-work/seedream', display_name: 'Seedream', modalities: { output: ['image'] } },
              { id: 'qoder/fast', display_name: 'Fast', owned_by: 'qoder', modalities: { output: ['text'] } },
              {
                id: 'auto/deepseek-v4.1-flash',
                display_name: 'DeepSeek V4.1 Flash',
                magpie_label: 'DeepSeek V4.1 Flash · routing group',
                owned_by: 'doubao-work',
                modalities: { output: ['text'] },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch,
    },
  );
  assert.equal(discovered.length, 2);
  assert.equal(discovered[0].id, 'auto/deepseek-v4.1-flash');
  assert.equal(discovered[0].isRoutingGroup, true);
  assert.equal(pickPreferredMagpieModel(discovered), 'auto/deepseek-v4.1-flash');

  // Keyless completeJsonWithFallback & SSE streaming against local Magpie gateway
  const jsonRes = await completeJsonWithFallback<{ ok: boolean }>({
    config: { apiBaseUrl: DEFAULT_MAGPIE_BASE_URL, apiKey: '', model: 'auto/deepseek-v4.1-flash' },
    messages: [{ role: 'user', content: 'status' }],
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch,
  });
  assert.deepEqual(jsonRes, { ok: true });

  const tokens: string[] = [];
  const sseBody = [
    'data: {"choices":[{"delta":{"reasoning_content":"step1"}}]}',
    'data: {"choices":[{"delta":{"content":"Hello "}}]}',
    'data: {"choices":[{"delta":{"content":"Magpie"}}]}',
    'data: [DONE]',
    '',
  ].join('\n');
  const streamRes = await streamChatCompletion({
    config: { apiBaseUrl: DEFAULT_MAGPIE_BASE_URL, apiKey: '', model: 'auto/deepseek-v4.1-flash' },
    messages: [{ role: 'user', content: 'hi' }],
    onToken: (t) => tokens.push(t),
    fetchImpl: (async () =>
      new Response(sseBody, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })) as typeof fetch,
  });
  assert.equal(streamRes.content, 'Hello Magpie');
  assert.equal(streamRes.reasoning, 'step1');
  assert.deepEqual(tokens, ['Hello ', 'Magpie']);
});

test('llmClient parses full Magpie provider groups, metadata flags, and context length with zero truncation', async () => {
  const rawModels = [
    {
      id: 'auto/deepseek-v4.1-flash',
      display_name: 'DeepSeek V4.1 Flash',
      magpie_label: 'DeepSeek V4.1 Flash · routing group',
      owned_by: 'doubao-work',
      reasoning: true,
      context_length: 1_000_000,
      modalities: { output: ['text'] },
    },
    {
      id: 'vulcan/gpt-6.3-astra',
      display_name: 'GPT-6.3 Astra',
      magpie_label: 'GPT-6.3 Astra · 秋API',
      owned_by: 'vulcan',
      reasoning: true,
      context_length: 1_000_000,
      modalities: { output: ['text'] },
    },
    {
      id: 'opencode-zen-free/kimi-k2.5',
      display_name: 'Kimi K2.5',
      magpie_label: 'Kimi K2.5 · OpenCode Zen Free',
      owned_by: 'opencode-zen-free',
      free: true,
      reasoning: false,
      context_length: 256_000,
      modalities: { output: ['text'] },
    },
    {
      id: 'doubao-work/deepseek-v4.1-flash',
      display_name: 'DeepSeek V4.1 Flash',
      magpie_label: 'DeepSeek V4.1 Flash · 豆包工作',
      owned_by: 'doubao-work',
      free: false,
      reasoning: true,
      context_length: 128_000,
      modalities: { output: ['text'] },
    },
    // Add 30 more models to prove zero 24-item truncation
    ...Array.from({ length: 30 }, (_, i) => ({
      id: `qoder/model-${i + 1}`,
      display_name: `Qoder Model ${i + 1}`,
      magpie_label: `Qoder Model ${i + 1} · Qoder`,
      owned_by: 'qoder',
      reasoning: i % 2 === 0,
      context_length: 200_000,
      modalities: { output: ['text'] },
    })),
  ];

  const list = await fetchAvailableModels(
    { apiBaseUrl: DEFAULT_MAGPIE_BASE_URL, apiKey: '' },
    {
      fetchImpl: (async () =>
        new Response(JSON.stringify({ data: rawModels }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
    },
  );

  assert.equal(list.length, 34, 'All text models must be returned without truncation');
  assert.equal(list[0].providerGroup, '路由组');
  assert.equal(list[0].supportsReasoning, true);
  assert.equal(formatContextLength(list[0].contextLength), '1M');

  const freeItem = list.find((m) => m.id === 'opencode-zen-free/kimi-k2.5');
  assert.equal(freeItem?.providerGroup, 'OpenCode Zen Free');
  assert.equal(freeItem?.isFree, true);
  assert.equal(formatContextLength(freeItem?.contextLength ?? null), '256K');

  const groups = groupGatewayModels(list);
  assert.equal(groups[0].group, '路由组');
  assert.equal(groups[0].isRoutingGroup, true);
  assert.deepEqual(
    groups.map((g) => [g.group, g.models.length]),
    [
      ['路由组', 1],
      ['秋API', 1],
      ['OpenCode Zen Free', 1],
      ['豆包工作', 1],
      ['Qoder', 30],
    ],
  );
});

test('resolveEffectiveCachedDate heals legacy multi-year github-search dates and clamps future dates', () => {
  const today = '2026-12-16';
  const fetchedTs = Date.parse('2026-12-16T03:00:00Z');
  const dummyPaper = {
    id: 'gh-legacy-repo',
    date: '2022-09-17',
    discipline: 'github-radar' as const,
    item_type: 'repo' as const,
    sources: ['github', 'github-search'],
    title_en: 'Legacy Math Repo',
    title_zh: 'Legacy Math Repo',
    authors: ['owner'],
    published_at: '2022-09-17T08:00:00Z',
    metrics: { upvotes: 0, github_stars: 1200, relevance_score: 8.5 },
    links: { hf_url: null, arxiv_url: null, pdf_url: null, github_repo: 'https://github.com/a/b', project_page: null },
    tags: ['Lean'],
    hf_ai_summary: null,
    study_card: {
      one_liner_zh: 'x',
      pain_point: 'x',
      core_method: ['x'],
      key_results: 'x',
      limitations: 'x',
      why_read: 'x',
    },
    content_source: 'github_readme' as const,
    content_path: 'content/gh-legacy-repo.md',
  };

  assert.equal(
    resolveEffectiveCachedDate(
      { date: '2022-09-17', source: 'live_custom', updatedAt: fetchedTs, paper: dummyPaper },
      today,
    ),
    '2026-12-16',
    'Legacy github-search multi-year pushed_at date must heal onto fetch day',
  );

  assert.equal(
    resolveEffectiveCachedDate(
      {
        date: '2027-02-01',
        source: 'live_custom',
        updatedAt: fetchedTs,
        paper: { ...dummyPaper, id: 'pmid-future', discipline: 'medicine', item_type: 'paper', sources: ['pubmed'] },
      },
      today,
    ),
    '2026-12-16',
    'Ahead-of-print future PubMed dates must clamp to local today',
  );

  assert.equal(
    resolveEffectiveCachedDate(
      {
        date: '2026-12-12',
        source: 'live_hf',
        updatedAt: fetchedTs,
        paper: { ...dummyPaper, id: '2612.00001', discipline: 'ai-cs', item_type: 'paper', sources: ['hf'] },
      },
      today,
    ),
    '2026-12-12',
    'Valid historical paper dates must stay intact',
  );
});

test('pdfToMarkdown handles 1-byte CMap + indirect /Length & /Resources, flipped CTM, Form XObject, /Differences, encryption, and scanned PDFs', async () => {
  const buildRawPdf = (objs: Array<{ id: number; body: string | Buffer }>): Uint8Array => {
    const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
    for (const o of objs) {
      parts.push(Buffer.from(`${o.id} 0 obj\n`, 'latin1'));
      parts.push(typeof o.body === 'string' ? Buffer.from(o.body, 'latin1') : o.body);
      parts.push(Buffer.from('\nendobj\n', 'latin1'));
    }
    parts.push(Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1'));
    return new Uint8Array(Buffer.concat(parts));
  };

  // 1. 1-byte CMap + indirect /Length + indirect /Resources -> /Font + tight Td spacing (W3 dummy pattern)
  const cmap1Byte = [
    'begincmap',
    '1 begincodespacerange',
    '<00> <FF>',
    'endcodespacerange',
    '11 beginbfchar',
    '<01> <0044>', '<02> <0075>', '<03> <006D>', '<04> <0079>', '<05> <0020>',
    '<06> <0050>', '<07> <0046>', '<08> <0066>', '<09> <0069>', '<0A> <006C>', '<0B> <0065>',
    'endbfchar',
    'endcmap',
  ].join('\n');
  const w3Content = Buffer.from(
    'BT\n56.8 758.1 Td /F1 16.1 Tf <01020303> Tj\n50.1 0 Td <04> Tj\n9 0 Td <05> Tj\n4.4 0 Td <060107> Tj\n32.2 0 Td <050809> Tj\n14.3 0 Td <0A0B> Tj\nET',
    'latin1',
  );
  const w3Compressed = deflateSync(w3Content);
  const w3CmapCompressed = deflateSync(Buffer.from(cmap1Byte, 'latin1'));
  const w3Pdf = buildRawPdf([
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { id: 3, body: '<< /Type /Page /Parent 2 0 R /Resources 4 0 R /Contents 6 0 R >>' },
    { id: 4, body: '<< /Font 5 0 R >>' },
    { id: 5, body: '<< /F1 8 0 R >>' },
    {
      id: 6,
      body: Buffer.concat([
        Buffer.from('<< /Length 7 0 R /Filter /FlateDecode >>\nstream\n', 'latin1'),
        w3Compressed,
        Buffer.from('\nendstream', 'latin1'),
      ]),
    },
    { id: 7, body: String(w3Compressed.length) },
    { id: 8, body: '<< /Type /Font /Subtype /TrueType /BaseFont /Arial-BoldMT /ToUnicode 9 0 R >>' },
    {
      id: 9,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${w3CmapCompressed.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
        w3CmapCompressed,
        Buffer.from('\nendstream', 'latin1'),
      ]),
    },
    { id: 10, body: '<< /Title <FEFF00440075006D006D00790020005000440046002000660069006C0065> >>' },
  ]);
  const w3Res = await extractPdfWithDiagnostics(w3Pdf);
  assert.equal(w3Res.title, 'Dummy PDF file');
  assert.ok(w3Res.markdown.includes('Dummy PDF file'), `expected intact 'Dummy PDF file', got: ${w3Res.markdown}`);
  assert.ok(!w3Res.markdown.includes('Dumm y'), `must not split word 'Dummy', got: ${w3Res.markdown}`);

  // 2. Flipped CTM (1 0 0 -1 0 842 cm) + Tm before Tf 1 + per-char single-column Chinese lines + Form XObject
  const cjkCmap = [
    'begincmap',
    '1 beginbfrange',
    '<0001> <0006> [\n<75C5> <7406> <5B66> <7B2C> <4E00> <7AE0>\n]',
    'endbfrange',
    'endcmap',
  ].join('\n');
  const flippedStream = [
    // Row 1 (top of page: y=50 -> pageY=792): "病理学" emitted char-by-char across center x=280..310
    'q 1 0 0 -1 0 842 cm BT 14 0 0 -14 280 50 Tm /G1 1 Tf <0001> Tj ET Q',
    'q 1 0 0 -1 0 842 cm BT 14 0 0 -14 294 50 Tm /G1 1 Tf <0002> Tj ET Q',
    'q 1 0 0 -1 0 842 cm BT 14 0 0 -14 308 50 Tm /G1 1 Tf <0003> Tj ET Q',
    // Row 2 (below row 1: y=90 -> pageY=752): "第一章"
    'q 1 0 0 -1 0 842 cm BT 10 0 0 -10 100 90 Tm /G1 1 Tf <0004> Tj ET Q',
    'q 1 0 0 -1 0 842 cm BT 10 0 0 -10 110 90 Tm /G1 1 Tf <0005> Tj ET Q',
    'q 1 0 0 -1 0 842 cm BT 10 0 0 -10 120 90 Tm /G1 1 Tf <0006> Tj ET Q',
    // Form XObject invoked below row 2
    'q 1 0 0 1 100 700 cm /Fm1 Do Q',
  ].join('\n');
  const formStream = 'BT /F2 10 Tf 1 0 0 1 0 0 Tm (Form XObject body with \\200gure \\201 range) Tj ET';
  const flippedPdf = buildRawPdf([
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { id: 3, body: '<< /Type /Page /Parent 2 0 R /Resources << /Font << /G1 4 0 R /F2 6 0 R >> /XObject << /Fm1 8 0 R >> >> /Contents 9 0 R >>' },
    { id: 4, body: '<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 5 0 R >>' },
    { id: 5, body: `<< /Length ${cjkCmap.length} >>\nstream\n${cjkCmap}\nendstream` },
    { id: 6, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding 7 0 R >>' },
    { id: 7, body: '<< /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [ 128 /fi /endash ] >>' },
    { id: 8, body: `<< /Type /XObject /Subtype /Form /Matrix [1 0 0 1 0 0] /Length ${formStream.length} >>\nstream\n${formStream}\nendstream` },
    { id: 9, body: `<< /Length ${flippedStream.length} >>\nstream\n${flippedStream}\nendstream` },
  ]);
  const flippedRes = await extractPdfWithDiagnostics(flippedPdf);
  assert.ok(flippedRes.markdown.includes('病理学'), `expected intact CJK heading '病理学', got: ${flippedRes.markdown}`);
  assert.ok(flippedRes.markdown.includes('第一章'), `expected intact CJK line '第一章', got: ${flippedRes.markdown}`);
  assert.ok(
    flippedRes.markdown.indexOf('病理学') < flippedRes.markdown.indexOf('第一章'),
    'flipped CTM (1 0 0 -1 0 H cm) must preserve top-to-bottom reading order',
  );
  assert.ok(
    flippedRes.markdown.includes('Form XObject body with figure \u2013 range'),
    `expected Form XObject + /Differences glyph decode, got: ${flippedRes.markdown}`,
  );

  // 3. Encrypted PDF must be rejected cleanly with encrypted=true
  const encryptedPdf = new Uint8Array(
    Buffer.from(
      '%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n3 0 obj\n<< /Filter /Standard /V 2 /R 3 /O <0011> /U <2233> >>\nendobj\ntrailer\n<< /Root 1 0 R /Encrypt 3 0 R >>\n%%EOF\n',
      'latin1',
    ),
  );
  const encRes = await extractPdfWithDiagnostics(encryptedPdf);
  assert.equal(encRes.encrypted, true);
  assert.equal(encRes.markdown, '');

  // 4. Scanned image-only PDF reports likelyScanned=true
  const scannedPdf = buildRawPdf([
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { id: 3, body: '<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>' },
    { id: 4, body: '<< /Type /XObject /Subtype /Image /Width 1000 /Height 1400 /Filter /DCTDecode /Length 4 >>\nstream\n1234\nendstream' },
    { id: 5, body: '<< /Length 12 >>\nstream\nq /Im1 Do Q\nendstream' },
  ]);
  const scanRes = await extractPdfWithDiagnostics(scannedPdf);
  assert.equal(scanRes.encrypted, false);
  assert.equal(scanRes.likelyScanned, true);
  assert.equal(scanRes.markdown, '');
});

test('bilingual translation sanitizer rejects mojibake/warnings and heals entities & mangled placeholders', async () => {
  // 1. HTML entities, percent-encoded UTF-8, and double-escaped unicode are decoded cleanly
  assert.equal(sanitizeTranslatedText('## 2.1 Attention &amp; &#39;Memory&#39;'), "## 2.1 Attention & 'Memory'");
  assert.equal(sanitizeTranslatedText('%E6%96%B9%E6%B3%95%E6%80%BB%E8%A7%88'), '方法总览');
  assert.equal(sanitizeTranslatedText('\\u65b9\\u6cd5\\u603b\\u89c8'), '方法总览');
  // Valid URLs with percent encoding must remain untouched
  assert.equal(
    sanitizeTranslatedText('参见 [论文](https://example.com/%E4%B8%AD%E6%96%87)'),
    '参见 [论文](https://example.com/%E4%B8%AD%E6%96%87)',
  );
  // Valid Chinese + European accented names must pass without false positives
  assert.equal(
    sanitizeTranslatedText('## 3.1 Schrödinger 方程与 Naïve 基准'),
    '## 3.1 Schrödinger 方程与 Naïve 基准',
  );

  // 2. Corrupted U+FFFD, MyMemory warnings, UTF-8-as-Latin1/CP1252 mojibake, GBK U+FFFD, and C0 control chars are rejected
  const badSamples = [
    '## 2.1 方\uFFFD法',
    'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY',
    '## 2.1 å®žéªŒç»“æžœ',
    '## 3.1 æ–¹æ³•',
    '## 1. ä¸­æ–‡',
    '## 2. 锟斤拷',
    '## 3.2 \u0008eta 衰减',
  ];
  for (const sample of badSamples) {
    assert.equal(sanitizeTranslatedText(sample), null, `should reject garbled sample: ${sample}`);
    assert.equal(isValidTranslationText(sample), false);
    assert.equal(formatReadableZhText(sample, 'heading'), '');
  }

  // 3. Mangled NMT placeholders (full-width brackets, Chinese keywords, spaces) restore cleanly
  // Note: protectInlineTokens masks inline `code` first (idx 0), then $math$ (idx 1)
  const prot = protectInlineTokens('Architecture of $G_\\theta$ and `FlashMLA` kernel');
  assert.equal(
    restoreInlineTokens('【【数学_1】】与 [ [ 代码_0 ] ] 内核架构', prot.tokens),
    '$G_\\theta$与 `FlashMLA` 内核架构',
  );
  assert.equal(
    restoreInlineTokens('【公式-1】和【CODE_0】', prot.tokens),
    '$G_\\theta$和`FlashMLA`',
  );
  assert.equal(
    restoreInlineTokensXml('< x id = "0" /> 架构', ['$G_\\theta$']),
    '$G_\\theta$ 架构',
  );

  // 4. Stale garbled IndexedDB map entries are filtered while good entries are sanitized and preserved
  const cleanedMap = sanitizeTranslationMap({
    good: '## 1. 引言 &amp; 动机',
    mojibake: '## 2. æ–¹æ³•',
    warning: 'MYMEMORY WARNING: QUERY LENGTH LIMIT EXCEEDED',
    fffd: '## 3. 实验\uFFFD结果',
  });
  assert.deepEqual(cleanedMap, { good: '## 1. 引言 & 动机' });

  // 5. Free NMT rejects HTTP-200 MyMemory quota warning (responseStatus: 429) instead of caching it
  const headingBlocks = parseMarkdownBlocks('## 2.1 Method Overview');
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('translate.googleapis.com')) {
      return new Response('<html>Sorry</html>', { status: 429 });
    }
    return new Response(
      JSON.stringify({
        responseData: {
          translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY',
        },
        responseStatus: 429,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };
  await assert.rejects(
    () => translateBlocksWithFreeNmt({ blocks: headingBlocks, fetchImpl: fakeFetch }),
    /MyMemory/,
  );
});

test('i18n defaults to Chinese and cleanly localizes built-in workspaces & labels for English mode', () => {
  assert.equal(DEFAULT_READER_PREFS.language, 'zh');
  assert.equal(normalizeAppLanguage('en'), 'en');
  assert.equal(normalizeAppLanguage('zh'), 'zh');
  assert.equal(normalizeAppLanguage('fr'), 'zh');
  assert.equal(pickLocalized('zh', 'API 与设置', 'API & Settings'), 'API 与设置');
  assert.equal(pickLocalized('en', 'API 与设置', 'API & Settings'), 'API & Settings');
  assert.equal(localizeWorkspaceName('ai-cs', 'AI / 计算机前沿', 'en'), 'AI / CS Research');
  assert.equal(localizeWorkspaceName('medicine', '生物医学 / 临床循证', 'en'), 'Biomedical & Clinical');
  assert.equal(localizeWorkspaceName('github-radar', 'GitHub 开源雷达', 'en'), 'GitHub OSS Radar');
  assert.equal(localizeWorkspaceName('custom-1', '我的自定义空间', 'en'), '我的自定义空间');
  assert.equal(localizeResearcherRankTitle(1, '见习侦察员', 'en'), 'Field Scout');
});

test('nativeBridge prefers non-blocking startAsyncHttpProxy over legacy sync proxyPost and honors AbortSignal', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  let syncCalled = false;
  let cancelledId = '';
  const asyncCalls: Array<{ reqId: string; kind: string; url: string }> = [];

  const mockWindow = {
    PaperPulseNative: {
      proxyPost() {
        syncCalled = true;
        throw new Error('sync proxyPost must not block JS main thread when startAsyncHttpProxy exists');
      },
      proxyPushRequest() {
        syncCalled = true;
        throw new Error('sync proxyPushRequest must not block JS main thread when startAsyncHttpProxy exists');
      },
      startAsyncHttpProxy(reqId: string, kind: 'post' | 'push', _m: string, url: string) {
        asyncCalls.push({ reqId, kind, url });
        if (url.includes('abort-test')) return;
        queueMicrotask(() => {
          (mockWindow as { __paperPulseHttpProxyEvent?: (id: string, payload: string) => void })
            .__paperPulseHttpProxyEvent?.(
              reqId,
              JSON.stringify({ status: 200, body: JSON.stringify({ translations: [{ text: '异步成功' }] }) }),
            );
        });
      },
      cancelAsyncHttpProxy(reqId: string) {
        cancelledId = reqId;
      },
    },
  };

  (globalThis as { window?: unknown }).window = mockWindow;
  try {
    const postRes = await proxyPostText({
      url: 'https://api-free.deepl.com/v2/translate',
      contentType: 'application/json',
      authHeader: 'DeepL-Auth-Key demo',
      body: '{"text":["hello"]}',
    });
    assert.equal(syncCalled, false);
    assert.equal(postRes.ok, true);
    assert.equal(postRes.status, 200);
    assert.match(postRes.body, /异步成功/);
    assert.equal(asyncCalls[0]?.kind, 'post');

    const pushRes = await proxyPushHttpRequest({
      method: 'POST',
      url: 'https://ntfy.sh/scholarpulse-demo',
      body: 'hello',
    });
    assert.equal(pushRes.ok, true);
    assert.equal(asyncCalls[1]?.kind, 'push');

    const ac = new AbortController();
    const pending = proxyPostText({
      url: 'https://api-free.deepl.com/v2/translate?abort-test=1',
      contentType: 'application/json',
      body: '{}',
      signal: ac.signal,
    });
    ac.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.ok(cancelledId.startsWith('hp_'));
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('feedTags deduplicates case/hyphen variants, prioritizes boosted tags, and matches accurately', () => {
  const mkPaper = (id: string, tags: string[]) =>
    ({
      id,
      date: '2026-12-18',
      title_en: id,
      title_zh: id,
      one_liner_zh: '',
      authors: [],
      tags,
      metrics: { upvotes: 10, relevance_score: 8, github_stars: 0 },
      links: {},
    }) as Parameters<typeof buildOrganizedFeedTags>[0][number];

  const items = [
    mkPaper('p1', ['coding-agent', 'LLM']),
    mkPaper('p2', ['Coding Agent', 'RAG']),
    mkPaper('p3', ['Coding Agent', 'llm', 'Context Management']),
  ];
  assert.equal(normalizeFeedTagKey('#Coding-Agent'), 'coding agent');

  const tags = buildOrganizedFeedTags(items, { boostKeywords: ['rag'], limit: 10 });
  assert.equal(tags[0]?.label, 'RAG');
  assert.equal(tags[0]?.pinned, true);
  assert.equal(tags[0]?.count, 1);

  const codingTag = tags.find((t) => t.key === 'coding agent');
  assert.equal(codingTag?.label, 'Coding Agent');
  assert.equal(codingTag?.count, 3);

  const llmTag = tags.find((t) => t.key === 'llm');
  assert.equal(llmTag?.count, 2);

  assert.equal(paperMatchesSelectedTag(items[0], 'Coding Agent'), true);
  assert.equal(paperMatchesSelectedTag(items[1], 'coding-agent'), true);
  assert.equal(paperMatchesSelectedTag(items[1], 'LLM'), false);
  assert.equal(paperMatchesSelectedTag(items[1], '全部'), true);

  // Full-text extraction capability badge classifier
  assert.equal(resolveFullTextCapability({ ...mkPaper('2512.01234', []) }).available, true);
  assert.equal(resolveFullTextCapability({ ...mkPaper('pmid-1', []), identifiers: { pmcid: 'PMC123456' } }).available, true);
  assert.equal(resolveFullTextCapability({ ...mkPaper('pmid-2', []), open_access: true }).available, true);
  assert.equal(resolveFullTextCapability({ ...mkPaper('gh-1', []), item_type: 'repo' }).available, true);
  assert.equal(
    resolveFullTextCapability({
      ...mkPaper('pmid-paywalled', []),
      open_access: false,
      links: { primary_url: 'https://www.nejm.org/doi/full/10.1056/NEJMoa000000' },
    }).available,
    false,
  );
});

test('buildLegalOaMirrorSites emits verified HTTPS international & Chinese medical OA mirror links', () => {
  const medPaper = {
    id: 'pmid-39990001',
    date: '2026-12-18',
    discipline: 'medicine' as const,
    title_en: 'Randomized Trial of Targeted Immunotherapy in Advanced Lung Cancer',
    title_zh: '晚期肺癌靶向免疫治疗随机对照试验',
    one_liner_zh: '',
    authors: ['Zhang W'],
    tags: ['Oncology'],
    identifiers: { doi: '10.1056/NEJMoa2500001', pmid: '39990001' },
    open_access: false,
    content_source: 'pubmed_abstract' as const,
    metrics: { upvotes: 0, relevance_score: 9, github_stars: 0 },
    links: { primary_url: 'https://pubmed.ncbi.nlm.nih.gov/39990001/' },
  } as Parameters<typeof buildLegalOaMirrorSites>[0];

  const bundle = buildLegalOaMirrorSites(medPaper);
  assert.equal(bundle.queryKind, 'doi');
  assert.equal(bundle.queryText, '10.1056/NEJMoa2500001');
  assert.equal(bundle.prioritizeChineseMedical, true);

  const intlIds = bundle.international.map((s) => s.id);
  for (const required of ['europe-pmc', 'openalex', 'core', 'unpaywall', 'medrxiv']) {
    assert.ok(intlIds.includes(required), `Missing international OA mirror: ${required}`);
  }
  const cnIds = bundle.domestic.map((s) => s.id);
  for (const required of ['pubscholar', 'chinaxiv', 'nsfc-or', 'sinomed']) {
    assert.ok(cnIds.includes(required), `Missing Chinese medical OA mirror: ${required}`);
  }

  for (const site of [...bundle.international, ...bundle.domestic]) {
    assert.match(site.url, /^https:\/\//i, `Non-HTTPS mirror URL: ${site.url}`);
  }
  assert.equal(
    bundle.international.find((s) => s.id === 'europe-pmc')?.url,
    'https://europepmc.org/article/MED/39990001',
  );
  assert.equal(
    bundle.international.find((s) => s.id === 'openalex')?.url,
    'https://openalex.org/works/https://doi.org/10.1056/NEJMoa2500001',
  );
  assert.equal(
    bundle.domestic.find((s) => s.id === 'nsfc-or')?.url,
    'https://ir.nsfc.gov.cn/',
  );
});

test('discoverLegalOaMirrors queries Unpaywall API by DOI and collects legal OA PDF URL', async () => {
  const seenUrls: string[] = [];
  const oa = await discoverLegalOaMirrors(
    {
      identifiers: { doi: '10.1056/NEJMoa2500001' },
      title: 'Targeted Immunotherapy Trial',
      allowArxivTitleSearch: false,
    },
    {
      async getText(url) {
        seenUrls.push(url);
        if (url.startsWith('https://api.unpaywall.org/v2/')) {
          return {
            ok: true,
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              is_oa: true,
              oa_status: 'green',
              best_oa_location: {
                url_for_pdf: 'https://repository.example.edu/papers/trial-oa.pdf',
                url_for_landing_page: 'https://repository.example.edu/papers/trial',
              },
            }),
          };
        }
        return { ok: false, status: 404, contentType: 'text/plain', body: '' };
      },
      async getBinary() {
        return null;
      },
      extractHtmlMarkdown() {
        return '';
      },
    },
  );
  assert.ok(seenUrls.some((u) => u.startsWith('https://api.unpaywall.org/v2/')));
  assert.ok(oa.sourcesQueried.includes('Unpaywall'));
  assert.ok(oa.matchedSources.includes('Unpaywall'));
  assert.ok(oa.oaPdfUrls.includes('https://repository.example.edu/papers/trial-oa.pdf'));
});

test('aggregatorConfig defaults to auto_best and discoverLegalOaMirrors respects custom toggles, CORE v3, and preferredProvider ordering', async () => {
  const def = createDefaultAggregatorConfig();
  assert.equal(def.mode, 'auto_best');
  assert.equal(isAggregatorActive('core', def), true);
  assert.equal(isAggregatorActive('unpaywall', def), true);

  const customCfg = {
    ...def,
    mode: 'custom' as const,
    enabled: { ...def.enabled, openalex: false, semantic_scholar: false },
    priorityOrder: ['core', 'unpaywall', ...def.priorityOrder.filter((x) => x !== 'core' && x !== 'unpaywall')],
  };
  assert.equal(isAggregatorActive('openalex', customCfg), false);
  assert.equal(resolveAggregatorPriority(customCfg)[0], 'core');
  assert.equal(resolveAggregatorPriority(customCfg, 'unpaywall')[0], 'unpaywall');

  const seenUrls: string[] = [];
  const oa = await discoverLegalOaMirrors(
    {
      identifiers: { doi: '10.1000/core-test' },
      title: 'Clinical Evaluation of Multimodal Diagnostic Models',
      allowArxivTitleSearch: false,
      aggregatorConfig: customCfg,
      preferredProvider: 'unpaywall',
    },
    {
      async getText(url) {
        seenUrls.push(url);
        if (url.startsWith('https://api.core.ac.uk/v3/search/works/')) {
          return {
            ok: true,
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              results: [
                {
                  doi: '10.1000/core-test',
                  title: 'Clinical Evaluation of Multimodal Diagnostic Models',
                  downloadUrl: 'https://core.ac.uk/download/pdf/999999.pdf',
                },
              ],
            }),
          };
        }
        if (url.startsWith('https://api.unpaywall.org/v2/')) {
          return {
            ok: true,
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              is_oa: true,
              best_oa_location: {
                url_for_pdf: 'https://univ.example.edu/unpaywall-first.pdf',
              },
            }),
          };
        }
        return { ok: false, status: 404, contentType: 'text/plain', body: '' };
      },
      async getBinary() {
        return null;
      },
      extractHtmlMarkdown() {
        return '';
      },
    },
  );

  // OpenAlex was disabled in custom mode so it must NOT be queried
  assert.equal(seenUrls.some((u) => u.includes('api.openalex.org')), false);
  assert.ok(oa.matchedSources.includes('CORE'));
  assert.ok(oa.matchedSources.includes('Unpaywall'));
  // preferredProvider='unpaywall' puts Unpaywall's PDF first ahead of CORE's PDF
  assert.equal(oa.oaPdfUrls[0], 'https://univ.example.edu/unpaywall-first.pdf');
  assert.ok(oa.oaPdfUrls.includes('https://core.ac.uk/download/pdf/999999.pdf'));
});

test('translateBlocksWithFreeNmt batches multiple blocks into 1 single dict-chrome-ex POST and fails over cleanly on 429', async () => {
  resetFreeNmtCooldowns();
  assert.deepEqual(parseGoogleBatchTranslateResponse('["一","二"]', 2), ['一', '二']);
  assert.deepEqual(parseGoogleBatchTranslateResponse('[["一","en"],["二","en"]]', 2), ['一', '二']);
  assert.deepEqual(parseGoogleBatchTranslateResponse('"单条"', 1), ['单条']);
  assert.equal(parseGoogleBatchTranslateResponse('["一"]', 2), null);

  const blocks = parseMarkdownBlocks(
    '## 1. Introduction\n\nWe optimize $x + y$ with `AdamW`.\n\nExperiments show strong gains.',
  ).filter((b) => b.translatable);
  assert.equal(blocks.length, 3);

  const calledUrls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    calledUrls.push(url);
    // Simulate clients5 returning 429 -> must fail over to translate.googleapis.com/translate_a/t in 1 single batch request!
    if (url.includes('clients5.google.com')) {
      return new Response('<html>Sorry</html>', { status: 429 });
    }
    if (url.includes('translate.googleapis.com/translate_a/t')) {
      return new Response(
        JSON.stringify([
          '1. 引言',
          '我们使用 [[CODE_0]] 优化 [[MATH_1]]。',
          '实验显示出显著提升。',
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('unexpected', { status: 500 });
  };

  const res = await translateBlocksWithFreeNmt({ blocks, fetchImpl: fakeFetch });
  assert.equal(res.provider, 'google');
  // 1 failed clients5 call + 1 succeeded google_batch call for ALL 3 blocks (NOT 3 separate calls!)
  assert.equal(calledUrls.length, 2);
  assert.equal(res.translations[blocks[0].hash], '## 1. 引言');
  assert.equal(res.translations[blocks[1].hash], '我们使用 `AdamW` 优化 $x + y$。');
  assert.equal(res.translations[blocks[2].hash], '实验显示出显著提升。');

  // Second call MUST skip cooled-down clients5 and hit google_batch directly in 1 single request!
  calledUrls.length = 0;
  const res2 = await translateBlocksWithFreeNmt({ blocks, fetchImpl: fakeFetch });
  assert.equal(calledUrls.length, 1);
  assert.ok(calledUrls[0].includes('translate.googleapis.com/translate_a/t'));
  assert.equal(Object.keys(res2.translations).length, 3);
  resetFreeNmtCooldowns();
});

test('formatStructuredTextToNativeMarkdown promotes academic section headers for native TOC', () => {
  const md = formatStructuredTextToNativeMarkdown(
    'RHPN2 Facilitates Viral Factory Expansion',
    'Abstract\n\nWe identify RHPN2 as a key regulator.\n\n1. Introduction\n\nViral factories rely on actin remodeling.\n\n2.1 Experimental Setup\n\nCells were imaged at 48 hours.\n\nDiscussion\n\nThese findings clarify host-pathogen dynamics.',
  );
  const toc = extractTocHeadings(md);
  assert.ok(toc.some((h) => h.text === 'Abstract' && h.level === 2));
  assert.ok(toc.some((h) => h.text === '1. Introduction' && h.level === 2));
  assert.ok(toc.some((h) => h.text === '2.1 Experimental Setup' && h.level === 3));
  assert.ok(toc.some((h) => h.text === 'Discussion' && h.level === 2));
});

test('TOC priority translation scheduler preempts queue on section jump and tracks active heading accurately', () => {
  const md = [
    '# Sample Clinical Study',
    '',
    '  ## 1. Introduction',
    '',
    'Intro paragraph alpha explaining the study context.',
    '',
    '## 2. Methods',
    '',
    'Methods paragraph beta describing cohort randomization.',
    '',
    '### 2.1 Statistical Plan',
    '',
    'Statistical paragraph gamma covering Cox regression.',
    '',
    '## 3. Discussion',
    '',
    'Discussion paragraph delta summarizing clinical impact.',
  ].join('\n');

  const blocks = parseMarkdownBlocks(md);
  const toc = extractTocHeadings(md);
  // Indented heading "## 1. Introduction" must match between extractTocHeadings and parseMarkdownBlocks!
  assert.equal(toc.length, 4);
  for (const h of toc) {
    assert.ok(
      blocks.some((b) => b.headingId === h.id),
      `Missing matching headingId ${h.id} in parseMarkdownBlocks`,
    );
  }

  const tocHashes = collectTocHeadingHashes(blocks);
  assert.equal(tocHashes.length, 4);

  const section3Hashes = collectSectionPriorityHashes(blocks, toc[3].id, 8);
  assert.equal(section3Hashes.length, 2); // heading + Discussion paragraph

  const validHashes = new Set(blocks.filter((b) => b.translatable).map((b) => b.hash));
  const initialPrefetch = blocks.filter((b) => b.translatable).map((b) => b.hash);
  const step1 = mergePriorityTranslationQueue(
    { urgent: [], prefetch: [] },
    initialPrefetch,
    'prefetch',
    {},
    validHashes,
    new Set(),
  );
  assert.equal(step1.addedPrefetch, true);
  assert.equal(step1.queues.prefetch.length, validHashes.size);

  // Jumping to section 3 MUST hoist its heading + body to the VERY front of urgent and strip them from prefetch!
  const step2 = mergePriorityTranslationQueue(
    step1.queues,
    section3Hashes,
    'urgent',
    {},
    validHashes,
    new Set(),
  );
  assert.equal(step2.addedUrgent, true);
  assert.deepEqual(step2.queues.urgent, section3Hashes);
  assert.equal(step2.queues.prefetch.includes(section3Hashes[0]), false);
  assert.equal(step2.queues.prefetch.includes(section3Hashes[1]), false);

  // Active heading resolution based on viewport tops
  assert.equal(
    findActiveHeadingId([
      { id: '1-introduction', top: -640 },
      { id: '2-methods', top: -120 },
      { id: '21-statistical-plan', top: 72 },
      { id: '3-discussion', top: 520 },
    ], 110),
    '21-statistical-plan',
  );
  assert.equal(
    findActiveHeadingId([
      { id: '1-introduction', top: 300 },
      { id: '2-methods', top: 900 },
    ], 110),
    '1-introduction',
  );
  // Short tail section near bottom of page must highlight as active when scrolled to bottom
  assert.equal(
    findActiveHeadingId(
      [
        { id: '1-introduction', top: -1400 },
        { id: '2-methods', top: -400 },
        { id: '3-discussion', top: 580 },
      ],
      110,
      { isAtPageBottom: true, viewportHeight: 844 },
    ),
    '3-discussion',
  );
});
