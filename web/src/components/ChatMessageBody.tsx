import { memo, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { Brain, Check, ChevronDown, ChevronRight, Code2, Copy, Eye, Loader2 } from 'lucide-react';
import { safeUrlTransform } from '../lib/markdown';
import { copyTextToClipboard } from '../lib/exportMarkdown';
import { splitInlineThinkBlocks } from '../lib/chatSessions';
import {
  parseDeclarativeUiFence,
  parseMermaidFence,
  parseSafeSvgMarkup,
  type DeclarativeUiBlock,
} from '../studio';
import { DeclarativeUiRenderer } from './DeclarativeUiRenderer';
import { ImageLightbox } from './ImageLightbox';

const CHAT_REMARK_PLUGINS = [remarkGfm, remarkMath];
const CHAT_REHYPE_PLUGINS = [[rehypeKatex, { throwOnError: false, strict: false }] as never];

function extractCodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractCodeText).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: ReactNode } }).props;
    return extractCodeText(props?.children);
  }
  return '';
}

function ChatInlineImage({ src, alt }: { src?: string; alt?: string }) {
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  if (!src) return null;
  if (broken) {
    return (
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        className="my-1.5 inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--accent)] underline"
      >
        <span>查看图片：{alt || src.slice(0, 40)}</span>
      </a>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="my-2 block max-w-full overflow-hidden rounded-xl border border-[var(--border)] bg-slate-950/40"
      >
        <img
          src={src}
          alt={alt || '图片'}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="max-h-64 w-auto max-w-full object-contain"
        />
      </button>
      {open && <ImageLightbox src={src} alt={alt || '图片'} onClose={() => setOpen(false)} />}
    </>
  );
}

function FencedCodeBlock({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const langMatch = className?.match(/language-([a-zA-Z0-9_+#.-]+)/);
  const language = langMatch?.[1] ?? 'code';
  const lowerLang = language.toLowerCase();
  const rawCode = extractCodeText(children).replace(/\n$/, '');

  const parsedBlocks = useMemo<DeclarativeUiBlock[]>(() => {
    if (lowerLang === 'scholarpulse-ui' || lowerLang === 'studio-ui' || lowerLang === 'mindmap') {
      return parseDeclarativeUiFence(rawCode);
    }
    if (lowerLang === 'mermaid') {
      const b = parseMermaidFence(rawCode);
      return b ? [b] : [];
    }
    if (lowerLang === 'svg' || lowerLang === 'xml+svg') {
      const b = parseSafeSvgMarkup(rawCode);
      return b ? [b] : [];
    }
    return [];
  }, [lowerLang, rawCode]);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(rawCode);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  if (parsedBlocks.length > 0 && !showSource) {
    return (
      <div className="my-2 space-y-1.5">
        <DeclarativeUiRenderer blocks={parsedBlocks} compact />
        <div className="flex items-center justify-end gap-2 text-[10px] text-[var(--text-muted)]">
          <button
            type="button"
            onClick={() => setShowSource(true)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
          >
            <Code2 className="w-3 h-3" />
            <span>查看 {language} 源码</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-[var(--surface-muted)] hover:text-[var(--accent)]"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? '已复制' : '复制源码'}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--code-bg,rgba(15,23,42,0.06))]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)]/80 px-2.5 py-1 text-[10.5px]">
        <span className="font-mono font-semibold uppercase tracking-wide text-[var(--text-muted)]">
          {language}
        </span>
        <div className="flex items-center gap-1.5">
          {parsedBlocks.length > 0 && (
            <button
              type="button"
              onClick={() => setShowSource(false)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--accent)] hover:bg-[var(--surface-muted)] transition-colors"
            >
              <Eye className="w-3 h-3" />
              <span>图表预览</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--accent)] transition-colors"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-emerald-500" />
                <span className="text-emerald-600">已复制</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>复制</span>
              </>
            )}
          </button>
        </div>
      </div>
      <pre className="overflow-x-auto px-3 py-2.5 text-[11.5px] leading-relaxed font-mono text-[var(--text)]">
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

const CHAT_MD_COMPONENTS: Components = {
  p: ({ children }) => <p className="my-1.5 leading-relaxed break-words">{children}</p>,
  h1: ({ children }) => <h1 className="mt-2.5 mb-1 text-[15px] font-bold text-[var(--text)]">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-2.5 mb-1 text-[14px] font-bold text-[var(--text)]">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-2 mb-1 text-[13px] font-semibold text-[var(--text)]">{children}</h3>,
  ol: ({ children }) => (
    <ol className="my-1.5 list-decimal list-outside pl-5 space-y-1">{children}</ol>
  ),
  ul: ({ children }) => (
    <ul className="my-1.5 list-disc list-outside pl-5 space-y-1">{children}</ul>
  ),
  li: ({ children }) => <li className="leading-relaxed break-words">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 rounded-r-lg border-l-2 border-[var(--accent)]/60 bg-[var(--surface)]/75 px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)]">
      {children}
    </blockquote>
  ),
  img: ({ src, alt }) => <ChatInlineImage src={src} alt={alt} />,
  pre: ({ children }) => {
    const child = Array.isArray(children) ? children[0] : children;
    if (child && typeof child === 'object' && 'props' in child) {
      const codeProps = (child as { props?: { className?: string; children?: ReactNode } }).props;
      return <FencedCodeBlock className={codeProps?.className}>{codeProps?.children}</FencedCodeBlock>;
    }
    return <FencedCodeBlock>{children}</FencedCodeBlock>;
  },
  code: ({ className, children }) => (
    <code
      className={
        className
          ? `${className} font-mono text-[11.5px]`
          : 'rounded bg-[var(--inline-code-bg)] px-1 py-0.5 text-[11.5px] font-mono text-[var(--inline-code-text)] break-words'
      }
    >
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto rounded-lg border border-[var(--border)]">
      <table className="w-full border-collapse text-[11.5px]">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-[var(--surface)] text-[var(--text-secondary)]">{children}</thead>
  ),
  th: ({ children }) => (
    <th className="border-b border-[var(--border)] px-2.5 py-1.5 text-left font-semibold whitespace-nowrap">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-[var(--border)]/60 px-2.5 py-1.5 align-top">{children}</td>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-[var(--accent-text)] underline decoration-[var(--accent)]/50 underline-offset-2 hover:text-[var(--accent)]"
    >
      {children}
    </a>
  ),
  hr: () => <hr className="my-2.5 border-[var(--border)]" />,
  strong: ({ children }) => <strong className="font-bold text-[var(--text)]">{children}</strong>,
};

export interface ChatMessageBodyProps {
  content: string;
  reasoning?: string;
  streaming?: boolean;
}

export const ChatMessageBody = memo(function ChatMessageBody({
  content,
  reasoning,
  streaming = false,
}: ChatMessageBodyProps) {
  const parsed = splitInlineThinkBlocks(content);
  const mergedReasoning = [reasoning?.trim() ?? '', parsed.inlineReasoning]
    .filter(Boolean)
    .join('\n\n');
  const isActivelyThinking =
    streaming && (parsed.isThinkingOpen || (Boolean(mergedReasoning) && !parsed.content.trim()));
  const [reasoningOpen, setReasoningOpen] = useState(false);

  const showReasoningBody = reasoningOpen || isActivelyThinking;

  return (
    <div className="min-w-0 space-y-2">
      {mergedReasoning && (
        <div
          data-testid="chat-reasoning-block"
          className="rounded-xl border border-violet-500/30 bg-violet-500/5 overflow-hidden text-[11.5px]"
        >
          <button
            type="button"
            onClick={() => setReasoningOpen((v) => !v)}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-violet-500/10 transition-colors"
          >
            <span className="inline-flex items-center gap-1.5 font-medium text-violet-600 dark:text-violet-300">
              {isActivelyThinking ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <Brain className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>
                {isActivelyThinking
                  ? `深度思考中 (${mergedReasoning.length} 字)...`
                  : `已深度思考 (${mergedReasoning.length} 字)`}
              </span>
            </span>
            {showReasoningBody ? (
              <ChevronDown className="w-3.5 h-3.5 text-violet-500 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-violet-500 shrink-0" />
            )}
          </button>
          {showReasoningBody && (
            <div className="sp-panel-expand border-t border-violet-500/20 px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap max-h-56 overflow-y-auto">
              {mergedReasoning}
            </div>
          )}
        </div>
      )}

      <div className="max-w-none break-words text-[13px] leading-relaxed text-[var(--text)]">
        {parsed.content ? (
          <ReactMarkdown
            remarkPlugins={CHAT_REMARK_PLUGINS}
            rehypePlugins={CHAT_REHYPE_PLUGINS}
            urlTransform={safeUrlTransform}
            components={CHAT_MD_COMPONENTS}
          >
            {parsed.content}
          </ReactMarkdown>
        ) : streaming ? (
          <span className="inline-flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1" aria-hidden="true">
              <span className="sp-typing-dot h-1.5 w-1.5 rounded-full bg-[var(--accent)]" style={{ animationDelay: '0ms' }} />
              <span className="sp-typing-dot h-1.5 w-1.5 rounded-full bg-[var(--accent)]" style={{ animationDelay: '150ms' }} />
              <span className="sp-typing-dot h-1.5 w-1.5 rounded-full bg-[var(--accent)]" style={{ animationDelay: '300ms' }} />
            </span>
            <span>{isActivelyThinking ? '思考中，即将输出回答...' : '正在生成回复...'}</span>
          </span>
        ) : null}
        {streaming && parsed.content && (
          <span
            aria-hidden="true"
            className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-[var(--accent)] animate-pulse rounded-xs"
          />
        )}
      </div>
    </div>
  );
});
