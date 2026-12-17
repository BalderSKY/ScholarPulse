import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

import {
  analyzePaperSource,
  analyzeRawSourceInput,
  clearIngestionReports,
  discoverLegalOaMirrors,
  getLastIngestionReport,
  importLocalFileBytes,
  importSourceFromInput,
  ingestPaperFullText,
  normalizeArxivId,
  normalizeDoi,
  normalizePmcid,
  normalizePmid,
  probeHtmlDocument,
  reconstructOpenAlexAbstract,
  type IngestionTransport,
  type TextFetchResult,
} from '../src/ingestion/index.ts';
import type { PaperItem } from '../src/types/paper.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const INGESTION_DIR = path.resolve(__dirname, '../src/ingestion');

function makeMinimalPaper(overrides: Partial<PaperItem> = {}): PaperItem {
  return {
    id: overrides.id ?? 'doi-test-paper',
    title_en: overrides.title_en ?? 'Highly accurate protein structure prediction with AlphaFold',
    title_zh: overrides.title_zh ?? 'AlphaFold 高精度蛋白质结构预测',
    authors: overrides.authors ?? ['John Jumper', 'Demis Hassabis'],
    date: overrides.date ?? '2026-12-16',
    upvotes: overrides.upvotes ?? 10,
    tags: overrides.tags ?? ['biology'],
    content_path: overrides.content_path ?? 'content/test.md',
    content_source: overrides.content_source ?? 'abstract_only',
    enrichment_source: overrides.enrichment_source ?? 'fallback',
    hf_ai_summary: overrides.hf_ai_summary ?? null,
    links: {
      hf_url: null,
      arxiv_url: null,
      pdf_url: null,
      github_repo: null,
      project_page: null,
      ...(overrides.links ?? {}),
    },
    study_card: overrides.study_card ?? {
      one_liner_zh: 'Protein structure prediction at atomic accuracy.',
      pain_point: 'Predicting 3D protein structure from amino acid sequences.',
      core_method: ['Evoformer and Structure Module trained end-to-end.'],
      key_results: 'Median backbone accuracy 0.96 A r.m.s.d.95 on CASP14.',
      limitations: 'Complexes and disordered regions remain challenging.',
      why_read: 'Landmark deep learning breakthrough in structural biology.',
    },
    ...(overrides.identifiers ? { identifiers: overrides.identifiers } : {}),
    ...(overrides.open_access !== undefined ? { open_access: overrides.open_access } : {}),
    ...(overrides.item_type ? { item_type: overrides.item_type } : {}),
    ...(overrides.source_channel ? { source_channel: overrides.source_channel } : {}),
  };
}

/** Build a real minimal valid PDF with FlateDecode text stream so pdfToMarkdown runs end-to-end. */
function buildValidFlatePdf(lines: string[]): Uint8Array {
  const escapedLines = lines.map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) Tj T*`).join('\n');
  const streamText = `BT\n/F1 11 Tf\n72 740 Td\n14 TL\n${escapedLines}\nET\n`;
  const compressed = deflateSync(Buffer.from(streamText, 'utf8'));

  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let cursor = 0;
  const push = (buf: Buffer | string) => {
    const b = typeof buf === 'string' ? Buffer.from(buf, 'latin1') : buf;
    chunks.push(b);
    cursor += b.length;
  };

  push('%PDF-1.4\n');
  const addObj = (id: number, body: Buffer | string) => {
    offsets[id] = cursor;
    push(`${id} 0 obj\n`);
    push(body);
    push('\nendobj\n');
  };

  addObj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  addObj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  addObj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>');
  addObj(
    4,
    Buffer.concat([
      Buffer.from(`<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
      compressed,
      Buffer.from('\nendstream', 'latin1'),
    ]),
  );
  addObj(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  const xrefOffset = cursor;
  push(`xref\n0 6\n0000000000 65535 f \n`);
  for (let i = 1; i <= 5; i += 1) {
    push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(chunks));
}

function createStubTransport(routes: {
  text?: Record<string, TextFetchResult | ((url: string) => TextFetchResult)>;
  binary?: Record<string, Uint8Array | null>;
}): IngestionTransport {
  return {
    async getText(url: string): Promise<TextFetchResult> {
      const map = routes.text ?? {};
      if (Object.prototype.hasOwnProperty.call(map, url)) {
        const exact = map[url];
        return typeof exact === 'function' ? exact(url) : exact;
      }
      for (const [pattern, handler] of Object.entries(map)) {
        if (pattern.startsWith('http') ? url.startsWith(pattern) : url.includes(pattern)) {
          return typeof handler === 'function' ? handler(url) : handler;
        }
      }
      return {
        ok: false,
        status: 404,
        url,
        contentType: 'text/plain',
        body: '',
        error: 'HTTP 404 (stub)',
      };
    },
    async getBinary(url: string): Promise<Uint8Array | null> {
      const map = routes.binary ?? {};
      for (const [pattern, bytes] of Object.entries(map)) {
        if (url === pattern || url.includes(pattern)) {
          return bytes;
        }
      }
      return null;
    },
    extractHtmlMarkdown(html: string): string {
      // Minimal deterministic HTML-to-text extractor for offline Node tests (no DOMParser)
      return html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi, '\n## $1\n')
        .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, '\n$1\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    },
  };
}

// ============================================================================
// 1. Architectural Boundary Invariant (pure TS, zero UI/DOMParser coupling)
// ============================================================================

test('ingestion subsystem enforces zero React/UI/DOMParser coupling in core modules', () => {
  const files = fs
    .readdirSync(INGESTION_DIR)
    .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    .map((f) => path.join(INGESTION_DIR, f));

  assert.ok(files.length >= 5, 'Expected core ingestion subsystem modules');
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(
      !/from\s+['"](?:react|react-router-dom|lucide-react|\.\.\/pages\/|\.\.\/components\/)/.test(src),
      `${path.basename(file)} must stay UI-free`,
    );
    assert.ok(
      !/new\s+DOMParser\b/.test(src),
      `${path.basename(file)} must not directly call DOMParser (keep Node24 testable)`,
    );
  }
});

// ============================================================================
// 2. Identifier Normalization & Source Classification + Metamorphic Properties
// ============================================================================

test('normalizers canonicalize arXiv, DOI, PMID, and PMCID across all upstream formats', () => {
  assert.equal(normalizeArxivId('https://arxiv.org/abs/2501.12345v3'), '2501.12345');
  assert.equal(normalizeArxivId('10.48550/arXiv.2409.00123v1'), '2409.00123');
  assert.equal(normalizeArxivId('arXiv:hep-th/9901001v2'), 'hep-th/9901001');
  assert.equal(normalizeDoi('https://doi.org/10.1038/s41586-021-03819-2.'), '10.1038/s41586-021-03819-2');
  assert.equal(normalizeDoi('doi:10.1101/2025.01.01.630001'), '10.1101/2025.01.01.630001');
  assert.equal(normalizePmid('https://pubmed.ncbi.nlm.nih.gov/39601234/'), '39601234');
  assert.equal(normalizePmid('PMID: 39601234'), '39601234');
  // OpenAlex returns PMC URLs without the "PMC" prefix, Semantic Scholar returns bare digits
  assert.equal(normalizePmcid('https://www.ncbi.nlm.nih.gov/pmc/articles/8371605'), 'PMC8371605');
  assert.equal(normalizePmcid('8371605'), 'PMC8371605');
  assert.equal(normalizePmcid('PMC8371605'), 'PMC8371605');
});

test('analyzeRawSourceInput classifies all major academic, preprint, publisher & code sources', () => {
  const cases: Array<{
    input: string;
    expectedKind: string;
    check: (p: ReturnType<typeof analyzeRawSourceInput>) => void;
  }> = [
    {
      input: 'https://huggingface.co/papers/2501.12345',
      expectedKind: 'huggingface',
      check: (p) => {
        assert.equal(p.identifiers.arxivId, '2501.12345');
        assert.equal(p.plannedStrategies[0], 'hf_markdown');
      },
    },
    {
      input: 'https://www.biorxiv.org/content/10.1101/2025.02.10.637512v2',
      expectedKind: 'biorxiv_medrxiv',
      check: (p) => {
        assert.equal(p.identifiers.doi, '10.1101/2025.02.10.637512');
        assert.ok(p.directPdfCandidates.some((u) => u.endsWith('.full.pdf')));
      },
    },
    {
      input: 'https://openreview.net/forum?id=AbCdEf123',
      expectedKind: 'openreview',
      check: (p) => {
        assert.equal(p.identifiers.openReviewId, 'AbCdEf123');
        assert.ok(p.directPdfCandidates.includes('https://openreview.net/pdf?id=AbCdEf123'));
        assert.ok(p.plannedStrategies.includes('oa_mirror_discovery'));
      },
    },
    {
      input: 'https://aclanthology.org/2024.acl-long.102/',
      expectedKind: 'acl_anthology',
      check: (p) => {
        assert.ok(p.directPdfCandidates.includes('https://aclanthology.org/2024.acl-long.102.pdf'));
      },
    },
    {
      input: 'https://proceedings.mlr.press/v202/smith23a.html',
      expectedKind: 'pmlr',
      check: (p) => {
        assert.ok(p.directPdfCandidates.includes('https://proceedings.mlr.press/v202/smith23a/smith23a.pdf'));
      },
    },
    {
      input: 'https://proceedings.neurips.cc/paper_files/paper/2024/hash/abc123-Abstract-Conference.html',
      expectedKind: 'neurips',
      check: (p) => {
        assert.ok(
          p.directPdfCandidates.includes(
            'https://proceedings.neurips.cc/paper_files/paper/2024/file/abc123-Paper-Conference.pdf',
          ),
        );
      },
    },
    {
      input: 'https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0123456',
      expectedKind: 'plos',
      check: (p) => {
        assert.ok(p.directXmlCandidates.some((u) => u.includes('type=manuscript')));
        assert.ok(p.directPdfCandidates.some((u) => u.includes('type=printable')));
      },
    },
    {
      input: 'https://www.nature.com/articles/s41586-021-03819-2',
      expectedKind: 'nature_springer',
      check: (p) => {
        assert.equal(p.identifiers.doi, '10.1038/s41586-021-03819-2');
        assert.ok(p.directPdfCandidates.includes('https://www.nature.com/articles/s41586-021-03819-2.pdf'));
      },
    },
    {
      input: 'https://github.com/deepseek-ai/FlashMLA/blob/main/docs/paper.tex',
      expectedKind: 'github_blob',
      check: (p) => {
        assert.equal(
          p.identifiers.githubBlob?.rawUrl,
          'https://raw.githubusercontent.com/deepseek-ai/FlashMLA/main/docs/paper.tex',
        );
        assert.equal(p.plannedStrategies[0], 'github_raw_blob');
      },
    },
    {
      input: 'deepseek-ai/FlashMLA',
      expectedKind: 'github_repo',
      check: (p) => {
        assert.equal(p.identifiers.githubRepo, 'deepseek-ai/FlashMLA');
        assert.equal(p.plannedStrategies[0], 'github_readme');
      },
    },
    {
      input: 'https://news.ycombinator.com/item?id=42000123',
      expectedKind: 'hacker_news',
      check: (p) => {
        assert.equal(p.identifiers.hnItemId, '42000123');
        assert.equal(p.plannedStrategies[0], 'hn_item_bridge');
      },
    },
    {
      input: 'https://example.org/files/survey-2026.pdf',
      expectedKind: 'direct_pdf',
      check: (p) => {
        assert.equal(p.plannedStrategies[0], 'direct_pdf');
      },
    },
  ];

  for (const tc of cases) {
    const profile = analyzeRawSourceInput(tc.input);
    assert.equal(profile.kind, tc.expectedKind, `Input "${tc.input}" classified as ${profile.kind}`);
    tc.check(profile);
  }
});

test('metamorphic: equivalent arXiv representations produce identical identifiers & strategy prefix', () => {
  const variants = [
    '2501.12345',
    'arXiv:2501.12345v2',
    'https://arxiv.org/abs/2501.12345',
    'https://arxiv.org/pdf/2501.12345.pdf',
    '10.48550/arXiv.2501.12345',
  ];
  const profiles = variants.map((v) => analyzeRawSourceInput(v));
  for (const p of profiles) {
    assert.equal(p.identifiers.arxivId, '2501.12345');
    assert.ok(p.plannedStrategies.includes('arxiv_html'));
    assert.ok(p.plannedStrategies.includes('arxiv_tex'));
    assert.ok(p.plannedStrategies.includes('arxiv_pdf'));
  }
});

// ============================================================================
// 3. HTML Metadata, JSON-LD, Paywall & Anti-Bot Probing
// ============================================================================

test('probeHtmlDocument extracts Highwire meta, alternate PDF, JSON-LD articleBody & flags paywall/anti-bot', () => {
  const academicHtml = `<!doctype html><html><head>
    <title>Novel Clinical Trial</title>
    <meta name="citation_title" content="Novel Clinical Trial of GLP-1 Agonist">
    <meta name="citation_author" content="Alice Zhang">
    <meta name="citation_author" content="Bob Chen">
    <meta name="citation_doi" content="10.1056/NEJMoa2400001">
    <meta name="citation_pmid" content="39609999">
    <meta name="citation_pdf_url" content="/doi/pdf/10.1056/NEJMoa2400001">
    <link rel="alternate" type="application/pdf" href="/alt/paper.pdf">
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"ScholarlyArticle","headline":"Novel Clinical Trial","articleBody":"${'Detailed clinical findings and statistical analysis across cohorts. '.repeat(12)}","encoding":{"encodingFormat":"application/pdf","contentUrl":"https://cdn.example.org/open.pdf"}}
    </script>
  </head><body><p>Abstract only</p></body></html>`;

  const probed = probeHtmlDocument(academicHtml, 'https://journal.example.org/doi/full/10.1056/NEJMoa2400001', 200);
  assert.equal(probed.title, 'Novel Clinical Trial of GLP-1 Agonist');
  assert.deepEqual(probed.authors, ['Alice Zhang', 'Bob Chen']);
  assert.equal(probed.citationDoi, '10.1056/NEJMoa2400001');
  assert.equal(probed.citationPmid, '39609999');
  assert.equal(probed.citationPdfUrl, 'https://journal.example.org/doi/pdf/10.1056/NEJMoa2400001');
  assert.ok(probed.alternatePdfUrls.includes('https://journal.example.org/alt/paper.pdf'));
  assert.ok(probed.jsonLdPdfUrls.includes('https://cdn.example.org/open.pdf'));
  assert.ok((probed.jsonLdArticleBody?.length ?? 0) > 400);
  assert.equal(probed.antiBotBlocked, false);
  assert.equal(probed.paywallDetected, false);

  const cloudflareHtml = `<html><head><title>Just a moment...</title></head><body>Enable JavaScript and cookies to continue cf-chl-opt</body></html>`;
  const cfProbe = probeHtmlDocument(cloudflareHtml, 'https://publisher.example.com/article', 403);
  assert.equal(cfProbe.antiBotBlocked, true);

  const paywallHtml = `<html><body><h1>Paper</h1><p>Short abstract.</p><div>Buy this article or Sign in via your institution to purchase instant access.</div></body></html>`;
  const pwProbe = probeHtmlDocument(paywallHtml, 'https://publisher.example.com/article', 200);
  assert.equal(pwProbe.paywallDetected, true);
});

// ============================================================================
// 4. OpenAlex Abstract Reconstruction & Legal OA Discovery
// ============================================================================

test('reconstructOpenAlexAbstract restores ordered prose from inverted index', () => {
  const abstract = reconstructOpenAlexAbstract({
    AlphaFold: [0],
    predicts: [1],
    protein: [2, 6],
    structures: [3],
    from: [4],
    raw: [5],
    'sequences.': [7],
  });
  assert.equal(abstract, 'AlphaFold predicts protein structures from raw protein sequences.');
});

test('discoverLegalOaMirrors rejects mismatched arXiv titles and merges OpenAlex + S2 + PMC IDConv', async () => {
  const transport = createStubTransport({
    text: {
      'pmc.ncbi.nlm.nih.gov/tools/idconv': {
        ok: true,
        status: 200,
        url: 'https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/',
        contentType: 'application/json',
        body: JSON.stringify({
          records: [{ pmid: '34265844', pmcid: 'PMC8371605', doi: '10.1038/s41586-021-03819-2' }],
        }),
      },
      'api.openalex.org/works/': {
        ok: true,
        status: 200,
        url: 'https://api.openalex.org/works/https://doi.org/10.1038/s41586-021-03819-2',
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Highly accurate protein structure prediction with AlphaFold',
          ids: {
            doi: 'https://doi.org/10.1038/s41586-021-03819-2',
            pmid: 'https://pubmed.ncbi.nlm.nih.gov/34265844',
            pmcid: 'https://www.ncbi.nlm.nih.gov/pmc/articles/8371605',
          },
          open_access: { is_oa: true, oa_status: 'gold', oa_url: 'https://www.nature.com/articles/s41586-021-03819-2.pdf' },
          abstract_inverted_index: { Atomic: [0], accuracy: [1], 'folding.': [2] },
        }),
      },
      'api.semanticscholar.org/graph/v1/paper/': {
        ok: true,
        status: 200,
        url: 'https://api.semanticscholar.org/graph/v1/paper/DOI:10.1038/s41586-021-03819-2',
        contentType: 'application/json',
        body: JSON.stringify({
          externalIds: { PubMedCentral: '8371605', DOI: '10.1038/s41586-021-03819-2' },
          openAccessPdf: { url: 'https://europepmc.org/articles/pmc8371605?pdf=render' },
        }),
      },
      // Return a completely unrelated arXiv title to verify strict Jaccard guard rejects false matches
      'export.arxiv.org/api/query': {
        ok: true,
        status: 200,
        url: 'https://export.arxiv.org/api/query',
        contentType: 'application/atom+xml',
        body: `<feed><entry><id>http://arxiv.org/abs/2501.99999v1</id><title>Completely Unrelated Quantum Graph Neural Network</title></entry></feed>`,
      },
    },
  });

  const oa = await discoverLegalOaMirrors(
    {
      identifiers: { doi: '10.1038/s41586-021-03819-2' },
      title: 'Highly accurate protein structure prediction with AlphaFold',
      allowArxivTitleSearch: true,
    },
    transport,
  );
  assert.equal(oa.pmcid, 'PMC8371605');
  assert.equal(oa.pmid, '34265844');
  assert.equal(oa.arxivId, undefined, 'False-positive arXiv match must be rejected by Jaccard threshold');
  assert.equal(oa.abstractText, 'Atomic accuracy folding.');
  assert.ok(oa.oaPdfUrls.includes('https://www.nature.com/articles/s41586-021-03819-2.pdf'));
});

// ============================================================================
// 5. End-to-End Ingestion Chains (JATS XML, OpenReview->arXiv TeX, GitHub Blob, PDF, Paywall+Mirror)
// ============================================================================

test('Scenario A: paywalled DOI pivots via OpenAlex OA discovery into PMC JATS XML full text', async () => {
  clearIngestionReports();
  const sampleJatsXml = `<article><front><article-meta><abstract><p>Proteins are essential to life and understanding their 3D structure unlocks mechanistic biology.</p></abstract></article-meta></front><body><sec><title>Introduction</title><p>${'AlphaFold introduces a novel neural network architecture incorporating physical and biological knowledge about protein structure. '.repeat(6)}</p></sec><sec><title>Results</title><p>${'In CASP14 the method achieved median backbone accuracy of 0.96 Angstrom across diverse protein domains. '.repeat(6)}</p></sec></body></article>`;

  const transport = createStubTransport({
    text: {
      'https://doi.org/10.1038/s41586-021-03819-2': {
        ok: true,
        status: 200,
        url: 'https://www.nature.com/articles/s41586-021-03819-2',
        contentType: 'text/html',
        body: '<html><body><h1>AlphaFold</h1><p>Buy this article or institutional login required.</p></body></html>',
      },
      'api.openalex.org/works/': {
        ok: true,
        status: 200,
        url: 'https://api.openalex.org/works/https://doi.org/10.1038/s41586-021-03819-2',
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Highly accurate protein structure prediction with AlphaFold',
          ids: { pmcid: 'https://www.ncbi.nlm.nih.gov/pmc/articles/8371605' },
          open_access: { is_oa: true, oa_status: 'gold' },
        }),
      },
      'ebi.ac.uk/europepmc/webservices/rest/PMC8371605/fullTextXML': {
        ok: true,
        status: 200,
        url: 'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC8371605/fullTextXML',
        contentType: 'application/xml',
        body: sampleJatsXml,
      },
    },
  });

  const paper = makeMinimalPaper({
    id: 'doi-alphafold',
    identifiers: { doi: '10.1038/s41586-021-03819-2' },
    links: {
      hf_url: '',
      arxiv_url: '',
      pdf_url: '',
      primary_url: 'https://doi.org/10.1038/s41586-021-03819-2',
      github_repo: null,
      project_page: null,
    },
  });

  const outcome = await ingestPaperFullText(paper, { transport });
  assert.equal(outcome.upgraded, true);
  assert.equal(outcome.contentSource, 'pmc_oa_fulltext');
  assert.equal(outcome.winningStrategy, 'pmc_jats_xml');
  assert.equal(outcome.discoveredIds.pmcid, 'PMC8371605');
  assert.ok(outcome.markdown.includes('## Introduction'));
  assert.ok(outcome.markdown.includes('CASP14'));
  assert.ok(outcome.attempts.length >= 2);
  assert.equal(getLastIngestionReport('doi-alphafold')?.winningStrategy, 'pmc_jats_xml');
});

test('Scenario B: OpenReview anti-bot challenge pivots cleanly via arXiv title match into LaTeX TeX full text', async () => {
  const texSource = `\\documentclass{article}
\\begin{document}
\\section{Introduction}
${'Transformer architectures rely entirely on self-attention mechanisms without recurrence or convolution, enabling significantly more parallelization across long sequences. '.repeat(5)}
\\begin{equation}
\\mathrm{Attention}(Q,K,V) = \\mathrm{softmax}\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right)V
\\end{equation}
\\section{Experiments}
${'On WMT 2014 English-to-German translation our model achieves 28.4 BLEU while training in a fraction of the compute cost. '.repeat(5)}
\\end{document}`;

  const transport = createStubTransport({
    text: {
      'openreview.net/forum?id=TestForum1': {
        ok: false,
        status: 403,
        url: 'https://openreview.net/forum?id=TestForum1',
        contentType: 'application/json',
        body: '{"name":"ChallengeRequiredError","message":"Please verify you are human"}',
        error: 'HTTP 403',
      },
      'export.arxiv.org/api/query': {
        ok: true,
        status: 200,
        url: 'https://export.arxiv.org/api/query',
        contentType: 'application/atom+xml',
        body: `<feed><entry><id>http://arxiv.org/abs/1706.03762v7</id><title>Attention Is All You Need</title><summary>Dominant sequence transduction models.</summary></entry></feed>`,
      },
    },
    binary: {
      'openreview.net/pdf?id=TestForum1': null,
      'arxiv.org/e-print/1706.03762': new TextEncoder().encode(texSource),
    },
  });

  const paper = makeMinimalPaper({
    id: 'openreview-attention',
    title_en: 'Attention Is All You Need',
    links: {
      hf_url: '',
      arxiv_url: '',
      pdf_url: '',
      primary_url: 'https://openreview.net/forum?id=TestForum1',
      github_repo: null,
      project_page: null,
    },
  });

  const outcome = await ingestPaperFullText(paper, { transport });
  assert.equal(outcome.upgraded, true);
  assert.equal(outcome.contentSource, 'arxiv_tex');
  assert.equal(outcome.winningStrategy, 'arxiv_tex');
  assert.equal(outcome.discoveredIds.arxivId, '1706.03762');
  assert.ok(outcome.markdown.includes('## Introduction'));
  assert.ok(outcome.markdown.includes('softmax'));
});

test('Scenario C: GitHub blob .tex URL converts directly via raw.githubusercontent.com', async () => {
  const texBody = `\\section{Prime Number Theorem}\n${'We formalize the analytic proof of the Prime Number Theorem in Lean 4 using contour integration and Tauberian theorems. '.repeat(4)}`;
  const transport = createStubTransport({
    text: {
      'raw.githubusercontent.com/alexkontorovich/PrimeNumberTheoremAnd/main/blueprint/src/content.tex': {
        ok: true,
        status: 200,
        url: 'https://raw.githubusercontent.com/alexkontorovich/PrimeNumberTheoremAnd/main/blueprint/src/content.tex',
        contentType: 'text/plain',
        body: texBody,
      },
    },
  });

  const paper = makeMinimalPaper({
    id: 'gh-blob-tex',
    links: {
      hf_url: '',
      arxiv_url: '',
      pdf_url: '',
      primary_url:
        'https://github.com/alexkontorovich/PrimeNumberTheoremAnd/blob/main/blueprint/src/content.tex',
      github_repo: 'https://github.com/alexkontorovich/PrimeNumberTheoremAnd',
      project_page: null,
    },
  });

  const outcome = await ingestPaperFullText(paper, { transport });
  assert.equal(outcome.upgraded, true);
  assert.equal(outcome.contentSource, 'arxiv_tex');
  assert.equal(outcome.winningStrategy, 'github_raw_blob');
  assert.ok(outcome.markdown.includes('Prime Number Theorem'));
});

test('Scenario D: HTML citation_pdf_url routes real PDF bytes through pure TS pdfToMarkdown', async () => {
  const pdfBytes = buildValidFlatePdf([
    'Scalable Multimodal Alignment for Clinical Imaging',
    '1. Introduction',
    'Clinical foundation models must combine radiology images with structured electronic health records across heterogeneous hospitals.',
    'Our architecture aligns volumetric CT scans with longitudinal reports using contrastive cross-modal objectives and calibrated uncertainty.',
    'Across five prospective cohorts totaling forty thousand examinations, the model improves diagnostic AUROC by six percentage points.',
    '2. Methodology',
    'We pretrain a hierarchical vision encoder coupled with a domain-adapted text decoder under strict de-identification protocols.',
    'All ablations confirm that multi-scale spatial pooling preserves small pulmonary nodules while keeping inference latency below eighty milliseconds.',
  ]);

  const transport = createStubTransport({
    text: {
      'https://venue.example.org/paper/2026/modal': {
        ok: true,
        status: 200,
        url: 'https://venue.example.org/paper/2026/modal',
        contentType: 'text/html',
        body: `<html><head><meta name="citation_pdf_url" content="https://venue.example.org/pdf/modal.pdf"></head><body><p>Short abstract only.</p></body></html>`,
      },
    },
    binary: {
      'https://venue.example.org/pdf/modal.pdf': pdfBytes,
    },
  });

  const paper = makeMinimalPaper({
    id: 'venue-pdf-test',
    title_en: 'Scalable Multimodal Alignment for Clinical Imaging',
    links: {
      hf_url: '',
      arxiv_url: '',
      pdf_url: '',
      primary_url: 'https://venue.example.org/paper/2026/modal',
      github_repo: null,
      project_page: null,
    },
  });

  const outcome = await ingestPaperFullText(paper, { transport, allowArxivTitleSearch: false });
  assert.equal(outcome.upgraded, true);
  assert.equal(outcome.contentSource, 'pdf_extracted');
  assert.equal(outcome.discoveredPdfUrl, 'https://venue.example.org/pdf/modal.pdf');
  assert.ok(outcome.markdown.includes('Clinical foundation models'));
  assert.ok(outcome.markdown.includes('diagnostic AUROC'));
});

test('Scenario E: closed paper reports paywall honestly & upgrades when user supplies alternate mirror ID', async () => {
  const jatsXml = `<article><body><sec><title>Clinical Trial</title><p>${'Randomized controlled trial across twelve centers demonstrating statistically significant reduction in primary cardiovascular endpoints. '.repeat(6)}</p></sec></body></article>`;
  const transport = createStubTransport({
    text: {
      'https://closed-journal.example.com/article/999': {
        ok: true,
        status: 200,
        url: 'https://closed-journal.example.com/article/999',
        contentType: 'text/html',
        body: '<html><body><p>Subscribe to read this full article. Institutional login required.</p></body></html>',
      },
      'api.openalex.org/works/': {
        ok: true,
        status: 200,
        url: 'https://api.openalex.org/works/https://doi.org/10.1000/closed.999',
        contentType: 'application/json',
        body: JSON.stringify({
          open_access: { is_oa: false, oa_status: 'closed' },
          abstract_inverted_index: { Rich: [0], OpenAlex: [1], abstract: [2], 'fallback.': [3] },
        }),
      },
      'ebi.ac.uk/europepmc/webservices/rest/PMC9999999/fullTextXML': {
        ok: true,
        status: 200,
        url: 'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC9999999/fullTextXML',
        contentType: 'application/xml',
        body: jatsXml,
      },
    },
  });

  const paper = makeMinimalPaper({
    id: 'closed-paper-999',
    identifiers: { doi: '10.1000/closed.999' },
    links: {
      hf_url: '',
      arxiv_url: '',
      pdf_url: '',
      primary_url: 'https://closed-journal.example.com/article/999',
      github_repo: null,
      project_page: null,
    },
  });

  const first = await ingestPaperFullText(paper, { transport, allowArxivTitleSearch: false });
  assert.equal(first.upgraded, false);
  assert.equal(first.paywallDetected, true);
  assert.ok(first.markdown.includes('Rich OpenAlex abstract fallback.'));
  assert.ok(first.attempts.length >= 2);

  // Now user pastes a legal PMC mirror ID into "贴镜像"
  const second = await ingestPaperFullText(paper, {
    transport,
    alternateUrl: 'PMC9999999',
    allowArxivTitleSearch: false,
  });
  assert.equal(second.upgraded, true);
  assert.equal(second.contentSource, 'pmc_oa_fulltext');
  assert.ok(second.markdown.includes('Randomized controlled trial'));
});

test('Scenario F: Hacker News item resolves Algolia API and extracts external article body', async () => {
  const longArticle = Array.from(
    { length: 8 },
    (_, i) =>
      `<p>Paragraph ${i + 1}: Deep systems engineering analysis of lock-free ring buffers, cache line alignment, and zero-copy memory reclamation in modern runtimes.</p>`,
  ).join('');

  const transport = createStubTransport({
    text: {
      'hn.algolia.com/api/v1/items/420001': {
        ok: true,
        status: 200,
        url: 'https://hn.algolia.com/api/v1/items/420001',
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Zero-Copy Ring Buffers Explained',
          url: 'https://systems.example.dev/ring-buffers',
        }),
      },
      'systems.example.dev/ring-buffers': {
        ok: true,
        status: 200,
        url: 'https://systems.example.dev/ring-buffers',
        contentType: 'text/html',
        body: `<html><body><article><h1>Zero-Copy Ring Buffers Explained</h1>${longArticle}</article></body></html>`,
      },
    },
  });

  const paper = makeMinimalPaper({
    id: 'hn-420001',
    title_en: 'Zero-Copy Ring Buffers Explained',
    links: {
      hf_url: '',
      arxiv_url: '',
      pdf_url: '',
      primary_url: 'https://news.ycombinator.com/item?id=420001',
      github_repo: null,
      project_page: null,
    },
  });

  const outcome = await ingestPaperFullText(paper, { transport, allowArxivTitleSearch: false });
  assert.equal(outcome.upgraded, true);
  assert.equal(outcome.contentSource, 'web_article');
  assert.ok(outcome.markdown.includes('lock-free ring buffers'));
});

// ============================================================================
// 6. Universal Smart Importer (importSourceFromInput)
// ============================================================================

test('importSourceFromInput synthesizes a valid PaperItem from bare DOI and extracts OA full text', async () => {
  const jatsXml = `<article><body><sec><title>Overview</title><p>${'End-to-end differentiable structure prediction transforms structural biology and accelerates drug discovery workflows worldwide. '.repeat(6)}</p></sec></body></article>`;
  const transport = createStubTransport({
    text: {
      'api.openalex.org/works/': {
        ok: true,
        status: 200,
        url: 'https://api.openalex.org/works/https://doi.org/10.1038/s41586-021-03819-2',
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Highly accurate protein structure prediction with AlphaFold',
          publication_date: '2021-07-15',
          ids: {
            doi: 'https://doi.org/10.1038/s41586-021-03819-2',
            pmid: 'https://pubmed.ncbi.nlm.nih.gov/34265844',
            pmcid: 'https://www.ncbi.nlm.nih.gov/pmc/articles/8371605',
          },
          authorships: [{ author: { display_name: 'John Jumper' } }],
          open_access: { is_oa: true, oa_status: 'gold' },
        }),
      },
      'ebi.ac.uk/europepmc/webservices/rest/PMC8371605/fullTextXML': {
        ok: true,
        status: 200,
        url: 'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC8371605/fullTextXML',
        contentType: 'application/xml',
        body: jatsXml,
      },
    },
  });

  const imported = await importSourceFromInput('10.1038/s41586-021-03819-2', {
    transport,
    workspaceDiscipline: 'medicine',
  });
  assert.equal(imported.paper.title_en, 'Highly accurate protein structure prediction with AlphaFold');
  assert.equal(imported.paper.identifiers?.doi, '10.1038/s41586-021-03819-2');
  assert.equal(imported.paper.identifiers?.pmcid, 'PMC8371605');
  assert.equal(imported.paper.content_source, 'pmc_oa_fulltext');
  assert.equal(imported.outcome.upgraded, true);
  assert.ok(imported.outcome.markdown.includes('differentiable structure prediction'));
  assert.equal(imported.paper.open_access, true);

  // Rejects empty/invalid non-URL input cleanly
  await assert.rejects(() => importSourceFromInput('   ', { transport }), /请输入/);
});

test('analyzePaperSource combines paper identifiers and links accurately', () => {
  const paper = makeMinimalPaper({
    id: 'pmid-39601234',
    identifiers: { pmid: '39601234', pmcid: 'PMC11223344', doi: '10.1056/NEJMoa2412345' },
    links: {
      hf_url: '',
      arxiv_url: '',
      pdf_url: '',
      primary_url: 'https://pubmed.ncbi.nlm.nih.gov/39601234/',
      github_repo: null,
      project_page: null,
    },
  });
  const profile = analyzePaperSource(paper);
  assert.equal(profile.kind, 'pmc');
  assert.equal(profile.identifiers.pmcid, 'PMC11223344');
  assert.equal(profile.identifiers.pmid, '39601234');
  assert.equal(profile.identifiers.doi, '10.1056/NEJMoa2412345');
  assert.equal(profile.plannedStrategies[0], 'pmc_jats_xml');
});

test('OpenAlex title search & Europe PMC DOI search unlock OA full text without pre-existing DOI/PMCID', async () => {
  const jatsXml = `<article><body><sec><title>Methods</title><p>${'A multicenter clinical trial evaluated metabolic outcomes across 2400 enrolled participants with strict double-blind adjudication. '.repeat(4)}</p></sec></body></article>`;

  const transport = createStubTransport({
    text: {
      'api.openalex.org/works?search=': {
        ok: true,
        status: 200,
        url: 'https://api.openalex.org/works?search=Test',
        contentType: 'application/json',
        body: JSON.stringify({
          results: [
            {
              title: 'Multicenter Clinical Trial of Metabolic Outcomes in Heart Failure',
              ids: {
                doi: 'https://doi.org/10.1056/NEJMoa2499999',
                pmcid: 'https://www.ncbi.nlm.nih.gov/pmc/articles/9988776',
              },
              open_access: { is_oa: true, oa_status: 'gold' },
            },
          ],
        }),
      },
      'ebi.ac.uk/europepmc/webservices/rest/PMC9988776/fullTextXML': {
        ok: true,
        status: 200,
        url: 'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC9988776/fullTextXML',
        contentType: 'application/xml',
        body: jatsXml,
      },
    },
  });

  const paper = makeMinimalPaper({
    id: 'rss-no-doi-clinical',
    title_en: 'Multicenter Clinical Trial of Metabolic Outcomes in Heart Failure',
    links: {
      hf_url: '',
      arxiv_url: '',
      pdf_url: '',
      primary_url: 'https://journal.example.org/article/12345',
      github_repo: null,
      project_page: null,
    },
  });

  const outcome = await ingestPaperFullText(paper, { transport });
  assert.equal(outcome.upgraded, true);
  assert.equal(outcome.contentSource, 'pmc_oa_fulltext');
  assert.equal(outcome.discoveredIds.pmcid, 'PMC9988776');
  assert.ok(outcome.markdown.includes('double-blind adjudication'));
});

test('medRxiv CSHL official API recovers JATS XML full text when direct HTML/PDF are blocked', async () => {
  const jatsXml = `<article><body><sec><title>Results</title><p>${'Target trial emulation across 42000 patients showed significant reduction in composite kidney endpoints over 36 months. '.repeat(4)}</p></sec></body></article>`;
  const transport = createStubTransport({
    text: {
      'api.medrxiv.org/details/medrxiv/10.1101/2026.01.01.26000001': {
        ok: true,
        status: 200,
        url: 'https://api.medrxiv.org/details/medrxiv/10.1101/2026.01.01.26000001',
        contentType: 'application/json',
        body: JSON.stringify({
          collection: [
            {
              title: 'Target Trial Emulation in Diabetic Kidney Disease',
              abstract: 'Abstract text.',
              jatsxml: 'https://www.medrxiv.org/content/medrxiv/early/2026/01/01/26000001.source.xml',
            },
          ],
        }),
      },
      '26000001.source.xml': {
        ok: true,
        status: 200,
        url: 'https://www.medrxiv.org/content/medrxiv/early/2026/01/01/26000001.source.xml',
        contentType: 'application/xml',
        body: jatsXml,
      },
    },
    binary: {
      'full.pdf': null,
    },
  });

  const paper = makeMinimalPaper({
    id: 'medrxiv-cshl-test',
    links: {
      hf_url: '',
      arxiv_url: '',
      pdf_url: '',
      primary_url: 'https://www.medrxiv.org/content/10.1101/2026.01.01.26000001v1',
      github_repo: null,
      project_page: null,
    },
  });

  const outcome = await ingestPaperFullText(paper, { transport });
  assert.equal(outcome.upgraded, true);
  assert.equal(outcome.contentSource, 'pmc_oa_fulltext');
  assert.ok(outcome.markdown.includes('composite kidney endpoints'));
});

test('OpenReview official API v2 extracts metadata and pivots to linked arXiv full text', async () => {
  const transport = createStubTransport({
    text: {
      'api2.openreview.net/notes?id=ForumApiTest': {
        ok: true,
        status: 200,
        url: 'https://api2.openreview.net/notes?id=ForumApiTest',
        contentType: 'application/json',
        body: JSON.stringify({
          notes: [
            {
              content: {
                title: { value: 'Sparse Mixture Routing at Scale' },
                abstract: { value: 'We introduce sparse routing for long context.' },
                html: { value: 'https://arxiv.org/abs/2503.01234' },
              },
            },
          ],
        }),
      },
      'huggingface.co/papers/2503.01234.md': {
        ok: true,
        status: 200,
        url: 'https://huggingface.co/papers/2503.01234.md',
        contentType: 'text/markdown',
        body: `# Sparse Mixture Routing at Scale\n\n## Method\n\n${'Our sparse routing layer dynamically allocates compute across token groups with minimal overhead. '.repeat(8)}`,
      },
    },
  });

  const paper = makeMinimalPaper({
    id: 'or-api2-test',
    title_en: 'https://openreview.net/forum?id=ForumApiTest',
    links: {
      hf_url: '',
      arxiv_url: '',
      pdf_url: '',
      primary_url: 'https://openreview.net/forum?id=ForumApiTest',
      github_repo: null,
      project_page: null,
    },
  });

  const outcome = await ingestPaperFullText(paper, { transport });
  assert.equal(outcome.upgraded, true);
  assert.equal(outcome.winningStrategy, 'hf_markdown');
  assert.equal(outcome.discoveredIds.arxivId, '2503.01234');
});

test('Non-.pdf download URLs returning PDF binary pivot automatically to PDF extraction', async () => {
  const pdfBytes = buildValidFlatePdf([
    'Autonomous Endoscopic Navigation Benchmark',
    '1. Introduction',
    'Direct binary PDF downloads served from extensionless endpoints must be detected by content-type or %PDF- magic.',
    'This paper evaluates closed-loop optical tracking across twelve surgical phantom tracks.',
  ]);

  const transport = createStubTransport({
    text: {
      'https://repo.example.edu/download?id=9981': {
        ok: true,
        status: 200,
        url: 'https://repo.example.edu/download?id=9981',
        contentType: 'application/pdf',
        body: '%PDF-1.4\nbinary-placeholder',
      },
    },
    binary: {
      'https://repo.example.edu/download?id=9981': pdfBytes,
    },
  });

  const imported = await importSourceFromInput('https://repo.example.edu/download?id=9981', { transport });
  assert.equal(imported.outcome.upgraded, true);
  assert.equal(imported.outcome.contentSource, 'pdf_extracted');
  assert.equal(imported.outcome.winningStrategy, 'direct_pdf');
  assert.ok(imported.outcome.markdown.includes('Autonomous Endoscopic Navigation Benchmark'));
  assert.ok(imported.paper.title_en.includes('Autonomous Endoscopic Navigation Benchmark'));
});

test('HTML probe extracts PDF.js iframe viewer, embed/object PDFs, and anchor PDF links while ignoring privacy/http links', () => {
  const html = `
    <html>
      <body>
        <iframe src="/pdfjs/web/viewer.html?file=%2Fuploads%2F2026%2Fmain-report.pdf"></iframe>
        <embed type="application/pdf" src="https://cdn.example.org/assets/mirror-paper.pdf" />
        <a href="/files/full-manuscript.pdf">Download PDF</a>
        <a href="/legal/privacy-policy.pdf">Privacy Policy PDF</a>
        <a href="http://insecure.example.org/plain.pdf">Download PDF</a>
      </body>
    </html>
  `;
  const probe = probeHtmlDocument(html, 'https://lab.example.org/reports/2026/', 200);
  assert.ok(probe.alternatePdfUrls.includes('https://lab.example.org/uploads/2026/main-report.pdf'));
  assert.ok(probe.alternatePdfUrls.includes('https://cdn.example.org/assets/mirror-paper.pdf'));
  assert.ok(probe.alternatePdfUrls.includes('https://lab.example.org/files/full-manuscript.pdf'));
  assert.ok(!probe.alternatePdfUrls.some((u) => u.includes('privacy-policy.pdf')));
  assert.ok(!probe.alternatePdfUrls.some((u) => u.startsWith('http://')));
});

test('sourceAnalyzer recognizes IACR, HAL, Springer, MDPI, Frontiers, OSF, query PDFs, and GitHub blob PDFs', async () => {
  assert.ok(
    analyzeRawSourceInput('https://eprint.iacr.org/2024/123').directPdfCandidates.includes(
      'https://eprint.iacr.org/2024/123.pdf',
    ),
  );
  assert.ok(
    analyzeRawSourceInput('https://hal.science/hal-04123456').directPdfCandidates.includes(
      'https://hal.science/hal-04123456/document',
    ),
  );
  const springer = analyzeRawSourceInput('https://link.springer.com/article/10.1007/s00134-025-07890-1');
  assert.equal(springer.identifiers.doi, '10.1007/s00134-025-07890-1');
  assert.ok(
    springer.directPdfCandidates.includes('https://link.springer.com/content/pdf/10.1007/s00134-025-07890-1.pdf'),
  );
  assert.ok(
    analyzeRawSourceInput('https://www.mdpi.com/2079-7737/14/2/123').directPdfCandidates.includes(
      'https://www.mdpi.com/2079-7737/14/2/123/pdf',
    ),
  );
  assert.ok(
    analyzeRawSourceInput('https://example.org/export?format=pdf&id=42').directPdfCandidates.includes(
      'https://example.org/export?format=pdf&id=42',
    ),
  );

  // GitHub blob .pdf must fetch binary PDF instead of raw text
  const pdfBytes = buildValidFlatePdf([
    'Formal Verification Report in GitHub Repository',
    'This technical specification proves memory safety across asynchronous channels.',
  ]);
  const transport = createStubTransport({
    binary: {
      'https://raw.githubusercontent.com/org/repo/main/docs/spec.pdf': pdfBytes,
    },
  });
  const imported = await importSourceFromInput('https://github.com/org/repo/blob/main/docs/spec.pdf', {
    transport,
  });
  assert.equal(imported.outcome.upgraded, true);
  assert.equal(imported.outcome.contentSource, 'pdf_extracted');
  assert.ok(imported.outcome.markdown.includes('Formal Verification Report'));
});

test('importLocalFileBytes converts local PDF & Markdown into schema-valid PaperItems and rejects encrypted PDFs cleanly', async () => {
  const pdfBytes = buildValidFlatePdf([
    'Local Clinical Study Guide',
    '1. Pathology Notes',
    'Endothelial injury initiates atherosclerotic plaque formation via macrophage foam cell accumulation.',
  ]);

  const pdfImport = await importLocalFileBytes({
    name: 'pathology-notes.pdf',
    bytes: pdfBytes,
    type: 'application/pdf',
    workspaceDiscipline: 'medicine',
  });
  assert.equal(pdfImport.outcome.upgraded, true);
  assert.equal(pdfImport.paper.content_source, 'pdf_extracted');
  assert.equal(pdfImport.paper.discipline, 'medicine');
  assert.match(pdfImport.paper.id, /^rss-[a-z0-9][a-z0-9._-]{2,80}$/);
  assert.match(pdfImport.paper.content_path, /^content\/[a-zA-Z0-9._-]+\.md$/);
  assert.ok(pdfImport.outcome.markdown.includes('Endothelial injury initiates'));

  const mdImport = await importLocalFileBytes({
    name: '研究笔记.md',
    bytes: new TextEncoder().encode('# 心脏病理精要\n\n动脉粥样硬化的关键病理过程包括内皮损伤与脂质沉积。'),
    type: 'text/markdown',
  });
  assert.equal(mdImport.outcome.upgraded, true);
  assert.match(mdImport.paper.id, /^rss-[a-z0-9][a-z0-9._-]{2,80}$/);
  assert.ok(mdImport.outcome.markdown.includes('动脉粥样硬化的关键病理过程'));

  const encryptedPdf = new Uint8Array(
    Buffer.from(
      '%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n3 0 obj\n<< /Filter /Standard /V 2 /R 3 /O <00> /U <11> >>\nendobj\ntrailer\n<< /Root 1 0 R /Encrypt 3 0 R >>\n%%EOF\n',
      'latin1',
    ),
  );
  await assert.rejects(
    () => importLocalFileBytes({ name: 'locked.pdf', bytes: encryptedPdf, type: 'application/pdf' }),
    /加密/,
  );
});

test('sourceAnalyzer derives JMLR/BMC/eLife/BMJ/Atypon DOIs & PDFs and routes Cloudflare/SPA publishers through OA discovery first', () => {
  const jmlr = analyzeRawSourceInput('https://www.jmlr.org/papers/v25/23-1234.html');
  assert.ok(
    jmlr.directPdfCandidates.includes('https://www.jmlr.org/papers/volume25/23-1234/23-1234.pdf'),
    'JMLR article URL must derive canonical volume PDF URL',
  );

  const bmc = analyzeRawSourceInput('https://bmcmedicine.biomedcentral.com/articles/10.1186/s12916-026-03001-x');
  assert.equal(bmc.kind, 'nature_springer');
  assert.equal(bmc.identifiers.doi, '10.1186/s12916-026-03001-x');
  assert.ok(
    bmc.directPdfCandidates.includes('https://bmcmedicine.biomedcentral.com/counter/pdf/10.1186/s12916-026-03001-x.pdf'),
  );

  const elife = analyzeRawSourceInput('https://elifesciences.org/articles/95432');
  assert.equal(elife.kind, 'elife');
  assert.equal(elife.identifiers.doi, '10.7554/eLife.95432');

  const bmj = analyzeRawSourceInput('https://www.bmj.com/content/387/bmj-2025-080123');
  assert.ok(bmj.directPdfCandidates.includes('https://www.bmj.com/content/387/bmj-2025-080123.full.pdf'));

  const acm = analyzeRawSourceInput('https://dl.acm.org/doi/10.1145/3650203');
  assert.equal(acm.identifiers.doi, '10.1145/3650203');
  assert.ok(
    acm.plannedStrategies.indexOf('oa_mirror_discovery') < acm.plannedStrategies.indexOf('html_metadata_probe'),
    'ACM DL must run OA mirror discovery before hitting Cloudflare HTML',
  );

  const ieee = analyzeRawSourceInput('https://ieeexplore.ieee.org/document/10543210');
  assert.ok(
    ieee.plannedStrategies.indexOf('oa_mirror_discovery') < ieee.plannedStrategies.indexOf('html_metadata_probe'),
    'IEEE Xplore SPA must run OA mirror discovery before HTML extraction',
  );

  const science = analyzeRawSourceInput('https://www.science.org/doi/10.1126/science.adp1234');
  assert.equal(science.identifiers.doi, '10.1126/science.adp1234');
  assert.ok(
    science.plannedStrategies.indexOf('oa_mirror_discovery') < science.plannedStrategies.indexOf('html_metadata_probe'),
    'Science (Atypon/Cloudflare) must run OA mirror discovery before HTML probe',
  );

  const cvf = analyzeRawSourceInput(
    'https://openaccess.thecvf.com/content/CVPR2025/html/Author_Vision_Model_CVPR_2025_paper.html',
  );
  assert.ok(
    cvf.directPdfCandidates.includes(
      'https://openaccess.thecvf.com/content/CVPR2025/papers/Author_Vision_Model_CVPR_2025_paper.pdf',
    ),
    'CVF Open Access HTML must derive canonical papers/*.pdf URL',
  );
});
