import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import {
  classifyLlmError,
  fetchAvailableModels,
  findMatchingGatewayPreset,
  isLocalLlmGatewayUrl,
  isPublicHttpsLlmEndpoint,
  LLM_GATEWAY_PRESETS,
  normalizeChatEndpoint,
  normalizeModelsEndpoint,
  testByokConnection,
} from '../src/lib/llmClient.ts';
import {
  DEFAULT_DAILY_PUSH_SETTINGS,
  redactSettingsForExport,
} from '../src/lib/db.ts';
import {
  buildDailyBriefingPayload,
  computeDingtalkHmacSign,
  computeFeishuHmacSign,
  computeNextPushTimestamp,
  dispatchDailyPush,
  isDueForInAppCatchupPush,
  validatePushHttpsUrl,
} from '../src/lib/dailyPush.ts';
import type { DailyPushSettings, IndexPaperSummary } from '../src/types/paper.ts';

function makeSummary(
  id: string,
  score: number,
  titleZh: string,
  upvotes = 20,
): IndexPaperSummary {
  return {
    id,
    date: '2026-12-16',
    title_en: `Paper ${id}`,
    title_zh: titleZh,
    one_liner_zh: `${titleZh} 的核心发现`,
    tags: ['AI'],
    metrics: { upvotes, github_stars: 0, relevance_score: score },
    links: {
      hf_url: null,
      arxiv_url: `https://arxiv.org/abs/${id}`,
      pdf_url: null,
      github_repo: null,
      project_page: null,
    },
    content_source: 'hf_md',
    content_path: `content/${id}.md`,
    source_label: 'HF Daily',
    sources: ['hf'],
  };
}

// ============================================================================
// 1. Public Multi-Provider API Settings & Model Discovery
// ============================================================================

test('LLM_GATEWAY_PRESETS provides mainstream cloud & local providers with accurate endpoint normalization', () => {
  const cloud = LLM_GATEWAY_PRESETS.filter((p) => p.category === 'cloud');
  const local = LLM_GATEWAY_PRESETS.filter((p) => p.category === 'local');
  assert.ok(cloud.length >= 8, 'Expected at least 8 mainstream cloud providers');
  assert.ok(local.length >= 3, 'Expected Ollama, LM Studio, and Magpie local presets');

  for (const preset of LLM_GATEWAY_PRESETS) {
    assert.ok(preset.recommendedModels.length >= 1, `${preset.id} must list recommended models`);
    assert.equal(findMatchingGatewayPreset(preset.baseUrl)?.id, preset.id);
    if (preset.consoleUrl) {
      assert.ok(preset.consoleUrl.startsWith('https://'), `${preset.id} consoleUrl must be HTTPS`);
    }
  }

  // Non-/v1 vendor paths (Zhipu /api/paas/v4, Gemini /v1beta/openai, Qwen /compatible-mode/v1) must be preserved
  assert.equal(
    normalizeChatEndpoint('https://open.bigmodel.cn/api/paas/v4'),
    'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  );
  assert.equal(
    normalizeChatEndpoint('https://generativelanguage.googleapis.com/v1beta/openai'),
    'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  );
  assert.equal(
    normalizeModelsEndpoint('https://dashscope.aliyuncs.com/compatible-mode/v1'),
    'https://dashscope.aliyuncs.com/compatible-mode/v1/models',
  );
});

test('fetchAvailableModels detects OpenRouter free pricing, reasoning models, and filters non-chat endpoints', async () => {
  const list = await fetchAvailableModels(
    { apiBaseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-test' },
    {
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: 'openai/text-embedding-3-large', name: 'Embedding' },
              { id: 'openai/whisper-1', name: 'Whisper' },
              {
                id: 'deepseek/deepseek-chat-v3-0324:free',
                name: 'DeepSeek V3 Free',
                context_length: 131072,
              },
              {
                id: 'deepseek/deepseek-r1',
                name: 'DeepSeek R1',
                pricing: { prompt: '0', completion: '0' },
                context_length: 65536,
              },
              { id: 'openai/o4-mini', name: 'OpenAI o4-mini', context_length: 200000 },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch,
    },
  );

  assert.equal(list.length, 3, 'Embedding and Whisper models must be filtered out');
  const v3Free = list.find((m) => m.id === 'deepseek/deepseek-chat-v3-0324:free');
  assert.equal(v3Free?.isFree, true);
  assert.equal(v3Free?.displayName, 'DeepSeek V3 Free');
  const r1 = list.find((m) => m.id === 'deepseek/deepseek-r1');
  assert.equal(r1?.isFree, true, 'Zero prompt/completion pricing marks model as free');
  assert.equal(r1?.supportsReasoning, true);
  const o4 = list.find((m) => m.id === 'openai/o4-mini');
  assert.equal(o4?.supportsReasoning, true);

  assert.match(classifyLlmError(402, 'insufficient balance', 'Payment Required'), /余额不足/);
  assert.match(classifyLlmError(404, 'model not found', 'Not Found'), /不存在/);

  // LAN gateway detection (allows Wi-Fi Ollama/LM Studio/Magpie without USB adb reverse)
  assert.equal(isLocalLlmGatewayUrl('http://192.168.1.50:3425/v1'), true);
  assert.equal(isLocalLlmGatewayUrl('http://10.0.0.8:11434/v1'), true);
  assert.equal(isLocalLlmGatewayUrl('http://172.20.10.2:1234/v1'), true);
  assert.equal(isLocalLlmGatewayUrl('http://192.168.1.50:80/v1'), false);
  assert.equal(isLocalLlmGatewayUrl('http://8.8.8.8:3425/v1'), false);

  // Public HTTPS LLM endpoint detection (Android native bridge bypasses WebView CORS safely)
  assert.equal(isPublicHttpsLlmEndpoint('https://vulcanapi.com/v1/models'), true);
  assert.equal(isPublicHttpsLlmEndpoint('https://vulcanapi.com/v1/chat/completions'), true);
  assert.equal(isPublicHttpsLlmEndpoint('https://open.bigmodel.cn/api/paas/v4/chat/completions'), true);
  assert.equal(isPublicHttpsLlmEndpoint('https://generativelanguage.googleapis.com/v1beta/openai/models'), true);
  assert.equal(isPublicHttpsLlmEndpoint('http://vulcanapi.com/v1/models'), false);
  assert.equal(isPublicHttpsLlmEndpoint('https://127.0.0.1/v1/models'), false);
  assert.equal(isPublicHttpsLlmEndpoint('https://192.168.1.1/v1/models'), false);
  assert.equal(isPublicHttpsLlmEndpoint('https://vulcanapi.com/admin'), false);
  assert.equal(isPublicHttpsLlmEndpoint('https://user:pass@vulcanapi.com/v1/models'), false);
  assert.equal(isPublicHttpsLlmEndpoint('https://vulcanapi.com:8443/v1/models'), false);

  // Streaming testByokConnection resolves immediately on first SSE keepalive frame
  let receivedStreamFlag = false;
  const sseProbeRes = await testByokConnection(
    { apiBaseUrl: 'http://127.0.0.1:3425/v1', apiKey: '', model: 'auto/deepseek-v4.1-flash' },
    {
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { stream?: boolean };
        receivedStreamFlag = parsed.stream === true;
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(': keepalive\n\n'));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'X-Magpie-Model': 'doubao-work/deepseek-v4.1-flash',
          },
        });
      }) as typeof fetch,
    },
  );
  assert.equal(receivedStreamFlag, true);
  assert.equal(sseProbeRes.ok, true);
  assert.match(sseProbeRes.message, /doubao-work\/deepseek-v4\.1-flash/);
});

// ============================================================================
// 2. Backup Credential Redaction for Multi-Provider Profiles & Daily Push
// ============================================================================

test('redactSettingsForExport strips multi-provider API keys and all push webhook secrets by default', () => {
  const rawSettings = [
    {
      key: 'savedApiProfiles',
      value: {
        deepseek: { apiBaseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-secret-ds', model: 'deepseek-chat' },
        openai: { apiBaseUrl: 'https://api.openai.com/v1', apiKey: 'sk-secret-oa', model: 'gpt-4o-mini' },
      },
    },
    {
      key: 'dailyPush',
      value: {
        ...DEFAULT_DAILY_PUSH_SETTINGS,
        enabled: true,
        time: '09:00',
        ntfyUrl: 'https://ntfy.sh/my-topic?token=tk_inline_secret',
        ntfyToken: 'tk_secret',
        barkUrl: 'https://api.day.app/MyBarkDeviceKey',
        feishuWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
        feishuSecret: 'sec_feishu',
        dingtalkWebhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
        dingtalkSecret: 'SEC_dingtalk',
        wecomWebhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc',
        customWebhookUrl: 'https://hooks.example.com/push',
        customWebhookSecret: 'sec_hook',
      },
    },
  ];

  const redacted = redactSettingsForExport(rawSettings, false);
  const profiles = redacted.find((r) => r.key === 'savedApiProfiles')?.value as Record<
    string,
    { apiKey: string; model: string }
  >;
  assert.equal(profiles.deepseek.apiKey, '');
  assert.equal(profiles.deepseek.model, 'deepseek-chat');
  assert.equal(profiles.openai.apiKey, '');

  const push = redacted.find((r) => r.key === 'dailyPush')?.value as DailyPushSettings;
  assert.equal(push.enabled, true, 'Non-secret push preferences must be preserved');
  assert.equal(push.time, '09:00');
  assert.ok(!push.ntfyUrl.includes('tk_inline_secret'));
  assert.equal(push.ntfyToken, '');
  assert.equal(push.barkUrl, '');
  assert.equal(push.feishuWebhookUrl, '');
  assert.equal(push.feishuSecret, '');
  assert.equal(push.dingtalkWebhookUrl, '');
  assert.equal(push.dingtalkSecret, '');
  assert.equal(push.wecomWebhookUrl, '');
  assert.equal(push.customWebhookUrl, '');
  assert.equal(push.customWebhookSecret, '');
});

// ============================================================================
// 3. Daily Push URL Security, Scheduling & Briefing Builder
// ============================================================================

test('validatePushHttpsUrl enforces HTTPS and rejects loopback/private/credential SSRF targets', () => {
  assert.equal(validatePushHttpsUrl('https://ntfy.sh/scholarpulse-demo').ok, true);
  assert.equal(validatePushHttpsUrl('http://ntfy.sh/scholarpulse-demo').ok, false);
  assert.equal(validatePushHttpsUrl('https://127.0.0.1:8080/hook').ok, false);
  assert.equal(validatePushHttpsUrl('https://localhost/hook').ok, false);
  assert.equal(validatePushHttpsUrl('https://192.168.1.10/hook').ok, false);
  assert.equal(validatePushHttpsUrl('https://10.0.0.5/hook').ok, false);
  assert.equal(validatePushHttpsUrl('https://user:pass@hooks.example.com/x').ok, false);
});

test('computeNextPushTimestamp handles dual slots and weekend skipping accurately', () => {
  // Friday 2026-12-18 at 21:00 -> with includeWeekends=false, next push must jump to Monday 2026-12-21 08:30
  const friNight = new Date(2026, 11, 18, 21, 0, 0);
  const nextWeekdayMs = computeNextPushTimestamp(
    { enabled: true, time: '08:30', secondTime: '20:30', includeWeekends: false },
    friNight,
  );
  assert.ok(nextWeekdayMs !== null);
  const nextWeekday = new Date(nextWeekdayMs);
  assert.equal(nextWeekday.getDay(), 1, 'Must land on Monday');
  assert.equal(nextWeekday.getDate(), 21);
  assert.equal(nextWeekday.getHours(), 8);
  assert.equal(nextWeekday.getMinutes(), 30);

  // Same Friday at 10:00 -> must pick evening secondTime 20:30 on same day
  const friMorning = new Date(2026, 11, 18, 10, 0, 0);
  const eveningMs = computeNextPushTimestamp(
    { enabled: true, time: '08:30', secondTime: '20:30', includeWeekends: false },
    friMorning,
  );
  assert.ok(eveningMs !== null);
  const evening = new Date(eveningMs);
  assert.equal(evening.getDate(), 18);
  assert.equal(evening.getHours(), 20);
  assert.equal(evening.getMinutes(), 30);

  // In-app catchup check
  assert.equal(
    isDueForInAppCatchupPush(
      { enabled: true, time: '08:30', includeWeekends: true, lastPushedDay: '2026-12-15' },
      '2026-12-16',
      new Date(2026, 11, 16, 9, 0, 0),
    ),
    true,
  );
  assert.equal(
    isDueForInAppCatchupPush(
      { enabled: true, time: '08:30', includeWeekends: true, lastPushedDay: '2026-12-16' },
      '2026-12-16',
      new Date(2026, 11, 16, 9, 0, 0),
    ),
    false,
    'Already pushed today must not re-fire',
  );
});

test('buildDailyBriefingPayload filters, ranks, and caps briefing items cleanly', () => {
  const papers = [
    makeSummary('p1', 7.4, '论文A', 10),
    makeSummary('p2', 9.2, '论文B', 50),
    makeSummary('p3', 8.5, '论文C', 30),
    makeSummary('p4', 6.1, '低分论文D', 5),
  ];
  const briefing = buildDailyBriefingPayload(
    papers,
    { minScore: 7.2, maxItems: 2, pwaBaseUrl: 'https://scholarpulse.example.com' },
    '2026-12-16',
    'AI / CS',
  );
  assert.equal(briefing.items.length, 2);
  assert.equal(briefing.items[0].id, 'p2');
  assert.equal(briefing.items[1].id, 'p3');
  assert.ok(briefing.title.includes('3 条高权重AI / CS'));
  assert.ok(briefing.body.includes('1. [HF Daily] 论文B (9.2)'));
  assert.equal(briefing.deepLink, 'https://scholarpulse.example.com/#/?date=2026-12-16');
});

// ============================================================================
// 4. HMAC-SHA256 Signing Parity & Multi-Channel Fault-Isolated Dispatch
// ============================================================================

test('Web Crypto Feishu & DingTalk HMAC-SHA256 signatures match Node crypto bit-for-bit', async () => {
  const feishuTs = '1734336000';
  const feishuSecret = 'feishu-test-secret';
  const expectedFeishu = createHmac('sha256', `${feishuTs}\n${feishuSecret}`).update('').digest('base64');
  assert.equal(await computeFeishuHmacSign(feishuTs, feishuSecret), expectedFeishu);

  const dingTs = '1734336000123';
  const dingSecret = 'SEC-dingtalk-test';
  const expectedDing = createHmac('sha256', dingSecret).update(`${dingTs}\n${dingSecret}`).digest('base64');
  assert.equal(await computeDingtalkHmacSign(dingTs, dingSecret), expectedDing);
});

test('dispatchDailyPush isolates per-channel failures, validates bot error codes, and supports single-channel test', async () => {
  const seenRequests: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
  const stubFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    seenRequests.push({
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (url.includes('open.feishu.cn')) {
      return new Response(JSON.stringify({ code: 19021, msg: 'sign match fail' }), { status: 200 });
    }
    if (url.includes('oapi.dingtalk.com')) {
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200 });
    }
    if (url.includes('qyapi.weixin.qq.com')) {
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const settings: DailyPushSettings = {
    ...DEFAULT_DAILY_PUSH_SETTINGS,
    enabled: true,
    localNotificationEnabled: true,
    ntfyUrl: 'https://ntfy.sh/scholarpulse-unit',
    ntfyToken: 'tk_abc',
    barkUrl: 'https://api.day.app/unitkey',
    feishuWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test',
    feishuSecret: 'fsec',
    dingtalkWebhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=test',
    dingtalkSecret: 'SECtest',
    wecomWebhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test',
    customWebhookUrl: 'https://hooks.example.com/daily',
    customWebhookSecret: 'wsec',
  };

  const payload = buildDailyBriefingPayload(
    [makeSummary('2612.0001', 9.1, '前沿多智能体架构')],
    settings,
    '2026-12-16',
  );

  const summary = await dispatchDailyPush(payload, settings, {
    fetchImpl: stubFetch,
    localNotifier: () => ({ ok: true, message: '本地测试通知已弹出' }),
  });

  // 7 channels total: 6 succeed, Feishu fails cleanly on code=19021 without aborting others!
  assert.equal(summary.totalAttempted, 7);
  assert.equal(summary.succeeded, 6);
  assert.equal(summary.failed, 1);
  const feishuRes = summary.results.find((r) => r.channel === 'feishu');
  assert.equal(feishuRes?.ok, false);
  assert.match(feishuRes?.message ?? '', /19021/);

  // Verify ntfy received RFC-2047 encoded Title & Bearer token
  const ntfyReq = seenRequests.find((r) => r.url.includes('ntfy.sh'));
  assert.equal(ntfyReq?.headers.Authorization, 'Bearer tk_abc');
  assert.match(ntfyReq?.headers.Title ?? '', /^=\?UTF-8\?B\?/);

  // Verify DingTalk signed URL query params
  const dingReq = seenRequests.find((r) => r.url.includes('oapi.dingtalk.com'));
  assert.ok(dingReq?.url.includes('timestamp=') && dingReq.url.includes('sign='));

  // Verify single-channel test mode (`onlyChannel`)
  const single = await dispatchDailyPush(payload, settings, {
    fetchImpl: stubFetch,
    onlyChannel: 'wecom',
  });
  assert.equal(single.totalAttempted, 1);
  assert.equal(single.results[0].channel, 'wecom');
  assert.equal(single.results[0].ok, true);
});
