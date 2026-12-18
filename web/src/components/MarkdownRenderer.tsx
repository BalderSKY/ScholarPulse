import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { Check, Copy, Loader2, Play, Quote, ZoomIn } from 'lucide-react';
import type { BilingualMode, ReaderFontSize } from '../types/paper';
import { safeUrlTransform } from '../lib/markdown';
import {
  formatReadableZhText,
  parseMarkdownBlocks,
  type MarkdownBlock,
} from '../lib/bilingual';
import { classifyVideoUrl, parseVideoBlock } from '../lib/mediaMarkdown';
import { copyTextToClipboard } from '../lib/exportMarkdown';
import { ImageLightbox } from './ImageLightbox';
import { MediaEmbedCard } from './MediaEmbedCard';

interface MarkdownRendererProps {
  markdown: string;
  /** Optional pre-parsed blocks from ReaderPage to avoid double-parsing large papers. */
  blocks?: readonly MarkdownBlock[];
  fontSize: ReaderFontSize;
  githubRepo?: string | null;
  bilingualMode?: BilingualMode;
  translations?: Record<string, string>;
  translatingHashes?: ReadonlySet<string>;
  onBlocksVisible?: (hashes: string[], priority?: 'viewport' | 'prefetch') => void;
  onQuickQuote?: (payload: { quote: string; quoteZh?: string; blockHash: string }) => void;
}

function extractNodeText(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(extractNodeText).join('');
  }
  if (children && typeof children === 'object' && 'props' in children) {
    const props = (children as { props?: { children?: ReactNode } }).props;
    return extractNodeText(props?.children);
  }
  return '';
}

function CodeBlock({ className, children }: { className?: string; children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const rawCode = extractNodeText(children).replace(/\n$/, '');
  const langMatch = className?.match(/language-([\w-]+)/);
  const language = langMatch ? langMatch[1] : 'code';

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(rawCode);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="my-4 w-full max-w-full rounded-xl overflow-hidden border border-[var(--border)]">
      <div
        className="flex items-center justify-between px-3 py-1.5 text-[11px] font-mono border-b border-white/10"
        style={{ backgroundColor: 'var(--code-bg)', color: 'var(--code-text)' }}
      >
        <span className="opacity-75 uppercase">{language}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/10 transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre
        className="m-0 p-3.5 overflow-x-auto max-w-full text-[12.5px] leading-relaxed font-mono"
        style={{ backgroundColor: 'var(--code-bg)', color: 'var(--code-text)' }}
      >
        <code className={className}>{rawCode}</code>
      </pre>
    </div>
  );
}

type MarkdownVariant = 'default' | 'bilingual_orig' | 'zh_hero';

const COMPACT_CITATION_RE =
  /^\[?\s*(?:\d+(?:\s*[-–,]\s*\d+)*|(?:Fig|Figs|Tab|Table|Eq|Eqs|Sec|Section|Algorithm|Alg)\.?\s*[\dA-Za-z.]+)\s*\]?$/i;

function stripHeadingSyntax(raw: string): { level: number; text: string } {
  const trimmed = raw.trim();
  const m = trimmed.match(/^(#{1,6})[\s\u3000]*([\s\S]+?)\s*#*\s*$/);
  if (!m) return { level: 2, text: trimmed };
  const text = m[2].replace(/^(?:#{1,6}[\s\u3000]*)+/, '').trim();
  return { level: m[1].length, text: text || m[2].trim() };
}

function dedupeLeadingSectionNumber(origHeading: string, zhHeading: string): string {
  const origNum = origHeading.match(/^(\d+(?:\.\d+)*)\.?[\s\u3000]+/);
  if (!origNum) return zhHeading;
  const escapedStem = origNum[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (
    zhHeading.replace(new RegExp(`^${escapedStem}(?:[\\.．、。:：\\s\\u3000]+)`), '').trim() ||
    zhHeading
  );
}

function escapeHeadingBlockTriggers(text: string): string {
  // WHY: ReactMarkdown inside an inline heading <span> would turn "1. Introduction" or "- Method"
  // into a block <ol>/<ul> and drop the leading number or break layout.
  return text
    .replace(/^(\d+)\.[\s\u3000]+/, '$1\\. ')
    .replace(/^([-*+])[\s\u3000]+/, '\\$1 ')
    .replace(/^>[\s\u3000]*/, '\\> ')
    .replace(/^(#{1,6})[\s\u3000]+/, '\\$1 ');
}

function shouldRenderInlineShort(block: MarkdownBlock, formattedZh?: string): boolean {
  if (!formattedZh) return false;
  if (block.kind !== 'paragraph') return false;
  const raw = block.raw.trim();
  const zh = formattedZh.trim();
  if (raw.includes('\n') || zh.includes('\n')) return false;
  if (raw.includes('$$') || raw.includes('![')) return false;
  return raw.length <= 85 && zh.length <= 68;
}

function createMarkdownComponents(
  onOpenImage: (img: { src: string; alt: string }) => void,
  stableHeadingId?: string,
  variant: MarkdownVariant = 'default',
) {
  const isZhHero = variant === 'zh_hero';
  const isBilingualOrig = variant === 'bilingual_orig';
  const secondaryHeadingStyle = isZhHero && !stableHeadingId;

  const bodyTextClass = isBilingualOrig
    ? 'text-[1.02em] leading-[1.82] text-[var(--reader-orig-text)]'
    : 'text-[1.02em] text-[var(--zh-text)] leading-[1.84] tracking-[0.012em]';

  const paragraphClass = isZhHero
    ? `my-2.5 first:mt-0 last:mb-0 ${bodyTextClass}`
    : isBilingualOrig
      ? `my-2.5 first:mt-0 last:mb-0 ${bodyTextClass}`
      : `my-3.5 ${bodyTextClass}`;

  const listSpacingClass = isBilingualOrig
    ? 'my-2 first:mt-0 last:mb-0 pl-5 space-y-1.5'
    : isZhHero
      ? 'my-2 first:mt-0 last:mb-0 pl-5 space-y-1.5'
      : 'my-3 pl-5 space-y-1.5';

  return {
    h1: ({ children }: { children?: ReactNode }) => (
      <h1
        className={
          secondaryHeadingStyle
            ? 'text-[1.08em] font-bold tracking-tight text-[var(--zh-text)] mt-0 mb-0 leading-snug'
            : 'text-xl font-bold tracking-tight text-[var(--zh-text)] mt-6 mb-3 leading-snug'
        }
      >
        {children}
      </h1>
    ),
    h2: ({ children }: { children?: ReactNode }) => (
      <h2
        className={
          secondaryHeadingStyle
            ? 'text-[1.02em] font-bold text-[var(--accent-text)] mt-0.5 mb-0 leading-snug'
            : 'scroll-mt-16 text-lg font-bold text-[var(--zh-text)] mt-7 mb-2 pb-1.5 border-b border-[var(--border)] leading-snug'
        }
      >
        {children}
      </h2>
    ),
    h3: ({ children }: { children?: ReactNode }) => (
      <h3
        className={
          secondaryHeadingStyle
            ? 'text-[0.98em] font-semibold text-[var(--accent-text)] mt-0.5 mb-0 leading-snug'
            : 'scroll-mt-16 text-[1.05em] font-semibold text-[var(--zh-text)] mt-5 mb-1.5 leading-snug'
        }
      >
        {children}
      </h3>
    ),
    p: ({ children }: { children?: ReactNode }) => <p className={paragraphClass}>{children}</p>,
    ul: ({ children }: { children?: ReactNode }) => (
      <ul className={`list-disc ${listSpacingClass} ${bodyTextClass}`}>{children}</ul>
    ),
    ol: ({ children }: { children?: ReactNode }) => (
      <ol className={`list-decimal ${listSpacingClass} ${bodyTextClass}`}>{children}</ol>
    ),
    li: ({ children }: { children?: ReactNode }) => (
      <li className={isBilingualOrig ? 'leading-[1.7]' : 'leading-[1.82]'}>{children}</li>
    ),
    strong: ({ children }: { children?: ReactNode }) => (
      <strong className={isBilingualOrig ? 'font-semibold text-[var(--text)]' : 'font-bold text-[var(--zh-text)]'}>
        {children}
      </strong>
    ),
    blockquote: ({ children }: { children?: ReactNode }) => (
      <blockquote
        className={
          isZhHero
            ? 'my-1.5 border-l-2 border-[var(--zh-rail)]/60 pl-3 py-0.5 text-[var(--zh-text)]'
            : 'my-3 border-l-4 border-[var(--accent)] bg-[var(--surface-muted)]/70 pl-3.5 pr-3 py-2 rounded-r-lg text-[var(--text-secondary)]'
        }
      >
        {children}
      </blockquote>
    ),
    a: ({ href, children }: { href?: string; children?: ReactNode }) => {
      const label = extractNodeText(children).trim();
      const isCompactCite = COMPACT_CITATION_RE.test(label);
      if (isCompactCite) {
        return (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-block rounded px-1 py-0 mx-0.5 text-[0.76em] font-mono font-medium no-underline align-baseline transition-opacity hover:opacity-80 ${
              isBilingualOrig
                ? 'bg-[var(--surface-muted)] text-[var(--text-muted)]'
                : 'bg-[var(--cite-bg)] text-[var(--cite-text)]'
            }`}
          >
            {children}
          </a>
        );
      }
      if (href && classifyVideoUrl(href)) {
        return (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--accent)]/45 bg-[var(--accent-soft)] px-2 py-0.5 mx-0.5 text-[0.84em] font-semibold text-[var(--accent-text)] no-underline hover:opacity-90 align-baseline"
          >
            <Play className="w-3 h-3 shrink-0" fill="currentColor" />
            <span>{label && !/^https?:\/\//i.test(label) ? label : '观看演示视频'}</span>
          </a>
        );
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--accent)] underline underline-offset-2 break-words hover:opacity-80"
        >
          {children}
        </a>
      );
    },
    pre: ({ children }: { children?: ReactNode }) => {
      const child = Array.isArray(children) ? children[0] : children;
      if (child && typeof child === 'object' && 'props' in child) {
        const props = (child as { props?: { className?: string; children?: ReactNode } }).props;
        return <CodeBlock className={props?.className}>{props?.children}</CodeBlock>;
      }
      return (
        <pre className="my-4 p-3.5 rounded-xl overflow-x-auto max-w-full bg-[var(--code-bg)] text-[var(--code-text)] text-xs font-mono">
          {children}
        </pre>
      );
    },
    code: ({ className, children }: { className?: string; children?: ReactNode }) => {
      const isBlock = Boolean(className?.includes('language-'));
      if (isBlock) {
        return <code className={className}>{children}</code>;
      }
      return (
        <code
          className="rounded px-1.5 py-0.5 text-[0.88em] font-mono break-all"
          style={{
            backgroundColor: 'var(--inline-code-bg)',
            color: 'var(--inline-code-text)',
          }}
        >
          {children}
        </code>
      );
    },
    table: ({ children }: { children?: ReactNode }) => (
      <div
        data-testid="markdown-table-wrapper"
        className="my-4 w-full max-w-full overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]"
      >
        <table className="w-max min-w-full border-collapse text-left text-[13px]">{children}</table>
      </div>
    ),
    thead: ({ children }: { children?: ReactNode }) => (
      <thead className="bg-[var(--surface-muted)] text-[var(--text)]">{children}</thead>
    ),
    th: ({ children }: { children?: ReactNode }) => (
      <th className="px-3 py-2 font-semibold border-b border-[var(--border)] whitespace-nowrap">
        {children}
      </th>
    ),
    td: ({ children }: { children?: ReactNode }) => (
      <td className="px-3 py-2 border-b border-[var(--border)]/60 text-[var(--text-secondary)] whitespace-nowrap">
        {children}
      </td>
    ),
    img: ({ src, alt }: { src?: string; alt?: string }) => {
      if (!src) return null;
      const isInlineBadge =
        /shields\.io|badgen\.net|trendshift\.io|komarev\.com|github\.com\/.*\/badge|avatars\.githubusercontent/i.test(
          src,
        );
      if (isInlineBadge) {
        return (
          <img
            src={src}
            alt={alt ?? ''}
            loading="lazy"
            className="inline-block max-h-6 w-auto align-middle mx-0.5 my-0.5 rounded"
          />
        );
      }
      return (
        <figure className="my-4">
          <button
            type="button"
            data-testid="markdown-image-trigger"
            onClick={() => onOpenImage({ src, alt: alt ?? '' })}
            className="group relative block w-full overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 text-left cursor-zoom-in"
          >
            <img
              src={src}
              alt={alt ?? ''}
              loading="lazy"
              className="w-full h-auto max-w-full block"
            />
            <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[11px] text-white opacity-90">
              <ZoomIn className="w-3 h-3" />
              点击放大
            </span>
          </button>
          {alt && (
            <figcaption className="mt-1.5 text-center text-xs text-[var(--text-muted)]">
              {alt}
            </figcaption>
          )}
        </figure>
      );
    },
    hr: () => <hr className="my-6 border-[var(--border)]" />,
  };
}

const REMARK_PLUGINS = [remarkGfm, remarkMath];
// WHY: Hoist plugin tuples to module constants so react-markdown never sees fresh array identities per render.
const REHYPE_PLUGINS: NonNullable<Parameters<typeof ReactMarkdown>[0]['rehypePlugins']> = [
  [rehypeKatex, { throwOnError: false, strict: false }],
];

type MarkdownComponentMap = ReturnType<typeof createMarkdownComponents>;

interface SharedMarkdownComponents {
  primary: MarkdownComponentMap;
  zhOnly: MarkdownComponentMap;
  bilingualOrig: MarkdownComponentMap;
  bilingualZh: MarkdownComponentMap;
  inlineOrig: MarkdownComponentMap;
  inlineZh: MarkdownComponentMap;
}

interface MarkdownBlockItemProps {
  block: MarkdownBlock;
  bilingualMode: BilingualMode;
  zh?: string;
  isTranslating: boolean;
  sharedComponents: SharedMarkdownComponents;
  onOpenImage: (img: { src: string; alt: string }) => void;
  onQuickQuote?: (payload: { quote: string; quoteZh?: string; blockHash: string }) => void;
}

const MarkdownBlockItem = memo(function MarkdownBlockItem({
  block,
  bilingualMode,
  zh,
  isTranslating,
  sharedComponents,
  onOpenImage,
  onQuickQuote,
}: MarkdownBlockItemProps) {
  // Only allocate per-block heading component maps when this block actually owns a headingId anchor.
  const headingPrimaryComponents = useMemo(
    () => (block.headingId ? createMarkdownComponents(onOpenImage, block.headingId, 'default') : null),
    [onOpenImage, block.headingId],
  );
  const headingZhOnlyComponents = useMemo(
    () =>
      block.headingId && bilingualMode === 'zh'
        ? createMarkdownComponents(onOpenImage, block.headingId, 'zh_hero')
        : null,
    [onOpenImage, block.headingId, bilingualMode],
  );
  const headingBilingualOrigComponents = useMemo(
    () =>
      block.headingId && bilingualMode !== 'original'
        ? createMarkdownComponents(onOpenImage, block.headingId, 'bilingual_orig')
        : null,
    [onOpenImage, block.headingId, bilingualMode],
  );

  const primaryComponents = headingPrimaryComponents ?? sharedComponents.primary;
  const zhOnlyComponents = headingZhOnlyComponents ?? sharedComponents.zhOnly;
  const bilingualOrigComponents = headingBilingualOrigComponents ?? sharedComponents.bilingualOrig;
  const bilingualZhComponents = sharedComponents.bilingualZh;
  const inlineOrigComponents = sharedComponents.inlineOrig;
  const inlineZhComponents = sharedComponents.inlineZh;

  const formattedZh = useMemo(() => {
    if (!zh) return undefined;
    const formatted = formatReadableZhText(zh, block.kind);
    return formatted || undefined;
  }, [zh, block.kind]);

  const canQuickQuote = Boolean(
    onQuickQuote &&
      block.translatable &&
      block.kind !== 'heading' &&
      !block.isMetadata &&
      block.raw.trim().length >= 16,
  );

  const quickQuoteButton = canQuickQuote ? (
    <button
      type="button"
      data-testid="paragraph-quote-btn"
      onClick={() =>
        onQuickQuote?.({
          quote: block.raw.trim(),
          quoteZh: formattedZh?.trim() || undefined,
          blockHash: block.hash,
        })
      }
      title="一键摘录本段到笔记中心"
      className="float-right ml-2 mb-1 inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--surface-muted)]/70 px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)] opacity-75 hover:opacity-100 hover:border-[var(--accent)] hover:text-[var(--accent-text)] active:scale-95 transition-colors"
    >
      <Quote className="w-2.5 h-2.5" />
      <span>摘录</span>
    </button>
  ) : null;

  if (block.kind === 'video') {
    const video = parseVideoBlock(block.raw);
    if (video) {
      return (
        <div className="px-2 sm:px-0">
          <MediaEmbedCard video={video} onOpenImage={onOpenImage} />
        </div>
      );
    }
  }

  if (bilingualMode === 'original' || !block.translatable) {
    const useQuietMeta = Boolean(block.isMetadata && block.kind !== 'heading');
    const cvClass = block.headingId ? 'scroll-mt-16' : 'cv-reader-block';
    return (
      <div
        id={block.headingId}
        data-block-meta={block.isMetadata ? 'true' : undefined}
        className={`min-w-0 max-w-full px-3 sm:px-0 ${cvClass} ${useQuietMeta ? 'my-2 opacity-80' : ''}`}
      >
        {quickQuoteButton}
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          urlTransform={safeUrlTransform}
          components={useQuietMeta ? bilingualOrigComponents : primaryComponents}
        >
          {block.raw}
        </ReactMarkdown>
      </div>
    );
  }

  if (bilingualMode === 'zh') {
    const cvClass = block.headingId ? 'scroll-mt-16' : 'cv-reader-block';
    return (
      <div
        id={block.headingId}
        data-block-hash={block.hash}
        className={`min-w-0 max-w-full px-3 sm:px-0 ${cvClass} ${block.kind === 'paragraph' ? (block.isContinuation ? 'my-3' : 'my-4') : ''}`}
      >
        {quickQuoteButton}
        {formattedZh ? (
          <div data-testid="bilingual-zh-block" className="min-w-0 max-w-full">
            <ReactMarkdown
              remarkPlugins={REMARK_PLUGINS}
              rehypePlugins={REHYPE_PLUGINS}
              urlTransform={safeUrlTransform}
              components={zhOnlyComponents}
            >
              {formattedZh}
            </ReactMarkdown>
          </div>
        ) : (
          <div className="min-w-0 max-w-full">
            <ReactMarkdown
              remarkPlugins={REMARK_PLUGINS}
              rehypePlugins={REHYPE_PLUGINS}
              urlTransform={safeUrlTransform}
              components={bilingualOrigComponents}
            >
              {block.raw}
            </ReactMarkdown>
            {isTranslating && (
              <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-[var(--accent)]">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>正在翻译本段...</span>
              </p>
            )}
          </div>
        )}
      </div>
    );
  }

  // bilingualMode === 'bilingual'
  const isHeading = block.kind === 'heading';
  if (isHeading && formattedZh) {
    const origH = stripHeadingSyntax(block.raw);
    const zhH = stripHeadingSyntax(formattedZh);
    const cleanZh = dedupeLeadingSectionNumber(origH.text, zhH.text);
    const headingClass =
      origH.level === 1
        ? 'text-xl font-bold tracking-tight text-[var(--zh-text)] mt-6 mb-3 leading-snug'
        : origH.level === 2
          ? 'scroll-mt-16 text-lg font-bold text-[var(--zh-text)] mt-7 mb-2 pb-1.5 border-b border-[var(--border)] leading-snug'
          : 'scroll-mt-16 text-[1.05em] font-semibold text-[var(--zh-text)] mt-5 mb-1.5 leading-snug';
    const HeadingTag = origH.level === 1 ? 'h1' : origH.level === 2 ? 'h2' : 'h3';
    return (
      <div
        id={block.headingId}
        data-block-hash={block.hash}
        data-testid="bilingual-pair"
        className="min-w-0 max-w-full px-3 sm:px-0 scroll-mt-16"
      >
        <HeadingTag className={headingClass}>
          <span data-testid="bilingual-orig-block">
            <ReactMarkdown
              remarkPlugins={REMARK_PLUGINS}
              rehypePlugins={REHYPE_PLUGINS}
              urlTransform={safeUrlTransform}
              components={inlineOrigComponents}
            >
              {escapeHeadingBlockTriggers(origH.text)}
            </ReactMarkdown>
          </span>
          {cleanZh && cleanZh.toLowerCase() !== origH.text.toLowerCase() && (
            <span
              data-testid="bilingual-zh-block"
              data-inline="true"
              className="ml-2 font-semibold text-[0.88em] text-[var(--accent-text)]"
            >
              ·{' '}
              <ReactMarkdown
                remarkPlugins={REMARK_PLUGINS}
                rehypePlugins={REHYPE_PLUGINS}
                urlTransform={safeUrlTransform}
                components={inlineZhComponents}
              >
                {escapeHeadingBlockTriggers(cleanZh)}
              </ReactMarkdown>
            </span>
          )}
        </HeadingTag>
      </div>
    );
  }

  if (shouldRenderInlineShort(block, formattedZh)) {
    return (
      <div
        data-block-hash={block.hash}
        data-testid="bilingual-pair"
        className="cv-reader-block my-2.5 px-3 sm:px-0 leading-[1.75] min-w-0 max-w-full"
      >
        <span
          data-testid="bilingual-orig-block"
          className="text-[1.0em] font-medium text-[var(--reader-orig-text)]"
        >
          <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={REHYPE_PLUGINS}
            urlTransform={safeUrlTransform}
            components={inlineOrigComponents}
          >
            {block.raw}
          </ReactMarkdown>
        </span>
        <span className="mx-1.5 font-mono text-[var(--accent)] opacity-75">·</span>
        <span
          data-testid="bilingual-zh-block"
          data-inline="true"
          className="text-[1.0em] font-medium text-[var(--zh-text)]"
        >
          <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={REHYPE_PLUGINS}
            urlTransform={safeUrlTransform}
            components={inlineZhComponents}
          >
            {formattedZh!}
          </ReactMarkdown>
        </span>
      </div>
    );
  }

  return (
    <div
      id={block.headingId}
      data-block-hash={block.hash}
      data-testid="bilingual-pair"
      className={`min-w-0 max-w-full ${block.headingId ? 'scroll-mt-16' : 'cv-reader-block'} ${
        isHeading ? 'mt-5 mb-2' : block.isContinuation ? 'mt-2.5 mb-3.5' : 'mt-3.5 mb-4.5'
      }`}
    >
      <div
        data-testid="bilingual-orig-block"
        className={
          isHeading
            ? 'px-3 sm:px-0'
            : 'w-full rounded-none sm:rounded-r-xl sm:rounded-l-[4px] border-t border-b border-r-0 sm:border-r border-[var(--orig-outline)] border-l-[3px] border-l-[var(--orig-rail)] bg-[var(--orig-surface)] px-3 py-2.5 sm:px-4 text-[1.02em] text-[var(--reader-orig-text)] shadow-xs min-w-0 max-w-full mb-1.5'
        }
      >
        {quickQuoteButton}
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          urlTransform={safeUrlTransform}
          components={isHeading ? primaryComponents : bilingualOrigComponents}
        >
          {block.raw}
        </ReactMarkdown>
      </div>
      {formattedZh ? (
        <div
          data-testid="bilingual-zh-block"
          className="w-full rounded-none sm:rounded-r-xl sm:rounded-l-[4px] border-t border-b border-r-0 sm:border-r border-[var(--zh-outline)] border-l-[3px] border-l-[var(--zh-rail)] bg-[var(--zh-surface)] px-3 py-2.5 sm:px-4 text-[1.02em] text-[var(--zh-text)] shadow-xs min-w-0 max-w-full"
        >
          <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={REHYPE_PLUGINS}
            urlTransform={safeUrlTransform}
            components={bilingualZhComponents}
          >
            {formattedZh}
          </ReactMarkdown>
        </div>
      ) : isTranslating ? (
        <div className="mt-1 mb-2 mx-2.5 sm:mx-0 flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/60 px-3 py-1.5 text-xs text-[var(--text-muted)]">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
          <span>正在翻译本段（公式、代码与引用自动保护）...</span>
        </div>
      ) : null}
    </div>
  );
});

export const MarkdownRenderer = memo(function MarkdownRenderer({
  markdown,
  blocks: preParsedBlocks,
  fontSize,
  githubRepo,
  bilingualMode = 'original',
  translations = {},
  translatingHashes,
  onBlocksVisible,
  onQuickQuote,
}: MarkdownRendererProps) {
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onBlocksVisibleRef = useRef(onBlocksVisible);
  onBlocksVisibleRef.current = onBlocksVisible;
  const blocks = useMemo(
    () => preParsedBlocks ?? parseMarkdownBlocks(markdown, githubRepo),
    [preParsedBlocks, markdown, githubRepo],
  );

  const handleOpenImage = useCallback((img: { src: string; alt: string }) => {
    setLightboxImage(img);
  }, []);

  const sharedComponents = useMemo<SharedMarkdownComponents>(() => {
    const primary = createMarkdownComponents(handleOpenImage, undefined, 'default');
    const zhOnly = createMarkdownComponents(handleOpenImage, undefined, 'zh_hero');
    const bilingualOrig = createMarkdownComponents(handleOpenImage, undefined, 'bilingual_orig');
    const bilingualZh = zhOnly;
    const inlineOverrides = {
      p: ({ children }: { children?: ReactNode }) => <>{children}</>,
      h1: ({ children }: { children?: ReactNode }) => <>{children}</>,
      h2: ({ children }: { children?: ReactNode }) => <>{children}</>,
      h3: ({ children }: { children?: ReactNode }) => <>{children}</>,
      h4: ({ children }: { children?: ReactNode }) => <>{children}</>,
      ol: ({ children }: { children?: ReactNode }) => <>{children}</>,
      ul: ({ children }: { children?: ReactNode }) => <>{children}</>,
      li: ({ children }: { children?: ReactNode }) => <>{children}</>,
      blockquote: ({ children }: { children?: ReactNode }) => <>{children}</>,
    };
    const inlineOrig = {
      ...bilingualOrig,
      ...inlineOverrides,
    };
    const inlineZh = {
      ...bilingualZh,
      ...inlineOverrides,
    };
    return { primary, zhOnly, bilingualOrig, bilingualZh, inlineOrig, inlineZh };
  }, [handleOpenImage]);

  // Dual-tier IntersectionObserver:
  // 1) Immediate viewport observer -> 'viewport' urgent priority (preempts stale background batches)
  // 2) Wide lookahead observer -> 'prefetch' background priority so scrolling hits warm cache
  useEffect(() => {
    if (bilingualMode === 'original' || !onBlocksVisibleRef.current) return;
    const root = containerRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;

    const elements = Array.from(root.querySelectorAll<HTMLElement>('[data-block-hash]'));
    if (elements.length === 0) return;

    const viewportObserver = new IntersectionObserver(
      (entries) => {
        const visible: string[] = [];
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const hash = (entry.target as HTMLElement).dataset.blockHash;
            if (hash) visible.push(hash);
          }
        }
        if (visible.length > 0) {
          onBlocksVisibleRef.current?.(visible, 'viewport');
        }
      },
      { rootMargin: '80px 0px 180px 0px', threshold: 0.01 },
    );

    const prefetchObserver = new IntersectionObserver(
      (entries) => {
        const nearby: string[] = [];
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const hash = (entry.target as HTMLElement).dataset.blockHash;
            if (hash) nearby.push(hash);
          }
        }
        if (nearby.length > 0) {
          onBlocksVisibleRef.current?.(nearby, 'prefetch');
        }
      },
      { rootMargin: '700px 0px 1100px 0px', threshold: 0.01 },
    );

    for (const el of elements) {
      viewportObserver.observe(el);
      prefetchObserver.observe(el);
    }
    return () => {
      viewportObserver.disconnect();
      prefetchObserver.disconnect();
    };
  }, [bilingualMode, blocks]);

  return (
    <>
      <div
        ref={containerRef}
        data-testid="reader-markdown"
        data-font-size={fontSize}
        data-bilingual-mode={bilingualMode}
        className="reader-prose min-w-0 max-w-full space-y-1"
      >
        {blocks.map((block) => (
          <MarkdownBlockItem
            key={`${block.index}-${block.hash}`}
            block={block}
            bilingualMode={bilingualMode}
            zh={block.translatable ? translations[block.hash] : undefined}
            isTranslating={Boolean(translatingHashes?.has(block.hash))}
            sharedComponents={sharedComponents}
            onOpenImage={handleOpenImage}
            onQuickQuote={onQuickQuote}
          />
        ))}
      </div>

      {lightboxImage && (
        <ImageLightbox
          src={lightboxImage.src}
          alt={lightboxImage.alt}
          onClose={() => setLightboxImage(null)}
        />
      )}
    </>
  );
});
