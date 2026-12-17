import { lazy, Suspense, useEffect } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import {
  DEFAULT_BYOK_SETTINGS,
  getByokSettings,
  getDailyPushSettings,
  getReaderPrefs,
  saveByokSettings,
  saveDailyPushSettings,
  saveReaderPrefs,
} from './lib/db';
import {
  buildDailyBriefingPayload,
  dispatchDailyPush,
  isDueForInAppCatchupPush,
  syncNativeDailyPushSchedule,
} from './lib/dailyPush';
import { fetchIndexManifest } from './lib/dataClient';
import { getLocalTodayIsoDate } from './lib/hfLiveClient';
import {
  DEFAULT_MAGPIE_BASE_URL,
  fetchAvailableModels,
  pickPreferredMagpieModel,
} from './lib/llmClient';
import { isNativeLocalLlmProxyAvailable } from './lib/nativeBridge';
import { applyLanguage, getInitialLanguage, normalizeAppLanguage } from './lib/i18n';
import { applyTheme, getInitialTheme } from './lib/theme';
import { FeedPage } from './pages/FeedPage';
import { FloatingAgentWindow } from './components/FloatingAgentWindow';

// WHY: Code-split heavy secondary routes (Reader KaTeX/Markdown, Studio, Settings, Map, Library)
// out of the initial bundle so cold start on Android WebView parses ~50% less JS before first paint.
const ReaderPage = lazy(() => import('./pages/ReaderPage').then((m) => ({ default: m.ReaderPage })));
const LibraryPage = lazy(() => import('./pages/LibraryPage').then((m) => ({ default: m.LibraryPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const LearningMapPage = lazy(() => import('./pages/LearningMapPage').then((m) => ({ default: m.LearningMapPage })));
const StudioPage = lazy(() => import('./pages/StudioPage').then((m) => ({ default: m.StudioPage })));
const WorkspaceConfigPage = lazy(() =>
  import('./pages/WorkspaceConfigPage').then((m) => ({ default: m.WorkspaceConfigPage })),
);

function RouteLoadingFallback() {
  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] px-4 pt-16 max-w-2xl mx-auto space-y-3">
      <div className="h-8 w-2/3 rounded-lg bg-[var(--surface)]" />
      <div className="h-32 rounded-xl bg-[var(--surface)]" />
      <div className="h-48 rounded-xl bg-[var(--surface)]" />
    </div>
  );
}

export function App() {
  useEffect(() => {
    applyTheme(getInitialTheme());
    applyLanguage(getInitialLanguage());
    void getReaderPrefs().then((prefs) => {
      applyLanguage(normalizeAppLanguage(prefs.language));
      const migrationKey = 'scholarpulse_theme_migrated_light_v1';
      let migrated = false;
      try {
        migrated = localStorage.getItem(migrationKey) === '1';
      } catch {
        // ignore
      }
      if (!migrated) {
        try {
          localStorage.setItem(migrationKey, '1');
        } catch {
          // ignore
        }
        if (prefs.theme === 'tactical') {
          applyTheme('light');
          void saveReaderPrefs({ theme: 'light' });
          return;
        }
      }
      applyTheme(prefs.theme);
    });

    // Sync Daily Push native alarm schedule & run gentle single-fire in-app catchup when due
    void getDailyPushSettings().then(async (pushCfg) => {
      if (!pushCfg.enabled) return;
      const todayIso = getLocalTodayIsoDate();
      let preview: { title?: string; body?: string } | undefined;
      try {
        const wsId = pushCfg.workspaceId === 'all' ? undefined : pushCfg.workspaceId;
        const manifest = await fetchIndexManifest(false, wsId);
        const briefing = buildDailyBriefingPayload(
          manifest.recent_papers ?? [],
          pushCfg,
          todayIso,
        );
        preview = { title: briefing.title, body: briefing.body };
        if (isDueForInAppCatchupPush(pushCfg, todayIso)) {
          const summary = await dispatchDailyPush(briefing, pushCfg);
          if (summary.succeeded > 0) {
            await saveDailyPushSettings({
              lastPushedAt: Date.now(),
              lastPushedDay: todayIso,
            });
          }
        }
      } catch {
        // Keep schedule synced even if offline manifest lookup fails
      }
      syncNativeDailyPushSchedule(pushCfg, preview);
    });

    // Auto-connect local Magpie gateway on Android shell when BYOK is still untouched default
    if (isNativeLocalLlmProxyAvailable()) {
      void getByokSettings().then(async (cfg) => {
        if (cfg.apiKey.trim() || cfg.apiBaseUrl !== DEFAULT_BYOK_SETTINGS.apiBaseUrl) {
          return;
        }
        try {
          const models = await fetchAvailableModels(
            { apiBaseUrl: DEFAULT_MAGPIE_BASE_URL, apiKey: '' },
            { timeoutMs: 2500 },
          );
          if (models.length > 0) {
            await saveByokSettings({
              apiBaseUrl: DEFAULT_MAGPIE_BASE_URL,
              apiKey: '',
              model: pickPreferredMagpieModel(models),
            });
          }
        } catch {
          // Magpie not reachable right now -> remain silently in LITE mode
        }
      });
    }
  }, []);

  return (
    <HashRouter>
      <Suspense fallback={<RouteLoadingFallback />}>
        <Routes>
          <Route path="/" element={<FeedPage />} />
          <Route path="/paper/:id" element={<ReaderPage />} />
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/map" element={<LearningMapPage />} />
          <Route path="/studio" element={<StudioPage />} />
          <Route path="/space" element={<WorkspaceConfigPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <FloatingAgentWindow />
    </HashRouter>
  );
}
