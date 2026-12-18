import type { ContentSource, PaperItem } from '../types/paper';

export type SourceKind =
  | 'arxiv'
  | 'huggingface'
  | 'pubmed'
  | 'pmc'
  | 'doi'
  | 'biorxiv_medrxiv'
  | 'openreview'
  | 'acl_anthology'
  | 'pmlr'
  | 'neurips'
  | 'nature_springer'
  | 'plos'
  | 'elife'
  | 'github_repo'
  | 'github_blob'
  | 'hacker_news'
  | 'direct_pdf'
  | 'direct_tex'
  | 'web_article'
  | 'unknown';

export interface SourceIdentifiers {
  arxivId?: string;
  doi?: string;
  pmid?: string;
  pmcid?: string;
  openReviewId?: string;
  aclId?: string;
  githubRepo?: string;
  githubBlob?: {
    owner: string;
    repo: string;
    branch: string;
    filePath: string;
    rawUrl: string;
  };
  hnItemId?: string;
  preprintServer?: 'biorxiv' | 'medrxiv';
  preprintBaseUrl?: string;
}

export type IngestionStrategyId =
  | 'github_raw_blob'
  | 'github_readme'
  | 'hf_markdown'
  | 'arxiv_html'
  | 'ar5iv_html'
  | 'arxiv_tex'
  | 'arxiv_pdf'
  | 'pmc_jats_xml'
  | 'plos_jats_xml'
  | 'preprint_html'
  | 'preprint_pdf'
  | 'oa_mirror_discovery'
  | 'direct_pdf'
  | 'direct_tex'
  | 'html_metadata_probe'
  | 'web_article_html'
  | 'hn_item_bridge'
  | 'structured_abstract_fallback';

export interface SourceProfile {
  kind: SourceKind;
  kindLabel: string;
  canonicalUrl: string | null;
  host: string | null;
  identifiers: SourceIdentifiers;
  knownOaPublisher: boolean;
  requiresOaDiscovery: boolean;
  directPdfCandidates: string[];
  directXmlCandidates: string[];
  directTexCandidates: string[];
  plannedStrategies: IngestionStrategyId[];
}

export interface StrategyAttempt {
  strategy: IngestionStrategyId;
  label: string;
  targetUrl?: string;
  status: 'success' | 'skipped' | 'failed';
  durationMs: number;
  reason?: string;
  charsExtracted?: number;
}

export interface HtmlProbeMetadata {
  title?: string;
  description?: string;
  authors: string[];
  citationPdfUrl?: string;
  citationFullTextHtmlUrl?: string;
  citationArxivId?: string;
  citationDoi?: string;
  citationPmid?: string;
  alternatePdfUrls: string[];
  jsonLdArticleBody?: string;
  jsonLdPdfUrls: string[];
  paywallDetected: boolean;
  antiBotBlocked: boolean;
  blockReason?: string;
}

export interface OaDiscoveryResult {
  pmcid?: string;
  pmid?: string;
  doi?: string;
  arxivId?: string;
  title?: string;
  authors?: string[];
  abstractText?: string;
  oaStatus?: string;
  isOa?: boolean;
  /** Structured full-text body returned directly by CORE API v3 when PDF download is unavailable. */
  coreFullText?: string;
  journal?: string;
  pubDate?: string;
  affiliations?: string[];
  keywords?: string[];
  meshTerms?: string[];
  grants?: string[];
  citedByCount?: number;
  oaPdfUrls: string[];
  oaLandingUrls: string[];
  sourcesQueried: string[];
  matchedSources: string[];
}

export interface IngestionOutcome {
  upgraded: boolean;
  markdown: string;
  contentSource: ContentSource;
  profile: SourceProfile;
  winningStrategy: IngestionStrategyId;
  winningLabel: string;
  discoveredIds: Partial<SourceIdentifiers>;
  discoveredPdfUrl?: string | null;
  paywallDetected: boolean;
  antiBotBlocked: boolean;
  summaryReason: string;
  attempts: StrategyAttempt[];
  completedAt: number;
}

export interface TextFetchResult {
  ok: boolean;
  status: number;
  contentType: string;
  body: string;
  error?: string;
}

export interface IngestionTransport {
  getText(
    url: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<TextFetchResult>;
  getBinary(
    url: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<Uint8Array | null>;
  extractHtmlMarkdown(
    html: string,
    baseUrl: string,
    mode?: 'arxiv' | 'article',
  ): string;
}

export interface ImportedSourceResult {
  paper: PaperItem;
  outcome: IngestionOutcome;
}

export const SOURCE_KIND_LABELS: Record<SourceKind, string> = {
  arxiv: 'arXiv 预印本',
  huggingface: 'HuggingFace 论文',
  pubmed: 'PubMed 生物医学',
  pmc: 'PMC 开放全文库',
  doi: 'DOI 学术文献',
  biorxiv_medrxiv: 'bioRxiv / medRxiv',
  openreview: 'OpenReview 会议论文',
  acl_anthology: 'ACL Anthology',
  pmlr: 'PMLR 机器学习会议',
  neurips: 'NeurIPS 论文集',
  nature_springer: 'Nature / Springer',
  plos: 'PLOS 开放期刊',
  elife: 'eLife 生命科学',
  github_repo: 'GitHub 开源仓库',
  github_blob: 'GitHub 源码/文档',
  hacker_news: 'Hacker News 讨论',
  direct_pdf: '直链 PDF 文献',
  direct_tex: '直链 TeX 源码包',
  web_article: '网页技术文章',
  unknown: '通用网络来源',
};

export const STRATEGY_LABELS: Record<IngestionStrategyId, string> = {
  github_raw_blob: 'GitHub Raw 文档直拉',
  github_readme: 'GitHub README 解析',
  hf_markdown: 'HuggingFace 托管 Markdown',
  arxiv_html: 'arXiv 官方 HTML',
  ar5iv_html: 'ar5iv 渲染镜像',
  arxiv_tex: 'arXiv TeX 源码解包转换',
  arxiv_pdf: 'arXiv PDF 全文解析',
  pmc_jats_xml: 'PMC JATS XML 开放全文',
  plos_jats_xml: 'PLOS 官方 JATS XML',
  preprint_html: 'bioRxiv/medRxiv HTML 全文',
  preprint_pdf: 'bioRxiv/medRxiv PDF 解析',
  oa_mirror_discovery: 'OpenAlex / S2 / PMC / arXiv 开放镜像发现',
  direct_pdf: '外链 PDF 全文转换',
  direct_tex: '外链 TeX 源码转换',
  html_metadata_probe: '落地页学术元数据与 JSON-LD 探针',
  web_article_html: '网页正文抽取转换',
  hn_item_bridge: 'Hacker News 原文链接桥接',
  structured_abstract_fallback: '结构化摘要兜底',
};
