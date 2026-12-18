import type { PaperItem } from '../types/paper';

export interface TocHeading {
  id: string;
  level: 2 | 3;
  text: string;
}

export function slugifyHeading(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'section';
}

export function extractTocHeadings(markdown: string): TocHeading[] {
  const lines = markdown.split(/\r?\n/);
  const headings: TocHeading[] = [];
  const counts = new Map<string, number>();
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = line.trim().match(/^(#{2,3})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const level = match[1].length as 2 | 3;
    const text = match[2].replace(/[`*_]/g, '').trim();
    const base = slugifyHeading(text);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    const id = seen === 0 ? base : `${base}-${seen + 1}`;
    headings.push({ id, level, text });
  }

  return headings;
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
// eslint-disable-next-line no-control-regex
const ASCII_CTRL_RE = /[\u0000-\u001F\u007F]+/g;

export function safeUrlTransform(url: string): string {
  const cleaned = url.replace(ASCII_CTRL_RE, '').trim();
  if (!cleaned) return '';
  if (SAFE_DATA_IMAGE_RE.test(cleaned)) return cleaned;
  if (cleaned.startsWith('#') || cleaned.startsWith('/') || cleaned.startsWith('./') || cleaned.startsWith('../')) {
    return cleaned.startsWith('//') ? '' : cleaned;
  }
  try {
    const parsed = new URL(cleaned, 'https://placeholder.invalid');
    if (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:' ||
      parsed.protocol === 'tel:'
    ) {
      return cleaned;
    }
    return '';
  } catch {
    return '';
  }
}

export function safeExternalHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const cleaned = url.replace(ASCII_CTRL_RE, '').trim();
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function normalizeDisplayMath(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const output: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      output.push(line);
      continue;
    }
    if (!inFence) {
      const match = line.match(/^\s*\$\$(.+?)\$\$\s*$/);
      if (match) {
        output.push('$$', match[1].trim(), '$$');
        continue;
      }
    }
    output.push(line);
  }

  return output.join('\n');
}

export function buildStudyCardTtsText(paper: PaperItem): string {
  const sc = paper.study_card;
  const methods = sc.core_method.map((m, i) => `第${i + 1}点：${m}`).join('。');
  return [
    `论文精读：${paper.title_zh}。`,
    `一句话总结：${sc.one_liner_zh}。`,
    `核心痛点：${sc.pain_point}。`,
    `核心方法：${methods}。`,
    `实验结论：${sc.key_results}。`,
    `局限性：${sc.limitations}。`,
    `为什么读：${sc.why_read}。`,
  ].join('\n');
}
