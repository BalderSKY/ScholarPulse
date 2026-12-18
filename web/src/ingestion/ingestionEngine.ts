import type { ContentSource, DisciplineId, PaperItem } from '../types/paper';
import {
  cleanArxivHtmlToMarkdown,
  extractReadableWebArticleMarkdown,
  getLocalTodayIsoDate,
} from '../lib/hfLiveClient';
import {
  fetchBinaryViaProxy,
  proxiedAcademicUrl,
  proxiedFeedUrl,
} from '../lib/nativeBridge';
import { extractPdfWithDiagnostics } from '../lib/pdfToMarkdown';
import {
  convertLatexSourceToMarkdown,
  extractMainTexFromArchive,
  hasPdfMagic,
} from '../lib/texToMarkdown';
import { decodeHtmlEntities, normalizeRichMediaMarkdown } from '../lib/mediaMarkdown';
import {
  convertJatsXmlToMarkdown,
  createDefaultFeedHttpAdapter,
  fetchEuropePmcFullTextMarkdown,
  fetchGitHubRepoReadme,
  type FeedHttpAdapter,
} from '../studio/index';
import {
  STRATEGY_LABELS,
  type ImportedSourceResult,
  type IngestionOutcome,
  type IngestionStrategyId,
  type IngestionTransport,
  type OaDiscoveryResult,
  type SourceIdentifiers,
  type SourceProfile,
  type StrategyAttempt,
  type TextFetchResult,
} from './contracts';
import { discoverLegalOaMirrors, probeHtmlDocument } from './oaDiscovery';
import {
  getFullTextAggregatorConfig,
  isAggregatorActive,
  type FullTextAggregatorConfig,
  type FullTextAggregatorId,
} from './aggregatorConfig';
import {
  analyzePaperSource,
  analyzeRawSourceInput,
  normalizeArxivId,
} from './sourceAnalyzer';

const MAX_STORED_REPORTS = 120;
const recentIngestionReports = new Map<string, IngestionOutcome>();

export function recordIngestionReport(paperId: string, outcome: IngestionOutcome): void {
  if (recentIngestionReports.has(paperId)) {
    recentIngestionReports.delete(paperId);
  }
  recentIngestionReports.set(paperId, outcome);
  if (recentIngestionReports.size > MAX_STORED_REPORTS) {
    const oldest = recentIngestionReports.keys().next().value;
    if (oldest) recentIngestionReports.delete(oldest);
  }
}

export function getLastIngestionReport(paperId: string): IngestionOutcome | null {
  return recentIngestionReports.get(paperId) ?? null;
}

export function clearIngestionReports(): void {
  recentIngestionReports.clear();
}

function hasSufficientPdfBody(
  markdown: string,
  titleHint: string | undefined,
  allowShort: boolean,
): boolean {
  let body = markdown.trim();
  if (titleHint && body.startsWith(`# ${titleHint}`)) {
    body = body.slice(`# ${titleHint}`.length).trim();
  }
  const compact = body.replace(/\s+/g, '');
  if (allowShort) return compact.length >= 12;
  const cjkCount = (compact.match(/[\u2e80-\u9fff\uf900-\ufaff]/g) ?? []).length;
  return compact.length >= 80 || cjkCount >= 24;
}

function decodeTextBytesWithCjkFallback(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  // If UTF-8 produced replacement characters, try GB18030 (common for local Chinese .txt/.md files).
  if (utf8.includes('\uFFFD')) {
    try {
      const gb = new TextDecoder('gb18030').decode(bytes);
      const utf8Bad = (utf8.match(/\uFFFD/g) ?? []).length;
      const gbBad = (gb.match(/\uFFFD/g) ?? []).length;
      if (gbBad < utf8Bad) return gb;
    } catch {
      // runtime lacks gb18030; keep utf-8
    }
  }
  return utf8;
}

function looksLikeSpaOrHtmlShell(text: string): boolean {
  const head = text.trimStart().slice(0, 600);
  if (!head) return true;
  if (/^(?:<!doctype\s+html|<html\b)/i.test(head)) return true;
  if (/<div\s+id=["']root["']\s*>/i.test(text.slice(0, 2500))) return true;
  if (/<meta\s+name=["']viewport["']/i.test(text.slice(0, 1500))) return true;
  return false;
}

function resolveProxyUrl(targetUrl: string): string {
  const academic = proxiedAcademicUrl(targetUrl);
  return academic !== targetUrl ? academic : proxiedFeedUrl(targetUrl);
}

/**
 * Default browser / Android WebView transport routing allowlisted academic hosts via `/_proxy`
 * and arbitrary public HTTPS sources via SSRF-hardened `/_feed_proxy`.
 */
export function createDefaultIngestionTransport(fetchImpl: typeof fetch = fetch): IngestionTransport {
  return {
    async getText(url, opts): Promise<TextFetchResult> {
      const timeoutMs = opts?.timeoutMs ?? 12_000;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onAbort = () => controller.abort();
      opts?.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const res = await fetchImpl(resolveProxyUrl(url), { signal: controller.signal });
        const contentType = res.headers.get('content-type') ?? '';
        const body = await res.text();
        return {
          ok: res.ok,
          status: res.status,
          contentType,
          body,
          error: res.ok ? undefined : `HTTP ${res.status}`,
        };
      } catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError';
        return {
          ok: false,
          status: 0,
          contentType: '',
          body: '',
          error: isAbort
            ? opts?.signal?.aborted
              ? '已取消'
              : `超时 (${Math.round(timeoutMs / 1000)}s)`
            : err instanceof Error
              ? err.message
              : '网络异常',
        };
      } finally {
        clearTimeout(timer);
        opts?.signal?.removeEventListener('abort', onAbort);
      }
    },

    async getBinary(url, opts): Promise<Uint8Array | null> {
      return fetchBinaryViaProxy(url, {
        signal: opts?.signal,
        timeoutMs: opts?.timeoutMs ?? 20_000,
        fetchImpl,
      });
    },

    extractHtmlMarkdown(html, baseUrl, mode = 'article'): string {
      if (mode === 'arxiv') {
        const ax = normalizeArxivId(baseUrl) ?? 'arxiv';
        return cleanArxivHtmlToMarkdown(html, ax);
      }
      return extractReadableWebArticleMarkdown(html, baseUrl);
    },
  };
}

function transportToFeedAdapter(transport: IngestionTransport): FeedHttpAdapter {
  return {
    kind: 'browser_direct',
    async getText(url, options) {
      const res = await transport.getText(url, {
        signal: options?.signal,
        timeoutMs: options?.timeoutMs,
      });
      if (!res.ok) {
        return {
          ok: false,
          code: /timeout|aborted/i.test(res.error ?? '') ? 'TIMEOUT' : 'NETWORK',
          message: res.error ?? `HTTP ${res.status}`,
        };
      }
      return {
        ok: true,
        value: {
          status: res.status,
          contentType: res.contentType,
          body: res.body,
        },
      };
    },
  };
}

const STANDARD_SECTION_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+)*\.?\s+))?(Abstract|Introduction|Background|Related\s+Work|Methods?|Materials?\s+and\s+Methods?|Methodology|Experimental\s+Setup|Experiments?|Results?|Results?\s+and\s+Discussion|Discussion|Limitations?|Conclusions?|Concluding\s+Remarks|Acknowledgments?|Acknowledgements?|Funding|References|Bibliography|Appendix(?:\s+[A-Z0-9]+)?)$/i;

/**
 * Converts plain extracted academic full text (e.g. CORE API v3 fullText) into clean App-native
 * Markdown with real `##` / `###` section headings so the native TOC drawer populates automatically.
 */
export function formatStructuredTextToNativeMarkdown(
  title: string,
  rawFullText: string,
): string {
  const normalized = rawFullText
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .trim();
  const blocks = normalized
    .split(/\n{2,}/)
    .map((b) => b.replace(/[ \t]+/g, ' ').trim())
    .filter((b) => b.length > 0);

  const out: string[] = [`# ${title}`];
  for (const block of blocks) {
    const singleLine = !block.includes('\n');
    if (singleLine && block.length <= 72 && STANDARD_SECTION_HEADING_RE.test(block)) {
      const hasSubLevel = /^\d+\.\d+/.test(block);
      out.push(`${hasSubLevel ? '###' : '##'} ${block}`);
    } else {
      out.push(block);
    }
  }
  return out.join('\n\n');
}

const STRUCTURED_ABSTRACT_SECTION_RE =
  /\b(Background|Objective|Objectives|Purpose|Aim|Aims|Methods|Methodology|Patients\s+and\s+Methods|Materials\s+and\s+Methods|Results|Findings|Discussion|Conclusion|Conclusions|Interpretation|Significance|Funding)\s*:\s*/gi;

function formatAbstractWithNativeSubheadings(abstractText: string): string {
  const trimmed = abstractText.trim();
  const matches = Array.from(trimmed.matchAll(STRUCTURED_ABSTRACT_SECTION_RE));
  if (matches.length < 2) {
    return trimmed;
  }
  const sections: string[] = [];
  const lead = trimmed.slice(0, matches[0].index ?? 0).trim();
  if (lead) sections.push(lead);
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const label = m[1].trim();
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? trimmed.length) : trimmed.length;
    const body = trimmed.slice(start, end).trim();
    if (body) {
      sections.push(`### ${label}\n\n${body}`);
    }
  }
  return sections.join('\n\n');
}

function buildEnrichedFallbackMarkdown(params: {
  paper: PaperItem;
  extraAbstract?: string;
  oaMeta?: OaDiscoveryResult | null;
  paywallDetected: boolean;
  antiBotBlocked: boolean;
  summaryReason: string;
}): string {
  const { paper, extraAbstract, oaMeta, paywallDetected, antiBotBlocked, summaryReason } = params;
  const parts: string[] = [`# ${paper.title_en}`];

  const primaryAbstract =
    extraAbstract && extraAbstract.trim().length > (paper.hf_ai_summary?.trim().length ?? 0)
      ? extraAbstract.trim()
      : paper.hf_ai_summary?.trim();

  if (primaryAbstract) {
    parts.push('## Abstract · 完整摘要', formatAbstractWithNativeSubheadings(primaryAbstract));
  } else if (paper.study_card.pain_point || paper.study_card.key_results) {
    const lines = [paper.study_card.pain_point, paper.study_card.key_results].filter(
      (s, i, arr) => Boolean(s?.trim()) && arr.indexOf(s) === i,
    );
    if (lines.length > 0) parts.push('## Abstract · 核心摘要', lines.join('\n\n'));
  }

  // Structured bibliographic & institutional metadata aggregated from Europe PMC / OpenAlex / S2
  const metaBullets: string[] = [];
  const journalName = oaMeta?.journal || paper.journal;
  if (journalName) metaBullets.push(`- **期刊 / 来源**：${journalName}`);
  if (oaMeta?.pubDate || paper.date) metaBullets.push(`- **发表时间**：${oaMeta?.pubDate || paper.date}`);
  const doi = oaMeta?.doi || paper.identifiers?.doi;
  const pmid = oaMeta?.pmid || paper.identifiers?.pmid;
  const pmcid = oaMeta?.pmcid || paper.identifiers?.pmcid;
  const idChips = [
    doi ? `DOI: \`${doi}\`` : '',
    pmid ? `PMID: \`${pmid}\`` : '',
    pmcid ? `PMCID: \`${pmcid}\`` : '',
  ].filter(Boolean);
  if (idChips.length > 0) metaBullets.push(`- **学术编号**：${idChips.join(' · ')}`);
  if (oaMeta?.oaStatus) {
    metaBullets.push(
      `- **开放获取状态**：${oaMeta.isOa ? `开放获取 (${oaMeta.oaStatus})` : oaMeta.oaStatus}`,
    );
  }
  if (typeof oaMeta?.citedByCount === 'number' && oaMeta.citedByCount > 0) {
    metaBullets.push(`- **被引次数**：${oaMeta.citedByCount}`);
  }
  if (oaMeta?.affiliations && oaMeta.affiliations.length > 0) {
    metaBullets.push(`- **作者机构**：${oaMeta.affiliations.join('；')}`);
  }
  if (metaBullets.length > 0) {
    parts.push('## Study Metadata · 文献脉络与机构', metaBullets.join('\n'));
  }

  // Aggregated keywords, MeSH terms & funding grants
  const topicBullets: string[] = [];
  const meshList =
    oaMeta?.meshTerms && oaMeta.meshTerms.length > 0 ? oaMeta.meshTerms : paper.mesh_terms ?? [];
  if (meshList.length > 0) {
    topicBullets.push(`- **MeSH 医学主题词**：${meshList.join('、')}`);
  }
  if (oaMeta?.keywords && oaMeta.keywords.length > 0) {
    topicBullets.push(`- **关键词**：${oaMeta.keywords.join('、')}`);
  }
  if (oaMeta?.grants && oaMeta.grants.length > 0) {
    topicBullets.push(`- **基金资助**：${oaMeta.grants.join('；')}`);
  }
  if (topicBullets.length > 0) {
    parts.push('## Topics & Funding · 主题词与资助', topicBullets.join('\n'));
  }

  const linkUrl =
    oaMeta?.oaPdfUrls[0] ||
    oaMeta?.oaLandingUrls[0] ||
    paper.links.primary_url ||
    paper.links.project_page ||
    paper.links.arxiv_url ||
    paper.links.hf_url ||
    paper.links.github_repo;

  const reasonPrefix = paywallDetected
    ? '原出版商存在订阅墙限制，暂未获取到直连开放 PDF/XML'
    : antiBotBlocked
      ? '原出版商开启人机校验，暂无法后台直拉全文'
      : summaryReason || '当前源暂仅公开摘要与结构化题录';

  if (linkUrl) {
    parts.push(
      `## Full-Text Access · 正文导入提示\n\n> ${reasonPrefix}。可点击上方「内置提取原文」在 App 内载入页面后一键「提取正文与目录」覆盖本页并保持 App 原生双语排版，或查看原站：[查看原文](${linkUrl})`,
    );
  } else {
    parts.push(`## Full-Text Access · 正文导入提示\n\n> ${reasonPrefix}。`);
  }
  return parts.join('\n\n');
}

export interface IngestPaperOptions {
  transport?: IngestionTransport;
  signal?: AbortSignal;
  /** Optional extra URL supplied by the user (e.g. an alternate PDF/arXiv/mirror link). */
  alternateUrl?: string;
  /** Override skip-title-search in tests when desired. */
  allowArxivTitleSearch?: boolean;
  /** Optional full-text aggregator configuration override (defaults to persisted user config). */
  aggregatorConfig?: FullTextAggregatorConfig;
  /** Optional specific aggregator to prioritize for in-app full-text extraction. */
  preferredProvider?: FullTextAggregatorId;
}

/**
 * Deep source-analyzing full-text ingestion orchestrator.
 * Automatically classifies the source, runs tailored extraction strategies, probes HTML metadata &
 * JSON-LD, discovers legal Open-Access mirrors (OpenAlex / Semantic Scholar / NCBI PMC / arXiv),
 * and converts XML/TeX/PDF/HTML to clean Markdown with full attempt diagnostics.
 */
export async function ingestPaperFullText(
  paper: PaperItem,
  options?: IngestPaperOptions,
): Promise<IngestionOutcome> {
  const transport = options?.transport ?? createDefaultIngestionTransport();
  const signal = options?.signal;
  const aggregatorConfig = options?.aggregatorConfig ?? getFullTextAggregatorConfig();
  const preferredProvider = options?.preferredProvider;
  const feedAdapter = options?.transport
    ? transportToFeedAdapter(transport)
    : createDefaultFeedHttpAdapter();

  let initialPaper: PaperItem = paper;
  if (options?.alternateUrl?.trim()) {
    const altProfile = analyzeRawSourceInput(options.alternateUrl);
    const resolvedAltUrl = altProfile.canonicalUrl || options.alternateUrl.trim();
    initialPaper = {
      ...paper,
      identifiers: {
        ...(paper.identifiers ?? {}),
        ...(altProfile.identifiers.pmcid ? { pmcid: altProfile.identifiers.pmcid } : {}),
        ...(altProfile.identifiers.pmid ? { pmid: altProfile.identifiers.pmid } : {}),
        ...(altProfile.identifiers.doi ? { doi: altProfile.identifiers.doi } : {}),
      },
      links: {
        ...paper.links,
        primary_url: resolvedAltUrl,
        ...(altProfile.identifiers.arxivId
          ? { arxiv_url: `https://arxiv.org/abs/${altProfile.identifiers.arxivId}` }
          : {}),
        ...(altProfile.directPdfCandidates[0]
          ? { pdf_url: altProfile.directPdfCandidates[0] }
          : /\.pdf(?:[?#]|$)/i.test(resolvedAltUrl)
            ? { pdf_url: resolvedAltUrl }
            : {}),
      },
    };
  }

  const profile: SourceProfile = analyzePaperSource(initialPaper);
  const attempts: StrategyAttempt[] = [];
  const discoveredIds: Partial<SourceIdentifiers> = {};
  let discoveredPdfUrl: string | null = null;
  let paywallDetected = false;
  let antiBotBlocked = false;
  let enrichedAbstract: string | undefined;
  let lastOaMeta: OaDiscoveryResult | null = null;

  const triedPdfUrls = new Set<string>();
  const triedHtmlUrls = new Set<string>();
  let triedArxivPipeline = false;
  let triedPmcXml = false;
  let europePmcTimedOut = false;

  const pushAttempt = (attempt: StrategyAttempt) => {
    attempts.push(attempt);
  };

  const makeSuccess = (
    winningStrategy: IngestionStrategyId,
    contentSource: ContentSource,
    markdown: string,
    summaryReason: string,
  ): IngestionOutcome => {
    const outcome: IngestionOutcome = {
      upgraded: true,
      markdown,
      contentSource,
      profile,
      winningStrategy,
      winningLabel: STRATEGY_LABELS[winningStrategy],
      discoveredIds,
      discoveredPdfUrl,
      paywallDetected,
      antiBotBlocked,
      summaryReason,
      attempts,
      completedAt: Date.now(),
    };
    recordIngestionReport(paper.id, outcome);
    return outcome;
  };

  // Helper: convert a single PDF URL via binary proxy + pure TS PDF engine
  const tryPdfUrl = async (
    pdfUrl: string,
    strategy: IngestionStrategyId,
  ): Promise<IngestionOutcome | null> => {
    if (signal?.aborted || triedPdfUrls.has(pdfUrl)) return null;
    if (europePmcTimedOut && /europepmc\.org/i.test(pdfUrl)) {
      pushAttempt({
        strategy,
        label: STRATEGY_LABELS[strategy],
        targetUrl: pdfUrl,
        status: 'skipped',
        durationMs: 0,
        reason: 'Europe PMC 上游已超时，跳过同源 PDF 渲染',
      });
      return null;
    }
    triedPdfUrls.add(pdfUrl);
    const t0 = Date.now();
    try {
      const bytes = await transport.getBinary(pdfUrl, { signal, timeoutMs: 22_000 });
      if (!bytes || bytes.byteLength < 512) {
        pushAttempt({
          strategy,
          label: STRATEGY_LABELS[strategy],
          targetUrl: pdfUrl,
          status: 'failed',
          durationMs: Date.now() - t0,
          reason: '未能拉取到 PDF 二进制（可能受 403/超时/跨域限制）',
        });
        return null;
      }
      if (!hasPdfMagic(bytes)) {
        pushAttempt({
          strategy,
          label: STRATEGY_LABELS[strategy],
          targetUrl: pdfUrl,
          status: 'failed',
          durationMs: Date.now() - t0,
          reason: '返回内容不是有效 PDF（可能为登录/验证 HTML 页）',
        });
        return null;
      }
      const pdfTitleHint =
        paper.title_en && !/^https?:\/\//i.test(paper.title_en.trim()) ? paper.title_en : undefined;
      const pdfRes = await extractPdfWithDiagnostics(bytes, { title: pdfTitleHint });
      if (pdfRes.encrypted) {
        pushAttempt({
          strategy,
          label: STRATEGY_LABELS[strategy],
          targetUrl: pdfUrl,
          status: 'failed',
          durationMs: Date.now() - t0,
          reason: pdfRes.reason ?? '该 PDF 已加密受密码保护，无法提取正文',
        });
        return null;
      }
      const md = pdfRes.markdown;
      if (hasSufficientPdfBody(md, pdfTitleHint ?? pdfRes.title, strategy === 'direct_pdf')) {
        discoveredPdfUrl = pdfUrl;
        pushAttempt({
          strategy,
          label: STRATEGY_LABELS[strategy],
          targetUrl: pdfUrl,
          status: 'success',
          durationMs: Date.now() - t0,
          charsExtracted: md.length,
          reason: `已转换 PDF 全文 (${md.length.toLocaleString()} 字)`,
        });
        return makeSuccess(strategy, 'pdf_extracted', md, `通过 ${STRATEGY_LABELS[strategy]} 成功导入`);
      }
      pushAttempt({
        strategy,
        label: STRATEGY_LABELS[strategy],
        targetUrl: pdfUrl,
        status: 'failed',
        durationMs: Date.now() - t0,
        reason: pdfRes.likelyScanned
          ? (pdfRes.reason ?? '该 PDF 仅含扫描图片（无可选中文本层）')
          : `PDF 解析正文过短 (${md.length} 字，可能为扫描件/加密字体)`,
      });
      return null;
    } catch (err) {
      pushAttempt({
        strategy,
        label: STRATEGY_LABELS[strategy],
        targetUrl: pdfUrl,
        status: 'failed',
        durationMs: Date.now() - t0,
        reason: err instanceof Error ? err.message : 'PDF 解析异常',
      });
      return null;
    }
  };

  // Helper: convert a TeX .tar.gz / .tex archive URL
  const tryTexUrl = async (
    texUrl: string,
    strategy: IngestionStrategyId,
  ): Promise<IngestionOutcome | null> => {
    if (signal?.aborted) return null;
    const t0 = Date.now();
    try {
      const bytes = await transport.getBinary(texUrl, { signal, timeoutMs: 20_000 });
      if (!bytes || bytes.byteLength < 128) {
        pushAttempt({
          strategy,
          label: STRATEGY_LABELS[strategy],
          targetUrl: texUrl,
          status: 'failed',
          durationMs: Date.now() - t0,
          reason: 'TeX 源码包下载失败或为空',
        });
        return null;
      }
      const unpacked = await extractMainTexFromArchive(bytes);
      if (unpacked?.kind === 'tex') {
        const md = convertLatexSourceToMarkdown(unpacked.source);
        if (md.length >= 400) {
          pushAttempt({
            strategy,
            label: STRATEGY_LABELS[strategy],
            targetUrl: texUrl,
            status: 'success',
            durationMs: Date.now() - t0,
            charsExtracted: md.length,
            reason: `TeX 源码解包转换成功 (${md.length.toLocaleString()} 字)`,
          });
          return makeSuccess(strategy, 'arxiv_tex', md, `通过 ${STRATEGY_LABELS[strategy]} 成功导入`);
        }
      } else if (unpacked?.kind === 'pdf') {
        const pdfRes = await extractPdfWithDiagnostics(unpacked.bytes, { title: paper.title_en });
        if (hasSufficientPdfBody(pdfRes.markdown, paper.title_en ?? pdfRes.title, false)) {
          pushAttempt({
            strategy,
            label: STRATEGY_LABELS[strategy],
            targetUrl: texUrl,
            status: 'success',
            durationMs: Date.now() - t0,
            charsExtracted: pdfRes.markdown.length,
            reason: `源码包为 PDF-only，已转 PDF 解析 (${pdfRes.markdown.length.toLocaleString()} 字)`,
          });
          return makeSuccess(strategy, 'pdf_extracted', pdfRes.markdown, '已从 PDF-only e-print 转换全文');
        }
      }
      pushAttempt({
        strategy,
        label: STRATEGY_LABELS[strategy],
        targetUrl: texUrl,
        status: 'failed',
        durationMs: Date.now() - t0,
        reason: '未从源码包解析出有效 TeX/PDF 正文',
      });
      return null;
    } catch (err) {
      pushAttempt({
        strategy,
        label: STRATEGY_LABELS[strategy],
        targetUrl: texUrl,
        status: 'failed',
        durationMs: Date.now() - t0,
        reason: err instanceof Error ? err.message : 'TeX 解包异常',
      });
      return null;
    }
  };

  // Helper: PMC JATS XML full-text pipeline (Europe PMC + NCBI PMC fallback)
  const tryPmcJats = async (pmcid: string): Promise<IngestionOutcome | null> => {
    if (signal?.aborted || triedPmcXml) return null;
    triedPmcXml = true;
    const t0 = Date.now();
    const res = await fetchEuropePmcFullTextMarkdown(pmcid, feedAdapter, signal);
    if (res.ok && res.value.trim().length >= 200) {
      pushAttempt({
        strategy: 'pmc_jats_xml',
        label: STRATEGY_LABELS.pmc_jats_xml,
        targetUrl: `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`,
        status: 'success',
        durationMs: Date.now() - t0,
        charsExtracted: res.value.length,
        reason: `已拉取 ${pmcid} JATS 开放全文 (${res.value.length.toLocaleString()} 字)`,
      });
      return makeSuccess('pmc_jats_xml', 'pmc_oa_fulltext', res.value, `已导入 ${pmcid} PMC 开放全文`);
    }
    if (!res.ok && /timeout|503|502|504|network/i.test(res.message)) {
      europePmcTimedOut = true;
    }
    pushAttempt({
      strategy: 'pmc_jats_xml',
      label: STRATEGY_LABELS.pmc_jats_xml,
      targetUrl: `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`,
      status: 'failed',
      durationMs: Date.now() - t0,
      reason: res.ok ? 'PMC 返回正文过短' : res.message,
    });
    return null;
  };

  // Helper: Full 5-tier arXiv pipeline (HF MD -> arXiv HTML -> ar5iv HTML -> arXiv TeX -> arXiv PDF)
  const tryArxivFullPipeline = async (arxivId: string): Promise<IngestionOutcome | null> => {
    if (signal?.aborted || triedArxivPipeline) return null;
    triedArxivPipeline = true;

    // Tier 1: HuggingFace hosted Markdown
    {
      const url = `https://huggingface.co/papers/${arxivId}.md`;
      const t0 = Date.now();
      const res = await transport.getText(url, { signal, timeoutMs: 8_500 });
      const md = res.body.trim();
      if (res.ok && md.length >= 500 && !looksLikeSpaOrHtmlShell(md)) {
        pushAttempt({
          strategy: 'hf_markdown',
          label: STRATEGY_LABELS.hf_markdown,
          targetUrl: url,
          status: 'success',
          durationMs: Date.now() - t0,
          charsExtracted: md.length,
          reason: `命中 HF 托管全文 (${md.length.toLocaleString()} 字)`,
        });
        return makeSuccess('hf_markdown', 'hf_md', md, `已导入 HuggingFace 托管 Markdown 全文`);
      }
      pushAttempt({
        strategy: 'hf_markdown',
        label: STRATEGY_LABELS.hf_markdown,
        targetUrl: url,
        status: 'failed',
        durationMs: Date.now() - t0,
        reason: res.ok ? '无 HF 托管 Markdown' : (res.error ?? `HTTP ${res.status}`),
      });
    }

    if (signal?.aborted) return null;

    // Tier 2: Official arXiv HTML (LaTeXML)
    {
      const url = `https://arxiv.org/html/${arxivId}`;
      const t0 = Date.now();
      const res = await transport.getText(url, { signal, timeoutMs: 9_500 });
      if (res.ok && res.body.length >= 800 && !/No HTML for/i.test(res.body.slice(0, 1500))) {
        const md = transport.extractHtmlMarkdown(res.body, url, 'arxiv');
        if (md.length >= 500 && !looksLikeSpaOrHtmlShell(md)) {
          pushAttempt({
            strategy: 'arxiv_html',
            label: STRATEGY_LABELS.arxiv_html,
            targetUrl: url,
            status: 'success',
            durationMs: Date.now() - t0,
            charsExtracted: md.length,
            reason: `解析 arXiv 官方 HTML 成功 (${md.length.toLocaleString()} 字)`,
          });
          return makeSuccess('arxiv_html', 'arxiv_html', md, `已导入 arXiv 官方 HTML 全文`);
        }
      }
      pushAttempt({
        strategy: 'arxiv_html',
        label: STRATEGY_LABELS.arxiv_html,
        targetUrl: url,
        status: 'failed',
        durationMs: Date.now() - t0,
        reason: res.ok ? '该论文暂无 arXiv HTML 版' : (res.error ?? `HTTP ${res.status}`),
      });
    }

    if (signal?.aborted) return null;

    // Tier 3: ar5iv HTML mirror
    {
      const url = `https://ar5iv.labs.arxiv.org/html/${arxivId}`;
      const t0 = Date.now();
      const res = await transport.getText(url, { signal, timeoutMs: 9_000 });
      if (res.ok && res.body.length >= 800 && !/not found|no html/i.test(res.body.slice(0, 800))) {
        const md = transport.extractHtmlMarkdown(res.body, url, 'arxiv');
        if (md.length >= 500 && !looksLikeSpaOrHtmlShell(md)) {
          pushAttempt({
            strategy: 'ar5iv_html',
            label: STRATEGY_LABELS.ar5iv_html,
            targetUrl: url,
            status: 'success',
            durationMs: Date.now() - t0,
            charsExtracted: md.length,
            reason: `解析 ar5iv 镜像成功 (${md.length.toLocaleString()} 字)`,
          });
          return makeSuccess('ar5iv_html', 'ar5iv_html', md, `已导入 ar5iv 渲染镜像全文`);
        }
      }
      pushAttempt({
        strategy: 'ar5iv_html',
        label: STRATEGY_LABELS.ar5iv_html,
        targetUrl: url,
        status: 'failed',
        durationMs: Date.now() - t0,
        reason: res.ok ? 'ar5iv 镜像无可用 HTML' : (res.error ?? `HTTP ${res.status}`),
      });
    }

    if (signal?.aborted) return null;

    // Tier 4: arXiv TeX e-print (.tar.gz / .tex)
    const texHit = await tryTexUrl(`https://arxiv.org/e-print/${arxivId}`, 'arxiv_tex');
    if (texHit) return texHit;

    if (signal?.aborted) return null;

    // Tier 5: arXiv direct PDF
    const pdfHit = await tryPdfUrl(`https://arxiv.org/pdf/${arxivId}.pdf`, 'arxiv_pdf');
    if (pdfHit) return pdfHit;

    return null;
  };

  // Helper: fetch a web landing page, probe metadata/JSON-LD/paywall, extract HTML article, and follow discovered leads
  const tryHtmlProbeAndExtract = async (
    pageUrl: string,
  ): Promise<{ outcome: IngestionOutcome | null; newlyFoundIds: boolean }> => {
    if (signal?.aborted || triedHtmlUrls.has(pageUrl)) {
      return { outcome: null, newlyFoundIds: false };
    }
    triedHtmlUrls.add(pageUrl);
    const t0 = Date.now();
    const res = await transport.getText(pageUrl, { signal, timeoutMs: 11_000 });

    // Many websites serve PDF binary streams from non-.pdf URLs (e.g. /download?id=123, /document, CDN redirects).
    // Detect PDF content-type or %PDF- magic immediately and pivot to binary PDF parsing instead of HTML extraction.
    if (
      res.ok &&
      (/application\/(?:x-)?pdf/i.test(res.contentType) ||
        res.body.slice(0, 24).includes('%PDF-'))
    ) {
      pushAttempt({
        strategy: 'html_metadata_probe',
        label: STRATEGY_LABELS.html_metadata_probe,
        targetUrl: pageUrl,
        status: 'success',
        durationMs: Date.now() - t0,
        reason: '检测到响应直接返回 PDF 二进制，切换 PDF 解析引擎',
      });
      const pdfOutcome = await tryPdfUrl(pageUrl, 'direct_pdf');
      return { outcome: pdfOutcome, newlyFoundIds: false };
    }

    const probe = probeHtmlDocument(res.body, pageUrl, res.status);
    let newlyFoundIds = false;

    if (probe.paywallDetected) paywallDetected = true;
    if (probe.antiBotBlocked) antiBotBlocked = true;
    if (probe.description && (!enrichedAbstract || probe.description.length > enrichedAbstract.length)) {
      enrichedAbstract = probe.description;
    }

    if (probe.citationDoi && !profile.identifiers.doi) {
      profile.identifiers.doi = probe.citationDoi;
      discoveredIds.doi = probe.citationDoi;
      newlyFoundIds = true;
    }
    if (probe.citationPmid && !profile.identifiers.pmid) {
      profile.identifiers.pmid = probe.citationPmid;
      discoveredIds.pmid = probe.citationPmid;
      newlyFoundIds = true;
    }
    if (probe.citationArxivId && !profile.identifiers.arxivId) {
      profile.identifiers.arxivId = probe.citationArxivId;
      discoveredIds.arxivId = probe.citationArxivId;
      newlyFoundIds = true;
    }

    const discoveredPdfs = [
      ...(probe.citationPdfUrl ? [probe.citationPdfUrl] : []),
      ...probe.alternatePdfUrls,
      ...probe.jsonLdPdfUrls,
    ];

    pushAttempt({
      strategy: 'html_metadata_probe',
      label: STRATEGY_LABELS.html_metadata_probe,
      targetUrl: pageUrl,
      status: res.ok && !probe.antiBotBlocked ? 'success' : 'failed',
      durationMs: Date.now() - t0,
      reason: probe.antiBotBlocked
        ? (probe.blockReason ?? '源站人机校验拦截')
        : probe.paywallDetected
          ? (probe.blockReason ?? '检测到订阅/付费墙')
          : !res.ok
            ? (res.error ?? `HTTP ${res.status}`)
            : [
                probe.citationArxivId ? `发现 arXiv:${probe.citationArxivId}` : '',
                probe.citationDoi ? `发现 DOI:${probe.citationDoi}` : '',
                discoveredPdfs.length > 0 ? `发现 ${discoveredPdfs.length} 个 PDF 线索` : '',
                probe.jsonLdArticleBody ? `发现 JSON-LD 正文 (${probe.jsonLdArticleBody.length}字)` : '',
              ]
                .filter(Boolean)
                .join(' · ') || '已读取落地页 HTML',
    });

    if (!res.ok || probe.antiBotBlocked) {
      return { outcome: null, newlyFoundIds };
    }

    // If page metadata pointed to an arXiv ID, run the superior arXiv pipeline immediately!
    if (probe.citationArxivId) {
      const axOutcome = await tryArxivFullPipeline(probe.citationArxivId);
      if (axOutcome) return { outcome: axOutcome, newlyFoundIds };
    }

    // Extract readable HTML body
    const tExtract = Date.now();
    const extracted = transport.extractHtmlMarkdown(res.body, pageUrl, 'article');
    const jsonLdMd = probe.jsonLdArticleBody
      ? `# ${probe.title ?? paper.title_en}\n\n${probe.jsonLdArticleBody}`
      : '';
    const bestHtmlMd = jsonLdMd.length > extracted.length ? jsonLdMd : extracted;

    // If landing page has a dedicated citation_fulltext_html_url (e.g. /full) and current body is short, fetch it!
    if (
      probe.citationFullTextHtmlUrl &&
      probe.citationFullTextHtmlUrl !== pageUrl &&
      !triedHtmlUrls.has(probe.citationFullTextHtmlUrl) &&
      bestHtmlMd.length < 1800
    ) {
      const fullHtmlRes = await transport.getText(probe.citationFullTextHtmlUrl, {
        signal,
        timeoutMs: 10_000,
      });
      triedHtmlUrls.add(probe.citationFullTextHtmlUrl);
      if (fullHtmlRes.ok) {
        const fullProbe = probeHtmlDocument(fullHtmlRes.body, probe.citationFullTextHtmlUrl, fullHtmlRes.status);
        if (!fullProbe.antiBotBlocked && !fullProbe.paywallDetected) {
          const fullExtracted = transport.extractHtmlMarkdown(
            fullHtmlRes.body,
            probe.citationFullTextHtmlUrl,
            'article',
          );
          if (fullExtracted.length >= 600 && !looksLikeSpaOrHtmlShell(fullExtracted)) {
            pushAttempt({
              strategy: 'web_article_html',
              label: STRATEGY_LABELS.web_article_html,
              targetUrl: probe.citationFullTextHtmlUrl,
              status: 'success',
              durationMs: Date.now() - tExtract,
              charsExtracted: fullExtracted.length,
              reason: `从 citation_fulltext_html_url 提取全文 (${fullExtracted.length.toLocaleString()} 字)`,
            });
            return {
              outcome: makeSuccess(
                'web_article_html',
                'web_article',
                fullExtracted,
                '已通过学术全文 HTML 链接提取正文',
              ),
              newlyFoundIds,
            };
          }
        }
      }
    }

    // If page exposes an academic PDF URL and the HTML body looks like a short abstract (<1800 chars), prefer the PDF!
    if (discoveredPdfs.length > 0 && bestHtmlMd.length < 1800) {
      for (const pdfUrl of discoveredPdfs) {
        const pdfOutcome = await tryPdfUrl(pdfUrl, 'direct_pdf');
        if (pdfOutcome) return { outcome: pdfOutcome, newlyFoundIds };
      }
    }

    if (!probe.paywallDetected && bestHtmlMd.length >= 500 && !looksLikeSpaOrHtmlShell(bestHtmlMd)) {
      pushAttempt({
        strategy: 'web_article_html',
        label: STRATEGY_LABELS.web_article_html,
        targetUrl: pageUrl,
        status: 'success',
        durationMs: Date.now() - tExtract,
        charsExtracted: bestHtmlMd.length,
        reason: `提取网页正文成功 (${bestHtmlMd.length.toLocaleString()} 字)`,
      });
      return {
        outcome: makeSuccess('web_article_html', 'web_article', bestHtmlMd, '已自动抽取网页原文'),
        newlyFoundIds,
      };
    }

    // Last chance: try discovered PDFs even if HTML body was moderately long but paywall-flagged
    if (discoveredPdfs.length > 0) {
      for (const pdfUrl of discoveredPdfs) {
        const pdfOutcome = await tryPdfUrl(pdfUrl, 'direct_pdf');
        if (pdfOutcome) return { outcome: pdfOutcome, newlyFoundIds };
      }
    }

    pushAttempt({
      strategy: 'web_article_html',
      label: STRATEGY_LABELS.web_article_html,
      targetUrl: pageUrl,
      status: 'failed',
      durationMs: Date.now() - tExtract,
      reason: probe.paywallDetected
        ? '落地页仅暴露摘要（订阅墙）'
        : `正文抽取内容不足 (${bestHtmlMd.length} 字)`,
    });
    return { outcome: null, newlyFoundIds };
  };

  // Helper: Run Legal Open-Access Mirror Discovery and chain into every discovered OA artifact
  let ranOaDiscovery = false;
  const tryOaMirrorDiscovery = async (): Promise<IngestionOutcome | null> => {
    if (signal?.aborted || ranOaDiscovery) return null;
    ranOaDiscovery = true;
    const t0 = Date.now();
    const oa = await discoverLegalOaMirrors(
      {
        identifiers: profile.identifiers,
        title: paper.title_en,
        allowArxivTitleSearch: options?.allowArxivTitleSearch ?? true,
        signal,
        aggregatorConfig,
        preferredProvider,
      },
      transport,
    );
    lastOaMeta = oa;

    if (oa.abstractText && (!enrichedAbstract || oa.abstractText.length > enrichedAbstract.length)) {
      enrichedAbstract = oa.abstractText;
    }
    if (oa.pmcid && !profile.identifiers.pmcid) {
      profile.identifiers.pmcid = oa.pmcid;
      discoveredIds.pmcid = oa.pmcid;
    }
    if (oa.arxivId && !profile.identifiers.arxivId) {
      profile.identifiers.arxivId = oa.arxivId;
      discoveredIds.arxivId = oa.arxivId;
    }
    if (oa.doi && !profile.identifiers.doi) {
      profile.identifiers.doi = oa.doi;
      discoveredIds.doi = oa.doi;
    }
    if (oa.pmid && !profile.identifiers.pmid) {
      profile.identifiers.pmid = oa.pmid;
      discoveredIds.pmid = oa.pmid;
    }

    const foundAny = Boolean(oa.pmcid || oa.arxivId || oa.oaPdfUrls.length > 0);
    const oaHint = foundAny
      ? [
          oa.pmcid ? `命中 ${oa.pmcid}` : '',
          oa.arxivId ? `命中 arXiv:${oa.arxivId}` : '',
          oa.oaPdfUrls.length > 0 ? `命中 ${oa.oaPdfUrls.length} 个开放 PDF` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : oa.oaStatus === 'closed'
        ? 'OpenAlex 标记为闭源（closed），暂无开放获取副本'
        : `已查询 ${oa.sourcesQueried.join('/') || '开放库'}，未找到开放副本`;

    if (oa.oaStatus === 'closed' && !foundAny) {
      paywallDetected = true;
    }

    pushAttempt({
      strategy: 'oa_mirror_discovery',
      label: STRATEGY_LABELS.oa_mirror_discovery,
      status: foundAny ? 'success' : 'failed',
      durationMs: Date.now() - t0,
      reason: oaHint,
    });

    // 1. Prefer discovered PMC JATS XML (cleanest structured full text for biomedical!)
    if (oa.pmcid) {
      const pmcOutcome = await tryPmcJats(oa.pmcid);
      if (pmcOutcome) return pmcOutcome;
    }

    // 2. Prefer discovered arXiv preprint (cleanest TeX/HTML for CS/AI/Math/Physics!)
    if (oa.arxivId) {
      const axOutcome = await tryArxivFullPipeline(oa.arxivId);
      if (axOutcome) return axOutcome;
    }

    // 3. Try discovered OA PDFs
    for (const pdfUrl of oa.oaPdfUrls) {
      const pdfOutcome = await tryPdfUrl(pdfUrl, 'direct_pdf');
      if (pdfOutcome) return pdfOutcome;
    }

    // 4. Try discovered OA landing pages
    for (const landingUrl of oa.oaLandingUrls.slice(0, 2)) {
      if (/(?:pubmed\.ncbi\.nlm\.nih\.gov|doi\.org)/i.test(landingUrl)) continue;
      const { outcome } = await tryHtmlProbeAndExtract(landingUrl);
      if (outcome) return outcome;
    }

    // 5. Try CORE API v3 structured fullText directly into native Markdown + TOC headings
    if (oa.coreFullText && oa.coreFullText.length >= 1000) {
      const md = formatStructuredTextToNativeMarkdown(paper.title_en, oa.coreFullText);
      pushAttempt({
        strategy: 'oa_mirror_discovery',
        label: 'CORE 开放全文直转',
        status: 'success',
        durationMs: Date.now() - t0,
        charsExtracted: md.length,
        reason: `已从 CORE 开放库直接导入正文与目录 (${md.length.toLocaleString()} 字)`,
      });
      return makeSuccess(
        'oa_mirror_discovery',
        'pdf_extracted',
        md,
        '已从 CORE 开放获取库自动导入正文与目录',
      );
    }

    return null;
  };

  // Helper: Official OpenReview public API v2/v1 metadata + PDF + arXiv bridge
  let triedOpenReviewApi = false;
  const tryOpenReviewApi = async (forumId: string): Promise<IngestionOutcome | null> => {
    if (signal?.aborted || triedOpenReviewApi) return null;
    triedOpenReviewApi = true;
    const endpoints = [
      `https://api2.openreview.net/notes?id=${encodeURIComponent(forumId)}`,
      `https://api.openreview.net/notes?id=${encodeURIComponent(forumId)}`,
    ];
    for (const apiUrl of endpoints) {
      const t0 = Date.now();
      const res = await transport.getText(apiUrl, { signal, timeoutMs: 8_000 });
      if (!res.ok) continue;
      try {
        const data = JSON.parse(res.body) as {
          notes?: Array<{
            content?: Record<string, unknown>;
          }>;
        };
        const content = data.notes?.[0]?.content;
        if (!content || typeof content !== 'object') continue;
        const readField = (k: string): string => {
          const v = content[k];
          if (typeof v === 'string') return v.trim();
          if (v && typeof v === 'object' && 'value' in v && typeof (v as { value?: unknown }).value === 'string') {
            return String((v as { value: string }).value).trim();
          }
          return '';
        };
        const titleStr = readField('title');
        const abstractStr = readField('abstract');
        const pdfPath = readField('pdf');
        if (abstractStr && (!enrichedAbstract || abstractStr.length > enrichedAbstract.length)) {
          enrichedAbstract = abstractStr;
        }
        if (titleStr && /^https?:\/\//i.test(paper.title_en)) {
          paper = { ...paper, title_en: titleStr };
        }
        const rawJsonStr = JSON.stringify(content);
        const axInNote = normalizeArxivId(rawJsonStr);
        if (axInNote && !profile.identifiers.arxivId) {
          profile.identifiers.arxivId = axInNote;
          discoveredIds.arxivId = axInNote;
          const axOutcome = await tryArxivFullPipeline(axInNote);
          if (axOutcome) return axOutcome;
        }
        const pdfCandidates = [
          pdfPath
            ? pdfPath.startsWith('http')
              ? pdfPath
              : `https://openreview.net${pdfPath.startsWith('/') ? '' : '/'}${pdfPath}`
            : '',
          `https://openreview.net/pdf?id=${encodeURIComponent(forumId)}`,
        ].filter(Boolean);
        for (const pdfUrl of pdfCandidates) {
          const pdfOutcome = await tryPdfUrl(pdfUrl, 'direct_pdf');
          if (pdfOutcome) return pdfOutcome;
        }
        pushAttempt({
          strategy: 'html_metadata_probe',
          label: STRATEGY_LABELS.html_metadata_probe,
          targetUrl: apiUrl,
          status: 'success',
          durationMs: Date.now() - t0,
          reason: titleStr ? `OpenReview API 获取元数据：${titleStr.slice(0, 48)}` : 'OpenReview API 已响应',
        });
        break;
      } catch {
        // try next endpoint
      }
    }
    return null;
  };

  // Helper: Official bioRxiv / medRxiv CSHL public API -> direct JATS XML full text
  let triedCshlPreprintApi = false;
  const tryCshlPreprintApi = async (preprintBaseUrl: string): Promise<IngestionOutcome | null> => {
    if (
      signal?.aborted ||
      triedCshlPreprintApi ||
      !isAggregatorActive('cshl_preprints', aggregatorConfig, preferredProvider)
    ) {
      return null;
    }
    triedCshlPreprintApi = true;
    const server = /medrxiv\.org/i.test(preprintBaseUrl) ? 'medrxiv' : 'biorxiv';
    const doi =
      profile.identifiers.doi ??
      preprintBaseUrl.match(/(10\.1101\/[^\s/]+?)(?:v\d+)?$/i)?.[1];
    if (!doi) return null;
    const apiUrl = `https://api.${server}.org/details/${server}/${doi}`;
    const t0 = Date.now();
    const res = await transport.getText(apiUrl, { signal, timeoutMs: 8_500 });
    if (!res.ok) return null;
    try {
      const data = JSON.parse(res.body) as {
        collection?: Array<{
          title?: string;
          abstract?: string;
          jatsxml?: string;
          published?: string;
        }>;
      };
      const latest = data.collection?.[data.collection.length - 1];
      if (!latest) return null;
      if (latest.abstract && (!enrichedAbstract || latest.abstract.length > enrichedAbstract.length)) {
        enrichedAbstract = latest.abstract.trim();
      }
      if (latest.jatsxml && /^https:\/\//i.test(latest.jatsxml)) {
        const xmlRes = await transport.getText(latest.jatsxml, { signal, timeoutMs: 11_000 });
        if (xmlRes.ok && xmlRes.body.includes('<article')) {
          const md = convertJatsXmlToMarkdown(xmlRes.body);
          if (md.length >= 250) {
            pushAttempt({
              strategy: 'preprint_html',
              label: STRATEGY_LABELS.preprint_html,
              targetUrl: latest.jatsxml,
              status: 'success',
              durationMs: Date.now() - t0,
              charsExtracted: md.length,
              reason: `${server} 官方 JATS XML 转换成功 (${md.length.toLocaleString()} 字)`,
            });
            return makeSuccess('preprint_html', 'pmc_oa_fulltext', md, `已通过 ${server} 官方 JATS XML 导入全文`);
          }
        }
      }
    } catch {
      // ignore malformed API JSON
    }
    return null;
  };

  // ============================================================================
  // Execute the analyzed strategy plan in priority order
  // ============================================================================
  // If user explicitly picked a specific in-app OA aggregator (e.g. OpenAlex / Unpaywall / CORE /
  // Europe PMC / ChinaXiv), run OA discovery FIRST so we fetch in-app directly without re-hitting
  // a blocked publisher page.
  if (preferredProvider && !options?.alternateUrl && !signal?.aborted) {
    const preferredOutcome = await tryOaMirrorDiscovery();
    if (preferredOutcome) return preferredOutcome;
  }

  if (profile.identifiers.openReviewId && !signal?.aborted) {
    const orOutcome = await tryOpenReviewApi(profile.identifiers.openReviewId);
    if (orOutcome) return orOutcome;
  }

  for (const strategy of profile.plannedStrategies) {
    if (signal?.aborted) break;

    if (strategy === 'github_raw_blob' && profile.identifiers.githubBlob) {
      const blob = profile.identifiers.githubBlob;
      if (/\.pdf$/i.test(blob.filePath)) {
        const pdfOutcome = await tryPdfUrl(blob.rawUrl, 'direct_pdf');
        if (pdfOutcome) return pdfOutcome;
      } else if (/\.(?:tar\.gz|tgz)$/i.test(blob.filePath)) {
        const texOutcome = await tryTexUrl(blob.rawUrl, 'direct_tex');
        if (texOutcome) return texOutcome;
      } else {
        const t0 = Date.now();
        const res = await transport.getText(blob.rawUrl, { signal, timeoutMs: 10_000 });
        if (res.ok && res.body.trim().length >= 80) {
          const isTex = /\.tex$/i.test(blob.filePath);
          const md = isTex
            ? convertLatexSourceToMarkdown(res.body)
            : normalizeRichMediaMarkdown(res.body, `${blob.owner}/${blob.repo}`);
          pushAttempt({
            strategy,
            label: STRATEGY_LABELS[strategy],
            targetUrl: blob.rawUrl,
            status: 'success',
            durationMs: Date.now() - t0,
            charsExtracted: md.length,
            reason: `已直拉 GitHub Raw 文件 (${md.length.toLocaleString()} 字)`,
          });
          return makeSuccess(
            strategy,
            isTex ? 'arxiv_tex' : 'github_readme',
            md,
            `已直拉 GitHub ${blob.filePath}`,
          );
        }
        pushAttempt({
          strategy,
          label: STRATEGY_LABELS[strategy],
          targetUrl: blob.rawUrl,
          status: 'failed',
          durationMs: Date.now() - t0,
          reason: res.error ?? `HTTP ${res.status}`,
        });
      }
    } else if (strategy === 'github_readme' && profile.identifiers.githubRepo) {
      const t0 = Date.now();
      const res = await fetchGitHubRepoReadme(profile.identifiers.githubRepo, feedAdapter, {
        signal,
      });
      if (res.ok && res.value.markdown.trim().length > 0) {
        pushAttempt({
          strategy,
          label: STRATEGY_LABELS[strategy],
          targetUrl: `https://github.com/${profile.identifiers.githubRepo}`,
          status: 'success',
          durationMs: Date.now() - t0,
          charsExtracted: res.value.markdown.length,
          reason: `已拉取 ${res.value.branch} 分支 README (${res.value.markdown.length.toLocaleString()} 字)`,
        });
        return makeSuccess(strategy, 'github_readme', res.value.markdown, '已导入 GitHub 仓库 README');
      }
      pushAttempt({
        strategy,
        label: STRATEGY_LABELS[strategy],
        targetUrl: `https://github.com/${profile.identifiers.githubRepo}`,
        status: 'failed',
        durationMs: Date.now() - t0,
        reason: res.ok ? 'README 为空' : res.message,
      });
    } else if (strategy === 'hn_item_bridge' && profile.identifiers.hnItemId) {
      const hnApiUrl = `https://hn.algolia.com/api/v1/items/${profile.identifiers.hnItemId}`;
      const t0 = Date.now();
      const res = await transport.getText(hnApiUrl, { signal, timeoutMs: 8_000 });
      if (res.ok) {
        try {
          const hn = JSON.parse(res.body) as {
            title?: string;
            url?: string | null;
            text?: string | null;
            children?: Array<{ author?: string; text?: string | null }>;
          };
          if (hn.url && /^https?:\/\//i.test(hn.url)) {
            const linkedUrl = hn.url.replace(/^http:\/\//i, 'https://');
            pushAttempt({
              strategy,
              label: STRATEGY_LABELS[strategy],
              targetUrl: linkedUrl,
              status: 'success',
              durationMs: Date.now() - t0,
              reason: `已解析 HN 外链 -> ${new URL(linkedUrl).hostname}`,
            });
            const ax = normalizeArxivId(linkedUrl);
            if (ax) {
              const axOutcome = await tryArxivFullPipeline(ax);
              if (axOutcome) return axOutcome;
            } else if (/\.pdf(?:[?#]|$)/i.test(linkedUrl)) {
              const pdfOutcome = await tryPdfUrl(linkedUrl, 'direct_pdf');
              if (pdfOutcome) return pdfOutcome;
            } else {
              const { outcome } = await tryHtmlProbeAndExtract(linkedUrl);
              if (outcome) return outcome;
            }
          }
          // Fallback to HN Show/Ask text + top comments if external link failed
          const topComments = (hn.children ?? [])
            .filter((c) => c.text && c.text.trim().length > 40)
            .slice(0, 6)
            .map((c) => `### ${c.author ?? 'HN User'}\n\n${normalizeRichMediaMarkdown(c.text!)}`);
          if (hn.text || topComments.length > 0) {
            const md = [
              `# ${hn.title ?? paper.title_en}`,
              hn.text ? normalizeRichMediaMarkdown(hn.text) : '',
              topComments.length > 0 ? `## 精选技术讨论\n\n${topComments.join('\n\n')}` : '',
            ]
              .filter(Boolean)
              .join('\n\n');
            if (md.length >= 260) {
              return makeSuccess(strategy, 'web_article', md, '已导入 Hacker News 主贴与精选技术讨论');
            }
          }
        } catch {
          // ignore malformed HN JSON
        }
      }
      pushAttempt({
        strategy,
        label: STRATEGY_LABELS[strategy],
        targetUrl: hnApiUrl,
        status: 'failed',
        durationMs: Date.now() - t0,
        reason: res.error ?? 'HN 接口解析失败',
      });
    } else if (strategy === 'pmc_jats_xml' && profile.identifiers.pmcid) {
      const outcome = await tryPmcJats(profile.identifiers.pmcid);
      if (outcome) return outcome;
    } else if (strategy === 'plos_jats_xml' && profile.directXmlCandidates.length > 0) {
      for (const xmlUrl of profile.directXmlCandidates) {
        const t0 = Date.now();
        const res = await transport.getText(xmlUrl, { signal, timeoutMs: 10_000 });
        if (res.ok && res.body.includes('<article')) {
          const md = convertJatsXmlToMarkdown(res.body);
          if (md.length >= 250) {
            pushAttempt({
              strategy,
              label: STRATEGY_LABELS[strategy],
              targetUrl: xmlUrl,
              status: 'success',
              durationMs: Date.now() - t0,
              charsExtracted: md.length,
              reason: `PLOS JATS XML 转换成功 (${md.length.toLocaleString()} 字)`,
            });
            return makeSuccess(strategy, 'pmc_oa_fulltext', md, '已导入 PLOS 开放获取 JATS 全文');
          }
        }
        pushAttempt({
          strategy,
          label: STRATEGY_LABELS[strategy],
          targetUrl: xmlUrl,
          status: 'failed',
          durationMs: Date.now() - t0,
          reason: res.error ?? 'PLOS XML 暂不可用',
        });
      }
    } else if (strategy === 'hf_markdown' && profile.identifiers.arxivId) {
      // Runs all 5 arXiv tiers cleanly once and skips duplicate tier entries
      const outcome = await tryArxivFullPipeline(profile.identifiers.arxivId);
      if (outcome) return outcome;
    } else if (
      (strategy === 'arxiv_html' ||
        strategy === 'ar5iv_html' ||
        strategy === 'arxiv_tex' ||
        strategy === 'arxiv_pdf') &&
      profile.identifiers.arxivId
    ) {
      // Already handled by tryArxivFullPipeline above
      if (!triedArxivPipeline) {
        const outcome = await tryArxivFullPipeline(profile.identifiers.arxivId);
        if (outcome) return outcome;
      }
    } else if (strategy === 'preprint_html' && profile.identifiers.preprintBaseUrl) {
      const fullHtmlUrl = `${profile.identifiers.preprintBaseUrl}.full`;
      const { outcome } = await tryHtmlProbeAndExtract(fullHtmlUrl);
      if (outcome) return outcome;
    } else if (strategy === 'preprint_pdf' && profile.identifiers.preprintBaseUrl) {
      const pdfUrl = `${profile.identifiers.preprintBaseUrl}.full.pdf`;
      const outcome = await tryPdfUrl(pdfUrl, 'preprint_pdf');
      if (outcome) return outcome;
      const cshlOutcome = await tryCshlPreprintApi(profile.identifiers.preprintBaseUrl);
      if (cshlOutcome) return cshlOutcome;
    } else if (strategy === 'direct_tex' && profile.directTexCandidates.length > 0) {
      for (const texUrl of profile.directTexCandidates) {
        const outcome = await tryTexUrl(texUrl, 'direct_tex');
        if (outcome) return outcome;
      }
    } else if (strategy === 'direct_pdf' && profile.directPdfCandidates.length > 0) {
      for (const pdfUrl of profile.directPdfCandidates) {
        const outcome = await tryPdfUrl(pdfUrl, 'direct_pdf');
        if (outcome) return outcome;
      }
    } else if (strategy === 'html_metadata_probe' && profile.canonicalUrl) {
      const { outcome } = await tryHtmlProbeAndExtract(profile.canonicalUrl);
      if (outcome) return outcome;
    } else if (strategy === 'oa_mirror_discovery') {
      const outcome = await tryOaMirrorDiscovery();
      if (outcome) return outcome;
    }
  }

  // Fallback: enriched structured abstract + transparent diagnostic trace
  const summaryReason = paywallDetected
    ? '源站受付费墙/订阅限制，未发现开放全文副本'
    : antiBotBlocked
      ? '源站启用人机验证或反爬限制，暂无法直接抓取'
      : '已自动分析全部候选通道，当前源暂仅提供摘要';

  const fallbackMd = buildEnrichedFallbackMarkdown({
    paper,
    extraAbstract: enrichedAbstract,
    oaMeta: lastOaMeta,
    paywallDetected,
    antiBotBlocked,
    summaryReason,
  });

  pushAttempt({
    strategy: 'structured_abstract_fallback',
    label: STRATEGY_LABELS.structured_abstract_fallback,
    status: 'success',
    durationMs: 0,
    charsExtracted: fallbackMd.length,
    reason: summaryReason,
  });

  const fallbackOutcome: IngestionOutcome = {
    upgraded: false,
    markdown: fallbackMd,
    contentSource: paper.discipline === 'medicine' ? 'pubmed_abstract' : 'rss_summary',
    profile,
    winningStrategy: 'structured_abstract_fallback',
    winningLabel: STRATEGY_LABELS.structured_abstract_fallback,
    discoveredIds,
    discoveredPdfUrl,
    paywallDetected,
    antiBotBlocked,
    summaryReason,
    attempts,
    completedAt: Date.now(),
  };
  recordIngestionReport(paper.id, fallbackOutcome);
  return fallbackOutcome;
}

function deriveImportedId(profile: SourceProfile, rawInput: string): string {
  if (profile.identifiers.arxivId) return profile.identifiers.arxivId;
  if (profile.identifiers.pmcid) return profile.identifiers.pmcid.toLowerCase();
  if (profile.identifiers.pmid) return `pmid-${profile.identifiers.pmid}`;
  if (profile.identifiers.githubRepo) {
    return `gh-${profile.identifiers.githubRepo.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  }
  if (profile.identifiers.doi) {
    return `doi-${profile.identifiers.doi.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 64)}`;
  }
  if (profile.identifiers.openReviewId) {
    return `rss-or-${profile.identifiers.openReviewId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  }
  if (profile.identifiers.hnItemId) {
    return `hn-${profile.identifiers.hnItemId}`;
  }
  // Stable short hash from canonical URL / input
  const src = profile.canonicalUrl ?? rawInput.trim();
  let h = 2166136261;
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const slug = (profile.host ?? 'web').replace(/^www\./, '').replace(/[^a-z0-9]+/g, '-').slice(0, 18);
  return `rss-${slug}-${(h >>> 0).toString(36)}`;
}

/**
 * Universal Smart Importer: takes ANY user-pasted URL or identifier (arXiv, DOI, PMID, PMCID,
 * GitHub repo/blob, OpenReview, PLOS, Nature, medRxiv/bioRxiv, PDF link, HN, or web article),
 * auto-analyzes its source type, enriches bibliographic metadata, and ingests full text.
 */
export async function importSourceFromInput(
  rawInput: string,
  options?: {
    workspaceDiscipline?: DisciplineId;
    transport?: IngestionTransport;
    signal?: AbortSignal;
  },
): Promise<ImportedSourceResult> {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('请输入论文链接、DOI、PMID、PMCID、arXiv ID 或 GitHub 仓库地址');
  }
  const transport = options?.transport ?? createDefaultIngestionTransport();
  const signal = options?.signal;
  const profile = analyzeRawSourceInput(trimmed);
  if (!profile.canonicalUrl && Object.keys(profile.identifiers).length === 0) {
    throw new Error('未能识别该来源，请输入合法的 HTTPS 链接、DOI、PMID、PMCID、arXiv ID 或 owner/repo');
  }

  const today = getLocalTodayIsoDate();
  const id = deriveImportedId(profile, trimmed);
  let title = trimmed;
  let authors: string[] = [];
  let abstractText = '';
  let publishedAt = `${today}T00:00:00Z`;
  let journal: string | undefined;

  // Quick metadata enrichment based on analyzed source kind
  if (profile.identifiers.arxivId) {
    try {
      const res = await transport.getText(
        `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(profile.identifiers.arxivId)}`,
        { signal, timeoutMs: 7_500 },
      );
      if (res.ok && res.body.includes('<entry>')) {
        const entry = res.body.split('<entry>')[1] ?? '';
        const t = entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
        const sum = entry.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1];
        const pub = entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1];
        if (t) title = decodeHtmlEntities(t.replace(/\s+/g, ' ').trim());
        if (sum) abstractText = decodeHtmlEntities(sum.replace(/\s+/g, ' ').trim());
        if (pub) publishedAt = pub.trim();
        const authorMatches = Array.from(entry.matchAll(/<name>([\s\S]*?)<\/name>/gi))
          .map((m) => decodeHtmlEntities(m[1].trim()))
          .filter(Boolean)
          .slice(0, 8);
        if (authorMatches.length > 0) authors = authorMatches;
      }
    } catch {
      // fall back to ID title
    }
  } else if (profile.identifiers.doi || profile.identifiers.pmid || profile.identifiers.pmcid) {
    const oa = await discoverLegalOaMirrors(
      {
        identifiers: profile.identifiers,
        allowArxivTitleSearch: false,
        signal,
      },
      transport,
    );
    if (oa.title) title = oa.title;
    if (oa.authors && oa.authors.length > 0) authors = oa.authors;
    if (oa.abstractText) abstractText = oa.abstractText;
    if (oa.pmcid && !profile.identifiers.pmcid) profile.identifiers.pmcid = oa.pmcid;
    if (oa.pmid && !profile.identifiers.pmid) profile.identifiers.pmid = oa.pmid;
    if (oa.doi && !profile.identifiers.doi) profile.identifiers.doi = oa.doi;
    if (oa.arxivId && !profile.identifiers.arxivId) profile.identifiers.arxivId = oa.arxivId;
  } else if (profile.identifiers.githubRepo) {
    title = profile.identifiers.githubRepo;
  }

  const isBio =
    profile.kind === 'pubmed' ||
    profile.kind === 'pmc' ||
    profile.kind === 'biorxiv_medrxiv' ||
    profile.kind === 'plos' ||
    profile.kind === 'elife';
  const isRepo = profile.kind === 'github_repo';

  const discipline: DisciplineId = isBio
    ? 'medicine'
    : isRepo
      ? 'github-radar'
      : (options?.workspaceDiscipline ?? 'ai-cs');

  const seedPaper: PaperItem = {
    id,
    date: today,
    item_type: isRepo ? 'repo' : profile.kind === 'web_article' || profile.kind === 'hacker_news' ? 'blog' : 'paper',
    sources: [isRepo ? 'github' : profile.identifiers.arxivId ? 'arxiv' : 'rss'],
    source_label: profile.kindLabel,
    title_en: title,
    title_zh: title,
    authors: authors.length > 0 ? authors : [profile.host ?? profile.kindLabel],
    published_at: publishedAt,
    metrics: {
      upvotes: 0,
      github_stars: 0,
      relevance_score: 8.4,
      source_count: 1,
    },
    links: {
      hf_url: profile.identifiers.arxivId ? `https://huggingface.co/papers/${profile.identifiers.arxivId}` : null,
      arxiv_url: profile.identifiers.arxivId ? `https://arxiv.org/abs/${profile.identifiers.arxivId}` : null,
      pdf_url:
        profile.directPdfCandidates[0] ??
        (profile.identifiers.arxivId ? `https://arxiv.org/pdf/${profile.identifiers.arxivId}.pdf` : null),
      github_repo: profile.identifiers.githubRepo ? `https://github.com/${profile.identifiers.githubRepo}` : null,
      project_page: null,
      primary_url: profile.canonicalUrl,
    },
    tags: [profile.kindLabel, '手动导入'],
    study_card: {
      one_liner_zh: abstractText
        ? abstractText.slice(0, 140)
        : `通过智能来源分析导入（${profile.kindLabel}）`,
      pain_point: abstractText.slice(0, 260) || '用户主动导入的原始文献/技术文章。',
      core_method: [`来源识别：${profile.kindLabel}`],
      key_results: abstractText.slice(0, 320) || '已尝试自动解析原文内容。',
      limitations: '由前端来源分析子系统自动导入，暂未经过云端 LLM 深度精读卡生成。',
      why_read: '用户定向导入精读条目。',
    },
    hf_ai_summary: abstractText || null,
    content_source: 'abstract_only',
    content_path: `content/${id}.md`,
    enrichment_source: 'fallback',
    discipline,
    ...(journal ? { journal } : {}),
    open_access: profile.knownOaPublisher,
    ...(profile.identifiers.pmid || profile.identifiers.pmcid || profile.identifiers.doi
      ? {
          identifiers: {
            ...(profile.identifiers.pmid ? { pmid: profile.identifiers.pmid } : {}),
            ...(profile.identifiers.pmcid ? { pmcid: profile.identifiers.pmcid } : {}),
            ...(profile.identifiers.doi ? { doi: profile.identifiers.doi } : {}),
          },
        }
      : {}),
  };

  const outcome = await ingestPaperFullText(seedPaper, { transport, signal });

  // Extract a clean heading from imported Markdown if we didn't get a human-readable title yet
  let finalTitle = seedPaper.title_en;
  if (finalTitle === trimmed || /^https?:\/\//i.test(finalTitle)) {
    const headingMatch = outcome.markdown.match(/^#{1,2}\s+([^\n]{6,180})/m)?.[1]?.trim();
    if (headingMatch && !/^https?:\/\//i.test(headingMatch)) {
      finalTitle = headingMatch;
    } else {
      const firstLine = outcome.markdown
        .split('\n')
        .map((l) => l.replace(/^#+\s*/, '').trim())
        .find((l) => l.length >= 8 && l.length <= 180 && !/^https?:\/\//i.test(l) && !/^[>*-]/.test(l));
      if (firstLine) finalTitle = firstLine;
    }
  }

  const mergedIdentifiers = {
    ...(seedPaper.identifiers ?? {}),
    ...(outcome.discoveredIds.pmid ? { pmid: outcome.discoveredIds.pmid } : {}),
    ...(outcome.discoveredIds.pmcid ? { pmcid: outcome.discoveredIds.pmcid } : {}),
    ...(outcome.discoveredIds.doi ? { doi: outcome.discoveredIds.doi } : {}),
  };

  const finalPaper: PaperItem = {
    ...seedPaper,
    title_en: finalTitle,
    title_zh: finalTitle,
    content_source: outcome.contentSource,
    open_access: outcome.upgraded || seedPaper.open_access,
    links: {
      ...seedPaper.links,
      ...(outcome.discoveredIds.arxivId && !seedPaper.links.arxiv_url
        ? { arxiv_url: `https://arxiv.org/abs/${outcome.discoveredIds.arxivId}` }
        : {}),
      ...(outcome.discoveredPdfUrl && !seedPaper.links.pdf_url
        ? { pdf_url: outcome.discoveredPdfUrl }
        : {}),
    },
    ...(Object.keys(mergedIdentifiers).length > 0 ? { identifiers: mergedIdentifiers } : {}),
  };

  return { paper: finalPaper, outcome };
}

export interface LocalFileImportInput {
  name: string;
  bytes: Uint8Array;
  type?: string;
  workspaceDiscipline?: DisciplineId;
}

/**
 * Pure local file importer (zero DOM / File API coupling; works identically in WebView & Node 24).
 * Converts local PDF, TeX (.tex/.tar.gz/.tgz), HTML, Markdown, or plain text files into a
 * schema-valid PaperItem + IngestionOutcome ready for ReaderPage, bilingual reading & AI chat.
 */
export async function importLocalFileBytes(
  input: LocalFileImportInput,
): Promise<ImportedSourceResult> {
  const fileName = input.name.trim() || 'local-document.pdf';
  const bytes = input.bytes;
  if (!bytes || bytes.byteLength === 0) {
    throw new Error('所选文件为空，无法导入');
  }
  if (bytes.byteLength > 28 * 1024 * 1024) {
    throw new Error('文件体积超过 28MB 限制，请拆分或压缩后再导入');
  }

  const lowerName = fileName.toLowerCase();
  const baseTitle = fileName.replace(/\.(?:pdf|md|markdown|txt|tex|tar\.gz|tgz|html?)$/i, '').trim() || fileName;
  const isPdf = lowerName.endsWith('.pdf') || /pdf/i.test(input.type ?? '') || hasPdfMagic(bytes);
  const isTexArchive = lowerName.endsWith('.tar.gz') || lowerName.endsWith('.tgz') || lowerName.endsWith('.tex');
  const isHtml = lowerName.endsWith('.html') || lowerName.endsWith('.htm') || /text\/html/i.test(input.type ?? '');

  const t0 = Date.now();
  let markdown = '';
  let contentSource: ContentSource = 'pdf_extracted';
  let winningStrategy: IngestionStrategyId = 'direct_pdf';
  let extractedTitle = baseTitle;
  let kindLabel = '本地 PDF 文件';

  if (isPdf) {
    const pdfRes = await extractPdfWithDiagnostics(bytes, { title: baseTitle });
    if (pdfRes.encrypted) {
      throw new Error(pdfRes.reason ?? '该 PDF 已加密受密码保护，请先解除密码后再导入');
    }
    if (!hasSufficientPdfBody(pdfRes.markdown, baseTitle, true)) {
      throw new Error(
        pdfRes.likelyScanned
          ? '该 PDF 仅包含扫描图片，未检测到可选中文字层（暂不支持本地 OCR）'
          : (pdfRes.reason ?? '未能从该 PDF 提取到足够的正文文本'),
      );
    }
    markdown = pdfRes.markdown;
    if (pdfRes.title && !/^[\w.-]+\.(?:com|org|net|cn)$/i.test(pdfRes.title)) {
      extractedTitle = pdfRes.title;
    }
    contentSource = 'pdf_extracted';
    winningStrategy = 'direct_pdf';
    kindLabel = '本地 PDF 文件';
  } else if (isTexArchive) {
    if (lowerName.endsWith('.tex')) {
      const texStr = decodeTextBytesWithCjkFallback(bytes);
      markdown = convertLatexSourceToMarkdown(texStr);
    } else {
      const unpacked = await extractMainTexFromArchive(bytes);
      if (unpacked?.kind === 'tex') {
        markdown = convertLatexSourceToMarkdown(unpacked.source);
      } else if (unpacked?.kind === 'pdf') {
        const pdfRes = await extractPdfWithDiagnostics(unpacked.bytes, { title: baseTitle });
        markdown = pdfRes.markdown;
      }
    }
    if (markdown.trim().length < 20) {
      throw new Error('未能从该 TeX 文件中解析出有效正文内容');
    }
    if (!markdown.startsWith('# ')) markdown = `# ${baseTitle}\n\n${markdown}`;
    contentSource = 'arxiv_tex';
    winningStrategy = 'direct_tex';
    kindLabel = '本地 TeX 源码';
  } else if (isHtml) {
    const htmlStr = decodeTextBytesWithCjkFallback(bytes);
    markdown = extractReadableWebArticleMarkdown(htmlStr, 'https://local.file/');
    if (markdown.trim().length < 20) {
      throw new Error('未能从该 HTML 文件提取到可读正文');
    }
    if (!markdown.startsWith('# ')) markdown = `# ${baseTitle}\n\n${markdown}`;
    contentSource = 'web_article';
    winningStrategy = 'web_article_html';
    kindLabel = '本地 HTML 文档';
  } else {
    const textStr = decodeTextBytesWithCjkFallback(bytes).replace(/\r\n?/g, '\n').trim();
    if (textStr.length < 10) {
      throw new Error('该文本文件内容过短，无法导入');
    }
    markdown = textStr.startsWith('# ') ? textStr : `# ${baseTitle}\n\n${textStr}`;
    contentSource = 'web_article';
    winningStrategy = 'web_article_html';
    kindLabel = lowerName.endsWith('.md') || lowerName.endsWith('.markdown') ? '本地 Markdown 文档' : '本地文本文档';
  }

  // Stable schema-valid ID matching `^rss-[a-z0-9][a-z0-9._-]{2,80}$`
  let h = 2166136261;
  const sig = `${fileName}:${bytes.byteLength}`;
  for (let i = 0; i < sig.length; i += 1) {
    h ^= sig.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const sampleStep = Math.max(1, Math.floor(bytes.byteLength / 64));
  for (let i = 0; i < bytes.byteLength; i += sampleStep) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  const asciiSlug = baseTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const id = `rss-local-${asciiSlug ? `${asciiSlug}-` : ''}${(h >>> 0).toString(36)}`;
  const today = getLocalTodayIsoDate();
  const discipline: DisciplineId = input.workspaceDiscipline ?? 'ai-cs';

  const snippet = markdown
    .replace(/^#[^\n]*\n+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);

  const profile: SourceProfile = {
    kind: isPdf ? 'direct_pdf' : isTexArchive ? 'direct_tex' : 'web_article',
    kindLabel,
    canonicalUrl: null,
    host: 'local-file',
    identifiers: {},
    knownOaPublisher: true,
    requiresOaDiscovery: false,
    directPdfCandidates: [],
    directXmlCandidates: [],
    directTexCandidates: [],
    plannedStrategies: [winningStrategy],
  };

  const paper: PaperItem = {
    id,
    date: today,
    item_type: isPdf || isTexArchive ? 'paper' : 'blog',
    sources: ['rss'],
    source_label: kindLabel,
    title_en: extractedTitle,
    title_zh: extractedTitle,
    authors: ['本地文件导入'],
    published_at: `${today}T00:00:00Z`,
    metrics: {
      upvotes: 0,
      github_stars: 0,
      relevance_score: 8.6,
      source_count: 1,
    },
    links: {
      hf_url: null,
      arxiv_url: null,
      pdf_url: null,
      github_repo: null,
      project_page: null,
      primary_url: null,
    },
    tags: [kindLabel, '本地导入'],
    study_card: {
      one_liner_zh: snippet ? snippet.slice(0, 140) : `从本地文件导入：${fileName}`,
      pain_point: snippet || `本地导入文件：${fileName}`,
      core_method: [`来源：${kindLabel}`],
      key_results: snippet || '已完成本地全文转换，可开启双语阅读与伴读问答。',
      limitations: '由本地文件直接转换入库，未经过云端 LLM 精读卡预生成。',
      why_read: '用户本地导入的精读材料。',
    },
    hf_ai_summary: snippet || null,
    content_source: contentSource,
    content_path: `content/${id}.md`,
    enrichment_source: 'fallback',
    discipline,
    open_access: true,
  };

  const outcome: IngestionOutcome = {
    upgraded: true,
    markdown,
    contentSource,
    profile,
    winningStrategy,
    winningLabel: kindLabel,
    discoveredIds: {},
    discoveredPdfUrl: null,
    paywallDetected: false,
    antiBotBlocked: false,
    summaryReason: `已从本地文件「${fileName}」转换导入 (${markdown.length.toLocaleString()} 字)`,
    attempts: [
      {
        strategy: winningStrategy,
        label: kindLabel,
        status: 'success',
        durationMs: Date.now() - t0,
        charsExtracted: markdown.length,
        reason: `本地文件转换成功 (${markdown.length.toLocaleString()} 字)`,
      },
    ],
    completedAt: Date.now(),
  };

  recordIngestionReport(id, outcome);
  return { paper, outcome };
}
