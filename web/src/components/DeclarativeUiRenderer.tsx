import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, ArrowUpRight, ExternalLink, Play, Sparkles } from 'lucide-react';
import { sanitizeDeclarativeHttpUrl, type DeclarativeUiBlock } from '../studio';
import {
  ChartBlockView,
  DiagramFlowBlockView,
  ImageGalleryBlockView,
  MindmapBlockView,
  SvgCanvasBlockView,
} from './DiagramBlocksRenderer';

export interface DeclarativeUiRendererProps {
  blocks: DeclarativeUiBlock[];
  onOpenPaper?: (paperId: string) => void;
  onAction?: (action: {
    label: string;
    kind: 'feed_control' | 'navigate' | 'run_workflow';
    payload: Record<string, unknown>;
  }) => void;
  compact?: boolean;
}

class LabBlockErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): { hasError: boolean; message: string } {
    return { hasError: true, message: error.message || '实验视图渲染异常' };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Isolated by ErrorBoundary so main app never crashes
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="rounded-xl border border-[var(--tone-warn-border)] bg-[var(--tone-warn-bg)] px-3 py-2 text-xs text-[var(--tone-warn-text)] flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>实验视图渲染已被熔断隔离：{this.state.message}</span>
        </div>
      );
    }
    return this.props.children;
  }
}

function DeclarativeUiRendererInner({
  blocks,
  onOpenPaper,
  onAction,
  compact = false,
}: DeclarativeUiRendererProps) {
  if (!blocks || blocks.length === 0) return null;

  return (
    <div className={compact ? 'space-y-2' : 'space-y-2.5'}>
      {blocks.map((block, idx) => {
        if (block.type === 'metric_grid') {
          return (
            <div
              key={`mg-${idx}`}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5"
            >
              {block.title && (
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                  <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                  <span>{block.title}</span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {block.items.map((item, j) => {
                  const toneClass =
                    item.tone === 'good'
                      ? 'text-[var(--tone-good-text)]'
                      : item.tone === 'warn'
                        ? 'text-[var(--tone-warn-text)]'
                        : 'text-[var(--text)]';
                  return (
                    <div
                      key={`mgi-${j}`}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/70 px-2.5 py-2"
                    >
                      <div className="text-[10px] text-[var(--text-muted)] truncate">{item.label}</div>
                      <div className={`mt-0.5 text-sm font-bold tabular-nums ${toneClass}`}>
                        {item.value}
                      </div>
                      {item.delta && (
                        <div className="text-[10px] text-[var(--text-secondary)]">{item.delta}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        }

        if (block.type === 'comparison_table') {
          return (
            <div
              key={`ct-${idx}`}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5"
            >
              {block.title && (
                <div className="mb-2 text-[11px] font-semibold text-[var(--text-secondary)]">
                  {block.title}
                </div>
              )}
              <div className="overflow-x-auto -mx-1 px-1">
                <table className="w-full min-w-[340px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-[10px] text-[var(--text-muted)]">
                      {block.columns.map((col, cIdx) => (
                        <th key={`c-${cIdx}`} className="py-1.5 pr-2 font-medium whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr
                        key={`r-${rIdx}`}
                        onClick={() => row.paperId && onOpenPaper?.(row.paperId)}
                        className={`border-b border-[var(--border)]/50 last:border-b-0 ${
                          row.paperId && onOpenPaper
                            ? 'cursor-pointer hover:bg-[var(--accent-soft)] active:bg-[var(--accent-soft)]'
                            : ''
                        }`}
                      >
                        {row.cells.map((cell, cIdx) => (
                          <td
                            key={`cell-${cIdx}`}
                            className="py-1.5 pr-2 text-[var(--text)] align-top"
                          >
                            <span className={cIdx === 0 && row.paperId ? 'font-semibold text-[var(--accent-text)]' : ''}>
                              {cell}
                            </span>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        }

        if (block.type === 'paper_list') {
          return (
            <div
              key={`pl-${idx}`}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5"
            >
              {block.title && (
                <div className="mb-2 text-[11px] font-semibold text-[var(--text-secondary)]">
                  {block.title}
                </div>
              )}
              <div className="space-y-1.5">
                {block.items.map((item, iIdx) => (
                  <button
                    key={`pli-${iIdx}`}
                    type="button"
                    onClick={() => onOpenPaper?.(item.paperId)}
                    className="w-full text-left rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/60 px-2.5 py-2 hover:border-[var(--accent)]/60 active:scale-[0.99] transition-all"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text)] line-clamp-2">
                        {item.title}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {item.badge && (
                          <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-[var(--accent-soft)] text-[var(--accent-text)]">
                            {item.badge}
                          </span>
                        )}
                        {item.score !== undefined && (
                          <span className="text-[11px] font-mono font-semibold text-[var(--text-secondary)]">
                            {item.score.toFixed(1)}
                          </span>
                        )}
                        <ArrowUpRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      </div>
                    </div>
                    {item.subtitle && (
                      <p className="mt-1 text-[11px] text-[var(--text-secondary)] line-clamp-2">
                        {item.subtitle}
                      </p>
                    )}
                  </button>
                ))}
              </div>
            </div>
          );
        }

        if (block.type === 'callout_card') {
          const safeUrl = sanitizeDeclarativeHttpUrl(block.linkUrl);
          const toneStyle =
            block.tone === 'warning'
              ? 'border-[var(--tone-warn-border)] bg-[var(--tone-warn-bg)]'
              : block.tone === 'success'
                ? 'border-[var(--tone-good-border)] bg-[var(--tone-good-bg)]'
                : 'border-[var(--tone-info-border)] bg-[var(--tone-info-bg)]';
          return (
            <div key={`cc-${idx}`} className={`rounded-xl border p-2.5 ${toneStyle}`}>
              <div className="text-xs font-bold text-[var(--text)]">{block.title}</div>
              <p className="mt-1 text-xs text-[var(--text-secondary)] whitespace-pre-wrap">{block.body}</p>
              {safeUrl && (
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-text)] underline"
                >
                  <span>查看外链</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          );
        }

        if (block.type === 'action_bar') {
          return (
            <div
              key={`ab-${idx}`}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2"
            >
              {block.title && (
                <div className="mb-1.5 text-[10px] font-semibold text-[var(--text-muted)]">
                  {block.title}
                </div>
              )}
              <div className="flex flex-wrap gap-1.5">
                {block.actions.map((act, aIdx) => (
                  <button
                    key={`act-${aIdx}`}
                    type="button"
                    onClick={() => onAction?.(act)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-text)] hover:border-[var(--accent)] active:scale-95 transition-all"
                  >
                    <Play className="h-3 w-3" />
                    <span>{act.label}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        }

        if (block.type === 'mindmap') {
          return (
            <MindmapBlockView
              key={`mm-${idx}`}
              block={block}
              onOpenPaper={onOpenPaper}
            />
          );
        }

        if (block.type === 'diagram_flow') {
          return (
            <DiagramFlowBlockView
              key={`df-${idx}`}
              block={block}
              onOpenPaper={onOpenPaper}
            />
          );
        }

        if (block.type === 'chart') {
          return <ChartBlockView key={`ch-${idx}`} block={block} />;
        }

        if (block.type === 'svg_canvas') {
          return <SvgCanvasBlockView key={`sc-${idx}`} block={block} />;
        }

        if (block.type === 'image_gallery') {
          return <ImageGalleryBlockView key={`ig-${idx}`} block={block} />;
        }

        return null;
      })}
    </div>
  );
}

export function DeclarativeUiRenderer(props: DeclarativeUiRendererProps) {
  return (
    <LabBlockErrorBoundary>
      <DeclarativeUiRendererInner {...props} />
    </LabBlockErrorBoundary>
  );
}
