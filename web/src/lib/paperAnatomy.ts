import type { PaperItem } from '../types/paper';

export interface PaperSection {
  title: string;
  level: number;
  body: string;
  category: 'abstract' | 'intro' | 'related' | 'method' | 'experiment' | 'conclusion' | 'references' | 'other';
}

export interface ExtractedReference {
  raw: string;
  arxivId: string | null;
  titleGuess: string | null;
  year: string | null;
}

export interface PaperAnatomy {
  sections: PaperSection[];
  abstractExcerpt: string;
  methodExcerpt: string;
  experimentExcerpt: string;
  mathSnippets: string[];
  keyTerms: string[];
  references: ExtractedReference[];
  citedArxivIds: string[];
}

function classifySection(title: string): PaperSection['category'] {
  const lower = title.toLowerCase();
  if (/abstract|摘要/.test(lower)) return 'abstract';
  if (/intro|motivation|overview|引言|动机|概述/.test(lower)) return 'intro';
  if (/related|background|preliminar|prior|背景|相关工作|前置/.test(lower)) return 'related';
  if (/method|approach|architect|framework|algorithm|design|model|formulation|方法|架构|设计|算法/.test(lower)) {
    return 'method';
  }
  if (/experiment|result|eval|benchmark|ablation|analysis|实验|评测|结果|消融/.test(lower)) {
    return 'experiment';
  }
  if (/conclusion|limit|discussion|future|总结|结论|局限/.test(lower)) return 'conclusion';
  if (/reference|bibliograph|参考文献/.test(lower)) return 'references';
  return 'other';
}

export function splitMarkdownSections(markdown: string): PaperSection[] {
  const lines = markdown.split(/\r?\n/);
  const sections: PaperSection[] = [];
  let currentTitle = 'Preamble';
  let currentLevel = 1;
  let buf: string[] = [];
  let inFence = false;

  const flush = () => {
    const body = buf.join('\n').trim();
    if (!body && sections.length === 0) return;
    sections.push({
      title: currentTitle,
      level: currentLevel,
      body,
      category: classifySection(currentTitle),
    });
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      buf.push(line);
      continue;
    }
    if (!inFence) {
      const m = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
      if (m) {
        flush();
        currentLevel = m[1].length;
        currentTitle = m[2].replace(/[`*_]/g, '').trim();
        buf = [];
        continue;
      }
    }
    buf.push(line);
  }
  flush();
  return sections;
}

export function extractCitedArxivIds(markdown: string, ownPaperId?: string): string[] {
  const ids = new Set<string>();
  const re = /(?:arXiv[:\s/]+|arxiv\.org\/(?:abs|pdf|html)\/)([0-9]{4}\.[0-9]{4,5})/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    const id = match[1];
    if (id && id !== ownPaperId) {
      ids.add(id);
    }
  }
  return Array.from(ids).slice(0, 20);
}

export function extractMathSnippets(markdown: string): string[] {
  const snippets: string[] = [];
  const blockRe = /\$\$([\s\S]{4,240}?)\$\$/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(markdown)) !== null && snippets.length < 6) {
    const clean = m[1].replace(/\s+/g, ' ').trim();
    if (clean) snippets.push(clean);
  }
  if (snippets.length < 6) {
    const inlineRe = /\$([^$\n]{5,90})\$/g;
    while ((m = inlineRe.exec(markdown)) !== null && snippets.length < 8) {
      const clean = m[1].trim();
      if (/[=\\_^]/.test(clean) && !snippets.includes(clean)) {
        snippets.push(clean);
      }
    }
  }
  return snippets;
}

export function extractKeyTerms(markdown: string, title = ''): string[] {
  const counts = new Map<string, number>();
  const text = `${title}\n${markdown.slice(0, 20000)}`;
  // Capture technical acronyms and CamelCase / hyphenated AI concepts
  const re = /\b(?:[A-Z]{2,}[A-Za-z0-9-]{0,12}|[A-Z][a-z]+(?:-[A-Z]?[a-z0-9]+)+)\b/g;
  const stop = new Set([
    'THE', 'AND', 'FOR', 'WITH', 'FROM', 'THIS', 'THAT', 'TABLE', 'FIGURE', 'FIG',
    'SECTION', 'ABSTRACT', 'INTRODUCTION', 'CONCLUSION', 'HTTP', 'HTTPS', 'PDF',
    'URL', 'HTML', 'JSON', 'TRUE', 'FALSE', 'NULL', 'OUR', 'OURS', 'ALL', 'NOT',
  ]);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const term = m[0];
    if (term.length < 3 || stop.has(term.toUpperCase())) continue;
    counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([term]) => term);
}

export function extractReferences(markdown: string, ownPaperId?: string): ExtractedReference[] {
  const sections = splitMarkdownSections(markdown);
  const refSection = sections.find((s) => s.category === 'references');
  const refs: ExtractedReference[] = [];
  const seen = new Set<string>();

  if (refSection) {
    const entries = refSection.body
      .split(/\n(?=\s*(?:\[\d+\]|\d+\.\s+|- ))|\n{2,}/)
      .map((e) => e.replace(/\s+/g, ' ').trim())
      .filter((e) => e.length >= 25 && e.length <= 500);

    for (const raw of entries) {
      if (refs.length >= 20) break;
      const arxivMatch = raw.match(/(?:arXiv[:\s/]+|arxiv\.org\/(?:abs|pdf|html)\/)([0-9]{4}\.[0-9]{4,5})/i);
      const arxivId = arxivMatch && arxivMatch[1] !== ownPaperId ? arxivMatch[1] : null;
      const yearMatch = raw.match(/\b(19[89]\d|20[0-2]\d)\b/);
      // Heuristic: quoted title or sentence segment after authors
      const quoted = raw.match(/[“"]([^”"]{10,160})[”"]/);
      const periodParts = raw
        .replace(/^\[\d+\]\s*/, '')
        .split(/\.\s+/)
        .map((p) => p.trim())
        .filter((p) => p.length >= 15 && !/^(In |Proceedings|arXiv|IEEE|ACM|NeurIPS|ICML|ICLR)/i.test(p));
      const titleGuess = quoted?.[1] ?? periodParts[1] ?? periodParts[0] ?? null;
      const key = arxivId ?? (titleGuess ?? raw.slice(0, 60)).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({
        raw: raw.slice(0, 260),
        arxivId,
        titleGuess: titleGuess ? titleGuess.slice(0, 150) : null,
        year: yearMatch?.[1] ?? null,
      });
    }
  }

  // Also include inline arXiv citations found outside References section
  for (const id of extractCitedArxivIds(markdown, ownPaperId)) {
    if (seen.has(id) || refs.length >= 20) continue;
    seen.add(id);
    refs.push({
      raw: `Cited in body: arXiv:${id}`,
      arxivId: id,
      titleGuess: null,
      year: id.startsWith('2') || id.startsWith('1') ? `20${id.slice(0, 2)}` : null,
    });
  }

  return refs;
}

export function extractPaperAnatomy(paper: PaperItem, markdown: string): PaperAnatomy {
  const sections = splitMarkdownSections(markdown);

  const pickByCategories = (cats: PaperSection['category'][], limit: number): string => {
    const matched = sections.filter((s) => cats.includes(s.category) && s.body.length > 0);
    if (matched.length === 0) return '';
    return matched
      .map((s) => `## ${s.title}\n${s.body}`)
      .join('\n\n')
      .slice(0, limit);
  };

  const abstractExcerpt =
    pickByCategories(['abstract', 'intro'], 2400) || markdown.slice(0, 2400);
  const methodExcerpt =
    pickByCategories(['method', 'related'], 4200) ||
    sections
      .filter((s) => s.category === 'other' && s.body.length > 120)
      .slice(0, 3)
      .map((s) => `## ${s.title}\n${s.body}`)
      .join('\n\n')
      .slice(0, 4200);
  const experimentExcerpt = pickByCategories(['experiment', 'conclusion'], 2400);

  return {
    sections,
    abstractExcerpt,
    methodExcerpt,
    experimentExcerpt,
    mathSnippets: extractMathSnippets(markdown),
    keyTerms: extractKeyTerms(markdown, paper.title_en),
    references: extractReferences(markdown, paper.id),
    citedArxivIds: extractCitedArxivIds(markdown, paper.id),
  };
}

/**
 * Section-aware context builder for the Unified Floating Agent:
 * preserves Study Card + Abstract + Method + Experiments + top query-matched paragraphs
 * instead of blindly slicing the first 12,000 characters.
 */
export function selectRelevantContext(
  paper: PaperItem,
  markdown: string,
  userQuery = '',
  maxChars = 14000,
): string {
  const anatomy = extractPaperAnatomy(paper, markdown);
  const sc = paper.study_card;
  const parts: string[] = [
    `【论文标题】${paper.title_zh} (${paper.title_en})`,
    `【作者】${paper.authors.join(', ') || 'Unknown'}`,
    `【一句话总结】${sc.one_liner_zh}`,
    `【痛点】${sc.pain_point}`,
    `【核心方法】\n${sc.core_method.map((m, i) => `${i + 1}. ${m}`).join('\n')}`,
    `【实验结论】${sc.key_results}`,
    `【局限性】${sc.limitations}`,
  ];

  if (anatomy.abstractExcerpt) {
    parts.push('', '【摘要与动机】', anatomy.abstractExcerpt.slice(0, 2200));
  }
  if (anatomy.methodExcerpt) {
    parts.push('', '【方法与机制章节】', anatomy.methodExcerpt.slice(0, 4200));
  }
  if (anatomy.experimentExcerpt) {
    parts.push('', '【实验与结论章节】', anatomy.experimentExcerpt.slice(0, 2400));
  }

  // Dynamic keyword recall for the user's current question
  const queryTerms = userQuery
    .toLowerCase()
    .match(/[a-z0-9-]{2,}|[\u4e00-\u9fa5]{2,}/g);

  if (queryTerms && queryTerms.length > 0) {
    const paragraphs = markdown
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 60 && p.length <= 1600);
    const ranked = paragraphs
      .map((p) => {
        const lower = p.toLowerCase();
        let score = 0;
        for (const term of queryTerms) {
          if (lower.includes(term)) score += 1;
        }
        return { p, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);

    if (ranked.length > 0) {
      parts.push(
        '',
        '【与当前问题高度相关的原文段落】',
        ranked.map((r) => r.p).join('\n\n').slice(0, 3200),
      );
    }
  }

  const combined = parts.join('\n');
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, maxChars)}\n\n[上下文已按章节优先级压缩至 ${maxChars} 字符]`;
}
