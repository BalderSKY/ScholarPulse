import type {
  NotesFilterOptions,
  NotesSearchSummary,
  StructuredNoteRecord,
} from './contracts';

const FENCED_CODE_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const URL_RE = /https?:\/\/[^\s)>"']+/gi;
const WIKILINK_RE = /\[\[([A-Za-z0-9][A-Za-z0-9._:/-]{2,80})\]\]/g;
// Matches `#tag` at start-of-line or preceded by whitespace, NOT Markdown headings (`# `).
const HASHTAG_RE = /(?:^|[\s(（[【,;，；])#([A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff_-]{0,31})/g;

function stripCodeAndUrls(markdown: string): string {
  return markdown
    .replace(FENCED_CODE_RE, ' ')
    .replace(INLINE_CODE_RE, ' ')
    .replace(URL_RE, ' ');
}

/**
 * Extracts normalized lowercase unique `#tags` from Markdown body while strictly ignoring:
 *  - Markdown headings (`# Title`, `## Subtitle`)
 *  - Fenced & inline code blocks
 *  - URL hash fragments (`https://example.com#section`)
 */
export function extractHashtagsFromMarkdown(markdown: string): string[] {
  if (!markdown || !markdown.includes('#')) return [];
  const cleaned = stripCodeAndUrls(markdown)
    .split('\n')
    .map((line) => line.replace(/^\s*#{1,6}\s+.*$/, ''))
    .join('\n');

  const seen = new Set<string>();
  const out: string[] = [];
  let m: RegExpExecArray | null;
  HASHTAG_RE.lastIndex = 0;
  while ((m = HASHTAG_RE.exec(cleaned)) !== null) {
    const tag = m[1].trim().toLowerCase();
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

/**
 * Extracts deduplicated bidirectional paper/item references of the form `[[paperId]]`.
 */
export function extractWikiLinksFromMarkdown(markdown: string): string[] {
  if (!markdown || !markdown.includes('[[')) return [];
  const cleaned = markdown.replace(FENCED_CODE_RE, ' ').replace(INLINE_CODE_RE, ' ');
  const seen = new Set<string>();
  const out: string[] = [];
  let m: RegExpExecArray | null;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(cleaned)) !== null) {
    const id = m[1].trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function queryStructuredNotes(
  notes: StructuredNoteRecord[],
  filter?: NotesFilterOptions,
): NotesSearchSummary {
  const active = notes.filter((n) => n.deletedAt === null);

  // Build global tag counts & backlink index across active notes
  const tagCounts = new Map<string, number>();
  const backlinksByPaperId: Record<string, StructuredNoteRecord[]> = {};

  for (const note of active) {
    for (const tag of note.tags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
    const targets = new Set<string>(note.linkedPaperIds);
    if (note.paperId) targets.add(note.paperId);
    for (const pid of targets) {
      if (!backlinksByPaperId[pid]) backlinksByPaperId[pid] = [];
      backlinksByPaperId[pid].push(note);
    }
  }

  const allTags = Array.from(tagCounts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  const kind = filter?.kind ?? 'all';
  const tagFilter = filter?.tag?.trim().toLowerCase() || null;
  const topicId = filter?.topicId?.trim() || null;
  const paperId = filter?.paperId?.trim() || null;
  const terms = (filter?.query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const items = active.filter((note) => {
    if (kind !== 'all' && note.kind !== kind) return false;
    if (tagFilter && !note.tags.includes(tagFilter)) return false;
    if (topicId && !note.topicIds.includes(topicId)) return false;
    if (paperId && note.paperId !== paperId && !note.linkedPaperIds.includes(paperId)) return false;
    if (terms.length > 0) {
      const hay = [
        note.title,
        note.bodyMarkdown,
        note.quote ?? '',
        note.quoteZh ?? '',
        note.paperTitle ?? '',
        note.paperId ?? '',
        note.tags.map((t) => `#${t}`).join(' '),
        note.linkedPaperIds.join(' '),
      ]
        .join(' ')
        .toLowerCase();
      if (!terms.every((t) => hay.includes(t))) return false;
    }
    return true;
  });

  return { items, allTags, backlinksByPaperId };
}

function escapeYamlScalar(val: string): string {
  return JSON.stringify(val);
}

/**
 * Exports a filtered collection of structured notes into an Obsidian-ready Markdown digest
 * with valid YAML frontmatter, `> quote` callouts, and preserved `[[paperId]]` wiki-links.
 */
export function exportNotesCollectionToObsidianMarkdown(params: {
  title: string;
  notes: StructuredNoteRecord[];
  topicLabelsById?: Record<string, string>;
  exportedAt?: string;
}): string {
  const exportedAt = params.exportedAt ?? new Date().toISOString();
  const active = params.notes.filter((n) => n.deletedAt === null);
  const allTags = Array.from(new Set(active.flatMap((n) => n.tags))).sort();
  const topicMap = params.topicLabelsById ?? {};

  const lines: string[] = [
    '---',
    `title: ${escapeYamlScalar(params.title)}`,
    `exported_at: ${escapeYamlScalar(exportedAt)}`,
    `note_count: ${active.length}`,
    allTags.length > 0
      ? `tags: [${allTags.map((t) => escapeYamlScalar(t)).join(', ')}]`
      : 'tags: []',
    'source: "HF PaperPulse Notes Studio"',
    '---',
    '',
    `# ${params.title}`,
    '',
  ];

  if (active.length === 0) {
    lines.push('_当前筛选条件下暂无笔记。_', '');
    return lines.join('\n');
  }

  for (const note of active) {
    const kindLabel =
      note.kind === 'highlight'
        ? '段落摘录'
        : note.kind === 'topic_note'
          ? '主题笔记'
          : '论文笔记';
    const dateStr = new Date(note.updatedAt).toISOString().slice(0, 10);
    lines.push(`## ${note.title || kindLabel}`);
    const metaParts = [`类型: ${kindLabel}`, `更新: ${dateStr}`];
    if (note.paperId) {
      metaParts.push(`来源: [[${note.paperId}]]${note.paperTitle ? ` (${note.paperTitle})` : ''}`);
    }
    if (note.topicIds.length > 0) {
      metaParts.push(
        `主题: ${note.topicIds.map((tid) => topicMap[tid] ?? tid).join(', ')}`,
      );
    }
    if (note.tags.length > 0) {
      metaParts.push(`标签: ${note.tags.map((t) => `#${t}`).join(' ')}`);
    }
    lines.push(`> ${metaParts.join(' · ')}`, '');

    if (note.quote) {
      const qLines = note.quote.split('\n').map((l) => `> ${l}`);
      lines.push(...qLines);
      if (note.quoteZh) {
        lines.push(`> — *译文*：${note.quoteZh}`);
      }
      lines.push('');
    }

    if (note.bodyMarkdown.trim()) {
      lines.push(note.bodyMarkdown.trim(), '');
    }

    if (note.linkedPaperIds.length > 0) {
      lines.push(
        `相关引用：${note.linkedPaperIds.map((pid) => `[[${pid}]]`).join(' · ')}`,
        '',
      );
    }

    lines.push('---', '');
  }

  return lines.join('\n');
}
