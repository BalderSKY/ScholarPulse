/**
 * Pure zero-dependency arXiv e-print (.tar.gz / .tex) unpacker & LaTeX -> Markdown converter.
 * Uses native Web DecompressionStream('gzip') (supported in Android WebView, Chrome, and Node 24)
 * so papers without hf_md or arxiv_html still render full structured prose and native KaTeX math.
 */

const MAX_GZIP_OUTPUT_BYTES = 48 * 1024 * 1024; // 48 MB guard against gzip bombs
const MAX_TEX_FILES = 128;
const MAX_SINGLE_TEX_BYTES = 4 * 1024 * 1024;
const MAX_INCLUDE_DEPTH = 8;

function hasGzipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function hasPdfMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  // Allow occasional leading whitespace/BOM before %PDF-
  const maxOffset = Math.min(bytes.length - 5, 32);
  for (let i = 0; i <= maxOffset; i += 1) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

export async function decompressGzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持 gzip 解压');
  }
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  // Copy into a plain ArrayBuffer-backed Uint8Array for strict BufferSource compatibility
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const writePromise = writer.write(copy).then(() => writer.close());

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_GZIP_OUTPUT_BYTES) {
        await reader.cancel();
        throw new Error('TeX 压缩包解压体积超限');
      }
      chunks.push(value);
    }
  } finally {
    await writePromise.catch(() => {});
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let end = start;
  const limit = Math.min(bytes.length, start + len);
  while (end < limit && bytes[end] !== 0) end += 1;
  let s = '';
  for (let i = start; i < end; i += 1) {
    s += String.fromCharCode(bytes[i]);
  }
  return s;
}

function parseTarOctal(raw: string): number {
  const cleaned = raw.replace(/\0/g, '').trim();
  if (!cleaned) return 0;
  const val = parseInt(cleaned, 8);
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function looksLikeTarArchive(bytes: Uint8Array): boolean {
  if (bytes.length < 512) return false;
  const magic = readAscii(bytes, 257, 6);
  if (magic.startsWith('ustar')) return true;
  // Verify standard TAR header checksum for non-ustar archives
  const stored = parseTarOctal(readAscii(bytes, 148, 8));
  if (stored <= 0) return false;
  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += i >= 148 && i < 156 ? 32 : bytes[i];
  }
  return sum === stored;
}

function normalizeArchivePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '').trim();
}

export function extractTarTexFiles(tarBytes: Uint8Array): Map<string, string> {
  const files = new Map<string, string>();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let offset = 0;
  let nextLongName: string | null = null;

  while (offset + 512 <= tarBytes.length && files.size < MAX_TEX_FILES) {
    // Two zero blocks signal end of archive
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (tarBytes[offset + i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const namePart = readAscii(tarBytes, offset, 100);
    const prefixPart = readAscii(tarBytes, offset + 345, 155);
    const size = parseTarOctal(readAscii(tarBytes, offset + 124, 12));
    const typeFlag = String.fromCharCode(tarBytes[offset + 156]);
    const fullName = normalizeArchivePath(
      nextLongName ?? (prefixPart ? `${prefixPart}/${namePart}` : namePart),
    );
    nextLongName = null;

    const dataStart = offset + 512;
    const dataEnd = Math.min(tarBytes.length, dataStart + size);
    const paddedBlocks = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedBlocks;

    if (typeFlag === 'L') {
      // GNU LongLink filename for next entry
      nextLongName = decoder.decode(tarBytes.subarray(dataStart, dataEnd)).replace(/\0+$/, '').trim();
      continue;
    }

    if (typeFlag !== '0' && typeFlag !== '\0' && typeFlag !== '') {
      continue;
    }

    if (
      fullName &&
      /\.(?:tex|ltx)$/i.test(fullName) &&
      size > 0 &&
      size <= MAX_SINGLE_TEX_BYTES
    ) {
      files.set(fullName, decoder.decode(tarBytes.subarray(dataStart, dataEnd)));
    }
  }

  return files;
}

function stripLatexComments(tex: string): string {
  return tex
    .split(/\r?\n/)
    .map((line) => {
      for (let i = 0; i < line.length; i += 1) {
        if (line[i] === '%' && (i === 0 || line[i - 1] !== '\\')) {
          return line.slice(0, i);
        }
      }
      return line;
    })
    .join('\n');
}

function pickMainTexKey(files: Map<string, string>): string | null {
  let bestKey: string | null = null;
  let bestScore = -1;

  for (const [key, content] of files.entries()) {
    const clean = stripLatexComments(content);
    let score = 0;
    if (/\\begin\s*\{document\}/.test(clean)) score += 1000;
    if (/\\documentclass\b/.test(clean)) score += 500;
    if (/\\section\b/.test(clean)) score += 100;
    if (!key.includes('/')) score += 40;
    if (/(?:^|\/)(?:main|paper|ms|article|manuscript)\.tex$/i.test(key)) score += 80;
    score += Math.min(50, Math.floor(content.length / 2000));
    if (score > bestScore) {
      bestScore = score;
      bestKey = key;
    }
  }
  return bestKey;
}

function resolveIncludeKey(
  files: Map<string, string>,
  currentKey: string,
  targetRaw: string,
): string | null {
  const cleanTarget = normalizeArchivePath(targetRaw.replace(/["']/g, ''));
  if (!cleanTarget) return null;

  const currentDir = currentKey.includes('/') ? currentKey.slice(0, currentKey.lastIndexOf('/')) : '';
  const candidates = new Set<string>();
  const addWithTex = (p: string) => {
    const norm = normalizeArchivePath(p);
    candidates.add(norm);
    if (!/\.tex$/i.test(norm)) candidates.add(`${norm}.tex`);
  };

  if (currentDir) addWithTex(`${currentDir}/${cleanTarget}`);
  addWithTex(cleanTarget);

  for (const cand of candidates) {
    if (files.has(cand)) return cand;
  }
  const lowerMap = new Map<string, string>();
  for (const k of files.keys()) lowerMap.set(k.toLowerCase(), k);
  for (const cand of candidates) {
    const hit = lowerMap.get(cand.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

function inlineTexIncludes(
  files: Map<string, string>,
  key: string,
  depth = 0,
  visited = new Set<string>(),
): string {
  if (depth > MAX_INCLUDE_DEPTH || visited.has(key)) return '';
  const content = files.get(key);
  if (!content) return '';
  const nextVisited = new Set(visited);
  nextVisited.add(key);

  const clean = stripLatexComments(content);
  return clean.replace(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g, (_full, target: string) => {
    const resolved = resolveIncludeKey(files, key, target);
    if (!resolved) return '';
    return `\n${inlineTexIncludes(files, resolved, depth + 1, nextVisited)}\n`;
  });
}

export async function extractMainTexFromArchive(
  rawBytes: Uint8Array,
): Promise<{ kind: 'tex'; source: string } | { kind: 'pdf'; bytes: Uint8Array } | null> {
  if (!rawBytes || rawBytes.byteLength === 0) return null;
  if (hasPdfMagic(rawBytes)) {
    return { kind: 'pdf', bytes: rawBytes };
  }

  let payload = rawBytes;
  if (hasGzipMagic(rawBytes)) {
    payload = await decompressGzipBytes(rawBytes);
    if (hasPdfMagic(payload)) {
      return { kind: 'pdf', bytes: payload };
    }
  }

  if (looksLikeTarArchive(payload)) {
    const texFiles = extractTarTexFiles(payload);
    if (texFiles.size === 0) return null;
    const mainKey = pickMainTexKey(texFiles);
    if (!mainKey) return null;
    return { kind: 'tex', source: inlineTexIncludes(texFiles, mainKey) };
  }

  // Plain single-file .tex submission
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(payload);
  if (/\\(?:documentclass|begin\{document\}|section\*?\{)/.test(decoded)) {
    return { kind: 'tex', source: stripLatexComments(decoded) };
  }
  return null;
}

// ============================================================================
// Brace-Balanced LaTeX -> Clean Markdown + Native KaTeX Converter
// ============================================================================

function findBalancedBraceEnd(str: string, openIdx: number): number {
  if (str[openIdx] !== '{') return -1;
  let depth = 0;
  for (let i = openIdx; i < str.length; i += 1) {
    if (str[i] === '\\') {
      i += 1;
      continue;
    }
    if (str[i] === '{') depth += 1;
    else if (str[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function skipOptionalBracketArgs(str: string, idx: number): number {
  let i = idx;
  while (i < str.length) {
    while (i < str.length && /\s/.test(str[i])) i += 1;
    if (str[i] !== '[') break;
    let depth = 0;
    while (i < str.length) {
      if (str[i] === '\\') {
        i += 2;
        continue;
      }
      if (str[i] === '[') depth += 1;
      else if (str[i] === ']') {
        depth -= 1;
        i += 1;
        if (depth === 0) break;
        continue;
      }
      i += 1;
    }
  }
  return i;
}

function replaceBracedCommand(
  input: string,
  cmdPattern: RegExp,
  replacer: (arg1: string, arg2?: string) => string,
  argCount: 1 | 2 = 1,
): string {
  let out = '';
  let lastIdx = 0;
  const re = new RegExp(cmdPattern.source, cmdPattern.flags.includes('g') ? cmdPattern.flags : `${cmdPattern.flags}g`);
  let m: RegExpExecArray | null;

  while ((m = re.exec(input)) !== null) {
    const start = m.index;
    let cursor = skipOptionalBracketArgs(input, start + m[0].length);
    while (cursor < input.length && /\s/.test(input[cursor])) cursor += 1;
    if (input[cursor] !== '{') continue;
    const end1 = findBalancedBraceEnd(input, cursor);
    if (end1 < 0) continue;
    const arg1 = input.slice(cursor + 1, end1);

    let finalEnd = end1 + 1;
    let arg2: string | undefined;
    if (argCount === 2) {
      let c2 = skipOptionalBracketArgs(input, finalEnd);
      while (c2 < input.length && /\s/.test(input[c2])) c2 += 1;
      if (input[c2] !== '{') continue;
      const end2 = findBalancedBraceEnd(input, c2);
      if (end2 < 0) continue;
      arg2 = input.slice(c2 + 1, end2);
      finalEnd = end2 + 1;
    }

    out += input.slice(lastIdx, start) + replacer(arg1, arg2);
    lastIdx = finalEnd;
    re.lastIndex = finalEnd;
  }

  return lastIdx === 0 ? input : out + input.slice(lastIdx);
}

function extractFirstBracedCommand(input: string, cmdName: string): string | null {
  const re = new RegExp(`\\\\${cmdName}\\*?\\s*(?:\\[[^\\]]*\\]\\s*)?\\{`);
  const m = input.match(re);
  if (!m || m.index === undefined) return null;
  const openIdx = m.index + m[0].length - 1;
  const endIdx = findBalancedBraceEnd(input, openIdx);
  if (endIdx < 0) return null;
  return input.slice(openIdx + 1, endIdx);
}

function sanitizeMathForKatex(mathBody: string): string {
  return mathBody
    .replace(/\\label\{[^}]*\}/g, '')
    .replace(/\\notag\b|\\nonumber\b/g, '')
    .replace(/\\qed\b/g, '\\square')
    .replace(/\\textsc\{/g, '\\mathrm{')
    .trim();
}

function convertTabularToGfm(tabularBody: string): string {
  // Strip optional column alignment spec `{lccc}` at start of tabular
  let body = tabularBody.trim();
  if (body.startsWith('{')) {
    const specEnd = findBalancedBraceEnd(body, 0);
    if (specEnd >= 0) body = body.slice(specEnd + 1);
  }
  body = body
    .replace(/\\(?:toprule|midrule|bottomrule|hline|cline\{[^}]*\}|cmidrule(?:\([^)]*\))?\{[^}]*\}|addlinespace(?:\[[^\]]*\])?)/g, '')
    .replace(/\\multicolumn\{\d+\}\{[^}]*\}\{([^}]*)\}/g, '$1')
    .replace(/\\multirow\{\d+\}\{[^}]*\}\{([^}]*)\}/g, '$1');

  const rawRows = body
    .split(/\\\\(?:\[[^\]]*\])?/)
    .map((r) => r.trim())
    .filter((r) => r.length > 0 && r.includes('&'));

  if (rawRows.length < 2) return '';

  const rows = rawRows
    .map((row) =>
      row
        .split(/(?<!\\)&/)
        .map((cell) => convertInlineLatexText(cell).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()),
    )
    .filter((cells) => cells.some((c) => c.length > 0));

  if (rows.length < 2) return '';
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  if (maxCols < 2) return '';

  const pad = (r: string[]) =>
    `| ${[...r, ...Array(Math.max(0, maxCols - r.length)).fill('')].join(' | ')} |`;
  const divider = `| ${Array.from({ length: maxCols }, () => '---').join(' | ')} |`;
  return `\n\n${[pad(rows[0]), divider, ...rows.slice(1).map(pad)].join('\n')}\n\n`;
}

function convertInlineLatexText(raw: string): string {
  let out = raw;

  // Mask inline math $...$ so inline text rules never touch inside math
  const mathSlots: string[] = [];
  out = out.replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => {
    const idx = mathSlots.length;
    mathSlots.push(`$${sanitizeMathForKatex(inner)}$`);
    return `\u0000M${idx}\u0000`;
  });
  out = out.replace(/(?<!\\)\$(?!\$)([^$\n]+?)(?<!\\)\$/g, (_m, inner: string) => {
    const idx = mathSlots.length;
    mathSlots.push(`$${sanitizeMathForKatex(inner)}$`);
    return `\u0000M${idx}\u0000`;
  });

  // Links, formatting, citations, refs, footnotes (run 2 passes for simple nesting)
  for (let pass = 0; pass < 2; pass += 1) {
    out = replaceBracedCommand(out, /\\href\b/, (url, text) => `[${(text ?? url).trim()}](${url.trim()})`, 2);
    out = replaceBracedCommand(out, /\\url\b/, (url) => `[${url.trim()}](${url.trim()})`, 1);
    out = replaceBracedCommand(out, /\\(?:textbf|mathbf|bf)\b/, (t) => (t.trim() ? `**${t.trim()}**` : ''), 1);
    out = replaceBracedCommand(out, /\\(?:textit|emph|textsl)\b/, (t) => (t.trim() ? `*${t.trim()}*` : ''), 1);
    out = replaceBracedCommand(out, /\\(?:texttt|verb)\b/, (t) => (t.trim() ? `\`${t.trim()}\`` : ''), 1);
    out = replaceBracedCommand(out, /\\(?:underline|textsc|textrm|textsf|textnormal|text)\b/, (t) => t, 1);
    out = replaceBracedCommand(out, /\\textcolor\b/, (_color, text) => text ?? '', 2);
    out = replaceBracedCommand(out, /\\footnote\b/, (t) => (t.trim() ? ` (${t.trim()})` : ''), 1);
    out = replaceBracedCommand(
      out,
      /\\(?:cite|citep|citet|citealp|citeauthor|citeyear|parencite|textcite|autocite)\*?\b/,
      (keys) => {
        const list = keys
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean)
          .slice(0, 4);
        return list.length > 0 ? `[${list.join(', ')}]` : '';
      },
      1,
    );
    out = replaceBracedCommand(out, /\\(?:eqref|ref|cref|Cref|autoref|nameref)\b/, (k) => `[${k.trim()}]`, 1);
    out = replaceBracedCommand(
      out,
      /\\(?:label|vspace|hspace|phantom|hphantom|vphantom|color|setlength|addtolength|bibliographystyle|bibliography|includegraphics|pageref)\*?\b/,
      () => '',
      1,
    );
  }

  // Common LaTeX accents, typography, and escaped punctuation
  out = out
    .replace(/``/g, '“')
    .replace(/''/g, '”')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/~/g, ' ')
    .replace(/\\&/g, '&')
    .replace(/\\%/g, '%')
    .replace(/\\_/g, '_')
    .replace(/\\#/g, '#')
    .replace(/\\\$/g, '\\$')
    .replace(/\\(?:textbackslash|backslash)\b/g, '\\')
    .replace(/\\(?:dots|ldots)\b/g, '…')
    .replace(/\\(?:ie|eg)\b/g, (m) => (m === '\\ie' ? 'i.e.' : 'e.g.'))
    .replace(/\\(?:centering|noindent|raggedright|raggedleft|smallskip|medskip|bigskip|newline|linebreak|pagebreak|newpage|clearpage|cleardoublepage|maketitle|tableofcontents|appendix|small|footnotesize|scriptsize|tiny|normalsize|large|Large|LARGE|huge|Huge|bfseries|itshape|ttfamily|rmfamily|sffamily|scshape|em|bf|it)\b/g, ' ')
    .replace(/\\['`"^~=.uvHc]\{?([A-Za-z])\}?/g, '$1')
    .replace(/\\(?:[a-zA-Z]+)\*?(?:\[[^\]]*\])?/g, ' ')
    .replace(/[{}]/g, '');

  // Restore inline math slots
  out = out.replace(/\u0000M(\d+)\u0000/g, (_m, idx: string) => mathSlots[Number(idx)] ?? '');
  return out;
}

export function convertLatexSourceToMarkdown(rawTex: string): string {
  if (!rawTex || !rawTex.trim()) return '';
  const clean = stripLatexComments(rawTex);

  const titleRaw = extractFirstBracedCommand(clean, 'title');
  const title = titleRaw ? convertInlineLatexText(titleRaw).replace(/\s+/g, ' ').trim() : '';

  const docStart = clean.search(/\\begin\s*\{document\}/);
  const docEnd = clean.search(/\\end\s*\{document\}/);
  let body =
    docStart >= 0
      ? clean.slice(
          docStart + (clean.slice(docStart).match(/^\\begin\s*\{document\}/)?.[0].length ?? 0),
          docEnd > docStart ? docEnd : clean.length,
        )
      : clean;

  // Mask fenced code / verbatim blocks
  const codeSlots: string[] = [];
  body = body.replace(
    /\\begin\{(verbatim|lstlisting|minted)\*?\}(?:\[[^\]]*\])?(?:\{[^}]*\})?([\s\S]*?)\\end\{\1\*?\}/g,
    (_m, _env: string, code: string) => {
      const idx = codeSlots.length;
      codeSlots.push(`\n\n\`\`\`\n${code.trim()}\n\`\`\`\n\n`);
      return `\u0000CODE${idx}\u0000`;
    },
  );

  // Mask display math environments and \[...\] / $$...$$ so prose rules never touch math
  const displayMathSlots: string[] = [];
  const pushDisplayMath = (expr: string): string => {
    const cleaned = sanitizeMathForKatex(expr);
    if (!cleaned) return '';
    const idx = displayMathSlots.length;
    displayMathSlots.push(`\n\n$$\n${cleaned}\n$$\n\n`);
    return `\u0000DMATH${idx}\u0000`;
  };

  body = body.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => pushDisplayMath(inner));
  body = body.replace(/\$\$([\s\S]*?)\$\$/g, (_m, inner: string) => pushDisplayMath(inner));
  body = body.replace(
    /\\begin\{(equation|align|aligned|gather|gathered|multline|eqnarray|split|flalign)\*?\}([\s\S]*?)\\end\{\1\*?\}/g,
    (_m, env: string, inner: string) => {
      const cleaned = sanitizeMathForKatex(inner);
      if (!cleaned) return '';
      if (env === 'equation') return pushDisplayMath(cleaned);
      const safeEnv =
        env === 'split' || env === 'eqnarray' || env === 'multline' || env === 'flalign' || env === 'align'
          ? 'aligned'
          : env === 'gather'
            ? 'gathered'
            : env;
      return pushDisplayMath(`\\begin{${safeEnv}}\n${cleaned}\n\\end{${safeEnv}}`);
    },
  );

  // Convert tables inside figure/table wrappers and standalone tabular environments
  const tableSlots: string[] = [];
  body = body.replace(
    /\\begin\{tabular\*?\}(?:\{[^}]*\})?([\s\S]*?)\\end\{tabular\*?\}/g,
    (_m, inner: string) => {
      const gfm = convertTabularToGfm(inner);
      if (!gfm) return '';
      const idx = tableSlots.length;
      tableSlots.push(gfm);
      return `\u0000TBL${idx}\u0000`;
    },
  );

  // Convert figure / table floating wrappers -> keep tables and italic captions
  body = body.replace(
    /\\begin\{(figure|table)\*?\}(?:\[[^\]]*\])?([\s\S]*?)\\end\{\1\*?\}/g,
    (_m, env: string, inner: string) => {
      const captionRaw = extractFirstBracedCommand(inner, 'caption');
      const caption = captionRaw ? convertInlineLatexText(captionRaw).replace(/\s+/g, ' ').trim() : '';
      const keptTables = (inner.match(/\u0000TBL\d+\u0000/g) ?? []).join('\n\n');
      const label = env === 'table' ? 'Table' : 'Figure';
      const parts: string[] = [];
      if (keptTables) parts.push(keptTables);
      if (caption) parts.push(`*${label}: ${caption}*`);
      return parts.length > 0 ? `\n\n${parts.join('\n\n')}\n\n` : '\n\n';
    },
  );

  // Convert abstract
  body = body.replace(/\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/g, (_m, inner: string) => {
    return `\n\n## Abstract\n\n${inner.trim()}\n\n`;
  });

  // Convert theorem-like environments into clean blockquotes
  body = body.replace(
    /\\begin\{(theorem|lemma|proposition|corollary|definition|assumption|remark|example|proof)\*?\}(?:\[([^\]]*)\])?([\s\S]*?)\\end\{\1\*?\}/gi,
    (_m, env: string, optTitle: string | undefined, inner: string) => {
      const heading = env[0].toUpperCase() + env.slice(1).toLowerCase();
      const titleSuffix = optTitle ? ` (${convertInlineLatexText(optTitle).trim()})` : '';
      const bodyText = convertInlineLatexText(inner).replace(/\n{2,}/g, '\n').trim();
      if (!bodyText) return '';
      const quoted = bodyText
        .split('\n')
        .map((l) => `> ${l.trim()}`)
        .join('\n');
      return `\n\n> **${heading}${titleSuffix}.**\n${quoted}\n\n`;
    },
  );

  // Convert itemize / enumerate lists
  body = body.replace(
    /\\begin\{(itemize|enumerate)\*?\}(?:\[[^\]]*\])?([\s\S]*?)\\end\{\1\*?\}/g,
    (_m, env: string, inner: string) => {
      const items = inner
        .split(/\\item(?:\s*\[[^\]]*\])?/)
        .slice(1)
        .map((it) => convertInlineLatexText(it).replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      if (items.length === 0) return '';
      const lines = items.map((it, i) => (env === 'enumerate' ? `${i + 1}. ${it}` : `- ${it}`));
      return `\n\n${lines.join('\n')}\n\n`;
    },
  );

  // Convert section headings before general inline cleanup
  body = replaceBracedCommand(
    body,
    /\\section\*?\b/,
    (t) => `\n\n## ${convertInlineLatexText(t).replace(/\s+/g, ' ').trim()}\n\n`,
    1,
  );
  body = replaceBracedCommand(
    body,
    /\\subsection\*?\b/,
    (t) => `\n\n### ${convertInlineLatexText(t).replace(/\s+/g, ' ').trim()}\n\n`,
    1,
  );
  body = replaceBracedCommand(
    body,
    /\\subsubsection\*?\b/,
    (t) => `\n\n#### ${convertInlineLatexText(t).replace(/\s+/g, ' ').trim()}\n\n`,
    1,
  );
  body = replaceBracedCommand(
    body,
    /\\paragraph\*?\b/,
    (t) => `\n\n**${convertInlineLatexText(t).replace(/\s+/g, ' ').trim()}** `,
    1,
  );

  // Remove remaining \begin{...} / \end{...} layout wrappers (center, minipage, wrapfigure, etc.)
  body = body.replace(/\\(?:begin|end)\{[^}]+\}(?:\[[^\]]*\])?/g, '\n');

  // Convert remaining paragraphs inline while preserving double-newline paragraph breaks
  const paragraphs = body
    .split(/\n{2,}/)
    .map((p) => {
      const trimmed = p.trim();
      if (!trimmed) return '';
      if (/^(?:#{1,6}\s|>\s|[-*]\s|\d+\.\s|\u0000(?:DMATH|CODE|TBL))/.test(trimmed)) {
        return trimmed;
      }
      return convertInlineLatexText(trimmed).replace(/[ \t]{2,}/g, ' ').replace(/\n+/g, ' ').trim();
    })
    .filter(Boolean);

  let result = paragraphs.join('\n\n');
  result = result
    .replace(/\u0000DMATH(\d+)\u0000/g, (_m, idx: string) => displayMathSlots[Number(idx)] ?? '')
    .replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codeSlots[Number(idx)] ?? '')
    .replace(/\u0000TBL(\d+)\u0000/g, (_m, idx: string) => tableSlots[Number(idx)] ?? '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (title && !result.startsWith('# ')) {
    result = `# ${title}\n\n${result}`;
  }
  return result;
}
