import type {
  DailyPushSettings,
  IndexPaperSummary,
  PushChannelKind,
} from '../types/paper';
import {
  proxyPushHttpRequest,
  schedulePortableNativeDailyPush,
  showPortableLocalNotification,
} from './nativeBridge';

export interface DailyBriefingItem {
  id: string;
  title: string;
  score: number;
  summary: string;
  sourceLabel: string;
}

export interface DailyBriefingPayload {
  event: 'daily_digest' | 'test_notification';
  date: string;
  title: string;
  body: string;
  routeHash: string;
  deepLink: string;
  items: DailyBriefingItem[];
}

export interface PushChannelResult {
  channel: PushChannelKind;
  label: string;
  ok: boolean;
  message: string;
}

export interface PushDispatchSummary {
  totalAttempted: number;
  succeeded: number;
  failed: number;
  results: PushChannelResult[];
}

export const PUSH_CHANNEL_LABELS: Record<PushChannelKind, string> = {
  local_device: '本机系统通知',
  ntfy: 'ntfy 推送',
  bark: 'Bark 推送',
  feishu: '飞书机器人',
  dingtalk: '钉钉机器人',
  wecom: '企业微信机器人',
  webhook: '自定义 Webhook',
};

const PRIVATE_HOST_RE =
  /^(?:localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|0\.0\.0\.0|\[::1\]|::1|.*\.local|.*\.internal)$/i;

export function validatePushHttpsUrl(
  rawUrl: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, error: 'URL 不能为空' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL 格式无效，请输入完整的 https:// 地址' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: '出于安全限制，仅允许 https:// 推送地址' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '请勿在 URL 中嵌入明文用户名/密码' };
  }
  if (!parsed.hostname || PRIVATE_HOST_RE.test(parsed.hostname)) {
    return { ok: false, error: '出于 SSRF 防护限制，不允许向内网或本机地址发送推送' };
  }
  return { ok: true, url: parsed.toString() };
}

export function parsePushTime(raw: string | null | undefined): { hour: number; minute: number } | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return { hour, minute };
}

function isWeekendDay(date: Date): boolean {
  const d = date.getDay();
  return d === 0 || d === 6;
}

/**
 * Computes the exact next local wall-clock timestamp (ms) when daily push should fire,
 * accounting for primary `time`, optional `secondTime`, and `includeWeekends`.
 */
export function computeNextPushTimestamp(
  settings: Pick<DailyPushSettings, 'enabled' | 'time' | 'secondTime' | 'includeWeekends'>,
  now: Date = new Date(),
): number | null {
  if (!settings.enabled) return null;
  const slots: Array<{ hour: number; minute: number }> = [];
  const primary = parsePushTime(settings.time) ?? { hour: 8, minute: 30 };
  slots.push(primary);
  const secondary = parsePushTime(settings.secondTime);
  if (secondary && (secondary.hour !== primary.hour || secondary.minute !== primary.minute)) {
    slots.push(secondary);
  }
  slots.sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));

  const nowMs = now.getTime();
  for (let dayOffset = 0; dayOffset <= 7; dayOffset += 1) {
    const candidateDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, 0, 0, 0, 0);
    if (!settings.includeWeekends && isWeekendDay(candidateDay)) {
      continue;
    }
    for (const slot of slots) {
      const ts = new Date(
        candidateDay.getFullYear(),
        candidateDay.getMonth(),
        candidateDay.getDate(),
        slot.hour,
        slot.minute,
        0,
        0,
      ).getTime();
      if (ts > nowMs + 1000) {
        return ts;
      }
    }
  }
  return null;
}

/**
 * Returns true if the user opened the app after today's scheduled push time
 * and today's briefing has not been pushed yet.
 */
export function isDueForInAppCatchupPush(
  settings: Pick<DailyPushSettings, 'enabled' | 'time' | 'includeWeekends' | 'lastPushedDay'>,
  todayIso: string,
  now: Date = new Date(),
): boolean {
  if (!settings.enabled) return false;
  if (settings.lastPushedDay === todayIso) return false;
  if (!settings.includeWeekends && isWeekendDay(now)) return false;
  const slot = parsePushTime(settings.time);
  if (!slot) return false;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return nowMinutes >= slot.hour * 60 + slot.minute;
}

export function countConfiguredRemotePushChannels(settings: DailyPushSettings): number {
  let count = 0;
  if (settings.ntfyUrl.trim()) count += 1;
  if (settings.barkUrl.trim()) count += 1;
  if (settings.feishuWebhookUrl.trim()) count += 1;
  if (settings.dingtalkWebhookUrl.trim()) count += 1;
  if (settings.wecomWebhookUrl.trim()) count += 1;
  if (settings.customWebhookUrl.trim()) count += 1;
  return count;
}

function normalizeDeepLink(pwaBaseUrl: string, routeHash: string): string {
  const cleanBase = pwaBaseUrl.trim().replace(/\/+$/, '');
  if (cleanBase && /^https:\/\//i.test(cleanBase)) {
    return `${cleanBase}/${routeHash}`;
  }
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    /^https:\/\//i.test(window.location.origin) &&
    window.location.hostname !== 'hfpaperpulse.app'
  ) {
    const basePath = window.location.pathname.replace(/\/[^/]*$/, '');
    return `${window.location.origin}${basePath}/${routeHash}`;
  }
  return `https://huggingface.co/papers`;
}

/**
 * Builds a concise, high-signal daily research briefing payload from current workspace papers.
 */
export function buildDailyBriefingPayload(
  papers: IndexPaperSummary[],
  settings: Pick<DailyPushSettings, 'minScore' | 'maxItems' | 'pwaBaseUrl'>,
  dateIso: string,
  workspaceLabel = '科研情报',
): DailyBriefingPayload {
  const sorted = [...papers].sort((a, b) => {
    const sDiff = (b.metrics?.relevance_score ?? 0) - (a.metrics?.relevance_score ?? 0);
    if (sDiff !== 0) return sDiff;
    return (b.metrics?.upvotes ?? 0) - (a.metrics?.upvotes ?? 0);
  });

  const qualifying = sorted.filter((p) => (p.metrics?.relevance_score ?? 0) >= settings.minScore);
  const chosenPool = qualifying.length > 0 ? qualifying : sorted;
  const top = chosenPool.slice(0, Math.max(1, Math.min(10, settings.maxItems)));

  const items: DailyBriefingItem[] = top.map((p) => ({
    id: p.id,
    title: (p.title_zh || p.title_en || p.id).trim(),
    score: Number((p.metrics?.relevance_score ?? 0).toFixed(1)),
    summary: (p.one_liner_zh || p.title_en || '').trim().slice(0, 80),
    sourceLabel: p.source_label || p.sources?.[0] || 'ScholarPulse',
  }));

  if (items.length === 0) {
    const routeHash = `#/?date=${encodeURIComponent(dateIso)}`;
    return {
      event: 'daily_digest',
      date: dateIso,
      title: `ScholarPulse ${dateIso} · ${workspaceLabel}日报`,
      body: '今日情报流已准备就绪，点击打开 ScholarPulse 同步并精读最新论文。',
      routeHash,
      deepLink: normalizeDeepLink(settings.pwaBaseUrl, routeHash),
      items: [],
    };
  }

  const lines = items.map(
    (item, idx) =>
      `${idx + 1}. [${item.sourceLabel}] ${item.title} (${item.score.toFixed(1)})`,
  );
  const routeHash =
    items.length === 1
      ? `#/paper/${encodeURIComponent(items[0].id)}`
      : `#/?date=${encodeURIComponent(dateIso)}`;
  const matchCount = qualifying.length > 0 ? qualifying.length : items.length;

  return {
    event: 'daily_digest',
    date: dateIso,
    title: `ScholarPulse ${dateIso}：${matchCount} 条高权重${workspaceLabel}`,
    body: lines.join('\n'),
    routeHash,
    deepLink: normalizeDeepLink(settings.pwaBaseUrl, routeHash),
    items,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Feishu bot webhook HMAC-SHA256 signature:
 * key = `${timestampSec}\n${secret}`, message = empty string (per Feishu official spec).
 */
export async function computeFeishuHmacSign(timestampSec: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(`${timestampSec}\n${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new Uint8Array(0));
  return bytesToBase64(new Uint8Array(sig));
}

/**
 * DingTalk bot webhook HMAC-SHA256 signature:
 * key = secret, message = `${timestampMs}\n${secret}` (per DingTalk official spec).
 */
export async function computeDingtalkHmacSign(timestampMs: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${timestampMs}\n${secret}`));
  return bytesToBase64(new Uint8Array(sig));
}

function buildAsciiSafeHeader(value: string): string {
  const cleaned = value.replace(/[\r\n]+/g, ' ').trim();
  // Pure ASCII passes straight through; non-ASCII uses RFC 2047 UTF-8 Base64 so HTTP/1.1 headers stay valid
  if (/^[\x20-\x7e]*$/.test(cleaned)) return cleaned;
  const b64 = bytesToBase64(new TextEncoder().encode(cleaned));
  return `=?UTF-8?B?${b64}?=`;
}

export interface DispatchPushOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Override local notification sender for deterministic tests */
  localNotifier?: (title: string, body: string, routeHash: string) => { ok: boolean; message: string };
  /** Restrict dispatch to a single channel when testing one specific channel */
  onlyChannel?: PushChannelKind;
}

/**
 * Dispatches a daily briefing or test notification across enabled local & remote channels.
 * Never throws on single-channel failure; returns per-channel structured diagnostics.
 */
export async function dispatchDailyPush(
  payload: DailyBriefingPayload,
  settings: DailyPushSettings,
  opts?: DispatchPushOptions,
): Promise<PushDispatchSummary> {
  const results: PushChannelResult[] = [];
  const only = opts?.onlyChannel;
  const shouldRun = (ch: PushChannelKind) => !only || only === ch;

  // 1. Local device system notification (Android NotificationManager / Browser Notification API)
  if (shouldRun('local_device') && (settings.localNotificationEnabled || only === 'local_device')) {
    const res = opts?.localNotifier
      ? opts.localNotifier(payload.title, payload.body, payload.routeHash)
      : showPortableLocalNotification(payload.title, payload.body, payload.routeHash);
    results.push({
      channel: 'local_device',
      label: PUSH_CHANNEL_LABELS.local_device,
      ok: res.ok,
      message: res.message,
    });
  }

  // Helper to run an HTTPS remote push channel with strict URL validation and error capture
  const runRemote = async (
    channel: PushChannelKind,
    rawUrl: string,
    executor: (validatedUrl: string) => Promise<string>,
  ) => {
    if (!shouldRun(channel)) return;
    if (!rawUrl.trim()) {
      if (only === channel) {
        results.push({
          channel,
          label: PUSH_CHANNEL_LABELS[channel],
          ok: false,
          message: '请先填写推送地址后再测试',
        });
      }
      return;
    }
    const valid = validatePushHttpsUrl(rawUrl);
    if (!valid.ok) {
      results.push({
        channel,
        label: PUSH_CHANNEL_LABELS[channel],
        ok: false,
        message: valid.error,
      });
      return;
    }
    try {
      const okMsg = await executor(valid.url);
      results.push({
        channel,
        label: PUSH_CHANNEL_LABELS[channel],
        ok: true,
        message: okMsg,
      });
    } catch (err) {
      results.push({
        channel,
        label: PUSH_CHANNEL_LABELS[channel],
        ok: false,
        message: err instanceof Error ? err.message : '网络请求失败',
      });
    }
  };

  // 2. ntfy.sh / self-hosted ntfy
  await runRemote('ntfy', settings.ntfyUrl, async (url) => {
    const headers: Record<string, string> = {
      Title: buildAsciiSafeHeader(payload.title),
      Click: payload.deepLink,
    };
    if (settings.ntfyToken.trim()) {
      headers.Authorization = `Bearer ${settings.ntfyToken.trim()}`;
    }
    const res = await proxyPushHttpRequest({
      method: 'POST',
      url,
      contentType: 'text/plain; charset=utf-8',
      headers,
      body: payload.body,
      fetchImpl: opts?.fetchImpl,
      signal: opts?.signal,
    });
    if (!res.ok) throw new Error(`ntfy 返回 HTTP ${res.status}: ${res.body.slice(0, 120)}`);
    return '已成功投递至 ntfy 频道';
  });

  // 3. Bark (iOS / Android)
  await runRemote('bark', settings.barkUrl, async (url) => {
    const base = url.replace(/\/+$/, '');
    const endpoint = `${base}/${encodeURIComponent(payload.title)}/${encodeURIComponent(payload.body)}?url=${encodeURIComponent(payload.deepLink)}`;
    const res = await proxyPushHttpRequest({
      method: 'GET',
      url: endpoint,
      fetchImpl: opts?.fetchImpl,
      signal: opts?.signal,
    });
    if (!res.ok) throw new Error(`Bark 返回 HTTP ${res.status}: ${res.body.slice(0, 120)}`);
    return '已成功投递至 Bark 设备';
  });

  // 4. Feishu custom bot webhook
  await runRemote('feishu', settings.feishuWebhookUrl, async (url) => {
    const bodyObj: Record<string, unknown> = {
      msg_type: 'interactive',
      card: {
        header: {
          title: { tag: 'plain_text', content: payload.title },
          template: 'blue',
        },
        elements: [
          {
            tag: 'markdown',
            content: `${payload.body}\n\n[打开 ScholarPulse 查看详情](${payload.deepLink})`,
          },
        ],
      },
    };
    if (settings.feishuSecret.trim()) {
      const ts = String(Math.floor(Date.now() / 1000));
      bodyObj.timestamp = ts;
      bodyObj.sign = await computeFeishuHmacSign(ts, settings.feishuSecret.trim());
    }
    const res = await proxyPushHttpRequest({
      method: 'POST',
      url,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(bodyObj),
      fetchImpl: opts?.fetchImpl,
      signal: opts?.signal,
    });
    if (!res.ok) throw new Error(`飞书返回 HTTP ${res.status}`);
    try {
      const parsed = JSON.parse(res.body) as { code?: number; msg?: string };
      if (parsed.code !== undefined && parsed.code !== 0) {
        throw new Error(`飞书校验失败 (code=${parsed.code}): ${parsed.msg ?? ''}`);
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('飞书校验失败')) throw e;
    }
    return '已成功推送到飞书机器人';
  });

  // 5. DingTalk custom bot webhook
  await runRemote('dingtalk', settings.dingtalkWebhookUrl, async (url) => {
    let target = url;
    if (settings.dingtalkSecret.trim()) {
      const ts = String(Date.now());
      const sign = await computeDingtalkHmacSign(ts, settings.dingtalkSecret.trim());
      const sep = target.includes('?') ? '&' : '?';
      target = `${target}${sep}timestamp=${encodeURIComponent(ts)}&sign=${encodeURIComponent(sign)}`;
    }
    const bodyObj = {
      msgtype: 'markdown',
      markdown: {
        title: payload.title,
        text: `### ${payload.title}\n\n${payload.body}\n\n[打开 ScholarPulse](${payload.deepLink})`,
      },
    };
    const res = await proxyPushHttpRequest({
      method: 'POST',
      url: target,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(bodyObj),
      fetchImpl: opts?.fetchImpl,
      signal: opts?.signal,
    });
    if (!res.ok) throw new Error(`钉钉返回 HTTP ${res.status}`);
    try {
      const parsed = JSON.parse(res.body) as { errcode?: number; errmsg?: string };
      if (parsed.errcode !== undefined && parsed.errcode !== 0) {
        throw new Error(`钉钉校验失败 (errcode=${parsed.errcode}): ${parsed.errmsg ?? ''}`);
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('钉钉校验失败')) throw e;
    }
    return '已成功推送到钉钉机器人';
  });

  // 6. WeCom custom bot webhook
  await runRemote('wecom', settings.wecomWebhookUrl, async (url) => {
    const bodyObj = {
      msgtype: 'markdown',
      markdown: {
        content: `**${payload.title}**\n${payload.body}\n[打开 ScholarPulse](${payload.deepLink})`,
      },
    };
    const res = await proxyPushHttpRequest({
      method: 'POST',
      url,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(bodyObj),
      fetchImpl: opts?.fetchImpl,
      signal: opts?.signal,
    });
    if (!res.ok) throw new Error(`企业微信返回 HTTP ${res.status}`);
    try {
      const parsed = JSON.parse(res.body) as { errcode?: number; errmsg?: string };
      if (parsed.errcode !== undefined && parsed.errcode !== 0) {
        throw new Error(`企业微信校验失败 (errcode=${parsed.errcode}): ${parsed.errmsg ?? ''}`);
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('企业微信校验失败')) throw e;
    }
    return '已成功推送到企业微信机器人';
  });

  // 7. Generic JSON Webhook
  await runRemote('webhook', settings.customWebhookUrl, async (url) => {
    const headers: Record<string, string> = {};
    if (settings.customWebhookSecret.trim()) {
      headers['X-Webhook-Secret'] = settings.customWebhookSecret.trim();
    }
    const res = await proxyPushHttpRequest({
      method: 'POST',
      url,
      contentType: 'application/json; charset=utf-8',
      headers,
      body: JSON.stringify(payload),
      fetchImpl: opts?.fetchImpl,
      signal: opts?.signal,
    });
    if (!res.ok) throw new Error(`Webhook 返回 HTTP ${res.status}`);
    return '已成功投递至自定义 Webhook';
  });

  const succeeded = results.filter((r) => r.ok).length;
  return {
    totalAttempted: results.length,
    succeeded,
    failed: results.length - succeeded,
    results,
  };
}

/**
 * Synchronizes user's DailyPushSettings with Android's native AlarmManager scheduler
 * (and returns a human-readable confirmation for both APK and Web PWA environments).
 */
export function syncNativeDailyPushSchedule(
  settings: DailyPushSettings,
  preview?: { title?: string; body?: string },
): { ok: boolean; via: 'android' | 'web'; nextTriggerMs?: number; message: string } {
  const primary = parsePushTime(settings.time) ?? { hour: 8, minute: 30 };
  const secondary = parsePushTime(settings.secondTime);
  const isActive = settings.enabled && settings.localNotificationEnabled;
  const title = preview?.title || 'ScholarPulse 每日科研情报已送达';
  const body =
    preview?.body ||
    `点击打开今日精选前沿论文与开源项目（筛选阈值 ≥ ${settings.minScore.toFixed(1)} 分）。`;
  return schedulePortableNativeDailyPush({
    enabled: isActive,
    hour: primary.hour,
    minute: primary.minute,
    secondHour: secondary ? secondary.hour : -1,
    secondMinute: secondary ? secondary.minute : -1,
    includeWeekends: settings.includeWeekends,
    title,
    body,
  });
}
