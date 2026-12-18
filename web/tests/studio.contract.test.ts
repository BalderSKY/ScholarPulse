import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import type {
  FeedHttpAdapter,
  IntelSourceRecord,
  NotesRepository,
  ReadingRepository,
  StudioProfileSnapshot,
  StudioRepository,
} from '../src/studio/contracts.ts';
import { createDefaultSources, createDefaultTopics } from '../src/studio/defaults.ts';
import { clampFeedDate, diffIsoDays, isValidIsoDate, toLocalIsoDate } from '../src/studio/dateUtils.ts';
import { InMemoryStudioRepository } from '../src/studio/studioRepository.ts';
import { InMemoryNotesRepository } from '../src/studio/notesRepository.ts';
import { InMemoryReadingRepository } from '../src/studio/readingRepository.ts';
import {
  buildWeeklyResearchDigest,
  computeReadingAnalytics,
} from '../src/studio/readingAnalytics.ts';
import {
  buildOnboardingBundle,
  createDefaultPermissionPolicy,
  getDisciplinePack,
} from '../src/studio/disciplinePacks.ts';
import {
  buildJournalTierImportBundle,
  buildOpenAccessImportBundle,
  classifySourceAccessTier,
  getJournalCatalog,
  JOURNAL_CATALOG,
} from '../src/studio/journalCatalog.ts';
import {
  extractRepoIntelCard,
  fetchGitHubRadarSource,
  fetchGitHubRepoReadme,
  parseGitHubTrendingHtml,
  parseOssInsightTrendsJson,
  rewriteGithubRelativeMarkdownUrls,
} from '../src/studio/githubRadarFetcher.ts';
import { InMemoryWorkspaceRepository } from '../src/studio/workspaceRepository.ts';
import {
  extractClinicalEvidenceCard,
  STUDY_DESIGN_META,
} from '../src/studio/clinicalCard.ts';
import {
  convertJatsXmlToMarkdown,
  fetchEuropePmcFullTextMarkdown,
  parsePubMedEfetchXml,
} from '../src/studio/biomedicalFetcher.ts';
import {
  buildPermittedToolSet,
  evaluateAgentToolPermission,
  exportWorkspaceConfigJson,
  InMemoryAgentAuditRepository,
  parseWorkspaceConfigJson,
  resolveToolRiskTier,
} from '../src/studio/agentPermissions.ts';
import {
  exportNotesCollectionToObsidianMarkdown,
  extractHashtagsFromMarkdown,
  extractWikiLinksFromMarkdown,
  queryStructuredNotes,
} from '../src/studio/notesQuery.ts';
import { createSourceFetchPipeline, parseRssOrAtomXml } from '../src/studio/sourceFetcher.ts';
import { evaluateFeedWithProfile } from '../src/studio/personalization.ts';
import {
  ALL_CAPABILITY_NAMES,
  normalizeCapabilityArgs,
  renderPermittedToolDocs,
  resolveCapabilityRiskTier,
  validateCapabilityArgs,
} from '../src/studio/capabilityRegistry.ts';
import { sanitizeDeclarativeUiBlocks } from '../src/studio/uiProtocol.ts';
import {
  exportChartToSvgXml,
  exportFlowToSvgXml,
  exportMindmapToSvgXml,
  parseDeclarativeUiFence,
  parseMermaidFence,
  parseSafeSvgMarkup,
  serializeSvgCanvasToXml,
} from '../src/studio/diagramParser.ts';
import {
  extractImagesFromHtml,
  fetchWebImagesFromUrl,
  searchOpenWebImages,
} from '../src/studio/webImageFetcher.ts';
import {
  evaluateViewWidgetBlocks,
  executeSourceRecipe,
  safeGetByDotPath,
  validateLabPayload,
} from '../src/studio/labEngine.ts';
import { InMemoryLabRepository } from '../src/studio/labRepository.ts';
import {
  parseSourcesYamlToBundle,
  serializeProfileToSourcesYaml,
} from '../src/studio/sourcesYamlCodec.ts';
import {
  clearStudioUndoRegistry,
  executeManageNotesTool,
  executeManageReadingTool,
  executeManageSourcesTool,
  executeManageTopicsTool,
  undoStudioPatchById,
} from '../src/studio/studioAgentTools.ts';
import { DEFAULT_RANKING_WEIGHTS } from '../src/lib/ranking.ts';
import {
  ALL_UNIFIED_TOOLS,
  executeUnifiedTool,
  parseOfflineDeterministicPlan,
  resolveModelToolInvocation,
  runUnifiedAgentTurn,
} from '../src/lib/unifiedAgent.ts';
import {
  AGENT_SKILL_CATEGORIES,
  buildAgentSkillCatalog,
  resolveSkillExecution,
  selectSkillBubblesForCategory,
} from '../src/lib/agentSkillCatalog.ts';
import {
  computeDrawerDragPreview,
  computeKeyboardSafeDrawerMetrics,
  resolveTargetHalfHeightVh,
  shouldSubmitOnEnterKey,
} from '../src/lib/chatWindowGestures.ts';
import { safeExternalHttpUrl, safeUrlTransform } from '../src/lib/markdown.ts';
import { parseVideoBlock } from '../src/lib/mediaMarkdown.ts';
import {
  completeJsonWithFallback,
  extractJsonFromLlmText,
  LlmJsonParseError,
  parseLlmJson,
  repairLlmJsonText,
} from '../src/lib/llmClient.ts';
import { protectInlineTokens, restoreInlineTokens } from '../src/lib/bilingual.ts';
import type { IndexPaperSummary } from '../src/types/paper.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_SRC = path.resolve(__dirname, '../src');
const PIPELINE_DIR = path.resolve(__dirname, '../../pipeline');

function listTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

// ============================================================================
// 1. Static Architecture & Cleanliness Gate (runs on every `just check`)
// ============================================================================

test('Architecture Gate: web/src/studio/* stays framework-free (zero React/UI/DOMParser imports)', () => {
  const studioDir = path.join(WEB_SRC, 'studio');
  const files = listTsFiles(studioDir);
  assert.ok(files.length >= 6, 'Expected core studio modules under web/src/studio/');

  const forbiddenImports = [
    /from\s+['"]react['"]/,
    /from\s+['"]react-dom/,
    /from\s+['"]react-router/,
    /from\s+['"]lucide-react['"]/,
    /from\s+['"]\.\.\/(?:pages|components)\//,
    /\bnew\s+DOMParser\s*\(/,
  ];

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf-8');
    const rel = path.relative(WEB_SRC, file);
    for (const pattern of forbiddenImports) {
      assert.equal(
        pattern.test(src),
        false,
        `[${rel}] violates studio domain purity (matched ${pattern})`,
      );
    }
  }
});

test('Architecture Gate: web/src/components/studio/* never directly touches db.ts, fetch(), or DOMParser', () => {
  const compDir = path.join(WEB_SRC, 'components', 'studio');
  const files = listTsFiles(compDir);
  assert.ok(files.length >= 3, 'Expected thin Studio UI panels under web/src/components/studio/');

  const forbidden = [
    /from\s+['"]\.\.\/\.\.\/lib\/db['"]/,
    /\bfetch\s*\(/,
    /\bnew\s+DOMParser\s*\(/,
  ];

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf-8');
    const rel = path.relative(WEB_SRC, file);
    for (const pattern of forbidden) {
      assert.equal(
        pattern.test(src),
        false,
        `[${rel}] must stay a thin presentation panel (matched ${pattern})`,
      );
    }
  }
});

test('Cleanliness Gate: dead legacy PaperChatDrawer.tsx is completely removed', () => {
  const legacyPath = path.join(WEB_SRC, 'components', 'PaperChatDrawer.tsx');
  assert.equal(fs.existsSync(legacyPath), false, 'PaperChatDrawer.tsx dead code must be deleted');
});

test('Cleanliness Gate: Phase 1 placeholder FutureSlotPanel.tsx is completely removed', () => {
  const slotPath = path.join(WEB_SRC, 'components', 'studio', 'FutureSlotPanel.tsx');
  assert.equal(
    fs.existsSync(slotPath),
    false,
    'FutureSlotPanel.tsx must be deleted once NotesPanel and ReadingPanel are live',
  );
});

// ============================================================================
// 2. Adapter-Agnostic StudioRepository Contract Suite
// ============================================================================

export async function verifyStudioRepositoryContract(createRepo: () => StudioRepository): Promise<void> {
  const repo = createRepo();

  // Idempotent seed on first boot
  const initial = await repo.loadProfile();
  assert.ok(initial.sources.length >= 8, 'Should seed default sources');
  assert.equal(initial.topics.length, 0, 'Fresh workspace should start with zero hardcoded topics (Stork clean canvas)');
  const rev0 = initial.revision;

  const again = await repo.loadProfile();
  assert.equal(again.sources.length, initial.sources.length);
  assert.equal(again.revision, rev0);

  // Validation: reject non-HTTPS RSS URL
  const badRss = await repo.execute({
    type: 'upsert_source',
    input: {
      name: 'Insecure RSS',
      kind: 'rss_feed',
      config: { kind: 'rss_feed', slug: 'bad', url: 'http://example.com/rss.xml', itemType: 'blog', maxItems: 5 },
    },
  });
  assert.equal(badRss.ok, false);
  if (!badRss.ok) assert.equal(badRss.code, 'VALIDATION_ERROR');

  // Upsert valid RSS with out-of-range authority -> clamped to 10.0
  const addedRss = await repo.execute({
    type: 'upsert_source',
    input: {
      name: 'Anthropic Research',
      kind: 'rss_feed',
      authorityScore: 99,
      config: {
        kind: 'rss_feed',
        slug: 'anthropic',
        url: 'https://www.anthropic.com/news/rss.xml',
        itemType: 'blog',
        maxItems: 6,
      },
    },
  });
  assert.equal(addedRss.ok, true);
  if (!addedRss.ok) return;
  assert.equal(addedRss.value.snapshot.revision, rev0 + 1);
  const created = addedRss.value.snapshot.sources.find((s) => s.id === addedRss.value.affectedId);
  assert.ok(created);
  assert.equal(created.authorityScore, 10);
  assert.equal(created.deletedAt, null);

  // Telemetry update should not create undo or corrupt fields
  await repo.recordFetchTelemetry(created.id, { fetchedAt: 1700000000000, itemCount: 5, error: null });
  const afterTel = await repo.loadProfile();
  const telRow = afterTel.sources.find((s) => s.id === created.id);
  assert.equal(telRow?.lastItemCount, 5);

  // Toggle source + undo restores exact enabled state
  const toggled = await repo.execute({ type: 'toggle_source', id: created.id, enabled: false });
  assert.equal(toggled.ok, true);
  if (!toggled.ok) return;
  assert.equal(toggled.value.snapshot.sources.find((s) => s.id === created.id)?.enabled, false);

  const undoneToggle = await repo.undo(toggled.value.undoPatch);
  assert.equal(undoneToggle.ok, true);
  if (undoneToggle.ok) {
    assert.equal(undoneToggle.value.sources.find((s) => s.id === created.id)?.enabled, true);
  }

  // Upsert boost topic (weight clamped to 5.0) + mute topic (weight forced to 0)
  const boostRes = await repo.execute({
    type: 'upsert_topic',
    input: {
      label: 'World Model',
      keywords: ['World Model', '  video generation  ', 'world model'],
      polarity: 'boost',
      weight: 9.9,
      color: 'amber',
      pinned: true,
    },
  });
  assert.equal(boostRes.ok, true);
  if (!boostRes.ok) return;
  const boostRow = boostRes.value.snapshot.topics.find((t) => t.id === boostRes.value.affectedId);
  assert.ok(boostRow);
  assert.equal(boostRow.weight, 5.0);
  assert.deepEqual(boostRow.keywords, ['world model', 'video generation']);

  const muteRes = await repo.execute({
    type: 'upsert_topic',
    input: {
      label: 'No Wrapper',
      keywords: ['wrapper'],
      polarity: 'mute',
      weight: 4.0,
      muteBehavior: 'hide',
    },
  });
  assert.equal(muteRes.ok, true);
  if (!muteRes.ok) return;
  const muteRow = muteRes.value.snapshot.topics.find((t) => t.id === muteRes.value.affectedId);
  assert.ok(muteRow);
  assert.equal(muteRow.weight, 0);
  assert.equal(muteRow.muteBehavior, 'hide');

  // Soft-remove custom source + undo restores it
  const removed = await repo.execute({ type: 'remove_source', id: created.id });
  assert.equal(removed.ok, true);
  if (!removed.ok) return;
  assert.equal(removed.value.snapshot.sources.some((s) => s.id === created.id), false);

  const restored = await repo.undo(removed.value.undoPatch);
  assert.equal(restored.ok, true);
  if (restored.ok) {
    assert.equal(restored.value.sources.some((s) => s.id === created.id), true);
  }
}

test('StudioRepository Contract: InMemoryStudioRepository satisfies all invariants & atomic undo', async () => {
  await verifyStudioRepositoryContract(() => new InMemoryStudioRepository());
});

// ============================================================================
// 3. SourceFetchPipeline + StubFeedHttpAdapter Contract Tests
// ============================================================================

test('SourceFetchPipeline: zero-DOM RSS 2.0, Atom 1.0, arXiv, GitHub, HN & error isolation', async () => {
  const dirtyRssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Lab Feed</title>
    <item>
      <title><![CDATA[Agent &amp; World Model: "Zero-Shot" &#x2014; Demo]]></title>
      <link>https://lab.example.com/posts/world-model?utm_source=rss</link>
      <pubDate>Mon, 08 Dec 2026 10:00:00 GMT</pubDate>
      <dc:creator>Dr. Lin</dc:creator>
      <content:encoded><![CDATA[<p>Core insight <b>here</b> <script>alert(1)</script></p>]]></content:encoded>
    </item>
  </channel>
</rss>`;

  const atomXml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>SimonW</title>
  <entry>
    <title>Context Engineering Notes</title>
    <link rel="alternate" href="https://simonwillison.net/2026/Dec/8/context/"/>
    <published>2026-12-08T08:00:00Z</published>
    <author><name>Simon Willison</name></author>
    <summary type="html">&lt;p&gt;Practical patterns for long-running agents.&lt;/p&gt;</summary>
  </entry>
</feed>`;

  const arxivXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2612.01234v2</id>
    <published>2026-12-08T01:00:00Z</published>
    <title>Unified World Models for Coding Agents</title>
    <summary>We propose a unified world model for multi-step software engineering.</summary>
    <author><name>Alice</name></author>
  </entry>
</feed>`;

  const githubJson = JSON.stringify({
    items: [
      {
        full_name: 'OpenAgentLab/awesome-agent',
        html_url: 'https://github.com/OpenAgentLab/awesome-agent',
        description: 'Open-source coding agent harness with MCP support',
        stargazers_count: 680,
        topics: ['ai-agent', 'mcp'],
        pushed_at: '2026-12-08T05:00:00Z',
        owner: { login: 'OpenAgentLab' },
      },
    ],
  });

  const hnJson = JSON.stringify({
    hits: [
      {
        objectID: '42345678',
        title: 'Show HN: Fast local MCP coding agent runtime',
        url: 'https://fastmcp.example.com',
        points: 210,
        num_comments: 64,
        author: 'builder',
        created_at: '2026-12-08T06:00:00Z',
      },
    ],
  });

  // Verify pure XML parser directly on dirty RSS
  const parsed = parseRssOrAtomXml(dirtyRssXml, 5);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.value.items.length, 1);
    assert.equal(parsed.value.items[0].title, 'Agent & World Model: "Zero-Shot" — Demo');
    assert.equal(parsed.value.items[0].author, 'Dr. Lin');
    assert.equal(parsed.value.items[0].summary.includes('alert(1)'), false);
  }

  const stubHttp: FeedHttpAdapter = {
    kind: 'stub',
    async getText(url) {
      if (url.includes('lab.example.com')) return { ok: true, value: { status: 200, contentType: 'application/xml', body: dirtyRssXml } };
      if (url.includes('simonwillison.net')) return { ok: true, value: { status: 200, contentType: 'application/atom+xml', body: atomXml } };
      if (url.includes('export.arxiv.org')) return { ok: true, value: { status: 200, contentType: 'application/atom+xml', body: arxivXml } };
      if (url.includes('api.github.com')) return { ok: true, value: { status: 200, contentType: 'application/json', body: githubJson } };
      if (url.includes('hn.algolia.com')) {
        // Must URL-encode `>=` so HN Algolia doesn't return HTTP 400
        assert.equal(url.includes('>='), false, 'HN query must percent-encode >=');
        return { ok: true, value: { status: 200, contentType: 'application/json', body: hnJson } };
      }
      if (url.includes('cors-blocked.example.com')) {
        return { ok: false, code: 'CORS_BLOCKED', message: 'Blocked by browser CORS' };
      }
      return { ok: false, code: 'SSRF_BLOCKED', message: 'Private network rejected' };
    },
  };

  const pipeline = createSourceFetchPipeline(stubHttp);
  const now = Date.now();
  const testSources: IntelSourceRecord[] = [
    {
      id: 'src-rss-lab',
      name: 'Lab Feed',
      kind: 'rss_feed',
      enabled: true,
      authorityScore: 9.0,
      builtIn: false,
      config: { kind: 'rss_feed', slug: 'lab', url: 'https://lab.example.com/rss.xml', itemType: 'blog', maxItems: 5 },
      lastFetchedAt: null,
      lastItemCount: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: 'src-rss-simon',
      name: 'SimonW',
      kind: 'rss_feed',
      enabled: true,
      authorityScore: 8.8,
      builtIn: true,
      config: { kind: 'rss_feed', slug: 'simonw', url: 'https://simonwillison.net/atom/everything/', itemType: 'blog', maxItems: 5 },
      lastFetchedAt: null,
      lastItemCount: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: 'src-arxiv',
      name: 'arXiv',
      kind: 'arxiv_category',
      enabled: true,
      authorityScore: 7.5,
      builtIn: true,
      config: { kind: 'arxiv_category', categories: ['cs.AI'], maxResults: 5 },
      lastFetchedAt: null,
      lastItemCount: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: 'src-gh',
      name: 'GitHub',
      kind: 'github_query',
      enabled: true,
      authorityScore: 8.2,
      builtIn: true,
      config: { kind: 'github_query', queries: ['topic:ai-agent stars:>=30'], lookbackDays: 14, maxResults: 5 },
      lastFetchedAt: null,
      lastItemCount: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: 'src-hn',
      name: 'HN',
      kind: 'hacker_news',
      enabled: true,
      authorityScore: 8.0,
      builtIn: true,
      config: { kind: 'hacker_news', minPoints: 45, keywords: ['mcp', 'agent'], maxResults: 5 },
      lastFetchedAt: null,
      lastItemCount: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: 'src-cors-fail',
      name: 'Blocked RSS',
      kind: 'rss_feed',
      enabled: true,
      authorityScore: 8.0,
      builtIn: false,
      config: { kind: 'rss_feed', slug: 'blocked', url: 'https://cors-blocked.example.com/rss', itemType: 'blog', maxItems: 5 },
      lastFetchedAt: null,
      lastItemCount: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
  ];

  const batch = await pipeline.fetchAllEnabled(testSources, { date: '2026-12-08' });
  assert.equal(batch.succeeded.length, 5);
  assert.equal(batch.failed.length, 1);
  assert.equal(batch.failed[0].code, 'CORS_BLOCKED');

  const allFetched = batch.succeeded.flatMap((s) => s.items);
  // Check exact ID parity with pipeline/connectors.py (hyphenated safe IDs)
  const rssItem = allFetched.find((i) => i.sources?.includes('rss:lab'));
  assert.ok(rssItem);
  assert.match(rssItem.id, /^rss-lab-[a-f0-9]{12}$/);

  const arxivItem = allFetched.find((i) => i.sources?.includes('arxiv'));
  assert.equal(arxivItem?.id, '2612.01234');

  const ghItem = allFetched.find((i) => i.sources?.includes('github'));
  assert.equal(ghItem?.id, 'gh-openagentlab-awesome-agent');

  const hnItem = allFetched.find((i) => i.sources?.includes('hn'));
  assert.equal(hnItem?.id, 'hn-42345678');
});

// ============================================================================
// 4. Personalization Engine (Formula D: Hill + Priority Lift + Source/Mute)
// ============================================================================

test('evaluateFeedWithProfile: source disable, authority override, Formula D boost, mute hide/demote & Topic Lens', () => {
  const mkItem = (overrides: Partial<IndexPaperSummary>): IndexPaperSummary => ({
    id: overrides.id ?? '2612.00001',
    date: '2026-12-08',
    item_type: overrides.item_type ?? 'paper',
    sources: overrides.sources ?? ['hf'],
    title_en: overrides.title_en ?? 'Generic Paper',
    title_zh: overrides.title_zh ?? '普通论文',
    authors: ['Author'],
    published_at: '2026-12-08T00:00:00Z',
    metrics: overrides.metrics ?? { upvotes: 20, github_stars: 0, relevance_score: 5, source_count: 1 },
    links: { hf_url: null, arxiv_url: null, pdf_url: null, github_repo: null, project_page: null },
    tags: overrides.tags ?? ['LLM'],
    one_liner_zh: overrides.one_liner_zh ?? '摘要',
    content_source: 'hf_md',
    content_path: 'content/x.md',
  });

  const items: IndexPaperSummary[] = [
    mkItem({ id: 'p-wm', title_en: 'Embodied World Model Planning', sources: ['hf'], tags: ['World Model'] }),
    mkItem({ id: 'p-hn', title_en: 'HN Discussion on Inference', item_type: 'discussion', sources: ['hn'] }),
    mkItem({ id: 'p-wrap', title_en: 'Thin Wrapper Tool', sources: ['github'], item_type: 'repo' }),
    mkItem({ id: 'p-bench', title_en: 'Yet Another Benchmark Suite', sources: ['hf'] }),
  ];

  const now = Date.now();
  const sources = createDefaultSources(now).map((s) =>
    s.kind === 'hacker_news' ? { ...s, enabled: false } : s,
  );
  const topics = [
    {
      id: 'topic-world-model',
      label: 'World Model',
      keywords: ['world model'],
      polarity: 'boost' as const,
      weight: 4.8,
      muteBehavior: 'hide' as const,
      color: 'amber' as const,
      pinned: true,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: 'topic-agent',
      label: 'AI Agent',
      keywords: ['agent'],
      polarity: 'boost' as const,
      weight: 2.2,
      muteBehavior: 'hide' as const,
      color: 'cyan' as const,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: 'topic-mute-wrap',
      label: 'No Wrapper',
      keywords: ['wrapper'],
      polarity: 'mute' as const,
      weight: 0,
      muteBehavior: 'hide' as const,
      color: 'rose' as const,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: 'topic-mute-bench',
      label: 'Demote Bench',
      keywords: ['benchmark'],
      polarity: 'mute' as const,
      weight: 0,
      muteBehavior: 'demote' as const,
      color: 'slate' as const,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
  ];

  const profile: StudioProfileSnapshot = { sources, topics, revision: 1 };
  const result = evaluateFeedWithProfile(items, profile, DEFAULT_RANKING_WEIGHTS);

  assert.equal(result.hiddenBySourceCount, 1, 'Disabled HN source should hide p-hn');
  assert.equal(result.hiddenByMuteCount, 1, 'Mute hide rule should hide p-wrap');
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].item.id, 'p-wm', 'Boosted World Model should rank #1');
  assert.ok(result.items[0].matchedTopics.some((t) => t.id === 'topic-world-model'));
  assert.ok(result.items[0].effectiveBreakdown.topic_match < 9.9, 'Hill curve avoids premature 10.0 saturation');

  const bench = result.items.find((r) => r.item.id === 'p-bench');
  assert.ok(bench?.demoted, 'Benchmark item should be demoted');
  assert.ok((bench?.finalScore ?? 99) < result.items[0].finalScore * 0.65);

  // includeHiddenMuted reveals p-wrap
  const revealed = evaluateFeedWithProfile(items, profile, DEFAULT_RANKING_WEIGHTS, { includeHiddenMuted: true });
  assert.equal(revealed.items.some((r) => r.item.id === 'p-wrap'), true);

  // Topic Lens focuses strictly on world-model items
  const lens = evaluateFeedWithProfile(items, profile, DEFAULT_RANKING_WEIGHTS, { focusTopicId: 'topic-world-model' });
  assert.equal(lens.items.length, 1);
  assert.equal(lens.items[0].item.id, 'p-wm');
});

// ============================================================================
// 5. Cross-Language TS <-> Python sources.yaml Round-Trip Test
// ============================================================================

test('sourcesYamlCodec: TS round-trip & direct Python yaml.safe_load + ranker.py parity', () => {
  const now = Date.now();
  const profile: StudioProfileSnapshot = {
    sources: [
      ...createDefaultSources(now).map((s) => (s.kind === 'hacker_news' ? { ...s, enabled: false } : s)),
      {
        id: 'src-rss-custom',
        name: 'Custom: "AI" & Systems',
        kind: 'rss_feed',
        enabled: true,
        authorityScore: 9.1,
        builtIn: false,
        config: {
          kind: 'rss_feed',
          slug: 'customai',
          url: 'https://custom.example.com/feed.xml',
          itemType: 'blog',
          maxItems: 6,
        },
        lastFetchedAt: null,
        lastItemCount: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      },
    ],
    topics: [
      {
        id: 'topic-world-model',
        label: 'World Model',
        keywords: ['world model', 'video generation'],
        polarity: 'boost',
        weight: 4.5,
        muteBehavior: 'hide',
        color: 'amber',
        pinned: true,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      },
      {
        id: 'topic-mute-wrapper',
        label: 'No Wrapper',
        keywords: ['wrapper', 'boilerplate'],
        polarity: 'mute',
        weight: 0,
        muteBehavior: 'hide',
        color: 'rose',
        pinned: false,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      },
    ],
    revision: 3,
  };

  const yamlText = serializeProfileToSourcesYaml(profile, DEFAULT_RANKING_WEIGHTS);
  const parsed = parseSourcesYamlToBundle(yamlText);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.value.sources.find((s) => s.kind === 'hacker_news')?.enabled, false);
    const customRss = parsed.value.sources.find(
      (s) => s.config.kind === 'rss_feed' && s.config.slug === 'customai',
    );
    assert.equal(customRss?.name, 'Custom: "AI" & Systems');
    const wm = parsed.value.topics.find((t) => t.label === 'World Model');
    assert.deepEqual(wm?.keywords, ['world model', 'video generation']);
    assert.equal(wm?.weight, 4.5);
    const mute = parsed.value.topics.find((t) => t.polarity === 'mute');
    assert.deepEqual(mute?.keywords, ['wrapper', 'boilerplate']);
  }

  // Real Python yaml.safe_load + pipeline/ranker.py cross-check
  const pyOut = execFileSync(
    'uv',
    [
      'run',
      '--project',
      PIPELINE_DIR,
      'python',
      '-c',
      `
import json, sys, yaml
sys.path.insert(0, ${JSON.stringify(PIPELINE_DIR)})
from ranker import compute_topic_match, filter_muted_items
doc = yaml.safe_load(sys.stdin.read())
s1, l1 = compute_topic_match({"title": "New Video Generation Architecture", "summary": ""}, doc["ranking"]["interest_topics"])
kept, muted = filter_muted_items(
    [{"id": "a", "title": "Good World Model"}, {"id": "b", "title": "Thin Wrapper Boilerplate"}],
    doc["ranking"].get("mute_topics") or [],
)
print(json.dumps({
    "rss_name": [r for r in doc["sources"]["rss_feeds"] if r["id"] == "customai"][0]["name"],
    "hn_enabled": doc["sources"]["hacker_news"]["enabled"],
    "multi_kw_score": s1,
    "multi_kw_labels": l1,
    "kept_ids": [x["id"] for x in kept],
    "muted_count": muted,
}))
`,
    ],
    { input: yamlText, encoding: 'utf-8' },
  );

  const cross = JSON.parse(pyOut);
  assert.equal(cross.rss_name, 'Custom: "AI" & Systems');
  assert.equal(cross.hn_enabled, false);
  assert.ok(cross.multi_kw_score > 7.0, 'Python ranker must match secondary keyword "video generation"');
  assert.deepEqual(cross.multi_kw_labels, ['World Model']);
  assert.deepEqual(cross.kept_ids, ['a']);
  assert.equal(cross.muted_count, 1);
});

// ============================================================================
// 6. Agent Tools + Atomic Undo Registry Contract Tests
// ============================================================================

test('studioAgentTools: manage_topics & manage_sources execute + one-click undo restores state', async () => {
  clearStudioUndoRegistry();
  const repo = new InMemoryStudioRepository();

  const topicRes = await executeManageTopicsTool(
    { action: 'upsert_boost', label: 'RLVR', keywords: ['rlvr', 'verifiable rewards'], weight: 4.2 },
    { repo },
  );
  assert.equal(topicRes.ok, true);
  assert.ok(topicRes.undoPatchId);

  let snap = await repo.loadProfile();
  assert.equal(snap.topics.some((t) => t.label === 'RLVR' && t.weight === 4.2), true);

  // Undo via registered patch ID
  const undone = await undoStudioPatchById(topicRes.undoPatchId!, repo);
  assert.equal(undone.ok, true);
  snap = await repo.loadProfile();
  assert.equal(snap.topics.some((t) => t.label === 'RLVR'), false);

  // Toggle Hacker News off via Agent tool, then undo
  const srcRes = await executeManageSourcesTool(
    { action: 'toggle', query: 'hacker news', enabled: false },
    { repo },
  );
  assert.equal(srcRes.ok, true);
  assert.ok(srcRes.undoPatchId);
  snap = await repo.loadProfile();
  assert.equal(snap.sources.find((s) => s.kind === 'hacker_news')?.enabled, false);

  await undoStudioPatchById(srcRes.undoPatchId!, repo);
  snap = await repo.loadProfile();
  assert.equal(snap.sources.find((s) => s.kind === 'hacker_news')?.enabled, true);
});

// ============================================================================
// 7. Phase 2 — NotesRepository Contract, notesQuery & Agent manage_notes Tests
// ============================================================================

export async function verifyNotesRepositoryContract(createRepo: () => NotesRepository): Promise<void> {
  const repo = createRepo();
  const initial = await repo.loadNotes();
  assert.equal(initial.notes.length, 0);

  // Validation: reject empty body + empty quote
  const emptyRes = await repo.execute({
    type: 'upsert_note',
    input: { kind: 'topic_note', bodyMarkdown: '   ' },
  });
  assert.equal(emptyRes.ok, false);
  if (!emptyRes.ok) assert.equal(emptyRes.code, 'VALIDATION_ERROR');

  // Validation: paper_note & highlight require paperId
  const missingPaper = await repo.execute({
    type: 'upsert_note',
    input: { kind: 'paper_note', bodyMarkdown: 'Great method' },
  });
  assert.equal(missingPaper.ok, false);

  // Deduplicate quick-quote highlights by (paperId, blockHash)
  const hl1 = await repo.execute({
    type: 'upsert_note',
    input: {
      kind: 'highlight',
      paperId: '2512.01234',
      paperTitle: 'RepoGraph-R1',
      blockHash: 'blk-42',
      quote: 'Budgeted subgraph selection reduces context tokens by 60%.',
      bodyMarkdown: '',
    },
  });
  assert.equal(hl1.ok, true);
  const hl2 = await repo.execute({
    type: 'upsert_note',
    input: {
      kind: 'highlight',
      paperId: '2512.01234',
      paperTitle: 'RepoGraph-R1',
      blockHash: 'blk-42',
      quote: 'Budgeted subgraph selection reduces context tokens by 60%.',
      bodyMarkdown: '核心压缩点 #Context-Engineering [[2512.01234]]',
    },
  });
  assert.equal(hl2.ok, true);
  if (!hl1.ok || !hl2.ok) return;
  assert.equal(hl2.value.affectedId, hl1.value.affectedId, 'Duplicate blockHash highlight must deduplicate');
  assert.equal(hl2.value.snapshot.notes.length, 1);
  assert.deepEqual(hl2.value.snapshot.notes[0].tags, ['context-engineering']);
  assert.deepEqual(hl2.value.snapshot.notes[0].linkedPaperIds, ['2512.01234']);

  // Topic note forces paperId=null and pin moves it above unpinned notes
  const tp = await repo.execute({
    type: 'upsert_note',
    input: {
      kind: 'topic_note',
      paperId: 'should-be-nulled',
      title: 'Agent Architecture Synthesis',
      bodyMarkdown: 'Compare [[2512.01234]] and [[gh-org-repo]] #agent #强化学习',
      pinned: true,
    },
  });
  assert.equal(tp.ok, true);
  if (!tp.ok) return;
  assert.equal(tp.value.snapshot.notes[0].id, tp.value.affectedId, 'Pinned note must sort first');
  assert.equal(tp.value.snapshot.notes[0].paperId, null);
  assert.deepEqual(tp.value.snapshot.notes[0].linkedPaperIds, ['2512.01234', 'gh-org-repo']);

  // Soft-remove + atomic undo restores note cleanly
  const rm = await repo.execute({ type: 'remove_note', id: tp.value.affectedId });
  assert.equal(rm.ok, true);
  if (!rm.ok) return;
  assert.equal(rm.value.snapshot.notes.length, 1);

  const restored = await repo.undo(rm.value.undoPatch);
  assert.equal(restored.ok, true);
  if (restored.ok) {
    assert.equal(restored.value.notes.length, 2);
    assert.equal(restored.value.notes[0].id, tp.value.affectedId);
  }
}

test('NotesRepository Contract: InMemoryNotesRepository satisfies invariants, highlight dedup & atomic undo', async () => {
  await verifyNotesRepositoryContract(() => new InMemoryNotesRepository());
});

test('notesQuery: ignores Markdown headings/code/URL fragments, builds backlinks & exports Obsidian Markdown', async () => {
  const md = [
    '# Heading Should Not Be A Tag',
    '## Second Heading',
    'Check https://example.com/page#section-2 and `#inline-fake`.',
    '```python',
    '# python comment must be ignored',
    'x = "[[fake-in-code]]"',
    '```',
    'Real insight about #Agent #world-model and #强化学习 linking [[2512.01234]] + [[gh-open-agent]].',
  ].join('\n');

  assert.deepEqual(extractHashtagsFromMarkdown(md), ['agent', 'world-model', '强化学习']);
  assert.deepEqual(extractWikiLinksFromMarkdown(md), ['2512.01234', 'gh-open-agent']);

  const repo = new InMemoryNotesRepository();
  await repo.execute({
    type: 'upsert_note',
    input: {
      kind: 'topic_note',
      title: 'World Model Notes',
      topicIds: ['topic-world-model'],
      bodyMarkdown: md,
    },
  });
  const snap = await repo.loadNotes();
  const searched = queryStructuredNotes(snap.notes, { query: 'world-model', tag: 'agent' });
  assert.equal(searched.items.length, 1);
  assert.equal(searched.backlinksByPaperId['2512.01234']?.length, 1);

  const exported = exportNotesCollectionToObsidianMarkdown({
    title: 'Research Export',
    notes: searched.items,
    topicLabelsById: { 'topic-world-model': 'World Model' },
    exportedAt: '2026-12-11T12:00:00Z',
  });
  assert.match(exported, /^---\ntitle: "Research Export"/);
  assert.match(exported, /note_count: 1/);
  assert.match(exported, /\[\[2512\.01234\]\]/);
});

test('studioAgentTools: manage_notes writes, searches, summarizes & undoes cleanly', async () => {
  clearStudioUndoRegistry();
  const notesRepo = new InMemoryNotesRepository();
  const studioRepo = new InMemoryStudioRepository();

  const added = await executeManageNotesTool(
    {
      action: 'add_topic_note',
      title: 'RLVR Insights',
      bodyMarkdown: 'Verifiable rewards stabilize reasoning #rlvr [[2512.01234]]',
    },
    { notesRepo, studioRepo },
  );
  assert.equal(added.ok, true);
  assert.ok(added.undoPatchId);

  const found = await executeManageNotesTool({ action: 'search', query: 'rlvr' }, { notesRepo, studioRepo });
  assert.equal(found.ok, true);
  assert.match(found.observation, /RLVR Insights/);

  const summary = await executeManageNotesTool(
    { action: 'summarize_topic_notes', topic: 'rlvr' },
    { notesRepo, studioRepo },
  );
  assert.equal(summary.ok, true);
  assert.match(summary.observation, /2512\.01234/);

  const undone = await undoStudioPatchById(added.undoPatchId!);
  assert.equal(undone.ok, true);
  const afterUndo = await notesRepo.loadNotes();
  assert.equal(afterUndo.notes.length, 0);
});

// ============================================================================
// 8. Phase 3 — ReadingRepository Contract & Pure Analytics / Weekly Digest Tests
// ============================================================================

export async function verifyReadingRepositoryContract(createRepo: () => ReadingRepository): Promise<void> {
  const repo = createRepo();
  const initial = await repo.loadReading();
  assert.equal(initial.queue.length, 0);
  assert.equal(initial.sessions.length, 0);

  // Validation: reject empty paperId
  const badRes = await repo.execute({ type: 'set_status', paperId: '   ', status: 'later' });
  assert.equal(badRes.ok, false);
  if (!badRes.ok) assert.equal(badRes.code, 'VALIDATION_ERROR');

  // Add to 'later' queue and verify atomic undo removes it cleanly
  const laterRes = await repo.execute({
    type: 'set_status',
    paperId: '2512.01234',
    status: 'later',
    meta: { title: 'RepoGraph-R1', date: '2026-12-11', tags: ['Agent', 'Graph'] },
  });
  assert.equal(laterRes.ok, true);
  if (!laterRes.ok) return;
  assert.equal(laterRes.value.snapshot.queue.length, 1);
  assert.equal(laterRes.value.snapshot.queue[0].status, 'later');

  const undoneLater = await repo.undo(laterRes.value.undoPatch);
  assert.equal(undoneLater.ok, true);
  if (undoneLater.ok) {
    assert.equal(undoneLater.value.queue.length, 0);
  }

  // Re-add to 'later', then log jitter session (< 3s): updates progress only, NO session appended
  await repo.execute({
    type: 'set_status',
    paperId: '2512.01234',
    status: 'later',
    meta: { title: 'RepoGraph-R1', date: '2026-12-11', tags: ['Agent', 'World Model'] },
  });
  const jitter = await repo.execute({
    type: 'log_session',
    paperId: '2512.01234',
    day: '2026-12-11',
    durationSec: 2,
    progressPercent: 12,
  });
  assert.equal(jitter.ok, true);
  if (!jitter.ok) return;
  assert.equal(jitter.value.snapshot.sessions.length, 0, 'Sub-3s jitter must not append a session');
  assert.equal(jitter.value.snapshot.queue[0].sessionCount, 0);
  assert.equal(jitter.value.snapshot.queue[0].progressPercent, 12);
  assert.equal(jitter.value.snapshot.queue[0].status, 'reading');

  // Sleep/clock-jump clamp: 9999s must clamp strictly to 1800s; progress=90 auto-transitions to done
  const clamped = await repo.execute({
    type: 'log_session',
    paperId: '2512.01234',
    day: '2026-12-11',
    durationSec: 9999,
    progressPercent: 90,
  });
  assert.equal(clamped.ok, true);
  if (!clamped.ok) return;
  assert.equal(clamped.value.snapshot.sessions.length, 1);
  assert.equal(clamped.value.snapshot.sessions[0].durationSec, 1800, 'Session duration must clamp at 1800s');
  assert.equal(clamped.value.snapshot.queue[0].totalDurationSec, 1800);
  assert.equal(clamped.value.snapshot.queue[0].sessionCount, 1);
  assert.equal(clamped.value.snapshot.queue[0].status, 'done');
  assert.ok(clamped.value.snapshot.queue[0].finishedAt !== null);

  // Re-reading a 'done' paper at progress 20% must NOT downgrade status back to 'reading'
  const reread = await repo.execute({
    type: 'log_session',
    paperId: '2512.01234',
    day: '2026-12-11',
    durationSec: 120,
    progressPercent: 20,
  });
  assert.equal(reread.ok, true);
  if (!reread.ok) return;
  assert.equal(reread.value.snapshot.queue[0].status, 'done', 'Re-reading done paper must never downgrade');
  assert.equal(reread.value.snapshot.queue[0].totalDurationSec, 1920);
  assert.equal(reread.value.snapshot.queue[0].sessionCount, 2);
  assert.equal(reread.value.snapshot.queue[0].progressPercent, 90);

  // Atomic undo restores both queue and sessions
  const undoReread = await repo.undo(reread.value.undoPatch);
  assert.equal(undoReread.ok, true);
  if (undoReread.ok) {
    assert.equal(undoReread.value.sessions.length, 1);
    assert.equal(undoReread.value.queue[0].totalDurationSec, 1800);
    assert.equal(undoReread.value.queue[0].sessionCount, 1);
  }
}

test('ReadingRepository Contract: InMemoryReadingRepository enforces jitter guard, 1800s clamp, done preservation & undo', async () => {
  await verifyReadingRepositoryContract(() => new InMemoryReadingRepository());
});

test('readingAnalytics: 30-day heatmap, streak, NaN-free topic shares & cross-linked Weekly Digest', async () => {
  const ts = Date.parse('2026-12-11T12:00:00Z');
  const topics = [
    {
      id: 'topic-agent',
      label: 'AI Agent',
      keywords: ['agent'],
      polarity: 'boost' as const,
      weight: 2.5,
      muteBehavior: 'hide' as const,
      color: 'cyan' as const,
      pinned: true,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    },
    {
      id: 'topic-mcp',
      label: 'MCP',
      keywords: ['mcp'],
      polarity: 'boost' as const,
      weight: 2.2,
      muteBehavior: 'hide' as const,
      color: 'emerald' as const,
      pinned: false,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    },
  ];

  // Empty data must return 30 zero cells and zero NaN
  const emptyAnalytics = computeReadingAnalytics({
    reading: { queue: [], sessions: [], revision: 1 },
    topics,
    todayDay: '2026-12-11',
  });
  assert.equal(emptyAnalytics.heatmap30d.length, 30);
  assert.equal(emptyAnalytics.heatmap30d[0].day, '2026-11-12');
  assert.equal(emptyAnalytics.heatmap30d[29].day, '2026-12-11');
  assert.equal(emptyAnalytics.streakDays, 0);
  assert.deepEqual(emptyAnalytics.topicBreakdown, []);

  // Multi-day realistic reading snapshot + Phase 2 notes
  const readingRepo = new InMemoryReadingRepository();
  await readingRepo.execute({
    type: 'log_session',
    paperId: '2512.01234',
    day: '2026-12-09',
    durationSec: 600,
    progressPercent: 45,
    meta: { title: 'RepoGraph-R1 Agent Framework', date: '2026-12-09', tags: ['AI Agent', 'MCP'] },
  });
  await readingRepo.execute({
    type: 'log_session',
    paperId: '2512.01234',
    day: '2026-12-10',
    durationSec: 1200,
    progressPercent: 95,
    meta: { title: 'RepoGraph-R1 Agent Framework', date: '2026-12-09', tags: ['AI Agent', 'MCP'] },
  });
  await readingRepo.execute({
    type: 'set_status',
    paperId: '2512.01987',
    status: 'later',
    meta: { title: 'World Model Video Planning', date: '2026-12-11', tags: ['World Model'] },
  });

  const readingSnap = await readingRepo.loadReading();
  // Streak checked on 2026-12-11 when last active day is yesterday (2026-12-10) + day before (2026-12-09) = 2 days!
  const analytics = computeReadingAnalytics({
    reading: readingSnap,
    topics,
    todayDay: '2026-12-11',
  });
  assert.equal(analytics.heatmap30d.length, 30);
  assert.equal(analytics.streakDays, 2, 'Active yesterday + day before should maintain 2-day streak');
  assert.equal(analytics.totalReadingSec, 1800);
  assert.equal(analytics.weeklyReadingSec, 1800);
  assert.equal(analytics.completedTotal, 1);
  assert.equal(analytics.laterQueueCount, 1);
  assert.ok(analytics.topicBreakdown.length > 0);
  for (const row of analytics.topicBreakdown) {
    assert.equal(Number.isNaN(row.percent), false);
    assert.ok(row.percent >= 0 && row.percent <= 100);
  }
  const day10Cell = analytics.heatmap30d.find((c) => c.day === '2026-12-10');
  assert.equal(day10Cell?.durationSec, 1200);
  assert.equal(day10Cell?.intensity, 3);

  // Weekly digest cross-links Phase 2 notes + completed papers + later backlog
  const digestNoteTime = new Date(2026, 11, 10, 12, 0, 0).getTime();
  const notesRepo = new InMemoryNotesRepository([
    {
      id: 'note-hl-weekly-1',
      kind: 'highlight',
      paperId: '2512.01234',
      paperTitle: 'RepoGraph-R1 Agent Framework',
      topicIds: [],
      tags: ['agent'],
      linkedPaperIds: [],
      quote: 'Graph-guided retrieval trims token budget by 60%.',
      quoteZh: null,
      blockHash: 'blk-1',
      title: 'Graph-guided retrieval',
      bodyMarkdown: '本周核心收获 #agent',
      pinned: false,
      createdAt: digestNoteTime,
      updatedAt: digestNoteTime,
      deletedAt: null,
    },
  ]);
  const notesSnap = await notesRepo.loadNotes();

  const digest = buildWeeklyResearchDigest({
    reading: readingSnap,
    notes: notesSnap.notes,
    topics,
    todayDay: '2026-12-11',
  });
  assert.equal(digest.rangeLabel, '2026-12-05 ~ 2026-12-11');
  assert.equal(digest.stats.completedCount, 1);
  assert.equal(digest.stats.weeklyMinutes, 30);
  assert.equal(digest.stats.notesCreatedCount, 1);
  assert.equal(digest.stats.laterBacklogCount, 1);
  assert.match(digest.markdown, /\[\[2512\.01234\]\]/);
  assert.match(digest.markdown, /Graph-guided retrieval trims token budget/);
  assert.match(digest.markdown, /World Model Video Planning/);
});

test('studioAgentTools: manage_reading tracks stats, transitions status with undo & builds weekly digest', async () => {
  clearStudioUndoRegistry();
  const readingRepo = new InMemoryReadingRepository();
  const notesRepo = new InMemoryNotesRepository();
  const studioRepo = new InMemoryStudioRepository();

  const addedLater = await executeManageReadingTool(
    {
      action: 'set_status',
      paperId: '2512.01234',
      status: 'later',
      title: 'RepoGraph-R1',
    },
    { readingRepo, notesRepo, studioRepo, todayDay: '2026-12-11' },
  );
  assert.equal(addedLater.ok, true);
  assert.ok(addedLater.undoPatchId);

  const statsRes = await executeManageReadingTool(
    { action: 'stats' },
    { readingRepo, notesRepo, studioRepo, todayDay: '2026-12-11' },
  );
  assert.equal(statsRes.ok, true);
  assert.match(statsRes.observation, /稍后读.*1/);

  const digestRes = await executeManageReadingTool(
    { action: 'weekly_digest' },
    { readingRepo, notesRepo, studioRepo, todayDay: '2026-12-11' },
  );
  assert.equal(digestRes.ok, true);
  assert.match(digestRes.observation, /本周研究简报/);
  assert.match(digestRes.observation, /RepoGraph-R1/);

  const undone = await undoStudioPatchById(addedLater.undoPatchId!);
  assert.equal(undone.ok, true);
  const afterUndo = await readingRepo.loadReading();
  assert.equal(afterUndo.queue.length, 0);
});

// ============================================================================
// 9. v3.0 — Discipline Packs, Workspace Isolation, Biomedical & Agent Permissions
// ============================================================================

test('disciplinePacks: provides ai-cs & medicine packs, onboarding bundles & fail-safe default permission policy', () => {
  const aiPack = getDisciplinePack('ai-cs');
  const medPack = getDisciplinePack('medicine');
  assert.equal(aiPack.cardSchema, 'general');
  assert.equal(medPack.cardSchema, 'clinical_ebm');
  assert.ok(medPack.allowedSourceKinds.includes('pubmed_query'));
  assert.ok(medPack.allowedSourceKinds.includes('europe_pmc'));
  assert.ok(medPack.allowedSourceKinds.includes('biorxiv_medrxiv'));
  assert.ok(medPack.onboardingOptions.length >= 6);

  const bundle = buildOnboardingBundle(
    'medicine',
    ['clinical-core', 'oncology-io'],
    ['CAR-T', 'GLP-1'],
    'evidence_first',
  );
  assert.ok(bundle.sources.some((s) => s.kind === 'pubmed_query'));
  assert.ok(bundle.sources.some((s) => s.kind === 'europe_pmc'));
  assert.ok(bundle.sources.some((s) => s.kind === 'biorxiv_medrxiv'));
  assert.ok(bundle.sources.some((s) => s.kind === 'rss_feed'));
  assert.ok(bundle.topics.some((t) => t.keywords.includes('car-t')));
  assert.ok(bundle.topics.some((t) => t.keywords.includes('glp-1')));

  const policy = createDefaultPermissionPolicy();
  assert.equal(policy.tiers.L0_READ, 'allow');
  assert.equal(policy.tiers.L1_UI, 'allow');
  assert.equal(policy.tiers.L2_WRITE, 'allow');
  assert.equal(policy.tiers.L3_HIGH_RISK, 'ask');
  assert.equal(policy.allowCrossWorkspaceRead, false);

  // Curated Q1/Q2 & CNS top journal catalog covers both medicine & ai-cs
  const medJournals = getJournalCatalog('medicine');
  const aiJournals = getJournalCatalog('ai-cs');
  assert.ok(medJournals.length >= 25, `Expected >=25 Q1/Q2/CNS medical journals, got ${medJournals.length}`);
  assert.ok(aiJournals.length >= 10, `Expected >=10 Q1/Q2/CCF-A AI journals, got ${aiJournals.length}`);
  const medQ1Bundle = buildJournalTierImportBundle('medicine', ['CNS', 'Q1']);
  assert.ok(medQ1Bundle.sources.length >= 20);
  const aiQ1Bundle = buildJournalTierImportBundle('ai-cs', ['Q1']);
  assert.ok(aiQ1Bundle.sources.some((s) => s.name.includes('Nature Machine Intelligence')));
  assert.ok(aiQ1Bundle.sources.some((s) => s.name.includes('IEEE TPAMI')));
});

test('WorkspaceIsolationContract: workspaces seed/create/onboard/forbid built-in removal & repositories never call table-wide .clear()', async () => {
  const wsRepo = new InMemoryWorkspaceRepository();
  const snap = await wsRepo.loadWorkspaces();
  assert.equal(snap.workspaces.length, 3);
  assert.deepEqual(
    snap.workspaces.map((w) => w.id),
    ['ai-cs', 'github-radar', 'medicine'],
  );
  const aiWs = snap.workspaces.find((w) => w.id === 'ai-cs');
  const medWs = snap.workspaces.find((w) => w.id === 'medicine');
  const ghWs = snap.workspaces.find((w) => w.id === 'github-radar');
  assert.equal(aiWs?.onboardingCompleted, true);
  assert.equal(medWs?.onboardingCompleted, false);
  assert.equal(ghWs?.onboardingCompleted, false);

  // Built-in workspaces cannot be deleted
  const rmBuiltIn = await wsRepo.execute({ type: 'remove_workspace', workspaceId: 'medicine' });
  assert.equal(rmBuiltIn.ok, false);

  // Create custom project workspace, complete onboarding, update permissions, then soft-delete
  const created = await wsRepo.execute({
    type: 'create_workspace',
    input: { name: 'GLP-1 临床综述', discipline: 'medicine', icon: 'flask' },
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const customWs = created.value.workspaces.find((w) => w.name === 'GLP-1 临床综述');
  assert.ok(customWs);
  assert.equal(customWs.onboardingCompleted, false);

  const onboarded = await wsRepo.execute({
    type: 'complete_onboarding',
    workspaceId: customWs.id,
    selectedSubfields: ['neuro-cardio-metabolic'],
    rankingPreset: 'evidence_first',
  });
  assert.equal(onboarded.ok, true);
  if (onboarded.ok) {
    const updated = onboarded.value.workspaces.find((w) => w.id === customWs.id);
    assert.equal(updated?.onboardingCompleted, true);
    assert.deepEqual(updated?.selectedSubfields, ['neuro-cardio-metabolic']);
  }

  // Strict cross-workspace repository isolation (Review Focus #2)
  const aiStudio = new InMemoryStudioRepository({ workspaceId: 'ai-cs', discipline: 'ai-cs' });
  const medStudio = new InMemoryStudioRepository({ workspaceId: 'medicine', discipline: 'medicine' });
  const aiBefore = await aiStudio.loadProfile();
  const medWrite = await medStudio.execute({
    type: 'upsert_topic',
    input: { label: 'CAR-T Therapy', keywords: ['car-t'], polarity: 'boost', weight: 4.5 },
  });
  assert.equal(medWrite.ok, true);
  if (medWrite.ok) {
    assert.equal(medWrite.value.snapshot.topics.some((t) => t.label === 'CAR-T Therapy'), true);
    assert.equal(medWrite.value.snapshot.topics.every((t) => t.workspaceId === 'medicine'), true);
    await medStudio.undo(medWrite.value.undoPatch);
  }
  const aiAfter = await aiStudio.loadProfile();
  assert.deepEqual(aiAfter.topics.map((t) => t.id), aiBefore.topics.map((t) => t.id));

  // Static isolation guard: Dexie repositories must NEVER call table-wide .clear() on multi-workspace tables
  const repoFiles = [
    path.join(WEB_SRC, 'studio', 'studioRepository.ts'),
    path.join(WEB_SRC, 'studio', 'notesRepository.ts'),
    path.join(WEB_SRC, 'studio', 'readingRepository.ts'),
  ];
  const forbiddenClearRe =
    /db\.(intelSources|interestTopics|structuredNotes|readingQueue|readingSessions)\.clear\s*\(/;
  for (const file of repoFiles) {
    const src = fs.readFileSync(file, 'utf-8');
    assert.equal(
      forbiddenClearRe.test(src),
      false,
      `[${path.basename(file)}] MUST use workspace-scoped delete instead of table-wide .clear()`,
    );
  }
});

// ============================================================================
// 10. v3.0 Milestone B — Clinical EBM Card Extractor Contract Tests (Task 4)
// ============================================================================

test('clinicalCard: extracts RCT Level I / sample size / HR endpoint & basic science null sample size without fabrication', () => {
  const rct = extractClinicalEvidenceCard({
    title: 'Subcutaneous Semaglutide in Patients With Heart Failure With Preserved Ejection Fraction: A Phase 3 Randomized Controlled Trial',
    abstract:
      'BACKGROUND: Obesity-related heart failure with preserved ejection fraction lacks targeted pharmacotherapy. METHODS: We randomly assigned n = 1,248 patients with HFpEF and BMI >= 30 to receive once-weekly semaglutide 2.4 mg or matching placebo for 52 weeks. RESULTS: Semaglutide significantly reduced cardiovascular death or worsening heart failure events (HR 0.72, 95% CI 0.61-0.85, p < 0.001) compared with placebo. CONCLUSIONS: Semaglutide improves clinical outcomes in obese HFpEF.',
    journal: 'NEJM',
    publicationTypes: ['Randomized Controlled Trial', 'Multicenter Study'],
  });
  assert.equal(rct.study_design, 'rct');
  assert.equal(rct.evidence_level, 'I');
  assert.equal(rct.card_variant, 'clinical');
  assert.equal(rct.sample_size, 'n = 1,248');
  assert.ok(rct.primary_endpoint && /HR\s*0\.72/i.test(rct.primary_endpoint));
  assert.ok(rct.pico.population.length > 0);
  assert.ok(rct.pico.intervention.length > 0);
  assert.ok(rct.pico.outcome.length > 0);
  assert.equal(STUDY_DESIGN_META.rct.shortLabel, 'RCT');

  const basic = extractClinicalEvidenceCard({
    title: 'Spatial Transcriptomics Reveals Exhausted T-Cell Niches in Murine Pancreatic Organoids',
    abstract:
      'Using single-cell RNA-seq and spatial transcriptomics in mouse organoid models and in vitro co-culture, we mapped CXCL13+ fibroblast signaling that drives CD8+ T-cell dysfunction via TGF-beta.',
    journal: 'Nature Biotechnology',
    publicationTypes: ['Journal Article'],
  });
  assert.equal(basic.study_design, 'basic_science');
  assert.equal(basic.evidence_level, 'basic');
  assert.equal(basic.card_variant, 'basic_science');
  assert.equal(basic.sample_size, null, 'Must never fabricate sample_size when absent');

  const preprint = extractClinicalEvidenceCard({
    title: 'Systematic Review and Meta-Analysis of Clinical LLM Triage Accuracy',
    abstract: '',
    journal: 'medRxiv',
    sourceKind: 'biorxiv_medrxiv',
  });
  assert.equal(preprint.study_design, 'preprint');
  assert.equal(preprint.evidence_level, 'preprint');
  assert.equal(preprint.sample_size, null);

  const cohort = extractClinicalEvidenceCard({
    title: 'Prospective validation of CT triage',
    abstract: 'In a prospective cohort study we enrolled 18,450 consecutive adult patients undergoing emergency chest CT.',
  });
  assert.equal(cohort.study_design, 'cohort');
  assert.equal(cohort.sample_size, 'n = 18,450');
});

test('BiomedicalParserContract: PubMed XML, JATS→Markdown, PubMed/EuropePMC/medRxiv/non-OA RSS pipeline with isolation', async () => {
  const medSource = (kind: IntelSourceRecord['kind'], config: IntelSourceRecord['config'], id = `src-${kind}`): IntelSourceRecord => ({
    id,
    workspaceId: 'medicine',
    name: id,
    kind,
    enabled: true,
    authorityScore: 9,
    builtIn: false,
    config,
    lastFetchedAt: null,
    lastItemCount: null,
    lastError: null,
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
  });

  const pubmedXml = `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>39601234</PMID><Article>
<Journal><ISOAbbreviation>N Engl J Med</ISOAbbreviation><JournalIssue><PubDate><Year>2026</Year><Month>Dec</Month><Day>12</Day></PubDate></JournalIssue></Journal>
<ArticleTitle>Semaglutide in HFpEF: A Randomized Trial.</ArticleTitle>
<Abstract><AbstractText Label="METHODS">We randomly assigned n = 1,248 patients to semaglutide or placebo.</AbstractText><AbstractText Label="RESULTS">Events were reduced (HR 0.72, 95% CI 0.61&#8211;0.85, p &lt; 0.001).</AbstractText></Abstract>
<AuthorList><Author><LastName>Kosiborod</LastName><ForeName>Mikhail</ForeName></Author></AuthorList>
<PublicationTypeList><PublicationType>Randomized Controlled Trial</PublicationType></PublicationTypeList></Article>
<MeshHeadingList><MeshHeading><DescriptorName>Heart Failure</DescriptorName></MeshHeading></MeshHeadingList></MedlineCitation>
<PubmedData><ArticleIdList><ArticleId IdType="pmc">PMC11601234</ArticleId><ArticleId IdType="doi">10.1056/x</ArticleId></ArticleIdList></PubmedData></PubmedArticle></PubmedArticleSet>`;

  const pmSrc = medSource('pubmed_query', { kind: 'pubmed_query', query: 'semaglutide', lookbackDays: 14, maxResults: 5 });
  const parsed = parsePubMedEfetchXml(pubmedXml, pmSrc, '2026-12-01');
  assert.equal(parsed.length, 1);
  const p = parsed[0];
  assert.equal(p.id, 'pmid-39601234');
  assert.equal(p.date, '2026-12-12');
  assert.equal(p.identifiers?.pmcid, 'PMC11601234');
  assert.equal(p.identifiers?.doi, '10.1056/x');
  assert.equal(p.open_access, true);
  assert.equal(p.content_source, 'pmc_oa_fulltext');
  assert.deepEqual(p.mesh_terms, ['Heart Failure']);
  assert.equal(p.clinical_card?.study_design, 'rct');
  assert.equal(p.clinical_card?.sample_size, 'n = 1,248');
  assert.match(p.hf_ai_summary ?? '', /METHODS: We randomly assigned/);
  assert.equal(parsePubMedEfetchXml('<garbage>', pmSrc, '2026-12-01').length, 0);

  const jats = `<article><front><article-meta><title-group><article-title>OA Trial</article-title></title-group>
<abstract><p>Short &amp; sweet abstract.</p></abstract></article-meta></front><body>
<sec><title>Methods</title><p>Patients were enrolled.</p>
<table-wrap><label>Table 1</label><table><tr><th>Arm</th><th>n</th></tr><tr><td>Drug</td><td>624</td></tr></table></table-wrap>
<fig><label>Figure 1</label><caption><p>CONSORT flow</p></caption></fig></sec>
<sec><title>Results</title><p>HR 0.72 &lt; 1.</p></sec></body></article>`;
  const md = convertJatsXmlToMarkdown(jats);
  assert.match(md, /^# OA Trial/);
  assert.match(md, /## Abstract\n\nShort & sweet abstract\./);
  assert.match(md, /## Methods/);
  assert.match(md, /\| Arm \| n \|/);
  assert.match(md, /\| Drug \| 624 \|/);
  assert.match(md, /Figure 1: CONSORT flow/);
  assert.match(md, /HR 0\.72 < 1\./);
  assert.equal(/<\/?(sec|p|table|tr|td|fig|title)\b/.test(md), false, 'No raw JATS tags may remain');

  const stub: FeedHttpAdapter = {
    kind: 'stub',
    async getText(url) {
      if (url.includes('esearch.fcgi')) {
        return { ok: true, value: { status: 200, body: JSON.stringify({ esearchresult: { idlist: ['39601234'] } }), contentType: 'application/json' } };
      }
      if (url.includes('efetch.fcgi')) {
        return { ok: true, value: { status: 200, body: pubmedXml, contentType: 'text/xml' } };
      }
      if (url.includes('europepmc/webservices/rest/search')) {
        return {
          ok: true,
          value: {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              resultList: {
                result: [
                  { title: 'Meta-analysis of PD-1 blockade.', pmid: '39602418', pmcid: 'PMC11602418', isOpenAccess: 'Y', firstPublicationDate: '2026-12-11', abstractText: 'A systematic review and meta-analysis of 4,620 patients.', authorString: 'Forde P, Cascone T.', citedByCount: 12 },
                ],
              },
            }),
          },
        };
      }
      if (url.includes('api.biorxiv.org')) {
        return {
          ok: true,
          value: {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ collection: [{ doi: '10.1101/2026.12.01.26318001', title: 'Tirzepatide kidney outcomes', authors: 'Al-Aly Z; Xie Y', date: '2026-12-11', version: '1', category: 'endocrinology', abstract: 'Among 9,310 adults with CKD (HR 0.76, 95% CI 0.68-0.86).' }] }),
          },
        };
      }
      if (url.includes('nejm.org')) {
        return {
          ok: true,
          value: { status: 200, contentType: 'application/rss+xml', body: '<rss><channel><item><title>Paywalled NEJM Trial</title><link>https://www.nejm.org/doi/full/10.1056/abc</link><description>A randomized trial abstract.</description></item></channel></rss>' },
        };
      }
      return { ok: false, code: 'NETWORK', message: 'unreachable host' };
    },
  };

  const pipeline = createSourceFetchPipeline(stub);
  const batch = await pipeline.fetchAllEnabled(
    [
      pmSrc,
      medSource('europe_pmc', { kind: 'europe_pmc', query: 'pd-1', openAccessOnly: true, maxResults: 5 }),
      medSource('biorxiv_medrxiv', { kind: 'biorxiv_medrxiv', server: 'medrxiv', categories: ['endocrinology'], lookbackDays: 7, maxResults: 5 }),
      medSource('rss_feed', { kind: 'rss_feed', url: 'https://www.nejm.org/feed', slug: 'nejm', itemType: 'paper', maxItems: 5, discipline: 'medicine', journal: 'NEJM' }),
      medSource('rss_feed', { kind: 'rss_feed', url: 'https://broken.example.com/feed', slug: 'broken', itemType: 'blog', maxItems: 5 }, 'src-broken'),
    ],
    { date: '2026-12-12' },
  );
  assert.equal(batch.succeeded.length, 4);
  assert.equal(batch.failed.length, 1);
  assert.equal(batch.failed[0].sourceId, 'src-broken');
  const all = batch.succeeded.flatMap((r) => r.items);
  const epmc = all.find((i) => i.id === 'pmid-39602418');
  assert.equal(epmc?.open_access, true);
  assert.equal(epmc?.clinical_card?.study_design, 'meta_analysis');
  const pre = all.find((i) => i.id.startsWith('medrxiv-'));
  assert.equal(pre?.clinical_card?.study_design, 'preprint');
  assert.equal(pre?.clinical_card?.sample_size, 'n = 9,310');
  const nejm = all.find((i) => i.title_en === 'Paywalled NEJM Trial');
  assert.equal(nejm?.open_access, false, 'Non-OA journal RSS must never be marked open access');
  assert.equal(nejm?.discipline, 'medicine');
  assert.equal(nejm?.clinical_card?.study_design, 'rct');
});

// ============================================================================
// 11. v3.0 Milestone C — Agent Permission Guard & Workspace Config Codec (Task 7)
// ============================================================================

test('AgentPermissionGuardContract: 4-tier policy, deny pruning, cross-workspace boundary & secret-free config roundtrip', async () => {
  const policy = createDefaultPermissionPolicy();
  assert.equal(resolveToolRiskTier('verify_pubmed', {}), 'L0_READ');
  assert.equal(resolveToolRiskTier('control_ui', {}), 'L1_UI');
  assert.equal(resolveToolRiskTier('manage_topics', { action: 'upsert_boost' }), 'L2_WRITE');
  assert.equal(resolveToolRiskTier('manage_sources', { action: 'remove' }), 'L3_HIGH_RISK');
  assert.equal(resolveToolRiskTier('manage_sources', { action: 'fetch_now' }), 'L3_HIGH_RISK');

  assert.equal(
    evaluateAgentToolPermission(policy, { tool: 'search_local_intel', activeWorkspaceId: 'medicine' }).decision,
    'allow',
  );
  assert.equal(
    evaluateAgentToolPermission(policy, { tool: 'manage_sources', args: { action: 'remove' }, activeWorkspaceId: 'medicine' }).decision,
    'ask',
  );

  // Per-tool override 'deny' physically prunes tool from permitted set
  const strictPolicy = {
    ...policy,
    toolOverrides: { manage_notes: 'deny' as const },
  };
  assert.equal(
    evaluateAgentToolPermission(strictPolicy, { tool: 'manage_notes', args: { action: 'search' }, activeWorkspaceId: 'medicine' }).decision,
    'deny',
  );
  const permitted = buildPermittedToolSet(['search_local_intel', 'manage_notes', 'manage_topics'] as const, strictPolicy);
  assert.equal(permitted.has('search_local_intel'), true);
  assert.equal(permitted.has('manage_notes'), false, 'Denied tool must be physically pruned');

  // Cross-workspace boundary
  assert.equal(
    evaluateAgentToolPermission(policy, {
      tool: 'search_local_intel',
      activeWorkspaceId: 'medicine',
      targetWorkspaceId: 'ai-cs',
    }).decision,
    'deny',
  );
  const crossReadPolicy = { ...policy, allowCrossWorkspaceRead: true };
  assert.equal(
    evaluateAgentToolPermission(crossReadPolicy, {
      tool: 'search_local_intel',
      activeWorkspaceId: 'medicine',
      targetWorkspaceId: 'ai-cs',
    }).decision,
    'ask',
  );
  assert.equal(
    evaluateAgentToolPermission(crossReadPolicy, {
      tool: 'manage_topics',
      args: { action: 'upsert_boost' },
      activeWorkspaceId: 'medicine',
      targetWorkspaceId: 'ai-cs',
    }).decision,
    'deny',
    'Cross-workspace writes must always be denied',
  );

  // Audit log + Workspace config JSON round-trip (zero API keys)
  const auditRepo = new InMemoryAgentAuditRepository();
  await auditRepo.append({
    workspaceId: 'medicine',
    tool: 'manage_topics',
    action: 'upsert_boost',
    tier: 'L2_WRITE',
    decision: 'denied',
    argsSummary: 'label=GLP-1',
  });
  const medLogs = await auditRepo.listForWorkspace('medicine');
  assert.equal(medLogs.length, 1);
  assert.equal((await auditRepo.listForWorkspace('ai-cs')).length, 0);

  const wsRepo = new InMemoryWorkspaceRepository();
  const wsSnap = await wsRepo.loadWorkspaces();
  const medWs = wsSnap.workspaces.find((w) => w.id === 'medicine')!;
  const medStudio = new InMemoryStudioRepository({ workspaceId: 'medicine', discipline: 'medicine' });
  const json = exportWorkspaceConfigJson({
    workspace: { ...medWs, permissionPolicy: strictPolicy },
    profile: await medStudio.loadProfile(),
    weights: DEFAULT_RANKING_WEIGHTS,
  });
  assert.equal(json.includes('apiKey'), false);
  const parsed = parseWorkspaceConfigJson(json);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.value.workspace.discipline, 'medicine');
    assert.equal(parsed.value.workspace.permissionPolicy.toolOverrides.manage_notes, 'deny');
    assert.ok(parsed.value.sources.length >= 4);
  }
});

test('AgentPermissionEnforcement: runUnifiedAgentTurn fails closed without approval, honors allow_once, and blocks deny', async () => {
  const studioRepo = new InMemoryStudioRepository({ workspaceId: 'medicine', discipline: 'medicine' });
  const auditRepo = new InMemoryAgentAuditRepository();
  const basePolicy = createDefaultPermissionPolicy();
  const askWritePolicy = {
    ...basePolicy,
    tiers: { ...basePolicy.tiers, L2_WRITE: 'ask' as const },
  };
  const emptyByok = { apiKey: '', baseUrl: '', model: '' };

  // 1. L2_WRITE='ask' with NO onRequestApproval -> fails closed, writes 'denied' audit, repo untouched
  const beforeCount = (await studioRepo.loadProfile()).topics.length;
  const blocked = await runUnifiedAgentTurn({
    userPrompt: '把 GLP-1 加入关注主题，权重 4.5倍',
    history: [],
    byokOverride: emptyByok,
    workspaceId: 'medicine',
    permissionPolicy: askWritePolicy,
    auditRepo,
    studioRepo,
  });
  assert.match(blocked.answer, /PERMISSION_DENIED/);
  assert.equal((await studioRepo.loadProfile()).topics.length, beforeCount);
  const logsAfterDeny = await auditRepo.listForWorkspace('medicine');
  assert.equal(logsAfterDeny[0]?.decision, 'denied');

  // 2. Supplying onRequestApproval -> 'allow_once' executes tool & records 'approved_once'
  const approved = await runUnifiedAgentTurn({
    userPrompt: '把 GLP-1 加入关注主题，权重 4.5倍',
    history: [],
    byokOverride: emptyByok,
    workspaceId: 'medicine',
    permissionPolicy: askWritePolicy,
    onRequestApproval: async () => 'allow_once',
    auditRepo,
    studioRepo,
  });
  assert.equal(approved.answer.includes('PERMISSION_DENIED'), false);
  assert.equal((await studioRepo.loadProfile()).topics.some((t) => t.label === 'GLP-1'), true);
  const logsAfterApprove = await auditRepo.listForWorkspace('medicine');
  assert.equal(logsAfterApprove[0]?.decision, 'approved_once');
  assert.ok(logsAfterApprove[0]?.undoPatchId);

  // 3. L2_WRITE='deny' blocks topic write even if onRequestApproval is provided
  const denyPolicy = {
    ...basePolicy,
    tiers: { ...basePolicy.tiers, L2_WRITE: 'deny' as const },
  };
  const deniedTurn = await runUnifiedAgentTurn({
    userPrompt: '把 ADC药物 加入关注主题',
    history: [],
    byokOverride: emptyByok,
    workspaceId: 'medicine',
    permissionPolicy: denyPolicy,
    onRequestApproval: async () => 'allow_once',
    auditRepo,
    studioRepo,
  });
  assert.match(deniedTurn.answer, /PERMISSION_DENIED/);
  assert.equal((await studioRepo.loadProfile()).topics.some((t) => t.label === 'ADC药物'), false);
});

// ============================================================================
// 11. v3.2 — GitHub Radar Workspace, Trending/OSS Insight Parsers & Math/Lean4
// ============================================================================

test('GitHubRadar: Trending HTML, OSS Insight JSON, Lean4/Math classification & README URL rewriting', async () => {
  const sampleTrendingHtml = `
    <article class="Box-row">
      <h2><a href="/AlexKontorovich/PrimeNumberTheoremAnd">AlexKontorovich / PrimeNumberTheoremAnd</a></h2>
      <p>Formalizing the Prime Number Theorem in Lean 4 with Blueprint</p>
      <span itemprop="programmingLanguage">Lean</span>
      <a href="/AlexKontorovich/PrimeNumberTheoremAnd/stargazers">1,680</a>
      <a href="/AlexKontorovich/PrimeNumberTheoremAnd/forks">195</a>
      <span>64 stars this week</span>
    </article>
  `;
  const parsedTrend = parseGitHubTrendingHtml(sampleTrendingHtml, 10);
  assert.equal(parsedTrend.ok, true);
  if (parsedTrend.ok) {
    assert.equal(parsedTrend.value.length, 1);
    assert.equal(parsedTrend.value[0].fullName, 'AlexKontorovich/PrimeNumberTheoremAnd');
    assert.equal(parsedTrend.value[0].language, 'Lean');
    assert.equal(parsedTrend.value[0].stars, 1680);
    assert.equal(parsedTrend.value[0].starsDelta, 64);
  }

  const sampleOssJson = JSON.stringify({
    data: {
      rows: [
        {
          repo_name: 'vllm-project/vllm',
          primary_language: 'Python',
          description: 'Official PagedAttention LLM inference engine https://arxiv.org/abs/2309.06180',
          stars: 215,
          forks: 40,
        },
      ],
    },
  });
  const parsedOss = parseOssInsightTrendsJson(sampleOssJson, 10);
  assert.equal(parsedOss.ok, true);
  if (parsedOss.ok) {
    assert.equal(parsedOss.value[0].fullName, 'vllm-project/vllm');
    assert.equal(parsedOss.value[0].starsDelta, 215);
  }

  const mathCard = extractRepoIntelCard({
    fullName: 'AlexKontorovich/PrimeNumberTheoremAnd',
    description: 'Formalizing the Prime Number Theorem in Lean 4 with Blueprint',
    language: 'Lean',
    stars: 1680,
    forks: 195,
  });
  assert.equal(mathCard.category, 'math_formal');
  assert.equal(mathCard.has_lean_blueprint, true);

  const paperCard = extractRepoIntelCard({
    fullName: 'vllm-project/vllm',
    description: 'Official implementation for arXiv:2309.06180',
    language: 'Python',
    stars: 52000,
    forks: 8700,
  });
  assert.equal(paperCard.category, 'paper_code');
  assert.equal(paperCard.arxiv_url, 'https://arxiv.org/abs/2309.06180');

  const rewritten = rewriteGithubRelativeMarkdownUrls(
    '![Arch](./docs/arch.png)\n[Paper](paper/main.pdf)',
    'owner/repo',
    'HEAD',
  );
  assert.ok(rewritten.includes('https://raw.githubusercontent.com/owner/repo/HEAD/docs/arch.png'));
  assert.ok(rewritten.includes('https://github.com/owner/repo/blob/HEAD/paper/main.pdf'));

  // Built-in github-radar workspace, onboarding bundle & catalog
  const wsRepo = new InMemoryWorkspaceRepository();
  const wsSnap = await wsRepo.loadWorkspaces();
  assert.equal(wsSnap.workspaces.some((w) => w.id === 'github-radar' && w.discipline === 'github-radar'), true);

  const ghCatalog = getJournalCatalog('github-radar');
  assert.ok(ghCatalog.length >= 8, 'Expected curated GitHub Radar catalog entries');
  assert.equal(ghCatalog.some((e) => e.slug === 'gh-lean4-math' || e.category === '数学与形式化'), false);
  assert.equal(
    getDisciplinePack('github-radar').onboardingOptions.some((o) => o.id === 'math-formal'),
    false,
    'math-formal onboarding option must be removed',
  );
  const ghBundle = buildOnboardingBundle('github-radar', ['trending-global', 'ai-paper-code'], ['vllm']);
  assert.equal(ghBundle.sources.some((s) => s.kind === 'github_trending'), true);
  assert.equal(ghBundle.sources.some((s) => s.kind === 'ossinsight_trends'), true);
  assert.equal(ghBundle.sources.some((s) => s.kind === 'github_query'), true);

  // Stub fetchGitHubRadarSource + fetchGitHubRepoReadme
  const stubHttp: FeedHttpAdapter = {
    kind: 'stub',
    async getText(url) {
      if (url.includes('github.com/trending')) {
        return { ok: true, value: { status: 200, contentType: 'text/html', body: sampleTrendingHtml } };
      }
      if (url.includes('raw.githubusercontent.com')) {
        return { ok: true, value: { status: 200, contentType: 'text/markdown', body: '# Prime Number Theorem\n\n![Graph](fig/dep.png)\n' } };
      }
      return { ok: false, code: 'NOT_FOUND', message: 'not found' };
    },
  };
  const now = Date.now();
  const trendRes = await fetchGitHubRadarSource(
    {
      id: 'gh-trend-test',
      name: 'Trending Lean',
      kind: 'github_trending',
      enabled: true,
      authorityScore: 9.2,
      builtIn: true,
      config: { kind: 'github_trending', since: 'weekly', language: 'lean', maxResults: 10 },
      lastFetchedAt: null,
      lastItemCount: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    stubHttp,
  );
  assert.equal(trendRes.ok, true);
  if (trendRes.ok) {
    assert.equal(trendRes.value.items[0]?.discipline, 'github-radar');
    assert.equal(trendRes.value.items[0]?.repo_card?.category, 'math_formal');
  }

  const readmeRes = await fetchGitHubRepoReadme('AlexKontorovich/PrimeNumberTheoremAnd', stubHttp);
  assert.equal(readmeRes.ok, true);
  if (readmeRes.ok) {
    assert.ok(
      readmeRes.value.markdown.includes(
        'https://raw.githubusercontent.com/AlexKontorovich/PrimeNumberTheoremAnd/HEAD/fig/dep.png',
      ),
    );
  }
});

// ============================================================================
// 12. v3.2.1 — Carbon 10-Window Audit Regression Suite (Wave 1–4 Invariants)
// ============================================================================

test('CarbonAuditRegressions: permission case bypass, XSS URLs, PubMed ReferenceList/inequality, retracted/non-RCT, Lean code & math $', () => {
  // 1. Agent permission case-sensitivity & L3 parent-override guard
  const basePolicy = createDefaultPermissionPolicy();
  const upperRemove = evaluateAgentToolPermission(basePolicy, {
    tool: 'manage_sources',
    args: { action: 'Remove' },
    activeWorkspaceId: 'medicine',
  });
  assert.equal(upperRemove.tier, 'L3_HIGH_RISK');
  assert.equal(upperRemove.decision, 'ask');

  const parentAllowPolicy = {
    ...basePolicy,
    toolOverrides: { manage_sources: 'allow' as const },
  };
  const stillAsk = evaluateAgentToolPermission(parentAllowPolicy, {
    tool: 'manage_sources',
    args: { action: 'Fetch_Now' },
    activeWorkspaceId: 'medicine',
  });
  assert.equal(stillAsk.decision, 'ask', 'Parent tool allow must never downgrade L3_HIGH_RISK');

  // 2. XSS URL sanitization (control chars, svg+xml, video block)
  assert.equal(safeUrlTransform('java\tscript:alert(1)'), '');
  assert.equal(safeUrlTransform('\u0001javascript:alert(1)'), '');
  assert.equal(safeUrlTransform('data:image/svg+xml;base64,PHN2Zz4='), '');
  assert.equal(safeExternalHttpUrl('javascript:alert(1)'), null);
  assert.equal(safeExternalHttpUrl('https://github.com/org/repo'), 'https://github.com/org/repo');
  assert.equal(parseVideoBlock(':::video[javascript:alert(1)]'), null);

  // 3. PubMed XML: ReferenceList PMCID must NOT hijack article PMCID, and p < 0.05 > 60 must survive
  const pubmedXml = `<PubmedArticleSet><PubmedArticle>
    <MedlineCitation>
      <PMID>40000001</PMID>
      <Article>
        <Journal><ISOAbbreviation>NEJM</ISOAbbreviation></Journal>
        <ArticleTitle>Trial with p &lt; 0.05 and age &gt; 60</ArticleTitle>
        <Abstract><AbstractText>Effect was significant (p &lt; 0.01 and BMI &gt; 30).</AbstractText></Abstract>
      </Article>
    </MedlineCitation>
    <PubmedData>
      <ArticleIdList><ArticleId IdType="doi">10.1056/NEJMoa000001</ArticleId></ArticleIdList>
      <ReferenceList>
        <Reference><ArticleIdList><ArticleId IdType="pmc">PMC9999999</ArticleId></ArticleIdList></Reference>
      </ReferenceList>
    </PubmedData>
  </PubmedArticle></PubmedArticleSet>`;
  const dummyMedSource: IntelSourceRecord = {
    id: 'med-test',
    name: 'PubMed Test',
    kind: 'pubmed_query',
    enabled: true,
    authorityScore: 9.2,
    builtIn: true,
    config: { kind: 'pubmed_query', query: 'trial', lookbackDays: 14, maxResults: 10 },
    lastFetchedAt: null,
    lastItemCount: null,
    lastError: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    deletedAt: null,
  };
  const parsedMed = parsePubMedEfetchXml(pubmedXml, dummyMedSource, '2026-12-15');
  assert.equal(parsedMed.length, 1);
  assert.equal(parsedMed[0].identifiers?.pmcid ?? null, null, 'Citation PMCID inside ReferenceList must not hijack article');
  assert.equal(parsedMed[0].identifiers?.doi, '10.1056/NEJMoa000001');
  assert.ok(parsedMed[0].title_en.includes('p < 0.05 and age > 60'));
  assert.ok((parsedMed[0].hf_ai_summary ?? '').includes('p < 0.01 and BMI > 30'));

  // 4. ClinicalCard: retracted, non-randomized, and animal studies must NOT be Level I RCT
  const retracted = extractClinicalEvidenceCard({
    title: 'Retracted: Randomized controlled trial of Drug X',
    abstract: 'Patients were randomly assigned.',
    publicationTypes: ['Retracted Publication', 'Randomized Controlled Trial'],
  });
  assert.notEqual(retracted.study_design, 'rct');

  const nonRand = extractClinicalEvidenceCard({
    title: 'Non-randomized clinical trial of Therapy Y',
    abstract: 'This non-randomized clinical trial enrolled 120 patients.',
  });
  assert.notEqual(nonRand.study_design, 'rct');

  const mouseStudy = extractClinicalEvidenceCard({
    title: 'Single-cell murine model of fibrosis',
    abstract: '32 mice were randomly assigned to knockout or control in vitro.',
  });
  assert.equal(mouseStudy.study_design, 'basic_science');

  // 5. GitHub README URL rewriter preserves fenced/inline code blocks
  const leanReadme = '![Logo](img/logo.png)\n```lean\n#check [simp](h)\n```\nInline `[link](foo.lean)`';
  const rewritten = rewriteGithubRelativeMarkdownUrls(leanReadme, 'org/math', 'HEAD');
  assert.ok(rewritten.includes('https://raw.githubusercontent.com/org/math/HEAD/img/logo.png'));
  assert.ok(rewritten.includes('#check [simp](h)'), 'Fenced Lean code must not be rewritten');
  assert.ok(rewritten.includes('`[link](foo.lean)`'), 'Inline code must not be rewritten');

  // 6. LLM JSON extraction handles unclosed <think> and balanced braces
  assert.equal(extractJsonFromLlmText('Here is {"a": 1} and trailing } brace'), '{"a": 1}');
  assert.equal(extractJsonFromLlmText('{"ok": true}<think>truncated'), '{"ok": true}');

  // 7. Bilingual token restoration escapes bare currency $ while preserving protected $math$
  const prot = protectInlineTokens('Formula $x^2$ costs little.');
  const restored = restoreInlineTokens('公式 [[MATH_0]] 仅需 $100。', prot.tokens);
  assert.ok(restored.includes('$x^2$'));
  assert.ok(restored.includes('\\$100'));
});

test('v3.3 CapabilityRegistry & DeclarativeUiProtocol: SSOT risk tiers, secret guards & XSS sanitization', () => {
  // 1. All 21 capabilities registered, unknown fails closed to L3_HIGH_RISK
  assert.equal(ALL_CAPABILITY_NAMES.length, 21);
  assert.equal(resolveCapabilityRiskTier('federated_deep_search', { query: 'GLP-1' }), 'L0_READ');
  assert.equal(resolveCapabilityRiskTier('citation_snowball', { title: 'Attention' }), 'L0_READ');
  assert.equal(resolveCapabilityRiskTier('fetch_web_images', { action: 'extract_from_url' }), 'L0_READ');
  assert.equal(resolveCapabilityRiskTier('fetch_web_images', { action: 'search_open_media' }), 'L0_READ');
  assert.equal(resolveCapabilityRiskTier('manage_lab', { action: 'upsert' }), 'L3_HIGH_RISK');
  assert.equal(resolveCapabilityRiskTier('manage_lab', { action: 'preview' }), 'L0_READ');
  assert.equal(resolveCapabilityRiskTier('manage_lab', { action: 'unknown_act' }), 'L3_HIGH_RISK');
  assert.equal(resolveCapabilityRiskTier('nonexistent_tool', {}), 'L3_HIGH_RISK');

  // 2. manage_preferences strictly blocks any secret/token/apiKey field
  const secretAttempt = validateCapabilityArgs('manage_preferences', {
    action: 'update',
    theme: 'oled',
    apiKey: 'sk-leak',
  });
  assert.equal(secretAttempt.ok, false);
  assert.match(secretAttempt.error ?? '', /禁止读写凭据/);

  const validPref = validateCapabilityArgs('manage_preferences', {
    action: 'update',
    theme: 'sepia',
    fontSize: 'L',
  });
  assert.equal(validPref.ok, true);

  // 3. renderPermittedToolDocs physically excludes denied tools
  const docs = renderPermittedToolDocs(new Set(['search_local_intel', 'manage_lab']));
  assert.equal(docs.length, 2);
  assert.ok(docs.some((d) => d.includes('manage_lab')));
  assert.equal(docs.some((d) => d.includes('manage_sources')), false);

  // 4. DeclarativeUiProtocol strips XSS URLs, non-whitelisted routes & caps block counts
  const clean = sanitizeDeclarativeUiBlocks([
    {
      type: 'callout_card',
      title: 'Test',
      body: 'Safe body',
      tone: 'warning',
      linkUrl: 'java\tscript:alert(1)',
    },
    {
      type: 'action_bar',
      actions: [
        { label: 'Evil', kind: 'navigate', payload: { path: '//evil.com' } },
        { label: 'Lab', kind: 'navigate', payload: { path: '/studio?tab=lab' } },
      ],
    },
    { type: 'script_injection', html: '<img onerror=alert(1)>' },
  ]);
  assert.equal(clean.length, 2);
  assert.equal(clean[0]?.type, 'callout_card');
  if (clean[0]?.type === 'callout_card') {
    assert.equal(clean[0].linkUrl, undefined, 'javascript: URL must be stripped');
  }
  assert.equal(clean[1]?.type, 'action_bar');
  if (clean[1]?.type === 'action_bar') {
    assert.equal(clean[1].actions.length, 1);
    assert.equal(clean[1].actions[0]?.label, 'Lab');
  }
});

test('v3.3 ExperimentalLab: 4 declarative kinds, Formula D integration, circuit breaker & version rollback', async () => {
  // 1. Static zero-eval guard across new studio engine files
  const studioDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/studio');
  for (const fname of ['capabilityRegistry.ts', 'uiProtocol.ts', 'labEngine.ts', 'labRepository.ts', 'diagramParser.ts', 'webImageFetcher.ts']) {
    const src = fs.readFileSync(path.join(studioDir, fname), 'utf8');
    assert.equal(/\beval\s*\(|new\s+Function\s*\(|dangerouslySetInnerHTML/.test(src), false, `${fname} must never use eval/Function/dangerouslySetInnerHTML`);
  }
  const diagramCompSrc = fs.readFileSync(
    path.join(WEB_SRC, 'components', 'DiagramBlocksRenderer.tsx'),
    'utf8',
  );
  assert.equal(/dangerouslySetInnerHTML/.test(diagramCompSrc), false, 'DiagramBlocksRenderer must never use dangerouslySetInnerHTML');

  // 2. Security validation: block prototype path, non-HTTPS recipe, recursive workflow
  assert.equal(safeGetByDotPath({ a: { b: 42 } }, 'a.b'), 42);
  assert.equal(safeGetByDotPath({ a: 1 }, '__proto__.polluted'), undefined);
  assert.equal(
    validateLabPayload({
      kind: 'source_recipe',
      endpointUrl: 'http://insecure.example/api',
      format: 'rss_atom',
      itemType: 'paper',
      maxItems: 5,
      authorityScore: 7,
    }).ok,
    false,
  );
  assert.equal(
    validateLabPayload({
      kind: 'workflow_macro',
      steps: [{ id: 's1', label: 'loop', tool: 'manage_lab', args: { action: 'run_workflow', id: 'self' } }],
    }).ok,
    false,
  );

  // 3. Repository upsert, v1->v2 history rollback, circuit breaker auto-trip at 2 errors & reset
  const labRepo = new InMemoryLabRepository('ai-cs');
  const created = await labRepo.execute({
    type: 'upsert_extension',
    input: {
      name: '高分代码置顶',
      pinnedTo: 'none',
      payload: {
        kind: 'filter_rank_rule',
        match: 'all',
        conditions: [{ field: 'has_code', op: 'eq', value: true }],
        action: 'pin_top',
      },
    },
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const extId = created.value.affectedId;

  // Update to v2 (boost +2.0) then rollback to v1 (pin_top)
  const v2 = await labRepo.execute({
    type: 'upsert_extension',
    input: {
      id: extId,
      name: '高分代码加权',
      payload: {
        kind: 'filter_rank_rule',
        match: 'all',
        conditions: [{ field: 'has_code', op: 'eq', value: true }],
        action: 'boost',
        delta: 2.0,
      },
    },
  });
  assert.equal(v2.ok, true);
  assert.equal(v2.ok && v2.value.snapshot.extensions[0]?.version, 2);

  const rolled = await labRepo.execute({ type: 'rollback_extension', id: extId, targetVersion: 1 });
  assert.equal(rolled.ok, true);
  if (rolled.ok) {
    const ext = rolled.value.snapshot.extensions[0]!;
    assert.equal(ext.payload.kind, 'filter_rank_rule');
    if (ext.payload.kind === 'filter_rank_rule') {
      assert.equal(ext.payload.action, 'pin_top');
    }
  }

  // Integrate active filter_rank_rule into Formula D evaluateFeedWithProfile
  const studioRepo = new InMemoryStudioRepository({ workspaceId: 'ai-cs', discipline: 'ai-cs' });
  const profile = await studioRepo.loadProfile();
  const labSnap = await labRepo.loadLab();
  const sampleItems = [
    {
      id: 'p-no-code',
      title_en: 'Theoretical Bounds',
      title_zh: '理论界',
      date: '2026-12-15',
      tags: ['theory'],
      item_type: 'paper' as const,
      sources: ['hf'],
      one_liner_zh: '无代码高分',
      content_source: 'hf_md' as const,
      content_path: 'content/p1.md',
      metrics: { upvotes: 100, github_stars: 0, comments: 5, relevance_score: 9.0 },
      links: { hf_url: null, arxiv_url: null, pdf_url: null, github_repo: null, project_page: null },
    },
    {
      id: 'p-with-code',
      title_en: 'Open Agent Runtime',
      title_zh: '开源智能体运行时',
      date: '2026-12-15',
      tags: ['agent'],
      item_type: 'paper' as const,
      sources: ['hf'],
      one_liner_zh: '含开源代码',
      content_source: 'hf_md' as const,
      content_path: 'content/p2.md',
      metrics: { upvotes: 20, github_stars: 420, comments: 2, relevance_score: 7.0 },
      links: { hf_url: null, arxiv_url: null, pdf_url: null, github_repo: 'https://github.com/org/agent', project_page: null },
    },
  ];
  const evaluated = evaluateFeedWithProfile(sampleItems, profile, undefined, {
    labRules: labSnap.extensions,
    referenceDate: '2026-12-15',
  });
  assert.equal(evaluated.items[0]?.item.id, 'p-with-code', 'pin_top lab rule must promote matching item to top');
  assert.equal(evaluated.items[0]?.labPinned, true);

  // Live view_widget evaluation
  const blocks = evaluateViewWidgetBlocks(sampleItems, {
    kind: 'view_widget',
    mode: 'live_query',
    liveQuery: {
      match: 'all',
      conditions: [],
      sortBy: 'score',
      limit: 5,
      layout: 'comparison_table',
      title: '对比测试',
    },
  });
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.type, 'comparison_table');

  // Source recipe JSON API execution via mock FeedHttpAdapter
  const mockAdapter: FeedHttpAdapter = {
    kind: 'stub',
    async getText() {
      return {
        ok: true,
        value: {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: {
              items: [
                { id: 'item-1', title: 'Lean 4 Theorem Prover', url: 'https://example.org/lean4', summary: 'Formal math' },
              ],
            },
          }),
        },
      };
    },
  };
  const recipeRes = await executeSourceRecipe(
    {
      kind: 'source_recipe',
      endpointUrl: 'https://api.example.org/feed.json',
      format: 'json_api',
      itemsPath: 'data.items',
      fieldMap: { id: 'id', title: 'title', url: 'url', summary: 'summary' },
      itemType: 'paper',
      maxItems: 5,
      authorityScore: 8,
    },
    mockAdapter,
    'ai-cs',
  );
  assert.equal(recipeRes.ok, true);
  assert.equal(recipeRes.ok && recipeRes.value.length, 1);
  assert.equal(recipeRes.ok && recipeRes.value[0]?.title_en, 'Lean 4 Theorem Prover');

  // Circuit breaker: 2 consecutive errors trip & auto-disable; reset re-enables
  await labRepo.execute({ type: 'record_run_result', id: extId, ok: false, error: 'timeout 1' });
  const tripped = await labRepo.execute({ type: 'record_run_result', id: extId, ok: false, error: 'timeout 2' });
  assert.equal(tripped.ok, true);
  if (tripped.ok) {
    const ext = tripped.value.snapshot.extensions[0]!;
    assert.equal(ext.enabled, false, 'Circuit breaker must auto-disable after 2 consecutive failures');
    assert.ok(ext.circuitBreaker.trippedAt);
  }
  const reset = await labRepo.execute({ type: 'reset_circuit_breaker', id: extId });
  assert.equal(reset.ok && reset.value.snapshot.extensions[0]?.enabled, true);
  assert.equal(reset.ok && reset.value.snapshot.extensions[0]?.circuitBreaker.trippedAt, null);
});

test('dateUtils & fetchers reject invalid dates, clamp ahead-of-print PubMed issues, and bucket github_query to fetch date', async () => {
  assert.equal(isValidIsoDate('2026-12-16'), true);
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('Mon, 15 De'), false);
  assert.equal(toLocalIsoDate('2026-12-15'), '2026-12-15');
  assert.equal(diffIsoDays('2026-12-16', '2026-12-14'), 2);
  assert.equal(clampFeedDate('2027-02-01', '2026-12-16', '2026-12-16'), '2026-12-16');
  assert.equal(clampFeedDate('2026-02-31', '2026-12-16', '2026-12-16'), '2026-12-16');

  // PubMed ahead-of-print 2027 issue date must clamp, while MedlineDate parses cleanly
  const futurePubmedXml = `<PubmedArticleSet>
    <PubmedArticle><MedlineCitation><PMID>49900001</PMID><Article>
      <Journal><ISOAbbreviation>Lancet</ISOAbbreviation><JournalIssue><PubDate><Year>2027</Year><Month>Feb</Month><Day>01</Day></PubDate></JournalIssue></Journal>
      <ArticleTitle>Ahead of print clinical trial</ArticleTitle>
      <Abstract><AbstractText>Randomized trial of 500 adults.</AbstractText></Abstract>
    </Article></MedlineCitation></PubmedArticle>
    <PubmedArticle><MedlineCitation><PMID>49900002</PMID><Article>
      <Journal><ISOAbbreviation>NEJM</ISOAbbreviation><JournalIssue><PubDate><MedlineDate>2026 Nov-Dec</MedlineDate></PubDate></JournalIssue></Journal>
      <ArticleTitle>MedlineDate clinical trial</ArticleTitle>
      <Abstract><AbstractText>Cohort of 300 adults.</AbstractText></Abstract>
    </Article></MedlineCitation></PubmedArticle>
  </PubmedArticleSet>`;
  const pmSrc: IntelSourceRecord = {
    id: 'src-pm-date-test',
    workspaceId: 'medicine',
    name: 'PubMed Test',
    kind: 'pubmed_query',
    enabled: true,
    authorityScore: 9,
    builtIn: false,
    config: { kind: 'pubmed_query', query: 'lancet', lookbackDays: 14, maxResults: 5 },
    lastFetchedAt: null,
    lastItemCount: null,
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
  const pmItems = parsePubMedEfetchXml(futurePubmedXml, pmSrc, '2026-12-16');
  assert.equal(pmItems.length, 2);
  const todayIso = toLocalIsoDate(new Date().toISOString()) ?? '2026-12-16';
  const clampCeiling = todayIso > '2026-12-16' ? todayIso : '2026-12-16';
  assert.equal(pmItems[0].date <= clampCeiling && pmItems[0].date < '2027-01-01', true, 'Future PubMed issue date must be clamped');
  assert.equal(pmItems[0].published_at, '2027-02-01T00:00:00Z', 'Original published_at preserved');
  assert.equal(pmItems[1].date, '2026-11-01');

  // github_query must bucket classic repos onto fetch date while preserving pushed_at
  const ghSrc: IntelSourceRecord = {
    id: 'src-gh-date-test',
    workspaceId: 'github-radar',
    name: 'GitHub Math',
    kind: 'github_query',
    enabled: true,
    authorityScore: 9,
    builtIn: false,
    config: { kind: 'github_query', queries: ['lean4'], lookbackDays: 30, maxResults: 5 },
    lastFetchedAt: null,
    lastItemCount: null,
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
  const ghStub: FeedHttpAdapter = {
    kind: 'stub',
    async getText() {
      return {
        ok: true,
        value: {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            items: [
              {
                full_name: 'math-org/classic-theorem',
                description: 'Formalized proof in Lean 4',
                stargazers_count: 1800,
                forks_count: 120,
                language: 'Lean',
                pushed_at: '2022-09-17T10:00:00Z',
                topics: ['lean4'],
              },
            ],
          }),
        },
      };
    },
  };
  const ghRes = await fetchGitHubRadarSource(ghSrc, ghStub, { date: '2026-12-16' });
  assert.equal(ghRes.ok, true);
  if (ghRes.ok) {
    assert.equal(ghRes.value.items[0].date, '2026-12-16', 'github_query must bucket onto fetch date');
    assert.equal(ghRes.value.items[0].published_at, '2022-09-17T10:00:00Z', 'repo pushed_at preserved');
  }
});

test('biomedicalFetcher backfills sparse medRxiv categories and honors raised 40-item caps', async () => {
  const medrxivSrc: IntelSourceRecord = {
    id: 'src-medrxiv-backfill',
    workspaceId: 'medicine',
    name: 'medRxiv Preprints',
    kind: 'biorxiv_medrxiv',
    enabled: true,
    authorityScore: 7.4,
    builtIn: true,
    config: {
      kind: 'biorxiv_medrxiv',
      server: 'medrxiv',
      categories: ['oncology'],
      lookbackDays: 7,
      maxResults: 12,
    },
    lastFetchedAt: null,
    lastItemCount: null,
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
  const collection = [
    { doi: '10.1101/2026.12.15.0001', title: 'Oncology trial', authors: 'A; B', date: '2026-12-15', version: '1', category: 'oncology', abstract: 'Oncology preprint.' },
    ...Array.from({ length: 12 }, (_, i) => ({
      doi: `10.1101/2026.12.15.01${i}`,
      title: `Cardiology study ${i + 1}`,
      authors: 'C; D',
      date: '2026-12-15',
      version: '1',
      category: 'cardiovascular medicine',
      abstract: 'General clinical preprint.',
    })),
  ];
  const stub: FeedHttpAdapter = {
    kind: 'stub',
    async getText() {
      return {
        ok: true,
        value: { status: 200, contentType: 'application/json', body: JSON.stringify({ collection }) },
      };
    },
  };
  const pipeline = createSourceFetchPipeline(stub);
  const res = await pipeline.fetchOne(medrxivSrc, { date: '2026-12-16' });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.value.items.length, 12, 'Must backfill sparse category hits up to maxResults');
    assert.equal(res.value.items[0].title_en, 'Oncology trial', 'Exact category matches must remain prioritized first');
  }
});

test('StudioRepository.recordFetchTelemetryBatch updates multiple sources atomically', async () => {
  const repo = new InMemoryStudioRepository({ workspaceId: 'ai-cs' });
  const initial = await repo.loadProfile();
  assert.ok(initial.sources.length >= 2);
  const [s1, s2] = initial.sources;
  assert.ok(typeof repo.recordFetchTelemetryBatch === 'function');
  await repo.recordFetchTelemetryBatch!([
    { sourceId: s1.id, fetchedAt: 1700000001000, itemCount: 42, error: null },
    { sourceId: s2.id, fetchedAt: 1700000002000, itemCount: null, error: 'HTTP 503' },
  ]);
  const updated = await repo.loadProfile();
  const u1 = updated.sources.find((s) => s.id === s1.id);
  const u2 = updated.sources.find((s) => s.id === s2.id);
  assert.equal(u1?.lastItemCount, 42);
  assert.equal(u1?.lastError, null);
  assert.equal(u2?.lastItemCount, null);
  assert.equal(u2?.lastError, 'HTTP 503');
});

test('fetchEuropePmcFullTextMarkdown falls back to NCBI PMC JATS XML when Europe PMC fails', async () => {
  const seenUrls: string[] = [];
  const jatsXml = `<?xml version="1.0"?>
    <pmc-articleset><article><body>
      <sec><title>Introduction</title><p>${'Clinical trial open-access JATS body content verified via NCBI PMC fallback. '.repeat(4)}</p></sec>
    </body></article></pmc-articleset>`;
  const adapter: FeedHttpAdapter = {
    kind: 'browser_direct',
    async getText(url) {
      seenUrls.push(url);
      if (url.includes('ebi.ac.uk')) {
        return { ok: false, code: 'NETWORK_ERROR', message: 'HTTP 503 Service Unavailable' };
      }
      return {
        ok: true,
        value: { status: 200, contentType: 'application/xml', body: jatsXml },
      };
    },
  };
  const res = await fetchEuropePmcFullTextMarkdown('PMC1234567', adapter);
  assert.equal(res.ok, true);
  assert.equal(seenUrls.length, 2);
  assert.match(seenUrls[0], /ebi\.ac\.uk\/europepmc/);
  assert.match(seenUrls[1], /eutils\.ncbi\.nlm\.nih\.gov\/entrez\/eutils\/efetch\.fcgi\?db=pmc/);
  if (res.ok) {
    assert.match(res.value, /Clinical trial open-access JATS body content/);
  }
});

test('RSS 1.0/2.0 parser extracts PRISM/DC DOIs & PMCIDs and flags only verified Gold OA journals as open_access', async () => {
  const rdfFeed = `<?xml version="1.0" encoding="UTF-8"?>
    <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <item>
        <title>Single-cell spatial atlas of tumor immunity</title>
        <link>https://www.nature.com/articles/s41467-026-00123-4</link>
        <prism:doi>10.1038/s41467-026-00123-4</prism:doi>
        <dc:identifier>doi:10.1038/s41467-026-00123-4 PMC9876543</dc:identifier>
        <dc:date>2026-12-16</dc:date>
        <description>Open access study.</description>
      </item>
    </rdf:RDF>`;

  const parsed = parseRssOrAtomXml(rdfFeed, 5);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.value.items[0].doi, '10.1038/s41467-026-00123-4');
    assert.equal(parsed.value.items[0].pmcid, 'PMC9876543');
  }

  const stub: FeedHttpAdapter = {
    kind: 'stub',
    async getText() {
      return { ok: true, value: { status: 200, contentType: 'application/xml', body: rdfFeed } };
    },
  };
  const pipeline = createSourceFetchPipeline(stub);

  const oaSource: IntelSourceRecord = {
    id: 'med-rss-natcommun',
    workspaceId: 'medicine',
    name: 'Nature Communications (OA)',
    kind: 'rss_feed',
    enabled: true,
    authorityScore: 9.2,
    builtIn: false,
    config: { kind: 'rss_feed', slug: 'natcommun', url: 'https://www.nature.com/ncomms.rss', itemType: 'paper', maxItems: 5, discipline: 'medicine', journal: 'Nat Commun' },
    lastFetchedAt: null,
    lastItemCount: null,
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
  const closedSource: IntelSourceRecord = {
    ...oaSource,
    id: 'med-rss-cell',
    name: 'Cell',
    config: { ...oaSource.config, slug: 'cell', url: 'https://www.cell.com/cell/current.rss', journal: 'Cell' },
  };

  const oaRes = await pipeline.fetchOne(oaSource, { date: '2026-12-16' });
  const closedRes = await pipeline.fetchOne(closedSource, { date: '2026-12-16' });
  assert.equal(oaRes.ok, true);
  assert.equal(closedRes.ok, true);
  if (oaRes.ok && closedRes.ok) {
    assert.equal(oaRes.value.items[0].open_access, true, 'Gold OA journal slug must be marked open_access=true');
    assert.equal(oaRes.value.items[0].identifiers?.doi, '10.1038/s41467-026-00123-4');
    assert.equal(oaRes.value.items[0].identifiers?.pmcid, 'PMC9876543');
    assert.equal(closedRes.value.items[0].open_access, false, 'Subscription journal slug must remain open_access=false');
    assert.equal(closedRes.value.items[0].identifiers?.doi, '10.1038/s41467-026-00123-4');
  }
});

test('Journal catalog exposes A/B/C/D access tiers, removes broken Anthropic RSS 404, and builds A/B OA bundles', () => {
  assert.ok(JOURNAL_CATALOG.length >= 70, `expected expanded catalog >= 70 entries, got ${JOURNAL_CATALOG.length}`);
  for (const entry of JOURNAL_CATALOG) {
    assert.ok(['A', 'B', 'C', 'D'].includes(entry.accessTier), `invalid accessTier on ${entry.slug}`);
    if (entry.source.config.kind === 'rss_feed') {
      assert.ok(
        !entry.source.config.url.includes('anthropic.com/news/rss.xml'),
        'broken 404 Anthropic RSS must remain removed from catalog',
      );
    }
  }

  const aiOaBundle = buildOpenAccessImportBundle('ai-cs', ['A', 'B']);
  assert.ok(aiOaBundle.sources.some((s) => s.id === 'src-gh-anthropic'));
  assert.ok(aiOaBundle.sources.some((s) => s.id === 'src-arxiv-cs-ro'));
  assert.ok(aiOaBundle.sources.some((s) => s.id === 'src-rss-jmlr'));
  assert.ok(aiOaBundle.sources.some((s) => s.id === 'src-rss-iacr-eprint'));
  assert.ok(!aiOaBundle.sources.some((s) => s.id === 'src-rss-ieee-tpami'), 'Tier C IEEE must not be in A/B OA bundle');

  const medOaBundle = buildOpenAccessImportBundle('medicine', ['A', 'B']);
  assert.ok(medOaBundle.sources.some((s) => s.id === 'med-src-pubmed-oncology'));
  assert.ok(medOaBundle.sources.some((s) => s.id === 'med-src-epmc-oa-clinical'));
  assert.ok(medOaBundle.sources.some((s) => s.id === 'med-rss-plosbio'));
  assert.ok(!medOaBundle.sources.some((s) => s.id === 'med-rss-nejm'), 'Tier C NEJM must not be in A/B OA bundle');

  assert.equal(
    classifySourceAccessTier({
      kind: 'rss_feed',
      config: { kind: 'rss_feed', slug: 'custom-plos', url: 'https://journals.plos.org/plosone/feed/atom', itemType: 'paper', maxItems: 8 },
    }),
    'B',
  );
  assert.equal(
    classifySourceAccessTier({
      kind: 'rss_feed',
      config: { kind: 'rss_feed', slug: 'custom-blog', url: 'https://example.org/blog/rss.xml', itemType: 'blog', maxItems: 8 },
    }),
    'D',
  );
});

test('Declarative Diagrams & Safe SVG Protocol: Mindmap, Flowchart, Chart, SVG AST XSS stripping & Mermaid parser', () => {
  // 1. Sanitize all 5 new block types + strip unsafe SVG colors/paths/tags & insecure image URLs
  const sanitized = sanitizeDeclarativeUiBlocks([
    {
      type: 'mindmap',
      title: '推理加速思维导图',
      root: {
        id: 'root',
        label: 'LLM 推理优化',
        children: [
          { id: 'c1', label: 'KV Cache 压缩', tone: 'good', children: [{ id: 'c1a', label: 'MLA' }] },
          { id: 'c2', label: '投机解码', note: '无损加速' },
        ],
      },
    },
    {
      type: 'diagram_flow',
      title: 'RAG 链路',
      direction: 'LR',
      nodes: [
        { id: 'q', label: 'Query', shape: 'pill' },
        { id: 'r', label: 'Retriever', shape: 'rounded' },
      ],
      edges: [
        { from: 'q', to: 'r', label: 'Top-K' },
        { from: 'q', to: 'ghost_node', label: 'dangling' },
      ],
    },
    {
      type: 'chart',
      title: 'Throughput',
      chartType: 'bar',
      labels: ['vLLM', 'SGLang'],
      series: [{ name: 'tok/s', values: [120, 145], color: '#38bdf8' }],
    },
    {
      type: 'svg_canvas',
      title: 'Vector Test',
      width: 400,
      height: 220,
      elements: [
        { tag: 'rect', x: 10, y: 10, width: 120, height: 60, fill: '#1e293b', stroke: 'url(javascript:alert(1))' },
        { tag: 'path', d: 'M 0 0 L 100 50', stroke: '#38bdf8' },
        { tag: 'path', d: 'M 0 0 " onload="alert(1)', stroke: '#f00' },
        { tag: 'script', text: 'alert(1)' },
        { tag: 'text', x: 40, y: 40, text: 'A < B & C', fill: '#fff' },
      ],
    },
    {
      type: 'image_gallery',
      title: 'Gallery',
      items: [
        { url: 'http://insecure.example/a.png', alt: 'bad http' },
        { url: 'javascript:alert(1)', alt: 'xss' },
        { url: 'https://upload.wikimedia.org/a.png', alt: 'good 1', sourceUrl: 'https://commons.wikimedia.org/wiki/File:A.png' },
        { url: 'https://upload.wikimedia.org/a.png', alt: 'dup' },
      ],
    },
  ]);

  assert.equal(sanitized.length, 5);
  assert.equal(sanitized[0]?.type, 'mindmap');
  if (sanitized[0]?.type === 'mindmap') {
    const svgXml = exportMindmapToSvgXml(sanitized[0]);
    assert.ok(svgXml.startsWith('<svg ') && svgXml.includes('LLM 推理优化'));
  }
  assert.equal(sanitized[1]?.type, 'diagram_flow');
  if (sanitized[1]?.type === 'diagram_flow') {
    assert.equal(sanitized[1].edges.length, 1, 'Dangling edge must be dropped');
    assert.ok(exportFlowToSvgXml(sanitized[1]).includes('Retriever'));
  }
  assert.equal(sanitized[2]?.type, 'chart');
  if (sanitized[2]?.type === 'chart') {
    assert.ok(exportChartToSvgXml(sanitized[2]).includes('<rect '));
  }
  assert.equal(sanitized[3]?.type, 'svg_canvas');
  if (sanitized[3]?.type === 'svg_canvas') {
    assert.equal(sanitized[3].elements.length, 3, 'Unsafe path and <script> element must be dropped');
    const first = sanitized[3].elements[0]!;
    assert.equal('stroke' in first ? first.stroke : undefined, undefined, 'url(javascript:...) color must be stripped');
    const xml = serializeSvgCanvasToXml(sanitized[3]);
    assert.ok(xml.includes('A &lt; B &amp; C'), 'XML text must be escaped');
    assert.ok(!xml.includes('<script'));
  }
  assert.equal(sanitized[4]?.type, 'image_gallery');
  if (sanitized[4]?.type === 'image_gallery') {
    assert.equal(sanitized[4].items.length, 1, 'Only unique https:// images survive');
    assert.equal(sanitized[4].items[0]?.url, 'https://upload.wikimedia.org/a.png');
  }

  // 2. Mermaid fence parsers: mindmap, flowchart LR, sequenceDiagram
  const mm = parseMermaidFence(`mindmap
  root((ScholarPulse))
    Agent
      Web Image Crawler
      Mindmap Engine
    Studio Lab`);
  assert.equal(mm?.type, 'mindmap');
  if (mm?.type === 'mindmap') {
    assert.equal(mm.root.label, 'ScholarPulse');
    assert.equal(mm.root.children?.length, 2);
  }

  const fc = parseMermaidFence(`flowchart LR
  A[Input] -->|encode| B(Encoder)
  B -.-> C{Gate}`);
  assert.equal(fc?.type, 'diagram_flow');
  if (fc?.type === 'diagram_flow') {
    assert.equal(fc.direction, 'LR');
    assert.equal(fc.nodes.length, 3);
    assert.equal(fc.edges[1]?.style, 'dashed');
  }

  const seq = parseMermaidFence(`sequenceDiagram
  participant U as User
  participant A as Agent
  U->>A: Draw mindmap
  A-->>U: Render SVG`);
  assert.equal(seq?.type, 'svg_canvas');

  // 3. Raw SVG fence parser strips <script>, <foreignObject>, onload, javascript: href & preserves <g translate>
  const parsedSvg = parseSafeSvgMarkup(`
    <svg viewBox="0 0 300 180">
      <script>alert('xss')</script>
      <foreignObject><div>evil</div></foreignObject>
      <g transform="translate(20, 15)" fill="#38bdf8">
        <rect x="10" y="10" width="80" height="40" onload="alert(1)" />
        <text x="50" y="34" text-anchor="middle" fill="#ffffff">Safe Box</text>
      </g>
    </svg>
  `);
  assert.ok(parsedSvg);
  assert.equal(parsedSvg?.elements.length, 2);
  if (parsedSvg?.elements[0]?.tag === 'rect') {
    assert.equal(parsedSvg.elements[0].x, 30);
    assert.equal(parsedSvg.elements[0].y, 25);
  }

  // 4. scholarpulse-ui JSON fence + Lab view_widget accepts mindmap static_blocks
  const fenced = parseDeclarativeUiFence(JSON.stringify({ type: 'mindmap', root: { id: 'r', label: 'Demo' } }));
  assert.equal(fenced.length, 1);
  const labWidgetValid = validateLabPayload({
    kind: 'view_widget',
    mode: 'static_blocks',
    blocks: fenced,
  });
  assert.equal(labWidgetValid.ok, true);
});

test('Web Image Crawler & Unified Agent fetch_web_images: HTML figure extraction, arXiv rewrite, anti-bot fail-fast & Wikimedia search', async () => {
  // 1. Pure HTML figure + og:image extraction filters badges/pixels/SVG
  const html = `<html><head><title>FlashMLA Paper</title>
    <meta property="og:image" content="https://cdn.example.org/hero.jpg" />
    </head><body>
      <img src="https://img.shields.io/badge/build-passing.svg" alt="badge" />
      <img src="https://example.org/pixel.gif" width="1" height="1" />
      <figure>
        <img src="/figures/arch.png" alt="Architecture" />
        <figcaption>Figure 1: Multi-head Latent Attention decoding pipeline.</figcaption>
      </figure>
    </body></html>`;
  const extracted = extractImagesFromHtml(html, 'https://arxiv.org/html/2512.01234');
  assert.equal(extracted.pageTitle, 'FlashMLA Paper');
  assert.equal(extracted.items.length, 2);
  assert.equal(extracted.items[0]?.url, 'https://arxiv.org/figures/arch.png');
  assert.match(extracted.items[0]?.caption ?? '', /Figure 1/);
  assert.equal(extracted.items[1]?.url, 'https://cdn.example.org/hero.jpg');

  // 2. Rejects http:// and private/localhost SSRF targets
  const dummyAdapter: FeedHttpAdapter = {
    kind: 'stub',
    async getText() {
      return { ok: true, value: { status: 200, contentType: 'text/html', body: '' } };
    },
  };
  const badLocal = await fetchWebImagesFromUrl('https://localhost/secret.png', dummyAdapter);
  assert.equal(badLocal.ok, false);
  const badHttp = await fetchWebImagesFromUrl('http://example.org/page', dummyAdapter);
  assert.equal(badHttp.ok, false);

  // 3. Rewrites arXiv abs -> html and fails fast on Cloudflare anti-bot page
  const requestedUrls: string[] = [];
  const arxivAdapter: FeedHttpAdapter = {
    kind: 'stub',
    async getText(url) {
      requestedUrls.push(url);
      return { ok: true, value: { status: 200, contentType: 'text/html', body: html } };
    },
  };
  const arxivRes = await fetchWebImagesFromUrl('https://arxiv.org/abs/2512.01234', arxivAdapter);
  assert.equal(arxivRes.ok, true);
  assert.equal(requestedUrls[0], 'https://arxiv.org/html/2512.01234');

  const cfAdapter: FeedHttpAdapter = {
    kind: 'stub',
    async getText() {
      return {
        ok: true,
        value: { status: 200, contentType: 'text/html', body: '<html><title>Just a moment...</title><div>cf-browser-verification</div></html>' },
      };
    },
  };
  const cfRes = await fetchWebImagesFromUrl('https://protected.example.org/article', cfAdapter);
  assert.equal(cfRes.ok, false);
  assert.match(cfRes.ok ? '' : cfRes.message, /人机验证|防爬/);

  // 4. Wikimedia Commons open media search filters out SVG/PDF and returns raster items
  const wikiAdapter: FeedHttpAdapter = {
    kind: 'stub',
    async getText() {
      return {
        ok: true,
        value: {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            query: {
              pages: {
                '1': {
                  title: 'File:Transformer_architecture.png',
                  imageinfo: [
                    {
                      url: 'https://upload.wikimedia.org/full.png',
                      thumburl: 'https://upload.wikimedia.org/thumb.png',
                      descriptionurl: 'https://commons.wikimedia.org/wiki/File:Transformer_architecture.png',
                      width: 1200,
                      height: 800,
                      mime: 'image/png',
                      extmetadata: {
                        ImageDescription: { value: '<p>Transformer attention diagram</p>' },
                        LicenseShortName: { value: 'CC BY-SA 4.0' },
                      },
                    },
                  ],
                },
                '2': {
                  title: 'File:Unsafe_vector.svg',
                  imageinfo: [{ url: 'https://upload.wikimedia.org/a.svg', mime: 'image/svg+xml' }],
                },
              },
            },
          }),
        },
      };
    },
  };
  const wikiRes = await searchOpenWebImages('Transformer architecture', wikiAdapter);
  assert.equal(wikiRes.ok, true);
  if (wikiRes.ok) {
    assert.equal(wikiRes.value.items.length, 1);
    assert.equal(wikiRes.value.items[0]?.url, 'https://upload.wikimedia.org/thumb.png');
    assert.match(wikiRes.value.items[0]?.sourceLabel ?? '', /CC BY-SA 4\.0/);
  }

  // 5. executeUnifiedTool('fetch_web_images') & LITE deterministic routing
  const toolOut = await executeUnifiedTool(
    'fetch_web_images',
    { action: 'search_open_media', query: 'Transformer architecture', maxImages: 4 },
    undefined,
    { feedHttpAdapter: wikiAdapter },
  );
  assert.equal(toolOut.uiBlocks?.length, 1);
  assert.equal(toolOut.uiBlocks?.[0]?.type, 'image_gallery');

  const litePlan1 = parseOfflineDeterministicPlan('抓取 https://arxiv.org/abs/2512.01234 的配图', { route: '/' });
  assert.equal(litePlan1[0]?.tool, 'fetch_web_images');
  assert.equal(litePlan1[0]?.args.action, 'extract_from_url');

  const litePlan2 = parseOfflineDeterministicPlan('搜图：Transformer architecture', { route: '/' });
  assert.equal(litePlan2[0]?.tool, 'fetch_web_images');
  assert.equal(litePlan2[0]?.args.action, 'search_open_media');
});

test('Agent Skill Bubble Catalog adapts to paper vs feed context and fuses typed drafts cleanly', () => {
  const feedCatalog = buildAgentSkillCatalog({ route: '/' }, 'agent');
  assert.ok(feedCatalog.length >= 20, 'Expected full multi-category skill catalog');
  const ids = new Set(feedCatalog.map((s) => s.id));
  assert.equal(ids.size, feedCatalog.length, 'Every skill bubble must have a unique ID');

  // All 6 non-recommended categories have skills
  for (const cat of AGENT_SKILL_CATEGORIES) {
    if (cat.id === 'recommended') continue;
    const items = selectSkillBubblesForCategory(feedCatalog, cat.id, { route: '/' });
    assert.ok(items.length >= 3, `Category ${cat.id} should contain at least 3 skill bubbles`);
  }

  // Feed recommended bubbles prioritize mindmap & open image search
  const feedRec = selectSkillBubblesForCategory(feedCatalog, 'recommended', { route: '/' }, 8);
  assert.equal(feedRec.length, 8);
  assert.ok(feedRec.some((s) => s.id === 'skill-mindmap'));
  assert.ok(feedRec.some((s) => s.id === 'skill-search-images'));

  // Paper reader context promotes arXiv figure extraction to instant cast
  const paperCtx = { route: '/paper/2512.01234', activePaperId: '2512.01234', activePaperTitle: 'Demo' };
  const paperCatalog = buildAgentSkillCatalog(paperCtx, 'agent');
  const crawlSkill = paperCatalog.find((s) => s.id === 'skill-crawl-page-images');
  assert.equal(crawlSkill?.trigger, 'instant');
  assert.match(crawlSkill?.prompt ?? '', /https:\/\/arxiv\.org\/abs\/2512\.01234/);
  const paperRec = selectSkillBubblesForCategory(paperCatalog, 'recommended', paperCtx, 8);
  assert.ok(paperRec.some((s) => s.id === 'skill-crawl-page-images'));

  // Draft fusion: prefill skill + typed keyword -> instant combined send
  const imgSearch = feedCatalog.find((s) => s.id === 'skill-search-images')!;
  assert.deepEqual(resolveSkillExecution(imgSearch, ''), { mode: 'prefill', text: '搜图：' });
  assert.deepEqual(resolveSkillExecution(imgSearch, 'Transformer MLA'), {
    mode: 'send',
    text: '搜图：Transformer MLA',
  });
});

test('Chat Window IME & Drag-to-Top Gestures: CJK/touch Enter safety, snap-zone feedback & keyboard viewport math', () => {
  // 1. IME & touch Enter policy
  assert.equal(
    shouldSubmitOnEnterKey({ key: 'Enter', shiftKey: false, isComposing: true, isTouchDevice: false }),
    false,
    'Must never submit while composing CJK pinyin',
  );
  assert.equal(
    shouldSubmitOnEnterKey({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 229, isTouchDevice: false }),
    false,
    'Must never submit on Android IME keyCode 229',
  );
  assert.equal(
    shouldSubmitOnEnterKey({ key: 'Enter', shiftKey: false, isComposing: false, isTouchDevice: true }),
    false,
    'Touch soft-keyboard Enter inserts newline instead of accidental send',
  );
  assert.equal(
    shouldSubmitOnEnterKey({ key: 'Enter', shiftKey: false, isComposing: false, isTouchDevice: false }),
    true,
    'Desktop hardware keyboard Enter submits',
  );
  assert.equal(
    shouldSubmitOnEnterKey({ key: 'Enter', shiftKey: true, isComposing: false, isTouchDevice: false }),
    false,
    'Shift+Enter inserts newline on desktop',
  );

  // 2. Drag-to-top / drag-to-collapse snap zones
  const expand = computeDrawerDragPreview(440, 260, 800);
  assert.equal(expand.snapZone, 'expand');
  assert.match(expand.label, /全屏/);

  const collapse = computeDrawerDragPreview(440, -300, 800);
  assert.equal(collapse.snapZone, 'collapse');
  assert.match(collapse.label, /收起/);

  const mid = computeDrawerDragPreview(440, 40, 800);
  assert.equal(mid.snapZone, 'resize');
  assert.equal(Math.round(mid.nextVh), 60);

  // Asymmetric exit from fullscreen: gentle 110px downward drag (~13.7%) MUST exit fullscreen cleanly!
  const exitFromFull = computeDrawerDragPreview(800, -110, 800, { isExpanded: true });
  assert.equal(exitFromFull.snapZone, 'resize', 'Dragging down 110px from fullscreen must NOT snap back to fullscreen');
  assert.match(exitFromFull.label, /切回半屏/);
  assert.equal(resolveTargetHalfHeightVh(exitFromFull.nextVh, true), 58);

  // Quick downward flick from fullscreen also exits cleanly
  const flickExit = computeDrawerDragPreview(800, -50, 800, { isExpanded: true, velocityDownPxPerMs: 0.65 });
  assert.equal(flickExit.snapZone, 'resize');

  // 3. Soft keyboard viewport math (expanded & half)
  const kbExpanded = computeKeyboardSafeDrawerMetrics({
    winState: 'expanded',
    halfHeightVh: 56,
    visualViewportHeight: 460,
    layoutViewportHeight: 844,
    offsetTop: 0,
  });
  assert.equal(kbExpanded.keyboardOpen, true);
  assert.equal(kbExpanded.heightPx, 460);
  assert.equal(kbExpanded.bottomOffsetPx, 384);

  const kbHalf = computeKeyboardSafeDrawerMetrics({
    winState: 'half',
    halfHeightVh: 56,
    visualViewportHeight: 460,
    layoutViewportHeight: 844,
    offsetTop: 0,
  });
  assert.equal(kbHalf.keyboardOpen, true);
  assert.ok(kbHalf.heightPx >= 360 && kbHalf.heightPx <= 448, `Expected spacious keyboard-safe half height, got ${kbHalf.heightPx}`);

  const closedHalf = computeKeyboardSafeDrawerMetrics({
    winState: 'half',
    halfHeightVh: 56,
    visualViewportHeight: 844,
    layoutViewportHeight: 844,
    offsetTop: 0,
  });
  assert.equal(closedHalf.keyboardOpen, false);
  assert.equal(closedHalf.bottomOffsetPx, 0);
});

test('Agent Tool-Calling Reliability: explicit multi-action docs, arg coercion, LaTeX JSON repair, native tool_calls fallback & tool:action normalization', async () => {
  // 1. renderPermittedToolDocs must expose exact field signatures on multi-action tools (no opaque "..." hiding)
  const docs = renderPermittedToolDocs(new Set(['manage_topics', 'fetch_web_images', 'control_ui', 'manage_notes']));
  const joined = docs.join('\n');
  assert.doesNotMatch(joined, /"action":.*,\s*\.\.\./);
  assert.match(joined, /manage_topics.*add_mute\("label": string/);
  assert.match(joined, /muteBehavior/);
  assert.match(joined, /fetch_web_images.*extract_from_url\("url": string/);
  assert.match(joined, /control_ui.*reader_control.*bilingualMode.*"zh"/);

  // 2. normalizeCapabilityArgs + validateCapabilityArgs coerce LLM quirks while preserving security redlines
  const coercedSearch = validateCapabilityArgs('search_local_intel', { query: 'MLA', limit: '8' });
  assert.equal(coercedSearch.ok, true);
  assert.equal(coercedSearch.normalizedArgs?.limit, 8);

  const coercedPref = validateCapabilityArgs('manage_preferences', {
    action: 'update',
    rankingPreset: 'frontier',
    bilingualMode: 'zh_only',
    translateFeedTitles: 'true',
  });
  assert.equal(coercedPref.ok, true);
  assert.equal(coercedPref.normalizedArgs?.rankingPreset, 'academic');
  assert.equal(coercedPref.normalizedArgs?.bilingualMode, 'zh');
  assert.equal(coercedPref.normalizedArgs?.translateFeedTitles, true);

  const coercedTopic = validateCapabilityArgs('manage_topics', {
    action: 'upsert_boost',
    topic: 'VLM',
    keywords: 'vlm, vision-language',
    weight: '4.2',
  });
  assert.equal(coercedTopic.ok, true);
  assert.equal(coercedTopic.normalizedArgs?.label, 'VLM');
  assert.deepEqual(coercedTopic.normalizedArgs?.keywords, ['vlm', 'vision-language']);
  assert.equal(coercedTopic.normalizedArgs?.weight, 4.2);

  // Numeric PMID/arXiv IDs coerced to string
  const coercedPubmed = validateCapabilityArgs('import_pmid_or_doi', { pmid: 39601234 });
  assert.equal(coercedPubmed.ok, true);
  assert.equal(coercedPubmed.normalizedArgs?.identifier, '39601234');

  // Security guards must NEVER be weakened by normalization
  assert.equal(validateCapabilityArgs('manage_preferences', { action: 'update', apiKey: 'sk-leak' }).ok, false);
  const protoPayload = Object.create(null) as Record<string, unknown>;
  protoPayload.action = 'list';
  Object.defineProperty(protoPayload, '__proto__', { value: {}, enumerable: true });
  assert.equal(validateCapabilityArgs('manage_sources', protoPayload).ok, false);

  // 3. executeManageTopicsTool add_mute honors canonical muteBehavior: 'demote'
  const repo = new InMemoryStudioRepository({ workspaceId: 'ai-cs', discipline: 'ai-cs' });
  const muteRes = await executeManageTopicsTool(
    normalizeCapabilityArgs('manage_topics', { action: 'add_mute', label: 'crypto', muteBehavior: 'demote' }),
    { repo },
  );
  assert.equal(muteRes.ok, true);
  const profile = await repo.loadProfile();
  const muted = profile.topics.find((t) => t.label === 'crypto');
  assert.equal(muted?.muteBehavior, 'demote');

  // 4. repairLlmJsonText & parseLlmJson tolerate unescaped LaTeX (\alpha, \beta, \frac), raw newlines & trailing commas
  const latexJson = '{\n  "thought": "推导出 \\alpha + \\beta + \\frac{1}{2} + \\sum_{i=1}^n \\underline{x}_i",\n  "final_answer": "结论：\n第一行\\cdot第二行\\nnot latex",\n}';
  const parsedLatex = parseLlmJson<{ thought: string; final_answer: string }>(latexJson);
  assert.match(parsedLatex.thought, /\\alpha/);
  assert.match(parsedLatex.thought, /\\beta/);
  assert.match(parsedLatex.thought, /\\frac\{1\}\{2\}/);
  assert.doesNotMatch(parsedLatex.thought, /\x08|\x0c/);
  assert.match(parsedLatex.final_answer, /第一行/);
  assert.match(parsedLatex.final_answer, /\nnot latex/);
  assert.equal(repairLlmJsonText('{"a": 1,}'), '{"a": 1}');
  assert.throws(() => parseLlmJson('Here is a plain markdown response without JSON.'), LlmJsonParseError);

  // 5. completeJsonWithFallback: retries without response_format on 422 AND extracts native tool_calls
  let calls = 0;
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (calls === 1) {
      assert.ok(body.response_format, 'First attempt should try json_object mode');
      return new Response(JSON.stringify({ error: { message: 'json_object unsupported for this model' } }), {
        status: 422,
        headers: { 'content-type': 'application/json' },
      });
    }
    assert.equal(body.response_format, undefined, 'Fallback retry must omit response_format');
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  function: {
                    name: 'search_local_intel',
                    arguments: '{"query":"Agent","limit":5}',
                  },
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  const toolCallResult = await completeJsonWithFallback<{ action: string; args: Record<string, unknown> }>({
    config: { apiBaseUrl: 'https://test-compat.example.com/v1', apiKey: 'sk-test-dummy-1234', model: 'compat-model' },
    messages: [{ role: 'user', content: 'search agent' }],
    fetchImpl: mockFetch,
  });
  assert.equal(calls, 2);
  assert.equal(toolCallResult.action, 'search_local_intel');
  assert.equal(toolCallResult.args.query, 'Agent');

  // 6. resolveModelToolInvocation splits tool:action / tool.action and maps legacy aliases
  const allPermitted = new Set(ALL_UNIFIED_TOOLS);
  const splitColon = resolveModelToolInvocation('manage_lab:list', {}, allPermitted);
  assert.equal(splitColon.ok, true);
  if (splitColon.ok) {
    assert.equal(splitColon.tool, 'manage_lab');
    assert.equal(splitColon.args.action, 'list');
  }

  const splitDot = resolveModelToolInvocation('fetch_web_images.search_open_media', { query: 'cell', maxImages: '4' }, allPermitted);
  assert.equal(splitDot.ok, true);
  if (splitDot.ok) {
    assert.equal(splitDot.tool, 'fetch_web_images');
    assert.equal(splitDot.args.action, 'search_open_media');
    assert.equal(splitDot.args.maxImages, 4);
  }

  const legacyAlias = resolveModelToolInvocation('search_papers', { query: 'RLHF', limit: '3' }, allPermitted);
  assert.equal(legacyAlias.ok, true);
  if (legacyAlias.ok) {
    assert.equal(legacyAlias.tool, 'search_local_intel');
    assert.equal(legacyAlias.args.limit, 3);
  }

  // Disabled tool must still return not_permitted
  const restricted = resolveModelToolInvocation('manage_lab:list', {}, new Set(['search_local_intel']));
  assert.equal(restricted.ok, false);
  if (!restricted.ok) assert.equal(restricted.reason, 'not_permitted');
});
