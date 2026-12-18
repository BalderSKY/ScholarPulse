import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Link2,
  Loader2,
  Radar,
  RefreshCw,
} from 'lucide-react';
import type { PaperItem } from '../types/paper';
import {
  buildLegalOaMirrorSites,
  getAggregatorDescriptor,
  getFullTextAggregatorConfig,
  IN_APP_CAPABLE_AGGREGATORS,
  resolveAggregatorPriority,
  STRATEGY_LABELS,
  type FullTextAggregatorId,
  type IngestionOutcome,
  type SourceProfile,
} from '../ingestion';
import { safeExternalHttpUrl } from '../lib/markdown';
import { isNativeInAppMirrorAvailable, openInAppMirrorView } from '../lib/nativeBridge';
import { useAppLanguage } from '../lib/i18n';

export interface ReaderFullTextPanelProps {
  paper: PaperItem;
  sourceProfile: SourceProfile | null;
  ingestionReport: IngestionOutcome | null;
  refreshingFullText: boolean;
  activeAggregatorAttempt: FullTextAggregatorId | 'auto' | null;
  onRefreshFullText: (alternateUrl?: string, preferredProvider?: FullTextAggregatorId) => void;
  onCloseParent?: () => void;
}

export function ReaderFullTextPanel({
  paper,
  sourceProfile,
  ingestionReport,
  refreshingFullText,
  activeAggregatorAttempt,
  onRefreshFullText,
  onCloseParent,
}: ReaderFullTextPanelProps) {
  const { isEn, t } = useAppLanguage();
  const [traceOpen, setTraceOpen] = useState(false);
  const [altUrlOpen, setAltUrlOpen] = useState(false);
  const [altUrlInput, setAltUrlInput] = useState('');
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  const isSummaryOnly =
    paper.content_source === 'abstract_only' ||
    paper.content_source === 'rss_summary' ||
    paper.content_source === 'pubmed_abstract';
  const detectedKind =
    ingestionReport?.profile.kindLabel ?? sourceProfile?.kindLabel ?? t('学术文献', 'Paper');
  const statusSummary =
    ingestionReport?.summaryReason ??
    (isSummaryOnly
      ? t('当前仅开放摘要，可聚合检索开放全文或提取渲染正文', 'Summary only — fetch OA full text or extract rendered body')
      : t('已加载正文内容，可按需重新抓取或下载原文件', 'Full text loaded — refetch or download source PDF'));
  const hasBlocked = Boolean(ingestionReport?.paywallDetected || ingestionReport?.antiBotBlocked);
  const disc = ingestionReport?.discoveredIds;

  const directPdfHref = safeExternalHttpUrl(
    ingestionReport?.discoveredPdfUrl ?? paper.links.pdf_url,
  );
  const externalHref =
    directPdfHref ??
    safeExternalHttpUrl(
      paper.links.primary_url ??
        paper.links.arxiv_url ??
        paper.links.hf_url ??
        paper.links.github_repo,
    );

  const aggCfg = getFullTextAggregatorConfig();
  const inAppProviders = resolveAggregatorPriority(aggCfg).filter((pid) =>
    IN_APP_CAPABLE_AGGREGATORS.includes(pid),
  );
  const mirrorBundle = buildLegalOaMirrorSites(
    paper,
    disc,
    ingestionReport?.discoveredPdfUrl,
  );
  const nativeMirrorReady = isNativeInAppMirrorAvailable();
  const bestExtractUrl =
    ingestionReport?.discoveredPdfUrl ||
    mirrorBundle.international[0]?.url ||
    paper.links.primary_url ||
    '';
  const allMirrorTabs = [
    ...(paper.links.primary_url
      ? [
          {
            name: isEn ? 'Publisher' : '出版商原文',
            url: paper.links.primary_url,
            copyQueryOnTap: false,
          },
        ]
      : []),
    ...mirrorBundle.international,
    ...mirrorBundle.domestic,
  ].map((s) => ({
    name: 'nameEn' in s ? (isEn ? s.nameEn : s.name) : s.name,
    url: s.url,
    copyQueryOnTap: s.copyQueryOnTap,
  }));

  const copyMirrorQuery = (platformLabel?: string) => {
    const text = mirrorBundle.queryText;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    const msg = platformLabel
      ? isEn
        ? `Copied ${mirrorBundle.queryKind.toUpperCase()} for ${platformLabel}`
        : `已复制${mirrorBundle.queryKind === 'title' ? '标题' : mirrorBundle.queryKind.toUpperCase()}，前往 ${platformLabel} 粘贴直查`
      : isEn
        ? `Copied ${mirrorBundle.queryKind.toUpperCase()}`
        : '已复制检索词';
    setCopyFeedback(msg);
    setTimeout(() => {
      setCopyFeedback((prev) => (prev === msg ? null : prev));
    }, 2600);
  };

  const renderMirrorRow = (label: string, items: typeof mirrorBundle.international) => (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)] shrink-0">
        {label}
      </span>
      {items.map((site) => {
        const safeUrl = safeExternalHttpUrl(site.url);
        if (!safeUrl) return null;
        return (
          <a
            key={site.id}
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid={`reader-oa-mirror-${site.id}`}
            title={isEn ? site.hintEn : site.hint}
            onClick={(e) => {
              if (site.copyQueryOnTap) {
                copyMirrorQuery(isEn ? site.nameEn : site.name);
              }
              if (
                openInAppMirrorView({
                  url: site.url,
                  tabs: allMirrorTabs,
                  copyQuery: mirrorBundle.queryText,
                })
              ) {
                e.preventDefault();
                onCloseParent?.();
              }
            }}
            className={`sp-press inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
              site.directMatch
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]'
            }`}
          >
            <span>{isEn ? site.nameEn : site.name}</span>
            <ExternalLink className="w-2.5 h-2.5 opacity-75" />
          </a>
        );
      })}
    </div>
  );

  return (
    <div data-testid="reader-ingestion-panel" className="space-y-3 text-xs">
      {/* Status Summary Row */}
      <div
        className={`rounded-xl border px-3 py-2 space-y-2 ${
          !isSummaryOnly
            ? 'border-emerald-500/35 bg-emerald-500/8'
            : hasBlocked
              ? 'border-amber-500/40 bg-amber-500/8'
              : 'border-[var(--border)] bg-[var(--surface-muted)]/60'
        }`}
      >
        <div className="flex items-start gap-2">
          {!isSummaryOnly ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          ) : hasBlocked ? (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          ) : (
            <Radar className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
          )}
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text)] border border-[var(--border)]">
                {detectedKind}
              </span>
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                {isSummaryOnly ? t('仅摘要', 'Summary Only') : t('已获正文', 'Full Text')}
              </span>
            </div>
            <p className="text-[11px] leading-snug text-[var(--text-secondary)]">{statusSummary}</p>
          </div>
        </div>

        {/* Primary Action Strip */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {nativeMirrorReady && bestExtractUrl && (
            <button
              type="button"
              data-testid="reader-extract-dom-btn"
              onClick={() => {
                openInAppMirrorView({
                  url: bestExtractUrl,
                  tabs: allMirrorTabs,
                  copyQuery: mirrorBundle.queryText,
                });
                onCloseParent?.();
              }}
              className="sp-press inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white shadow-xs"
            >
              <Globe className="w-3 h-3" />
              <span>{t('内置载入提取正文与目录', 'Load & Extract Body+TOC')}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="reader-refresh-fulltext-btn"
            disabled={refreshingFullText}
            onClick={() => onRefreshFullText()}
            className="sp-press inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--btn-accent-text)] disabled:opacity-50"
          >
            {refreshingFullText ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <RefreshCw className="w-3 h-3" />
            )}
            <span>{refreshingFullText ? t('拉取中…', 'Fetching…') : t('智能重抓全文', 'Refetch Full Text')}</span>
          </button>

          {externalHref && (
            <a
              href={externalHref}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="reader-download-pdf-link"
              className="sp-press inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"
            >
              <Download className="w-3 h-3" />
              <span>{directPdfHref ? t('下载 PDF', 'PDF') : t('原站打开', 'Source')}</span>
            </a>
          )}

          <button
            type="button"
            data-testid="reader-alt-url-toggle"
            onClick={() => setAltUrlOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]"
          >
            <Link2 className="w-3 h-3" />
            <span>{t('贴镜像链接', 'Paste URL')}</span>
          </button>

          {ingestionReport && ingestionReport.attempts.length > 0 && (
            <button
              type="button"
              data-testid="reader-ingestion-trace-toggle"
              onClick={() => setTraceOpen((v) => !v)}
              className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[10.5px] font-medium text-[var(--text-secondary)]"
            >
              <span>{t(`链路(${ingestionReport.attempts.length})`, `Trace (${ingestionReport.attempts.length})`)}</span>
              {traceOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
          )}
        </div>
      </div>

      {/* Paste Mirror / PDF URL Form */}
      {altUrlOpen && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (altUrlInput.trim()) {
              onRefreshFullText(altUrlInput.trim());
              setAltUrlInput('');
              setAltUrlOpen(false);
            }
          }}
          className="flex items-center gap-1.5"
        >
          <input
            type="text"
            value={altUrlInput}
            onChange={(e) => setAltUrlInput(e.target.value)}
            data-testid="reader-alt-url-input"
            placeholder={t('粘贴 PDF / arXiv / PMC / DOI / GitHub 链接', 'Paste PDF / arXiv / PMC / DOI URL')}
            className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <button
            type="submit"
            data-testid="reader-alt-url-submit"
            disabled={refreshingFullText || !altUrlInput.trim()}
            className="shrink-0 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--btn-accent-text)] disabled:opacity-50"
          >
            {refreshingFullText ? t('解析中', 'Parsing') : t('导入', 'Import')}
          </button>
        </form>
      )}

      {/* In-App OA Aggregator Providers */}
      <div data-testid="reader-inapp-aggregators" className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-[var(--text)]">
            {t('App 内 OA 聚合直拉', 'In-App OA Aggregators')}
          </span>
          <Link
            to="/space?tab=sources"
            data-testid="reader-config-aggregators-link"
            onClick={() => onCloseParent?.()}
            className="text-[10.5px] font-semibold text-[var(--accent-text)] hover:underline shrink-0"
          >
            {isEn
              ? aggCfg.mode === 'auto_best'
                ? 'Auto-Best · Configure'
                : 'Custom · Configure'
              : aggCfg.mode === 'auto_best'
                ? '自动最佳 · 信息源配置'
                : '自定义 · 信息源配置'}
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {inAppProviders.map((pid) => {
            const desc = getAggregatorDescriptor(pid);
            const isBusy = refreshingFullText && activeAggregatorAttempt === pid;
            return (
              <button
                key={pid}
                type="button"
                disabled={refreshingFullText}
                data-testid={`reader-inapp-fetch-${pid}`}
                onClick={() => onRefreshFullText(undefined, pid)}
                className="sp-press inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/8 px-2 py-1 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300 hover:border-emerald-500 disabled:opacity-50"
                title={isEn ? desc.descEn : desc.descZh}
              >
                {isBusy ? (
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-2.5 h-2.5" />
                )}
                <span>{isEn ? desc.nameEn : desc.name.replace(/（.*?）/, '')}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Legal OA Mirrors */}
      <div
        data-testid="reader-oa-mirror-links"
        className="space-y-1.5 pt-2 border-t border-[var(--border)]/70"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] font-medium text-[var(--text-muted)]">
            {nativeMirrorReady
              ? t('内置打开开源镜像 → 点顶栏「提取正文与目录」', 'Open mirror in-app → tap "Extract Body+TOC"')
              : t('开源镜像站（支持 SCI 与国内公益库）', 'Open-Access Mirrors (SCI + CN OA)')}
          </span>
          <button
            type="button"
            data-testid="reader-oa-copy-query"
            onClick={() => copyMirrorQuery()}
            className="sp-press inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text)] shrink-0"
            title={mirrorBundle.queryText}
          >
            {copyFeedback ? (
              <Check className="w-2.5 h-2.5 text-emerald-500" />
            ) : (
              <Copy className="w-2.5 h-2.5" />
            )}
            <span>
              {isEn
                ? `Copy ${mirrorBundle.queryKind.toUpperCase()}`
                : `复制${mirrorBundle.queryKind === 'title' ? '标题' : mirrorBundle.queryKind.toUpperCase()}`}
            </span>
          </button>
        </div>

        {mirrorBundle.prioritizeChineseMedical ? (
          <>
            {renderMirrorRow(isEn ? 'SCI / OA' : 'SCI开源', mirrorBundle.international)}
            {renderMirrorRow(isEn ? 'CN Medical' : '中文/公益', mirrorBundle.domestic)}
          </>
        ) : (
          <>
            {renderMirrorRow(isEn ? 'Global OA' : '国际镜像', mirrorBundle.international)}
            {renderMirrorRow(isEn ? 'CN OA' : '国内公益', mirrorBundle.domestic)}
          </>
        )}

        {copyFeedback && (
          <p
            data-testid="reader-oa-copy-feedback"
            className="text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300"
          >
            {copyFeedback}
          </p>
        )}
      </div>

      {/* Collapsible Ingestion Diagnostic Trace */}
      {traceOpen && ingestionReport && (
        <div
          data-testid="reader-ingestion-trace"
          className="space-y-1.5 pt-2 border-t border-[var(--border)]/70 text-[11px]"
        >
          <div className="space-y-1">
            {ingestionReport.attempts.map((att, idx) => (
              <div
                key={`${att.strategy}-${idx}`}
                className="flex items-start justify-between gap-2 rounded-lg bg-[var(--surface-muted)]/70 px-2 py-1"
              >
                <div className="flex items-start gap-1.5 min-w-0">
                  <span
                    className={`font-mono font-bold shrink-0 ${
                      att.status === 'success'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : att.status === 'skipped'
                          ? 'text-[var(--text-muted)]'
                          : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {att.status === 'success' ? '✓' : att.status === 'skipped' ? '–' : '✗'}
                  </span>
                  <span className="font-medium text-[var(--text)] shrink-0">
                    {STRATEGY_LABELS[att.strategy] ?? att.strategy}
                  </span>
                  <span className="text-[var(--text-muted)] break-all">
                    {att.status === 'success' && att.charsExtracted
                      ? `${att.charsExtracted.toLocaleString()} 字`
                      : att.reason ?? ''}
                  </span>
                </div>
                <span className="font-mono text-[10px] text-[var(--text-muted)] shrink-0 tabular-nums">
                  {att.durationMs}ms
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
