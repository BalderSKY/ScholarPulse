import type { ByokSettings, DeepLSettings, TranslationEngine } from '../types/paper';
import { normalizeDisplayMath, slugifyHeading } from './markdown';
import { decodeHtmlEntities, normalizeRichMediaMarkdown, parseVideoBlock } from './mediaMarkdown';
import { completeJsonWithFallback, hasLlmConfigured } from './llmClient';
import { proxiedAcademicUrl, proxyPostText } from './nativeBridge';

export type MarkdownBlockKind =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'blockquote'
  | 'code'
  | 'math_block'
  | 'table'
  | 'image'
  | 'video'
  | 'hr';

export interface MarkdownBlock {
  index: number;
  kind: MarkdownBlockKind;
  raw: string;
  hash: string;
  translatable: boolean;
  /** Stable TOC anchor ID computed from original English heading (shared across original/bilingual/zh modes). */
  headingId?: string;
  /** True when this block is a sentence-aligned continuation chunk split from an extra-long paragraph. */
  isContinuation?: boolean;
  /** True for non-body front-matter/back-matter metadata (authors, affiliations, emails, references) skipped from translation. */
  isMetadata?: boolean;
}

const ABBREV_END_RE =
  /(?:^|[\s(\[])(?:et\s+al|e\.g|i\.e|fig|figs|eq|eqs|sec|secs|tab|tabs|vs|dr|prof|mr|mrs|ms|no|vol|pp|cf|al|st|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|[A-Z])$/i;

/**
 * Splits an extra-long prose paragraph into balanced 2-3 sentence chunks (~360-520 chars)
 * without breaking inline `$math$`, `` `code` ``, or `[label](url)` Markdown links.
 * Short paragraphs (<= maxChunkChars) are returned untouched to keep hashes stable.
 */
export function splitLongParagraphIntoChunks(raw: string, maxChunkChars = 540): string[] {
  const trimmed = raw.trim();
  if (trimmed.length <= maxChunkChars) return [trimmed];

  const sentences: string[] = [];
  let start = 0;
  let inCode = false;
  let inMath = false;
  let bracketDepth = 0;
  let parenDepth = 0;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '`' && trimmed[i - 1] !== '\\') {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;

    if (ch === '$' && trimmed[i - 1] !== '\\') {
      if (trimmed[i + 1] === '$') {
        i += 1;
      } else {
        inMath = !inMath;
      }
      continue;
    }
    if (inMath) continue;

    if (ch === '[') {
      bracketDepth += 1;
      continue;
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1;
      continue;
    }
    if (ch === '(' && trimmed[i - 1] === ']') {
      parenDepth += 1;
      continue;
    }
    if (ch === '(' && parenDepth > 0) {
      parenDepth += 1;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
      continue;
    }

    if (bracketDepth > 0 || parenDepth > 0) continue;

    if (ch === '.' || ch === '!' || ch === '?') {
      // Skip decimals like 3.14 or ellipsis ...
      if (ch === '.' && (/[0-9]/.test(trimmed[i + 1] ?? '') || trimmed[i + 1] === '.')) {
        continue;
      }
      // Advance over optional closing quotes / parentheses / citation brackets like ".[16]"
      let endIdx = i;
      while (endIdx + 1 < trimmed.length && /["'”’)\]]/.test(trimmed[endIdx + 1])) {
        endIdx += 1;
      }
      const nextChar = trimmed[endIdx + 1];
      if (nextChar && !/\s/.test(nextChar)) continue;

      if (ch === '.') {
        const beforeDot = trimmed.slice(Math.max(start, i - 16), i);
        if (ABBREV_END_RE.test(beforeDot)) continue;
      }

      const sentence = trimmed.slice(start, endIdx + 1).trim();
      if (sentence) sentences.push(sentence);
      start = endIdx + 1;
      while (start < trimmed.length && /\s/.test(trimmed[start])) {
        start += 1;
      }
      i = start - 1;
    }
  }

  const tail = trimmed.slice(start).trim();
  if (tail) sentences.push(tail);
  if (sentences.length <= 1) return [trimmed];

  const chunks: string[] = [];
  let current = '';
  for (const s of sentences) {
    if (!current) {
      current = s;
    } else if (current.length + 1 + s.length <= maxChunkChars) {
      current = `${current} ${s}`;
    } else {
      chunks.push(current);
      current = s;
    }
  }
  if (current) {
    // Avoid tiny trailing orphan chunk by merging into previous if short
    if (chunks.length > 0 && current.length < 180 && chunks[chunks.length - 1].length + current.length < maxChunkChars + 200) {
      chunks[chunks.length - 1] = `${chunks[chunks.length - 1]} ${current}`;
    } else {
      chunks.push(current);
    }
  }

  return chunks.length > 0 ? chunks : [trimmed];
}

function isBibliographyListBlock(raw: string): boolean {
  if (raw.length < 1800) return false;
  const lines = raw.split('\n');
  let bibHits = 0;
  for (const line of lines) {
    if (/^\s*(?:[-*+]\s+\[\d+\]|\[\d+\]\s+|\d+\.\s+[A-Z][a-z]+.*(?:19|20)\d{2})/.test(line)) {
      bibHits += 1;
    }
  }
  return bibHits >= 4;
}

const BODY_START_HEADING_RE =
  /^\s*#{1,6}\s+(?:abstract\b|summary\b|tl;?dr\b|(?:1\.?\s+)?introduction\b|(?:1\.?\s+)?overview\b|(?:1\.?\s+)?motivation\b|(?:1\.?\s+)?problem\s+formulation\b)/i;

const NON_BODY_SECTION_HEADING_RE =
  /^\s*(#{1,6})\s+(?:(?:appendix\s+[A-Z0-9]+[\s.:–—-]*)?(?:(?:\d+|[A-Z])\.?\s+)?)?(?:(?:leaderboard\s+)?references|bibliography|works\s+cited|authors?|author\s+contributions?|contributors?|acknowledg(?:e)?ments?|affiliations?|funding|competing\s+interests|conflict\s+of\s+interest|correspondence)\b/i;

const FIGURE_CAPTION_RE = /^\s*(?:\*{0,2})(?:figure|fig\.?|table|tab\.?|algorithm)\s*\d+/i;

const INSTITUTION_KEYWORD_RE =
  /\b(?:university|institute|laboratory|labs?\b|college|school\s+of|department\s+of|dept\.?\s+of|academy|research\s+center|research\s+lab|ai\s+lab|inc\.|corp\.|ltd\.|co\.,?\s*ltd|gmbh|google|deepmind|meta\s+ai|microsoft|nvidia|openai|anthropic|baidu|tencent|alibaba|bytedance|huawei|tsinghua|peking|stanford|mit|berkeley|cmu|eth\s+zurich|hkust|ntu|nus|sjtu|shanghai\s+jiao\s+tong|fudan|zhejiang|team)\b/i;

const PROSE_SIGNAL_RE =
  /\b(?:we|our|this\s+paper|this\s+work|in\s+this|propose|present|introduce|demonstrate|evaluate|achieve|however|therefore|specifically|furthermore|although|while|because|requires|enables|improves|outperforms|shows?)\b/gi;

/**
 * Identifies non-body metadata blocks (scraper headers, LaTeX styling macros, author rosters,
 * institution/affiliation blocks, emails, project URL lines, and footnote author notes)
 * so translation stays strictly focused on paper body prose.
 */
export function isNonBodyMetadataBlock(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;

  // Keep figure/table captions translatable as body content
  if (FIGURE_CAPTION_RE.test(trimmed)) return false;

  // 1. Jina/arXiv scraper header artifacts & raw LaTeX template commands
  if (/^(?:Title|URL Source|Published Time|Markdown Content)\s*:/i.test(trimmed)) return true;
  if (/\\(?:setthemecolor|titlelogocontent|uselogo|thepa|maketitle|documentclass|usepackage)\b/.test(trimmed)) {
    return true;
  }
  if (/^arXiv:\d{4}\.\d{4,5}(?:v\d+)?(?:\s+\[[^\]]+\])?/i.test(trimmed) && trimmed.length < 180) {
    return true;
  }

  // 2. Author footnotes (corresponding author, equal contribution, work done during...)
  if (
    /^[†‡∗*§¶\d\s]*(?:footnotetext|footnotemark|thanks)\s*:/i.test(trimmed) ||
    (trimmed.length <= 220 &&
      /(?:corresponding\s+authors?|equal\s+contribution|work\s+done\s+during|co-first\s+authors?|project\s+lead)/i.test(
        trimmed,
      ) &&
      (trimmed.match(PROSE_SIGNAL_RE)?.length ?? 0) < 2)
  ) {
    return true;
  }

  // 3. Pure project/code/homepage URL lines
  if (
    trimmed.length <= 260 &&
    /^(?:official\s+page|project\s+page|homepage|website|code|github|repo|model|dataset|demo|huggingface)\s*[:：]/i.test(
      trimmed,
    )
  ) {
    return true;
  }
  if (
    trimmed.length <= 220 &&
    /^(?:<)?https?:\/\/\S+(?:>)?$/i.test(trimmed)
  ) {
    return true;
  }

  // 4. Explicit Affiliation / Email / mailto lines (arXiv HTML author headers)
  const proseHits = trimmed.match(PROSE_SIGNAL_RE)?.length ?? 0;
  if (
    trimmed.length <= 1600 &&
    /(?:\bAffiliation\s*:|\bEmail\s*:|mailto:|footnotemark\s*:|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b)/i.test(
      trimmed,
    ) &&
    proseHits < 3
  ) {
    return true;
  }

  // 5. Short institution / lab / university / company / team lines without body prose
  if (trimmed.length <= 320 && proseHits < 2 && INSTITUTION_KEYWORD_RE.test(trimmed)) {
    const hasSentencePeriod = /[a-z]{3,}\.\s+[A-Z]/.test(trimmed);
    if (!hasSentencePeriod) return true;
  }

  // 6. Author name roster lines (e.g., "Zihao He Songhua Liu∗", "Alice Smith¹, Bob Jones²")
  if (trimmed.length <= 420 && proseHits === 0) {
    const cleanedForNames = trimmed
      .replace(/\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/[†‡∗*§¶¹²³⁴⁵⁶⁷⁸⁹⁰,;&·•|()]/g, ' ')
      .replace(/\b\d+\b/g, ' ')
      .trim();
    const words = cleanedForNames.split(/\s+/).filter(Boolean);
    const hasSentencePunct = /[.!?]\s+[A-Z]/.test(trimmed) || /[.!?]$/.test(trimmed);
    if (words.length >= 2 && words.length <= 40 && !hasSentencePunct) {
      const capWords = words.filter((w) => /^[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]*$/.test(w));
      if (capWords.length / words.length >= 0.72) {
        return true;
      }
    }
  }

  // 7. Standalone bibliographic entry paragraph (e.g., "[12] Author et al. Title. 2024.")
  if (/^\[\d+\]\s+[A-Z]/.test(trimmed) && /\b(?:19|20)\d{2}\b/.test(trimmed) && proseHits < 2) {
    return true;
  }

  return false;
}

function isScraperArtifactLine(raw: string): boolean {
  const t = raw.trim();
  return (
    /^(?:URL Source|Published Time)\s*:/i.test(t) ||
    /^Markdown Content\s*:$/i.test(t) ||
    /^\\(?:setthemecolor|titlelogocontent|uselogo)\b/i.test(t) ||
    (/^[0-9a-f]{6}\b/i.test(t) && /\\(?:setthemecolor|titlelogocontent)/i.test(t))
  );
}

export function hashBlock(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `b${(h >>> 0).toString(36)}`;
}

function isTableDivider(line: string): boolean {
  return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

export function parseMarkdownBlocks(
  markdown: string,
  githubRepo?: string | null,
): MarkdownBlock[] {
  const mediaNormalized = normalizeRichMediaMarkdown(markdown, githubRepo);
  const normalized = normalizeDisplayMath(mediaNormalized);
  const lines = normalized.split(/\r?\n/);
  const blocks: MarkdownBlock[] = [];
  const headingCounts = new Map<string, number>();

  const computeHeadingId = (rawHeadingLine: string): string | undefined => {
    const match = rawHeadingLine.trim().match(/^(#{2,3})\s+(.+?)\s*#*\s*$/);
    if (!match) return undefined;
    const text = match[2].replace(/[`*_]/g, '').trim();
    const base = slugifyHeading(text);
    const seen = headingCounts.get(base) ?? 0;
    headingCounts.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen + 1}`;
  };

  const hasExplicitBodyStart = lines.some((l) => BODY_START_HEADING_RE.test(l));
  let enteredBody = !hasExplicitBodyStart;
  let nonBodySectionLevel: number | null = null;

  let i = 0;
  const pushBlock = (
    kind: MarkdownBlockKind,
    rawLines: string[],
    translatable: boolean,
    headingId?: string,
    isContinuation = false,
    isMetadata = false,
  ) => {
    const raw = rawLines.join('\n').trim();
    if (!raw) return;
    blocks.push({
      index: blocks.length,
      kind,
      raw,
      hash: hashBlock(raw),
      translatable,
      ...(headingId ? { headingId } : {}),
      ...(isContinuation ? { isContinuation: true } : {}),
      ...(isMetadata ? { isMetadata: true } : {}),
    });
  };

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (/^\s*```/.test(line)) {
      const buf = [line];
      i += 1;
      while (i < lines.length) {
        buf.push(lines[i]);
        if (/^\s*```/.test(lines[i])) {
          i += 1;
          break;
        }
        i += 1;
      }
      pushBlock('code', buf, false);
      continue;
    }

    if (/^\s*\$\$\s*$/.test(line)) {
      const buf = [line];
      i += 1;
      while (i < lines.length) {
        buf.push(lines[i]);
        if (/^\s*\$\$\s*$/.test(lines[i])) {
          i += 1;
          break;
        }
        i += 1;
      }
      pushBlock('math_block', buf, false);
      continue;
    }

    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      pushBlock('hr', [line], false);
      i += 1;
      continue;
    }

    if (/^\s*#{1,6}\s+/.test(line)) {
      const levelMatch = line.trim().match(/^(#{1,6})\s+/);
      const level = levelMatch ? levelMatch[1].length : 2;
      if (BODY_START_HEADING_RE.test(line)) {
        enteredBody = true;
      }
      if (NON_BODY_SECTION_HEADING_RE.test(line)) {
        nonBodySectionLevel = level;
      } else if (nonBodySectionLevel !== null && level <= nonBodySectionLevel) {
        nonBodySectionLevel = null;
      }
      const headingId = computeHeadingId(line);
      const inNonBody = nonBodySectionLevel !== null;
      pushBlock('heading', [line], !inNonBody, headingId, false, inNonBody);
      i += 1;
      continue;
    }

    if (parseVideoBlock(line)) {
      pushBlock('video', [line], false);
      i += 1;
      continue;
    }

    if (/^\s*!\[.*\]\([^)\s]+\)\s*$/.test(line)) {
      pushBlock('image', [line], false);
      i += 1;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const buf = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        buf.push(lines[i]);
        i += 1;
      }
      pushBlock('table', buf, false);
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const buf = [line];
      i += 1;
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i]);
        i += 1;
      }
      const quoteRaw = buf.join('\n').trim();
      const skip = nonBodySectionLevel !== null || (!enteredBody && !FIGURE_CAPTION_RE.test(quoteRaw));
      pushBlock('blockquote', buf, !skip, undefined, false, skip);
      continue;
    }

    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
      const buf = [line];
      i += 1;
      while (
        i < lines.length &&
        lines[i].trim() &&
        (/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i]) || /^\s{2,}\S/.test(lines[i]))
      ) {
        buf.push(lines[i]);
        i += 1;
      }
      const listRaw = buf.join('\n').trim();
      const skip =
        nonBodySectionLevel !== null ||
        !enteredBody ||
        isBibliographyListBlock(listRaw) ||
        isNonBodyMetadataBlock(listRaw);
      pushBlock('list', buf, !skip, undefined, false, skip);
      continue;
    }

    const buf = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(?:```|\$\$|#{1,6}\s+|>\s?|(?:[-*+]|\d+\.)\s+|!\[[^\]]*\]\()/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1]))
    ) {
      buf.push(lines[i]);
      i += 1;
    }
    const rawJoined = buf.join('\n').trim();
    if (isScraperArtifactLine(rawJoined)) {
      continue;
    }
    const paraRaw = rawJoined.replace(/^Markdown Content:\s*\n+/i, '').trim();
    if (!paraRaw || isScraperArtifactLine(paraRaw)) {
      continue;
    }

    if (parseVideoBlock(paraRaw)) {
      pushBlock('video', [paraRaw], false);
      continue;
    }

    const isFrontMatterSkip = !enteredBody && !FIGURE_CAPTION_RE.test(paraRaw);
    const isMetaSkip =
      nonBodySectionLevel !== null || isFrontMatterSkip || isNonBodyMetadataBlock(paraRaw);

    if (isMetaSkip) {
      pushBlock('paragraph', [paraRaw], false, undefined, false, true);
    } else {
      const paraChunks = splitLongParagraphIntoChunks(paraRaw);
      paraChunks.forEach((chunk, chunkIdx) => {
        pushBlock('paragraph', [chunk], true, undefined, chunkIdx > 0, false);
      });
    }
  }

  return blocks;
}

export interface ProtectedText {
  masked: string;
  tokens: string[];
}

export function protectInlineTokens(text: string): ProtectedText {
  const tokens: string[] = [];
  let masked = text.replace(/`[^`\n]+`/g, (match) => {
    const idx = tokens.length;
    tokens.push(match);
    return `[[CODE_${idx}]]`;
  });
  masked = masked.replace(/\$(?!\$)([^$\n]+?)\$/g, (match) => {
    const idx = tokens.length;
    tokens.push(match);
    return `[[MATH_${idx}]]`;
  });
  // Protect compact citation/URL links like [16](https://arxiv.org/...) atomically
  masked = masked.replace(
    /\[((?:[\d,\s\-–—]+|https?:\/\/[^\]\s]+))\]\((https?:\/\/[^)\s]+)\)/g,
    (match) => {
      const idx = tokens.length;
      tokens.push(match);
      return `[[LINK_${idx}]]`;
    },
  );
  // Protect URL target of prose Markdown links so translators never corrupt (https://...)
  masked = masked.replace(/(\[[^\]\n]+\])(\(https?:\/\/[^)\s]+\))/g, (_m, label: string, urlPart: string) => {
    const idx = tokens.length;
    tokens.push(urlPart);
    return `${label}[[URL_${idx}]]`;
  });
  return { masked, tokens };
}

function escapeUnprotectedDollars(text: string): string {
  // WHY: NMT outputs like "$100" would otherwise open an unclosed KaTeX math block
  // once protected inline math tokens are restored.
  return text.replace(/(?<!\\)\$/g, '\\$');
}

export function restoreInlineTokens(translated: string, tokens: string[]): string {
  const safe = escapeUnprotectedDollars(translated);
  // Tolerate NMT engines converting [[...]] to full-width 【【...】】/spaced [ [ ... ] ] or translating CODE/MATH/LINK/URL into Chinese
  const replaceIdx = (full: string, rawIdx: string) => {
    const idx = Number(rawIdx);
    return Number.isInteger(idx) && idx >= 0 && idx < tokens.length ? tokens[idx] : full;
  };
  return safe
    .replace(
      /(?:\[\s*\[|【\s*【|［\s*［)\s*(?:CODE|MATH|LINK|URL|代码|数学|公式|链接|网址)\s*[_－—\-\s]*(\d+)\s*(?:\]\s*\]|】\s*】|］\s*］)/gi,
      replaceIdx,
    )
    .replace(
      /(?:【|\[)\s*(?:CODE|MATH|LINK|URL|代码|数学|公式|链接|网址)\s*[_－—\-]\s*(\d+)\s*(?:】|\])/gi,
      replaceIdx,
    );
}

const NMT_ERROR_BANNER_RE =
  /(?:MYMEMORY\s+WARNING|QUERY\s+LENGTH\s+LIMIT|INVALID\s+(?:SOURCE|TARGET)\s+LANGUAGE|PLEASE\s+SELECT\s+TWO\s+DISTINCT\s+LANGUAGES|TOO\s+MANY\s+REQUESTS|YOU\s+USED\s+ALL\s+AVAILABLE\s+FREE\s+TRANSLATIONS)/i;

// Detects classic UTF-8-bytes-decoded-as-Latin-1/Windows-1252 mojibake (e.g. "å®žéªŒ", "æ–¹æ³•", "ä¸­æ–‡", "Ã©", "â€”") and GBK U+FFFD ("锟斤拷")
const UTF8_MOJIBAKE_RE =
  /(?:[äåæçèéêë][\u0080-\u00bf]|[äåæçèé][\u0080-\u00bf\u2013\u2014\u2018-\u2022\u2026\u2030\u2039\u203a\u20ac\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2122]{2}|Ã[\u0080-\u00bf]|â€[\u0090-\u00bf\u2013-\u2022]|ï¼[\u0080-\u00bf]|锟斤拷)/;

// Stray C0 control characters (e.g. \b / \f from old unescaped LaTeX JSON parsing)
// eslint-disable-next-line no-control-regex
const CORRUPTED_CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/**
 * Decodes HTML entities / stray percent-encoded UTF-8 sequences returned by free NMT APIs,
 * and returns null if the translation is visibly garbled (U+FFFD, mojibake, control chars, or NMT warning banners)
 * so corrupted text is NEVER cached or rendered.
 */
export function sanitizeTranslatedText(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  let text = raw.replace(/\r\n/g, '\n').trim();
  if (!text) return null;

  // Reject strings corrupted by C0 control characters (e.g. legacy \beta -> \b + eta or \frac -> \f + rac)
  if (CORRUPTED_CONTROL_CHAR_RE.test(text)) return null;

  // Decode HTML entities returned by MyMemory / web NMT (e.g. &#39;, &quot;, &amp;)
  if (text.includes('&')) {
    text = decodeHtmlEntities(text);
  }

  // Decode stray double-escaped \uXXXX sequences (2+ consecutive escapes)
  if (/(?:\\u[0-9a-fA-F]{4}){2,}/.test(text)) {
    text = text.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
  }

  // Repair stray percent-encoded UTF-8 sequences outside http(s) URLs (e.g. %E4%B8%AD%E6%96%87)
  if (/(?:%[0-9A-Fa-f]{2}){2,}/.test(text) && !/https?:\/\//i.test(text)) {
    try {
      const decoded = decodeURIComponent(text);
      if (decoded && !decoded.includes('\uFFFD')) {
        text = decoded;
      }
    } catch {
      // keep original if not valid URI encoding
    }
  }

  text = text.trim();
  if (!text) return null;

  // Reject visibly garbled / error translations
  if (text.includes('\uFFFD')) return null;
  if (NMT_ERROR_BANNER_RE.test(text)) return null;
  if (UTF8_MOJIBAKE_RE.test(text)) return null;

  return text;
}

export function isValidTranslationText(raw: string | undefined | null): boolean {
  if (!raw) return false;
  return sanitizeTranslatedText(raw) !== null;
}

/**
 * Filters and sanitizes a cached translation map from IndexedDB, dropping stale garbled entries
 * (U+FFFD, mojibake, NMT quota banners, C0 control chars) so they are transparently re-translated.
 */
export function sanitizeTranslationMap(
  map: Record<string, string>,
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(map)) {
    const sanitized = sanitizeTranslatedText(value);
    if (sanitized) {
      clean[key] = sanitized;
    }
  }
  return clean;
}

function escapeXmlChars(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Protects inline code, LaTeX math, and Markdown link URLs using DeepL native XML ignore tags (<x id="i"/>),
 * escaping non-tag <, >, & first so inequalities (e.g. a < b) never break XML parsing.
 */
export function protectInlineTokensXml(text: string): ProtectedText {
  const tokens: string[] = [];
  let masked = text.replace(/`[^`\n]+`/g, (match) => {
    const idx = tokens.length;
    tokens.push(match);
    return `\u0000TAG${idx}\u0000`;
  });
  masked = masked.replace(/\$(?!\$)([^$\n]+?)\$/g, (match) => {
    const idx = tokens.length;
    tokens.push(match);
    return `\u0000TAG${idx}\u0000`;
  });
  masked = masked.replace(
    /\[((?:[\d,\s\-–—]+|https?:\/\/[^\]\s]+))\]\((https?:\/\/[^)\s]+)\)/g,
    (match) => {
      const idx = tokens.length;
      tokens.push(match);
      return `\u0000TAG${idx}\u0000`;
    },
  );
  masked = masked.replace(/(\[[^\]\n]+\])(\(https?:\/\/[^)\s]+\))/g, (_m, label: string, urlPart: string) => {
    const idx = tokens.length;
    tokens.push(urlPart);
    return `${label}\u0000TAG${idx}\u0000`;
  });
  masked = escapeXmlChars(masked).replace(/\u0000TAG(\d+)\u0000/g, '<x id="$1"/>');
  return { masked, tokens };
}

export function restoreInlineTokensXml(translated: string, tokens: string[]): string {
  const safe = escapeUnprotectedDollars(translated);
  const restored = safe.replace(/<\s*x\s+id\s*=\s*["']?(\d+)["']?\s*\/?>/gi, (full, rawIdx) => {
    const idx = Number(rawIdx);
    return Number.isInteger(idx) && idx >= 0 && idx < tokens.length ? tokens[idx] : full;
  });
  return restored
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function repairBrokenMarkdownLinks(text: string): string {
  return text
    .replace(/\]\s*[（(]\s*(https?:\/\/[^）)\s]+)\s*[）)]/g, ']($1)')
    .replace(/\[\s*\[(\d+)\]\((https?:\/\/[^)\s]+)\)\s*\]/g, '[[$1]($2)]');
}

/**
 * Adds clean visual breathing breaks inside long translated Chinese prose paragraphs (>220 chars)
 * so phone readers never face a 30-line unbroken wall of text (also heals cached broken links).
 */
export function formatReadableZhText(zh: string, kind: MarkdownBlockKind): string {
  const sanitized = sanitizeTranslatedText(zh);
  if (!sanitized) return '';
  const cleaned = repairBrokenMarkdownLinks(sanitized).trim();
  if (kind !== 'paragraph' || cleaned.includes('\n\n') || cleaned.length <= 220) {
    return cleaned;
  }

  const sentences: string[] = [];
  let start = 0;
  let inCode = false;
  let inMath = false;
  let bracketDepth = 0;
  let parenDepth = 0;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === '`' && cleaned[i - 1] !== '\\') {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (ch === '$' && cleaned[i - 1] !== '\\') {
      if (cleaned[i + 1] === '$') i += 1;
      else inMath = !inMath;
      continue;
    }
    if (inMath) continue;
    if (ch === '[') {
      bracketDepth += 1;
      continue;
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1;
      continue;
    }
    if (ch === '(' && cleaned[i - 1] === ']') {
      parenDepth += 1;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
      continue;
    }
    if (bracketDepth > 0 || parenDepth > 0) continue;

    if (ch === '。' || ch === '！' || ch === '？') {
      let endIdx = i;
      while (endIdx + 1 < cleaned.length && /[”’"'）)\]]/.test(cleaned[endIdx + 1])) {
        endIdx += 1;
      }
      const part = cleaned.slice(start, endIdx + 1).trim();
      if (part) sentences.push(part);
      start = endIdx + 1;
      i = endIdx;
    }
  }
  const rest = cleaned.slice(start).trim();
  if (rest) sentences.push(rest);
  if (sentences.length <= 2) return cleaned;

  const groups: string[] = [];
  let buf = '';
  for (const s of sentences) {
    if (!buf) {
      buf = s;
    } else if (buf.length < 135 || buf.length + s.length <= 185) {
      buf += s;
    } else {
      groups.push(buf);
      buf = s;
    }
  }
  if (buf) {
    if (groups.length > 0 && buf.length < 65) {
      groups[groups.length - 1] += buf;
    } else {
      groups.push(buf);
    }
  }

  return groups.join('\n\n');
}

export function stripMarkdownPrefix(raw: string): { prefix: string; body: string } {
  const heading = raw.match(/^(\s*#{1,6}\s+)([\s\S]+)$/);
  if (heading) return { prefix: heading[1], body: heading[2] };

  const quote = raw.match(/^(\s*>\s+)([\s\S]+)$/);
  if (quote && !raw.includes('\n')) return { prefix: quote[1], body: quote[2] };

  const bullet = raw.match(/^(\s*(?:[-*+]|\d+\.)\s+)([\s\S]+)$/);
  if (bullet && !raw.includes('\n')) return { prefix: bullet[1], body: bullet[2] };

  return { prefix: '', body: raw };
}

export function postProcessAcademicZh(text: string): string {
  return repairBrokenMarkdownLinks(text)
    .replace(/代币(?:使用量|数量|预算|长度|消耗|开销|计数)/g, (m) => m.replace('代币', 'token '))
    .replace(/(\d+)\s*个?代币/g, '$1 个 token')
    .replace(/代币/g, 'token');
}

function resolveDeepLEndpoint(apiKey: string): string {
  return apiKey.trim().endsWith(':fx')
    ? 'https://api-free.deepl.com/v2/translate'
    : 'https://api.deepl.com/v2/translate';
}

export async function translateBlocksWithDeepL(params: {
  blocks: MarkdownBlock[];
  settings: DeepLSettings;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<Record<string, string>> {
  const { blocks, settings, signal, fetchImpl } = params;
  const apiKey = settings.apiKey.trim();
  if (!apiKey) {
    throw new Error('未配置 DeepL API Key');
  }

  const prepared = blocks.map((block) => {
    const { prefix, body } = stripMarkdownPrefix(block.raw);
    const prot = protectInlineTokensXml(body);
    return { block, prefix, prot };
  });

  const payload = JSON.stringify({
    text: prepared.map((p) => p.prot.masked),
    source_lang: 'EN',
    target_lang: 'ZH-HANS',
    tag_handling: 'xml',
    ignore_tags: ['x'],
  });

  const res = await proxyPostText({
    url: resolveDeepLEndpoint(apiKey),
    contentType: 'application/json',
    authHeader: `DeepL-Auth-Key ${apiKey}`,
    body: payload,
    signal,
    fetchImpl,
  });

  if (!res.ok) {
    throw new Error(`DeepL 请求失败 (${res.status}): ${res.body.slice(0, 140)}`);
  }

  const json = JSON.parse(res.body) as {
    translations?: Array<{ text?: string }>;
  };
  const items = json.translations ?? [];
  const out: Record<string, string> = {};
  prepared.forEach((item, idx) => {
    const translated = items[idx]?.text;
    if (typeof translated === 'string' && translated.trim()) {
      const restored = restoreInlineTokensXml(translated.trim(), item.prot.tokens);
      const cleanFinal = sanitizeTranslatedText(postProcessAcademicZh(restored));
      if (cleanFinal) {
        out[item.block.hash] = `${item.prefix}${cleanFinal}`;
      }
    }
  });
  return out;
}

export async function testDeepLConnection(apiKey: string): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
}> {
  const key = apiKey.trim();
  if (!key) {
    return { ok: false, latencyMs: 0, message: '请先填写 DeepL API Key' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  const start = performance.now();
  try {
    const res = await proxyPostText({
      url: resolveDeepLEndpoint(key),
      contentType: 'application/json',
      authHeader: `DeepL-Auth-Key ${key}`,
      body: JSON.stringify({
        text: ['Attention Is All You Need'],
        source_lang: 'EN',
        target_lang: 'ZH-HANS',
      }),
      signal: controller.signal,
    });
    const latencyMs = Math.round(performance.now() - start);
    if (!res.ok) {
      return { ok: false, latencyMs, message: `HTTP ${res.status}: ${res.body.slice(0, 120)}` };
    }
    const parsed = JSON.parse(res.body) as { translations?: Array<{ text?: string }> };
    const sample = parsed.translations?.[0]?.text ?? '';
    return { ok: true, latencyMs, message: `DeepL 连接成功 (${latencyMs}ms)：${sample}` };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    return {
      ok: false,
      latencyMs,
      message: `DeepL 连接失败: ${err instanceof Error ? err.message : '网络异常'}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

type FreeNmtEndpointId = 'clients5_batch' | 'google_batch' | 'google_gtx' | 'mymemory';

const FREE_NMT_COOLDOWN_MS = 10 * 60 * 1000;
const freeNmtCooldownUntil = new Map<FreeNmtEndpointId, number>();

export function resetFreeNmtCooldowns(): void {
  freeNmtCooldownUntil.clear();
}

function isFreeNmtEndpointCoolingDown(id: FreeNmtEndpointId): boolean {
  const until = freeNmtCooldownUntil.get(id);
  if (!until) return false;
  if (Date.now() >= until) {
    freeNmtCooldownUntil.delete(id);
    return false;
  }
  return true;
}

function markFreeNmtEndpointCooldown(id: FreeNmtEndpointId, ms = FREE_NMT_COOLDOWN_MS): void {
  freeNmtCooldownUntil.set(id, Date.now() + ms);
}

/**
 * Parses all known response shapes of Google `translate_a/t?client=dict-chrome-ex`:
 * - `["译文1", "译文2"]` (explicit `sl=en`)
 * - `[["译文1", "en"], ["译文2", "en"]]` (`sl=auto`)
 * - `"单个译文"` (single-item string response)
 */
export function parseGoogleBatchTranslateResponse(
  rawBody: string,
  expectedCount: number,
): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (typeof parsed === 'string') {
    return expectedCount === 1 ? [parsed] : null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item === 'string') {
      out.push(item);
    } else if (Array.isArray(item) && typeof item[0] === 'string') {
      out.push(item[0]);
    } else {
      return null;
    }
  }
  return out.length === expectedCount ? out : null;
}

async function translateBatchViaGoogleDict(
  texts: string[],
  endpointId: 'clients5_batch' | 'google_batch',
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<string[]> {
  const host =
    endpointId === 'clients5_batch'
      ? 'https://clients5.google.com'
      : 'https://translate.googleapis.com';
  const url = `${host}/translate_a/t?client=dict-chrome-ex&sl=en&tl=zh-CN`;
  const body = texts.map((t) => `q=${encodeURIComponent(t)}`).join('&');
  const res = await proxyPostText({
    url,
    contentType: 'application/x-www-form-urlencoded;charset=UTF-8',
    body,
    signal,
    fetchImpl,
  });
  if (!res.ok) {
    if (res.status === 429 || res.status === 403) {
      markFreeNmtEndpointCooldown(endpointId);
    }
    throw new Error(`Google Batch NMT (${endpointId}) HTTP ${res.status}`);
  }
  const items = parseGoogleBatchTranslateResponse(res.body, texts.length);
  if (!items) {
    throw new Error(`Google Batch NMT (${endpointId}) 返回格式异常`);
  }
  const cleaned: string[] = [];
  for (const rawItem of items) {
    const clean = sanitizeTranslatedText(rawItem);
    if (!clean) {
      throw new Error(`Google Batch NMT (${endpointId}) 返回空译文或异常编码`);
    }
    cleaned.push(clean);
  }
  return cleaned;
}

async function translateSingleViaGoogleNmt(
  text: string,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<string> {
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t';
  const body = `q=${encodeURIComponent(text)}`;
  const res = await proxyPostText({
    url,
    contentType: 'application/x-www-form-urlencoded;charset=UTF-8',
    body,
    signal,
    fetchImpl,
  });
  if (!res.ok) {
    if (res.status === 429 || res.status === 403) {
      markFreeNmtEndpointCooldown('google_gtx');
    }
    throw new Error(`Google NMT HTTP ${res.status}`);
  }
  const data = JSON.parse(res.body) as unknown[];
  const segments = Array.isArray(data?.[0]) ? (data[0] as unknown[][]) : [];
  const joined = segments
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('');
  const clean = sanitizeTranslatedText(joined);
  if (!clean) {
    throw new Error('Google NMT 返回空译文或异常编码');
  }
  return clean;
}

async function translateSingleViaMyMemory(
  text: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  // Chunk to <= 440 chars per MyMemory free API limit
  const chunks: string[] = [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  let cur = '';
  for (const s of sentences) {
    if ((cur + ' ' + s).trim().length > 440 && cur) {
      chunks.push(cur.trim());
      cur = s;
    } else {
      cur = cur ? `${cur} ${s}` : s;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());

  const parts: string[] = [];
  for (const chunk of chunks) {
    const target = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk.slice(0, 450))}&langpair=en|zh-CN&de=scholarpulse@users.noreply.github.com`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let res: Response;
    try {
      res = await fetchImpl(proxiedAcademicUrl(target), { signal: controller.signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new Error(`MyMemory 请求超时或网络异常`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    if (!res.ok) {
      if (res.status === 429) markFreeNmtEndpointCooldown('mymemory');
      throw new Error(`MyMemory HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      responseData?: { translatedText?: string };
      responseStatus?: number | string;
    };
    const respStatus = Number(data.responseStatus ?? 200);
    if (Number.isFinite(respStatus) && respStatus !== 200) {
      if (respStatus === 429) markFreeNmtEndpointCooldown('mymemory');
      throw new Error(`MyMemory 响应异常 (${respStatus})`);
    }
    const rawText = data.responseData?.translatedText ?? '';
    if (NMT_ERROR_BANNER_RE.test(rawText)) {
      markFreeNmtEndpointCooldown('mymemory');
      throw new Error('MyMemory 今日免费配额已用尽');
    }
    const clean = sanitizeTranslatedText(rawText);
    if (!clean) throw new Error('MyMemory 返回空译文、配额告警或乱码');
    parts.push(clean);
  }
  return parts.join('');
}

export async function translateBlocksWithFreeNmt(params: {
  blocks: MarkdownBlock[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<{ translations: Record<string, string>; provider: 'google' | 'mymemory' }> {
  const { blocks, signal, fetchImpl } = params;
  const out: Record<string, string> = {};
  let provider: 'google' | 'mymemory' = 'google';

  const prepared = blocks
    .map((block) => {
      const { prefix, body } = stripMarkdownPrefix(block.raw);
      if (!/[A-Za-z]{2,}/.test(body)) return null;
      const prot = protectInlineTokens(body);
      return { block, prefix, prot };
    })
    .filter((item): item is { block: MarkdownBlock; prefix: string; prot: ProtectedText } =>
      Boolean(item),
    );

  if (prepared.length === 0) {
    return { translations: out, provider };
  }

  // Group blocks into safe multi-q batches (<= 8 items and <= 3200 chars) so 1 HTTP request
  // translates an entire batch instead of spamming 8 concurrent POSTs and tripping HTTP 429.
  const groups: Array<typeof prepared> = [];
  let curGroup: typeof prepared = [];
  let curChars = 0;
  for (const item of prepared) {
    const len = item.prot.masked.length;
    if (curGroup.length > 0 && (curGroup.length >= 8 || curChars + len > 3200)) {
      groups.push(curGroup);
      curGroup = [];
      curChars = 0;
    }
    curGroup.push(item);
    curChars += len;
  }
  if (curGroup.length > 0) groups.push(curGroup);

  const remaining: typeof prepared = [];
  let lastError: Error | null = null;

  for (const group of groups) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const batchTexts = group.map((g) => g.prot.masked);
    let batchTranslated: string[] | null = null;
    const batchEndpoints: Array<'clients5_batch' | 'google_batch'> = [
      'clients5_batch',
      'google_batch',
    ];
    for (const ep of batchEndpoints) {
      if (isFreeNmtEndpointCoolingDown(ep)) continue;
      try {
        batchTranslated = await translateBatchViaGoogleDict(batchTexts, ep, signal, fetchImpl);
        provider = 'google';
        break;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (batchTranslated) {
      group.forEach((item, idx) => {
        const rawZh = batchTranslated![idx];
        if (!rawZh) return;
        const restored = restoreInlineTokens(rawZh.trim(), item.prot.tokens);
        const cleanFinal = sanitizeTranslatedText(postProcessAcademicZh(restored));
        if (cleanFinal) {
          out[item.block.hash] = `${item.prefix}${cleanFinal}`;
        }
      });
    } else {
      remaining.push(...group);
    }
  }

  // Fallback per-block ONLY for groups where both batched dict-chrome-ex endpoints failed
  if (remaining.length > 0) {
    const results = await Promise.allSettled(
      remaining.map(async (item) => {
        let translated = '';
        let gtxErr: Error | null = null;
        if (!isFreeNmtEndpointCoolingDown('google_gtx')) {
          try {
            translated = await translateSingleViaGoogleNmt(item.prot.masked, signal, fetchImpl);
            provider = 'google';
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') throw err;
            gtxErr = err instanceof Error ? err : new Error(String(err));
          }
        }
        if (!translated) {
          if (!isFreeNmtEndpointCoolingDown('mymemory')) {
            provider = 'mymemory';
            translated = await translateSingleViaMyMemory(item.prot.masked, signal, fetchImpl);
          } else {
            throw gtxErr ?? lastError ?? new Error('免 Key 翻译通道暂时限流，请稍后重试或配置 DeepL / BYOK');
          }
        }
        const restored = restoreInlineTokens(translated.trim(), item.prot.tokens);
        const cleanFinal = sanitizeTranslatedText(postProcessAcademicZh(restored));
        if (cleanFinal) {
          out[item.block.hash] = `${item.prefix}${cleanFinal}`;
        }
      }),
    );

    // Re-throw AbortError immediately if cancelled
    for (const r of results) {
      if (r.status === 'rejected' && r.reason instanceof Error && r.reason.name === 'AbortError') {
        throw r.reason;
      }
    }

    // Preserve partial successes; only throw if zero blocks translated across the entire call
    if (Object.keys(out).length === 0) {
      const firstRejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (firstRejected) {
        throw firstRejected.reason instanceof Error
          ? firstRejected.reason
          : new Error(String(firstRejected.reason));
      }
      if (lastError) throw lastError;
    }
  }

  return { translations: out, provider };
}

export async function translateBlocksWithByok(params: {
  blocks: MarkdownBlock[];
  paperTitle: string;
  settings: ByokSettings;
  signal?: AbortSignal;
}): Promise<Record<string, string>> {
  const { blocks, paperTitle, settings, signal } = params;
  if (!hasLlmConfigured(settings)) {
    throw new Error('请先在设置页配置 BYOK API Key 或接入本地 Magpie 网关以使用大模型精译');
  }

  const protectedMap = new Map<string, ProtectedText>();
  const payloadItems = blocks.map((block) => {
    const p = protectInlineTokens(block.raw);
    protectedMap.set(block.hash, p);
    return { id: block.hash, text: p.masked };
  });

  const parsed = await completeJsonWithFallback<{ translations?: Record<string, string> }>({
    config: settings,
    temperature: 0.2,
    signal,
    messages: [
      {
        role: 'system',
        content: [
          '你是顶尖 AI 论文双语翻译专家。',
          '将输入的 Markdown 段落数组准确、地道地翻译成简体中文。',
          '严格保留所有 Markdown 语法（如 #, ##, -, 1., >, **）以及形如 [[MATH_0]]、[[CODE_1]] 的占位符原样不变，不要翻译或改写占位符！',
          '严格输出合法 JSON：{"translations": {"<id>": "<中文译文>"}}，不要输出额外解释文字。',
        ].join('\n'),
      },
      {
        role: 'user',
        content: JSON.stringify({ paper: paperTitle, blocks: payloadItems }),
      },
    ],
  });

  const rawTranslations = parsed.translations ?? {};
  const restored: Record<string, string> = {};
  for (const block of blocks) {
    const translated = rawTranslations[block.hash];
    if (typeof translated === 'string' && translated.trim()) {
      const p = protectedMap.get(block.hash);
      const rawRestored = p
        ? restoreInlineTokens(translated.trim(), p.tokens)
        : translated.trim();
      const cleanFinal = sanitizeTranslatedText(postProcessAcademicZh(rawRestored));
      if (cleanFinal) {
        restored[block.hash] = cleanFinal;
      }
    }
  }
  return restored;
}

export async function translateBlocksWithEngine(params: {
  engine: TranslationEngine;
  blocks: MarkdownBlock[];
  paperTitle: string;
  byok: ByokSettings;
  deepl: DeepLSettings;
  signal?: AbortSignal;
}): Promise<{
  translations: Record<string, string>;
  usedSource: 'free_nmt' | 'deepl' | 'byok';
  fallbackNotice: string | null;
}> {
  const { engine, blocks, paperTitle, byok, deepl, signal } = params;

  if (engine === 'deepl') {
    if (deepl.apiKey.trim()) {
      try {
        const res = await translateBlocksWithDeepL({ blocks, settings: deepl, signal });
        return { translations: res, usedSource: 'deepl', fallbackNotice: null };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        const free = await translateBlocksWithFreeNmt({ blocks, signal });
        return {
          translations: free.translations,
          usedSource: 'free_nmt',
          fallbackNotice: `DeepL 暂不可用（${err instanceof Error ? err.message : '异常'}），已自动降级为免 Key 神经机翻`,
        };
      }
    }
    const free = await translateBlocksWithFreeNmt({ blocks, signal });
    return {
      translations: free.translations,
      usedSource: 'free_nmt',
      fallbackNotice: '未配置 DeepL Key，已自动使用免 Key 神经机翻（Google NMT）',
    };
  }

  if (engine === 'byok') {
    if (hasLlmConfigured(byok)) {
      try {
        const res = await translateBlocksWithByok({ blocks, paperTitle, settings: byok, signal });
        return { translations: res, usedSource: 'byok', fallbackNotice: null };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        const free = await translateBlocksWithFreeNmt({ blocks, signal });
        return {
          translations: free.translations,
          usedSource: 'free_nmt',
          fallbackNotice: `BYOK 精译暂不可用（${err instanceof Error ? err.message : '异常'}），已自动降级为免 Key 神经机翻`,
        };
      }
    }
    const free = await translateBlocksWithFreeNmt({ blocks, signal });
    return {
      translations: free.translations,
      usedSource: 'free_nmt',
      fallbackNotice: '未配置 BYOK Key，已自动降级为免 Key 神经机翻（Google NMT）',
    };
  }

  const free = await translateBlocksWithFreeNmt({ blocks, signal });
  return { translations: free.translations, usedSource: 'free_nmt', fallbackNotice: null };
}

/**
 * Collects translatable block hashes starting at a TOC heading anchor (the heading itself +
 * up to `maxFollowing` subsequent translatable blocks) so jumping via TOC translates the
 * destination section immediately before off-screen paragraphs.
 */
export function collectSectionPriorityHashes(
  blocks: readonly MarkdownBlock[],
  headingId: string,
  maxFollowing = 8,
): string[] {
  const startIdx = blocks.findIndex((b) => b.headingId === headingId);
  if (startIdx < 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (block: MarkdownBlock | undefined) => {
    if (!block || !block.translatable || seen.has(block.hash)) return;
    seen.add(block.hash);
    out.push(block.hash);
  };
  add(blocks[startIdx]);
  for (let i = startIdx + 1; i < blocks.length && out.length < maxFollowing + 1; i += 1) {
    add(blocks[i]);
  }
  return out;
}

/**
 * Collects translatable H2/H3 TOC heading hashes so all section titles can be translated in
 * a single tiny batch and immediately appear bilingually inside the TOC drawer.
 */
export function collectTocHeadingHashes(blocks: readonly MarkdownBlock[], maxHeadings = 20): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const b of blocks) {
    if (b.kind === 'heading' && b.headingId && b.translatable && !seen.has(b.hash)) {
      seen.add(b.hash);
      out.push(b.hash);
      if (out.length >= maxHeadings) break;
    }
  }
  return out;
}

export interface PriorityTranslationQueues {
  urgent: string[];
  prefetch: string[];
}

/**
 * Pure two-tier translation queue merger:
 * - `'urgent'` incoming hashes (viewport visible or TOC jump target) jump straight to the
 *   front of `urgent` in their exact reading order, deduplicating any stale positions.
 * - `'prefetch'` incoming hashes append to `prefetch` if not already translated/in-flight/queued.
 */
export function mergePriorityTranslationQueue(
  current: PriorityTranslationQueues,
  incoming: readonly string[],
  mode: 'urgent' | 'prefetch',
  translated: Readonly<Record<string, string>>,
  validHashes: ReadonlySet<string>,
  inFlight: ReadonlySet<string>,
): { queues: PriorityTranslationQueues; addedUrgent: boolean; addedPrefetch: boolean } {
  const fresh: string[] = [];
  const freshSet = new Set<string>();
  for (const h of incoming) {
    if (!validHashes.has(h) || translated[h] || inFlight.has(h) || freshSet.has(h)) continue;
    freshSet.add(h);
    fresh.push(h);
  }
  if (fresh.length === 0) {
    return { queues: current, addedUrgent: false, addedPrefetch: false };
  }

  if (mode === 'urgent') {
    const remainingUrgent = current.urgent.filter(
      (h) => !freshSet.has(h) && !translated[h] && !inFlight.has(h) && validHashes.has(h),
    );
    const remainingPrefetch = current.prefetch.filter(
      (h) => !freshSet.has(h) && !translated[h] && !inFlight.has(h) && validHashes.has(h),
    );
    return {
      queues: {
        urgent: [...fresh, ...remainingUrgent],
        prefetch: remainingPrefetch,
      },
      addedUrgent: true,
      addedPrefetch: false,
    };
  }

  const urgentSet = new Set(current.urgent);
  const prefetchSet = new Set(current.prefetch);
  const toAppend = fresh.filter((h) => !urgentSet.has(h) && !prefetchSet.has(h));
  if (toAppend.length === 0) {
    return { queues: current, addedUrgent: false, addedPrefetch: false };
  }
  return {
    queues: {
      urgent: current.urgent,
      prefetch: [...current.prefetch, ...toAppend],
    },
    addedUrgent: false,
    addedPrefetch: true,
  };
}

/**
 * Computes which TOC heading is currently active given heading DOM `top` coordinates
 * relative to the viewport (top <= anchorOffsetPx wins; when scrolled to the bottom of
 * the page, prefers the last visible heading so short tail sections highlight properly).
 */
export function findActiveHeadingId(
  headingTops: readonly { id: string; top: number }[],
  anchorOffsetPx = 96,
  opts?: { isAtPageBottom?: boolean; viewportHeight?: number },
): string | null {
  if (headingTops.length === 0) return null;
  if (opts?.isAtPageBottom) {
    const vh = opts.viewportHeight ?? 844;
    for (let i = headingTops.length - 1; i >= 0; i -= 1) {
      if (headingTops[i].top < vh - 40) {
        return headingTops[i].id;
      }
    }
  }
  let active: string | null = null;
  for (const item of headingTops) {
    if (item.top <= anchorOffsetPx) {
      active = item.id;
    } else {
      break;
    }
  }
  return active ?? headingTops[0].id;
}
