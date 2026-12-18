import test from 'node:test';
import assert from 'node:assert/strict';

import type { IndexPaperSummary } from '../src/types/paper.ts';
import type { FeedHttpAdapter, InterestTopicRecord } from '../src/studio/contracts.ts';
import {
  compileToArxivQuery,
  compileToEuropePmcQuery,
  compileToGitHubQuery,
  compileToOpenAlexSearch,
  compileToPubMedQuery,
  computeImpactSortValue,
  countNewSubscriptionHits,
  extractPositiveTerms,
  matchesKeywordSubscription,
  parseKeywordQueryAst,
} from '../src/studio/keywordQueryEngine.ts';
import {
  fetchPapersForKeywordSubscription,
  searchLiveAcrossSources,
} from '../src/studio/keywordLiveFetcher.ts';
import { createDefaultTopics } from '../src/studio/defaults.ts';
import { buildOnboardingBundle } from '../src/studio/disciplinePacks.ts';

function mkPaper(overrides: Partial<IndexPaperSummary>): IndexPaperSummary {
  return {
    id: overrides.id ?? 'p-1',
    date: overrides.date ?? '2026-12-15',
    published_at: overrides.published_at ?? '2026-12-15T10:00:00Z',
    title_en: overrides.title_en ?? 'Semaglutide in Obesity Clinical Trial',
    title_zh: overrides.title_zh ?? '司美格鲁肽治疗肥胖临床试验',
    authors: overrides.authors ?? ['Wei Zhang', 'Jane Doe'],
    tags: overrides.tags ?? ['GLP-1', 'Obesity'],
    journal: overrides.journal ?? 'N Engl J Med',
    open_access: overrides.open_access ?? true,
    one_liner_zh: overrides.one_liner_zh ?? 'GLP-1 受体激动剂显著降低体重。',
    metrics: {
      upvotes: 10,
      github_stars: 0,
      relevance_score: 8.0,
      citations: 0,
      ...overrides.metrics,
    },
    links: {
      hf_url: null,
      arxiv_url: null,
      pdf_url: null,
      github_repo: null,
      project_page: null,
      ...overrides.links,
    },
    content_source: overrides.content_source ?? 'abstract_only',
    ...overrides,
  };
}

function mkTopic(overrides: Partial<InterestTopicRecord>): InterestTopicRecord {
  const now = Date.parse('2026-12-15T12:00:00Z');
  return {
    id: overrides.id ?? 'sub-1',
    label: overrides.label ?? 'GLP-1',
    keywords: overrides.keywords ?? ['glp-1'],
    query: overrides.query,
    authors: overrides.authors,
    journals: overrides.journals,
    liveFetch: overrides.liveFetch ?? true,
    lastFetchedAt: overrides.lastFetchedAt ?? null,
    lastSeenAt: overrides.lastSeenAt ?? null,
    lastFetchedIds: overrides.lastFetchedIds,
    polarity: overrides.polarity ?? 'boost',
    weight: overrides.weight ?? 3.5,
    muteBehavior: overrides.muteBehavior ?? 'hide',
    color: overrides.color ?? 'cyan',
    pinned: overrides.pinned ?? true,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

test('Stork KeywordQueryEngine: boolean AST (AND / OR / NOT / -term / phrase) + metamorphic subset/superset invariants', () => {
  const papers = [
    mkPaper({ id: 'p1', title_en: 'CAR-T therapy in human lymphoma', tags: ['CAR-T', 'Lymphoma'] }),
    mkPaper({ id: 'p2', title_en: 'CAR-T therapy in mouse model', tags: ['CAR-T', 'Mouse'] }),
    mkPaper({ id: 'p3', title_en: 'PD-1 blockade in human melanoma', tags: ['PD-1', 'Melanoma'] }),
    mkPaper({ id: 'p4', title_en: 'Context Engineering for Coding Agents', tags: ['Agent'] }),
  ];

  const subNotMouse = mkTopic({ query: 'CAR-T AND NOT mouse' });
  const subMinusMouse = mkTopic({ query: 'CAR-T -mouse' });
  const subPhrase = mkTopic({ query: '"context engineering" OR melanoma' });

  const matchedNot = papers.filter((p) => matchesKeywordSubscription(p, subNotMouse)).map((p) => p.id);
  const matchedMinus = papers.filter((p) => matchesKeywordSubscription(p, subMinusMouse)).map((p) => p.id);
  const matchedPhrase = papers.filter((p) => matchesKeywordSubscription(p, subPhrase)).map((p) => p.id);

  assert.deepEqual(matchedNot, ['p1']);
  assert.deepEqual(matchedMinus, ['p1']);
  assert.deepEqual(matchedPhrase, ['p3', 'p4']);

  // Metamorphic invariants:
  // (A AND B) ⊆ A, A ⊆ (A OR B), and (A AND NOT B) ∩ B = ∅
  const subA = mkTopic({ query: 'CAR-T' });
  const subB = mkTopic({ query: 'mouse' });
  const subAnd = mkTopic({ query: 'CAR-T AND mouse' });
  const subOr = mkTopic({ query: 'CAR-T OR mouse' });

  const setA = new Set(papers.filter((p) => matchesKeywordSubscription(p, subA)).map((p) => p.id));
  const setB = new Set(papers.filter((p) => matchesKeywordSubscription(p, subB)).map((p) => p.id));
  const setAnd = new Set(papers.filter((p) => matchesKeywordSubscription(p, subAnd)).map((p) => p.id));
  const setOr = new Set(papers.filter((p) => matchesKeywordSubscription(p, subOr)).map((p) => p.id));

  for (const id of setAnd) assert.ok(setA.has(id), 'A AND B must be a subset of A');
  for (const id of setA) assert.ok(setOr.has(id), 'A must be a subset of A OR B');
  for (const id of matchedNot) assert.ok(!setB.has(id), 'A AND NOT B must be disjoint from B');

  assert.ok(parseKeywordQueryAst('(CAR-T OR PD-1) AND NOT mouse') !== null);
  assert.deepEqual(extractPositiveTerms('CAR-T AND NOT mouse'), ['car-t']);
});

test('Stork KeywordQueryEngine: author tracking, journal alias matching, and multi-API compilation', () => {
  const nejmPaper = mkPaper({
    id: 'nejm-1',
    title_en: 'GLP-1 Trial Results',
    authors: ['Wei Zhang', 'Li Chen'],
    journal: 'N Engl J Med',
  });
  const lancetPaper = mkPaper({
    id: 'lancet-1',
    title_en: 'GLP-1 Meta-Analysis',
    authors: ['John Smith'],
    journal: 'The Lancet',
  });

  const nejmSub = mkTopic({ query: 'GLP-1', journals: ['NEJM'] });
  const authorSub = mkTopic({ keywords: [], authors: ['Wei Zhang'] });
  const inlineAuthorSub = mkTopic({ query: 'au:"John Smith" AND journal:"Lancet"' });

  assert.equal(matchesKeywordSubscription(nejmPaper, nejmSub), true);
  assert.equal(matchesKeywordSubscription(lancetPaper, nejmSub), false);
  assert.equal(matchesKeywordSubscription(nejmPaper, authorSub), true);
  assert.equal(matchesKeywordSubscription(lancetPaper, authorSub), false);
  assert.equal(matchesKeywordSubscription(lancetPaper, inlineAuthorSub), true);

  const epmc = compileToEuropePmcQuery(nejmSub);
  const pubmed = compileToPubMedQuery(nejmSub);
  const arxiv = compileToArxivQuery(mkTopic({ query: '"coding agent" AND NOT vision' }));
  const openalex = compileToOpenAlexSearch(nejmSub);
  const gh = compileToGitHubQuery(mkTopic({ query: 'mcp server' }));

  assert.ok(epmc.includes('GLP-1') && epmc.includes('JOURNAL:"NEJM"'));
  assert.ok(pubmed.includes('GLP-1[tiab]') && pubmed.includes('"NEJM"[ta]'));
  assert.ok(arxiv.includes('all:"coding agent"') && arxiv.includes('ANDNOT'));
  assert.ok(openalex.toLowerCase().includes('glp-1'));
  assert.ok(gh.includes('stars:>=10'));
});

test('Stork New-Hit Badge & Impact/Citation Sort', () => {
  const papers = [
    mkPaper({
      id: 'low-cit',
      published_at: '2026-12-10T10:00:00Z',
      date: '2026-12-10',
      metrics: { upvotes: 5, github_stars: 0, relevance_score: 8.5, citations: 3 },
    }),
    mkPaper({
      id: 'high-cit',
      published_at: '2026-12-16T10:00:00Z',
      date: '2026-12-16',
      metrics: { upvotes: 0, github_stars: 0, relevance_score: 7.5, citations: 240 },
    }),
  ];

  // Impact sort ranks high-citation paper strictly above low-citation paper
  assert.ok(computeImpactSortValue(papers[1]) > computeImpactSortValue(papers[0]));

  // Before viewing: lastFetchedAt > lastSeenAt shows newly fetched hits
  const unreadSub = mkTopic({
    query: 'GLP-1',
    lastFetchedAt: Date.parse('2026-12-16T12:00:00Z'),
    lastSeenAt: Date.parse('2026-12-14T00:00:00Z'),
    lastFetchedIds: ['high-cit'],
  });
  assert.equal(countNewSubscriptionHits(papers, unreadSub), 1);

  // After viewing: lastSeenAt >= latest paper timestamp clears badge to 0
  const seenSub = mkTopic({
    ...unreadSub,
    lastSeenAt: Date.parse('2026-12-17T00:00:00Z'),
  });
  assert.equal(countNewSubscriptionHits(papers, seenSub), 0);
});

test('De-hardcoded defaults & clean onboarding bundle', () => {
  assert.deepEqual(createDefaultTopics(), []);

  const medCustomOnly = buildOnboardingBundle('medicine', [], ['GLP-1 AND obesity'], 'evidence_first');
  assert.equal(medCustomOnly.topics.length, 1);
  assert.equal(medCustomOnly.topics[0].query, 'GLP-1 AND obesity');
  assert.equal(medCustomOnly.topics[0].liveFetch, true);

  const aiEmpty = buildOnboardingBundle('ai-cs', [], [], 'balanced');
  assert.equal(aiEmpty.topics.length, 0);
  assert.ok(aiEmpty.sources.length >= 5);
});

test('Stork keywordLiveFetcher: fetches & deduplicates Europe PMC + OpenAlex and isolates partial source failure', async () => {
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
                    pmcid: 'PMC9990001',
                    doi: '10.1056/NEJMoa2600001',
                    title: 'Semaglutide Cardiovascular Outcomes',
                    authorString: 'Wei Zhang, Jane Doe',
                    journalTitle: 'N Engl J Med',
                    firstPublicationDate: '2026-12-14',
                    abstractText: 'Randomized trial of GLP-1 receptor agonist.',
                    isOpenAccess: 'Y',
                    citedByCount: 85,
                  },
                ],
              },
            }),
          },
        };
      }
      if (url.includes('api.openalex.org')) {
        return {
          ok: true,
          value: {
            status: 200,
            url,
            body: JSON.stringify({
              results: [
                {
                  id: 'https://openalex.org/W123',
                  doi: 'https://doi.org/10.1056/NEJMoa2600001',
                  display_name: 'Semaglutide Cardiovascular Outcomes',
                  publication_date: '2026-12-14',
                  cited_by_count: 112,
                  open_access: { is_oa: true, oa_url: 'https://example.org/oa.pdf' },
                  primary_location: {
                    source: { display_name: 'New England Journal of Medicine' },
                    pdf_url: 'https://example.org/oa.pdf',
                  },
                  authorships: [{ author: { display_name: 'Wei Zhang' } }],
                  abstract_inverted_index: { Randomized: [0], clinical: [1], trial: [2] },
                },
                {
                  id: 'https://openalex.org/W456',
                  doi: 'https://doi.org/10.1016/S0140-6736(26)00002-1',
                  display_name: 'Novel Oral GLP-1 Agonist Phase 3',
                  publication_date: '2026-12-15',
                  cited_by_count: 19,
                  open_access: { is_oa: false },
                  primary_location: { source: { display_name: 'The Lancet' } },
                  authorships: [{ author: { display_name: 'Alice Wang' } }],
                },
              ],
            }),
          },
        };
      }
      return { ok: false, code: 'NETWORK_ERROR', message: 'Simulated outage' };
    },
  };

  const topic = mkTopic({ query: 'GLP-1', journals: ['NEJM'] });
  const res = await fetchPapersForKeywordSubscription(topic, 'medicine', stubHttp, {
    now: Date.parse('2026-12-16T00:00:00Z'),
  });

  assert.equal(res.errors.length, 0);
  // 2 unique papers (duplicate DOI merged with max citation count 112)
  assert.equal(res.items.length, 2);
  const merged = res.items.find((p) => p.identifiers?.doi === '10.1056/NEJMoa2600001');
  assert.ok(merged);
  assert.equal(merged.metrics.citations, 112);
  assert.equal(merged.open_access, true);
  assert.equal(merged.identifiers?.pmcid, 'PMC9990001');

  // Partial source failure in searchLiveAcrossSources never throws
  const partialRes = await searchLiveAcrossSources('GLP-1', 'ai-cs', stubHttp, {
    now: Date.parse('2026-12-16T00:00:00Z'),
  });
  assert.equal(partialRes.errors.length, 1);
  assert.equal(partialRes.errors[0].source, 'arxiv');
  assert.equal(partialRes.items.length, 2);
});
