import type {
  ChartBlock,
  DeclarativeUiBlock,
  DiagramFlowBlock,
  DiagramFlowEdge,
  DiagramFlowNode,
  MindmapBlock,
  MindmapNode,
  SvgCanvasBlock,
  SvgPrimitiveElement,
} from './contracts';
import { sanitizeDeclarativeUiBlocks } from './uiProtocol';

/**
 * Pure TS zero-DOM parsers & SVG exporters for:
 * 1. Fenced ```scholarpulse-ui / ```studio-ui JSON declarative blocks
 * 2. Fenced ```mermaid blocks (mindmap, flowchart/graph TD|LR, sequenceDiagram)
 * 3. Fenced ```svg blocks -> strictly whitelisted SvgCanvasBlock AST (strips script/foreignObject/on*)
 * 4. Pure XML-escaped SVG serialization for 1-tap offline `.svg` export
 */

export function escapeSvgXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeBasicXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Parse a fenced ```scholarpulse-ui (or ```studio-ui) JSON snippet into sanitized DeclarativeUiBlocks.
 */
export function parseDeclarativeUiFence(rawCode: string): DeclarativeUiBlock[] {
  const trimmed = rawCode.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return sanitizeDeclarativeUiBlocks(parsed);
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.ui_blocks)) {
        return sanitizeDeclarativeUiBlocks(obj.ui_blocks);
      }
      if (Array.isArray(obj.blocks)) {
        return sanitizeDeclarativeUiBlocks(obj.blocks);
      }
      return sanitizeDeclarativeUiBlocks([obj]);
    }
    return [];
  } catch {
    return [];
  }
}

function stripMindmapDelimiters(raw: string): string {
  const t = raw.trim();
  const patterns: Array<[RegExp, number]> = [
    [/^\(\((.+)\)\)$/, 1],
    [/^\((.+)\)$/, 1],
    [/^\[\[(.+)\]\]$/, 1],
    [/^\[(.+)\]$/, 1],
    [/^\{\{(.+)\}\}$/, 1],
    [/^\)(.+)\($/, 1],
  ];
  for (const [re, grp] of patterns) {
    const m = t.match(re);
    if (m && m[grp]) return m[grp].trim().replace(/^["']|["']$/g, '');
  }
  // Handle `root((Title))` or `id[Title]`
  const prefixed = t.match(/^[A-Za-z0-9_-]+(?:\(\((.+)\)\)|\((.+)\)|\[(.+)\]|\{\{(.+)\}\})$/);
  if (prefixed) {
    return (prefixed[1] ?? prefixed[2] ?? prefixed[3] ?? prefixed[4] ?? t)
      .trim()
      .replace(/^["']|["']$/g, '');
  }
  return t.replace(/^["']|["']$/g, '');
}

function parseMermaidMindmap(lines: string[]): MindmapBlock | null {
  interface StackItem {
    indent: number;
    node: MindmapNode;
  }
  const stack: StackItem[] = [];
  let root: MindmapNode | null = null;
  let seq = 0;

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith('%%')) continue;
    const expanded = rawLine.replace(/\t/g, '  ');
    const indent = expanded.length - expanded.trimStart().length;
    const content = expanded.trim();
    if (/^::icon\(/i.test(content) || /^:::/i.test(content)) continue;
    const label = stripMindmapDelimiters(content);
    if (!label) continue;

    seq += 1;
    const node: MindmapNode = { id: `mm-${seq}`, label };
    if (!root) {
      root = node;
      stack.push({ indent, node });
      continue;
    }

    while (stack.length > 1 && stack[stack.length - 1]!.indent >= indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1]!.node;
    if (!parent.children) parent.children = [];
    parent.children.push(node);
    stack.push({ indent, node });
  }

  if (!root) return null;
  const sanitized = sanitizeDeclarativeUiBlocks([
    { type: 'mindmap', title: root.label, layout: 'horizontal', root },
  ]);
  return sanitized[0]?.type === 'mindmap' ? sanitized[0] : null;
}

function parseFlowNodeToken(token: string): {
  id: string;
  label?: string;
  shape?: DiagramFlowNode['shape'];
} | null {
  const cleaned = token.trim();
  if (!cleaned) return null;
  const match = cleaned.match(
    /^([A-Za-z0-9_.-]+)\s*(?:(\(\[([^\]]+)\]\))|(\(\(([^)]+)\)\))|(\{([^}]+)\})|(\[([^\]]+)\])|(\(([^)]+)\)))?$/,
  );
  if (!match) {
    const simpleId = cleaned.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32);
    return simpleId ? { id: simpleId } : null;
  }
  const id = match[1]!;
  if (match[3]) return { id, label: match[3].replace(/^["']|["']$/g, '').trim(), shape: 'pill' };
  if (match[5]) return { id, label: match[5].replace(/^["']|["']$/g, '').trim(), shape: 'pill' };
  if (match[7]) return { id, label: match[7].replace(/^["']|["']$/g, '').trim(), shape: 'diamond' };
  if (match[9]) return { id, label: match[9].replace(/^["']|["']$/g, '').trim(), shape: 'rect' };
  if (match[11]) return { id, label: match[11].replace(/^["']|["']$/g, '').trim(), shape: 'rounded' };
  return { id };
}

function parseMermaidFlowchart(header: string, lines: string[]): DiagramFlowBlock | null {
  const dirMatch = header.match(/\b(TD|TB|LR|RL|BT)\b/i);
  const rawDir = dirMatch?.[1]?.toUpperCase() ?? 'TD';
  const direction: 'TB' | 'LR' = rawDir === 'LR' || rawDir === 'RL' ? 'LR' : 'TB';

  const nodeMap = new Map<string, DiagramFlowNode>();
  const edges: DiagramFlowEdge[] = [];
  let currentGroup: string | undefined;

  const ensureNode = (tok: string): string | null => {
    const parsed = parseFlowNodeToken(tok);
    if (!parsed) return null;
    const existing = nodeMap.get(parsed.id);
    if (!existing) {
      nodeMap.set(parsed.id, {
        id: parsed.id,
        label: parsed.label || parsed.id,
        shape: parsed.shape ?? 'rounded',
        group: currentGroup,
      });
    } else {
      if (parsed.label && existing.label === existing.id) {
        existing.label = parsed.label;
      }
      if (parsed.shape) {
        existing.shape = parsed.shape;
      }
    }
    return parsed.id;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%') || /^(?:classDef|class|style|linkStyle|click)\b/i.test(line)) {
      continue;
    }
    const subMatch = line.match(/^subgraph\s+(.+)$/i);
    if (subMatch) {
      currentGroup = subMatch[1]!.replace(/^["']|["']$/g, '').trim().slice(0, 36);
      continue;
    }
    if (/^end$/i.test(line)) {
      currentGroup = undefined;
      continue;
    }

    // Match edges: A -->|label| B, A -- label --> B, A -.-> B, A ==> B, A --- B
    const edgeRe =
      /^(.+?)\s*(-->|-.->|==>|--\s+([^->]+?)\s+-->|-\.\s+([^->]+?)\s+\.->|---)\s*(?:\|([^|]+)\|)?\s*(.+)$/;
    const m = line.match(edgeRe);
    if (m) {
      const leftId = ensureNode(m[1]!);
      const rightId = ensureNode(m[6]!);
      if (leftId && rightId) {
        const op = m[2]!;
        const label = (m[5] ?? m[3] ?? m[4] ?? '').trim() || undefined;
        const style: 'solid' | 'dashed' = op.includes('.') ? 'dashed' : 'solid';
        edges.push({ from: leftId, to: rightId, label, style });
      }
      continue;
    }

    // Standalone node declaration
    ensureNode(line);
  }

  if (nodeMap.size === 0) return null;
  const sanitized = sanitizeDeclarativeUiBlocks([
    {
      type: 'diagram_flow',
      title: '流程图',
      direction,
      nodes: Array.from(nodeMap.values()),
      edges,
    },
  ]);
  return sanitized[0]?.type === 'diagram_flow' ? sanitized[0] : null;
}

function parseMermaidSequence(lines: string[]): SvgCanvasBlock | null {
  const participants: Array<{ id: string; label: string }> = [];
  const pMap = new Map<string, number>();
  const messages: Array<{ from: number; to: number; label: string; dashed: boolean }> = [];

  const ensureParticipant = (id: string, label?: string): number => {
    const cleanId = id.trim();
    if (pMap.has(cleanId)) return pMap.get(cleanId)!;
    const idx = participants.length;
    participants.push({ id: cleanId, label: (label ?? cleanId).trim().slice(0, 20) });
    pMap.set(cleanId, idx);
    return idx;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%')) continue;
    const pMatch = line.match(/^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i);
    if (pMatch) {
      ensureParticipant(pMatch[1]!, pMatch[2]);
      continue;
    }
    const msgMatch = line.match(/^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->)\s*([A-Za-z0-9_.-]+)\s*:\s*(.+)$/);
    if (msgMatch) {
      const from = ensureParticipant(msgMatch[1]!);
      const to = ensureParticipant(msgMatch[3]!);
      const dashed = msgMatch[2]!.startsWith('--');
      messages.push({ from, to, label: msgMatch[4]!.trim().slice(0, 44), dashed });
    }
  }

  if (participants.length === 0 || messages.length === 0) return null;
  const colW = 152;
  const padX = 28;
  const headerY = 20;
  const boxW = 118;
  const boxH = 34;
  const rowH = 44;
  const width = Math.max(360, padX * 2 + participants.length * colW);
  const height = Math.max(200, headerY + boxH + 28 + messages.length * rowH + 36);
  const elements: SvgPrimitiveElement[] = [];

  participants.forEach((p, idx) => {
    const cx = padX + idx * colW + colW / 2;
    elements.push({
      tag: 'rect',
      x: cx - boxW / 2,
      y: headerY,
      width: boxW,
      height: boxH,
      rx: 8,
      fill: '#1e293b',
      stroke: '#38bdf8',
      strokeWidth: 1.5,
    });
    elements.push({
      tag: 'text',
      x: cx,
      y: headerY + 21,
      text: p.label,
      fontSize: 12,
      fontWeight: 'bold',
      textAnchor: 'middle',
      fill: '#f8fafc',
    });
    elements.push({
      tag: 'line',
      x1: cx,
      y1: headerY + boxH,
      x2: cx,
      y2: height - 18,
      stroke: '#475569',
      strokeWidth: 1.2,
      strokeDasharray: '4 4',
    });
  });

  messages.slice(0, 22).forEach((msg, idx) => {
    const y = headerY + boxH + 32 + idx * rowH;
    const x1 = padX + msg.from * colW + colW / 2;
    const x2 = padX + msg.to * colW + colW / 2;
    const dir = x2 >= x1 ? 1 : -1;
    const labelX = (x1 + x2) / 2;

    if (msg.from === msg.to) {
      elements.push({
        tag: 'path',
        d: `M ${x1} ${y - 6} H ${x1 + 36} V ${y + 12} H ${x1 + 6}`,
        fill: 'none',
        stroke: '#38bdf8',
        strokeWidth: 1.5,
      });
      elements.push({
        tag: 'text',
        x: x1 + 42,
        y: y + 6,
        text: msg.label,
        fontSize: 11,
        textAnchor: 'start',
        fill: '#cbd5e1',
      });
    } else {
      elements.push({
        tag: 'line',
        x1,
        y1: y,
        x2: x2 - dir * 6,
        y2: y,
        stroke: msg.dashed ? '#94a3b8' : '#38bdf8',
        strokeWidth: 1.6,
        strokeDasharray: msg.dashed ? '5 3' : undefined,
      });
      elements.push({
        tag: 'polygon',
        points: `${x2},${y} ${x2 - dir * 8},${y - 4} ${x2 - dir * 8},${y + 4}`,
        fill: msg.dashed ? '#94a3b8' : '#38bdf8',
      });
      elements.push({
        tag: 'text',
        x: labelX,
        y: y - 7,
        text: msg.label,
        fontSize: 11,
        textAnchor: 'middle',
        fill: '#e2e8f0',
      });
    }
  });

  const sanitized = sanitizeDeclarativeUiBlocks([
    {
      type: 'svg_canvas',
      title: '时序交互图',
      width,
      height,
      background: '#0f172a',
      elements,
    },
  ]);
  return sanitized[0]?.type === 'svg_canvas' ? sanitized[0] : null;
}

/**
 * Zero-dependency pure-TS Mermaid subset parser -> safe DeclarativeUiBlock.
 * Supports: `mindmap`, `flowchart`/`graph` (TD/TB/LR), and `sequenceDiagram`.
 */
export function parseMermaidFence(rawCode: string): DeclarativeUiBlock | null {
  const lines = rawCode.replace(/\r\n/g, '\n').split('\n');
  let headerIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i]!.trim();
    if (t && !t.startsWith('%%')) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) return null;
  const header = lines[headerIdx]!.trim();
  const rest = lines.slice(headerIdx + 1);

  if (/^mindmap\b/i.test(header)) {
    return parseMermaidMindmap(rest);
  }
  if (/^(?:flowchart|graph)\b/i.test(header)) {
    return parseMermaidFlowchart(header, rest);
  }
  if (/^sequenceDiagram\b/i.test(header)) {
    return parseMermaidSequence(rest);
  }
  return null;
}

function parseSvgAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrStr)) !== null) {
    const key = m[1]!.toLowerCase();
    // Explicitly drop any inline event handler or href/xlink:href
    if (key.startsWith('on') || key === 'href' || key.endsWith(':href') || key === 'style') {
      continue;
    }
    attrs[key] = decodeBasicXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

/**
 * Pure-TS whitelisted SVG markup parser -> safe SvgCanvasBlock AST.
 * Strips <script>, <foreignObject>, <style>, <image>, <use>, event handlers, and javascript: URIs.
 * Renders via pure React JSX — zero DOM parser, zero raw HTML injection.
 */
export function parseSafeSvgMarkup(rawSvg: string, title?: string): SvgCanvasBlock | null {
  if (!rawSvg || rawSvg.length > 60_000) return null;
  // Strip comments and dangerous block tags completely before scanning primitives
  const stripped = rawSvg
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|foreignObject|style|iframe|object|embed|animate|set)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|foreignObject|style|iframe|object|embed|image|use)\b[^>]*\/?>/gi, '');

  const svgOpenMatch = stripped.match(/<svg\b([^>]*)>/i);
  if (!svgOpenMatch) return null;
  const rootAttrs = parseSvgAttributes(svgOpenMatch[1] ?? '');

  let width = Number(rootAttrs.width?.replace(/px$/i, '')) || 640;
  let height = Number(rootAttrs.height?.replace(/px$/i, '')) || 360;
  if (rootAttrs.viewbox) {
    const parts = rootAttrs.viewbox
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    if (parts.length === 4 && parts[2]! > 0 && parts[3]! > 0) {
      width = parts[2]!;
      height = parts[3]!;
    }
  }

  // Track simple <g transform="translate(tx, ty)" fill="..." stroke="..."> inheritance
  interface GroupCtx {
    tx: number;
    ty: number;
    fill?: string;
    stroke?: string;
    opacity?: number;
  }
  const groupStack: GroupCtx[] = [{ tx: 0, ty: 0 }];
  const currentCtx = (): GroupCtx => groupStack[groupStack.length - 1]!;

  const rawElements: Array<Record<string, unknown>> = [];
  const tokenRe =
    /<(\/)?(g|rect|circle|ellipse|line|polyline|polygon|path|text)\b([^>]*?)(\/)?>/gi;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(stripped)) !== null) {
    const isClose = Boolean(m[1]);
    const tag = m[2]!.toLowerCase();
    const attrStr = m[3] ?? '';
    const isSelfClose = Boolean(m[4]);

    if (tag === 'g') {
      if (isClose) {
        if (groupStack.length > 1) groupStack.pop();
      } else if (!isSelfClose) {
        const parent = currentCtx();
        const attrs = parseSvgAttributes(attrStr);
        let dx = 0;
        let dy = 0;
        const tr = attrs.transform?.match(/translate\(\s*([+-]?[0-9.]+)(?:[\s,]+([+-]?[0-9.]+))?\s*\)/i);
        if (tr) {
          dx = Number(tr[1]) || 0;
          dy = Number(tr[2]) || 0;
        }
        groupStack.push({
          tx: parent.tx + dx,
          ty: parent.ty + dy,
          fill: attrs.fill ?? parent.fill,
          stroke: attrs.stroke ?? parent.stroke,
          opacity: attrs.opacity !== undefined ? Number(attrs.opacity) : parent.opacity,
        });
      }
      continue;
    }

    if (isClose) continue;

    const ctx = currentCtx();
    const attrs = parseSvgAttributes(attrStr);
    const fill = attrs.fill ?? ctx.fill;
    const stroke = attrs.stroke ?? ctx.stroke;
    const strokeWidth = attrs['stroke-width'] ?? attrs.strokewidth;
    const strokeDasharray = attrs['stroke-dasharray'] ?? attrs.strokedasharray;
    const opacity = attrs.opacity ?? ctx.opacity;

    if (tag === 'text') {
      let textContent = '';
      if (!isSelfClose) {
        const closeIdx = stripped.toLowerCase().indexOf('</text>', tokenRe.lastIndex);
        if (closeIdx !== -1) {
          textContent = decodeBasicXmlEntities(
            stripped.slice(tokenRe.lastIndex, closeIdx).replace(/<[^>]+>/g, ''),
          ).trim();
          tokenRe.lastIndex = closeIdx + '</text>'.length;
        }
      }
      if (textContent) {
        rawElements.push({
          tag: 'text',
          x: (Number(attrs.x) || 0) + ctx.tx,
          y: (Number(attrs.y) || 0) + ctx.ty,
          text: textContent,
          fontSize: attrs['font-size'] ?? attrs.fontsize,
          fontWeight: attrs['font-weight'] === 'bold' || Number(attrs['font-weight']) >= 600 ? 'bold' : 'normal',
          textAnchor: attrs['text-anchor'] ?? attrs.textanchor,
          fill,
          opacity,
        });
      }
      continue;
    }

    if (tag === 'rect') {
      rawElements.push({
        tag: 'rect',
        x: (Number(attrs.x) || 0) + ctx.tx,
        y: (Number(attrs.y) || 0) + ctx.ty,
        width: attrs.width,
        height: attrs.height,
        rx: attrs.rx ?? attrs.ry,
        fill,
        stroke,
        strokeWidth,
        opacity,
      });
    } else if (tag === 'circle') {
      rawElements.push({
        tag: 'circle',
        cx: (Number(attrs.cx) || 0) + ctx.tx,
        cy: (Number(attrs.cy) || 0) + ctx.ty,
        r: attrs.r,
        fill,
        stroke,
        strokeWidth,
        opacity,
      });
    } else if (tag === 'ellipse') {
      rawElements.push({
        tag: 'ellipse',
        cx: (Number(attrs.cx) || 0) + ctx.tx,
        cy: (Number(attrs.cy) || 0) + ctx.ty,
        rx: attrs.rx,
        ry: attrs.ry,
        fill,
        stroke,
        strokeWidth,
        opacity,
      });
    } else if (tag === 'line') {
      rawElements.push({
        tag: 'line',
        x1: (Number(attrs.x1) || 0) + ctx.tx,
        y1: (Number(attrs.y1) || 0) + ctx.ty,
        x2: (Number(attrs.x2) || 0) + ctx.tx,
        y2: (Number(attrs.y2) || 0) + ctx.ty,
        stroke,
        strokeWidth,
        strokeDasharray,
        opacity,
      });
    } else if (tag === 'polyline' || tag === 'polygon') {
      rawElements.push({
        tag,
        points: attrs.points,
        fill,
        stroke,
        strokeWidth,
        opacity,
      });
    } else if (tag === 'path') {
      rawElements.push({
        tag: 'path',
        d: attrs.d,
        fill,
        stroke,
        strokeWidth,
        strokeDasharray,
        opacity,
      });
    }
  }

  const sanitized = sanitizeDeclarativeUiBlocks([
    {
      type: 'svg_canvas',
      title: title || '矢量 SVG 图',
      width,
      height,
      elements: rawElements,
    },
  ]);
  return sanitized[0]?.type === 'svg_canvas' ? sanitized[0] : null;
}

/**
 * Serialize a sanitized SvgCanvasBlock into a standalone XML-safe `.svg` file string.
 */
export function serializeSvgCanvasToXml(block: SvgCanvasBlock): string {
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${block.width} ${block.height}" width="${block.width}" height="${block.height}">`,
  ];
  if (block.background) {
    parts.push(
      `  <rect x="0" y="0" width="${block.width}" height="${block.height}" fill="${escapeSvgXml(block.background)}" />`,
    );
  }
  for (const el of block.elements) {
    const common: string[] = [];
    if ('fill' in el && el.fill) common.push(`fill="${escapeSvgXml(el.fill)}"`);
    if ('stroke' in el && el.stroke) common.push(`stroke="${escapeSvgXml(el.stroke)}"`);
    if ('strokeWidth' in el && el.strokeWidth !== undefined) {
      common.push(`stroke-width="${el.strokeWidth}"`);
    }
    if ('strokeDasharray' in el && el.strokeDasharray) {
      common.push(`stroke-dasharray="${escapeSvgXml(el.strokeDasharray)}"`);
    }
    if (el.opacity !== undefined) common.push(`opacity="${el.opacity}"`);
    const attrs = common.length > 0 ? ` ${common.join(' ')}` : '';

    switch (el.tag) {
      case 'rect':
        parts.push(
          `  <rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}"${el.rx !== undefined ? ` rx="${el.rx}"` : ''}${attrs} />`,
        );
        break;
      case 'circle':
        parts.push(`  <circle cx="${el.cx}" cy="${el.cy}" r="${el.r}"${attrs} />`);
        break;
      case 'ellipse':
        parts.push(`  <ellipse cx="${el.cx}" cy="${el.cy}" rx="${el.rx}" ry="${el.ry}"${attrs} />`);
        break;
      case 'line':
        parts.push(
          `  <line x1="${el.x1}" y1="${el.y1}" x2="${el.x2}" y2="${el.y2}"${attrs} />`,
        );
        break;
      case 'polyline':
        parts.push(`  <polyline points="${escapeSvgXml(el.points)}"${attrs} />`);
        break;
      case 'polygon':
        parts.push(`  <polygon points="${escapeSvgXml(el.points)}"${attrs} />`);
        break;
      case 'path':
        parts.push(`  <path d="${escapeSvgXml(el.d)}"${attrs} />`);
        break;
      case 'text':
        parts.push(
          `  <text x="${el.x}" y="${el.y}" font-size="${el.fontSize ?? 13}" font-weight="${el.fontWeight ?? 'normal'}" text-anchor="${el.textAnchor ?? 'start'}" font-family="system-ui,-apple-system,sans-serif"${attrs}>${escapeSvgXml(el.text)}</text>`,
        );
        break;
    }
  }
  parts.push('</svg>');
  return parts.join('\n');
}

export interface MindmapLayoutNode {
  node: MindmapNode;
  depth: number;
  x: number;
  y: number;
  width: number;
  height: number;
  parentId?: string;
}

export interface MindmapLayoutEdge {
  fromId: string;
  toId: string;
  pathD: string;
}

export interface MindmapLayoutResult {
  width: number;
  height: number;
  nodes: MindmapLayoutNode[];
  edges: MindmapLayoutEdge[];
}

/**
 * Pure deterministic horizontal tree layout for MindmapBlock (also reusable for SVG export).
 */
export function computeMindmapLayout(
  block: MindmapBlock,
  collapsedIds: ReadonlySet<string> = new Set(),
): MindmapLayoutResult {
  const nodeH = 44;
  const gapY = 18;
  const colGap = 54;
  const padX = 28;
  const padY = 28;

  const measureW = (label: string, depth: number): number => {
    const est = Math.min(220, Math.max(96, label.length * 10 + 36));
    return depth === 0 ? Math.max(132, est) : est;
  };

  // Compute leaf slots bottom-up
  const leafCount = new Map<string, number>();
  const countLeaves = (n: MindmapNode): number => {
    const kids = collapsedIds.has(n.id) ? [] : (n.children ?? []);
    if (kids.length === 0) {
      leafCount.set(n.id, 1);
      return 1;
    }
    const sum = kids.reduce((acc, c) => acc + countLeaves(c), 0);
    leafCount.set(n.id, sum);
    return sum;
  };
  const totalLeaves = countLeaves(block.root);

  const depthMaxW = new Map<number, number>();
  const collectWidths = (n: MindmapNode, depth: number) => {
    const w = measureW(n.label, depth);
    depthMaxW.set(depth, Math.max(depthMaxW.get(depth) ?? 0, w));
    if (!collapsedIds.has(n.id)) {
      for (const c of n.children ?? []) collectWidths(c, depth + 1);
    }
  };
  collectWidths(block.root, 0);

  const colX = new Map<number, number>();
  let curX = padX;
  const maxDepth = Math.max(0, ...Array.from(depthMaxW.keys()));
  for (let d = 0; d <= maxDepth; d += 1) {
    colX.set(d, curX);
    curX += (depthMaxW.get(d) ?? 130) + colGap;
  }

  const nodes: MindmapLayoutNode[] = [];
  const edges: MindmapLayoutEdge[] = [];
  const posById = new Map<string, MindmapLayoutNode>();

  const place = (n: MindmapNode, depth: number, startRow: number, parentId?: string) => {
    const span = leafCount.get(n.id) ?? 1;
    const centerRow = startRow + (span - 1) / 2;
    const x = colX.get(depth) ?? padX;
    const y = padY + centerRow * (nodeH + gapY);
    const width = measureW(n.label, depth);
    const laid: MindmapLayoutNode = { node: n, depth, x, y, width, height: nodeH, parentId };
    nodes.push(laid);
    posById.set(n.id, laid);

    if (parentId) {
      const p = posById.get(parentId);
      if (p) {
        const x1 = p.x + p.width;
        const y1 = p.y + p.height / 2;
        const x2 = x;
        const y2 = y + nodeH / 2;
        const cx = (x1 + x2) / 2;
        edges.push({
          fromId: parentId,
          toId: n.id,
          pathD: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx.toFixed(1)} ${y1.toFixed(1)}, ${cx.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
        });
      }
    }

    if (!collapsedIds.has(n.id)) {
      let rowCursor = startRow;
      for (const child of n.children ?? []) {
        place(child, depth + 1, rowCursor, n.id);
        rowCursor += leafCount.get(child.id) ?? 1;
      }
    }
  };
  place(block.root, 0, 0);

  const width = Math.max(420, curX - colGap + padX);
  const height = Math.max(180, padY * 2 + totalLeaves * nodeH + Math.max(0, totalLeaves - 1) * gapY);
  return { width, height, nodes, edges };
}

export function exportMindmapToSvgXml(block: MindmapBlock): string {
  const layout = computeMindmapLayout(block);
  const elements: SvgPrimitiveElement[] = [];
  for (const edge of layout.edges) {
    elements.push({
      tag: 'path',
      d: edge.pathD,
      fill: 'none',
      stroke: '#64748b',
      strokeWidth: 1.8,
    });
  }
  for (const item of layout.nodes) {
    const fill =
      item.depth === 0
        ? '#0ea5e9'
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
    elements.push({
      tag: 'rect',
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      rx: item.depth === 0 ? 12 : 8,
      fill,
      stroke,
      strokeWidth: 1.5,
    });
    elements.push({
      tag: 'text',
      x: item.x + item.width / 2,
      y: item.y + item.height / 2 + 4,
      text: item.node.label,
      fontSize: item.depth === 0 ? 13 : 12,
      fontWeight: item.depth === 0 ? 'bold' : 'normal',
      textAnchor: 'middle',
      fill: '#f8fafc',
    });
  }
  return serializeSvgCanvasToXml({
    type: 'svg_canvas',
    title: block.title,
    width: Math.ceil(layout.width),
    height: Math.ceil(layout.height),
    background: '#0f172a',
    elements,
  });
}

export interface FlowLayoutNode {
  node: DiagramFlowNode;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowLayoutEdge {
  edge: DiagramFlowEdge;
  pathD: string;
  labelX: number;
  labelY: number;
}

export interface FlowLayoutResult {
  width: number;
  height: number;
  nodes: FlowLayoutNode[];
  edges: FlowLayoutEdge[];
}

/**
 * Pure deterministic topological layered layout for DiagramFlowBlock (TB or LR).
 */
export function computeFlowLayout(block: DiagramFlowBlock): FlowLayoutResult {
  const direction = block.direction ?? 'TB';
  const nodeW = 168;
  const nodeH = 54;
  const gapMain = direction === 'TB' ? 68 : 74;
  const gapCross = direction === 'TB' ? 36 : 28;
  const pad = 32;

  const adj = new Map<string, string[]>();
  const inDeg = new Map<string, number>();
  for (const n of block.nodes) {
    adj.set(n.id, []);
    inDeg.set(n.id, 0);
  }
  for (const e of block.edges) {
    if (e.from === e.to) continue;
    adj.get(e.from)?.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }

  // Kahn BFS layering with cycle safety
  const layerOf = new Map<string, number>();
  const queue: string[] = [];
  for (const n of block.nodes) {
    if ((inDeg.get(n.id) ?? 0) === 0) {
      queue.push(n.id);
      layerOf.set(n.id, 0);
    }
  }
  if (queue.length === 0 && block.nodes.length > 0) {
    queue.push(block.nodes[0]!.id);
    layerOf.set(block.nodes[0]!.id, 0);
  }

  const visited = new Set<string>();
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    visited.add(cur);
    const curLayer = layerOf.get(cur) ?? 0;
    for (const nxt of adj.get(cur) ?? []) {
      const nextLayer = Math.max(layerOf.get(nxt) ?? 0, curLayer + 1);
      if (nextLayer <= block.nodes.length) {
        layerOf.set(nxt, nextLayer);
      }
      if (!visited.has(nxt) && !queue.includes(nxt)) {
        queue.push(nxt);
      }
    }
  }
  for (const n of block.nodes) {
    if (!layerOf.has(n.id)) layerOf.set(n.id, 0);
  }

  const layers = new Map<number, DiagramFlowNode[]>();
  for (const n of block.nodes) {
    const l = layerOf.get(n.id) ?? 0;
    const arr = layers.get(l) ?? [];
    arr.push(n);
    layers.set(l, arr);
  }

  const sortedLayerKeys = Array.from(layers.keys()).sort((a, b) => a - b);
  const maxInLayer = Math.max(1, ...sortedLayerKeys.map((k) => layers.get(k)!.length));

  const totalLayers = sortedLayerKeys.length;
  const width =
    direction === 'TB'
      ? Math.max(380, pad * 2 + maxInLayer * nodeW + (maxInLayer - 1) * gapCross)
      : Math.max(420, pad * 2 + totalLayers * nodeW + (totalLayers - 1) * gapMain);
  const height =
    direction === 'TB'
      ? Math.max(200, pad * 2 + totalLayers * nodeH + (totalLayers - 1) * gapMain)
      : Math.max(200, pad * 2 + maxInLayer * nodeH + (maxInLayer - 1) * gapCross);

  const positioned: FlowLayoutNode[] = [];
  const posMap = new Map<string, FlowLayoutNode>();

  sortedLayerKeys.forEach((lKey, lIdx) => {
    const items = layers.get(lKey)!;
    const count = items.length;
    if (direction === 'TB') {
      const rowW = count * nodeW + (count - 1) * gapCross;
      const startX = (width - rowW) / 2;
      const y = pad + lIdx * (nodeH + gapMain);
      items.forEach((node, idx) => {
        const laid: FlowLayoutNode = {
          node,
          layer: lKey,
          x: startX + idx * (nodeW + gapCross),
          y,
          width: nodeW,
          height: nodeH,
        };
        positioned.push(laid);
        posMap.set(node.id, laid);
      });
    } else {
      const colH = count * nodeH + (count - 1) * gapCross;
      const startY = (height - colH) / 2;
      const x = pad + lIdx * (nodeW + gapMain);
      items.forEach((node, idx) => {
        const laid: FlowLayoutNode = {
          node,
          layer: lKey,
          x,
          y: startY + idx * (nodeH + gapCross),
          width: nodeW,
          height: nodeH,
        };
        positioned.push(laid);
        posMap.set(node.id, laid);
      });
    }
  });

  const edges: FlowLayoutEdge[] = [];
  for (const edge of block.edges) {
    const src = posMap.get(edge.from);
    const dst = posMap.get(edge.to);
    if (!src || !dst) continue;
    if (direction === 'TB') {
      const x1 = src.x + src.width / 2;
      const y1 = src.y + src.height;
      const x2 = dst.x + dst.width / 2;
      const y2 = dst.y;
      const midY = (y1 + y2) / 2;
      edges.push({
        edge,
        pathD: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
        labelX: (x1 + x2) / 2,
        labelY: midY,
      });
    } else {
      const x1 = src.x + src.width;
      const y1 = src.y + src.height / 2;
      const x2 = dst.x;
      const y2 = dst.y + dst.height / 2;
      const midX = (x1 + x2) / 2;
      edges.push({
        edge,
        pathD: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${midX.toFixed(1)} ${y1.toFixed(1)}, ${midX.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
        labelX: midX,
        labelY: (y1 + y2) / 2,
      });
    }
  }

  return { width, height, nodes: positioned, edges };
}

export function exportFlowToSvgXml(block: DiagramFlowBlock): string {
  const layout = computeFlowLayout(block);
  const elements: SvgPrimitiveElement[] = [];
  for (const e of layout.edges) {
    elements.push({
      tag: 'path',
      d: e.pathD,
      fill: 'none',
      stroke: '#38bdf8',
      strokeWidth: 1.8,
      strokeDasharray: e.edge.style === 'dashed' ? '5 4' : undefined,
    });
    if (e.edge.label) {
      elements.push({
        tag: 'text',
        x: e.labelX,
        y: e.labelY - 4,
        text: e.edge.label,
        fontSize: 10.5,
        textAnchor: 'middle',
        fill: '#cbd5e1',
      });
    }
  }
  for (const item of layout.nodes) {
    const stroke =
      item.node.tone === 'good'
        ? '#34d399'
        : item.node.tone === 'warn'
          ? '#fbbf24'
          : '#38bdf8';
    const rx = item.node.shape === 'pill' ? 24 : item.node.shape === 'rect' ? 4 : 10;
    elements.push({
      tag: 'rect',
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      rx,
      fill: '#1e293b',
      stroke,
      strokeWidth: 1.6,
    });
    elements.push({
      tag: 'text',
      x: item.x + item.width / 2,
      y: item.y + (item.node.subtitle ? 22 : 31),
      text: item.node.label,
      fontSize: 12,
      fontWeight: 'bold',
      textAnchor: 'middle',
      fill: '#f8fafc',
    });
    if (item.node.subtitle) {
      elements.push({
        tag: 'text',
        x: item.x + item.width / 2,
        y: item.y + 40,
        text: item.node.subtitle,
        fontSize: 10,
        textAnchor: 'middle',
        fill: '#94a3b8',
      });
    }
  }
  return serializeSvgCanvasToXml({
    type: 'svg_canvas',
    title: block.title,
    width: Math.ceil(layout.width),
    height: Math.ceil(layout.height),
    background: '#0f172a',
    elements,
  });
}

export function exportChartToSvgXml(block: ChartBlock): string {
  const palette = ['#38bdf8', '#34d399', '#fbbf24', '#f472b6', '#a78bfa'];
  const width = 560;
  const height = 280;
  const padL = 48;
  const padR = 20;
  const padT = 30;
  const padB = 46;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const allVals = block.series.flatMap((s) => s.values);
  const minVal = Math.min(0, ...allVals);
  const maxVal = Math.max(1, ...allVals);
  const span = maxVal - minVal || 1;
  const toY = (v: number) => padT + plotH - ((v - minVal) / span) * plotH;

  const elements: SvgPrimitiveElement[] = [
    { tag: 'line', x1: padL, y1: padT, x2: padL, y2: padT + plotH, stroke: '#475569', strokeWidth: 1.2 },
    { tag: 'line', x1: padL, y1: padT + plotH, x2: padL + plotW, y2: padT + plotH, stroke: '#475569', strokeWidth: 1.2 },
  ];

  const count = block.labels.length;
  const stepX = plotW / Math.max(1, count);

  block.labels.forEach((lbl, idx) => {
    const x = padL + idx * stepX + stepX / 2;
    elements.push({
      tag: 'text',
      x,
      y: padT + plotH + 18,
      text: lbl.slice(0, 12),
      fontSize: 10,
      textAnchor: 'middle',
      fill: '#94a3b8',
    });
  });

  block.series.forEach((s, sIdx) => {
    const color = s.color ?? palette[sIdx % palette.length]!;
    if (block.chartType === 'bar') {
      const groupW = stepX * 0.72;
      const barW = Math.max(8, groupW / block.series.length - 2);
      s.values.forEach((v, i) => {
        const bx = padL + i * stepX + (stepX - groupW) / 2 + sIdx * (barW + 2);
        const by = toY(v);
        const zeroY = toY(0);
        elements.push({
          tag: 'rect',
          x: bx,
          y: Math.min(by, zeroY),
          width: barW,
          height: Math.max(2, Math.abs(zeroY - by)),
          rx: 3,
          fill: color,
        });
      });
    } else {
      const pts = s.values.map((v, i) => `${(padL + i * stepX + stepX / 2).toFixed(1)},${toY(v).toFixed(1)}`);
      if (block.chartType === 'line') {
        elements.push({
          tag: 'polyline',
          points: pts.join(' '),
          fill: 'none',
          stroke: color,
          strokeWidth: 2.2,
        });
      }
      s.values.forEach((v, i) => {
        elements.push({
          tag: 'circle',
          cx: padL + i * stepX + stepX / 2,
          cy: toY(v),
          r: 4,
          fill: color,
        });
      });
    }
  });

  return serializeSvgCanvasToXml({
    type: 'svg_canvas',
    title: block.title,
    width,
    height,
    background: '#0f172a',
    elements,
  });
}
