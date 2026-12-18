import test from 'node:test';
import assert from 'node:assert/strict';

import type { IndexPaperSummary } from '../src/types/paper.ts';
import type { FeedHttpAdapter } from '../src/studio/contracts.ts';
import {
  buildDeepResearchSynthesis,
  compileNaturalLanguageToSearchSpec,
  executeFederatedSearch,
  fetchCitationSnowball,
} from '../src/studio/searchEngine.ts';
import { parseOfflineDeterministicPlan } from '../src/lib/unifiedAgent.ts';

function mkSummary(overrides: Partial<IndexPaperSummary>): IndexPaperSummary {
  return {
    id: overrides.id ?? 'p-local-1',
    date: overrides.date ?? '2026-12-10',
    published_at: overrides.published_at ?? '2026-12-10T00:00:00Z',
    title_en: overrides.title_en ?? 'Semaglutide Trial in Human Obesity',
    title_zh: overrides.title_zh ?? '司美格鲁肽人类肥胖临床试验',
    authors: overrides.authors ?? ['Wei Zhang'],
    tags: overrides.tags ?? ['GLP-1', 'Obesity'],
    journal: overrides.journal ?? 'N Engl J Med',
    open_access: overrides.open_access ?? true,
    identifiers: overrides.identifiers ?? { doi: '10.1056/nejmoa2600001' },
    one_liner_zh: overrides.one_liner_zh ?? '显著降低体重 15%。',
    metrics: {
      upvotes: 10,
      github_stars: 0,
      relevance_score: 8.5,
      citations: 40,
      ...overrides.metrics,
    },
    links: {
      hf_url: null,
      arxiv_url: null,
      pdf_url: 'https://example.org/glp1.pdf',
      github_repo: null,
      project_page: null,
      ...overrides.links,
    },
    content_source: overrides.content_source ?? 'pmc_oa_fulltext',
    ...overrides,
  };
}

test('SearchEngine: compileNaturalLanguageToSearchSpec parses CN/EN intent into boolean query + filters', () => {
  const now = Date.parse('2026-12-18T00:00:00Z');
  const spec = compileNaturalLanguageToSearchSpec(
    '帮我找近2年 NEJM 或 Lancet 上关于 GLP-1 减重且排除小鼠的高引 RCT 可抓全文',
    now,
  );

  assert.equal(spec.yearFrom, 2024);
  assert.equal(spec.minCitations, 20);
  assert.equal(spec.oaOnly, true);
  assert.equal(spec.studyDesign, 'rct_meta');
  assert.ok(spec.journals.includes('NEJM'));
  assert.ok(spec.journals.includes('The Lancet'));
  assert.ok(spec.query.includes('GLP-1'));
  assert.ok(spec.query.includes('NOT 小鼠'));

  const directiveSpec = compileNaturalLanguageToSearchSpec(
    'au:"Wei Zhang" cit:>100 year:>=2025 oa:true "coding agent"',
    now,
  );
  assert.deepEqual(directiveSpec.authors, ['Wei Zhang']);
  assert.equal(directiveSpec.minCitations, 100);
  assert.equal(directiveSpec.yearFrom, 2025);
  assert.equal(directiveSpec.oaOnly, true);
  assert.ok(directiveSpec.query.includes('"coding agent"'));
});

test('SearchEngine: executeFederatedSearch deduplicates local + remote and satisfies monotonic filter invariants', async () => {
  const localPapers = [
    mkSummary({
      id: 'local-oa',
      title_en: 'GLP-1 Agonist Cardiovascular Trial',
      identifiers: { doi: '10.1056/nejmoa2600001' },
      metrics: { upvotes: 5, github_stars: 0, relevance_score: 8.2, citations: 30 },
      open_access: true,
    }),
    mkSummary({
      id: 'local-closed',
      title_en: 'GLP-1 Closed Access Review',
      identifiers: { doi: '10.1000/closed-1' },
      metrics: { upvotes: 0, github_stars: 0, relevance_score: 7.0, citations: 5 },
      open_access: false,
      links: { hf_url: null, arxiv_url: null, pdf_url: null, github_repo: null, project_page: null },
      content_source: 'abstract_only',
    }),
  ];

  const stubHttp: FeedHttpAdapter = {
    kind: 'stub',
    async getText(url: string) {
      if (url.includes('ebi.ac.uk/europepmc')) {
        return {
          ok: true,
          value: {
            status: 200,
            url,
            body: JSON.stringify({
              resultList: {
                result: [
                  {
                    pmid: '40001234',
                    doi: '10.1056/nejmoa2600001',
                    title: 'GLP-1 Agonist Cardiovascular Trial',
                    firstPublicationDate: '2026-12-10',
                    journalTitle: 'N Engl J Med',
                    isOpenAccess: 'Y',
                    citedByCount: 120,
                  },
                  {
                    pmid: '40009999',
                    doi: '10.1016/lancet.2026.99',
                    title: 'Oral GLP-1 Phase 3 Study',
                    firstPublicationDate: '2026-12-15',
                    journalTitle: 'The Lancet',
                    isOpenAccess: 'Y',
                    citedByCount: 65,
                  },
                ],
              },
            }),
          },
        };
      }
      return { ok: true, value: { status: 200, url, body: JSON.stringify({ results: [] }) } };
    },
  };

  const baseSpec = compileNaturalLanguageToSearchSpec('GLP-1');
  const fullRes = await executeFederatedSearch({
    spec: { ...baseSpec, sortBy: 'citations' },
    discipline: 'medicine',
    localPapers,
    http: stubHttp,
  });

  // 3 unique papers (duplicate DOI merged into origin='both' with max citations=120)
  assert.equal(fullRes.hits.length, 3);
  assert.equal(fullRes.hits[0].origin, 'both');
  assert.equal(fullRes.hits[0].paper.metrics.citations, 120);

  // Metamorphic monotonicity: tightening oaOnly & minCitations must produce a strict subset
  const tightRes = await executeFederatedSearch({
    spec: { ...baseSpec, oaOnly: true, minCitations: 50, sortBy: 'citations' },
    discipline: 'medicine',
    localPapers,
    http: stubHttp,
  });
  const fullIds = new Set(fullRes.hits.map((h) => h.paper.id));
  assert.equal(tightRes.hits.length, 2);
  for (const h of tightRes.hits) {
    assert.ok(fullIds.has(h.paper.id));
    assert.ok((h.paper.metrics.citations ?? 0) >= 50);
  }

  // Deep Research Synthesis generates clickable links, matrix, and mermaid mindmap
  const syn = buildDeepResearchSynthesis(baseSpec, fullRes.hits);
  assert.equal(syn.matrix.length, 3);
  assert.ok(syn.markdownReport.includes('#/paper/'));
  assert.ok(syn.mermaidMindmap.startsWith('mindmap'));
});

test('SearchEngine: fetchCitationSnowball resolves OpenAlex forward citations & backward references', async () => {
  const stubHttp: FeedHttpAdapter = {
    kind: 'stub',
    async getText(url: string) {
      if (url.includes('/works/https://doi.org/')) {
        return {
          ok: true,
          value: {
            status: 200,
            url,
            body: JSON.stringify({
              id: 'https://openalex.org/W100',
              display_name: 'Seed Paper',
              referenced_works: ['https://openalex.org/W201'],
            }),
          },
        };
      }
      if (url.includes('filter=cites:W100')) {
        return {
          ok: true,
          value: {
            status: 200,
            url,
            body: JSON.stringify({
              results: [
                {
                  id: 'https://openalex.org/W301',
                  doi: 'https://doi.org/10.1000/citing-1',
                  display_name: 'Follow-up Clinical Trial',
                  publication_date: '2026-11-01',
                  cited_by_count: 42,
                },
              ],
            }),
          },
        };
      }
      if (url.includes('filter=openalex:W201')) {
        return {
          ok: true,
          value: {
            status: 200,
            url,
            body: JSON.stringify({
              results: [
                {
                  id: 'https://openalex.org/W201',
                  doi: 'https://doi.org/10.1000/ref-1',
                  display_name: 'Foundational Mechanism Paper',
                  publication_date: '2022-05-01',
                  cited_by_count: 580,
                },
              ],
            }),
          },
        };
      }
      return { ok: false, code: 'NETWORK_ERROR', message: 'unexpected url' };
    },
  };

  const sb = await fetchCitationSnowball({
    title: 'Seed Paper',
    doi: '10.1056/seed',
    http: stubHttp,
  });

  assert.equal(sb.errors.length, 0);
  assert.equal(sb.citedBy.length, 1);
  assert.equal(sb.citedBy[0].title_en, 'Follow-up Clinical Trial');
  assert.equal(sb.references.length, 1);
  assert.equal(sb.references[0].title_en, 'Foundational Mechanism Paper');
});

test('UnifiedAgent offline planner routes deep research & citation snowball intents cleanly', () => {
  const ctx = {
    route: '/',
    activeTab: 'today',
    selectedTag: '全部',
    visibleCount: 5,
    totalCount: 5,
    theme: 'light',
  };
  const deepPlan = parseOfflineDeterministicPlan('深度调研 GLP-1 减重临床试验', ctx);
  assert.equal(deepPlan.length, 1);
  assert.equal(deepPlan[0].tool, 'federated_deep_search');

  const sbPlan = parseOfflineDeterministicPlan('引文滚雪球 Attention Is All You Need', ctx);
  assert.equal(sbPlan.length, 1);
  assert.equal(sbPlan[0].tool, 'citation_snowball');
});
