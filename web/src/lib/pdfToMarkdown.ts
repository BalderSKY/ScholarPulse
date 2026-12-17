/**
 * Pure zero-dependency PDF -> Markdown text & layout extractor using native
 * Web DecompressionStream('deflate') (Android WebView, Chrome, Node 24).
 *
 * Handles:
 * - FlateDecode (zlib + raw deflate + PNG predictors), ASCIIHexDecode, and uncompressed streams
 * - PDF 1.5+ /ObjStm compressed object streams and indirect /Length references
 * - Font /ToUnicode CMap tables (1-byte, 2-byte, and mixed codespace; beginbfchar & beginbfrange)
 * - Legacy single-byte (/WinAnsiEncoding, /MacRomanEncoding, /StandardEncoding, /Differences)
 *   and CJK encodings (GBK/GB18030, Big5, Shift-JIS, EUC-KR, UTF-16BE/UCS2)
 * - Full 2D graphics state CTM stack (q/Q/cm) + text matrix (Tm/Td/TD/T*) + Form XObject recursion
 * - Gutter-verified 2-column academic layout detection, heading promotion, and de-hyphenation
 */

const MAX_PDF_BYTES = 28 * 1024 * 1024;
const MAX_STREAM_INFLATE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_INFLATE_BYTES = 40 * 1024 * 1024;
const DEFAULT_MAX_PAGES = 60;
const MAX_FORM_XOBJECT_DEPTH = 3;

type Mat2D = [number, number, number, number, number, number];

const IDENTITY_MAT: Mat2D = [1, 0, 0, 1, 0, 0];

function mulMat(m1: Mat2D, m2: Mat2D): Mat2D {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

interface TextSpan {
  x: number;
  y: number;
  endX: number;
  fontSize: number;
  text: string;
}

interface PdfObjectEntry {
  objNum: number;
  dict: string;
  streamRaw: Uint8Array | null;
}

export interface PdfExtractionResult {
  markdown: string;
  title?: string;
  pageCount: number;
  encrypted: boolean;
  likelyScanned: boolean;
  reason?: string;
}

const LIGATURE_MAP: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st',
};

function normalizePdfUnicodeText(text: string): string {
  // Normalize Latin ligatures and Arabic Presentation Forms-A/B while leaving math symbols untouched.
  let out = text
    .replace(/[\uFB00-\uFB06]/g, (ch) => LIGATURE_MAP[ch] ?? ch)
    .replace(/[\uFB50-\uFDFF\uFE70-\uFEFF]+/g, (seg) => seg.normalize('NFKC'))
    .replace(/\u00A0/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return out;
}

const WIN_ANSI_HIGH: Record<number, string> = {
  0x80: '\u20AC', 0x82: '\u201A', 0x83: '\u0192', 0x84: '\u201E', 0x85: '\u2026',
  0x86: '\u2020', 0x87: '\u2021', 0x88: '\u02C6', 0x89: '\u2030', 0x8A: '\u0160',
  0x8B: '\u2039', 0x8C: '\u0152', 0x8E: '\u017D', 0x91: '\u2018', 0x92: '\u2019',
  0x93: '\u201C', 0x94: '\u201D', 0x95: '\u2022', 0x96: '\u2013', 0x97: '\u2014',
  0x98: '\u02DC', 0x99: '\u2122', 0x9A: '\u0161', 0x9B: '\u203A', 0x9C: '\u0153',
  0x9E: '\u017E', 0x9F: '\u0178',
};

const STANDARD_GLYPH_HIGH: Record<number, string> = {
  0x27: '\u2019', 0x60: '\u2018', 0xA1: '\u00A1', 0xA2: '\u00A2', 0xA3: '\u00A3',
  0xA4: '\u2044', 0xA5: '\u00A5', 0xA6: '\u0192', 0xA7: '\u00A7', 0xA8: '\u00A4',
  0xA9: "'", 0xAA: '\u201C', 0xAB: '\u00AB', 0xAC: '\u2039', 0xAD: '\u203A',
  0xAE: '\uFB01', 0xAF: '\uFB02', 0xB1: '\u2013', 0xB2: '\u2020', 0xB3: '\u2021',
  0xB4: '\u00B7', 0xB6: '\u00B6', 0xB7: '\u2022', 0xB8: '\u201A', 0xB9: '\u201E',
  0xBA: '\u201D', 0xBB: '\u00BB', 0xBC: '\u2026', 0xBD: '\u2030', 0xBF: '\u00BF',
  0xD0: '\u2014', 0xE1: '\u00C6', 0xE8: '\u0141', 0xE9: '\u00D8', 0xEA: '\u0152',
  0xEB: '\u00BA', 0xF1: '\u00E6', 0xF5: '\u0131', 0xF8: '\u0142', 0xF9: '\u00F8',
  0xFA: '\u0153', 0xFB: '\u00DF',
};

const GLYPH_NAME_MAP: Record<string, string> = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%',
  ampersand: '&', quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*',
  plus: '+', comma: ',', hyphen: '-', period: '.', slash: '/', colon: ':', semicolon: ';',
  less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[',
  backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`',
  braceleft: '{', bar: '|', braceright: '}', asciitilde: '~',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6',
  seven: '7', eight: '8', nine: '9',
  fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl',
  endash: '\u2013', emdash: '\u2014', minus: '-',
  quoteleft: '\u2018', quoteright: '\u2019', quotedblleft: '\u201C', quotedblright: '\u201D',
  bullet: '\u2022', ellipsis: '\u2026', dagger: '\u2020', daggerdbl: '\u2021',
  multiply: '\u00D7', divide: '\u00F7', plusminus: '\u00B1', degree: '\u00B0',
  section: '\u00A7', copyright: '\u00A9', registered: '\u00AE', trademark: '\u2122',
  Euro: '\u20AC', sterling: '\u00A3', yen: '\u00A5', cent: '\u00A2',
  alpha: '\u03B1', beta: '\u03B2', gamma: '\u03B3', delta: '\u03B4', epsilon: '\u03B5',
  theta: '\u03B8', lambda: '\u03BB', mu: '\u03BC', pi: '\u03C0', sigma: '\u03C3',
  tau: '\u03C4', phi: '\u03C6', omega: '\u03C9', Delta: '\u0394', Sigma: '\u03A3', Omega: '\u03A9',
  lessequal: '\u2264', greaterequal: '\u2265', notequal: '\u2260', approxequal: '\u2248',
  infinity: '\u221E', summation: '\u2211', product: '\u220F', integral: '\u222B',
  partialdiff: '\u2202', radical: '\u221A',
};

type TextEncoding = 'winansi' | 'macroman' | 'standard' | 'gbk' | 'gb18030' | 'big5' | 'shift_jis' | 'euc-kr' | 'utf-16be';

function normalizeEncodingName(raw: string): TextEncoding | null {
  const n = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (n.includes('utf16') || n.includes('ucs2')) return 'utf-16be';
  if (n.includes('gb18030') || n.includes('gbeuc') || n.includes('gbpceuc') || n.includes('gbk2k')) return 'gb18030';
  if (n.includes('gbk')) return 'gbk';
  if (n.includes('big5') || n.includes('etenb5') || n.includes('b5pc') || n.includes('hkscsb5')) return 'big5';
  if (n.includes('shiftjis') || n === 'sjis' || n.includes('90msrksj') || n.includes('msrjis') || n.includes('rksj') || n === 'jis') return 'shift_jis';
  if (n.includes('euckr') || n.includes('kscms') || n.includes('ksceuc') || n.includes('korean')) return 'euc-kr';
  if (n.includes('winansi')) return 'winansi';
  if (n.includes('macroman')) return 'macroman';
  if (n.includes('standard') || n === 'pdfdoc') return 'standard';
  return null;
}

function resolveGlyphName(name: string): string | null {
  if (name.length === 1) return name;
  if (GLYPH_NAME_MAP[name]) return GLYPH_NAME_MAP[name];
  const uniMatch = name.match(/^uni([0-9A-Fa-f]{4})$/);
  if (uniMatch) {
    const cp = parseInt(uniMatch[1], 16);
    if (cp > 0 && !(cp >= 0xd800 && cp <= 0xdfff)) return String.fromCharCode(cp);
  }
  const uMatch = name.match(/^u([0-9A-Fa-f]{4,6})$/);
  if (uMatch) {
    const cp = parseInt(uMatch[1], 16);
    if (cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) return String.fromCodePoint(cp);
  }
  return null;
}

function parseDifferencesArray(dict: string): Map<number, string> | null {
  const m = dict.match(/\/Differences\s*\[([\s\S]*?)\]/);
  if (!m) return null;
  const map = new Map<number, string>();
  const tokens = m[1].match(/\d+|\/[A-Za-z0-9._+-]+/g);
  if (!tokens) return null;
  let code = 0;
  for (const tok of tokens) {
    if (tok.startsWith('/')) {
      const glyph = resolveGlyphName(tok.slice(1));
      if (glyph !== null && code >= 0 && code <= 255) {
        map.set(code, glyph);
      }
      code += 1;
    } else {
      code = Number(tok);
    }
  }
  return map.size > 0 ? map : null;
}

function decodeSingleByte(code: number, encoding: TextEncoding, differences?: Map<number, string> | null): string {
  if (code === 0) return '';
  if (differences?.has(code)) return differences.get(code)!;
  if (encoding === 'winansi') {
    if (code >= 0x80 && WIN_ANSI_HIGH[code]) return WIN_ANSI_HIGH[code];
    return code >= 0x20 ? String.fromCharCode(code) : '';
  }
  if (encoding === 'standard') {
    if (STANDARD_GLYPH_HIGH[code]) return STANDARD_GLYPH_HIGH[code];
    return code >= 0x20 && code <= 0x7E ? String.fromCharCode(code) : '';
  }
  if (code === 0xD0) return '\u2013';
  if (code === 0xD1) return '\u2014';
  if (code === 0xD2) return '\u201C';
  if (code === 0xD3) return '\u201D';
  if (code === 0xD4) return '\u2018';
  if (code === 0xD5) return '\u2019';
  return code >= 0x20 ? String.fromCharCode(code) : '';
}

function decodeBytesWithEncoding(
  bytes: Uint8Array,
  encoding: TextEncoding,
  differences?: Map<number, string> | null,
): string {
  if (bytes.length === 0) return '';
  if (encoding === 'utf-16be') {
    let hex = '';
    for (const b of bytes) hex += b.toString(16).padStart(2, '0');
    return decodeHexToUtf16Be(hex);
  }
  if (encoding === 'winansi' || encoding === 'standard' || encoding === 'macroman') {
    let out = '';
    for (const b of bytes) out += decodeSingleByte(b, encoding, differences);
    return out;
  }
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder(encoding).decode(bytes);
    } catch {
      // Fall through if runtime lacks the legacy CJK encoding.
    }
  }
  let fallback = '';
  for (const b of bytes) fallback += decodeSingleByte(b, 'winansi', differences);
  return fallback;
}

function decodeHexStringToBytes(hex: string): Uint8Array {
  let clean = hex.replace(/\s+/g, '');
  if (clean.length % 2 === 1) clean += '0';
  const len = clean.length / 2;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function decodeLiteralToBytes(raw: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      bytes.push(raw.charCodeAt(i) & 0xFF);
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    if (next === 'n') { bytes.push(0x0A); i += 1; }
    else if (next === 'r') { bytes.push(0x0D); i += 1; }
    else if (next === 't') { bytes.push(0x09); i += 1; }
    else if (next === 'b') { bytes.push(0x08); i += 1; }
    else if (next === 'f') { bytes.push(0x0C); i += 1; }
    else if (next === '(' || next === ')' || next === '\\') { bytes.push(next.charCodeAt(0)); i += 1; }
    else if (next === '\r' || next === '\n') { i += next === '\r' && raw[i + 2] === '\n' ? 2 : 1; }
    else if (/[0-7]/.test(next)) {
      const oct = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] ?? next;
      bytes.push(parseInt(oct, 8) & 0xFF);
      i += oct.length;
    } else { bytes.push(next.charCodeAt(0)); i += 1; }
  }
  return Uint8Array.from(bytes);
}

function applyPredictor(data: Uint8Array, params: string): Uint8Array {
  const predictor = Number(params.match(/\/Predictor\s+(\d+)/)?.[1] ?? 1);
  if (predictor < 10) return data;
  const columns = Number(params.match(/\/Columns\s+(\d+)/)?.[1] ?? 1);
  const colors = Number(params.match(/\/Colors\s+(\d+)/)?.[1] ?? 1);
  const bpc = Number(params.match(/\/BitsPerComponent\s+(\d+)/)?.[1] ?? 8);
  if (!Number.isFinite(columns) || columns <= 0 || columns > 8192) return data;
  const rowBytes = Math.ceil((columns * colors * bpc) / 8);
  const out: number[] = [];
  let prev = new Uint8Array(rowBytes);
  for (let pos = 0; pos + rowBytes < data.length; pos += rowBytes + 1) {
    const type = data[pos];
    const row = data.subarray(pos + 1, pos + 1 + rowBytes);
    const cur = new Uint8Array(rowBytes);
    for (let i = 0; i < rowBytes; i += 1) {
      const raw = row[i];
      const left = i >= colors ? cur[i - colors] : 0;
      const up = prev[i];
      const upLeft = i >= colors ? prev[i - colors] : 0;
      let val = raw;
      if (type === 1) val = (raw + left) & 0xFF;
      else if (type === 2) val = (raw + up) & 0xFF;
      else if (type === 3) val = (raw + ((left + up) >> 1)) & 0xFF;
      else if (type === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        val = (raw + pr) & 0xFF;
      }
      cur[i] = val;
      out.push(val);
    }
    prev = cur;
  }
  return Uint8Array.from(out);
}

function decodeAsciiHex(data: Uint8Array): Uint8Array {
  const text = bytesToLatin1(data);
  const clean = text.replace(/\s+/g, '').replace(/>.*$/, '');
  if (!clean) return data;
  return decodeHexStringToBytes(clean);
}

async function inflateStream(
  raw: Uint8Array,
  format: 'deflate' | 'deflate-raw',
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    const writePromise = writer.write(copy).then(() => writer.close());
    // WHY: Some runtimes reject writePromise on trailing bytes after a valid zlib stream
    // even though the readable side already yielded the complete decompressed payload.
    writePromise.catch(() => {});

    const reader = ds.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_STREAM_INFLATE_BYTES) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    } catch {
      // Partial bytes yielded before a trailing-junk error are still usable.
    } finally {
      await writePromise.catch(() => {});
    }

    if (total === 0) return null;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}

async function decodeFlateBytes(raw: Uint8Array): Promise<Uint8Array | null> {
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === 0x0a || raw[end - 1] === 0x0d || raw[end - 1] === 0x20)) {
    end -= 1;
  }
  const trimmed = end === raw.length ? raw : raw.subarray(0, end);
  if (trimmed.length === 0) return null;

  const zlibOut = await inflateStream(trimmed, 'deflate');
  if (zlibOut && zlibOut.length > 0) return zlibOut;
  const rawSlice = trimmed.length > 2 && trimmed[0] === 0x78 ? trimmed.subarray(2) : trimmed;
  return inflateStream(rawSlice, 'deflate-raw');
}

function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunk));
    out += String.fromCharCode(...slice);
  }
  return out;
}

function decodeHexToUtf16Be(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (!clean || clean.length % 2 !== 0) return '';
  if (clean.length === 2) {
    const b = parseInt(clean, 16);
    return Number.isFinite(b) ? String.fromCharCode(b) : '';
  }
  const codeUnits: number[] = [];
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const cu = parseInt(clean.slice(i, i + 4), 16);
    if (Number.isFinite(cu)) codeUnits.push(cu);
  }
  return String.fromCharCode(...codeUnits);
}

/**
 * Parses a PDF /ToUnicode CMap stream into a map of lowercase hex code -> Unicode string.
 */
export function parseToUnicodeCMap(cmapText: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!cmapText || (!cmapText.includes('beginbfchar') && !cmapText.includes('beginbfrange'))) {
    return map;
  }

  for (const block of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    const pairs = block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g);
    for (const p of pairs) {
      const src = p[1].toLowerCase();
      const dst = decodeHexToUtf16Be(p[2]);
      if (dst) map.set(src, dst);
    }
  }

  // Handle both single-line and multiline beginbfrange entries (array and scalar targets).
  const bfRangeEntryRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:\[([\s\S]*?)\]|<([0-9A-Fa-f]+)>)/g;
  for (const block of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const rm of block[1].matchAll(bfRangeEntryRe)) {
      const start = parseInt(rm[1], 16);
      const end = parseInt(rm[2], 16);
      const width = rm[1].length;
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;

      if (rm[3] !== undefined) {
        const vals = Array.from(rm[3].matchAll(/<([0-9A-Fa-f]+)>/g)).map((v) => v[1]);
        const count = Math.min(end - start + 1, vals.length, 4096);
        for (let i = 0; i < count; i += 1) {
          const src = (start + i).toString(16).padStart(width, '0').toLowerCase();
          const dst = decodeHexToUtf16Be(vals[i]);
          if (dst) map.set(src, dst);
        }
      } else if (rm[4] !== undefined) {
        const dstHex = rm[4];
        const count = Math.min(end - start + 1, 4096);
        if (dstHex.length <= 4) {
          const dstStart = parseInt(dstHex, 16);
          for (let i = 0; i < count; i += 1) {
            const src = (start + i).toString(16).padStart(width, '0').toLowerCase();
            const cp = dstStart + i;
            if (cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
              map.set(src, String.fromCodePoint(cp));
            }
          }
        } else {
          // Multi-code-unit UTF-16BE prefix (surrogate pair or ligature): increment final 16-bit unit.
          const prefix = dstHex.slice(0, -4);
          const tailStart = parseInt(dstHex.slice(-4), 16);
          for (let i = 0; i < count; i += 1) {
            const src = (start + i).toString(16).padStart(width, '0').toLowerCase();
            const tailHex = ((tailStart + i) & 0xffff).toString(16).padStart(4, '0');
            const dst = decodeHexToUtf16Be(prefix + tailHex);
            if (dst) map.set(src, dst);
          }
        }
      }
    }
  }

  return map;
}

function parsePdfObjects(pdfBytes: Uint8Array): Map<number, PdfObjectEntry> {
  const latin1 = bytesToLatin1(pdfBytes);
  const objects = new Map<number, PdfObjectEntry>();
  const headerRe = /(?:^|[\r\n])\s*(\d+)\s+\d+\s+obj\b/g;
  const headers: Array<{ objNum: number; headerStart: number; bodyStart: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = headerRe.exec(latin1)) !== null) {
    headers.push({ objNum: Number(m[1]), headerStart: m.index, bodyStart: m.index + m[0].length });
  }

  // First pass: capture scalar integer objects (e.g. "7 0 obj 189 endobj") so indirect /Length N 0 R can resolve.
  const scalarInts = new Map<number, number>();
  for (let idx = 0; idx < headers.length; idx += 1) {
    const { objNum, bodyStart } = headers[idx];
    const nextStart = idx + 1 < headers.length ? headers[idx + 1].headerStart : Math.min(latin1.length, bodyStart + 64);
    if (nextStart - bodyStart <= 64) {
      const snippet = latin1.slice(bodyStart, nextStart);
      const im = snippet.match(/^\s*(\d+)\s+endobj\b/);
      if (im) scalarInts.set(objNum, Number(im[1]));
    }
  }

  for (let idx = 0; idx < headers.length; idx += 1) {
    const { objNum, bodyStart } = headers[idx];
    let objLimit = idx + 1 < headers.length ? headers[idx + 1].headerStart : latin1.length;
    if (idx + 1 === headers.length) {
      const tailSlice = latin1.slice(bodyStart);
      const trailerMatch = tailSlice.match(/(?:^|[\r\n])(?:xref|trailer|startxref)\b/);
      if (trailerMatch && trailerMatch.index !== undefined) {
        objLimit = Math.min(objLimit, bodyStart + trailerMatch.index);
      }
    }

    const region = latin1.slice(bodyStart, objLimit);
    const streamMatch = region.match(/(?:^|[\s>])stream(\r\n|\n|\r)/);
    if (streamMatch && streamMatch.index !== undefined) {
      const streamKwEnd = bodyStart + streamMatch.index + streamMatch[0].length;
      const dict = latin1.slice(bodyStart, bodyStart + streamMatch.index);
      const sStart = streamKwEnd;

      // Resolve either direct `/Length 123` or indirect `/Length 7 0 R`
      let declaredLen: number | null = null;
      const literalLen = dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
      if (literalLen) {
        declaredLen = Number(literalLen[1]);
      } else {
        const refLen = dict.match(/\/Length\s+(\d+)\s+\d+\s+R/);
        if (refLen) {
          const resolved = scalarInts.get(Number(refLen[1]));
          if (resolved !== undefined) declaredLen = resolved;
        }
      }

      let sEnd = -1;
      if (declaredLen !== null && declaredLen >= 0) {
        const cand = sStart + declaredLen;
        if (cand >= sStart && cand <= objLimit) {
          // Verify `endstream` actually follows within a few whitespace bytes; buggy generators
          // occasionally write an off-by-N /Length, in which case `endstream` is authoritative.
          const after = latin1.slice(cand, Math.min(objLimit, cand + 16));
          if (/^\s*endstream\b/.test(after)) {
            sEnd = cand;
          }
        }
      }

      if (sEnd < 0) {
        const endStreamIdx = latin1.lastIndexOf('endstream', objLimit);
        if (endStreamIdx >= sStart && endStreamIdx <= objLimit) {
          sEnd = endStreamIdx;
          if (latin1[sEnd - 1] === '\n') sEnd -= 1;
          if (latin1[sEnd - 1] === '\r') sEnd -= 1;
        } else {
          sEnd = objLimit;
        }
      }

      objects.set(objNum, {
        objNum,
        dict,
        streamRaw: pdfBytes.subarray(sStart, Math.max(sStart, sEnd)),
      });
    } else {
      const endIdx = region.indexOf('endobj');
      objects.set(objNum, {
        objNum,
        dict: endIdx >= 0 ? region.slice(0, endIdx) : region,
        streamRaw: null,
      });
    }
  }

  return objects;
}

interface FontDecodeInfo {
  cmap: Map<string, string> | null;
  cmapHas1Byte: boolean;
  cmapHas2Byte: boolean;
  encoding: TextEncoding;
  differences: Map<number, string> | null;
  twoByteCodes: boolean;
}

function summarizeCmapKeyWidths(cmap: Map<string, string> | null): { has1: boolean; has2: boolean } {
  let has1 = false;
  let has2 = false;
  if (!cmap) return { has1, has2 };
  for (const k of cmap.keys()) {
    if (k.length === 2) has1 = true;
    else if (k.length === 4) has2 = true;
    if (has1 && has2) break;
  }
  return { has1, has2 };
}

function decodePdfStringToken(
  token: { type: 'lit' | 'hex'; raw: string },
  font: FontDecodeInfo | Map<string, string> | null,
): string {
  let info: FontDecodeInfo;
  if (font && !(font instanceof Map)) {
    info = font;
  } else {
    const cmap = (font as Map<string, string> | null) ?? null;
    const widths = summarizeCmapKeyWidths(cmap);
    info = {
      cmap,
      cmapHas1Byte: widths.has1,
      cmapHas2Byte: widths.has2,
      encoding: 'winansi',
      differences: null,
      twoByteCodes: false,
    };
  }
  const cmap = info.cmap;
  const bytes = token.type === 'hex' ? decodeHexStringToBytes(token.raw) : decodeLiteralToBytes(token.raw);
  if (bytes.length === 0) return '';

  // 1. Font ToUnicode CMap takes precedence (supports 1-byte, 2-byte, and mixed codespace ranges).
  if (cmap && cmap.size > 0) {
    let out = '';
    let hits = 0;

    if (info.cmapHas1Byte && !info.cmapHas2Byte) {
      // Pure 1-byte CMap (TrueType/Type1 subsets, e.g. <01> -> U+0044)
      for (let i = 0; i < bytes.length; i += 1) {
        const b = bytes[i];
        const code = b.toString(16).padStart(2, '0');
        const mapped = cmap.get(code);
        if (mapped !== undefined) {
          out += mapped;
          hits += 1;
        } else if (b >= 0x20 && b <= 0x7e) {
          out += String.fromCharCode(b);
        }
      }
    } else if (info.cmapHas2Byte && !info.cmapHas1Byte) {
      // Pure 2-byte CID CMap (Type0 Identity-H / CJK subsets)
      for (let i = 0; i < bytes.length; i += 2) {
        if (i + 1 < bytes.length) {
          const code =
            bytes[i].toString(16).padStart(2, '0') +
            bytes[i + 1].toString(16).padStart(2, '0');
          const mapped = cmap.get(code);
          if (mapped !== undefined) {
            out += mapped;
            hits += 1;
            continue;
          }
          if (bytes[i] === 0 && bytes[i + 1] >= 0x20 && bytes[i + 1] <= 0x7e) {
            out += String.fromCharCode(bytes[i + 1]);
          }
        }
      }
    } else {
      // Mixed 1-byte & 2-byte CMap: match greedily against CMap entries.
      let i = 0;
      while (i < bytes.length) {
        if (i + 1 < bytes.length) {
          const code2 =
            bytes[i].toString(16).padStart(2, '0') +
            bytes[i + 1].toString(16).padStart(2, '0');
          const mapped2 = cmap.get(code2);
          if (mapped2 !== undefined) {
            out += mapped2;
            hits += 1;
            i += 2;
            continue;
          }
        }
        const b = bytes[i];
        const code1 = b.toString(16).padStart(2, '0');
        const mapped1 = cmap.get(code1);
        if (mapped1 !== undefined) {
          out += mapped1;
          hits += 1;
        } else if (b >= 0x20 && b <= 0x7e) {
          out += String.fromCharCode(b);
        }
        i += 1;
      }
    }

    if (hits > 0) return normalizePdfUnicodeText(out);
  }

  // 2. UTF-16BE BOM in hex strings.
  if (token.type === 'hex' && bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return normalizePdfUnicodeText(decodeBytesWithEncoding(bytes.subarray(2), 'utf-16be'));
  }

  // 3. Explicit WinAnsi/MacRoman/Standard (with optional /Differences) or legacy CJK encoding.
  return normalizePdfUnicodeText(decodeBytesWithEncoding(bytes, info.encoding, info.differences));
}

function estimateSpanWidth(text: string, fontSize: number): number {
  let w = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const cp = text.charCodeAt(i);
    if (
      (cp >= 0x2e80 && cp <= 0x9fff) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xffef) ||
      (cp >= 0xac00 && cp <= 0xd7af)
    ) {
      w += fontSize * 0.96;
    } else if (cp === 0x20) {
      w += fontSize * 0.26;
    } else if ('ilI1|!.,;:\'"`tfjr()[]'.includes(ch)) {
      w += fontSize * 0.32;
    } else if ('mwMW@%'.includes(ch)) {
      w += fontSize * 0.86;
    } else if (cp >= 0x41 && cp <= 0x5a) {
      w += fontSize * 0.7;
    } else {
      w += fontSize * 0.48;
    }
  }
  return w;
}

interface ContentToken {
  type: 'lit' | 'hex' | 'op' | 'arr';
  raw: string;
}

function tokenizeContentStream(streamText: string): ContentToken[] {
  const tokens: ContentToken[] = [];
  let i = 0;
  const len = streamText.length;

  while (i < len) {
    const ch = streamText[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '%') {
      while (i < len && streamText[i] !== '\n' && streamText[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      let j = i + 1;
      while (j < len && depth > 0) {
        if (streamText[j] === '\\') {
          j += 2;
          continue;
        }
        if (streamText[j] === '(') depth += 1;
        else if (streamText[j] === ')') depth -= 1;
        j += 1;
      }
      tokens.push({ type: 'lit', raw: streamText.slice(i + 1, j - 1) });
      i = j;
      continue;
    }
    if (ch === '<' && streamText[i + 1] === '<') {
      // Inline dictionary (e.g. BDC /MC << ... >>): skip balanced << ... >>
      let depth = 1;
      let j = i + 2;
      while (j < len && depth > 0) {
        if (streamText[j] === '<' && streamText[j + 1] === '<') {
          depth += 1;
          j += 2;
        } else if (streamText[j] === '>' && streamText[j + 1] === '>') {
          depth -= 1;
          j += 2;
        } else {
          j += 1;
        }
      }
      i = j;
      continue;
    }
    if (ch === '<') {
      const end = streamText.indexOf('>', i + 1);
      if (end < 0) break;
      tokens.push({ type: 'hex', raw: streamText.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (ch === '[') {
      let j = i + 1;
      let inParen = 0;
      let inHex = false;
      while (j < len) {
        if (inParen > 0) {
          if (streamText[j] === '\\') {
            j += 2;
            continue;
          }
          if (streamText[j] === '(') inParen += 1;
          else if (streamText[j] === ')') inParen -= 1;
        } else if (inHex) {
          if (streamText[j] === '>') inHex = false;
        } else {
          if (streamText[j] === '(') inParen = 1;
          else if (streamText[j] === '<') inHex = true;
          else if (streamText[j] === ']') break;
        }
        j += 1;
      }
      tokens.push({ type: 'arr', raw: streamText.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    let j = i + 1;
    while (j < len && !/[\s()<>[\]{}/%]/.test(streamText[j])) j += 1;
    tokens.push({ type: 'op', raw: streamText.slice(i, j) });
    i = j;
  }

  return tokens;
}

interface StreamExtractionOutput {
  spans: TextSpan[];
  formInvocations: Array<{ name: string; ctm: Mat2D }>;
}

function extractSpansFromContentStream(
  streamText: string,
  fontInfos: Map<string, FontDecodeInfo>,
  fallbackCmap: Map<string, string> | null,
  initialCtm: Mat2D = IDENTITY_MAT,
): StreamExtractionOutput {
  const spans: TextSpan[] = [];
  const formInvocations: Array<{ name: string; ctm: Mat2D }> = [];
  const tokens = tokenizeContentStream(streamText);

  const fallbackWidths = summarizeCmapKeyWidths(fallbackCmap);
  const fallbackInfo: FontDecodeInfo = {
    cmap: fallbackCmap,
    cmapHas1Byte: fallbackWidths.has1,
    cmapHas2Byte: fallbackWidths.has2,
    encoding: 'winansi',
    differences: null,
    twoByteCodes: false,
  };

  let ctm: Mat2D = [...initialCtm];
  const ctmStack: Mat2D[] = [];
  let inText = false;
  let tm: Mat2D = [...IDENTITY_MAT];
  let tlm: Mat2D = [...IDENTITY_MAT];
  let leading = 12;
  let tfSize = 10;
  let activeFont = '';

  const resolveFont = (): FontDecodeInfo => fontInfos.get(activeFont) ?? fallbackInfo;

  const emitSpan = (text: string) => {
    if (!text) return;
    const composed = mulMat(tm, ctm);
    const scaleX = Math.hypot(composed[0], composed[1]);
    const scaleY = Math.hypot(composed[2], composed[3]);
    const scale = Math.max(scaleX, scaleY) || 1;
    const effectiveFontSize = Math.max(1, Math.min(200, Math.abs(tfSize) * scale));
    const pageX = composed[4];
    const pageY = composed[5];
    const width = estimateSpanWidth(text, effectiveFontSize);
    spans.push({
      x: pageX,
      y: pageY,
      endX: pageX + width,
      fontSize: effectiveFontSize,
      text,
    });
  };

  for (let t = 0; t < tokens.length; t += 1) {
    const tok = tokens[t];
    if (tok.type !== 'op') continue;

    if (tok.raw === 'q') {
      if (ctmStack.length < 64) ctmStack.push([...ctm]);
      continue;
    }
    if (tok.raw === 'Q') {
      const popped = ctmStack.pop();
      if (popped) ctm = popped;
      continue;
    }
    if (tok.raw === 'cm' && t >= 6) {
      const a = Number(tokens[t - 6].raw);
      const b = Number(tokens[t - 5].raw);
      const c = Number(tokens[t - 4].raw);
      const d = Number(tokens[t - 3].raw);
      const e = Number(tokens[t - 2].raw);
      const f = Number(tokens[t - 1].raw);
      if ([a, b, c, d, e, f].every(Number.isFinite)) {
        ctm = mulMat([a, b, c, d, e, f], ctm);
      }
      continue;
    }
    if (tok.raw === 'Do' && t >= 1 && tokens[t - 1].type === 'op' && tokens[t - 1].raw.startsWith('/')) {
      formInvocations.push({ name: tokens[t - 1].raw, ctm: [...ctm] });
      continue;
    }
    if (tok.raw === 'BT') {
      inText = true;
      tm = [...IDENTITY_MAT];
      tlm = [...IDENTITY_MAT];
      continue;
    }
    if (tok.raw === 'ET') {
      inText = false;
      continue;
    }
    if (!inText) continue;

    if (tok.raw === 'Tf' && t >= 2) {
      const sz = Number(tokens[t - 1].raw);
      if (Number.isFinite(sz) && sz > 0) tfSize = sz;
      activeFont = tokens[t - 2].raw;
    } else if (tok.raw === 'TL' && t >= 1) {
      const ld = Number(tokens[t - 1].raw);
      if (Number.isFinite(ld) && ld > 0) leading = ld;
    } else if (tok.raw === 'Tm' && t >= 6) {
      const a = Number(tokens[t - 6].raw);
      const b = Number(tokens[t - 5].raw);
      const c = Number(tokens[t - 4].raw);
      const d = Number(tokens[t - 3].raw);
      const e = Number(tokens[t - 2].raw);
      const f = Number(tokens[t - 1].raw);
      if ([a, b, c, d, e, f].every(Number.isFinite)) {
        tm = [a, b, c, d, e, f];
        tlm = [a, b, c, d, e, f];
      }
    } else if ((tok.raw === 'Td' || tok.raw === 'TD') && t >= 2) {
      const tx = Number(tokens[t - 2].raw);
      const ty = Number(tokens[t - 1].raw);
      if (Number.isFinite(tx) && Number.isFinite(ty)) {
        tlm = mulMat([1, 0, 0, 1, tx, ty], tlm);
        tm = [...tlm];
        if (tok.raw === 'TD' && ty !== 0) leading = Math.abs(ty);
      }
    } else if (tok.raw === 'T*') {
      tlm = mulMat([1, 0, 0, 1, 0, -leading], tlm);
      tm = [...tlm];
    } else if ((tok.raw === 'Tj' || tok.raw === "'" || tok.raw === '"') && t >= 1) {
      if (tok.raw === "'" || tok.raw === '"') {
        tlm = mulMat([1, 0, 0, 1, 0, -leading], tlm);
        tm = [...tlm];
      }
      const prev = tokens[t - 1];
      if (prev.type === 'lit' || prev.type === 'hex') {
        const text = decodePdfStringToken({ type: prev.type, raw: prev.raw }, resolveFont());
        emitSpan(text);
      }
    } else if (tok.raw === 'TJ' && t >= 1 && tokens[t - 1].type === 'arr') {
      const arrRaw = tokens[t - 1].raw;
      const fontInfo = resolveFont();
      let buf = '';
      let k = 0;
      while (k < arrRaw.length) {
        const c = arrRaw[k];
        if (/\s/.test(c)) {
          k += 1;
          continue;
        }
        if (c === '(') {
          let depth = 1;
          let j = k + 1;
          while (j < arrRaw.length && depth > 0) {
            if (arrRaw[j] === '\\') {
              j += 2;
              continue;
            }
            if (arrRaw[j] === '(') depth += 1;
            else if (arrRaw[j] === ')') depth -= 1;
            j += 1;
          }
          buf += decodePdfStringToken({ type: 'lit', raw: arrRaw.slice(k + 1, j - 1) }, fontInfo);
          k = j;
        } else if (c === '<') {
          const end = arrRaw.indexOf('>', k + 1);
          if (end < 0) break;
          buf += decodePdfStringToken({ type: 'hex', raw: arrRaw.slice(k + 1, end) }, fontInfo);
          k = end + 1;
        } else {
          let j = k + 1;
          while (j < arrRaw.length && !/[\s(<]/.test(arrRaw[j])) j += 1;
          const kern = Number(arrRaw.slice(k, j));
          if (Number.isFinite(kern) && kern <= -180 && !buf.endsWith(' ')) {
            buf += ' ';
          }
          k = j;
        }
      }
      if (buf.trim()) emitSpan(buf);
    }
  }

  return { spans, formInvocations };
}

interface TextLine {
  x: number;
  y: number;
  fontSize: number;
  text: string;
}

function groupSpansIntoLines(spans: TextSpan[]): TextLine[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => {
    const tol = Math.max(2.5, Math.min(a.fontSize, b.fontSize) * 0.35);
    if (Math.abs(a.y - b.y) > tol) return b.y - a.y;
    return a.x - b.x;
  });

  const lines: Array<TextLine & { lastStartX: number; endX: number }> = [];

  for (const span of sorted) {
    const last = lines[lines.length - 1];
    const yTol = Math.max(2.5, Math.min(last?.fontSize ?? span.fontSize, span.fontSize) * 0.38);
    if (last && Math.abs(last.y - span.y) <= yTol) {
      const sameOrigin = Math.abs(span.x - last.lastStartX) < 0.05;
      const gap = sameOrigin ? 0 : span.x - last.endX;
      const refSize = Math.max(last.fontSize, span.fontSize);
      const isCjkBoundary =
        /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]$/.test(last.text) ||
        /^[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(span.text);
      const sep =
        sameOrigin ||
        last.text.endsWith(' ') ||
        span.text.startsWith(' ') ||
        gap < Math.max(1.5, refSize * (isCjkBoundary ? 0.52 : 0.24))
          ? ''
          : ' ';
      last.text += sep + span.text;
      if (sameOrigin) {
        last.endX += span.endX - span.x;
      } else {
        last.lastStartX = span.x;
        last.endX = Math.max(last.endX, span.endX);
      }
      last.fontSize = Math.max(last.fontSize, span.fontSize);
    } else {
      lines.push({
        x: span.x,
        y: span.y,
        fontSize: span.fontSize,
        text: span.text,
        lastStartX: span.x,
        endX: span.endX,
      });
    }
  }

  return lines
    .map(({ x, y, fontSize, text }) => ({ x, y, fontSize, text: text.replace(/\s+/g, ' ').trim() }))
    .filter((l) => l.text.length > 0 && !/^(?:-\s*)?\d{1,3}(?:\s*-)?$/.test(l.text));
}

function orderPageLines(spans: TextSpan[]): TextLine[] {
  if (spans.length === 0) return [];
  const minX = Math.min(...spans.map((s) => s.x));
  const maxEndX = Math.max(...spans.map((s) => s.endX));
  const visualWidth = maxEndX - minX;

  // Gutter-verified academic two-column layout detector:
  // Group spans by Y-row first and require a real empty horizontal gutter (>= 14pt / 1.4em)
  // across the vast majority of rows spanning both halves, so single-column PDFs with
  // per-character spans (e.g. macOS Quartz / WPS / Chrome) are never sliced down the middle.
  if (visualWidth >= 320 && spans.length >= 12) {
    const sortedByY = [...spans].sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: Array<{ y: number; fontSize: number; items: TextSpan[] }> = [];
    for (const s of sortedByY) {
      const last = rows[rows.length - 1];
      const tol = Math.max(2.5, Math.min(last?.fontSize ?? s.fontSize, s.fontSize) * 0.38);
      if (last && Math.abs(last.y - s.y) <= tol) {
        last.items.push(s);
        last.fontSize = Math.max(last.fontSize, s.fontSize);
      } else {
        rows.push({ y: s.y, fontSize: s.fontSize, items: [s] });
      }
    }

    if (rows.length >= 5) {
      let bestGutter: number | null = null;
      let bestScore = -1;

      for (const frac of [0.46, 0.48, 0.5, 0.52, 0.54]) {
        const gx = minX + visualWidth * frac;
        let rowsWithCleanGutter = 0;
        let rowsBridgingCenter = 0;
        let leftRows = 0;
        let rightRows = 0;

        for (const row of rows) {
          const minGutter = Math.max(12, row.fontSize * 1.4);
          let maxLeftEnd = -Infinity;
          let minRightStart = Infinity;
          let crossesDirect = false;

          for (const s of row.items) {
            if (s.x < gx && s.endX > gx) {
              crossesDirect = true;
              break;
            }
            if (s.endX <= gx) {
              if (s.endX > maxLeftEnd) maxLeftEnd = s.endX;
            } else if (s.x >= gx) {
              if (s.x < minRightStart) minRightStart = s.x;
            }
          }

          if (crossesDirect) {
            rowsBridgingCenter += 1;
          } else if (maxLeftEnd > -Infinity && minRightStart < Infinity) {
            if (minRightStart - maxLeftEnd >= minGutter) {
              rowsWithCleanGutter += 1;
              leftRows += 1;
              rightRows += 1;
            } else {
              rowsBridgingCenter += 1;
            }
          } else if (maxLeftEnd > -Infinity) {
            leftRows += 1;
          } else if (minRightStart < Infinity) {
            rightRows += 1;
          }
        }

        const totalTested = rowsWithCleanGutter + rowsBridgingCenter;
        const cleanRatio = totalTested > 0 ? rowsWithCleanGutter / totalTested : 0;
        if (
          rowsWithCleanGutter >= 4 &&
          leftRows >= 4 &&
          rightRows >= 4 &&
          cleanRatio >= 0.72 &&
          rowsWithCleanGutter > bestScore
        ) {
          bestScore = rowsWithCleanGutter;
          bestGutter = gx;
        }
      }

      if (bestGutter !== null) {
        const gx = bestGutter;
        const topFull: TextSpan[] = [];
        const bottomFull: TextSpan[] = [];
        const leftSpans: TextSpan[] = [];
        const rightSpans: TextSpan[] = [];

        // Identify vertical extent of the two-column region
        const twoColRowYs: number[] = [];
        for (const row of rows) {
          const minGutter = Math.max(12, row.fontSize * 1.4);
          let maxLeftEnd = -Infinity;
          let minRightStart = Infinity;
          let crosses = false;
          for (const s of row.items) {
            if (s.x < gx && s.endX > gx) {
              crosses = true;
              break;
            }
            if (s.endX <= gx && s.endX > maxLeftEnd) maxLeftEnd = s.endX;
            if (s.x >= gx && s.x < minRightStart) minRightStart = s.x;
          }
          if (!crosses && maxLeftEnd > -Infinity && minRightStart < Infinity && minRightStart - maxLeftEnd >= minGutter) {
            twoColRowYs.push(row.y);
          }
        }
        const colTopY = Math.max(...twoColRowYs);
        const colBottomY = Math.min(...twoColRowYs);

        for (const row of rows) {
          const minGutter = Math.max(12, row.fontSize * 1.4);
          let maxLeftEnd = -Infinity;
          let minRightStart = Infinity;
          let crosses = false;
          for (const s of row.items) {
            if (s.x < gx && s.endX > gx) {
              crosses = true;
              break;
            }
            if (s.endX <= gx && s.endX > maxLeftEnd) maxLeftEnd = s.endX;
            if (s.x >= gx && s.x < minRightStart) minRightStart = s.x;
          }
          const isBridging =
            crosses ||
            (maxLeftEnd > -Infinity && minRightStart < Infinity && minRightStart - maxLeftEnd < minGutter);
          if (isBridging) {
            if (row.y > colTopY + 4) topFull.push(...row.items);
            else if (row.y < colBottomY - 4) bottomFull.push(...row.items);
            else leftSpans.push(...row.items);
          } else {
            for (const s of row.items) {
              if (s.endX <= gx) leftSpans.push(s);
              else rightSpans.push(s);
            }
          }
        }

        return [
          ...groupSpansIntoLines(topFull),
          ...groupSpansIntoLines(leftSpans),
          ...groupSpansIntoLines(rightSpans),
          ...groupSpansIntoLines(bottomFull),
        ];
      }
    }
  }

  return groupSpansIntoLines(spans);
}

function linesToMarkdown(allLines: TextLine[], title?: string): string {
  if (allLines.length === 0) return '';
  const sizes = allLines.map((l) => l.fontSize).sort((a, b) => a - b);
  const medianSize = sizes[Math.floor(sizes.length / 2)] || 10;

  const paragraphs: string[] = [];
  let buf = '';

  const flush = () => {
    const t = buf.trim();
    if (t) paragraphs.push(t);
    buf = '';
  };

  const SECTION_HEADING_RE =
    /^(?:abstract|introduction|related\s+work|background|method(?:s|ology)?|approach|architecture|experiments?|evaluation|results?|discussion|limitations?|conclusion(?:s)?|acknowledg(?:e)?ments?|references|appendix\b|\d+(?:\.\d+){0,2}\.?\s+[A-Z]|第[一二三四五六七八九十百0-9]+[章节讲篇]\s*)/i;

  for (const line of allLines) {
    const text = line.text;
    const isHeading =
      text.length <= 95 &&
      !text.endsWith('.') &&
      !text.endsWith('。') &&
      (line.fontSize >= medianSize * 1.18 || (text.length <= 64 && SECTION_HEADING_RE.test(text)));

    if (isHeading) {
      flush();
      const level = line.fontSize >= medianSize * 1.38 ? '##' : '###';
      paragraphs.push(`${level} ${text}`);
      continue;
    }

    if (!buf) {
      buf = text;
    } else if (buf.endsWith('-') && /^[a-z]/.test(text)) {
      buf = buf.slice(0, -1) + text;
    } else if (/[.!?。！？]$/.test(buf) && buf.length >= 260) {
      flush();
      buf = text;
    } else {
      const joinNoSpace =
        /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]$/.test(buf) &&
        /^[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(text);
      buf += joinNoSpace ? text : ` ${text}`;
    }
  }
  flush();

  let out = paragraphs.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  if (title && out && !out.startsWith('# ')) {
    out = `# ${title}\n\n${out}`;
  }
  return out;
}

/**
 * Unpack PDF 1.5+ compressed Object Streams (/Type /ObjStm) so embedded /Font,
 * /ToUnicode references, and /Page dictionaries become visible to CMap & page extraction.
 */
function unpackObjectStreams(
  objects: Map<number, PdfObjectEntry>,
  decodedStreams: Map<number, string>,
): void {
  for (const [objNum, entry] of Array.from(objects.entries())) {
    if (!/\/Type\s*\/ObjStm\b/.test(entry.dict)) continue;
    const streamText = decodedStreams.get(objNum);
    if (!streamText) continue;
    const nMatch = entry.dict.match(/\/N\s+(\d+)/);
    const firstMatch = entry.dict.match(/\/First\s+(\d+)/);
    if (!nMatch || !firstMatch) continue;
    const count = Number(nMatch[1]);
    const first = Number(firstMatch[1]);
    if (!Number.isFinite(count) || !Number.isFinite(first) || count <= 0 || count > 5000 || first > streamText.length) {
      continue;
    }
    const headerNums = streamText
      .slice(0, first)
      .trim()
      .split(/\s+/)
      .map((s) => Number(s));
    const pairs: Array<{ id: number; offset: number }> = [];
    for (let i = 0; i + 1 < headerNums.length && pairs.length < count; i += 2) {
      const id = headerNums[i];
      const offset = headerNums[i + 1];
      if (Number.isInteger(id) && Number.isInteger(offset) && offset >= 0) {
        pairs.push({ id, offset });
      }
    }
    for (let i = 0; i < pairs.length; i += 1) {
      const start = first + pairs[i].offset;
      const end = i + 1 < pairs.length ? first + pairs[i + 1].offset : streamText.length;
      if (start >= streamText.length || end <= start) continue;
      const body = streamText.slice(start, end).trim();
      if (!objects.has(pairs[i].id) && body.includes('<<')) {
        objects.set(pairs[i].id, {
          objNum: pairs[i].id,
          dict: body,
          streamRaw: null,
        });
      }
    }
  }
}

function extractPdfInfoTitle(objects: Map<number, PdfObjectEntry>): string | undefined {
  for (const entry of objects.values()) {
    const titleHex = entry.dict.match(/\/Title\s*<([0-9A-Fa-f\s]+)>/);
    if (titleHex) {
      const decoded = decodePdfStringToken({ type: 'hex', raw: titleHex[1] }, null).trim();
      if (decoded.length >= 3 && decoded.length <= 200 && !/^(?:untitled|document|microsoft word)/i.test(decoded)) {
        return decoded;
      }
    }
    const titleLit = entry.dict.match(/\/Title\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/);
    if (titleLit) {
      const decoded = decodePdfStringToken({ type: 'lit', raw: titleLit[1] }, null).trim();
      if (decoded.length >= 3 && decoded.length <= 200 && !/^(?:untitled|document|microsoft word)/i.test(decoded)) {
        return decoded;
      }
    }
  }
  return undefined;
}

function parseFormMatrix(dict: string): Mat2D {
  const m = dict.match(/\/Matrix\s*\[\s*([^\]]+)\]/);
  if (!m) return IDENTITY_MAT;
  const nums = m[1].trim().split(/\s+/).map(Number);
  if (nums.length === 6 && nums.every(Number.isFinite)) {
    return [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
  }
  return IDENTITY_MAT;
}

/**
 * Extracts Markdown plus structured diagnostics (encryption, scanned-image detection, PDF /Title)
 * from raw PDF bytes with zero external dependencies.
 */
export async function extractPdfWithDiagnostics(
  pdfBytes: Uint8Array,
  options?: { title?: string; maxPages?: number },
): Promise<PdfExtractionResult> {
  if (!pdfBytes || pdfBytes.byteLength < 64 || pdfBytes.byteLength > MAX_PDF_BYTES) {
    return {
      markdown: '',
      pageCount: 0,
      encrypted: false,
      likelyScanned: false,
      reason: pdfBytes && pdfBytes.byteLength > MAX_PDF_BYTES ? 'PDF 体积超过 28MB 上限' : 'PDF 文件为空或损坏',
    };
  }

  const objects = parsePdfObjects(pdfBytes);
  if (objects.size === 0) {
    return { markdown: '', pageCount: 0, encrypted: false, likelyScanned: false, reason: '未检测到有效 PDF 对象' };
  }

  // Detect encrypted PDFs by inspecting both trailer tail and parsed /Encrypt dictionaries.
  const tailSlice = bytesToLatin1(pdfBytes.subarray(Math.max(0, pdfBytes.byteLength - 16384)));
  const headSlice = bytesToLatin1(pdfBytes.subarray(0, Math.min(pdfBytes.byteLength, 8192)));
  let hasStandardEncrypt =
    /\/Encrypt\s+\d+\s+\d+\s+R/.test(tailSlice) ||
    /\/Encrypt\s+\d+\s+\d+\s+R/.test(headSlice);
  if (!hasStandardEncrypt) {
    for (const e of objects.values()) {
      if (/\/Filter\s*\/Standard\b/.test(e.dict) && (/\/[OU]\s*[<(]/.test(e.dict) || /\/V\s+\d/.test(e.dict))) {
        hasStandardEncrypt = true;
        break;
      }
    }
  }
  if (hasStandardEncrypt) {
    return {
      markdown: '',
      pageCount: 0,
      encrypted: true,
      likelyScanned: false,
      reason: '该 PDF 已加密（包含 /Encrypt 标准加密），无法在无密码情况下提取文本',
    };
  }

  // 1. Decompress relevant streams (ToUnicode CMaps + page content streams + ObjStm) with bounded total budget
  const decodedStreams = new Map<number, string>();
  let totalInflated = 0;
  let imageStreamCount = 0;

  for (const [objNum, entry] of objects.entries()) {
    if (!entry.streamRaw || entry.streamRaw.byteLength === 0) continue;
    if (/\/Subtype\s*\/Image\b|\/Filter\s*(?:\[\s*)?\/(?:DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode)\b/.test(entry.dict)) {
      imageStreamCount += 1;
      continue;
    }
    if (/\/Length1\b|\/Subtype\s*\/Type1C\b|\/Subtype\s*\/CIDFontType0C\b/.test(entry.dict)) {
      continue;
    }
    const filterMatch = entry.dict.match(/\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/);
    const filterStr = filterMatch ? filterMatch[1] : '';
    const isFlate = /\/FlateDecode\b/.test(filterStr);
    const isHex = /\/ASCIIHexDecode\b/.test(filterStr);
    const isFlateThenPredictor = isFlate && /\/DecodeParms\b/.test(entry.dict);
    if (isFlate) {
      if (totalInflated >= MAX_TOTAL_INFLATE_BYTES) break;
      const inputRaw = isHex ? decodeAsciiHex(entry.streamRaw) : entry.streamRaw;
      let inflated = await decodeFlateBytes(inputRaw);
      if (!inflated) continue;
      if (isFlateThenPredictor) {
        inflated = applyPredictor(inflated, entry.dict);
      }
      totalInflated += inflated.byteLength;
      decodedStreams.set(objNum, bytesToLatin1(inflated));
    } else if (isHex) {
      const bytes = decodeAsciiHex(entry.streamRaw);
      decodedStreams.set(objNum, bytesToLatin1(bytes));
    } else if (!/\/Filter\b/.test(entry.dict)) {
      decodedStreams.set(objNum, bytesToLatin1(entry.streamRaw));
    }
  }

  // 1.5 Unpack PDF 1.5+ /ObjStm compressed object streams before CMap & /Page binding
  unpackObjectStreams(objects, decodedStreams);

  // 2. Parse all /ToUnicode CMap tables and bind them to Font object IDs & resource names
  const cmapByObjNum = new Map<number, Map<string, string>>();
  const mergedFallbackCmap = new Map<string, string>();
  for (const [objNum, text] of decodedStreams.entries()) {
    if (text.includes('beginbfchar') || text.includes('beginbfrange')) {
      const cmap = parseToUnicodeCMap(text);
      if (cmap.size > 0) {
        cmapByObjNum.set(objNum, cmap);
        for (const [k, v] of cmap.entries()) {
          if (!mergedFallbackCmap.has(k)) mergedFallbackCmap.set(k, v);
        }
      }
    }
  }

  const fontObjToCmap = new Map<number, Map<string, string>>();
  for (const [objNum, entry] of objects.entries()) {
    const tu = entry.dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
    if (tu) {
      const cmap = cmapByObjNum.get(Number(tu[1]));
      if (cmap) fontObjToCmap.set(objNum, cmap);
    }
  }

  // Build FontDecodeInfo per font object: ToUnicode CMap, Type0/CID, /Encoding Name & /Differences.
  const fontObjToInfo = new Map<number, FontDecodeInfo>();
  for (const [objNum, entry] of objects.entries()) {
    const d = entry.dict;
    if (!/\/Type\s*\/Font\b|\/FontDescriptor\b|\/Subtype\s*\/Type[013]\b/.test(d) && !d.includes('/BaseFont')) continue;
    const cmap = fontObjToCmap.get(objNum) ?? null;
    const widths = summarizeCmapKeyWidths(cmap);
    const isType0 = /\/Subtype\s*\/Type0\b/.test(d);
    let encoding: TextEncoding = 'winansi';
    let twoByteCodes = isType0;
    let differences: Map<number, string> | null = parseDifferencesArray(d);

    const encNameMatch = d.match(/\/Encoding\s*\/([A-Za-z0-9._+-]+)/);
    const encRefMatch = d.match(/\/Encoding\s+(\d+)\s+\d+\s+R/);
    if (encNameMatch) {
      const encName = encNameMatch[1].toLowerCase();
      const mapped = normalizeEncodingName(encName);
      if (mapped) encoding = mapped;
      if (/h$|v$/.test(encName) && /euc|gbk|gb18030|big5|utf16|identity|ucs2|rksj|uhc/.test(encName)) {
        twoByteCodes = true;
      } else if (encName === 'identity-h' || encName === 'identity-v' || encName === 'identityh' || encName === 'identityv') {
        twoByteCodes = true;
      }
    } else if (encRefMatch) {
      const encObj = objects.get(Number(encRefMatch[1]));
      if (encObj) {
        const baseEnc = encObj.dict.match(/\/BaseEncoding\s*\/([A-Za-z0-9._+-]+)/);
        if (baseEnc) {
          const mapped = normalizeEncodingName(baseEnc[1]);
          if (mapped) encoding = mapped;
        }
        differences = parseDifferencesArray(encObj.dict) ?? differences;
      }
    }

    // Check /DescendantFonts CIDSystemInfo /Ordering for CJK legacy fonts lacking /ToUnicode
    if (isType0 && !cmap && encoding === 'winansi') {
      const descRef = d.match(/\/DescendantFonts\s*\[\s*(\d+)\s+\d+\s+R/);
      const descDict = descRef ? objects.get(Number(descRef[1]))?.dict ?? '' : '';
      if (/GB1/i.test(descDict)) encoding = 'gb18030';
      else if (/CNS1/i.test(descDict)) encoding = 'big5';
      else if (/Japan1/i.test(descDict)) encoding = 'shift_jis';
      else if (/Korea1/i.test(descDict)) encoding = 'euc-kr';
    }

    fontObjToInfo.set(objNum, {
      cmap,
      cmapHas1Byte: widths.has1,
      cmapHas2Byte: widths.has2,
      encoding,
      differences,
      twoByteCodes,
    });
  }

  // Helper to extract /Font entries from a dict or referenced /Resources / /Font object
  const collectFontsFromDict = (dict: string, target: Map<string, FontDecodeInfo>, overwrite: boolean) => {
    const assign = (name: string, objId: number) => {
      const info = fontObjToInfo.get(objId);
      if (info && (overwrite || !target.has(name))) target.set(name, info);
    };
    const inlineFonts = dict.match(/\/Font\s*<<([\s\S]*?)>>/);
    if (inlineFonts) {
      for (const fm of inlineFonts[1].matchAll(/(\/[A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g)) {
        assign(fm[1], Number(fm[2]));
      }
    }
    const fontRef = dict.match(/\/Font\s+(\d+)\s+\d+\s+R/);
    if (fontRef) {
      const fdObj = objects.get(Number(fontRef[1]));
      if (fdObj) {
        for (const fm of fdObj.dict.matchAll(/(\/[A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g)) {
          assign(fm[1], Number(fm[2]));
        }
      }
    }
    const resRef = dict.match(/\/Resources\s+(\d+)\s+\d+\s+R/);
    if (resRef) {
      const resObj = objects.get(Number(resRef[1]));
      if (resObj) {
        const resInline = resObj.dict.match(/\/Font\s*<<([\s\S]*?)>>/);
        if (resInline) {
          for (const fm of resInline[1].matchAll(/(\/[A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g)) {
            assign(fm[1], Number(fm[2]));
          }
        }
        const resFontRef = resObj.dict.match(/\/Font\s+(\d+)\s+\d+\s+R/);
        if (resFontRef) {
          const fdObj = objects.get(Number(resFontRef[1]));
          if (fdObj) {
            for (const fm of fdObj.dict.matchAll(/(\/[A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g)) {
              assign(fm[1], Number(fm[2]));
            }
          }
        }
      }
    }
  };

  const globalFontNameToInfo = new Map<string, FontDecodeInfo>();
  for (const entry of objects.values()) {
    collectFontsFromDict(entry.dict, globalFontNameToInfo, false);
  }

  // 3. Collect ordered /Page entries via Catalog -> Pages -> Kids tree (inheriting parent /Resources),
  // falling back to object-order /Type /Page scan if the tree is incomplete.
  const maxPages = options?.maxPages ?? DEFAULT_MAX_PAGES;
  const orderedPages: Array<{ entry: PdfObjectEntry; inheritedResources: string }> = [];
  const visitedPageIds = new Set<number>();

  const walkPageTree = (nodeId: number, inheritedResources: string, depth: number) => {
    if (orderedPages.length >= maxPages || depth > 24 || visitedPageIds.has(nodeId)) return;
    visitedPageIds.add(nodeId);
    const node = objects.get(nodeId);
    if (!node) return;
    const mergedRes = /\/Resources\b/.test(node.dict) ? `${inheritedResources}\n${node.dict}` : inheritedResources;
    if (/\/Type\s*\/Pages\b/.test(node.dict)) {
      const kidsMatch = node.dict.match(/\/Kids\s*\[([\s\S]*?)\]/);
      if (kidsMatch) {
        for (const km of kidsMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)) {
          walkPageTree(Number(km[1]), mergedRes, depth + 1);
          if (orderedPages.length >= maxPages) break;
        }
      }
    } else if (/\/Type\s*\/Page\b(?!s)/.test(node.dict)) {
      orderedPages.push({ entry: node, inheritedResources: mergedRes });
    }
  };

  for (const entry of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(entry.dict)) {
      const pagesRef = entry.dict.match(/\/Pages\s+(\d+)\s+\d+\s+R/);
      if (pagesRef) {
        walkPageTree(Number(pagesRef[1]), '', 0);
        break;
      }
    }
  }

  if (orderedPages.length === 0) {
    for (const entry of objects.values()) {
      if (!/\/Type\s*\/Page\b(?!s)/.test(entry.dict)) continue;
      orderedPages.push({ entry, inheritedResources: entry.dict });
      if (orderedPages.length >= maxPages) break;
    }
  }

  const fallbackCmap = mergedFallbackCmap.size > 0 ? mergedFallbackCmap : null;
  const allLines: TextLine[] = [];

  const resolveXObjects = (resourcesDict: string): Map<string, number> => {
    const xobjEntries = new Map<string, number>();
    const parseXObjectDict = (dict: string) => {
      const xobjInline = dict.match(/\/XObject\s*<<([\s\S]*?)>>/);
      if (xobjInline) {
        for (const xm of xobjInline[1].matchAll(/(\/[A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g)) {
          xobjEntries.set(xm[1], Number(xm[2]));
        }
      }
      const xobjRef = dict.match(/\/XObject\s+(\d+)\s+\d+\s+R/);
      if (xobjRef) {
        const xo = objects.get(Number(xobjRef[1]));
        if (xo) {
          for (const xm of xo.dict.matchAll(/(\/[A-Za-z0-9_+.-]+)\s+(\d+)\s+\d+\s+R/g)) {
            xobjEntries.set(xm[1], Number(xm[2]));
          }
        }
      }
    };
    parseXObjectDict(resourcesDict);
    for (const resRef of resourcesDict.matchAll(/\/Resources\s+(\d+)\s+\d+\s+R/g)) {
      const resObj = objects.get(Number(resRef[1]));
      if (resObj) parseXObjectDict(resObj.dict);
    }
    return xobjEntries;
  };

  const collectPageSpans = (
    streamText: string,
    resourcesDict: string,
    depth = 0,
    initialCtm: Mat2D = IDENTITY_MAT,
  ): TextSpan[] => {
    if (!streamText.includes('BT') && !/\bDo\b/.test(streamText)) return [];
    const localFonts = new Map(globalFontNameToInfo);
    collectFontsFromDict(resourcesDict, localFonts, true);

    const { spans, formInvocations } = extractSpansFromContentStream(
      streamText,
      localFonts,
      fallbackCmap,
      initialCtm,
    );
    const out: TextSpan[] = [...spans];

    if (depth < MAX_FORM_XOBJECT_DEPTH && formInvocations.length > 0) {
      const xobjEntries = resolveXObjects(resourcesDict);
      for (const inv of formInvocations) {
        const refObj = xobjEntries.get(inv.name);
        if (!refObj) continue;
        const formEntry = objects.get(refObj);
        if (!formEntry || !/\/Subtype\s*\/Form\b/.test(formEntry.dict)) continue;
        const formStream = decodedStreams.get(refObj);
        if (formStream) {
          const formCtm = mulMat(parseFormMatrix(formEntry.dict), inv.ctm);
          const formResDict = `${resourcesDict}\n${formEntry.dict}`;
          out.push(...collectPageSpans(formStream, formResDict, depth + 1, formCtm));
        }
      }
    }
    return out;
  };

  let processedPages = 0;
  if (orderedPages.length > 0) {
    for (const { entry, inheritedResources } of orderedPages) {
      let refs: number[] = [];
      const singleRef = entry.dict.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
      if (singleRef) {
        refs = [Number(singleRef[1])];
      } else {
        const arrRef = entry.dict.match(/\/Contents\s*\[([\s\S]*?)\]/);
        if (arrRef) {
          refs = Array.from(arrRef[1].matchAll(/(\d+)\s+\d+\s+R/g)).map((r) => Number(r[1]));
        }
      }
      const pageSpans: TextSpan[] = [];
      // Concatenate multi-stream page contents so graphics state (q/cm) carries across streams.
      const combinedStream = refs
        .map((id) => decodedStreams.get(id) ?? '')
        .filter(Boolean)
        .join('\n');
      if (combinedStream) {
        pageSpans.push(...collectPageSpans(combinedStream, inheritedResources));
      }
      if (pageSpans.length > 0) allLines.push(...orderPageLines(pageSpans));
      processedPages += 1;
    }
  } else {
    for (const st of decodedStreams.values()) {
      if (!st.includes('BT') || st.includes('beginbfchar') || st.includes('beginbfrange')) continue;
      const { spans } = extractSpansFromContentStream(st, globalFontNameToInfo, fallbackCmap);
      if (spans.length > 0) {
        allLines.push(...orderPageLines(spans));
        processedPages += 1;
        if (processedPages >= maxPages) break;
      }
    }
  }

  const pdfMetaTitle = extractPdfInfoTitle(objects);
  const chosenTitle = options?.title || pdfMetaTitle;
  const markdown = linesToMarkdown(allLines, chosenTitle);
  const bodyWithoutHeading = chosenTitle && markdown.startsWith(`# ${chosenTitle}`)
    ? markdown.slice(`# ${chosenTitle}`.length).trim()
    : markdown.trim();
  const likelyScanned = bodyWithoutHeading.length < 40 && imageStreamCount > 0;

  return {
    markdown,
    title: pdfMetaTitle,
    pageCount: processedPages,
    encrypted: false,
    likelyScanned,
    reason: likelyScanned
      ? '该 PDF 仅含扫描图片，未检测到可选中文字层（需要 OCR）'
      : bodyWithoutHeading.length === 0
        ? '未从 PDF 内容流中提取到可读文本'
        : undefined,
  };
}

export async function extractMarkdownFromPdfBytes(
  pdfBytes: Uint8Array,
  options?: { title?: string; maxPages?: number },
): Promise<string> {
  const res = await extractPdfWithDiagnostics(pdfBytes, options);
  return res.markdown;
}
