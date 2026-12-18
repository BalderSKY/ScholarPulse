import type { PaperItem } from '../types/paper';
import type { SourceIdentifiers } from './contracts';
import { analyzePaperSource } from './sourceAnalyzer';

export type OaMirrorRegion = 'intl' | 'cn';

export interface OaMirrorSiteLink {
  id: string;
  name: string;
  nameEn: string;
  region: OaMirrorRegion;
  url: string;
  hint: string;
  hintEn: string;
  /** True when the target site is an SPA/POST portal that ignores URL query params, so we copy the query first. */
  copyQueryOnTap: boolean;
  /** True when the link resolves directly to a work page or PDF via DOI/PMID/PMCID/arXiv. */
  directMatch?: boolean;
}

export interface LegalOaMirrorBundle {
  queryText: string;
  queryKind: 'doi' | 'pmid' | 'pmcid' | 'arxiv' | 'title';
  /** True when medical / Chinese-text signals suggest showing domestic medical OA platforms prominently. */
  prioritizeChineseMedical: boolean;
  international: OaMirrorSiteLink[];
  domestic: OaMirrorSiteLink[];
}

function cleanQueryTitle(raw: string): string {
  return raw
    .replace(/["'“”‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

function hasCjkChars(text: string): boolean {
  return /[\u2e80-\u9fff\uf900-\ufaff]/.test(text);
}

/**
 * Builds legal, official Open-Access & public repository mirror links for papers whose
 * publisher page is paywalled, anti-bot gated, or abstract-only.
 *
 * Strictly zero paywall/CAPTCHA bypass — links only to official OA repositories,
 * academic indexes, and public domestic academic platforms.
 */
export function buildLegalOaMirrorSites(
  paper: PaperItem,
  discoveredIds?: Partial<SourceIdentifiers>,
  discoveredPdfUrl?: string | null,
): LegalOaMirrorBundle {
  const analyzed = analyzePaperSource(paper);
  const pmcid = discoveredIds?.pmcid ?? analyzed.identifiers.pmcid;
  const pmid = discoveredIds?.pmid ?? analyzed.identifiers.pmid;
  const doi = discoveredIds?.doi ?? analyzed.identifiers.doi;
  const arxivId = discoveredIds?.arxivId ?? analyzed.identifiers.arxivId;

  const title = cleanQueryTitle(paper.title_en || paper.title_zh || '');
  const isUrlOnlyTitle = /^https?:\/\//i.test(title);
  const usableTitle = isUrlOnlyTitle ? '' : title;

  const queryKind: LegalOaMirrorBundle['queryKind'] = doi
    ? 'doi'
    : pmcid
      ? 'pmcid'
      : pmid
        ? 'pmid'
        : arxivId
          ? 'arxiv'
          : 'title';

  const queryText = doi || pmcid || pmid || arxivId || usableTitle || paper.id;
  const searchQuery = doi || usableTitle || pmid || pmcid || arxivId || paper.id;

  const isMedicine =
    paper.discipline === 'medicine' ||
    Boolean(pmid) ||
    Boolean(pmcid) ||
    Boolean(paper.clinical_card);
  const prioritizeChineseMedical =
    isMedicine || hasCjkChars(paper.title_en || '') || hasCjkChars(paper.source_label || '');

  const international: OaMirrorSiteLink[] = [];

  if (discoveredPdfUrl && /^https:\/\//i.test(discoveredPdfUrl)) {
    international.push({
      id: 'discovered-oa-pdf',
      name: '开放 PDF 直达',
      nameEn: 'Direct OA PDF',
      region: 'intl',
      url: discoveredPdfUrl,
      hint: '已命中合法开放 PDF 副本',
      hintEn: 'Verified open-access PDF copy',
      copyQueryOnTap: false,
      directMatch: true,
    });
  }

  // 1. Europe PMC (PMC mirror + bioRxiv/medRxiv + REST OA full text)
  const epmcUrl = pmcid
    ? `https://europepmc.org/article/PMC/${encodeURIComponent(pmcid)}`
    : pmid
      ? `https://europepmc.org/article/MED/${encodeURIComponent(pmid)}`
      : doi
        ? `https://europepmc.org/search?query=${encodeURIComponent(`DOI:"${doi}"`)}`
        : `https://europepmc.org/search?query=${encodeURIComponent(searchQuery)}`;
  international.push({
    id: 'europe-pmc',
    name: 'Europe PMC',
    nameEn: 'Europe PMC',
    region: 'intl',
    url: epmcUrl,
    hint: pmcid || pmid ? '直达 Europe PMC 免费全文页' : 'PMC 欧洲镜像与医学开源库',
    hintEn: pmcid || pmid ? 'Direct Europe PMC full-text page' : 'PMC European mirror & OA archive',
    copyQueryOnTap: false,
    directMatch: Boolean(pmcid || pmid),
  });

  // 2. OpenAlex (250M+ open scholarly graph with OA PDF locations)
  const openAlexUrl = doi
    ? `https://openalex.org/works/https://doi.org/${encodeURIComponent(doi).replace(/%2F/gi, '/')}`
    : `https://openalex.org/works?page=1&filter=default.search:${encodeURIComponent(searchQuery)}`;
  international.push({
    id: 'openalex',
    name: 'OpenAlex',
    nameEn: 'OpenAlex',
    region: 'intl',
    url: openAlexUrl,
    hint: '全球开源学术图谱与 OA 链接',
    hintEn: 'Open scholarly graph & OA links',
    copyQueryOnTap: false,
    directMatch: Boolean(doi),
  });

  // 3. CORE (core.ac.uk — largest open-access repository aggregator)
  international.push({
    id: 'core',
    name: 'CORE',
    nameEn: 'CORE',
    region: 'intl',
    url: `https://core.ac.uk/search?q=${encodeURIComponent(searchQuery)}`,
    hint: '全球高校/机构知识库开源聚合',
    hintEn: 'Global OA repository aggregator',
    copyQueryOnTap: false,
  });

  // 4. Unpaywall (legal DOI OA finder)
  international.push({
    id: 'unpaywall',
    name: 'Unpaywall',
    nameEn: 'Unpaywall',
    region: 'intl',
    url: 'https://unpaywall.org/products/simple-query-tool',
    hint: doi ? '复制 DOI 后一键反查合法免费 PDF' : '通过 DOI 反查高校/期刊合法 OA 版',
    hintEn: doi ? 'Copies DOI for legal OA PDF lookup' : 'Legal OA version lookup by DOI',
    copyQueryOnTap: true,
  });

  // 5. Discipline-specific preprint mirror (medRxiv for medicine, ar5iv/arXiv for AI/CS)
  if (isMedicine && usableTitle) {
    international.push({
      id: 'medrxiv',
      name: 'medRxiv',
      nameEn: 'medRxiv',
      region: 'intl',
      url: `https://www.medrxiv.org/search/${encodeURIComponent(usableTitle.slice(0, 100))}`,
      hint: '临床与医学预印本开源全文',
      hintEn: 'Clinical & health sciences preprints',
      copyQueryOnTap: false,
    });
  } else if (arxivId || !isMedicine) {
    international.push({
      id: 'arxiv-mirror',
      name: arxivId ? 'ar5iv 网页版' : 'arXiv',
      nameEn: arxivId ? 'ar5iv HTML' : 'arXiv',
      region: 'intl',
      url: arxivId
        ? `https://ar5iv.labs.arxiv.org/html/${encodeURIComponent(arxivId)}`
        : `https://arxiv.org/search/?query=${encodeURIComponent(searchQuery)}&searchtype=all`,
      hint: arxivId ? '直达 ar5iv 干净网页全文' : '检索 arXiv 开放预印本',
      hintEn: arxivId ? 'Direct ar5iv HTML full text' : 'Search arXiv open preprints',
      copyQueryOnTap: false,
      directMatch: Boolean(arxivId),
    });
  }

  // Domestic / Chinese Medical & Public OA Platforms
  // WHY: PubScholar, ChinaXiv, NSFC-OR (ir.nsfc.gov.cn), and SinoMed use SPA/POST search forms
  // rather than stable URL query parameters, so we copy the DOI/title to clipboard before opening.
  const domestic: OaMirrorSiteLink[] = [
    {
      id: 'pubscholar',
      name: 'PubScholar',
      nameEn: 'PubScholar (CAS)',
      region: 'cn',
      url: 'https://pubscholar.cn/',
      hint: '中科院公益学术平台（自动复制检索词）',
      hintEn: 'CAS public OA platform (auto-copies query)',
      copyQueryOnTap: true,
    },
    {
      id: 'chinaxiv',
      name: 'ChinaXiv',
      nameEn: 'ChinaXiv',
      region: 'cn',
      url: 'https://chinaxiv.org/home.htm',
      hint: '中科院预印本·含医药卫生专区',
      hintEn: 'CAS open preprints incl. medicine',
      copyQueryOnTap: true,
    },
    {
      id: 'nsfc-or',
      name: 'NSFC-OR',
      nameEn: 'NSFC-OR',
      region: 'cn',
      url: 'https://ir.nsfc.gov.cn/',
      hint: '国自然基础研究知识库免费全文',
      hintEn: 'NSFC open research repository',
      copyQueryOnTap: true,
    },
    {
      id: 'sinomed',
      name: 'SinoMed',
      nameEn: 'SinoMed',
      region: 'cn',
      url: 'https://www.sinomed.ac.cn/',
      hint: '中国生物医学文献服务系统',
      hintEn: 'Chinese biomedical literature service',
      copyQueryOnTap: true,
    },
  ];

  return {
    queryText,
    queryKind,
    prioritizeChineseMedical,
    international,
    domestic,
  };
}
