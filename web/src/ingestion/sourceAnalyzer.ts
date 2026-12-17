import type { PaperItem } from '../types/paper';
import {
  SOURCE_KIND_LABELS,
  type IngestionStrategyId,
  type SourceIdentifiers,
  type SourceKind,
  type SourceProfile,
} from './contracts';

const ARXIV_ID_CORE = /(\d{4}\.\d{4,5})(?:v\d+)?/;
const DOI_PATTERN = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;

export function normalizeArxivId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Direct modern arXiv ID or prefixed forms ("2501.01234v2", "arXiv:2501.01234", "arxiv-2501.01234")
  const direct = trimmed.match(/^(?:arxiv[:\-/]\s*)?(\d{4}\.\d{4,5})(?:v\d+)?$/i);
  if (direct) return direct[1];
  // Legacy pre-2007 arXiv IDs ("hep-th/9901001v2", "arXiv:math.NT/0601234")
  const legacyDirect = trimmed.match(/^(?:arxiv[:\s]+)?([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?$/i);
  if (legacyDirect) return legacyDirect[1];
  // arXiv DOI form: 10.48550/arXiv.2501.01234 or legacy 10.48550/arXiv.hep-th/9901001
  const doiArxiv = trimmed.match(
    /10\.48550\/arxiv\.(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?/i,
  );
  if (doiArxiv) return doiArxiv[1];
  // URL forms
  const urlMatch = trimmed.match(
    /(?:arxiv\.org\/(?:abs|pdf|html|e-print|src)\/|ar5iv\.labs\.arxiv\.org\/html\/|huggingface\.co\/papers\/)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?/i,
  );
  if (urlMatch) return urlMatch[1];
  return null;
}

export function normalizeDoi(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[),.;\]]+$/, '');
  const m = cleaned.match(DOI_PATTERN);
  return m ? m[1].replace(/[),.;\]]+$/, '') : null;
}

export function normalizePmid(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const m =
    trimmed.match(/^(?:pmid[:\-\s]*)?(\d{5,10})$/i) ??
    trimmed.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{5,10})/i) ??
    trimmed.match(/europepmc\.org\/article\/MED\/(\d{5,10})/i);
  return m ? m[1] : null;
}

export function normalizePmcid(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const explicit =
    trimmed.match(/\bPMC(\d{4,10})\b/i) ??
    trimmed.match(/\/pmc\/articles\/(?:PMC)?(\d{4,10})\b/i) ??
    trimmed.match(/europepmc\.org\/articles\/(?:PMC)?(\d{4,10})\b/i);
  if (explicit) return `PMC${explicit[1]}`;
  // OpenAlex / Semantic Scholar sometimes pass bare numeric PMCID like "8371605"
  if (/^\d{5,10}$/.test(trimmed)) return `PMC${trimmed}`;
  return null;
}

function parseGitHubBlobUrl(urlStr: string): SourceIdentifiers['githubBlob'] | undefined {
  const m = urlStr.match(
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/blob\/([^/?#]+)\/([^?#]+)/i,
  );
  if (!m) return undefined;
  const [, owner, repo, branch, filePath] = m;
  return {
    owner,
    repo,
    branch,
    filePath,
    rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`,
  };
}

function parseGitHubRepoSlug(urlOrSlug: string): string | undefined {
  const trimmed = urlOrSlug.trim();
  const urlMatch = trimmed.match(
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:\/(?:tree\/[^?#]+|releases.*)?)?(?:[?#].*)?$/i,
  );
  if (urlMatch) return urlMatch[1];
  const bareMatch = trimmed.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/);
  if (bareMatch && !bareMatch[1].includes('..') && !bareMatch[1].startsWith('10.')) {
    return bareMatch[1];
  }
  return undefined;
}

function extractPreprintBase(urlOrDoi: string, hintText = ''): {
  server: 'biorxiv' | 'medrxiv';
  baseUrl: string;
  doi?: string;
} | null {
  const urlMatch = urlOrDoi.match(/^https?:\/\/(?:www\.)?(bio|med)rxiv\.org\/content\/([^?#]+)/i);
  if (urlMatch) {
    const server = urlMatch[1].toLowerCase() === 'bio' ? 'biorxiv' : 'medrxiv';
    const rawPath = urlMatch[2]
      .replace(/\/+$/, '')
      .replace(/(?:\.full\.pdf|\.full|\.abstract|\.pdf)$/i, '');
    if (rawPath) {
      const doiMatch = rawPath.match(/(10\.1101\/[^\s/]+?)(?:v\d+)?$/i);
      return {
        server,
        baseUrl: `https://www.${server}.org/content/${rawPath}`,
        doi: doiMatch ? doiMatch[1] : undefined,
      };
    }
  }
  const doi = normalizeDoi(urlOrDoi);
  if (doi && /^10\.1101\//i.test(doi)) {
    const hint = hintText.toLowerCase();
    const server: 'biorxiv' | 'medrxiv' = hint.includes('biorxiv') ? 'biorxiv' : 'medrxiv';
    return {
      server,
      baseUrl: `https://www.${server}.org/content/${doi}v1`,
      doi,
    };
  }
  return null;
}

function safeHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  if (/^http:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'https://');
  return null;
}

function pushUnique(arr: string[], url: string | null | undefined): void {
  const clean = safeHttpsUrl(url);
  if (clean && !arr.includes(clean)) {
    arr.push(clean);
  }
}

function classifyAndBuildProfile(params: {
  urls: string[];
  ids: SourceIdentifiers;
  hintText: string;
  isRepoItem?: boolean;
  isOpenAccess?: boolean;
}): SourceProfile {
  const { urls, ids, hintText, isRepoItem = false, isOpenAccess = false } = params;
  const directPdfCandidates: string[] = [];
  const directXmlCandidates: string[] = [];
  const directTexCandidates: string[] = [];

  // Inspect all candidate URLs to extract additional identifiers and canonical PDF/XML/TeX endpoints
  let canonicalUrl: string | null = null;
  let host: string | null = null;

  for (const u of urls) {
    const clean = safeHttpsUrl(u);
    if (!clean) continue;
    if (!canonicalUrl) canonicalUrl = clean;

    let parsed: URL | null = null;
    try {
      parsed = new URL(clean);
      if (!host) host = parsed.hostname.toLowerCase();
    } catch {
      continue;
    }
    const h = parsed.hostname.toLowerCase();

    // arXiv / HF
    const ax = normalizeArxivId(clean);
    if (ax && !ids.arxivId) ids.arxivId = ax;

    // PMC / PubMed
    const pmc = normalizePmcid(clean);
    if (pmc && !ids.pmcid) ids.pmcid = pmc;
    const pmid = normalizePmid(clean);
    if (pmid && !ids.pmid) ids.pmid = pmid;

    // DOI from doi.org or query strings
    if (h === 'doi.org' || h === 'dx.doi.org') {
      const d = normalizeDoi(clean);
      if (d && !ids.doi) ids.doi = d;
    }

    // Direct PDF / TeX links (including query-driven PDF endpoints & publisher PDF routes)
    const lowerSearch = parsed.search.toLowerCase();
    const isPdfQuery =
      /(?:^|[?&])(?:format|type|output|name|view|download)=pdf(?:&|$)/i.test(lowerSearch) ||
      (/[?&]filename=[^&]+\.pdf(?:&|$)/i.test(lowerSearch));
    const isPdfPath =
      /\.pdf(?:[?#]|$)/i.test(parsed.pathname) ||
      /\/(?:pdf|pdfdirect|article-pdf|download-pdf|stamppdf)\b/i.test(parsed.pathname) ||
      /^\/(?:preprints\/[^/]+\/)?[a-z0-9]{5,10}\/download\/?$/i.test(parsed.pathname) && h.endsWith('osf.io') ||
      /\/sol3\/delivery\.cfm$/i.test(parsed.pathname) && h.endsWith('ssrn.com');
    if (isPdfPath || isPdfQuery) {
      if (!/arxiv\.org\/pdf\//i.test(clean)) {
        pushUnique(directPdfCandidates, clean);
      }
    }
    if (/\.(?:tar\.gz|tgz|tex)(?:[?#]|$)/i.test(parsed.pathname)) {
      pushUnique(directTexCandidates, clean);
    }

    // IACR Cryptology ePrint Archive
    const iacrMatch = clean.match(/^https:\/\/eprint\.iacr\.org\/(\d{4}\/\d+)(?:\.pdf)?\/?(?:[?#].*)?$/i);
    if (iacrMatch) {
      pushUnique(directPdfCandidates, `https://eprint.iacr.org/${iacrMatch[1]}.pdf`);
    }

    // HAL Open Archive (hal.science / archives-ouvertes.fr)
    const halMatch = clean.match(/^https:\/\/(?:[a-z0-9-]+\.)?(?:hal\.science|archives-ouvertes\.fr)\/((?:hal|tel|inria|cea|pasteur)-[0-9]+(?:v\d+)?)(?:\/document)?\/?$/i);
    if (halMatch) {
      pushUnique(directPdfCandidates, `https://hal.science/${halMatch[1]}/document`);
    }

    // MDPI open-access articles
    const mdpiMatch = clean.match(/^https:\/\/(?:www\.)?mdpi\.com\/(\d{4}-\d{3}[\dX]\/\d+\/\d+\/\d+)(?:\/pdf)?\/?(?:[?#].*)?$/i);
    if (mdpiMatch) {
      pushUnique(directPdfCandidates, `https://www.mdpi.com/${mdpiMatch[1]}/pdf`);
    }

    // Frontiers open-access articles
    const frontiersMatch = clean.match(/^https:\/\/(?:www\.)?frontiersin\.org\/(?:journals\/[^/]+\/)?articles\/(10\.3389\/[^/?#]+)(?:\/(?:full|pdf))?\/?/i);
    if (frontiersMatch) {
      if (!ids.doi) ids.doi = frontiersMatch[1];
      pushUnique(directPdfCandidates, `https://www.frontiersin.org/articles/${frontiersMatch[1]}/pdf`);
    }

    // OpenReview
    const orMatch = clean.match(/^https:\/\/openreview\.net\/(?:forum|pdf)\?id=([^&#]+)/i);
    if (orMatch) {
      ids.openReviewId = orMatch[1];
      pushUnique(directPdfCandidates, `https://openreview.net/pdf?id=${orMatch[1]}`);
    }

    // ACL Anthology
    const aclMatch = clean.match(/^https:\/\/aclanthology\.org\/([A-Za-z0-9._-]+?)(?:\.pdf)?\/?$/i);
    if (aclMatch) {
      ids.aclId = aclMatch[1];
      pushUnique(directPdfCandidates, `https://aclanthology.org/${aclMatch[1]}.pdf`);
    }

    // PMLR (ICML / AISTATS / COLT / CoRL)
    const pmlrMatch = clean.match(/^https:\/\/proceedings\.mlr\.press\/(v\d+)\/([^/.?#]+)\.html$/i);
    if (pmlrMatch) {
      pushUnique(
        directPdfCandidates,
        `https://proceedings.mlr.press/${pmlrMatch[1]}/${pmlrMatch[2]}/${pmlrMatch[2]}.pdf`,
      );
    }

    // JMLR (100% Gold Open Access ML journal: /papers/v25/23-1234.html -> /papers/volume25/23-1234/23-1234.pdf)
    const jmlrMatch = clean.match(/^https:\/\/(?:www\.)?jmlr\.org\/papers\/v(\d+)\/([^/.?#]+)\.html$/i);
    if (jmlrMatch) {
      pushUnique(
        directPdfCandidates,
        `https://www.jmlr.org/papers/volume${jmlrMatch[1]}/${jmlrMatch[2]}/${jmlrMatch[2]}.pdf`,
      );
    }

    // CVF Open Access (CVPR / ICCV / ECCV / WACV: /html/..._paper.html -> /papers/..._paper.pdf)
    const cvfMatch = clean.match(/^https:\/\/openaccess\.thecvf\.com\/(.+?)\/html\/([^/?#]+?)\.html(?:[?#]|$)/i);
    if (cvfMatch) {
      pushUnique(
        directPdfCandidates,
        `https://openaccess.thecvf.com/${cvfMatch[1]}/papers/${cvfMatch[2]}.pdf`,
      );
    }

    // eLife (100% Gold Open Access: derive 10.7554/eLife.<id> so PMC/OpenAlex JATS XML unlocks cleanly)
    const elifeMatch = clean.match(/^https:\/\/(?:www\.)?elifesciences\.org\/(?:articles|reviewed-preprints)\/(\d+)(?:v\d+)?/i);
    if (elifeMatch && !ids.doi) {
      ids.doi = `10.7554/eLife.${elifeMatch[1]}`;
    }

    // BMJ (derive .full.pdf candidate for open BMJ articles)
    const bmjMatch = clean.match(/^https:\/\/(?:www\.)?bmj\.com\/content\/([^?#]+?)(?:\.full(?:\.pdf)?)?(?:[?#]|$)/i);
    if (bmjMatch) {
      pushUnique(directPdfCandidates, `https://www.bmj.com/content/${bmjMatch[1]}.full.pdf`);
    }

    // Atypon / ACM / Science / NEJM / PNAS / AHA / ASCO / OUP / Wiley / Sage / Taylor&Francis DOI paths
    if (
      h.endsWith('dl.acm.org') ||
      h.endsWith('science.org') ||
      h.endsWith('nejm.org') ||
      h.endsWith('pnas.org') ||
      h.endsWith('ahajournals.org') ||
      h.endsWith('ascopubs.org') ||
      h.endsWith('wiley.com') ||
      h.endsWith('sagepub.com') ||
      h.endsWith('tandfonline.com')
    ) {
      const pathDoi = clean.match(/\/doi\/(?:(?:abs|full|epdf|pdf|pdfdirect)\/)?(10\.\d{4,9}\/[^?#]+)/i);
      if (pathDoi && !ids.doi) {
        ids.doi = decodeURIComponent(pathDoi[1]).replace(/\/+$/, '');
      }
    }

    // NeurIPS proceedings
    const neuripsMatch = clean.match(
      /^(https:\/\/proceedings\.neurips\.cc\/paper_files\/paper\/\d+\/)(?:hash\/([a-f0-9]+)-Abstract[^/.]*\.html)$/i,
    );
    if (neuripsMatch) {
      pushUnique(
        directPdfCandidates,
        `${neuripsMatch[1]}file/${neuripsMatch[2]}-Paper-Conference.pdf`,
      );
      pushUnique(directPdfCandidates, `${neuripsMatch[1]}file/${neuripsMatch[2]}-Paper.pdf`);
    }

    // PLOS (100% Open Access JATS XML!)
    if (h.endsWith('plos.org')) {
      const plosDoi = normalizeDoi(parsed.searchParams.get('id')) ?? normalizeDoi(clean);
      if (plosDoi) {
        if (!ids.doi) ids.doi = plosDoi;
        const journalSeg = parsed.pathname.split('/').filter(Boolean)[0] || 'plosone';
        pushUnique(
          directXmlCandidates,
          `https://journals.plos.org/${journalSeg}/article/file?id=${encodeURIComponent(plosDoi)}&type=manuscript`,
        );
        pushUnique(
          directPdfCandidates,
          `https://journals.plos.org/${journalSeg}/article/file?id=${encodeURIComponent(plosDoi)}&type=printable`,
        );
      }
    }

    // Nature / Springer DOI extraction (e.g. nature.com/articles/s41586-021-03819-2 -> 10.1038/s41586-021-03819-2)
    const natureMatch = clean.match(/^https:\/\/(?:www\.)?nature\.com\/articles\/([a-z0-9-]+?)(?:\.pdf)?(?:[?#]|$)/i);
    if (natureMatch) {
      if (!ids.doi) ids.doi = `10.1038/${natureMatch[1]}`;
      pushUnique(directPdfCandidates, `https://www.nature.com/articles/${natureMatch[1]}.pdf`);
    }
    const springerMatch = clean.match(/^https:\/\/link\.springer\.com\/(?:article|chapter)\/(10\.\d{4,9}\/[^?#]+?)(?:\/)?(?:[?#]|$)/i);
    if (springerMatch) {
      const spDoi = decodeURIComponent(springerMatch[1]);
      if (!ids.doi) ids.doi = spDoi;
      pushUnique(directPdfCandidates, `https://link.springer.com/content/pdf/${spDoi}.pdf`);
    }
    // BioMed Central (BMC Medicine, Genome Biology — 100% Gold OA Springer Nature platform)
    const bmcMatch = clean.match(/^https:\/\/([a-z0-9-]+\.biomedcentral\.com)\/articles\/(10\.\d{4,9}\/[^?#]+?)(?:\/)?(?:[?#]|$)/i);
    if (bmcMatch) {
      const bmcDoi = decodeURIComponent(bmcMatch[2]);
      if (!ids.doi) ids.doi = bmcDoi;
      pushUnique(directPdfCandidates, `https://${bmcMatch[1]}/counter/pdf/${bmcDoi}.pdf`);
    }

    // bioRxiv / medRxiv
    const preprint = extractPreprintBase(clean, hintText);
    if (preprint && !ids.preprintBaseUrl) {
      ids.preprintServer = preprint.server;
      ids.preprintBaseUrl = preprint.baseUrl;
      if (preprint.doi && !ids.doi) ids.doi = preprint.doi;
      pushUnique(directPdfCandidates, `${preprint.baseUrl}.full.pdf`);
    }

    // GitHub blob vs repo
    if (h === 'github.com') {
      const blob = parseGitHubBlobUrl(clean);
      if (blob && !ids.githubBlob) {
        ids.githubBlob = blob;
      } else if (!ids.githubRepo) {
        const slug = parseGitHubRepoSlug(clean);
        if (slug) ids.githubRepo = slug;
      }
    }

    // Hacker News item
    const hnMatch = clean.match(/^https:\/\/news\.ycombinator\.com\/item\?id=(\d+)/i);
    if (hnMatch && !ids.hnItemId) {
      ids.hnItemId = hnMatch[1];
    }
  }

  // Also derive arXiv ID from arXiv DOI (10.48550/arXiv.xxxx.xxxxx) if not yet found
  if (!ids.arxivId && ids.doi) {
    const axFromDoi = normalizeArxivId(ids.doi);
    if (axFromDoi) ids.arxivId = axFromDoi;
  }

  // Also derive bioRxiv/medRxiv base URL from 10.1101/ DOI
  if (!ids.preprintBaseUrl && ids.doi && /^10\.1101\//i.test(ids.doi)) {
    const preprint = extractPreprintBase(ids.doi, hintText);
    if (preprint) {
      ids.preprintServer = preprint.server;
      ids.preprintBaseUrl = preprint.baseUrl;
      pushUnique(directPdfCandidates, `${preprint.baseUrl}.full.pdf`);
    }
  }

  // Determine canonical SourceKind
  let kind: SourceKind = 'unknown';
  if (ids.githubBlob) kind = 'github_blob';
  else if (isRepoItem || (ids.githubRepo && !ids.arxivId && !ids.doi && !ids.pmid && !ids.pmcid)) {
    kind = 'github_repo';
  } else if (ids.pmcid && !ids.arxivId) kind = 'pmc';
  else if (ids.arxivId) {
    kind = host === 'huggingface.co' ? 'huggingface' : 'arxiv';
  } else if (ids.preprintBaseUrl) kind = 'biorxiv_medrxiv';
  else if (directXmlCandidates.length > 0 && host?.endsWith('plos.org')) kind = 'plos';
  else if (host?.includes('elifesciences.org')) kind = 'elife';
  else if (ids.openReviewId) kind = 'openreview';
  else if (ids.aclId) kind = 'acl_anthology';
  else if (host === 'proceedings.mlr.press') kind = 'pmlr';
  else if (host === 'proceedings.neurips.cc') kind = 'neurips';
  else if (host?.includes('nature.com') || host?.includes('springer.com') || host?.endsWith('biomedcentral.com')) kind = 'nature_springer';
  else if (ids.pmid || host?.includes('pubmed.ncbi.nlm.nih.gov')) kind = 'pubmed';
  else if (ids.hnItemId) kind = 'hacker_news';
  else if (directTexCandidates.length > 0) kind = 'direct_tex';
  else if (directPdfCandidates.length > 0 && canonicalUrl && /\.pdf(?:[?#]|$)/i.test(canonicalUrl)) {
    kind = 'direct_pdf';
  } else if (ids.doi) kind = 'doi';
  else if (canonicalUrl) kind = 'web_article';

  const knownOaPublisher = new Set<SourceKind>([
    'arxiv',
    'huggingface',
    'pmc',
    'biorxiv_medrxiv',
    'openreview',
    'acl_anthology',
    'pmlr',
    'neurips',
    'plos',
    'elife',
    'github_repo',
    'github_blob',
    'direct_pdf',
    'direct_tex',
  ]).has(kind);

  const requiresOaDiscovery = Boolean(
    !ids.arxivId &&
      !ids.pmcid &&
      kind !== 'github_repo' &&
      kind !== 'github_blob' &&
      kind !== 'direct_pdf' &&
      kind !== 'direct_tex' &&
      kind !== 'hacker_news',
  );

  // Build ordered, deduplicated execution strategy plan
  const plannedStrategies: IngestionStrategyId[] = [];
  const addPlan = (s: IngestionStrategyId) => {
    if (!plannedStrategies.includes(s)) plannedStrategies.push(s);
  };

  if (kind === 'github_blob') {
    addPlan('github_raw_blob');
  }
  if (kind === 'github_repo') {
    addPlan('github_readme');
  }
  if (kind === 'hacker_news') {
    addPlan('hn_item_bridge');
  }
  if (ids.pmcid) {
    addPlan('pmc_jats_xml');
  }
  if (directXmlCandidates.length > 0) {
    addPlan('plos_jats_xml');
  }
  if (ids.arxivId) {
    addPlan('hf_markdown');
    addPlan('arxiv_html');
    addPlan('ar5iv_html');
    addPlan('arxiv_tex');
    addPlan('arxiv_pdf');
  }
  if (ids.preprintBaseUrl) {
    addPlan('preprint_html');
    addPlan('preprint_pdf');
  }
  if (directTexCandidates.length > 0) {
    addPlan('direct_tex');
  }
  if (directPdfCandidates.length > 0 && kind !== 'openreview') {
    addPlan('direct_pdf');
  }

  // Academic abstract-only / closed / Cloudflare-heavy / SPA publisher hosts:
  // Run legal OA mirror discovery (PMC JATS / OpenAlex / arXiv) BEFORE colliding with WAF/paywalls!
  const isCloudflareOrSpaPublisherHost = Boolean(
    host &&
      (host.endsWith('ieeexplore.ieee.org') ||
        host.endsWith('dl.acm.org') ||
        host.endsWith('sciencedirect.com') ||
        host.endsWith('cell.com') ||
        host.endsWith('thelancet.com') ||
        host.endsWith('science.org') ||
        host.endsWith('nejm.org') ||
        host.endsWith('jamanetwork.com') ||
        host.endsWith('academic.oup.com') ||
        host.endsWith('pnas.org') ||
        host.endsWith('ahajournals.org') ||
        host.endsWith('ascopubs.org')),
  );
  const isBmcOaHost = Boolean(host && host.endsWith('biomedcentral.com'));

  const preferDiscoveryBeforeHtml =
    kind === 'pubmed' ||
    kind === 'doi' ||
    kind === 'elife' ||
    kind === 'openreview' ||
    isCloudflareOrSpaPublisherHost ||
    (kind === 'nature_springer' && !isOpenAccess && !isBmcOaHost);

  if (preferDiscoveryBeforeHtml && requiresOaDiscovery) {
    addPlan('oa_mirror_discovery');
  }

  if (
    canonicalUrl &&
    kind !== 'github_repo' &&
    kind !== 'github_blob' &&
    kind !== 'direct_pdf' &&
    kind !== 'direct_tex' &&
    kind !== 'pubmed' &&
    kind !== 'openreview'
  ) {
    addPlan('html_metadata_probe');
    addPlan('web_article_html');
  }

  if (kind === 'openreview' && directPdfCandidates.length > 0) {
    addPlan('direct_pdf');
  }

  if (!preferDiscoveryBeforeHtml && requiresOaDiscovery) {
    addPlan('oa_mirror_discovery');
  }

  addPlan('structured_abstract_fallback');

  return {
    kind,
    kindLabel: SOURCE_KIND_LABELS[kind],
    canonicalUrl,
    host,
    identifiers: ids,
    knownOaPublisher,
    requiresOaDiscovery,
    directPdfCandidates,
    directXmlCandidates,
    directTexCandidates,
    plannedStrategies,
  };
}

/**
 * Analyzes an existing PaperItem across its ID, links, identifiers, journal, and discipline
 * to produce a deterministic SourceProfile + ordered ingestion strategy plan.
 */
export function analyzePaperSource(paper: PaperItem): SourceProfile {
  const ids: SourceIdentifiers = {};
  const arxivId =
    normalizeArxivId(paper.id) ??
    normalizeArxivId(paper.links.arxiv_url) ??
    normalizeArxivId(paper.links.hf_url) ??
    normalizeArxivId(paper.links.pdf_url) ??
    normalizeArxivId(paper.links.primary_url) ??
    normalizeArxivId(paper.identifiers?.doi);
  if (arxivId) ids.arxivId = arxivId;

  const doi =
    normalizeDoi(paper.identifiers?.doi) ??
    normalizeDoi(paper.links.primary_url) ??
    (paper.id.startsWith('doi-') ? normalizeDoi(paper.id.slice(4)) : null);
  if (doi) ids.doi = doi;

  const pmid =
    normalizePmid(paper.identifiers?.pmid) ??
    (paper.id.startsWith('pmid-') ? normalizePmid(paper.id.slice(5)) : null) ??
    normalizePmid(paper.links.primary_url);
  if (pmid) ids.pmid = pmid;

  const pmcid =
    normalizePmcid(paper.identifiers?.pmcid) ??
    (paper.id.startsWith('pmc-') ? normalizePmcid(paper.id) : null) ??
    normalizePmcid(paper.links.primary_url) ??
    normalizePmcid(paper.links.pdf_url);
  if (pmcid) ids.pmcid = pmcid;

  const repoFullName =
    paper.repo_card?.full_name ??
    (paper.item_type === 'repo' || /^gh-/i.test(paper.id)
      ? parseGitHubRepoSlug(paper.links.github_repo ?? '')
      : undefined);
  if (repoFullName) ids.githubRepo = repoFullName;

  const urls = [
    paper.links.primary_url,
    paper.links.project_page,
    paper.links.pdf_url,
    paper.links.arxiv_url,
    paper.links.hf_url,
    paper.links.github_repo,
    paper.links.discussion_url,
  ].filter((u): u is string => typeof u === 'string' && u.trim().length > 0);

  const hintText = [paper.id, paper.journal ?? '', paper.source_label ?? '', paper.discipline ?? ''].join(' ');

  return classifyAndBuildProfile({
    urls,
    ids,
    hintText,
    isRepoItem: paper.item_type === 'repo' || /^gh-/i.test(paper.id),
    isOpenAccess: Boolean(paper.open_access),
  });
}

/**
 * Analyzes any user-pasted URL or identifier (arXiv ID, DOI, PMID, PMCID, GitHub repo,
 * PDF link, journal/blog URL) into a normalized SourceProfile + strategy plan.
 */
export function analyzeRawSourceInput(rawInput: string): SourceProfile {
  const trimmed = rawInput.trim();
  const ids: SourceIdentifiers = {};
  const urls: string[] = [];

  if (/^https?:\/\//i.test(trimmed)) {
    urls.push(trimmed);
  } else {
    const ax = normalizeArxivId(trimmed);
    if (ax) {
      ids.arxivId = ax;
      urls.push(`https://arxiv.org/abs/${ax}`);
    } else {
      const pmc = normalizePmcid(trimmed);
      if (pmc && /^pmc\d/i.test(trimmed)) {
        ids.pmcid = pmc;
        urls.push(`https://pmc.ncbi.nlm.nih.gov/articles/${pmc}/`);
      } else if (/^pmid[:\-\s]*\d{5,10}$/i.test(trimmed)) {
        const pmid = normalizePmid(trimmed);
        if (pmid) {
          ids.pmid = pmid;
          urls.push(`https://pubmed.ncbi.nlm.nih.gov/${pmid}/`);
        }
      } else {
        const doi = normalizeDoi(trimmed);
        if (doi) {
          ids.doi = doi;
          urls.push(`https://doi.org/${doi}`);
        } else {
          const slug = parseGitHubRepoSlug(trimmed);
          if (slug) {
            ids.githubRepo = slug;
            urls.push(`https://github.com/${slug}`);
          } else if (/^[a-z0-9.-]+\.[a-z]{2,}\//i.test(trimmed)) {
            urls.push(`https://${trimmed}`);
          }
        }
      }
    }
  }

  // Catch bare 4-digit.4/5-digit arXiv ID inside pasted text
  if (!ids.arxivId && urls.length === 0) {
    const embedded = trimmed.match(ARXIV_ID_CORE);
    if (embedded) {
      ids.arxivId = embedded[1];
      urls.push(`https://arxiv.org/abs/${embedded[1]}`);
    }
  }

  return classifyAndBuildProfile({
    urls,
    ids,
    hintText: trimmed,
    isRepoItem: Boolean(ids.githubRepo && urls.every((u) => /github\.com/i.test(u) && !/\/blob\//i.test(u))),
  });
}
