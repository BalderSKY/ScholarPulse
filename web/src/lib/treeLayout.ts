import type { KnowledgeEdge, KnowledgeNode, KnowledgeTreeRecord } from '../types/paper';

export type TreeDirection = 'learning_flow' | 'reverse_top_down';

export interface PositionedTreeNode {
  node: KnowledgeNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedTreeEdge {
  edge: KnowledgeEdge;
  pathD: string;
  labelX: number;
  labelY: number;
}

export interface DepthBand {
  depth: number;
  label: string;
  y: number;
}

export interface TreeLayout {
  width: number;
  height: number;
  bands: DepthBand[];
  nodes: PositionedTreeNode[];
  edges: PositionedTreeEdge[];
}

function depthBandLabel(depth: number, maxDepth: number): string {
  if (depth === 0) return 'TARGET · 当前目标论文';
  if (depth === 1) return 'L1 · 直接前置依赖';
  if (depth === maxDepth && maxDepth >= 2) return `L${depth} · 底层知识基石`;
  return `L${depth} · 进阶前置依赖`;
}

export function computeTreeLayout(
  nodes: KnowledgeNode[],
  edges: KnowledgeEdge[],
  direction: TreeDirection = 'learning_flow',
): TreeLayout {
  const nodeW = 224;
  const nodeH = 96;
  const colGap = 44;
  const rowGap = 166;
  const padX = 56;
  const padY = 68;

  const depths = Array.from(new Set(nodes.map((n) => n.depth))).sort((a, b) =>
    direction === 'learning_flow' ? b - a : a - b,
  );
  const maxDepth = nodes.reduce((m, n) => Math.max(m, n.depth), 0);

  const grouped = depths.map((depth) => ({
    depth,
    label: depthBandLabel(depth, maxDepth),
    items: nodes.filter((n) => n.depth === depth),
  }));

  const maxCols = Math.max(1, ...grouped.map((g) => g.items.length));
  const width = Math.max(600, padX * 2 + maxCols * nodeW + (maxCols - 1) * colGap);
  const height = Math.max(
    460,
    padY * 2 + grouped.length * nodeH + Math.max(0, grouped.length - 1) * (rowGap - nodeH) + 84,
  );

  const positioned: PositionedTreeNode[] = [];
  const bands: DepthBand[] = [];

  grouped.forEach((group, rowIdx) => {
    const centerY = padY + 34 + rowIdx * rowGap + nodeH / 2;
    bands.push({ depth: group.depth, label: group.label, y: centerY - nodeH / 2 - 22 });

    const count = group.items.length;
    const totalRowW = count * nodeW + (count - 1) * colGap;
    const startX = (width - totalRowW) / 2;

    group.items.forEach((node, colIdx) => {
      const staggerY = count > 2 && colIdx % 2 === 1 ? 16 : 0;
      positioned.push({
        node,
        x: startX + colIdx * (nodeW + colGap),
        y: centerY - nodeH / 2 + staggerY,
        width: nodeW,
        height: nodeH,
      });
    });
  });

  const posMap = new Map(positioned.map((p) => [p.node.id, p]));
  const bezierEdges: PositionedTreeEdge[] = [];

  for (const edge of edges) {
    const src = posMap.get(edge.from);
    const dst = posMap.get(edge.to);
    if (!src || !dst) continue;

    // Connect smoothly whether edge flows downward (learning_flow) or upward (reverse_top_down)
    const goingDown = src.y <= dst.y;
    const x1 = src.x + src.width / 2;
    const y1 = goingDown ? src.y + src.height : src.y;
    const x2 = dst.x + dst.width / 2;
    const y2 = goingDown ? dst.y : dst.y + dst.height;
    const dy = Math.max(48, Math.abs(y2 - y1) * 0.55);
    const c1y = goingDown ? y1 + dy : y1 - dy;
    const c2y = goingDown ? y2 - dy : y2 + dy;

    const pathD = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${c1y.toFixed(1)}, ${x2.toFixed(1)} ${c2y.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    const labelX = 0.125 * x1 + 0.375 * x1 + 0.375 * x2 + 0.125 * x2;
    const labelY = 0.125 * y1 + 0.375 * c1y + 0.375 * c2y + 0.125 * y2;

    bezierEdges.push({ edge, pathD, labelX, labelY });
  }

  return { width, height, bands, nodes: positioned, edges: bezierEdges };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportTreeSvg(tree: KnowledgeTreeRecord, direction: TreeDirection = 'learning_flow'): string {
  const layout = computeTreeLayout(tree.nodes, tree.edges, direction);
  const masteredSet = new Set(tree.masteredNodeIds);

  const edgeSvg = layout.edges
    .map(({ edge, pathD }) => {
      const lit = masteredSet.has(edge.from) && masteredSet.has(edge.to);
      const stroke = lit ? '#10b981' : '#6366f1';
      return `<path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="${lit ? 3 : 2}" stroke-opacity="${lit ? 0.95 : 0.65}" marker-end="url(#arrow)" />`;
    })
    .join('\n  ');

  const nodeSvg = layout.nodes
    .map(({ node, x, y, width, height }) => {
      const done = masteredSet.has(node.id);
      const fill =
        node.type === 'target' ? '#eff6ff' : done ? '#ecfdf5' : '#ffffff';
      const stroke =
        done ? '#10b981' : node.type === 'target' ? '#2563eb' : node.type === 'concept' ? '#7c3aed' : '#475569';
      const shortTitle = node.title_zh.length > 18 ? `${node.title_zh.slice(0, 18)}…` : node.title_zh;
      const badge =
        node.type === 'target'
          ? '目标论文'
          : node.type === 'concept'
            ? `L${node.depth} 概念前置`
            : `L${node.depth} ${node.arxivId ?? node.year ?? '论文'}`;
      return `<g transform="translate(${x.toFixed(1)}, ${y.toFixed(1)})">
    <rect width="${width}" height="${height}" rx="14" fill="${fill}" stroke="${stroke}" stroke-width="2" />
    <text x="14" y="24" font-size="11" fill="#64748b" font-family="system-ui, sans-serif">${escapeXml(badge)}</text>
    <text x="14" y="50" font-size="13" font-weight="700" fill="#0f172a" font-family="system-ui, sans-serif">${escapeXml(shortTitle)}</text>
    <text x="14" y="76" font-size="11" fill="#475569" font-family="system-ui, sans-serif">${escapeXml(done ? '✓ 已掌握' : node.verificationStatus)}</text>
  </g>`;
    })
    .join('\n  ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}">
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#6366f1" />
    </marker>
  </defs>
  <rect width="100%" height="100%" fill="#f8fafc" />
  <text x="24" y="34" font-size="18" font-weight="700" fill="#0f172a" font-family="system-ui, sans-serif">HF PaperPulse 前置知识树：${escapeXml(tree.topic)}</text>
  ${edgeSvg}
  ${nodeSvg}
</svg>
`;
}

export function exportTreeMarkdown(tree: KnowledgeTreeRecord): string {
  const mastered = new Set(tree.masteredNodeIds);
  const depths = Array.from(new Set(tree.nodes.map((n) => n.depth))).sort((a, b) => b - a);
  const lines: string[] = [
    `# 前置知识树：${tree.topic}`,
    '',
    `- 生成方式：${tree.mode === 'agent_byok' ? 'AI Agent 多步反推 + 学术核验' : '本地正文解剖骨架'}`,
    `- 掌握进度：${tree.masteredNodeIds.length}/${tree.nodes.length}`,
    `- 深度层级：${tree.maxDepth + 1} 层`,
    `- 更新时间：${new Date(tree.updatedAt).toISOString()}`,
    '',
  ];

  for (const depth of depths) {
    const group = tree.nodes.filter((n) => n.depth === depth);
    if (group.length === 0) continue;
    lines.push(`## ${depthBandLabel(depth, tree.maxDepth)}`, '');
    for (const node of group) {
      const check = mastered.has(node.id) ? 'x' : ' ';
      const badge =
        node.type === 'concept'
          ? '[概念]'
          : node.verificationStatus === 'verified' || node.verificationStatus === 'local'
            ? `[论文 ✓ ${node.arxivId ?? node.year ?? ''}]`
            : '[论文·待核验]';
      const link = node.localPaperId
        ? `[本地精读](#/paper/${node.localPaperId})`
        : node.externalUrl
          ? `[查阅原文](${node.externalUrl})`
          : '';
      lines.push(`- [${check}] ${badge} **${node.title_zh}** (${node.title_en}) ${link}`.trim());
      lines.push(`  - 为什么必须先懂：${node.prerequisite_why}`);
      if (node.summary) lines.push(`  - 核心摘要：${node.summary}`);
      if (node.key_formula) lines.push(`  - 核心公式：\`${node.key_formula}\``);
      if (node.self_check_question) lines.push(`  - 自测题：${node.self_check_question}`);
    }
    lines.push('');
  }

  return `${lines.join('\n').trim()}\n`;
}
