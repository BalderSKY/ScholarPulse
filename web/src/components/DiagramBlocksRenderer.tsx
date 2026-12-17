import { useMemo, useState, type ReactNode } from 'react';
import {
  BarChart3,
  Check,
  Download,
  ExternalLink,
  GitBranch,
  Image as ImageIcon,
  Maximize2,
  Network,
  PenTool,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  computeFlowLayout,
  computeMindmapLayout,
  exportChartToSvgXml,
  exportFlowToSvgXml,
  exportMindmapToSvgXml,
  sanitizeDeclarativeHttpUrl,
  serializeSvgCanvasToXml,
  type ChartBlock,
  type DiagramFlowBlock,
  type ImageGalleryBlock,
  type MindmapBlock,
  type SvgCanvasBlock,
  type SvgPrimitiveElement,
} from '../studio';
import { downloadTextFile } from '../lib/exportMarkdown';
import { ImageLightbox } from './ImageLightbox';

const CHART_PALETTE = ['#38bdf8', '#34d399', '#fbbf24', '#f472b6', '#a78bfa'];

function safeSlug(raw?: string): string {
  const base = (raw || 'diagram')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base || 'diagram';
}

function InteractiveSvgFrame({
  title,
  icon,
  badge,
  svgWidth,
  svgHeight,
  onExportSvg,
  footer,
  children,
}: {
  title: string;
  icon: ReactNode;
  badge: string;
  svgWidth: number;
  svgHeight: number;
  onExportSvg: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [exported, setExported] = useState(false);

  const handleExportClick = () => {
    onExportSvg();
    setExported(true);
    window.setTimeout(() => setExported(false), 1800);
  };

  const toolbar = (
    <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface-muted)]/80 px-2.5 py-1.5">
      <div className="flex items-center gap-1.5 min-w-0">
        {icon}
        <span className="text-[11px] font-bold text-[var(--text)] truncate">
          {title}
        </span>
        <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-mono font-semibold text-[var(--accent-text)]">
          {badge}
        </span>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.2) * 10) / 10))}
          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)] active:scale-90 transition-transform"
          title="缩小"
        >
          <ZoomOut className="h-3.5 w-3.5" />
        </button>
        <span className="text-[10px] font-mono text-[var(--text-muted)] w-8 text-center">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(2.4, Math.round((z + 0.2) * 10) / 10))}
          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)] active:scale-90 transition-transform"
          title="放大"
        >
          <ZoomIn className="h-3.5 w-3.5" />
        </button>
        {zoom !== 1 && (
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)] active:scale-90 transition-transform"
            title="重置缩放"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        )}
        <button
          type="button"
          onClick={handleExportClick}
          className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold active:scale-95 transition-all ${
            exported
              ? 'bg-[var(--tone-good-bg)] text-[var(--tone-good-text)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--accent-text)]'
          }`}
          title="导出 SVG"
        >
          {exported ? <Check className="h-3 w-3" /> : <Download className="h-3 w-3" />}
          <span>{exported ? '已导出' : 'SVG'}</span>
        </button>
        <button
          type="button"
          onClick={() => setFullscreen((v) => !v)}
          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--accent-text)] active:scale-90 transition-transform"
          title={fullscreen ? '退出全屏' : '全屏查看'}
        >
          {fullscreen ? <X className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  );

  const canvas = (
    <div
      className={
        fullscreen
          ? 'flex-1 overflow-auto p-4 bg-slate-950/95'
          : 'overflow-auto max-h-[360px] p-2 bg-slate-950/90'
      }
    >
      <div
        style={{
          width: `${Math.round(svgWidth * zoom)}px`,
          minWidth: '100%',
        }}
      >
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          width="100%"
          height={Math.round(svgHeight * zoom)}
          className="block mx-auto select-none"
          role="img"
          aria-label={title}
        >
          {children}
        </svg>
      </div>
    </div>
  );

  if (fullscreen) {
    return (
      <div
        className="fixed inset-0 z-50 flex flex-col bg-slate-950/98"
        data-testid="diagram-fullscreen-modal"
      >
        {toolbar}
        {canvas}
        {footer}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden shadow-xs">
      {toolbar}
      {canvas}
      {footer}
    </div>
  );
}

export function MindmapBlockView({
  block,
  onOpenPaper,
}: {
  block: MindmapBlock;
  onOpenPaper?: (paperId: string) => void;
}) {
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [selectedNote, setSelectedNote] = useState<{ label: string; note?: string; paperId?: string } | null>(null);

  const layout = useMemo(() => computeMindmapLayout(block, collapsedIds), [block, collapsedIds]);

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExport = () => {
    const xml = exportMindmapToSvgXml(block);
    downloadTextFile(`${safeSlug(block.title || block.root.label)}-mindmap.svg`, xml, 'image/svg+xml;charset=utf-8');
  };

  return (
    <InteractiveSvgFrame
      title={block.title || block.root.label}
      icon={<Network className="h-3.5 w-3.5 text-sky-400 shrink-0" />}
      badge="思维导图"
      svgWidth={layout.width}
      svgHeight={layout.height}
      onExportSvg={handleExport}
      footer={
        selectedNote ? (
          <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface-muted)]/70 px-2.5 py-1.5 text-[11px]">
            <div className="min-w-0 text-[var(--text-secondary)] truncate">
              <strong className="text-[var(--text)]">{selectedNote.label}</strong>
              {selectedNote.note ? `：${selectedNote.note}` : ''}
            </div>
            {selectedNote.paperId && onOpenPaper && (
              <button
                type="button"
                onClick={() => onOpenPaper(selectedNote.paperId!)}
                className="shrink-0 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-text)]"
              >
                打开论文
              </button>
            )}
          </div>
        ) : (
          <div className="border-t border-[var(--border)]/60 px-2.5 py-1 text-[10px] text-[var(--text-muted)]">
            点分支节点可折叠/展开 · 共 {layout.nodes.length} 个可见节点
          </div>
        )
      }
    >
      {layout.edges.map((edge) => (
        <path
          key={`${edge.fromId}-${edge.toId}`}
          d={edge.pathD}
          fill="none"
          stroke="#475569"
          strokeWidth={1.8}
        />
      ))}
      {layout.nodes.map((item) => {
        const hasChildren = Boolean(item.node.children && item.node.children.length > 0);
        const isCollapsed = collapsedIds.has(item.node.id);
        const fill =
          item.depth === 0
            ? '#0284c7'
            : item.node.tone === 'good'
              ? '#065f46'
              : item.node.tone === 'warn'
                ? '#78350f'
                : '#1e293b';
        const stroke =
          item.depth === 0
            ? '#38bdf8'
            : item.node.tone === 'good'
              ? '#34d399'
              : item.node.tone === 'warn'
                ? '#fbbf24'
                : '#475569';
        return (
          <g
            key={item.node.id}
            className="cursor-pointer"
            onClick={() => {
              if (hasChildren) toggleCollapse(item.node.id);
              if (item.node.note || item.node.paperId) {
                setSelectedNote({
                  label: item.node.label,
                  note: item.node.note,
                  paperId: item.node.paperId,
                });
              }
            }}
          >
            <rect
              x={item.x}
              y={item.y}
              width={item.width}
              height={item.height}
              rx={item.depth === 0 ? 12 : 8}
              fill={fill}
              stroke={stroke}
              strokeWidth={1.6}
            />
            <text
              x={item.x + item.width / 2}
              y={item.y + item.height / 2 + 4}
              fontSize={item.depth === 0 ? 12.5 : 11.5}
              fontWeight={item.depth === 0 ? 'bold' : 'normal'}
              textAnchor="middle"
              fill="#f8fafc"
            >
              {item.node.label.length > 20 ? `${item.node.label.slice(0, 19)}…` : item.node.label}
            </text>
            {hasChildren && (
              <g>
                <circle
                  cx={item.x + item.width}
                  cy={item.y + item.height / 2}
                  r={7.5}
                  fill="#0f172a"
                  stroke={stroke}
                  strokeWidth={1.3}
                />
                <text
                  x={item.x + item.width}
                  y={item.y + item.height / 2 + 3.5}
                  fontSize={10}
                  fontWeight="bold"
                  textAnchor="middle"
                  fill="#e2e8f0"
                >
                  {isCollapsed ? `+` : `−`}
                </text>
              </g>
            )}
          </g>
        );
      })}
    </InteractiveSvgFrame>
  );
}

export function DiagramFlowBlockView({
  block,
  onOpenPaper,
}: {
  block: DiagramFlowBlock;
  onOpenPaper?: (paperId: string) => void;
}) {
  const layout = useMemo(() => computeFlowLayout(block), [block]);
  const markerId = useMemo(() => `arrow-${Math.random().toString(36).slice(2, 8)}`, []);

  const handleExport = () => {
    const xml = exportFlowToSvgXml(block);
    downloadTextFile(`${safeSlug(block.title || 'flowchart')}.svg`, xml, 'image/svg+xml;charset=utf-8');
  };

  return (
    <InteractiveSvgFrame
      title={block.title || '架构流程图'}
      icon={<GitBranch className="h-3.5 w-3.5 text-violet-400 shrink-0" />}
      badge={block.direction === 'LR' ? '流程 · LR' : '流程 · TB'}
      svgWidth={layout.width}
      svgHeight={layout.height}
      onExportSvg={handleExport}
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
        </marker>
      </defs>
      {layout.edges.map((e, idx) => (
        <g key={`fe-${idx}`}>
          <path
            d={e.pathD}
            fill="none"
            stroke={e.edge.style === 'dashed' ? '#94a3b8' : '#38bdf8'}
            strokeWidth={1.7}
            strokeDasharray={e.edge.style === 'dashed' ? '5 4' : undefined}
            markerEnd={`url(#${markerId})`}
          />
          {e.edge.label && (
            <text
              x={e.labelX}
              y={e.labelY - 5}
              fontSize={10}
              textAnchor="middle"
              fill="#cbd5e1"
            >
              {e.edge.label}
            </text>
          )}
        </g>
      ))}
      {layout.nodes.map((item) => {
        const stroke =
          item.node.tone === 'good'
            ? '#34d399'
            : item.node.tone === 'warn'
              ? '#fbbf24'
              : '#38bdf8';
        const rx = item.node.shape === 'pill' ? 24 : item.node.shape === 'rect' ? 4 : 10;
        const cx = item.x + item.width / 2;
        const cy = item.y + item.height / 2;
        return (
          <g
            key={item.node.id}
            className={item.node.paperId && onOpenPaper ? 'cursor-pointer' : undefined}
            onClick={() => item.node.paperId && onOpenPaper?.(item.node.paperId)}
          >
            {item.node.shape === 'diamond' ? (
              <polygon
                points={`${cx},${item.y - 4} ${item.x + item.width + 4},${cy} ${cx},${item.y + item.height + 4} ${item.x - 4},${cy}`}
                fill="#1e293b"
                stroke={stroke}
                strokeWidth={1.6}
              />
            ) : (
              <rect
                x={item.x}
                y={item.y}
                width={item.width}
                height={item.height}
                rx={rx}
                fill="#1e293b"
                stroke={stroke}
                strokeWidth={1.6}
              />
            )}
            <text
              x={cx}
              y={item.y + (item.node.subtitle ? 22 : 31)}
              fontSize={11.5}
              fontWeight="bold"
              textAnchor="middle"
              fill="#f8fafc"
            >
              {item.node.label.length > 18 ? `${item.node.label.slice(0, 17)}…` : item.node.label}
            </text>
            {item.node.subtitle && (
              <text
                x={cx}
                y={item.y + 40}
                fontSize={9.5}
                textAnchor="middle"
                fill="#94a3b8"
              >
                {item.node.subtitle.length > 22
                  ? `${item.node.subtitle.slice(0, 21)}…`
                  : item.node.subtitle}
              </text>
            )}
          </g>
        );
      })}
    </InteractiveSvgFrame>
  );
}

export function ChartBlockView({ block }: { block: ChartBlock }) {
  const width = 560;
  const height = 264;
  const padL = 48;
  const padR = 20;
  const padT = 22;
  const padB = 42;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const allVals = block.series.flatMap((s) => s.values);
  const minVal = Math.min(0, ...allVals);
  const maxVal = Math.max(1, ...allVals);
  const span = maxVal - minVal || 1;
  const toY = (v: number) => padT + plotH - ((v - minVal) / span) * plotH;
  const stepX = plotW / Math.max(1, block.labels.length);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => minVal + span * t);

  const handleExport = () => {
    const xml = exportChartToSvgXml(block);
    downloadTextFile(`${safeSlug(block.title || 'chart')}.svg`, xml, 'image/svg+xml;charset=utf-8');
  };

  return (
    <InteractiveSvgFrame
      title={block.title || '数据图表'}
      icon={<BarChart3 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
      badge={block.chartType.toUpperCase()}
      svgWidth={width}
      svgHeight={height}
      onExportSvg={handleExport}
      footer={
        <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border)]/60 px-2.5 py-1.5 text-[10.5px] text-[var(--text-secondary)]">
          {block.series.map((s, idx) => (
            <span key={s.name} className="inline-flex items-center gap-1.5">
              <span
                className="inline-block h-2.5 w-2.5 rounded-xs"
                style={{ backgroundColor: s.color ?? CHART_PALETTE[idx % CHART_PALETTE.length] }}
              />
              <span>{s.name}</span>
            </span>
          ))}
        </div>
      }
    >
      {ticks.map((val, idx) => {
        const y = toY(val);
        return (
          <g key={`tk-${idx}`}>
            <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="#334155" strokeWidth={0.8} strokeDasharray="3 3" />
            <text x={padL - 6} y={y + 3.5} fontSize={9.5} textAnchor="end" fill="#94a3b8">
              {Number.isInteger(val) ? val : val.toFixed(1)}
            </text>
          </g>
        );
      })}
      <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="#64748b" strokeWidth={1.2} />
      <line x1={padL} y1={padT + plotH} x2={padL + plotW} y2={padT + plotH} stroke="#64748b" strokeWidth={1.2} />

      {block.labels.map((lbl, idx) => (
        <text
          key={`xl-${idx}`}
          x={padL + idx * stepX + stepX / 2}
          y={padT + plotH + 17}
          fontSize={10}
          textAnchor="middle"
          fill="#cbd5e1"
        >
          {lbl.length > 10 ? `${lbl.slice(0, 9)}…` : lbl}
        </text>
      ))}

      {block.series.map((s, sIdx) => {
        const color = s.color ?? CHART_PALETTE[sIdx % CHART_PALETTE.length]!;
        if (block.chartType === 'bar') {
          const groupW = stepX * 0.72;
          const barW = Math.max(8, groupW / block.series.length - 2);
          return (
            <g key={`sb-${sIdx}`}>
              {s.values.map((v, i) => {
                const bx = padL + i * stepX + (stepX - groupW) / 2 + sIdx * (barW + 2);
                const by = toY(v);
                const zeroY = toY(0);
                return (
                  <rect
                    key={`b-${i}`}
                    x={bx}
                    y={Math.min(by, zeroY)}
                    width={barW}
                    height={Math.max(2, Math.abs(zeroY - by))}
                    rx={3}
                    fill={color}
                  />
                );
              })}
            </g>
          );
        }
        const pts = s.values
          .map((v, i) => `${(padL + i * stepX + stepX / 2).toFixed(1)},${toY(v).toFixed(1)}`)
          .join(' ');
        return (
          <g key={`sl-${sIdx}`}>
            {block.chartType === 'line' && (
              <polyline points={pts} fill="none" stroke={color} strokeWidth={2.2} />
            )}
            {s.values.map((v, i) => (
              <circle
                key={`p-${i}`}
                cx={padL + i * stepX + stepX / 2}
                cy={toY(v)}
                r={4}
                fill={color}
                stroke="#0f172a"
                strokeWidth={1.2}
              />
            ))}
          </g>
        );
      })}
    </InteractiveSvgFrame>
  );
}

function renderSafeSvgPrimitive(el: SvgPrimitiveElement, idx: number): ReactNode {
  switch (el.tag) {
    case 'rect':
      return (
        <rect
          key={`svg-${idx}`}
          x={el.x}
          y={el.y}
          width={el.width}
          height={el.height}
          rx={el.rx}
          fill={el.fill ?? 'none'}
          stroke={el.stroke}
          strokeWidth={el.strokeWidth}
          opacity={el.opacity}
        />
      );
    case 'circle':
      return (
        <circle
          key={`svg-${idx}`}
          cx={el.cx}
          cy={el.cy}
          r={el.r}
          fill={el.fill ?? 'none'}
          stroke={el.stroke}
          strokeWidth={el.strokeWidth}
          opacity={el.opacity}
        />
      );
    case 'ellipse':
      return (
        <ellipse
          key={`svg-${idx}`}
          cx={el.cx}
          cy={el.cy}
          rx={el.rx}
          ry={el.ry}
          fill={el.fill ?? 'none'}
          stroke={el.stroke}
          strokeWidth={el.strokeWidth}
          opacity={el.opacity}
        />
      );
    case 'line':
      return (
        <line
          key={`svg-${idx}`}
          x1={el.x1}
          y1={el.y1}
          x2={el.x2}
          y2={el.y2}
          stroke={el.stroke ?? '#64748b'}
          strokeWidth={el.strokeWidth ?? 1.5}
          strokeDasharray={el.strokeDasharray}
          opacity={el.opacity}
        />
      );
    case 'polyline':
      return (
        <polyline
          key={`svg-${idx}`}
          points={el.points}
          fill={el.fill ?? 'none'}
          stroke={el.stroke ?? '#38bdf8'}
          strokeWidth={el.strokeWidth ?? 1.5}
          opacity={el.opacity}
        />
      );
    case 'polygon':
      return (
        <polygon
          key={`svg-${idx}`}
          points={el.points}
          fill={el.fill ?? 'none'}
          stroke={el.stroke}
          strokeWidth={el.strokeWidth}
          opacity={el.opacity}
        />
      );
    case 'path':
      return (
        <path
          key={`svg-${idx}`}
          d={el.d}
          fill={el.fill ?? 'none'}
          stroke={el.stroke}
          strokeWidth={el.strokeWidth}
          strokeDasharray={el.strokeDasharray}
          opacity={el.opacity}
        />
      );
    case 'text':
      return (
        <text
          key={`svg-${idx}`}
          x={el.x}
          y={el.y}
          fontSize={el.fontSize ?? 13}
          fontWeight={el.fontWeight ?? 'normal'}
          textAnchor={el.textAnchor ?? 'start'}
          fill={el.fill ?? '#f8fafc'}
          opacity={el.opacity}
        >
          {el.text}
        </text>
      );
  }
}

export function SvgCanvasBlockView({ block }: { block: SvgCanvasBlock }) {
  const handleExport = () => {
    const xml = serializeSvgCanvasToXml(block);
    downloadTextFile(`${safeSlug(block.title || 'vector-canvas')}.svg`, xml, 'image/svg+xml;charset=utf-8');
  };

  return (
    <InteractiveSvgFrame
      title={block.title || '安全矢量 SVG 画布'}
      icon={<PenTool className="h-3.5 w-3.5 text-amber-400 shrink-0" />}
      badge="SVG"
      svgWidth={block.width}
      svgHeight={block.height}
      onExportSvg={handleExport}
      footer={
        block.caption ? (
          <div className="border-t border-[var(--border)]/60 px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
            {block.caption}
          </div>
        ) : undefined
      }
    >
      {block.background && (
        <rect x={0} y={0} width={block.width} height={block.height} fill={block.background} />
      )}
      {block.elements.map((el, idx) => renderSafeSvgPrimitive(el, idx))}
    </InteractiveSvgFrame>
  );
}

export function ImageGalleryBlockView({ block }: { block: ImageGalleryBlock }) {
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5 shadow-xs">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
          <ImageIcon className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
          <span>{block.title || '联网配图画廊'}</span>
        </div>
        <span className="text-[10px] font-mono text-[var(--text-muted)]">
          {block.items.length} 张 · 点图放大
        </span>
      </div>
      <div className={`grid gap-2 ${block.items.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
        {block.items.map((item, idx) => {
          const safeSrcUrl = sanitizeDeclarativeHttpUrl(item.sourceUrl);
          const broken = Boolean(failedUrls[item.url]);
          return (
            <div
              key={`${item.url}-${idx}`}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/55 overflow-hidden flex flex-col"
            >
              {broken ? (
                <div className="h-32 flex flex-col items-center justify-center gap-1 px-2 text-center text-[10.5px] text-[var(--text-muted)]">
                  <ImageIcon className="h-5 w-5 opacity-50" />
                  <span className="line-clamp-2">{item.alt}</span>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[var(--accent-text)] underline"
                  >
                    原链打开
                  </a>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setLightbox({ src: item.url, alt: item.caption || item.alt })}
                  className="block w-full bg-slate-900/40 overflow-hidden active:opacity-90 transition-opacity"
                >
                  <img
                    src={item.url}
                    alt={item.alt}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={() => setFailedUrls((prev) => ({ ...prev, [item.url]: true }))}
                    className={`w-full object-contain bg-slate-950/50 ${
                      block.items.length === 1 ? 'max-h-72' : 'h-36'
                    }`}
                  />
                </button>
              )}
              <div className="p-2 space-y-1 text-[10.5px]">
                <div className="text-[var(--text)] font-medium line-clamp-2 leading-snug">
                  {item.caption || item.alt}
                </div>
                <div className="flex items-center justify-between gap-1 text-[9.5px] text-[var(--text-muted)]">
                  <span className="truncate">{item.sourceLabel || '公开配图'}</span>
                  {safeSrcUrl && (
                    <a
                      href={safeSrcUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 inline-flex items-center gap-0.5 font-semibold text-[var(--accent-text)] hover:underline"
                    >
                      <span>来源</span>
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
}
