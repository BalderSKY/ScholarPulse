import type { IndexPaperSummary } from '../types/paper';
import type { InterestTopicRecord } from './contracts';

/**
 * Pure Stork-style (文献鸟) Boolean Keyword Query Engine.
 * Supports:
 * - Free terms, exact quoted phrases ("pressure injury", “single cell”)
 * - Boolean operators: AND / &&, OR / ||, NOT / -term, parentheses (...)
 * - Inline field prefixes: au:"Yann LeCun", author:Hinton, journal:"NEJM", j:Lancet
 * - Dedicated subscription filters: topic.authors[] & topic.journals[]
 * - Compilation to Europe PMC, PubMed, arXiv, OpenAlex, and GitHub search queries
 * - Local deterministic matching & new-hit badge counting (zero network / zero DOM)
 */

export type QueryAstNode =
  | { type: 'term'; value: string; exact: boolean }
  | { type: 'field'; field: 'author' | 'journal'; value: string }
  | { type: 'not'; child: QueryAstNode }
  | { type: 'and'; children: QueryAstNode[] }
  | { type: 'or'; children: QueryAstNode[] };

interface QueryToken {
  kind: 'LPAREN' | 'RPAREN' | 'AND' | 'OR' | 'NOT' | 'TERM' | 'PHRASE' | 'FIELD';
  value: string;
  field?: 'author' | 'journal';
}

const JOURNAL_ALIASES: Record<string, string[]> = {
  nejm: ['nejm', 'n engl j med', 'new england journal of medicine'],
  lancet: ['lancet', 'the lancet'],
  jama: ['jama', 'j ama', 'journal of the american medical association'],
  bmj: ['bmj', 'british medical journal'],
  nature: ['nature'],
  science: ['science'],
  cell: ['cell'],
  'nature medicine': ['nature medicine', 'nat med'],
  'nature biotechnology': ['nature biotechnology', 'nat biotechnol', 'nat biotech'],
  'nature communications': ['nature communications', 'nat commun'],
  'nature genetics': ['nature genetics', 'nat genet'],
  'nature cancer': ['nature cancer', 'nat cancer'],
  'nature neuroscience': ['nature neuroscience', 'nat neurosci'],
  'nature metabolism': ['nature metabolism', 'nat metab'],
  'cancer cell': ['cancer cell'],
  immunity: ['immunity'],
  circulation: ['circulation'],
  'european heart journal': ['european heart journal', 'eur heart j', 'ehj'],
  'lancet oncology': ['lancet oncology', 'lancet oncol'],
  'lancet digital health': ['lancet digital health', 'lancet digit health'],
  'npj digital medicine': ['npj digital medicine', 'npj digit med'],
  jco: ['jco', 'j clin oncol', 'journal of clinical oncology'],
};

function expandJournalAliases(journal: string): string[] {
  const clean = journal.trim().toLowerCase();
  if (!clean) return [];
  for (const aliases of Object.values(JOURNAL_ALIASES)) {
    if (aliases.includes(clean)) return aliases;
  }
  return [clean];
}

export function normalizeQueryPunctuation(raw: string): string {
  return raw
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/，/g, ',')
    .replace(/：/g, ':')
    .trim();
}

export function tokenizeKeywordQuery(rawInput: string): QueryToken[] {
  const input = normalizeQueryPunctuation(rawInput);
  const tokens: QueryToken[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'LPAREN', value: '(' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'RPAREN', value: ')' });
      i += 1;
      continue;
    }
    if (ch === '&' && input[i + 1] === '&') {
      tokens.push({ kind: 'AND', value: 'AND' });
      i += 2;
      continue;
    }
    if (ch === '|' && input[i + 1] === '|') {
      tokens.push({ kind: 'OR', value: 'OR' });
      i += 2;
      continue;
    }
    // Leading minus negation (e.g. -pediatric or -"mouse model")
    if (ch === '-' && i + 1 < input.length && !/\s/.test(input[i + 1])) {
      tokens.push({ kind: 'NOT', value: 'NOT' });
      i += 1;
      continue;
    }
    if (ch === '"') {
      let end = i + 1;
      let buf = '';
      while (end < input.length && input[end] !== '"') {
        buf += input[end];
        end += 1;
      }
      const phrase = buf.trim();
      if (phrase) {
        tokens.push({ kind: 'PHRASE', value: phrase });
      }
      i = end < input.length ? end + 1 : end;
      continue;
    }

    // Read word or field:value token
    let end = i;
    while (end < input.length && !/[\s()&|]/.test(input[end])) {
      // If we hit a quote right after a field prefix like au:"Yann LeCun", consume through closing quote
      if (input[end] === '"') {
        end += 1;
        while (end < input.length && input[end] !== '"') end += 1;
        if (end < input.length) end += 1;
        break;
      }
      end += 1;
    }
    const word = input.slice(i, end).trim();
    i = end;
    if (!word) continue;

    const upper = word.toUpperCase();
    if (upper === 'AND') {
      tokens.push({ kind: 'AND', value: 'AND' });
      continue;
    }
    if (upper === 'OR') {
      tokens.push({ kind: 'OR', value: 'OR' });
      continue;
    }
    if (upper === 'NOT') {
      tokens.push({ kind: 'NOT', value: 'NOT' });
      continue;
    }

    const fieldMatch = word.match(/^(au|author|aff|journal|j|ta):(.+)$/i);
    if (fieldMatch) {
      const prefix = fieldMatch[1].toLowerCase();
      const rawVal = fieldMatch[2].replace(/^"|"$/g, '').trim();
      if (rawVal) {
        tokens.push({
          kind: 'FIELD',
          field: prefix === 'au' || prefix === 'author' || prefix === 'aff' ? 'author' : 'journal',
          value: rawVal,
        });
      }
      continue;
    }

    tokens.push({ kind: 'TERM', value: word });
  }

  return tokens;
}

export function parseKeywordQueryAst(rawInput: string): QueryAstNode | null {
  const tokens = tokenizeKeywordQuery(rawInput);
  if (tokens.length === 0) return null;
  let pos = 0;

  const peek = (): QueryToken | undefined => tokens[pos];
  const consume = (): QueryToken => tokens[pos++];

  const parseOr = (): QueryAstNode | null => {
    const left = parseAnd();
    if (!left) return null;
    const children: QueryAstNode[] = [left];
    while (peek()?.kind === 'OR') {
      consume();
      const right = parseAnd();
      if (right) children.push(right);
    }
    return children.length === 1 ? children[0] : { type: 'or', children };
  };

  const parseAnd = (): QueryAstNode | null => {
    const left = parseNot();
    if (!left) return null;
    const children: QueryAstNode[] = [left];
    while (pos < tokens.length) {
      const next = peek();
      if (!next || next.kind === 'OR' || next.kind === 'RPAREN') break;
      if (next.kind === 'AND') {
        consume();
      }
      const right = parseNot();
      if (right) children.push(right);
      else break;
    }
    return children.length === 1 ? children[0] : { type: 'and', children };
  };

  const parseNot = (): QueryAstNode | null => {
    if (peek()?.kind === 'NOT') {
      consume();
      const child = parseNot();
      return child ? { type: 'not', child } : null;
    }
    return parsePrimary();
  };

  const parsePrimary = (): QueryAstNode | null => {
    const tok = peek();
    if (!tok) return null;
    if (tok.kind === 'LPAREN') {
      consume();
      const inner = parseOr();
      if (peek()?.kind === 'RPAREN') consume();
      return inner;
    }
    if (tok.kind === 'PHRASE') {
      consume();
      return { type: 'term', value: tok.value, exact: true };
    }
    if (tok.kind === 'TERM') {
      consume();
      return { type: 'term', value: tok.value, exact: false };
    }
    if (tok.kind === 'FIELD' && tok.field) {
      consume();
      return { type: 'field', field: tok.field, value: tok.value };
    }
    // Skip stray operator token safely
    consume();
    return null;
  };

  return parseOr();
}

/**
 * Extracts clean positive terms from a boolean query (for legacy `keywords[]` compatibility
 * and compact display tags).
 */
export function extractPositiveTerms(rawInput: string): string[] {
  const ast = parseKeywordQueryAst(rawInput);
  if (!ast) return [];
  const terms: string[] = [];
  const seen = new Set<string>();
  const walk = (node: QueryAstNode) => {
    if (node.type === 'not') return;
    if (node.type === 'term' || node.type === 'field') {
      const clean = node.value.trim().toLowerCase();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        terms.push(clean);
      }
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(ast);
  return terms;
}

export interface MatchablePaperFields {
  title_en: string;
  title_zh?: string;
  one_liner_zh?: string;
  tags: string[];
  authors?: string[];
  journal?: string | null;
}

function evalAstOnPaper(node: QueryAstNode, hay: string, authorsHay: string, journalHay: string): boolean {
  switch (node.type) {
    case 'term':
      return hay.includes(node.value.toLowerCase());
    case 'field':
      if (node.field === 'author') {
        const needle = node.value.toLowerCase();
        return authorsHay.includes(needle) || hay.includes(needle);
      }
      return expandJournalAliases(node.value).some(
        (alias) => journalHay.includes(alias) || hay.includes(alias),
      );
    case 'not':
      return !evalAstOnPaper(node.child, hay, authorsHay, journalHay);
    case 'and':
      return node.children.every((c) => evalAstOnPaper(c, hay, authorsHay, journalHay));
    case 'or':
      return node.children.some((c) => evalAstOnPaper(c, hay, authorsHay, journalHay));
  }
}

/**
 * Deterministic local matcher supporting BOTH Stork-style boolean queries + author/journal
 * filters AND legacy keyword lists (100% backwards-compatible).
 */
export function matchesKeywordSubscription(
  item: MatchablePaperFields,
  topic: Pick<InterestTopicRecord, 'keywords' | 'query' | 'authors' | 'journals'>,
): boolean {
  const authorsHay = (item.authors ?? []).join(' ').toLowerCase();
  const journalHay = `${item.journal ?? ''} ${item.tags.join(' ')}`.toLowerCase();
  const hay = `${item.title_en} ${item.title_zh ?? ''} ${item.one_liner_zh ?? ''} ${item.tags.join(' ')} ${authorsHay} ${item.journal ?? ''}`.toLowerCase();

  // 1. Author filter (if explicitly configured on subscription)
  if (topic.authors && topic.authors.length > 0) {
    const authorMatched = topic.authors.some((au) => {
      const needle = au.trim().toLowerCase();
      return Boolean(needle) && (authorsHay.includes(needle) || hay.includes(needle));
    });
    if (!authorMatched) return false;
  }

  // 2. Journal / venue filter (if explicitly configured on subscription)
  if (topic.journals && topic.journals.length > 0) {
    const journalMatched = topic.journals.some((j) =>
      expandJournalAliases(j).some((alias) => journalHay.includes(alias)),
    );
    if (!journalMatched) return false;
  }

  // 3. Boolean query AST (preferred when present)
  const rawQuery = topic.query?.trim();
  if (rawQuery) {
    const ast = parseKeywordQueryAst(rawQuery);
    if (ast) {
      return evalAstOnPaper(ast, hay, authorsHay, journalHay);
    }
  }

  // 4. Fallback to legacy OR keyword list (or pure author/journal subscription if keywords empty)
  if (topic.keywords.length === 0) {
    return Boolean((topic.authors && topic.authors.length > 0) || (topic.journals && topic.journals.length > 0));
  }
  return topic.keywords.some((kw) => hay.includes(kw.toLowerCase()));
}

/**
 * Builds the effective AST combining `topic.query` (or legacy `topic.keywords` joined by OR)
 * with explicit `topic.authors` and `topic.journals`.
 */
function buildEffectiveAst(
  topic: Pick<InterestTopicRecord, 'keywords' | 'query' | 'authors' | 'journals'>,
): QueryAstNode | null {
  const parts: QueryAstNode[] = [];
  const rawQuery = topic.query?.trim();
  if (rawQuery) {
    const parsed = parseKeywordQueryAst(rawQuery);
    if (parsed) parts.push(parsed);
  } else if (topic.keywords.length > 0) {
    const kwNodes: QueryAstNode[] = topic.keywords
      .map((kw) => kw.trim())
      .filter(Boolean)
      .map((kw) => ({ type: 'term', value: kw, exact: kw.includes(' ') }));
    if (kwNodes.length === 1) parts.push(kwNodes[0]);
    else if (kwNodes.length > 1) parts.push({ type: 'or', children: kwNodes });
  }

  if (topic.authors && topic.authors.length > 0) {
    const auNodes: QueryAstNode[] = topic.authors
      .map((a) => a.trim())
      .filter(Boolean)
      .map((a) => ({ type: 'field', field: 'author', value: a }));
    if (auNodes.length === 1) parts.push(auNodes[0]);
    else if (auNodes.length > 1) parts.push({ type: 'or', children: auNodes });
  }

  if (topic.journals && topic.journals.length > 0) {
    const jNodes: QueryAstNode[] = topic.journals
      .map((j) => j.trim())
      .filter(Boolean)
      .map((j) => ({ type: 'field', field: 'journal', value: j }));
    if (jNodes.length === 1) parts.push(jNodes[0]);
    else if (jNodes.length > 1) parts.push({ type: 'or', children: jNodes });
  }

  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0] : { type: 'and', children: parts };
}

function quoteForApi(value: string): string {
  const clean = value.replace(/"/g, '').trim();
  return clean.includes(' ') ? `"${clean}"` : clean;
}

export function compileToEuropePmcQuery(
  topic: Pick<InterestTopicRecord, 'keywords' | 'query' | 'authors' | 'journals'>,
): string {
  const ast = buildEffectiveAst(topic);
  if (!ast) return '';
  const emit = (node: QueryAstNode): string => {
    switch (node.type) {
      case 'term':
        return quoteForApi(node.value);
      case 'field':
        return node.field === 'author'
          ? `AUTH:"${node.value.replace(/"/g, '')}"`
          : `JOURNAL:"${node.value.replace(/"/g, '')}"`;
      case 'not':
        return `NOT (${emit(node.child)})`;
      case 'and':
        return `(${node.children.map(emit).join(' AND ')})`;
      case 'or':
        return `(${node.children.map(emit).join(' OR ')})`;
    }
  };
  return emit(ast);
}

export function compileToPubMedQuery(
  topic: Pick<InterestTopicRecord, 'keywords' | 'query' | 'authors' | 'journals'>,
): string {
  const ast = buildEffectiveAst(topic);
  if (!ast) return '';
  const emit = (node: QueryAstNode): string => {
    switch (node.type) {
      case 'term':
        return `${quoteForApi(node.value)}[tiab]`;
      case 'field':
        return node.field === 'author'
          ? `"${node.value.replace(/"/g, '')}"[au]`
          : `"${node.value.replace(/"/g, '')}"[ta]`;
      case 'not':
        return `NOT (${emit(node.child)})`;
      case 'and':
        return `(${node.children.map(emit).join(' AND ')})`;
      case 'or':
        return `(${node.children.map(emit).join(' OR ')})`;
    }
  };
  return emit(ast);
}

export function compileToArxivQuery(
  topic: Pick<InterestTopicRecord, 'keywords' | 'query' | 'authors' | 'journals'>,
): string {
  const ast = buildEffectiveAst(topic);
  if (!ast) return '';
  const emit = (node: QueryAstNode): string => {
    switch (node.type) {
      case 'term':
        return `all:${quoteForApi(node.value)}`;
      case 'field':
        return node.field === 'author'
          ? `au:${quoteForApi(node.value)}`
          : `jr:${quoteForApi(node.value)}`;
      case 'not':
        return `ANDNOT ${emit(node.child)}`;
      case 'and': {
        const parts: string[] = [];
        for (const child of node.children) {
          if (child.type === 'not') {
            parts.push(`ANDNOT ${emit(child.child)}`);
          } else {
            parts.push(parts.length === 0 ? emit(child) : `AND ${emit(child)}`);
          }
        }
        return `(${parts.join(' ')})`;
      }
      case 'or':
        return `(${node.children.map(emit).join(' OR ')})`;
    }
  };
  return emit(ast);
}

export function compileToOpenAlexSearch(
  topic: Pick<InterestTopicRecord, 'keywords' | 'query' | 'authors' | 'journals'>,
): string {
  const positive = topic.query?.trim()
    ? extractPositiveTerms(topic.query)
    : topic.keywords.map((k) => k.trim()).filter(Boolean);
  const parts = [...positive];
  if (topic.authors?.length) parts.push(...topic.authors.slice(0, 2));
  if (topic.journals?.length) parts.push(...topic.journals.slice(0, 1));
  return parts.join(' ').trim();
}

export function compileToGitHubQuery(
  topic: Pick<InterestTopicRecord, 'keywords' | 'query' | 'authors' | 'journals'>,
): string {
  const positive = topic.query?.trim()
    ? extractPositiveTerms(topic.query)
    : topic.keywords.map((k) => k.trim()).filter(Boolean);
  const terms = positive.slice(0, 3).map((t) => (t.includes(' ') ? `"${t}"` : t));
  if (terms.length === 0) return '';
  return `${terms.join(' ')} stars:>=10`;
}

/**
 * Counts how many matched papers in `items` are "new" since the user last viewed this
 * keyword subscription (`lastSeenAt`), powering the Stork-style `+N 新` badge.
 */
export function countNewSubscriptionHits(
  items: readonly IndexPaperSummary[],
  topic: Pick<
    InterestTopicRecord,
    'keywords' | 'query' | 'authors' | 'journals' | 'lastSeenAt' | 'lastFetchedAt' | 'lastFetchedIds'
  >,
): number {
  const seenAt = topic.lastSeenAt ?? 0;
  // If user has never opened this subscription AND we just fetched papers for it, show fetched count
  if (topic.lastFetchedAt && topic.lastFetchedAt > seenAt && topic.lastFetchedIds?.length) {
    const idSet = new Set(topic.lastFetchedIds);
    let count = 0;
    for (const item of items) {
      if (idSet.has(item.id)) count += 1;
    }
    if (count > 0) return count;
  }
  if (!seenAt) return 0;

  let count = 0;
  for (const item of items) {
    if (!matchesKeywordSubscription(item, topic)) continue;
    const ts = item.published_at ? Date.parse(item.published_at) : Date.parse(`${item.date}T12:00:00Z`);
    if (Number.isFinite(ts) && ts > seenAt) {
      count += 1;
    }
  }
  return count;
}

/**
 * Computes a clean Impact / Citation sorting score combining citation count, journal authority,
 * and community signal (so "引用/影响优先" works meaningfully across both Medicine and AI/CS).
 */
export function computeImpactSortValue(item: IndexPaperSummary): number {
  const citations = item.metrics.citations ?? 0;
  const stars = item.metrics.github_stars ?? 0;
  const upvotes = item.metrics.upvotes ?? 0;
  const authority = item.score_breakdown?.authority ?? item.metrics.relevance_score;
  // Primary: real citations (log-scaled + exact tiebreak), Secondary: GitHub stars/upvotes + journal authority
  return citations * 1000 + stars * 10 + upvotes * 5 + authority;
}
