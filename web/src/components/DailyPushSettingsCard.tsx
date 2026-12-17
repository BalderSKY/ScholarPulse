import { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BellRing,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  Loader2,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { DailyPushSettings, PushChannelKind } from '../types/paper';
import {
  DEFAULT_DAILY_PUSH_SETTINGS,
  getDailyPushSettings,
  saveDailyPushSettings,
} from '../lib/db';
import {
  buildDailyBriefingPayload,
  computeNextPushTimestamp,
  countConfiguredRemotePushChannels,
  dispatchDailyPush,
  syncNativeDailyPushSchedule,
  type PushDispatchSummary,
} from '../lib/dailyPush';
import { fetchIndexManifest } from '../lib/dataClient';
import { localizeWorkspaceName, useAppLanguage } from '../lib/i18n';
import { getLocalTodayIsoDate } from '../lib/hfLiveClient';
import {
  getNativeNotificationPermission,
  isNativeNotificationBridgeAvailable,
  requestPortableNotificationPermission,
} from '../lib/nativeBridge';
import { defaultWorkspaceRepository, type WorkspaceRecord } from '../studio';

const QUICK_TIMES = ['08:00', '08:30', '09:00', '12:30', '20:30'] as const;

function formatNextTriggerLabel(ts: number | null): string {
  if (!ts) return '未启用定时计划';
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (sameDay) return `今天 ${hm}`;
  if (isTomorrow) return `明天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

export function DailyPushSettingsCard() {
  const { lang, t } = useAppLanguage();
  const [settings, setSettings] = useState<DailyPushSettings>(DEFAULT_DAILY_PUSH_SETTINGS);
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [permStatus, setPermStatus] = useState<'granted' | 'denied' | 'prompt' | 'unsupported'>(
    () => getNativeNotificationPermission(),
  );
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [showSecrets, setShowSecrets] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [dispatching, setDispatching] = useState<'test' | 'now' | PushChannelKind | null>(null);
  const [dispatchResult, setDispatchResult] = useState<PushDispatchSummary | null>(null);

  const isNative = isNativeNotificationBridgeAvailable();

  useEffect(() => {
    void getDailyPushSettings().then((loaded) => {
      setSettings(loaded);
      if (countConfiguredRemotePushChannels(loaded) > 0) {
        setRemoteOpen(true);
      }
    });
    void defaultWorkspaceRepository.loadWorkspaces().then((snap) => {
      setWorkspaces(snap.workspaces);
    });
    setPermStatus(getNativeNotificationPermission());
  }, []);

  const remoteCount = useMemo(() => countConfiguredRemotePushChannels(settings), [settings]);
  const nextTriggerLabel = useMemo(
    () => formatNextTriggerLabel(computeNextPushTimestamp(settings)),
    [settings.enabled, settings.time, settings.secondTime, settings.includeWeekends],
  );

  const patch = (partial: Partial<DailyPushSettings>) => {
    setSettings((prev) => ({ ...prev, ...partial }));
  };

  const handleRequestPermission = async () => {
    const next = await requestPortableNotificationPermission();
    setPermStatus(next);
    // Android permission dialog resolves asynchronously; re-check once after prompt closes
    if (isNative) {
      setTimeout(() => setPermStatus(getNativeNotificationPermission()), 1200);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveFeedback(null);
    try {
      const saved = await saveDailyPushSettings(settings);
      setSettings(saved);

      let preview: { title?: string; body?: string } | undefined;
      if (saved.enabled) {
        try {
          const wsId = saved.workspaceId === 'all' ? undefined : saved.workspaceId;
          const manifest = await fetchIndexManifest(false, wsId);
          const wsName =
            workspaces.find((w) => w.id === saved.workspaceId)?.name ?? '科研情报';
          const briefing = buildDailyBriefingPayload(
            manifest.recent_papers ?? [],
            saved,
            getLocalTodayIsoDate(),
            wsName,
          );
          preview = { title: briefing.title, body: briefing.body };
        } catch {
          // Schedule still arms with default briefing copy
        }
      }

      const sched = syncNativeDailyPushSchedule(saved, preview);
      setSaveFeedback(sched.message);
      setTimeout(() => setSaveFeedback(null), 4000);
    } finally {
      setSaving(false);
    }
  };

  const handleDispatch = async (mode: 'test' | 'now' | PushChannelKind) => {
    setDispatching(mode);
    setDispatchResult(null);
    try {
      const saved = await saveDailyPushSettings(settings);
      setSettings(saved);
      const todayIso = getLocalTodayIsoDate();

      let payload;
      if (mode === 'now') {
        const wsId = saved.workspaceId === 'all' ? undefined : saved.workspaceId;
        const manifest = await fetchIndexManifest(false, wsId);
        const wsName =
          workspaces.find((w) => w.id === saved.workspaceId)?.name ?? '科研情报';
        payload = buildDailyBriefingPayload(
          manifest.recent_papers ?? [],
          saved,
          todayIso,
          wsName,
        );
      } else {
        payload = {
          event: 'test_notification' as const,
          date: todayIso,
          title: 'ScholarPulse 每日推送测试成功',
          body: `已按你的计划（${saved.time}${saved.secondTime ? ` / ${saved.secondTime}` : ''} · 阈值 ≥ ${saved.minScore.toFixed(1)} 分）连通推送通道。`,
          routeHash: '#/',
          deepLink: saved.pwaBaseUrl
            ? `${saved.pwaBaseUrl.replace(/\/+$/, '')}/#/`
            : 'https://huggingface.co/papers',
          items: [],
        };
      }

      const onlyChannel = mode !== 'test' && mode !== 'now' ? mode : undefined;
      const summary = await dispatchDailyPush(payload, saved, { onlyChannel });
      setDispatchResult(summary);

      if (mode === 'now' && summary.succeeded > 0) {
        const stamped = await saveDailyPushSettings({
          lastPushedAt: Date.now(),
          lastPushedDay: todayIso,
        });
        setSettings(stamped);
      }
      setPermStatus(getNativeNotificationPermission());
    } finally {
      setDispatching(null);
    }
  };

  return (
    <section
      id="settings-daily-push"
      data-testid="settings-daily-push-section"
      className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2">
            <BellRing className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <h2 className="text-sm font-semibold">
              {t('每日科研情报推送（面向所有人）', 'Daily Research Push Briefing')}
            </h2>
          </div>
          <p className="text-xs text-[var(--text-muted)] leading-relaxed">
            {t(
              '无需账号、无需自建服务器：每位用户都可直接在本机开启每日定时简报，也可按需绑定 ntfy、Bark、飞书、钉钉、企微或 Webhook。',
              'Zero account or server required: schedule local device briefings or connect ntfy, Bark, Feishu, DingTalk, WeCom, or custom webhooks.',
            )}
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={settings.enabled}
          data-testid="settings-push-enabled-toggle"
          onClick={() => patch({ enabled: !settings.enabled })}
          className={`shrink-0 relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
            settings.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--surface-muted)] border border-[var(--border-strong)]'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
              settings.enabled ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {/* Live Schedule Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 px-3 py-2 text-[11px]">
        <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
          <Clock className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span>
            {t('下次推送：', 'Next push: ')}
            <strong className="text-[var(--text)]">{nextTriggerLabel}</strong>
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
          <span>
            {settings.localNotificationEnabled ? t('本机通知', 'Local') : t('仅远程', 'Remote only')}
            {remoteCount > 0 ? t(` + ${remoteCount} 个远程通道`, ` + ${remoteCount} remote`) : ''}
          </span>
          {settings.lastPushedDay && (
            <span className="font-mono">
              · {t('上次', 'Last')} {settings.lastPushedDay}
            </span>
          )}
        </div>
      </div>

      {/* Schedule & Filter Controls */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <label
            htmlFor="daily-push-time"
            className="text-xs font-medium text-[var(--text-secondary)]"
          >
            {t('每日主推送时间', 'Primary Push Time')}
          </label>
          <input
            id="daily-push-time"
            data-testid="settings-push-time"
            type="time"
            value={settings.time}
            onChange={(e) => patch({ time: e.target.value })}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 px-3 py-1.5 text-sm text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
          />
          <div className="flex flex-wrap gap-1">
            {QUICK_TIMES.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => patch({ time: t })}
                className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-mono ${
                  settings.time === t
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="daily-push-second-time"
              className="text-xs font-medium text-[var(--text-secondary)]"
            >
              {t('晚间加推（可选）', 'Evening Push (Optional)')}
            </label>
            <button
              type="button"
              onClick={() => patch({ secondTime: settings.secondTime ? null : '20:30' })}
              className="text-[11px] font-medium text-[var(--accent-text)] hover:underline"
            >
              {settings.secondTime ? t('关闭晚间加推', 'Disable evening') : t('+ 添加晚间时段', '+ Add evening')}
            </button>
          </div>
          {settings.secondTime ? (
            <input
              id="daily-push-second-time"
              data-testid="settings-push-second-time"
              type="time"
              value={settings.secondTime}
              onChange={(e) => patch({ secondTime: e.target.value })}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 px-3 py-1.5 text-sm text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
            />
          ) : (
            <div className="rounded-xl border border-dashed border-[var(--border)] px-3 py-2 text-xs text-[var(--text-muted)]">
              {t(`当前仅每日推送 1 次（每天 ${settings.time}）`, `Once daily at ${settings.time}`)}
            </div>
          )}

          <label className="flex items-center gap-2 pt-1 text-xs text-[var(--text-secondary)] cursor-pointer">
            <input
              type="checkbox"
              checked={settings.includeWeekends}
              onChange={(e) => patch({ includeWeekends: e.target.checked })}
              className="rounded border-[var(--border)]"
            />
            <span>{t('周末照常推送（取消则仅工作日推送）', 'Include weekends (uncheck for weekdays only)')}</span>
          </label>
        </div>
      </div>

      {/* Workspace, Min Score & Max Items */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div className="space-y-1">
          <label
            htmlFor="daily-push-workspace"
            className="text-[11px] font-medium text-[var(--text-secondary)]"
          >
            {t('推送科研空间', 'Target Workspace')}
          </label>
          <select
            id="daily-push-workspace"
            data-testid="settings-push-workspace"
            value={settings.workspaceId}
            onChange={(e) => patch({ workspaceId: e.target.value })}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 px-2.5 py-1.5 text-xs text-[var(--text)]"
          >
            <option value="all">{t('当前活跃空间', 'Active Workspace')}</option>
            {workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {localizeWorkspaceName(ws.id, ws.name, lang)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-[var(--text-secondary)]">精选门槛</span>
            <span className="font-mono font-semibold text-[var(--accent-text)]">
              ≥ {settings.minScore.toFixed(1)} 分
            </span>
          </div>
          <input
            type="range"
            min={5}
            max={9.5}
            step={0.1}
            value={settings.minScore}
            onChange={(e) => patch({ minScore: Number(e.target.value) })}
            className="w-full accent-[var(--accent)]"
          />
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-[var(--text-secondary)]">单次条数上限</span>
            <span className="font-mono font-semibold text-[var(--accent-text)]">
              Top {settings.maxItems}
            </span>
          </div>
          <input
            type="range"
            min={1}
            max={10}
            step={1}
            value={settings.maxItems}
            onChange={(e) => patch({ maxItems: Number(e.target.value) })}
            className="w-full accent-[var(--accent)]"
          />
        </div>
      </div>

      {/* Channel 1: Local Device System Notifications (For Everyone) */}
      <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text)] cursor-pointer">
            <input
              type="checkbox"
              data-testid="settings-push-local-toggle"
              checked={settings.localNotificationEnabled}
              onChange={(e) => patch({ localNotificationEnabled: e.target.checked })}
              className="rounded border-[var(--border)]"
            />
            <Bell className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>本机系统通知栏推送（推荐，开箱即用）</span>
          </label>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              permStatus === 'granted'
                ? 'bg-emerald-500/15 text-emerald-600'
                : permStatus === 'denied'
                  ? 'bg-red-500/15 text-red-500'
                  : 'bg-amber-500/15 text-amber-600'
            }`}
          >
            {permStatus === 'granted'
              ? '通知已授权'
              : permStatus === 'denied'
                ? '权限被拒'
                : permStatus === 'prompt'
                  ? '待授权'
                  : 'Web 兜底'}
          </span>
        </div>

        <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
          {isNative
            ? 'Android App 使用系统原生闹钟在后台准点弹出通知，重启手机后自动恢复，点击通知直达今日简报。'
            : '在普通浏览器中会在每天到点打开时送达通知；安装 Android APK 可获得完全离线的后台定时系统通知。'}
        </p>

        {permStatus !== 'granted' && permStatus !== 'unsupported' && (
          <button
            type="button"
            data-testid="settings-push-permission-btn"
            onClick={() => void handleRequestPermission()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-text)] hover:opacity-90"
          >
            <Bell className="w-3 h-3" />
            <span>开启系统通知权限</span>
          </button>
        )}
      </div>

      {/* Channel 2: Optional Personal & Team Remote Channels */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/35 overflow-hidden">
        <button
          type="button"
          data-testid="settings-push-remote-toggle"
          onClick={() => setRemoteOpen((v) => !v)}
          className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-xs font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]/70"
        >
          <div className="flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>个人 / 团队远程推送通道（ntfy · Bark · 飞书 · 钉钉 · 企微 · Webhook）</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {remoteCount > 0 && (
              <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-mono text-[var(--accent-text)]">
                已配 {remoteCount} 项
              </span>
            )}
            {remoteOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </div>
        </button>

        {remoteOpen && (
          <div
            data-testid="settings-push-remote-panel"
            className="px-3 pb-3 pt-1 space-y-3 border-t border-[var(--border)] text-xs"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                所有 Webhook 与密钥仅存本机，仅限公开 HTTPS，导出备份自动脱敏。
              </span>
              <button
                type="button"
                onClick={() => setShowSecrets((v) => !v)}
                className="inline-flex items-center gap-1 shrink-0 text-[var(--accent-text)] font-medium"
              >
                {showSecrets ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                <span>{showSecrets ? '隐藏密钥' : '显示密钥'}</span>
              </button>
            </div>

            {/* ntfy */}
            <div className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text)]">ntfy（跨平台免费免注册）</span>
                <button
                  type="button"
                  disabled={dispatching !== null || !settings.ntfyUrl.trim()}
                  onClick={() => void handleDispatch('ntfy')}
                  className="text-[10.5px] font-semibold text-[var(--accent-text)] disabled:opacity-40"
                >
                  测试 ntfy
                </button>
              </div>
              <input
                type="url"
                data-testid="settings-push-ntfy-url"
                value={settings.ntfyUrl}
                onChange={(e) => patch({ ntfyUrl: e.target.value })}
                placeholder="https://ntfy.sh/scholarpulse-你的专属随机频道名"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
              <input
                type={showSecrets ? 'text' : 'password'}
                value={settings.ntfyToken}
                onChange={(e) => patch({ ntfyToken: e.target.value })}
                placeholder="可选访问令牌（自建或私有频道填写 tk_...）"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
            </div>

            {/* Bark */}
            <div className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text)]">Bark（iOS / Android）</span>
                <button
                  type="button"
                  disabled={dispatching !== null || !settings.barkUrl.trim()}
                  onClick={() => void handleDispatch('bark')}
                  className="text-[10.5px] font-semibold text-[var(--accent-text)] disabled:opacity-40"
                >
                  测试 Bark
                </button>
              </div>
              <input
                type={showSecrets ? 'text' : 'password'}
                data-testid="settings-push-bark-url"
                value={settings.barkUrl}
                onChange={(e) => patch({ barkUrl: e.target.value })}
                placeholder="https://api.day.app/你的DeviceKey"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
            </div>

            {/* Feishu */}
            <div className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text)]">飞书自定义机器人</span>
                <button
                  type="button"
                  disabled={dispatching !== null || !settings.feishuWebhookUrl.trim()}
                  onClick={() => void handleDispatch('feishu')}
                  className="text-[10.5px] font-semibold text-[var(--accent-text)] disabled:opacity-40"
                >
                  测试飞书
                </button>
              </div>
              <input
                type={showSecrets ? 'text' : 'password'}
                data-testid="settings-push-feishu-url"
                value={settings.feishuWebhookUrl}
                onChange={(e) => patch({ feishuWebhookUrl: e.target.value })}
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
              <input
                type={showSecrets ? 'text' : 'password'}
                value={settings.feishuSecret}
                onChange={(e) => patch({ feishuSecret: e.target.value })}
                placeholder="可选签名校验密钥（如开启了飞书加签）"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
            </div>

            {/* DingTalk */}
            <div className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text)]">钉钉自定义机器人</span>
                <button
                  type="button"
                  disabled={dispatching !== null || !settings.dingtalkWebhookUrl.trim()}
                  onClick={() => void handleDispatch('dingtalk')}
                  className="text-[10.5px] font-semibold text-[var(--accent-text)] disabled:opacity-40"
                >
                  测试钉钉
                </button>
              </div>
              <input
                type={showSecrets ? 'text' : 'password'}
                data-testid="settings-push-dingtalk-url"
                value={settings.dingtalkWebhookUrl}
                onChange={(e) => patch({ dingtalkWebhookUrl: e.target.value })}
                placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
              <input
                type={showSecrets ? 'text' : 'password'}
                value={settings.dingtalkSecret}
                onChange={(e) => patch({ dingtalkSecret: e.target.value })}
                placeholder="可选加签密钥 SEC...（如开启了钉钉加签）"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
            </div>

            {/* WeCom */}
            <div className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text)]">企业微信群机器人</span>
                <button
                  type="button"
                  disabled={dispatching !== null || !settings.wecomWebhookUrl.trim()}
                  onClick={() => void handleDispatch('wecom')}
                  className="text-[10.5px] font-semibold text-[var(--accent-text)] disabled:opacity-40"
                >
                  测试企微
                </button>
              </div>
              <input
                type={showSecrets ? 'text' : 'password'}
                data-testid="settings-push-wecom-url"
                value={settings.wecomWebhookUrl}
                onChange={(e) => patch({ wecomWebhookUrl: e.target.value })}
                placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
            </div>

            {/* Custom Webhook + Optional PWA Deep Link Base */}
            <div className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text)]">通用 JSON Webhook</span>
                <button
                  type="button"
                  disabled={dispatching !== null || !settings.customWebhookUrl.trim()}
                  onClick={() => void handleDispatch('webhook')}
                  className="text-[10.5px] font-semibold text-[var(--accent-text)] disabled:opacity-40"
                >
                  测试 Webhook
                </button>
              </div>
              <input
                type={showSecrets ? 'text' : 'password'}
                value={settings.customWebhookUrl}
                onChange={(e) => patch({ customWebhookUrl: e.target.value })}
                placeholder="https://your-service.example.com/hooks/scholarpulse"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
              <input
                type={showSecrets ? 'text' : 'password'}
                value={settings.customWebhookSecret}
                onChange={(e) => patch({ customWebhookSecret: e.target.value })}
                placeholder="可选请求头 X-Webhook-Secret"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
              <input
                type="url"
                value={settings.pwaBaseUrl}
                onChange={(e) => patch({ pwaBaseUrl: e.target.value })}
                placeholder="可选：自部署 PWA 根链接（让远程卡片点击直达精读页）"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-2.5 py-1.5 text-xs text-[var(--text)]"
              />
            </div>
          </div>
        )}
      </div>

      {/* Action Buttons */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <button
          type="button"
          data-testid="settings-push-save-btn"
          disabled={saving}
          onClick={() => void handleSave()}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
          <span>{saving ? '保存中…' : '保存推送计划'}</span>
        </button>

        <button
          type="button"
          data-testid="settings-push-now-btn"
          disabled={dispatching !== null}
          onClick={() => void handleDispatch('now')}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--accent)]/45 bg-[var(--accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-text)] hover:opacity-90 disabled:opacity-50"
        >
          {dispatching === 'now' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Send className="w-3.5 h-3.5" />
          )}
          <span>{dispatching === 'now' ? '推送中…' : '立即推送今日简报'}</span>
        </button>

        <button
          type="button"
          data-testid="settings-push-test-btn"
          disabled={dispatching !== null}
          onClick={() => void handleDispatch('test')}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
        >
          {dispatching === 'test' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Bell className="w-3.5 h-3.5 text-[var(--accent)]" />
          )}
          <span>{dispatching === 'test' ? '测试中…' : '发送测试通知'}</span>
        </button>
      </div>

      {saveFeedback && (
        <div
          data-testid="settings-push-save-feedback"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600"
        >
          {saveFeedback}
        </div>
      )}

      {dispatchResult && (
        <div
          data-testid="settings-push-result"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-2.5 space-y-1.5 text-xs"
        >
          <div className="font-semibold text-[var(--text)]">
            {dispatchResult.totalAttempted === 0
              ? '未开启任何推送通道，请勾选「本机系统通知」或配置任意远程通道'
              : `推送完成：成功 ${dispatchResult.succeeded} / ${dispatchResult.totalAttempted}`}
          </div>
          {dispatchResult.results.map((r) => (
            <div
              key={r.channel}
              className={`flex items-start justify-between gap-2 text-[11px] ${
                r.ok ? 'text-emerald-600' : 'text-red-500'
              }`}
            >
              <span className="font-medium shrink-0">
                {r.ok ? '✓' : '✗'} {r.label}
              </span>
              <span className="text-right break-all">{r.message}</span>
            </div>
          ))}
        </div>
      )}

      {/* Optional Self-Hosted GitHub Actions Cloud Schedule Reference */}
      <details className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/30 px-3 py-2 text-[11px] text-[var(--text-muted)]">
        <summary className="cursor-pointer font-medium text-[var(--text-secondary)]">
          进阶：需要 24 小时云端无人值守推送？（GitHub Actions 免费托管指南）
        </summary>
        <div className="mt-2 space-y-1.5 leading-relaxed">
          <p>
            如果你希望即使手机关机也能在每天 08:30 / 20:30 自动同步多源并推送到群机器人，只需 Fork 本仓库并在 GitHub <strong>Settings → Secrets</strong> 配置以下任意环境变量即可自动生效：
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 font-mono text-[10.5px] text-[var(--text-secondary)]">
            <div>• NTFY_URL / NTFY_TOKEN</div>
            <div>• BARK_URL</div>
            <div>• FEISHU_WEBHOOK_URL / FEISHU_SECRET</div>
            <div>• DINGTALK_WEBHOOK_URL / DINGTALK_SECRET</div>
            <div>• WECOM_WEBHOOK_URL</div>
            <div>• WEBHOOK_URL / PWA_BASE_URL</div>
          </div>
        </div>
      </details>
    </section>
  );
}
