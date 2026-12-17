import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ArrowDownUp, Check, Maximize2, Sparkles, ZoomIn, ZoomOut } from 'lucide-react';
import type { KnowledgeEdge, KnowledgeNode } from '../types/paper';
import { computeTreeLayout, type TreeDirection } from '../lib/treeLayout';
import { computeReadyNodeIds } from '../lib/prereqAgent';

interface BezierMapCanvasProps {
  nodes: KnowledgeNode[];
  edges: KnowledgeEdge[];
  masteredNodeIds: string[];
  selectedNodeId: string | null;
  direction: TreeDirection;
  onToggleDirection: () => void;
  onSelectNode: (node: KnowledgeNode) => void;
}

function collectRelatedNodeIds(
  selectedId: string | null,
  edges: KnowledgeEdge[],
): Set<string> | null {
  if (!selectedId) return null;
  const related = new Set<string>([selectedId]);

  // Traverse upstream (prerequisites)
  const upQueue = [selectedId];
  while (upQueue.length > 0) {
    const cur = upQueue.pop()!;
    for (const e of edges) {
      if (e.to === cur && !related.has(e.from)) {
        related.add(e.from);
        upQueue.push(e.from);
      }
    }
  }
  // Traverse downstream (dependents toward target)
  const downQueue = [selectedId];
  while (downQueue.length > 0) {
    const cur = downQueue.pop()!;
    for (const e of edges) {
      if (e.from === cur && !related.has(e.to)) {
        related.add(e.to);
        downQueue.push(e.to);
      }
    }
  }
  return related;
}

export function BezierMapCanvas({
  nodes,
  edges,
  masteredNodeIds,
  selectedNodeId,
  direction,
  onToggleDirection,
  onSelectNode,
}: BezierMapCanvasProps) {
  const layout = useMemo(
    () => computeTreeLayout(nodes, edges, direction),
    [nodes, edges, direction],
  );
  const masteredSet = useMemo(() => new Set(masteredNodeIds), [masteredNodeIds]);
  const readySet = useMemo(
    () => computeReadyNodeIds(nodes, edges, masteredNodeIds),
    [nodes, edges, masteredNodeIds],
  );
  const relatedSet = useMemo(
    () => collectRelatedNodeIds(selectedNodeId, edges),
    [selectedNodeId, edges],
  );

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(0.68);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  // Multi-pointer tracking for single-finger pan + two-finger pinch-to-zoom
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const gestureRef = useRef<{
    moved: boolean;
    panStartX: number;
    panStartY: number;
    originPanX: number;
    originPanY: number;
    pinchStartDist: number;
    pinchStartScale: number;
  }>({
    moved: false,
    panStartX: 0,
    panStartY: 0,
    originPanX: 0,
    originPanY: 0,
    pinchStartDist: 0,
    pinchStartScale: 0.68,
  });

  const fitToView = useCallback(() => {
    const el = viewportRef.current;
    if (!el) {
      setScale(0.68);
      setPan({ x: 0, y: 0 });
      return;
    }
    const vw = Math.max(300, el.clientWidth - 20);
    const vh = Math.max(340, el.clientHeight - 20);
    const nextScale = Math.max(0.38, Math.min(1.0, Math.min(vw / layout.width, vh / layout.height)));
    setScale(Number(nextScale.toFixed(2)));
    setPan({ x: 0, y: 0 });
  }, [layout.width, layout.height]);

  useEffect(() => {
    fitToView();
  }, [fitToView]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const pts = Array.from(pointersRef.current.values());
    if (pts.length === 1) {
      gestureRef.current.moved = false;
      gestureRef.current.panStartX = e.clientX;
      gestureRef.current.panStartY = e.clientY;
      gestureRef.current.originPanX = pan.x;
      gestureRef.current.originPanY = pan.y;
    } else if (pts.length === 2) {
      gestureRef.current.moved = true;
      gestureRef.current.pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      gestureRef.current.pinchStartScale = scale;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if pointer already released
      }
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = Array.from(pointersRef.current.values());

    if (pts.length === 2 && gestureRef.current.pinchStartDist > 10) {
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const ratio = dist / gestureRef.current.pinchStartDist;
      const next = Math.max(0.35, Math.min(1.8, gestureRef.current.pinchStartScale * ratio));
      setScale(Number(next.toFixed(2)));
      return;
    }

    if (pts.length === 1) {
      const dx = e.clientX - gestureRef.current.panStartX;
      const dy = e.clientY - gestureRef.current.panStartY;
      if (!gestureRef.current.moved && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
        gestureRef.current.moved = true;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
      if (gestureRef.current.moved) {
        setPan({
          x: gestureRef.current.originPanX + dx,
          y: gestureRef.current.originPanY + dy,
        });
      }
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    const pts = Array.from(pointersRef.current.values());
    if (pts.length === 1) {
      gestureRef.current.panStartX = pts[0].x;
      gestureRef.current.panStartY = pts[0].y;
      gestureRef.current.originPanX = pan.x;
      gestureRef.current.originPanY = pan.y;
    }
  };

  const handleZoomIn = () => setScale((s) => Math.min(1.8, Number((s + 0.16).toFixed(2))));
  const handleZoomOut = () => setScale((s) => Math.max(0.35, Number((s - 0.16).toFixed(2))));

  return (
    <div className="relative w-full max-w-full rounded-2xl tac-panel overflow-hidden">
      {/* Top Holographic Accent Rail */}
      <div className="h-[2px] w-full bg-gradient-to-r from-[var(--accent)] via-purple-500 to-amber-400" />

      {/* Canvas Zoom & Direction Controls */}
      <div className="absolute top-3 right-2.5 z-10 flex items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)]/95 p-1 shadow-lg backdrop-blur-sm">
        <button
          type="button"
          data-testid="map-direction-toggle"
          aria-label="切换视角方向"
          title={direction === 'learning_flow' ? '当前：基础→目标（点此切为目标置顶）' : '当前：目标置顶反推（点此切为学习流）'}
          onClick={onToggleDirection}
          className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
        >
          <ArrowDownUp className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          data-testid="map-zoom-out"
          aria-label="缩小画布"
          onClick={handleZoomOut}
          className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="px-1 text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          data-testid="map-zoom-in"
          aria-label="放大画布"
          onClick={handleZoomIn}
          className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          data-testid="map-reset-view"
          aria-label="自适应居中"
          onClick={fitToView}
          className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Hint badge */}
      <div className="absolute top-3 left-2.5 z-10 rounded-md border border-[var(--accent)]/40 bg-[var(--surface-elevated)]/90 px-2 py-0.5 text-[10px] font-mono font-semibold text-[var(--accent-text)]">
        SKILL TREE · 拖拽 / 双指缩放 / 点节点下钻
      </div>

      {/* Interactive Pan/Zoom Viewport */}
      <div
        ref={viewportRef}
        data-testid="bezier-map-viewport"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="w-full h-[400px] sm:h-[460px] overflow-hidden touch-none select-none cursor-grab active:cursor-grabbing flex items-center justify-center tac-grid-bg"
      >
        <svg
          data-testid="bezier-map-svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          className="overflow-visible transition-transform duration-75"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
            transformOrigin: 'center center',
          }}
        >
          <defs>
            <marker
              id="bezier-arrow-default"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)" fillOpacity="0.7" />
            </marker>
            <marker
              id="bezier-arrow-lit"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981" />
            </marker>
          </defs>

          {/* Depth bands */}
          {layout.bands.map((band) => (
            <g key={band.depth}>
              <line
                x1={20}
                y1={band.y + 8}
                x2={layout.width - 20}
                y2={band.y + 8}
                stroke="var(--border)"
                strokeDasharray="4 6"
                strokeWidth="1"
              />
              <text
                x={24}
                y={band.y + 3}
                fontSize="11"
                fontWeight="700"
                fill="var(--text-muted)"
              >
                {band.label}
              </text>
            </g>
          ))}

          {/* Cubic Bézier Edges */}
          {layout.edges.map(({ edge, pathD, labelX, labelY }) => {
            const bothMastered = masteredSet.has(edge.from) && masteredSet.has(edge.to);
            const onSelectedPath =
              relatedSet === null || (relatedSet.has(edge.from) && relatedSet.has(edge.to));
            const strokeColor = bothMastered
              ? '#10b981'
              : onSelectedPath
                ? 'var(--accent)'
                : 'var(--text-muted)';

            return (
              <g
                key={`${edge.from}->${edge.to}`}
                style={{ opacity: onSelectedPath ? 1 : 0.2 }}
              >
                <path
                  data-testid="bezier-edge"
                  data-lit={bothMastered ? 'true' : 'false'}
                  d={pathD}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={bothMastered ? 3 : onSelectedPath ? 2.2 : 1.5}
                  strokeOpacity={bothMastered ? 0.95 : 0.72}
                  markerEnd={bothMastered ? 'url(#bezier-arrow-lit)' : 'url(#bezier-arrow-default)'}
                />
                {bothMastered && (
                  <path
                    d={pathD}
                    fill="none"
                    stroke="#6ee7b7"
                    strokeWidth={2}
                    className="animate-energy-flow"
                  />
                )}
                {edge.label && (
                  <g transform={`translate(${labelX.toFixed(1)}, ${labelY.toFixed(1)})`}>
                    <rect
                      x={-30}
                      y={-10}
                      width={60}
                      height={18}
                      rx={9}
                      fill="var(--surface-elevated)"
                      stroke="var(--border)"
                      strokeWidth="1"
                    />
                    <text
                      x={0}
                      y={3}
                      textAnchor="middle"
                      fontSize="9.5"
                      fontWeight="600"
                      fill="var(--text-muted)"
                    >
                      {edge.label.slice(0, 6)}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Interactive Knowledge Nodes */}
          {layout.nodes.map(({ node, x, y, width, height }) => {
            const mastered = masteredSet.has(node.id);
            const selected = selectedNodeId === node.id;
            const ready = readySet.has(node.id) && node.type !== 'target';
            const dimmed = relatedSet !== null && !relatedSet.has(node.id);

            const borderColor = mastered
              ? '#10b981'
              : selected
                ? 'var(--accent)'
                : ready
                  ? '#f59e0b'
                  : node.type === 'target'
                    ? '#2563eb'
                    : node.type === 'concept'
                      ? '#7c3aed'
                      : '#64748b';

            const badgeText =
              node.type === 'target'
                ? '目标论文'
                : node.type === 'concept'
                  ? `概念 · L${node.depth}`
                  : node.verificationStatus === 'local'
                    ? `✓ 本地 ${node.arxivId ?? ''}`
                    : node.verificationStatus === 'verified'
                      ? `✓ arXiv ${node.year ?? ''}`
                      : `待核验 ${node.year ?? ''}`;

            return (
              <g
                key={node.id}
                transform={`translate(${x.toFixed(1)}, ${y.toFixed(1)})`}
                data-testid="map-node"
                data-node-id={node.id}
                data-node-type={node.type}
                data-mastered={mastered ? 'true' : 'false'}
                data-ready={ready ? 'true' : 'false'}
                className="cursor-pointer transition-opacity duration-150"
                style={{ opacity: dimmed ? 0.35 : 1 }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!gestureRef.current.moved) {
                    onSelectNode(node);
                  }
                }}
              >
                {ready && (
                  <rect
                    x={-4}
                    y={-4}
                    width={width + 8}
                    height={height + 8}
                    rx={17}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth={1.5}
                    strokeOpacity={0.55}
                    className="animate-pulse-aura"
                  />
                )}
                <rect
                  width={width}
                  height={height}
                  rx={14}
                  fill={
                    node.type === 'target'
                      ? 'var(--accent-soft)'
                      : mastered
                        ? 'rgba(16, 185, 129, 0.12)'
                        : 'var(--surface-elevated)'
                  }
                  stroke={borderColor}
                  strokeWidth={selected || mastered || node.type === 'target' ? 2.5 : 1.6}
                  strokeDasharray={node.type === 'concept' && !mastered ? '5 3' : undefined}
                />
                <foreignObject x={0} y={0} width={width} height={height}>
                  <div className="h-full w-full p-2.5 flex flex-col justify-between text-left overflow-hidden">
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold truncate max-w-[165px]"
                        style={{
                          backgroundColor:
                            node.type === 'concept'
                              ? 'rgba(124, 58, 237, 0.12)'
                              : node.verificationStatus === 'verified' ||
                                  node.verificationStatus === 'local'
                                ? 'var(--accent-soft)'
                                : 'var(--surface-muted)',
                          color:
                            node.type === 'concept'
                              ? '#7c3aed'
                              : node.verificationStatus === 'verified' ||
                                  node.verificationStatus === 'local'
                                ? 'var(--accent-text)'
                                : 'var(--text-muted)',
                        }}
                      >
                        {badgeText}
                      </span>
                      {mastered ? (
                        <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-500 text-white shrink-0">
                          <Check className="w-2.5 h-2.5" />
                        </span>
                      ) : ready ? (
                        <span
                          title="前置已就绪，推荐下一步学习"
                          className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-amber-500 text-white shrink-0"
                        >
                          <Sparkles className="w-2.5 h-2.5" />
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[12px] font-bold leading-snug text-[var(--text)] line-clamp-2">
                      {node.title_zh}
                    </p>
                  </div>
                </foreignObject>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
