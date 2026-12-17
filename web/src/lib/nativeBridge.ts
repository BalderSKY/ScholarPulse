/**
 * Optional Android WebView native bridge (injected by android-shell/MainActivity.java).
 * Falls back transparently when running inside a regular browser or PWA.
 */

export interface PaperPulseNativeBridge {
  saveFile?: (filename: string, mime: string, content: string) => string;
  isProxyAvailable?: () => boolean;
  isLocalLlmProxyAvailable?: () => boolean;
  startLocalLlmRequest?: (
    reqId: string,
    method: string,
    targetUrl: string,
    authHeader: string,
    body: string,
  ) => void;
  cancelLocalLlmRequest?: (reqId: string) => void;
  proxyPost?: (targetUrl: string, contentType: string, authHeader: string, body: string) => string;
  /** SSRF-hardened HTTPS push/webhook relay for user-configured personal channels (ntfy/Bark/Feishu/DingTalk/WeCom/Webhook) */
  proxyPushRequest?: (
    method: string,
    targetUrl: string,
    contentType: string,
    headersJson: string,
    body: string,
  ) => string;
  getNotificationPermissionStatus?: () => string;
  requestNotificationPermission?: () => void;
  showLocalNotification?: (title: string, body: string, routeHash: string) => string;
  scheduleDailyPush?: (
    enabled: boolean,
    hour: number,
    minute: number,
    secondHour: number,
    secondMinute: number,
    includeWeekends: boolean,
    title: string,
    body: string,
  ) => string;
}

declare global {
  interface Window {
    PaperPulseNative?: PaperPulseNativeBridge;
    __paperPulseLocalLlmEvent?: (reqId: string, type: string, payload: string) => void;
  }
}

const ALLOWED_ACADEMIC_HOSTS = new Set([
  'huggingface.co',
  'arxiv.org',
  'export.arxiv.org',
  'ar5iv.labs.arxiv.org',
  'api.semanticscholar.org',
  'translate.googleapis.com',
  'api.mymemory.translated.net',
]);

const ALLOWED_POST_PROXY_HOSTS = new Set([
  'api-free.deepl.com',
  'api.deepl.com',
  'translate.googleapis.com',
]);

export function isNativeShell(): boolean {
  return typeof window !== 'undefined' && Boolean(window.PaperPulseNative);
}

export function isNativeProxyAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.PaperPulseNative?.isProxyAvailable) {
    try {
      return Boolean(window.PaperPulseNative.isProxyAvailable());
    } catch {
      return false;
    }
  }
  return window.location?.hostname === 'hfpaperpulse.app';
}

export function isNativeLocalLlmProxyAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = window.PaperPulseNative;
  if (!bridge?.startLocalLlmRequest) return false;
  if (bridge.isLocalLlmProxyAvailable) {
    try {
      return Boolean(bridge.isLocalLlmProxyAvailable());
    } catch {
      return false;
    }
  }
  return true;
}

export interface LocalLlmBridgeResponse {
  ok: boolean;
  status: number;
  statusText: string;
  contentType: string;
  magpieModel: string;
  body: string;
}

interface ActiveLocalLlmHandler {
  onMeta: (meta: { status: number; statusText: string; contentType: string; magpieModel: string }) => void;
  onChunk: (chunk: string) => void;
  onDone: () => void;
  onError: (message: string) => void;
}

const activeLocalLlmHandlers = new Map<string, ActiveLocalLlmHandler>();
let localLlmSeq = 0;

function ensureLocalLlmEventReceiver(): void {
  if (typeof window === 'undefined') return;
  if (!window.__paperPulseLocalLlmEvent) {
    window.__paperPulseLocalLlmEvent = (reqId: string, type: string, payload: string) => {
      const handler = activeLocalLlmHandlers.get(reqId);
      if (!handler) return;
      if (type === 'meta') {
        try {
          const parsed = JSON.parse(payload) as {
            status?: number;
            statusText?: string;
            contentType?: string;
            magpieModel?: string;
          };
          handler.onMeta({
            status: parsed.status ?? 200,
            statusText: parsed.statusText ?? 'OK',
            contentType: parsed.contentType ?? 'application/json',
            magpieModel: parsed.magpieModel ?? '',
          });
        } catch {
          handler.onMeta({ status: 200, statusText: 'OK', contentType: 'application/json', magpieModel: '' });
        }
      } else if (type === 'chunk') {
        handler.onChunk(payload);
      } else if (type === 'done') {
        activeLocalLlmHandlers.delete(reqId);
        handler.onDone();
      } else if (type === 'error') {
        activeLocalLlmHandlers.delete(reqId);
        handler.onError(payload || '本地网关连接失败');
      }
    };
  }
}

/**
 * Streams or fetches an OpenAI-compatible local loopback gateway (e.g. Magpie on
 * http://127.0.0.1:3425/v1/...) through Android WebView's native loopback bridge,
 * avoiding CORS Origin rejection and HTTPS->HTTP mixed-content blocks without blocking JS.
 */
export function requestLocalLlmViaBridge(params: {
  method: 'GET' | 'POST';
  url: string;
  authHeader?: string;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onChunk?: (chunk: string) => void;
  /** Resolve immediately as soon as a 2xx response receives its first chunk (used by fast streaming connectivity probes) */
  stopOnFirst2xxChunk?: boolean;
}): Promise<LocalLlmBridgeResponse> {
  const {
    method,
    url,
    authHeader = '',
    body = '',
    signal,
    timeoutMs = 120000,
    onChunk,
    stopOnFirst2xxChunk = false,
  } = params;

  return new Promise<LocalLlmBridgeResponse>((resolve, reject) => {
    const bridge = typeof window !== 'undefined' ? window.PaperPulseNative : undefined;
    if (!bridge?.startLocalLlmRequest) {
      reject(new Error('当前环境不支持原生本地网关桥接'));
      return;
    }
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    ensureLocalLlmEventReceiver();
    localLlmSeq += 1;
    const reqId = `llm_${Date.now()}_${localLlmSeq}`;

    let status = 200;
    let statusText = 'OK';
    let contentType = 'application/json';
    let magpieModel = '';
    let collected = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      activeLocalLlmHandlers.delete(reqId);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        bridge.cancelLocalLlmRequest?.(reqId);
      } catch {
        // ignore cancel error
      }
      reject(new DOMException('Aborted', 'AbortError'));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        bridge.cancelLocalLlmRequest?.(reqId);
      } catch {
        // ignore cancel error
      }
      reject(new Error(`LLM 原生桥接请求超时 (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    activeLocalLlmHandlers.set(reqId, {
      onMeta(meta) {
        status = meta.status;
        statusText = meta.statusText;
        contentType = meta.contentType;
        magpieModel = meta.magpieModel;
      },
      onChunk(chunk) {
        collected += chunk;
        if (status >= 200 && status < 300) {
          onChunk?.(chunk);
          if (stopOnFirst2xxChunk && !settled) {
            settled = true;
            cleanup();
            try {
              bridge.cancelLocalLlmRequest?.(reqId);
            } catch {
              // ignore cancel error
            }
            resolve({
              ok: true,
              status,
              statusText,
              contentType,
              magpieModel,
              body: collected,
            });
          }
        }
      },
      onDone() {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({
          ok: status >= 200 && status < 300,
          status,
          statusText,
          contentType,
          magpieModel,
          body: collected,
        });
      },
      onError(message) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(message));
      },
    });

    try {
      bridge.startLocalLlmRequest(reqId, method, url, authHeader, body);
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error('调用原生本地网关桥接失败'));
      }
    }
  });
}

/**
 * Rewrites allowlisted academic/translator HTTPS URLs to the in-app Android WebView
 * /_proxy endpoint so live GET fetches bypass browser CORS.
 */
export function proxiedAcademicUrl(targetUrl: string): string {
  if (!isNativeProxyAvailable()) {
    return targetUrl;
  }
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === 'https:' && ALLOWED_ACADEMIC_HOSTS.has(parsed.hostname.toLowerCase())) {
      return `https://hfpaperpulse.app/_proxy?url=${encodeURIComponent(targetUrl)}`;
    }
  } catch {
    // invalid URL -> pass through untouched
  }
  return targetUrl;
}

/**
 * Rewrites arbitrary public HTTPS feed/API URLs to Android WebView's SSRF-hardened
 * & GZIP-aware `/_feed_proxy` endpoint when running inside the APK shell.
 */
export function proxiedFeedUrl(targetUrl: string): string {
  if (!isNativeProxyAvailable()) {
    return targetUrl;
  }
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === 'https:') {
      return `https://hfpaperpulse.app/_feed_proxy?url=${encodeURIComponent(targetUrl)}`;
    }
  } catch {
    // invalid URL -> pass through untouched
  }
  return targetUrl;
}

/**
 * Fetches binary bytes (TeX tar.gz archive or PDF) via the appropriate Android native proxy
 * (/_proxy for allowlisted academic hosts, /_feed_proxy for external OA PDFs) with a strict timeout.
 */
export async function fetchBinaryViaProxy(
  targetUrl: string,
  opts?: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<Uint8Array | null> {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const timeoutMs = opts?.timeoutMs ?? 22000;
  const academicUrl = proxiedAcademicUrl(targetUrl);
  const resolvedUrl = academicUrl !== targetUrl ? academicUrl : proxiedFeedUrl(targetUrl);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  opts?.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetchImpl(resolvedUrl, { signal: controller.signal });
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    return buf.byteLength > 0 ? new Uint8Array(buf) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Performs an HTTPS POST request, automatically routing through Android WebView's
 * allowlisted PaperPulseNative.proxyPost bridge when running in the APK to bypass CORS
 * (required for DeepL /v2/translate).
 */
export async function proxyPostText(params: {
  url: string;
  contentType: string;
  authHeader?: string;
  body: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number; body: string }> {
  const { url, contentType, authHeader = '', body, signal, fetchImpl = fetch } = params;

  if (typeof window !== 'undefined' && window.PaperPulseNative?.proxyPost) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' && ALLOWED_POST_PROXY_HOSTS.has(parsed.hostname.toLowerCase())) {
        if (signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        const raw = window.PaperPulseNative.proxyPost(url, contentType, authHeader, body);
        const parsedRes = JSON.parse(raw) as { status?: number; body?: string; error?: string };
        if (parsedRes.error) {
          throw new Error(parsedRes.error);
        }
        const status = parsedRes.status ?? 500;
        return { ok: status >= 200 && status < 300, status, body: parsedRes.body ?? '' };
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      throw err instanceof Error ? err : new Error('原生代理 POST 失败');
    }
  }

  const headers: Record<string, string> = { 'Content-Type': contentType };
  if (authHeader) {
    headers.Authorization = authHeader;
  }
  const res = await fetchImpl(url, {
    method: 'POST',
    headers,
    body,
    signal,
  });
  const text = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, body: text };
}

export function isNativeNotificationBridgeAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.PaperPulseNative?.showLocalNotification && window.PaperPulseNative?.scheduleDailyPush)
  );
}

export function getNativeNotificationPermission(): 'granted' | 'denied' | 'prompt' | 'unsupported' {
  if (typeof window === 'undefined') return 'unsupported';
  const bridge = window.PaperPulseNative;
  if (bridge?.getNotificationPermissionStatus) {
    try {
      const s = bridge.getNotificationPermissionStatus();
      if (s === 'granted' || s === 'denied' || s === 'prompt') return s;
    } catch {
      return 'unsupported';
    }
  }
  if ('Notification' in window) {
    const p = window.Notification.permission;
    if (p === 'granted') return 'granted';
    if (p === 'denied') return 'denied';
    return 'prompt';
  }
  return 'unsupported';
}

export async function requestPortableNotificationPermission(): Promise<'granted' | 'denied' | 'prompt' | 'unsupported'> {
  if (typeof window === 'undefined') return 'unsupported';
  const bridge = window.PaperPulseNative;
  if (bridge?.requestNotificationPermission) {
    try {
      bridge.requestNotificationPermission();
      return getNativeNotificationPermission();
    } catch {
      return 'denied';
    }
  }
  if ('Notification' in window) {
    try {
      const res = await window.Notification.requestPermission();
      return res === 'granted' ? 'granted' : res === 'denied' ? 'denied' : 'prompt';
    } catch {
      return 'denied';
    }
  }
  return 'unsupported';
}

export function showPortableLocalNotification(
  title: string,
  body: string,
  routeHash = '#/',
): { ok: boolean; via: 'android' | 'web' | 'none'; message: string } {
  if (typeof window === 'undefined') {
    return { ok: false, via: 'none', message: '非浏览器环境不支持本地系统通知' };
  }
  const bridge = window.PaperPulseNative;
  if (bridge?.showLocalNotification) {
    try {
      const raw = bridge.showLocalNotification(title, body, routeHash);
      const parsed = JSON.parse(raw) as { ok?: boolean; message?: string };
      return {
        ok: Boolean(parsed.ok),
        via: 'android',
        message: parsed.message || (parsed.ok ? '已发送至本机系统通知栏' : '系统通知权限未开启'),
      };
    } catch (err) {
      return {
        ok: false,
        via: 'android',
        message: err instanceof Error ? err.message : '原生通知调用失败',
      };
    }
  }
  if ('Notification' in window) {
    if (window.Notification.permission === 'granted') {
      try {
        const n = new window.Notification(title, {
          body,
          icon: './icons/icon-192.png',
        });
        n.onclick = () => {
          window.focus();
          if (routeHash.startsWith('#')) {
            window.location.hash = routeHash;
          }
        };
        return { ok: true, via: 'web', message: '已发送浏览器系统通知' };
      } catch (err) {
        return {
          ok: false,
          via: 'web',
          message: err instanceof Error ? err.message : '浏览器通知创建失败',
        };
      }
    }
    return { ok: false, via: 'web', message: '浏览器未授予通知权限，请点击「请求通知权限」' };
  }
  return { ok: false, via: 'none', message: '当前浏览器不支持系统通知 API' };
}

export function schedulePortableNativeDailyPush(params: {
  enabled: boolean;
  hour: number;
  minute: number;
  secondHour: number;
  secondMinute: number;
  includeWeekends: boolean;
  title: string;
  body: string;
}): { ok: boolean; via: 'android' | 'web'; nextTriggerMs?: number; message: string } {
  if (typeof window !== 'undefined' && window.PaperPulseNative?.scheduleDailyPush) {
    try {
      const raw = window.PaperPulseNative.scheduleDailyPush(
        params.enabled,
        params.hour,
        params.minute,
        params.secondHour,
        params.secondMinute,
        params.includeWeekends,
        params.title,
        params.body,
      );
      const parsed = JSON.parse(raw) as { ok?: boolean; nextTriggerMs?: number; message?: string };
      return {
        ok: Boolean(parsed.ok),
        via: 'android',
        nextTriggerMs: parsed.nextTriggerMs,
        message: parsed.message || (params.enabled ? '已注册 Android 每日定时提醒' : '已取消 Android 定时提醒'),
      };
    } catch (err) {
      return {
        ok: false,
        via: 'android',
        message: err instanceof Error ? err.message : '注册原生定时提醒失败',
      };
    }
  }
  return {
    ok: true,
    via: 'web',
    message: params.enabled
      ? '已保存每日推送计划（Web 浏览器将在打开应用时自动补推，安装 Android APK 可享后台定时系统通知）'
      : '已暂停每日推送计划',
  };
}

export async function proxyPushHttpRequest(params: {
  method: 'GET' | 'POST';
  url: string;
  contentType?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number; body: string }> {
  const {
    method,
    url,
    contentType = 'application/json; charset=utf-8',
    headers = {},
    body = '',
    signal,
    timeoutMs = 12_000,
    fetchImpl,
  } = params;

  if (!fetchImpl && typeof window !== 'undefined' && window.PaperPulseNative?.proxyPushRequest) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const raw = window.PaperPulseNative.proxyPushRequest(
      method,
      url,
      contentType,
      JSON.stringify(headers),
      body,
    );
    const parsed = JSON.parse(raw) as { status?: number; body?: string; error?: string };
    if (parsed.error) {
      throw new Error(parsed.error);
    }
    const status = parsed.status ?? 500;
    return { ok: status >= 200 && status < 300, status, body: parsed.body ?? '' };
  }

  const impl = fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const reqHeaders: Record<string, string> = { ...headers };
    if (method === 'POST' && contentType && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = contentType;
    }
    const res = await impl(url, {
      method,
      headers: reqHeaders,
      body: method === 'POST' ? body : undefined,
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, body: text };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export function saveTextFilePortable(
  filename: string,
  content: string,
  mime = 'text/markdown;charset=utf-8',
): { ok: boolean; via: 'native' | 'browser'; location?: string } {
  if (typeof window !== 'undefined' && window.PaperPulseNative?.saveFile) {
    try {
      const result = window.PaperPulseNative.saveFile(filename, mime, content);
      if (result && !result.startsWith('ERROR:')) {
        return { ok: true, via: 'native', location: result };
      }
    } catch {
      // fall back to browser blob download
    }
  }

  if (typeof document === 'undefined') {
    return { ok: false, via: 'browser' };
  }

  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { ok: true, via: 'browser' };
}
