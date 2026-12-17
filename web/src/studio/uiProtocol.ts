import type {
  ActionBarBlock,
  CalloutCardBlock,
  ChartBlock,
  ChartSeries,
  ComparisonTableBlock,
  DeclarativeCalloutTone,
  DeclarativeUiBlock,
  DeclarativeUiTone,
  DiagramFlowBlock,
  DiagramFlowEdge,
  DiagramFlowNode,
  ImageGalleryBlock,
  ImageGalleryItem,
  MetricGridBlock,
  MindmapBlock,
  MindmapNode,
  PaperListBlock,
  SvgCanvasBlock,
  SvgPrimitiveElement,
} from './contracts';

const MAX_BLOCKS = 8;
const MAX_METRIC_ITEMS = 8;
const MAX_TABLE_COLS = 6;
const MAX_TABLE_ROWS = 20;
const MAX_PAPER_LIST_ITEMS = 15;
const MAX_ACTION_ITEMS = 4;
const MAX_MINDMAP_DEPTH = 5;
const MAX_MINDMAP_NODES = 60;
const MAX_FLOW_NODES = 36;
const MAX_FLOW_EDGES = 60;
const MAX_CHART_LABELS = 16;
const MAX_CHART_SERIES = 5;
const MAX_SVG_ELEMENTS = 140;
const MAX_GALLERY_ITEMS = 12;

const ALLOWED_NAV_PATHS = new Set(['/', '/studio', '/space', '/library', '/settings', '/map']);
const ALLOWED_ACTION_KINDS = new Set(['feed_control', 'navigate', 'run_workflow']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const ALLOWED_FLOW_SHAPES = new Set(['rect', 'rounded', 'diamond', 'pill']);

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_FUNC_COLOR_RE = /^(?:rgba?|hsla?)\(\s*[0-9.%\s,/-]+\)$/;
const SAFE_NAMED_COLOR_RE = /^[a-zA-Z]{3,20}$/;
const SAFE_SVG_PATH_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/;
const SAFE_SVG_POINTS_RE = /^[0-9.,\s+-]+$/;
const SAFE_DASHARRAY_RE = /^[0-9.,\s]+$/;

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i];
    }
  }
  return out;
}

function clampText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return stripControlChars(raw).trim().slice(0, maxLen);
}

function clampNum(raw: unknown, min: number, max: number): number | undefined {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return undefined;
  return Math.max(min, Math.min(max, Math.round(n * 100) / 100));
}

export function sanitizeSafeSvgColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = stripControlChars(raw).trim();
  if (!trimmed || trimmed.length > 48) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower === 'none' || lower === 'transparent' || lower === 'currentcolor') {
    return lower === 'currentcolor' ? 'currentColor' : lower;
  }
  if (SAFE_HEX_COLOR_RE.test(trimmed)) return trimmed;
  if (SAFE_FUNC_COLOR_RE.test(trimmed)) return trimmed;
  if (SAFE_NAMED_COLOR_RE.test(trimmed) && !lower.startsWith('url')) return lower;
  return undefined;
}

/**
 * Pure TS URL sanitizer for Declarative UI links (http/https only, strips ASCII controls).
 */
export function sanitizeDeclarativeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = stripControlChars(raw).trim();
  if (!cleaned) return undefined;
  if (!/^https?:\/\//i.test(cleaned)) return undefined;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

/**
 * Strict HTTPS-only image URL sanitizer for image galleries (blocks http, data:, javascript:, embedded creds).
 */
export function sanitizeDeclarativeImageUrl(raw: unknown): string | undefined {
  const safe = sanitizeDeclarativeHttpUrl(raw);
  if (!safe) return undefined;
  try {
    const parsed = new URL(safe);
    if (parsed.protocol !== 'https:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function sanitizePlainObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = typeof v === 'string' ? v.slice(0, 200) : v;
    }
  }
  return out;
}

function sanitizeTone(raw: unknown): DeclarativeUiTone {
  return raw === 'good' || raw === 'warn' ? raw : 'default';
}

function sanitizeCalloutTone(raw: unknown): DeclarativeCalloutTone {
  return raw === 'success' || raw === 'warning' ? raw : 'info';
}

function sanitizeMetricGrid(raw: Record<string, unknown>): MetricGridBlock | null {
  if (!Array.isArray(raw.items)) return null;
  const items: MetricGridBlock['items'] = [];
  for (const entry of raw.items.slice(0, MAX_METRIC_ITEMS)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const label = clampText(obj.label, 48);
    const value = clampText(obj.value, 48);
    if (!label || !value) continue;
    const delta = clampText(obj.delta, 32) || undefined;
    items.push({ label, value, delta, tone: sanitizeTone(obj.tone) });
  }
  if (items.length === 0) return null;
  const title = clampText(raw.title, 80) || undefined;
  return { type: 'metric_grid', title, items };
}

function sanitizeComparisonTable(raw: Record<string, unknown>): ComparisonTableBlock | null {
  if (!Array.isArray(raw.columns) || !Array.isArray(raw.rows)) return null;
  const columns = raw.columns
    .slice(0, MAX_TABLE_COLS)
    .map((c) => clampText(c, 40))
    .filter(Boolean);
  if (columns.length === 0) return null;
  const rows: ComparisonTableBlock['rows'] = [];
  for (const entry of raw.rows.slice(0, MAX_TABLE_ROWS)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    if (!Array.isArray(obj.cells)) continue;
    const cells = obj.cells.slice(0, columns.length).map((c) => clampText(String(c ?? ''), 120));
    while (cells.length < columns.length) cells.push('—');
    const paperId = clampText(obj.paperId, 120) || undefined;
    rows.push({ paperId, cells });
  }
  if (rows.length === 0) return null;
  const title = clampText(raw.title, 80) || undefined;
  return { type: 'comparison_table', title, columns, rows };
}

function sanitizePaperList(raw: Record<string, unknown>): PaperListBlock | null {
  if (!Array.isArray(raw.items)) return null;
  const items: PaperListBlock['items'] = [];
  for (const entry of raw.items.slice(0, MAX_PAPER_LIST_ITEMS)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const paperId = clampText(obj.paperId, 120);
    const title = clampText(obj.title, 140);
    if (!paperId || !title) continue;
    const badge = clampText(obj.badge, 32) || undefined;
    const subtitle = clampText(obj.subtitle, 140) || undefined;
    const score =
      typeof obj.score === 'number' && Number.isFinite(obj.score)
        ? Math.round(Math.max(0, Math.min(10, obj.score)) * 10) / 10
        : undefined;
    items.push({ paperId, title, badge, subtitle, score });
  }
  if (items.length === 0) return null;
  const title = clampText(raw.title, 80) || undefined;
  return { type: 'paper_list', title, items };
}

function sanitizeCalloutCard(raw: Record<string, unknown>): CalloutCardBlock | null {
  const title = clampText(raw.title, 80);
  const body = clampText(raw.body, 500);
  if (!title || !body) return null;
  const linkUrl = sanitizeDeclarativeHttpUrl(raw.linkUrl);
  return {
    type: 'callout_card',
    title,
    body,
    tone: sanitizeCalloutTone(raw.tone),
    linkUrl,
  };
}

function sanitizeActionBar(raw: Record<string, unknown>): ActionBarBlock | null {
  if (!Array.isArray(raw.actions)) return null;
  const actions: ActionBarBlock['actions'] = [];
  for (const entry of raw.actions.slice(0, MAX_ACTION_ITEMS)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const label = clampText(obj.label, 40);
    const kind = typeof obj.kind === 'string' ? obj.kind : '';
    if (!label || !ALLOWED_ACTION_KINDS.has(kind)) continue;
    const payload = sanitizePlainObject(obj.payload);
    if (kind === 'navigate') {
      const target = typeof payload.path === 'string' ? payload.path.split('?')[0] : '';
      if (!ALLOWED_NAV_PATHS.has(target)) continue;
    }
    if (kind === 'run_workflow' && typeof payload.id !== 'string') continue;
    actions.push({
      label,
      kind: kind as ActionBarBlock['actions'][number]['kind'],
      payload,
    });
  }
  if (actions.length === 0) return null;
  const title = clampText(raw.title, 80) || undefined;
  return { type: 'action_bar', title, actions };
}

function sanitizeMindmap(raw: Record<string, unknown>): MindmapBlock | null {
  if (!raw.root || typeof raw.root !== 'object' || Array.isArray(raw.root)) return null;
  let counter = 0;
  const usedIds = new Set<string>();

  const walk = (nodeRaw: unknown, depth: number): MindmapNode | null => {
    if (depth > MAX_MINDMAP_DEPTH || counter >= MAX_MINDMAP_NODES) return null;
    if (!nodeRaw || typeof nodeRaw !== 'object' || Array.isArray(nodeRaw)) return null;
    const obj = nodeRaw as Record<string, unknown>;
    const label = clampText(obj.label ?? obj.title ?? obj.text, 80);
    if (!label) return null;
    counter += 1;
    let id = clampText(obj.id, 48) || `mm-${counter}`;
    while (usedIds.has(id)) {
      id = `${id}-${counter}`;
    }
    usedIds.add(id);

    const note = clampText(obj.note, 180) || undefined;
    const paperId = clampText(obj.paperId, 120) || undefined;
    const tone = obj.tone !== undefined ? sanitizeTone(obj.tone) : undefined;
    const rawChildren = Array.isArray(obj.children) ? obj.children : [];
    const children: MindmapNode[] = [];
    for (const childRaw of rawChildren) {
      if (counter >= MAX_MINDMAP_NODES) break;
      const child = walk(childRaw, depth + 1);
      if (child) children.push(child);
    }

    return {
      id,
      label,
      note,
      tone,
      paperId,
      children: children.length > 0 ? children : undefined,
    };
  };

  const root = walk(raw.root, 0);
  if (!root) return null;
  const title = clampText(raw.title, 80) || undefined;
  const layout = raw.layout === 'radial' ? 'radial' : 'horizontal';
  return { type: 'mindmap', title, layout, root };
}

function sanitizeDiagramFlow(raw: Record<string, unknown>): DiagramFlowBlock | null {
  if (!Array.isArray(raw.nodes)) return null;
  const nodes: DiagramFlowNode[] = [];
  const nodeIds = new Set<string>();

  for (const entry of raw.nodes.slice(0, MAX_FLOW_NODES)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const id = clampText(obj.id, 48);
    const label = clampText(obj.label ?? obj.title, 72);
    if (!id || !label || nodeIds.has(id)) continue;
    nodeIds.add(id);
    const rawShape = typeof obj.shape === 'string' ? obj.shape : 'rounded';
    const shape = ALLOWED_FLOW_SHAPES.has(rawShape)
      ? (rawShape as DiagramFlowNode['shape'])
      : 'rounded';
    nodes.push({
      id,
      label,
      subtitle: clampText(obj.subtitle, 96) || undefined,
      shape,
      tone: obj.tone !== undefined ? sanitizeTone(obj.tone) : undefined,
      group: clampText(obj.group, 40) || undefined,
      paperId: clampText(obj.paperId, 120) || undefined,
    });
  }
  if (nodes.length === 0) return null;

  const edges: DiagramFlowEdge[] = [];
  const rawEdges = Array.isArray(raw.edges) ? raw.edges : [];
  for (const entry of rawEdges.slice(0, MAX_FLOW_EDGES)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const from = clampText(obj.from ?? obj.source, 48);
    const to = clampText(obj.to ?? obj.target, 48);
    if (!from || !to || !nodeIds.has(from) || !nodeIds.has(to)) continue;
    edges.push({
      from,
      to,
      label: clampText(obj.label, 40) || undefined,
      style: obj.style === 'dashed' ? 'dashed' : 'solid',
    });
  }

  const direction = raw.direction === 'LR' ? 'LR' : 'TB';
  const title = clampText(raw.title, 80) || undefined;
  return { type: 'diagram_flow', title, direction, nodes, edges };
}

function sanitizeChart(raw: Record<string, unknown>): ChartBlock | null {
  if (!Array.isArray(raw.labels) || !Array.isArray(raw.series)) return null;
  const labels = raw.labels
    .slice(0, MAX_CHART_LABELS)
    .map((l) => clampText(String(l ?? ''), 28))
    .filter(Boolean);
  if (labels.length === 0) return null;

  const series: ChartSeries[] = [];
  for (const entry of raw.series.slice(0, MAX_CHART_SERIES)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const name = clampText(obj.name, 40) || `系列 ${series.length + 1}`;
    if (!Array.isArray(obj.values)) continue;
    const values = obj.values
      .slice(0, labels.length)
      .map((v) => clampNum(v, -1e9, 1e9))
      .filter((v): v is number => v !== undefined);
    if (values.length === 0) continue;
    while (values.length < labels.length) values.push(0);
    series.push({
      name,
      values,
      color: sanitizeSafeSvgColor(obj.color),
    });
  }
  if (series.length === 0) return null;

  const chartType =
    raw.chartType === 'line' || raw.chartType === 'scatter' ? raw.chartType : 'bar';
  return {
    type: 'chart',
    title: clampText(raw.title, 80) || undefined,
    chartType,
    labels,
    xAxisLabel: clampText(raw.xAxisLabel, 40) || undefined,
    yAxisLabel: clampText(raw.yAxisLabel, 40) || undefined,
    series,
  };
}

function sanitizeSvgElement(raw: unknown): SvgPrimitiveElement | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawTag = obj.tag ?? obj.kind ?? obj.type;
  const tag = typeof rawTag === 'string' ? rawTag.toLowerCase() : '';
  const fill = sanitizeSafeSvgColor(obj.fill);
  const stroke = sanitizeSafeSvgColor(obj.stroke);
  const strokeWidth = clampNum(obj.strokeWidth, 0, 24);
  const opacity = clampNum(obj.opacity, 0, 1);
  const rawDash = typeof obj.strokeDasharray === 'string' ? stripControlChars(obj.strokeDasharray).trim() : '';
  const strokeDasharray =
    rawDash && rawDash.length <= 40 && SAFE_DASHARRAY_RE.test(rawDash) ? rawDash : undefined;

  switch (tag) {
    case 'rect': {
      const x = clampNum(obj.x, -4000, 4000);
      const y = clampNum(obj.y, -4000, 4000);
      const width = clampNum(obj.width, 0, 4000);
      const height = clampNum(obj.height, 0, 4000);
      if (x === undefined || y === undefined || width === undefined || height === undefined) return null;
      const rx = clampNum(obj.rx, 0, 400);
      return { tag: 'rect', x, y, width, height, rx, fill, stroke, strokeWidth, opacity };
    }
    case 'circle': {
      const cx = clampNum(obj.cx, -4000, 4000);
      const cy = clampNum(obj.cy, -4000, 4000);
      const r = clampNum(obj.r, 0.5, 2000);
      if (cx === undefined || cy === undefined || r === undefined) return null;
      return { tag: 'circle', cx, cy, r, fill, stroke, strokeWidth, opacity };
    }
    case 'ellipse': {
      const cx = clampNum(obj.cx, -4000, 4000);
      const cy = clampNum(obj.cy, -4000, 4000);
      const rx = clampNum(obj.rx, 0.5, 2000);
      const ry = clampNum(obj.ry, 0.5, 2000);
      if (cx === undefined || cy === undefined || rx === undefined || ry === undefined) return null;
      return { tag: 'ellipse', cx, cy, rx, ry, fill, stroke, strokeWidth, opacity };
    }
    case 'line': {
      const x1 = clampNum(obj.x1, -4000, 4000);
      const y1 = clampNum(obj.y1, -4000, 4000);
      const x2 = clampNum(obj.x2, -4000, 4000);
      const y2 = clampNum(obj.y2, -4000, 4000);
      if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return null;
      return { tag: 'line', x1, y1, x2, y2, stroke: stroke ?? '#64748b', strokeWidth, strokeDasharray, opacity };
    }
    case 'polyline':
    case 'polygon': {
      const pts = typeof obj.points === 'string' ? stripControlChars(obj.points).trim() : '';
      if (!pts || pts.length > 1200 || !SAFE_SVG_POINTS_RE.test(pts)) return null;
      return { tag, points: pts, fill, stroke, strokeWidth, opacity };
    }
    case 'path': {
      const d = typeof obj.d === 'string' ? stripControlChars(obj.d).trim() : '';
      if (!d || d.length > 2400 || !SAFE_SVG_PATH_RE.test(d)) return null;
      return { tag: 'path', d, fill, stroke, strokeWidth, strokeDasharray, opacity };
    }
    case 'text': {
      const x = clampNum(obj.x, -4000, 4000);
      const y = clampNum(obj.y, -4000, 4000);
      const text = clampText(obj.text, 140);
      if (x === undefined || y === undefined || !text) return null;
      const fontSize = clampNum(obj.fontSize, 8, 72);
      const fontWeight = obj.fontWeight === 'bold' ? 'bold' : 'normal';
      const rawAnchor = obj.textAnchor ?? obj.anchor;
      const textAnchor =
        rawAnchor === 'middle' || rawAnchor === 'end' ? rawAnchor : 'start';
      return { tag: 'text', x, y, text, fontSize, fontWeight, textAnchor, fill, opacity };
    }
    default:
      return null;
  }
}

function sanitizeSvgCanvas(raw: Record<string, unknown>): SvgCanvasBlock | null {
  if (!Array.isArray(raw.elements)) return null;
  const elements: SvgPrimitiveElement[] = [];
  for (const elRaw of raw.elements.slice(0, MAX_SVG_ELEMENTS)) {
    const clean = sanitizeSvgElement(elRaw);
    if (clean) elements.push(clean);
  }
  if (elements.length === 0) return null;
  const width = clampNum(raw.width, 120, 1600) ?? 640;
  const height = clampNum(raw.height, 80, 1400) ?? 360;
  return {
    type: 'svg_canvas',
    title: clampText(raw.title, 80) || undefined,
    caption: clampText(raw.caption, 180) || undefined,
    width,
    height,
    background: sanitizeSafeSvgColor(raw.background),
    elements,
  };
}

function sanitizeImageGallery(raw: Record<string, unknown>): ImageGalleryBlock | null {
  if (!Array.isArray(raw.items)) return null;
  const items: ImageGalleryItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw.items.slice(0, MAX_GALLERY_ITEMS)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const url = sanitizeDeclarativeImageUrl(obj.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const alt = clampText(obj.alt ?? obj.caption ?? '网页配图', 120) || '网页配图';
    items.push({
      url,
      alt,
      caption: clampText(obj.caption, 220) || undefined,
      sourceUrl: sanitizeDeclarativeHttpUrl(obj.sourceUrl),
      sourceLabel: clampText(obj.sourceLabel, 64) || undefined,
      width: clampNum(obj.width, 16, 8000),
      height: clampNum(obj.height, 16, 8000),
    });
  }
  if (items.length === 0) return null;
  return {
    type: 'image_gallery',
    title: clampText(raw.title, 80) || undefined,
    items,
  };
}

export function sanitizeDeclarativeUiBlocks(raw: unknown): DeclarativeUiBlock[] {
  if (!Array.isArray(raw)) return [];
  const result: DeclarativeUiBlock[] = [];
  for (const item of raw) {
    if (result.length >= MAX_BLOCKS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    let sanitized: DeclarativeUiBlock | null = null;
    switch (obj.type) {
      case 'metric_grid':
        sanitized = sanitizeMetricGrid(obj);
        break;
      case 'comparison_table':
        sanitized = sanitizeComparisonTable(obj);
        break;
      case 'paper_list':
        sanitized = sanitizePaperList(obj);
        break;
      case 'callout_card':
        sanitized = sanitizeCalloutCard(obj);
        break;
      case 'action_bar':
        sanitized = sanitizeActionBar(obj);
        break;
      case 'mindmap':
        sanitized = sanitizeMindmap(obj);
        break;
      case 'diagram_flow':
        sanitized = sanitizeDiagramFlow(obj);
        break;
      case 'chart':
        sanitized = sanitizeChart(obj);
        break;
      case 'svg_canvas':
        sanitized = sanitizeSvgCanvas(obj);
        break;
      case 'image_gallery':
        sanitized = sanitizeImageGallery(obj);
        break;
      default:
        sanitized = null;
    }
    if (sanitized) result.push(sanitized);
  }
  return result;
}

export const DECLARATIVE_UI_PROMPT_GUIDE = [
  'Optional structured UI & Diagram blocks: in your final JSON response you may include "ui_blocks": [...] (max 8) using ONLY these safe types:',
  '- metric_grid: { "type": "metric_grid", "title"?: string, "items": [{ "label": string, "value": string, "delta"?: string, "tone"?: "default"|"good"|"warn" }] }',
  '- comparison_table: { "type": "comparison_table", "title"?: string, "columns": string[], "rows": [{ "paperId"?: string, "cells": string[] }] }',
  '- paper_list: { "type": "paper_list", "title"?: string, "items": [{ "paperId": string, "title": string, "badge"?: string, "subtitle"?: string, "score"?: number }] }',
  '- callout_card: { "type": "callout_card", "title": string, "body": string, "tone": "info"|"success"|"warning", "linkUrl"?: "https://..." }',
  '- action_bar: { "type": "action_bar", "actions": [{ "label": string, "kind": "feed_control"|"navigate"|"run_workflow", "payload": {...} }] }',
  '- mindmap: { "type": "mindmap", "title"?: string, "layout"?: "horizontal"|"radial", "root": { "id": string, "label": string, "note"?: string, "tone"?: "default"|"good"|"warn", "paperId"?: string, "children"?: [...] } }',
  '- diagram_flow: { "type": "diagram_flow", "title"?: string, "direction"?: "TB"|"LR", "nodes": [{ "id": string, "label": string, "subtitle"?: string, "shape"?: "rect"|"rounded"|"diamond"|"pill", "tone"?: "default"|"good"|"warn", "paperId"?: string }], "edges": [{ "from": string, "to": string, "label"?: string, "style"?: "solid"|"dashed" }] }',
  '- chart: { "type": "chart", "title"?: string, "chartType": "bar"|"line"|"scatter", "labels": string[], "xAxisLabel"?: string, "yAxisLabel"?: string, "series": [{ "name": string, "values": number[], "color"?: "#38bdf8" }] }',
  '- svg_canvas: { "type": "svg_canvas", "title"?: string, "caption"?: string, "width": 640, "height": 360, "background"?: "#0f172a", "elements": [{ "tag": "rect"|"circle"|"ellipse"|"line"|"polyline"|"polygon"|"path"|"text", ...numericCoords, "fill"?: "#...", "stroke"?: "#..." }] }',
  '- image_gallery: { "type": "image_gallery", "title"?: string, "items": [{ "url": "https://...", "alt": string, "caption"?: string, "sourceUrl"?: "https://...", "sourceLabel"?: string }] }',
  'When the user asks to draw a mind map, flowchart, architecture diagram, chart, or SVG illustration, ALWAYS return the structured diagram block in "ui_blocks" (and if asked to save/pin to Studio, persist it via manage_lab(action="upsert", payload={ kind:"view_widget", mode:"static_blocks", blocks:[...] })).',
].join('\n');
