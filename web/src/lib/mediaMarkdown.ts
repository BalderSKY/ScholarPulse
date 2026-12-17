export type VideoProvider = 'direct' | 'github_asset' | 'youtube' | 'bilibili' | 'vimeo';

export interface VideoDescriptor {
  provider: VideoProvider;
  url: string;
  title?: string;
  embedUrl?: string;
  thumbnailUrl?: string;
}

const GITHUB_REPO_RE = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i;
const DIRECT_VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|ogv)(?:[?#][^\s]*)?$/i;
const GITHUB_ATTACHMENT_RE = /^https?:\/\/github\.com\/user-attachments\/assets\/[a-z0-9-]+$/i;
const YOUTUBE_WATCH_RE =
  /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?.*?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&#/].*)?$/i;
const BILIBILI_BV_RE =
  /^https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/(BV[0-9A-Za-z]+)(?:[/?#].*)?$/i;
const VIMEO_RE = /^https?:\/\/(?:www\.)?vimeo\.com\/(\d+)(?:[/?#].*)?$/i;

export function extractGithubSlug(githubRepo?: string | null): string | null {
  if (!githubRepo) return null;
  const m = githubRepo.trim().match(GITHUB_REPO_RE);
  if (!m) return null;
  return m[1].replace(/\.git$/i, '').replace(/\/+$/, '');
}

/**
 * Resolves relative asset paths inside GitHub READMEs (e.g. `assets/demo.png`, `./images/a.mp4`)
 * to `https://raw.githubusercontent.com/<owner>/<repo>/HEAD/<path>`.
 */
export function resolveRepoAssetUrl(src: string, githubRepo?: string | null): string {
  const cleaned = src.trim().replace(/&amp;/g, '&');
  if (!cleaned) return cleaned;
  if (/^(?:https?:|data:|mailto:|#)/i.test(cleaned)) {
    return cleaned;
  }
  const slug = extractGithubSlug(githubRepo);
  if (!slug) return cleaned;
  const rel = cleaned.replace(/^\.?\//, '');
  return `https://raw.githubusercontent.com/${slug}/HEAD/${rel}`;
}

export function classifyVideoUrl(url: string, title?: string): VideoDescriptor | null {
  const cleaned = url.trim().replace(/^<|>$/g, '');
  if (!/^https?:\/\//i.test(cleaned)) return null;

  if (DIRECT_VIDEO_EXT_RE.test(cleaned)) {
    return { provider: 'direct', url: cleaned, title };
  }
  if (GITHUB_ATTACHMENT_RE.test(cleaned)) {
    return { provider: 'github_asset', url: cleaned, title };
  }
  const yt = cleaned.match(YOUTUBE_WATCH_RE);
  if (yt) {
    const vid = yt[1];
    return {
      provider: 'youtube',
      url: cleaned,
      title,
      embedUrl: `https://www.youtube-nocookie.com/embed/${vid}?autoplay=1&playsinline=1`,
      thumbnailUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
    };
  }
  const bili = cleaned.match(BILIBILI_BV_RE);
  if (bili) {
    const bvid = bili[1];
    return {
      provider: 'bilibili',
      url: cleaned,
      title,
      embedUrl: `https://player.bilibili.com/player.html?bvid=${bvid}&high_quality=1&danmaku=0`,
    };
  }
  const vimeo = cleaned.match(VIMEO_RE);
  if (vimeo) {
    const vid = vimeo[1];
    return {
      provider: 'vimeo',
      url: cleaned,
      title,
      embedUrl: `https://player.vimeo.com/video/${vid}?autoplay=1`,
    };
  }
  return null;
}

/**
 * Parses a standalone video block line (`:::video[URL]`, bare video URL, or single Markdown link to video).
 */
export function parseVideoBlock(raw: string): VideoDescriptor | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\n')) return null;

  const custom = trimmed.match(/^:::video\[([^\]]+)\](?:\(([^)]*)\))?$/);
  if (custom) {
    const url = custom[1].trim();
    const title = custom[2]?.trim() || undefined;
    if (!/^https?:\/\//i.test(url)) return null;
    return classifyVideoUrl(url, title) ?? { provider: 'direct', url, title };
  }

  // Single Markdown link pointing directly to a video URL
  const mdLink = trimmed.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
  if (mdLink) {
    return classifyVideoUrl(mdLink[2], mdLink[1].trim());
  }

  // Bare URL or <URL>
  const bare = trimmed.replace(/^<|>$/g, '');
  if (!/\s/.test(bare)) {
    return classifyVideoUrl(bare);
  }
  return null;
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  thinsp: ' ',
  ensp: ' ',
  emsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  times: '×',
  divide: '÷',
  plusmn: '±',
  minus: '−',
  le: '≤',
  ge: '≥',
  ne: '≠',
  approx: '≈',
  sim: '∼',
  rarr: '→',
  larr: '←',
  harr: '↔',
  rArr: '⇒',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  theta: 'θ',
  lambda: 'λ',
  mu: 'μ',
  pi: 'π',
  sigma: 'σ',
  omega: 'ω',
  Delta: 'Δ',
  Sigma: 'Σ',
  Omega: 'Ω',
  infin: '∞',
};

function safeFromCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp < 0x1 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return '';
  }
  return String.fromCodePoint(cp);
}

export function decodeHtmlEntities(text: string): string {
  if (!text || !text.includes('&')) return text;
  return text
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (full, hex: string) => {
      const ch = safeFromCodePoint(parseInt(hex, 16));
      return ch || full;
    })
    .replace(/&#([0-9]{1,7});/g, (full, dec: string) => {
      const ch = safeFromCodePoint(parseInt(dec, 10));
      return ch || full;
    })
    .replace(/&([a-zA-Z]{2,12});/g, (full, name: string) => {
      return NAMED_HTML_ENTITIES[name] ?? NAMED_HTML_ENTITIES[name.toLowerCase()] ?? full;
    });
}

function parseHtmlAttr(tag: string, attr: string): string | null {
  const re = new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = tag.match(re);
  return m ? decodeHtmlEntities((m[1] ?? m[2] ?? m[3] ?? '').trim()) : null;
}

function cleanInlineHtmlText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**')
      .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*')
      .replace(/<(?:code|kbd)\b[^>]*>([\s\S]*?)<\/(?:code|kbd)>/gi, '`$1`')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function convertHtmlTableToMarkdown(tableInner: string, githubRepo?: string | null): string {
  const rows: Array<{ cells: string[]; isHeader: boolean }> = [];
  const rowMatches = Array.from(tableInner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi));
  for (const rm of rowMatches) {
    const rowHtml = rm[1];
    const cellMatches = Array.from(rowHtml.matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi));
    if (cellMatches.length === 0) continue;
    const isHeader = cellMatches.every((cm) => cm[1].toLowerCase() === 'th');
    const cells = cellMatches.map((cm) => {
      let cell = cm[2];
      cell = cell.replace(/<img\b([^>]*)\/?>/gi, (_f, attrs: string) => {
        const src = parseHtmlAttr(attrs, 'src');
        if (!src) return '';
        const alt = (parseHtmlAttr(attrs, 'alt') ?? '').replace(/[\[\]|]/g, '');
        return `![${alt}](${resolveRepoAssetUrl(src, githubRepo)})`;
      });
      cell = cell.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_f, attrs: string, inner: string) => {
        const href = parseHtmlAttr(attrs, 'href');
        const label = cleanInlineHtmlText(inner);
        if (!href || !label) return label;
        return `[${label}](${resolveRepoAssetUrl(href, githubRepo)})`;
      });
      return cleanInlineHtmlText(cell).replace(/\|/g, '\\|');
    });
    if (cells.some((c) => c.length > 0)) {
      rows.push({ cells, isHeader });
    }
  }

  if (rows.length === 0) return '';
  const maxCols = rows.reduce((m, r) => Math.max(m, r.cells.length), 0);
  // Single-column layout tables (common in GitHub READMEs for image/badge centering) unwrap cleanly
  if (maxCols <= 1) {
    return `\n\n${rows.map((r) => r.cells[0] ?? '').filter(Boolean).join('\n\n')}\n\n`;
  }

  const padRow = (cells: string[]) => {
    const padded = [...cells];
    while (padded.length < maxCols) padded.push('');
    return `| ${padded.join(' | ')} |`;
  };

  const headerRow = rows[0].cells;
  const bodyRows = rows.slice(1);
  const divider = `| ${Array.from({ length: maxCols }, () => '---').join(' | ')} |`;
  const lines = [padRow(headerRow), divider, ...bodyRows.map((r) => padRow(r.cells))];
  return `\n\n${lines.join('\n')}\n\n`;
}

// Known HTML tags for final fallback stripping (never matches Rust/TS generics like <T> or <target>)
const KNOWN_HTML_TAG_RE =
  /<\/?(?:a|abbr|address|area|article|aside|audio|b|base|bdi|bdo|blockquote|body|br|button|canvas|caption|center|cite|code|col|colgroup|data|datalist|dd|del|details|dfn|dialog|div|dl|dt|em|embed|fieldset|figcaption|figure|font|footer|form|h[1-6]|head|header|hgroup|hr|html|i|iframe|img|input|ins|kbd|label|legend|li|link|main|map|mark|math|menu|meta|meter|nav|noscript|object|ol|optgroup|option|output|p|param|picture|pre|progress|q|rp|rt|ruby|s|samp|script|search|section|select|small|source|span|strike|strong|style|sub|summary|sup|svg|table|tbody|td|template|textarea|tfoot|th|thead|time|title|tr|track|u|ul|var|video|wbr)\b[^>]*>/gi;

const LATEX_MATH_CMD_SOURCE =
  '\\\\(?:mathbf|mathrm|mathcal|mathbb|mathsf|mathtt|mathfrak|boldsymbol|bm|operatorname|text|textit|textbf|frac|dfrac|tfrac|binom|sum|prod|int|iint|oint|underbrace|overbrace|sqrt|approx|leq|le|geq|ge|neq|ne|equiv|sim|simeq|cong|propto|leftarrow|rightarrow|leftrightarrow|Leftarrow|Rightarrow|Leftrightarrow|mapsto|to|cdot|cdots|dots|ldots|vdots|ddots|times|otimes|oplus|odot|circ|infty|partial|nabla|forall|exists|in|notin|subset|subseteq|supset|supseteq|cup|cap|setminus|mid|parallel|perp|top|bot|star|dagger|ddagger|ell|hbar|Re|Im|quad|qquad|bigl|bigr|Bigl|Bigr|biggl|biggr|left|right|hat|widehat|bar|overline|underline|tilde|widetilde|dot|ddot|vec|max|min|sup|inf|arg|argmin|argmax|log|ln|exp|sin|cos|tan|det|dim|ker|Pr|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|varpi|rho|varrho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega)\\b';

const LATEX_MATH_CMD_RE = new RegExp(LATEX_MATH_CMD_SOURCE);
const BARE_LATEX_ENV_RE =
  /\\begin\{(split|align\*?|aligned|equation\*?|gather\*?|gathered|cases|dcases|matrix|pmatrix|bmatrix|vmatrix|Bmatrix|Vmatrix|eqnarray\*?)\}([\s\S]*?)\\end\{\1\}(?:\s*[,.;]?\s*\(\d+[a-z]?\))?/g;

const BARE_INLINE_MATH_ATOM =
  '(?:\\\\(?:bigl|bigr|Bigl|Bigr|biggl|biggr|left|right)(?:[()\\[\\]|.]|\\\\[{}|])|\\\\[a-zA-Z]+(?:\\{[^{}]*(?:\\{[^{}]*\\}[^{}]*)*\\})*|\\\\[,;:!|{} ]|[A-Za-z0-9](?:[_^](?:\\{[^{}]*(?:\\{[^{}]*\\}[^{}]*)*\\}|[A-Za-z0-9\\\\]+))+)';

const BARE_INLINE_MATH_SEQ_RE = new RegExp(
  `(?:(?<![A-Za-z\\\\])(?:[A-Za-z0-9]+\\s*=\\s*)?${BARE_INLINE_MATH_ATOM}(?:(?:[ \\t]*(?:\\\\(?:bigl|bigr|Bigl|Bigr|biggl|biggr|left|right)(?:[()\\[\\]|.]|\\\\[{}|])|[=<>+\\-*/^,:;|\\[\\]]|\\\\[,;:!|{} ]|\\\\[a-zA-Z]+|\\{[^{}]*(?:\\{[^{}]*\\}[^{}]*)*\\})[ \\t]*|[ \\t]*\\((?![_a-zA-Z]{2})|[ \\t]*\\)|(?<=[A-Za-z0-9}\\]])_|[0-9]+|[ \\t]*(?<![A-Za-z_])[A-Za-z](?![A-Za-z_])))*)`,
  'g',
);

function isStandaloneBareEquationLine(line: string): boolean {
  const t = line.trim();
  if (!t || t.length < 4 || t.length > 600) return false;
  if (t.includes('$')) return false;
  if (/^(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s|!\[|\||```|:::video)/.test(t)) return false;
  if (/https?:\/\//i.test(t) || /\[[^\]]+\]\([^)]+\)/.test(t)) return false;
  if (!LATEX_MATH_CMD_RE.test(t)) return false;

  // Strip LaTeX commands and \text{...} / \mathrm{...} to check if ordinary English prose dominates
  const withoutLatex = t
    .replace(/\\(?:text|textbf|textit|mathrm|operatorname)\{[^{}]*\}/g, ' ')
    .replace(/\\[a-zA-Z]+/g, ' ');
  const proseRuns = withoutLatex.match(/\b[A-Za-z]{3,}(?:\s+[A-Za-z]{3,}){3,}\b/g);
  if (proseRuns && proseRuns.length > 0) return false;
  // Require at least one mathematical operator / relation / subscript / superscript
  return /[=<>^_≈≤≥]|\\(?:approx|leq|geq|sim|leftarrow|rightarrow|frac|sum|prod|int|underbrace|max|min|begin)\b/.test(t);
}

function wrapBareInlineLatexInPlainText(segment: string): string {
  if (!segment.includes('\\') || !LATEX_MATH_CMD_RE.test(segment)) return segment;
  return segment.replace(BARE_INLINE_MATH_SEQ_RE, (rawMatch) => {
    if (!LATEX_MATH_CMD_RE.test(rawMatch)) return rawMatch;
    // Trim trailing prose punctuation/spaces so commas and periods stay outside $...$
    const leadMatch = rawMatch.match(/^(\s*)/);
    const trailMatch = rawMatch.match(/([\s.,;:!?]+)$/);
    const lead = leadMatch ? leadMatch[1] : '';
    const trail = trailMatch ? trailMatch[1] : '';
    let core = rawMatch.slice(lead.length, rawMatch.length - trail.length);
    // Avoid grabbing unmatched trailing '(' or '[' or dangling '-' unless bound to \bigl/\left
    let extraTrail = '';
    while (/[(\[-]$/.test(core) && !/\\(?:bigl|bigr|Bigl|Bigr|biggl|biggr|left|right)[(\[]$/.test(core)) {
      extraTrail = core[core.length - 1] + extraTrail;
      core = core.slice(0, -1);
    }
    // Balance simple parentheses if core has extra closing ')'
    const openParens = (core.match(/\(/g) ?? []).length;
    const closeParens = (core.match(/\)/g) ?? []).length;
    if (closeParens > openParens && core.endsWith(')') && !/\\(?:bigr|Bigr|biggr|right)\)$/.test(core)) {
      let diff = closeParens - openParens;
      while (diff > 0 && core.endsWith(')') && !/\\(?:bigr|Bigr|biggr|right)\)$/.test(core)) {
        extraTrail = ')' + extraTrail;
        core = core.slice(0, -1);
        diff -= 1;
      }
    }
    core = core.trim();
    if (!core || !LATEX_MATH_CMD_RE.test(core)) return rawMatch;
    // Reject dangling backslash or incomplete macro at end of inline span
    if (/\\$|\\(?:bigl|bigr|Bigl|Bigr|biggl|biggr|left|right|sqrt|frac|dfrac|tfrac)$/.test(core)) {
      return rawMatch;
    }
    // Guard against unclosed braces that would throw in KaTeX
    const openBraces = (core.match(/(?<!\\)\{/g) ?? []).length;
    const closeBraces = (core.match(/(?<!\\)\}/g) ?? []).length;
    if (openBraces !== closeBraces) return rawMatch;
    // Normalize common amsthm/LaTeX macros unsupported by KaTeX
    core = core.replace(/\\qed\b/g, '\\square').replace(/\\textsc\{/g, '\\mathrm{');
    return `${lead}$${core}$${extraTrail}${trail}`;
  });
}

function wrapBareInlineLatexInLine(line: string): string {
  if (!line.includes('\\') || !LATEX_MATH_CMD_RE.test(line)) return line;
  // Split around existing $...$ math and Markdown links [label](url)
  const tokenRe = /(\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]+?\$|!?\[[^\]\n]*\]\([^)\n]+\))/g;
  const parts = line.split(tokenRe);
  return parts
    .map((part, idx) => (idx % 2 === 1 ? part : wrapBareInlineLatexInPlainText(part)))
    .join('');
}

/**
 * Recovers bare LaTeX math emitted by scrapers like HuggingFace `.md` (which strips `$`/`$$`
 * around equations) and standardizes `\(...\)` / `\[...\]` into remark-math `$`/`$$` blocks.
 */
export function recoverBareLatexMath(markdown: string): string {
  if (!markdown || !markdown.includes('\\')) return markdown;

  // 1. Standardize \[ ... \] and \( ... \) delimiters
  let out = markdown
    .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `\n\n$$\n${inner.trim()}\n$$\n\n`)
    .replace(/\\\(([^)\n]*?(?:\([^)]*\)[^)\n]*?)*)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`);

  // 2. Wrap bare multi-line or single-line LaTeX math environments (\begin{split|align|...})
  // Split around existing $$...$$ blocks so we never double-wrap
  const displayParts = out.split(/(\$\$[\s\S]*?\$\$)/g);
  out = displayParts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(BARE_LATEX_ENV_RE, (full, envName: string, body: string) => {
        // KaTeX does not allow bare \begin{split} outside equation; rewrite to aligned
        const safeEnv = envName === 'split' ? 'aligned' : envName;
        const safeBody = body.replace(/\\qed\b/g, '\\square').replace(/\\textsc\{/g, '\\mathrm{');
        const eqNum = full.match(/\((\d+[a-z]?)\)\s*$/)?.[1];
        const tagSuffix = eqNum ? ` \\tag{${eqNum}}` : '';
        return `\n\n$$\n\\begin{${safeEnv}}${safeBody}\\end{${safeEnv}}${tagSuffix}\n$$\n\n`;
      });
    })
    .join('');

  // 3. Process line-by-line for standalone bare display equations and inline bare LaTeX
  const lines = out.split(/\r?\n/);
  const result: string[] = [];
  let inDisplayMath = false;

  for (const line of lines) {
    if (/^\s*\$\$\s*$/.test(line)) {
      inDisplayMath = !inDisplayMath;
      result.push(line);
      continue;
    }
    if (inDisplayMath) {
      result.push(line);
      continue;
    }
    if (isStandaloneBareEquationLine(line)) {
      const trimmed = line.trim().replace(/\\qed\b/g, '\\square').replace(/\\textsc\{/g, '\\mathrm{');
      const eqNumMatch = trimmed.match(/[,.;]?\s*\((\d+[a-z]?)\)\s*$/);
      const expr = eqNumMatch
        ? `${trimmed.slice(0, eqNumMatch.index).trim()} \\tag{${eqNumMatch[1]}}`
        : trimmed;
      result.push('', '$$', expr, '$$', '');
      continue;
    }
    result.push(wrapBareInlineLatexInLine(line));
  }

  return result.join('\n').replace(/\n{3,}/g, '\n\n');
}

function normalizeHtmlSegment(segment: string, githubRepo?: string | null): string {
  // Mask inline backtick code spans so literal HTML/LaTeX examples inside `...` stay intact
  const inlineCodes: string[] = [];
  let out = segment.replace(/`[^`\n]+`/g, (match) => {
    const idx = inlineCodes.length;
    inlineCodes.push(match);
    return `\u0000IC${idx}\u0000`;
  });

  // 0. Strip HTML comments & non-rendering/unsafe container blocks first
  out = out
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|iframe|svg|colgroup)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(?:source|col|meta|link)\b[^>]*\/?>/gi, '')
    .replace(/<\/?picture\b[^>]*>/gi, '');

  // 1. HTML <video ...>...</video> -> standalone :::video[URL] block
  out = out.replace(/<video\b([^>]*)>([\s\S]*?)<\/video>/gi, (_full, attrs: string, inner: string) => {
    let src = parseHtmlAttr(attrs, 'src');
    if (!src) {
      const sourceMatch = inner.match(/<source\b[^>]*>/i);
      if (sourceMatch) src = parseHtmlAttr(sourceMatch[0], 'src');
    }
    if (!src) return '';
    const resolved = resolveRepoAssetUrl(src, githubRepo);
    return `\n\n:::video[${resolved}]\n\n`;
  });

  // Self-closing or unclosed <video src="..."/>
  out = out.replace(/<video\b([^>]*)\/?>/gi, (_full, attrs: string) => {
    const src = parseHtmlAttr(attrs, 'src');
    if (!src) return '';
    const resolved = resolveRepoAssetUrl(src, githubRepo);
    return `\n\n:::video[${resolved}]\n\n`;
  });

  // 2. HTML <pre>...</pre> -> fenced code block
  out = out.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_full, inner: string) => {
    const code = decodeHtmlEntities(inner.replace(/<\/?code\b[^>]*>/gi, '').replace(/<[^>]+>/g, '')).trim();
    return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : '';
  });

  // 3. HTML <table>...</table> -> GFM Markdown table (innermost first, bounded 3 passes)
  for (let pass = 0; pass < 3 && /<table\b/i.test(out); pass += 1) {
    const next = out.replace(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/gi, (_full, inner: string) =>
      convertHtmlTableToMarkdown(inner, githubRepo),
    );
    if (next === out) break;
    out = next;
  }

  // 4. HTML <a href="..."><img src="..." alt="..."/></a> -> Markdown linked image
  out = out.replace(
    /<a\b([^>]*)>\s*<img\b([^>]*)\/?>\s*<\/a>/gi,
    (_full, aAttrs: string, imgAttrs: string) => {
      const href = parseHtmlAttr(aAttrs, 'href');
      const src = parseHtmlAttr(imgAttrs, 'src');
      const alt = (parseHtmlAttr(imgAttrs, 'alt') ?? '').replace(/[\[\]]/g, '');
      if (!src) return '';
      const resolvedSrc = resolveRepoAssetUrl(src, githubRepo);
      const resolvedHref = href ? resolveRepoAssetUrl(href, githubRepo) : '';
      return resolvedHref ? `[![${alt}](${resolvedSrc})](${resolvedHref})` : `![${alt}](${resolvedSrc})`;
    },
  );

  // 5. Standalone HTML <img src="..." alt="..."/> -> Markdown image
  out = out.replace(/<img\b([^>]*)\/?>/gi, (_full, imgAttrs: string) => {
    const src = parseHtmlAttr(imgAttrs, 'src');
    if (!src) return '';
    const alt = (parseHtmlAttr(imgAttrs, 'alt') ?? '').replace(/[\[\]]/g, '');
    const resolvedSrc = resolveRepoAssetUrl(src, githubRepo);
    const isBadge = /shields\.io|badgen\.net|badge|trendshift\.io|star-history|avatars\.githubusercontent/i.test(resolvedSrc);
    return isBadge ? `![${alt}](${resolvedSrc})` : `\n\n![${alt}](${resolvedSrc})\n\n`;
  });

  // 6. HTML <a href="...">Text</a> -> Markdown link
  out = out.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_full, aAttrs: string, inner: string) => {
    const href = parseHtmlAttr(aAttrs, 'href');
    const label = cleanInlineHtmlText(inner);
    if (!href || !label) return label;
    const resolvedHref = resolveRepoAssetUrl(href, githubRepo);
    return `[${label}](${resolvedHref})`;
  });

  // 7. Semantic HTML headings, emphasis, lists, quotes, rules, summary
  out = out
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_f, lvl: string, inner: string) => {
      const text = cleanInlineHtmlText(inner);
      return text ? `\n\n${'#'.repeat(Number(lvl))} ${text}\n\n` : '';
    })
    .replace(/<summary\b[^>]*>([\s\S]*?)<\/summary>/gi, (_f, inner: string) => {
      const text = cleanInlineHtmlText(inner);
      return text ? `\n\n**${text}**\n\n` : '';
    })
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_f, inner: string) => {
      const text = inner.trim();
      return text ? `**${text}**` : '';
    })
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_f, inner: string) => {
      const text = inner.trim();
      return text ? `*${text}*` : '';
    })
    .replace(/<(?:del|s|strike)\b[^>]*>([\s\S]*?)<\/(?:del|s|strike)>/gi, (_f, inner: string) => {
      const text = inner.trim();
      return text ? `~~${text}~~` : '';
    })
    .replace(/<(?:code|kbd|samp|var)\b[^>]*>([^<\n]+?)<\/(?:code|kbd|samp|var)>/gi, (_f, inner: string) => {
      const text = decodeHtmlEntities(inner.trim());
      return text ? `\`${text}\`` : '';
    })
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_f, inner: string) => {
      const text = cleanInlineHtmlText(inner);
      return text ? `\n\n> ${text}\n\n` : '';
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_f, inner: string) => {
      const text = cleanInlineHtmlText(inner);
      return text ? `\n- ${text}` : '';
    })
    .replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n')
    .replace(/<br\s*\/?>/gi, '\n');

  // 8. Unwrap inline HTML tags WITHOUT inserting newlines (prevents shattering sentences!)
  out = out.replace(
    /<\/?(?:span|sup|sub|font|small|mark|u|ins|abbr|cite|time|label|q|dfn|bdi|bdo|wbr)\b[^>]*>/gi,
    '',
  );

  // 9. Strip remaining block layout wrappers & any leftover known HTML tags
  out = out
    .replace(
      /<\/?(?:p|div|center|figure|figcaption|details|section|article|header|footer|main|nav|aside|ul|ol|dl|dt|dd|caption|table|thead|tbody|tfoot|tr|td|th)\b[^>]*>/gi,
      '\n\n',
    )
    .replace(KNOWN_HTML_TAG_RE, '');

  // 10. Decode HTML entities safely (after tag stripping so &lt;div&gt; never turns into a tag)
  out = decodeHtmlEntities(out);

  // 11. Resolve relative Markdown image paths: ![alt](relative/path.png)
  if (githubRepo) {
    out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (full, alt: string, src: string) => {
      if (/^(?:https?:|data:)/i.test(src)) return full;
      return `![${alt}](${resolveRepoAssetUrl(src, githubRepo)})`;
    });
  }

  // 12. Recover bare LaTeX math (HF .md equations without $/$$ and \(...\)/\[...\])
  out = recoverBareLatexMath(out);

  // Restore masked inline code spans
  out = out.replace(/\u0000IC(\d+)\u0000/g, (_full, rawIdx: string) => inlineCodes[Number(rawIdx)] ?? '');

  // Trim whitespace-only lines and collapse excessive blank lines
  return out.replace(/^[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
}

/**
 * Normalizes HTML media/layout/tables/entities (`<video>`, `<img>`, `<a>`, `<table>`, `<h1-6>`,
 * comments, entities) and bare LaTeX math into clean Markdown while leaving fenced code blocks untouched.
 */
export function normalizeRichMediaMarkdown(markdown: string, githubRepo?: string | null): string {
  if (!markdown) return '';
  const fenceRegex = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;
  const parts = markdown.split(fenceRegex);
  return parts
    .map((part, idx) => (idx % 2 === 1 ? part : normalizeHtmlSegment(part, githubRepo)))
    .join('');
}
