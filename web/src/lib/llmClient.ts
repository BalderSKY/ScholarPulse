import type { ByokSettings } from '../types/paper';
import {
  isNativeLocalLlmProxyAvailable,
  requestLocalLlmViaBridge,
} from './nativeBridge';

export const DEFAULT_MAGPIE_BASE_URL = 'http://127.0.0.1:3425/v1';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GatewayModelInfo {
  id: string;
  displayName: string;
  label: string;
  ownedBy: string;
  providerGroup: string;
  isRoutingGroup: boolean;
  isFree: boolean;
  supportsReasoning: boolean;
  contextLength: number | null;
}

export interface GatewayModelGroup {
  group: string;
  isRoutingGroup: boolean;
  models: GatewayModelInfo[];
}

export interface LlmGatewayPreset {
  id: string;
  label: string;
  category: 'cloud' | 'local';
  baseUrl: string;
  defaultModel: string;
  recommendedModels: readonly string[];
  keyOptional: boolean;
  description: string;
  keyHint: string;
  consoleUrl?: string;
  badge?: string;
}

export const LLM_GATEWAY_PRESETS: readonly LlmGatewayPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    category: 'cloud',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    recommendedModels: ['deepseek-chat', 'deepseek-reasoner'],
    keyOptional: false,
    description: 'api.deepseek.com/v1',
    keyHint: 'sk-...',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    category: 'cloud',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    recommendedModels: [
      'deepseek-ai/DeepSeek-V3',
      'deepseek-ai/DeepSeek-R1',
      'Qwen/Qwen2.5-72B-Instruct',
    ],
    keyOptional: false,
    description: 'api.siliconflow.cn/v1',
    keyHint: 'sk-...',
  },
  {
    id: 'qwen',
    label: '通义千问',
    category: 'cloud',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    recommendedModels: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwq-plus'],
    keyOptional: false,
    description: 'dashscope.aliyuncs.com/compatible-mode/v1',
    keyHint: 'sk-...',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    category: 'cloud',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    recommendedModels: ['glm-4-flash', 'glm-4-plus', 'glm-z1-flash'],
    keyOptional: false,
    description: 'open.bigmodel.cn/api/paas/v4',
    keyHint: 'API Key',
  },
  {
    id: 'kimi',
    label: 'Kimi',
    category: 'cloud',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-32k',
    recommendedModels: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
    keyOptional: false,
    description: 'api.moonshot.cn/v1',
    keyHint: 'sk-...',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    category: 'cloud',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    recommendedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    keyOptional: false,
    description: 'generativelanguage.googleapis.com/v1beta/openai',
    keyHint: 'AIza...',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    category: 'cloud',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    recommendedModels: ['gpt-4o-mini', 'gpt-4o', 'o4-mini'],
    keyOptional: false,
    description: 'api.openai.com/v1',
    keyHint: 'sk-...',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    category: 'cloud',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'deepseek/deepseek-chat-v3-0324:free',
    recommendedModels: [
      'deepseek/deepseek-chat-v3-0324:free',
      'openai/gpt-4o-mini',
      'anthropic/claude-3.5-sonnet',
    ],
    keyOptional: false,
    description: 'openrouter.ai/api/v1',
    keyHint: 'sk-or-v1-...',
  },
  {
    id: 'ollama',
    label: 'Ollama',
    category: 'local',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    recommendedModels: ['qwen2.5:7b', 'deepseek-r1:8b', 'llama3.1:8b'],
    keyOptional: true,
    description: '127.0.0.1:11434/v1',
    keyHint: '可留空',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    category: 'local',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'local-model',
    recommendedModels: ['local-model'],
    keyOptional: true,
    description: '127.0.0.1:1234/v1',
    keyHint: '可留空',
  },
  {
    id: 'magpie',
    label: 'Magpie',
    category: 'local',
    baseUrl: DEFAULT_MAGPIE_BASE_URL,
    defaultModel: 'auto/deepseek-v4.1-flash',
    recommendedModels: ['auto/deepseek-v4.1-flash', 'auto/glm-5.3-flash'],
    keyOptional: true,
    description: '127.0.0.1:3425/v1',
    keyHint: '可留空',
  },
];

export function findMatchingGatewayPreset(
  apiBaseUrl: string | null | undefined,
): LlmGatewayPreset | null {
  const clean = (apiBaseUrl ?? '').trim().replace(/\/+$/, '').toLowerCase();
  if (!clean) return null;
  return (
    LLM_GATEWAY_PRESETS.find((p) => p.baseUrl.replace(/\/+$/, '').toLowerCase() === clean) ?? null
  );
}

const noJsonModeEndpoints = new Set<string>();
const gatewayModelsCache = new Map<string, GatewayModelInfo[]>();

export function getCachedAvailableModels(apiBaseUrl: string): GatewayModelInfo[] {
  return gatewayModelsCache.get(normalizeModelsEndpoint(apiBaseUrl)) ?? [];
}

export function formatContextLength(tokens: number | null): string {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return '';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K`;
  }
  return String(tokens);
}

export function groupGatewayModels(models: GatewayModelInfo[]): GatewayModelGroup[] {
  const byGroup = new Map<string, GatewayModelGroup>();
  for (const model of models) {
    const existing = byGroup.get(model.providerGroup);
    if (existing) {
      existing.models.push(model);
    } else {
      byGroup.set(model.providerGroup, {
        group: model.providerGroup,
        isRoutingGroup: model.isRoutingGroup,
        models: [model],
      });
    }
  }
  return Array.from(byGroup.values()).sort(
    (a, b) => Number(b.isRoutingGroup) - Number(a.isRoutingGroup),
  );
}

function isPrivateLanIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = nums;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function isLocalLlmGatewayUrl(apiBaseUrl: string | null | undefined): boolean {
  const trimmed = typeof apiBaseUrl === 'string' ? apiBaseUrl.trim() : '';
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    const isLocalHost = host === '127.0.0.1' || host === 'localhost' || isPrivateLanIpv4(host);
    if (!isLocalHost) return false;
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
    return Number.isInteger(port) && port >= 1024 && port <= 65535;
  } catch {
    return false;
  }
}

export function isPublicHttpsLlmEndpoint(url: string | null | undefined): boolean {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || !host.includes('.') || host === 'localhost') return false;
    // Reject raw IPv4/IPv6 literals and private local suffixes (matches MainActivity.isPublicHttpsFeedUrl)
    if (host.startsWith('[') || host.includes(':')) return false;
    const labels = host.split('.');
    const tld = labels[labels.length - 1] ?? '';
    if (!/^[a-z]{2,}$/.test(tld) && !/^xn--[a-z0-9-]+$/.test(tld)) return false;
    if (
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.lan') ||
      host.endsWith('.home.arpa')
    ) {
      return false;
    }
    const path = parsed.pathname || '';
    if (path.includes('..')) return false;
    return path.endsWith('/models') || path.endsWith('/chat/completions');
  } catch {
    return false;
  }
}

function shouldUseNativeLlmBridge(endpoint: string, hasCustomFetch: boolean): boolean {
  if (hasCustomFetch || !isNativeLocalLlmProxyAvailable()) return false;
  return isLocalLlmGatewayUrl(endpoint) || isPublicHttpsLlmEndpoint(endpoint);
}

export function hasLlmConfigured(
  config: Partial<Pick<ByokSettings, 'apiBaseUrl' | 'apiKey'>> | null | undefined,
): boolean {
  if (!config) return false;
  const hasKey = typeof config.apiKey === 'string' && config.apiKey.trim().length > 0;
  return hasKey || isLocalLlmGatewayUrl(config.apiBaseUrl);
}

function buildAuthHeader(apiKey: string): string {
  const clean = apiKey.trim();
  return clean ? `Bearer ${clean}` : '';
}

function normalizeGatewayBase(apiBaseUrl: string): string {
  const trimmed = apiBaseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return 'https://api.openai.com/v1';
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed.slice(0, -'/chat/completions'.length);
  }
  try {
    const parsed = new URL(trimmed);
    if (!parsed.pathname || parsed.pathname === '/') {
      return `${trimmed}/v1`;
    }
  } catch {
    // keep raw trimmed string
  }
  return trimmed;
}

export function normalizeChatEndpoint(apiBaseUrl: string): string {
  const trimmed = apiBaseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return 'https://api.openai.com/v1/chat/completions';
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return `${normalizeGatewayBase(trimmed)}/chat/completions`;
}

export function normalizeModelsEndpoint(apiBaseUrl: string): string {
  return `${normalizeGatewayBase(apiBaseUrl)}/models`;
}

export function pickPreferredMagpieModel(models: GatewayModelInfo[]): string {
  const preferredOrder = [
    'auto/deepseek-v4.1-flash',
    'auto/glm-5.3-flash',
    'auto/glm-5.4',
    'auto/gpt-6.3-astra',
  ];
  for (const id of preferredOrder) {
    if (models.some((m) => m.id === id)) return id;
  }
  const firstGroup = models.find((m) => m.isRoutingGroup);
  if (firstGroup) return firstGroup.id;
  return models[0]?.id ?? 'auto/deepseek-v4.1-flash';
}

export async function fetchAvailableModels(
  config: Pick<ByokSettings, 'apiBaseUrl' | 'apiKey'>,
  opts?: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<GatewayModelInfo[]> {
  const url = normalizeModelsEndpoint(config.apiBaseUrl);
  const authHeader = buildAuthHeader(config.apiKey);
  const timeoutMs = opts?.timeoutMs ?? 8000;

  let rawText = '';
  if (shouldUseNativeLlmBridge(url, Boolean(opts?.fetchImpl))) {
    const res = await requestLocalLlmViaBridge({
      method: 'GET',
      url,
      authHeader,
      signal: opts?.signal,
      timeoutMs,
    });
    if (!res.ok) {
      throw new Error(classifyLlmError(res.status, res.body, res.statusText));
    }
    rawText = res.body;
  } else {
    const fetchImpl = opts?.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    opts?.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (authHeader) headers.Authorization = authHeader;
      const res = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(classifyLlmError(res.status, errText, res.statusText));
      }
      rawText = await res.text();
    } finally {
      clearTimeout(timer);
      opts?.signal?.removeEventListener('abort', onAbort);
    }
  }

  const parsed = JSON.parse(rawText) as {
    data?: Array<{
      id?: string;
      name?: string;
      display_name?: string;
      magpie_label?: string;
      owned_by?: string;
      free?: boolean;
      pricing?: { prompt?: string | number; completion?: string | number };
      reasoning?: boolean;
      context_length?: number;
      context_window?: number;
      modalities?: { output?: string[] };
    }>;
  };
  const list = Array.isArray(parsed.data) ? parsed.data : [];
  const models: GatewayModelInfo[] = [];
  for (const item of list) {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) continue;
    // Skip image-only / non-text generation endpoints (e.g. seedream, tts, whisper, embedding)
    const outputs = item.modalities?.output;
    if (Array.isArray(outputs) && outputs.length > 0 && !outputs.includes('text')) {
      continue;
    }
    if (/(?:^|\/)(?:text-embedding|whisper|tts-|dall-e|bge-|rerank)/i.test(id)) {
      continue;
    }
    const displayName =
      typeof item.display_name === 'string' && item.display_name.trim()
        ? item.display_name.trim()
        : typeof item.name === 'string' && item.name.trim()
          ? item.name.trim()
          : id;
    const label =
      typeof item.magpie_label === 'string' && item.magpie_label.trim()
        ? item.magpie_label.trim()
        : displayName;
    const ownedBy = typeof item.owned_by === 'string' ? item.owned_by.trim() : '';
    const isRoutingGroup =
      id.startsWith('auto/') ||
      id.startsWith('group/') ||
      label.toLowerCase().includes('routing group');
    const labelParts = label.split(' · ').map((s) => s.trim()).filter(Boolean);
    const rawGroup = labelParts.length > 1 ? labelParts[labelParts.length - 1] : '';
    const providerGroup = isRoutingGroup
      ? '路由组'
      : rawGroup && rawGroup.toLowerCase() !== 'routing group'
        ? rawGroup
        : ownedBy || (id.includes('/') ? id.split('/')[0] : '默认接口');
    const rawCtx = Number(item.context_length ?? item.context_window ?? 0);
    const contextLength = Number.isFinite(rawCtx) && rawCtx > 0 ? rawCtx : null;
    const isFreeByPricing =
      item.pricing?.prompt !== undefined &&
      Number(item.pricing.prompt) === 0 &&
      (item.pricing?.completion === undefined || Number(item.pricing.completion) === 0);
    const isFree = item.free === true || /:free$/i.test(id) || isFreeByPricing;
    const supportsReasoning =
      item.reasoning === true ||
      /(?:reasoner|deepseek-r1|qwq|thinking|\bo[134](?:-|$))/i.test(id);
    models.push({
      id,
      displayName,
      label,
      ownedBy,
      providerGroup,
      isRoutingGroup,
      isFree,
      supportsReasoning,
      contextLength,
    });
  }

  models.sort((a, b) => Number(b.isRoutingGroup) - Number(a.isRoutingGroup));
  gatewayModelsCache.set(url, models);
  return models;
}

/**
 * Strip <think>...</think> reasoning blocks, markdown code fences, and extract
 * the outermost balanced JSON object/array from an LLM response string.
 */
export function extractJsonFromLlmText(raw: string): string {
  let cleaned = raw.trim();
  // Remove reasoning blocks emitted by DeepSeek-R1 / QwQ / reasoning models
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Strip truncated/unclosed <think> tail if output hit max_tokens mid-reasoning
  if (/<think>/i.test(cleaned)) {
    cleaned = cleaned.replace(/<think>[\s\S]*$/i, '').trim();
  }

  // Unwrap fenced code block if present
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  // Fast path: already valid JSON
  if (
    (cleaned.startsWith('{') && cleaned.endsWith('}')) ||
    (cleaned.startsWith('[') && cleaned.endsWith(']'))
  ) {
    return cleaned;
  }

  // String/escape-aware balanced-brace scanner (avoids greedy prose brace spans)
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        return cleaned.slice(start, i + 1);
      }
    }
  }
  return cleaned;
}

export class LlmJsonParseError extends Error {
  readonly rawText: string;
  readonly extractedText: string;

  constructor(message: string, rawText: string, extractedText: string) {
    super(message);
    this.name = 'LlmJsonParseError';
    this.rawText = rawText;
    this.extractedText = extractedText;
  }
}

const LATEX_CONTROL_ESCAPE_RE =
  /^(?:b(?:eta\b|egin\{|ar\{|f\b|oldsymbol|inom|ig[lr]?\b|ot\b|ullet\b|ackslash\b|oxed\{)|f(?:rac\{|orall\b|lat\b)|t(?:ext\{|imes\b|heta\b|au\b|ilde\{|riangle\b)|r(?:ight(?:\b|[()[\]{}|\\.])|ho\b|angle\b)|n(?:abla\b|eq\b|exists\b))/;

/**
 * Repairs common LLM JSON quirks without mutating valid JSON:
 * - Escapes raw newlines/tabs/control chars inside string literals
 * - Escapes invalid backslash sequences inside strings (e.g. LaTeX \alpha, \sum, \left, \underline)
 * - Escapes LaTeX commands whose prefix collides with JSON control escapes (\beta, \frac, \text, \right, \nabla)
 * - Strips trailing commas before } or ]
 */
export function repairLlmJsonText(input: string): string {
  const out: string[] = [];
  let inString = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (ch === '\\') {
        const next = input[i + 1];
        if (next === undefined) {
          out.push('\\\\');
          continue;
        }
        if (next === 'u') {
          const hex = input.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out.push('\\u', hex);
            i += 5;
          } else {
            // LaTeX commands like \underline or \uparrow
            out.push('\\\\u');
            i += 1;
          }
          continue;
        }
        if ('bftrn'.includes(next) && LATEX_CONTROL_ESCAPE_RE.test(input.slice(i + 1, i + 16))) {
          // Preserve LaTeX commands (\beta, \frac, \text, \right, \nabla) instead of ASCII control chars
          out.push('\\\\', next);
          i += 1;
          continue;
        }
        if ('"\\/bfnrt'.includes(next)) {
          out.push('\\', next);
          i += 1;
          continue;
        }
        // Invalid JSON escape (e.g. \alpha, \sum, \cdot, \{, \_) -> double-escape backslash
        out.push('\\\\', next);
        i += 1;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out.push(ch);
        continue;
      }
      if (ch === '\n') {
        out.push('\\n');
        continue;
      }
      if (ch === '\r') {
        out.push('\\r');
        continue;
      }
      if (ch === '\t') {
        out.push('\\t');
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) {
        out.push(' ');
        continue;
      }
      out.push(ch);
      continue;
    }

    if (ch === '"') {
      inString = true;
      out.push(ch);
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) j += 1;
      if (input[j] === '}' || input[j] === ']') {
        continue;
      }
    }

    out.push(ch);
  }

  return out.join('');
}

export function parseLlmJson<T>(raw: string): T {
  const extracted = extractJsonFromLlmText(raw);
  // Pre-repair unambiguous LaTeX commands (\beta, \frac{, \begin{, etc.) before JSON.parse turns them into control chars
  const hasUnescapedLatexCtrl = /\\(?:beta\b|begin\{|frac\{|text\{|times\b|theta\b|right(?:\b|[()[\]{}|\\.])|rho\b|nabla\b|neq\b)/.test(
    extracted,
  );
  if (hasUnescapedLatexCtrl) {
    try {
      return JSON.parse(repairLlmJsonText(extracted)) as T;
    } catch {
      // fall through to standard parse + repair error path
    }
  }
  try {
    return JSON.parse(extracted) as T;
  } catch (firstErr) {
    try {
      const repaired = repairLlmJsonText(extracted);
      return JSON.parse(repaired) as T;
    } catch {
      throw new LlmJsonParseError(
        `模型返回非合法 JSON（${firstErr instanceof Error ? firstErr.message : '解析失败'}）: ${extracted.slice(0, 120)}`,
        raw,
        extracted,
      );
    }
  }
}

interface RawChatCompletionEnvelope {
  error?: { message?: string } | string;
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
      reasoning_content?: string;
      tool_calls?: Array<{
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}

function extractCompletionContentFromBody(bodyText: string): string {
  let json: RawChatCompletionEnvelope;
  try {
    json = JSON.parse(bodyText) as RawChatCompletionEnvelope;
  } catch {
    throw new Error(`模型网关返回非 JSON 响应：${bodyText.trim().slice(0, 140) || '(空响应)'}`);
  }

  if (json.error && (!json.choices || json.choices.length === 0)) {
    const errMsg = typeof json.error === 'string' ? json.error : json.error.message || '未知网关错误';
    throw new Error(`模型接口返回错误：${errMsg.slice(0, 200)}`);
  }

  const msg = json.choices?.[0]?.message;
  let content = '';
  if (typeof msg?.content === 'string') {
    content = msg.content;
  } else if (Array.isArray(msg?.content)) {
    content = msg.content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }

  if (content.trim()) return content;

  // Fallback for gateways/models that emit OpenAI native tool_calls with empty content
  const firstCall = msg?.tool_calls?.[0]?.function;
  if (firstCall?.name) {
    let parsedArgs: Record<string, unknown> = {};
    if (typeof firstCall.arguments === 'string' && firstCall.arguments.trim()) {
      try {
        const candidate = parseLlmJson<unknown>(firstCall.arguments);
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          parsedArgs = candidate as Record<string, unknown>;
        }
      } catch {
        parsedArgs = {};
      }
    }
    return JSON.stringify({
      thought: `调用工具 ${firstCall.name}`,
      action: firstCall.name,
      args: parsedArgs,
    });
  }

  // Last-resort fallback if a reasoning model put a JSON object inside reasoning_content
  const reasoning = typeof msg?.reasoning_content === 'string' ? msg.reasoning_content.trim() : '';
  if (reasoning.includes('{') && reasoning.includes('}')) {
    return reasoning;
  }

  return '';
}

function shouldFallbackDisableJsonMode(status: number, errText: string): boolean {
  if (/invalid.*api.?key|incorrect api key|unauthorized|insufficient_quota|balance/i.test(errText)) {
    return false;
  }
  if (/model.*not.*found|does not exist/i.test(errText) && !/response_format|json_object/i.test(errText)) {
    return false;
  }
  if (status === 400 || status === 422) return true;
  if (status >= 500 && /response_format|json_object|json_schema|format|unsupported/i.test(errText)) {
    return true;
  }
  return false;
}

export function classifyLlmError(status: number, bodyText: string, statusText: string): string {
  const snippet = bodyText.slice(0, 180) || statusText;
  if (status === 401 || status === 403) {
    return `API Key 无效、已过期或无权访问 (${status})：${snippet}`;
  }
  if (status === 402) {
    return `账户余额不足 (402)，请前往服务商控制台充值或切换免费模型：${snippet}`;
  }
  if (status === 404) {
    return `接口地址或模型名称不存在 (404)，请核对 Base URL 与 Model Name：${snippet}`;
  }
  if (status === 429) {
    return `模型接口触发限流或免费额度暂满 (429)，请稍后重试：${snippet}`;
  }
  if (status >= 500) {
    return `模型服务暂时不可用 (${status}): ${snippet}`;
  }
  return `API 请求失败 (${status}): ${snippet}`;
}

export async function completeJsonWithFallback<T>(params: {
  config: ByokSettings;
  messages: LlmMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<T> {
  const {
    config,
    messages,
    temperature = 0.2,
    maxTokens,
    signal,
    fetchImpl = fetch,
  } = params;

  if (!hasLlmConfigured(config)) {
    throw new Error('请先在设置页配置 BYOK API Key 或接入本地 Magpie 网关');
  }

  const endpoint = normalizeChatEndpoint(config.apiBaseUrl);
  const model = config.model.trim() || 'gpt-4o-mini';
  const compatKey = `${endpoint}::${model}`;
  const authHeader = buildAuthHeader(config.apiKey);
  const useNativeLocalBridge = shouldUseNativeLlmBridge(endpoint, Boolean(params.fetchImpl));

  const execute = async (useJsonMode: boolean) => {
    const body: Record<string, unknown> = {
      model,
      temperature,
      messages,
    };
    if (typeof maxTokens === 'number') {
      body.max_tokens = maxTokens;
    }
    if (useJsonMode) {
      body.response_format = { type: 'json_object' };
    }
    const bodyStr = JSON.stringify(body);

    if (useNativeLocalBridge) {
      const bridgeRes = await requestLocalLlmViaBridge({
        method: 'POST',
        url: endpoint,
        authHeader,
        body: bodyStr,
        signal,
        timeoutMs: 90000,
      });
      if (!bridgeRes.ok) {
        return {
          ok: false as const,
          status: bridgeRes.status,
          errText: bridgeRes.body,
          statusText: bridgeRes.statusText,
        };
      }
      const content = extractCompletionContentFromBody(bridgeRes.body);
      return { ok: true as const, content };
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (authHeader) headers.Authorization = authHeader;

    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: bodyStr,
      signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false as const, status: res.status, errText, statusText: res.statusText };
    }

    const rawBody = await res.text();
    const content = extractCompletionContentFromBody(rawBody);
    return { ok: true as const, content };
  };

  const tryJsonMode = !noJsonModeEndpoints.has(compatKey);
  let result = await execute(tryJsonMode);

  if (
    tryJsonMode &&
    ((!result.ok && shouldFallbackDisableJsonMode(result.status, result.errText)) ||
      (result.ok && !result.content.trim()))
  ) {
    noJsonModeEndpoints.add(compatKey);
    result = await execute(false);
  }

  if (!result.ok) {
    throw new Error(classifyLlmError(result.status, result.errText, result.statusText));
  }

  if (!result.content.trim()) {
    throw new Error('模型返回空内容');
  }
  return parseLlmJson<T>(result.content);
}

export async function streamChatCompletion(params: {
  config: ByokSettings;
  messages: LlmMessage[];
  temperature?: number;
  signal?: AbortSignal;
  onToken: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<{ content: string; reasoning: string }> {
  const {
    config,
    messages,
    temperature = 0.4,
    signal,
    onToken,
    onReasoning,
    fetchImpl = fetch,
  } = params;

  const endpoint = normalizeChatEndpoint(config.apiBaseUrl);
  const authHeader = buildAuthHeader(config.apiKey);
  const payloadStr = JSON.stringify({
    model: config.model.trim() || 'gpt-4o-mini',
    temperature,
    stream: true,
    messages,
  });

  let accumulated = '';
  let accumulatedReasoning = '';

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') return;
    try {
      const parsed = JSON.parse(dataStr) as {
        choices?: Array<{
          delta?: { content?: string; reasoning_content?: string };
          message?: { content?: string; reasoning_content?: string };
        }>;
      };
      const choice = parsed.choices?.[0];
      const reasoningDelta =
        choice?.delta?.reasoning_content ?? choice?.message?.reasoning_content ?? '';
      if (reasoningDelta) {
        accumulatedReasoning += reasoningDelta;
        onReasoning?.(reasoningDelta);
      }
      const delta = choice?.delta?.content ?? choice?.message?.content ?? '';
      if (delta) {
        accumulated += delta;
        onToken(delta);
      }
    } catch {
      // ignore partial or keepalive chunks
    }
  };

  if (shouldUseNativeLlmBridge(endpoint, Boolean(params.fetchImpl))) {
    let sseBuffer = '';
    const bridgeRes = await requestLocalLlmViaBridge({
      method: 'POST',
      url: endpoint,
      authHeader,
      body: payloadStr,
      signal,
      timeoutMs: 120000,
      onChunk(chunk) {
        sseBuffer += chunk;
        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          processLine(rawLine);
        }
      },
    });
    if (!bridgeRes.ok) {
      throw new Error(classifyLlmError(bridgeRes.status, bridgeRes.body, bridgeRes.statusText));
    }
    if (sseBuffer.trim()) {
      for (const rawLine of sseBuffer.split(/\r?\n/)) {
        processLine(rawLine);
      }
    }
    if (!accumulated && !accumulatedReasoning && bridgeRes.body.trim().startsWith('{')) {
      try {
        const json = JSON.parse(bridgeRes.body) as {
          choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
        };
        const full = json.choices?.[0]?.message?.content ?? '';
        const reasoning = json.choices?.[0]?.message?.reasoning_content ?? '';
        if (reasoning) {
          accumulatedReasoning = reasoning;
          onReasoning?.(reasoning);
        }
        if (full) {
          accumulated = full;
          onToken(full);
        }
      } catch {
        // ignore malformed fallback JSON
      }
    }
    return { content: accumulated, reasoning: accumulatedReasoning };
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authHeader) headers.Authorization = authHeader;

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    body: payloadStr,
    signal,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(classifyLlmError(response.status, errText, response.statusText));
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!response.body || contentType.includes('application/json')) {
    const json = (await response.json()) as {
      choices?: Array<{
        message?: { content?: string; reasoning_content?: string };
      }>;
    };
    const full = json.choices?.[0]?.message?.content ?? '';
    const reasoning = json.choices?.[0]?.message?.reasoning_content ?? '';
    if (reasoning && onReasoning) onReasoning(reasoning);
    if (full) onToken(full);
    return { content: full, reasoning };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        processLine(rawLine);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const rawLine of buffer.split(/\r?\n/)) {
        processLine(rawLine);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  return { content: accumulated, reasoning: accumulatedReasoning };
}

export async function testByokConnection(
  config: ByokSettings,
  opts?: { fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
}> {
  if (!hasLlmConfigured(config)) {
    return { ok: false, latencyMs: 0, message: '请先填写 API Key 或接入本机/局域网网关' };
  }
  const timeoutMs = opts?.timeoutMs ?? 25_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();

  try {
    const endpoint = normalizeChatEndpoint(config.apiBaseUrl);
    const authHeader = buildAuthHeader(config.apiKey);
    // WHY: Use stream=true and return on the first 2xx SSE frame so reasoning models (which think
    // for 10-30s before finishing a non-streaming JSON body) verify gateway/auth/routing in <2s.
    const bodyStr = JSON.stringify({
      model: config.model.trim() || 'gpt-4o-mini',
      max_tokens: 16,
      stream: true,
      messages: [{ role: 'user', content: 'Say OK.' }],
    });

    if (shouldUseNativeLlmBridge(endpoint, Boolean(opts?.fetchImpl))) {
      const bridgeRes = await requestLocalLlmViaBridge({
        method: 'POST',
        url: endpoint,
        authHeader,
        body: bodyStr,
        signal: controller.signal,
        timeoutMs,
        stopOnFirst2xxChunk: true,
      });
      const latencyMs = Math.round(performance.now() - start);
      if (!bridgeRes.ok) {
        return {
          ok: false,
          latencyMs,
          message: classifyLlmError(bridgeRes.status, bridgeRes.body, bridgeRes.statusText),
        };
      }
      const served = bridgeRes.magpieModel || config.model.trim();
      return {
        ok: true,
        latencyMs,
        message: served ? `连接成功 (${latencyMs}ms · ${served})` : `连接成功 (${latencyMs}ms)`,
      };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
    };
    if (authHeader) headers.Authorization = authHeader;

    const impl = opts?.fetchImpl ?? fetch;
    const res = await impl(endpoint, {
      method: 'POST',
      headers,
      body: bodyStr,
      signal: controller.signal,
    });
    if (!res.ok) {
      const latencyMs = Math.round(performance.now() - start);
      const errText = await res.text().catch(() => '');
      return {
        ok: false,
        latencyMs,
        message: classifyLlmError(res.status, errText, res.statusText),
      };
    }

    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    if (res.body && ct.includes('text/event-stream')) {
      const reader = res.body.getReader();
      try {
        await reader.read();
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      controller.abort();
    } else {
      await res.text().catch(() => '');
    }

    const latencyMs = Math.round(performance.now() - start);
    const magpieModel = res.headers.get('x-magpie-model') ?? '';
    const served = magpieModel || config.model.trim();
    return {
      ok: true,
      latencyMs,
      message: served ? `连接成功 (${latencyMs}ms · ${served})` : `连接成功 (${latencyMs}ms)`,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    const msg =
      err instanceof Error
        ? err.name === 'AbortError'
          ? `请求超时 (${Math.round(timeoutMs / 1000)}s)`
          : err.message
        : '未知网络错误';
    const localHint =
      isLocalLlmGatewayUrl(config.apiBaseUrl) && /connect|refused|failed to fetch/i.test(msg)
        ? '（若通过 USB 连电脑 Magpie，请重新执行 adb reverse tcp:3425 tcp:3425；或改填电脑局域网 IP，如 http://192.168.x.x:3425/v1）'
        : '';
    return { ok: false, latencyMs, message: `连接失败: ${msg}${localHint}` };
  } finally {
    clearTimeout(timer);
  }
}
