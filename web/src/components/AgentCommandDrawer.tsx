import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bookmark,
  Check,
  Cpu,
  GitBranch,
  Network,
  Plus,
  Rss,
  Settings,
  Settings2,
  Sparkles,
  Stethoscope,
  X,
} from 'lucide-react';
import type {
  ByokSettings,
  DeepLSettings,
  DisciplineId,
  ReaderPreferences,
  ReaderTheme,
} from '../types/paper';
import {
  DEFAULT_BYOK_SETTINGS,
  DEFAULT_DEEPL_SETTINGS,
  DEFAULT_READER_PREFS,
  getByokSettings,
  getDeepLSettings,
  getReaderPrefs,
  saveReaderPrefs,
  useLiveQuery,
} from '../lib/db';
import { applyTheme } from '../lib/theme';
import { localizeWorkspaceName, useAppLanguage } from '../lib/i18n';
import { requestFloatingAgent } from '../lib/agentUiBus';
import { hasLlmConfigured, isLocalLlmGatewayUrl } from '../lib/llmClient';
import {
  createDefaultFeedHttpAdapter,
  defaultWorkspaceRepository,
  extractPositiveTerms,
  fetchPapersForKeywordSubscription,
  getActiveWorkspaceId,
  getStudioRepositoryForWorkspace,
  setActiveWorkspaceId,
  subscribeActiveWorkspaceChanges,
  subscribeWorkspaceChanges,
  type SourceUpsertInput,
  type TopicUpsertInput,
  type WorkspaceIcon,
  type WorkspaceSnapshot,
} from '../studio';
import { saveCachedPapers } from '../lib/db';
import { invalidateDataClientCache } from '../lib/dataClient';
import { saveCustomSearchTemplates } from '../lib/customSearchTemplates';
import {
  CreateWorkspaceModal,
  type CreateWorkspaceFullInput,
} from './studio/CreateWorkspaceModal';

interface AgentCommandDrawerProps {
  open: boolean;
  onClose: () => void;
  onSyncedLive?: () => void;
  onSelectWorkspace?: (workspaceId: string) => void;
  onCreateWorkspace?: (input: { name: string; discipline: DisciplineId; icon?: WorkspaceIcon }) => Promise<void>;
  onCreateWorkspaceFull?: (input: CreateWorkspaceFullInput) => Promise<void>;
}

export function computeResearcherRank(params: {
  readCount: number;
  masteredNodes: number;
  bookmarkCount: number;
}): { level: number; xp: number; nextXp: number; progressPct: number; title: string } {
  const xp = params.readCount * 35 + params.masteredNodes * 20 + params.bookmarkCount * 10;
  const level = Math.floor(xp / 100) + 1;
  const levelStart = (level - 1) * 100;
  const inLevel = xp - levelStart;
  const titles = ['见习侦察员', '情报解析官', '前线研究员', '架构战术官', '领域架构师', '前沿指挥官'];
  const title = titles[Math.min(titles.length - 1, level - 1)];
  return {
    level,
    xp,
    nextXp: level * 100,
    progressPct: Math.min(100, Math.round((inLevel / 100) * 100)),
    title,
  };
}

function DisciplineIcon({ discipline }: { discipline: DisciplineId }) {
  if (discipline === 'medicine') return <Stethoscope className="w-4 h-4 text-emerald-400 shrink-0" />;
  if (discipline === 'github-radar') return <GitBranch className="w-4 h-4 text-violet-400 shrink-0" />;
  return <Cpu className="w-4 h-4 text-[var(--accent)] shrink-0" />;
}

function disciplineLabel(discipline: DisciplineId, isEn: boolean): string {
  if (discipline === 'medicine') return isEn ? 'Biomedical' : '生物医学';
  if (discipline === 'github-radar') return isEn ? 'GitHub Radar' : 'GitHub 雷达';
  return 'AI / CS';
}

/**
 * Clean left Workspace & Appearance Drawer (Slack/Notion mental model):
 * - Top: isolated discipline workspaces switcher + inline create workspace
 * - Middle: current workspace quick actions (sync & lab shortcut)
 * - Footer: engine status lights (DeepL / Agent / NMT) + 4-theme quick switcher
 * Zero duplication with BottomTabBar or the center '+' Agent sheet.
 */
export function AgentCommandDrawer({
  open,
  onClose,
  onSelectWorkspace,
  onCreateWorkspaceFull,
}: AgentCommandDrawerProps) {
  const navigate = useNavigate();
  const { lang, isEn, t, setLanguage } = useAppLanguage();
  const [workspacesSnap, setWorkspacesSnap] = useState<WorkspaceSnapshot | null>(null);
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string>(() => getActiveWorkspaceId());
  const [createModalOpen, setCreateModalOpen] = useState(false);

  const swipeRef = useRef<{ startX: number; active: boolean }>({ startX: 0, active: false });

  const prefs = useLiveQuery<ReaderPreferences>(() => getReaderPrefs(), [], DEFAULT_READER_PREFS);
  const byok = useLiveQuery<ByokSettings>(() => getByokSettings(), [], DEFAULT_BYOK_SETTINGS);
  const deepl = useLiveQuery<DeepLSettings>(() => getDeepLSettings(), [], DEFAULT_DEEPL_SETTINGS);

  useEffect(() => {
    let alive = true;
    void defaultWorkspaceRepository.loadWorkspaces().then((snap) => {
      if (alive) setWorkspacesSnap(snap);
    });
    const unsubWs = subscribeWorkspaceChanges((snap) => {
      if (alive) setWorkspacesSnap(snap);
    });
    const unsubActive = subscribeActiveWorkspaceChanges((wsId) => {
      if (alive) setActiveWorkspaceIdState(wsId);
    });
    return () => {
      alive = false;
      unsubWs();
      unsubActive();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open && !createModalOpen) return null;

  const handleSelectWorkspace = (wsId: string) => {
    if (onSelectWorkspace) {
      onSelectWorkspace(wsId);
    } else {
      setActiveWorkspaceId(wsId);
    }
    onClose();
  };

  const handleCreateFullSubmit = async (input: CreateWorkspaceFullInput) => {
    if (onCreateWorkspaceFull) {
      await onCreateWorkspaceFull(input);
      setCreateModalOpen(false);
      onClose();
      return;
    }

    const prevIds = new Set((workspacesSnap?.workspaces ?? []).map((w) => w.id));
    const res = await defaultWorkspaceRepository.execute({
      type: 'create_workspace',
      input: {
        name: input.name,
        discipline: input.discipline,
        icon: input.icon,
      },
    });
    if (!res.ok) {
      throw new Error(res.message);
    }
    setWorkspacesSnap(res.value);
    const created = res.value.workspaces.find((w) => !prevIds.has(w.id));
    if (created) {
      const studioRepo = getStudioRepositoryForWorkspace(created.id);
      const sources: SourceUpsertInput[] = [...input.selectedJournalSources];
      if (input.engines.includes('hf_daily')) {
        sources.push({
          id: `custom-hf-${created.id}`,
          name: 'HuggingFace Daily Papers',
          kind: 'hf_daily',
          enabled: true,
          authorityScore: 8.5,
          builtIn: false,
          config: { kind: 'hf_daily', limit: 40 },
        });
      }
      if (input.engines.includes('pubmed')) {
        sources.push({
          id: `custom-pubmed-${created.id}`,
          name: 'PubMed (NCBI 开放检索)',
          kind: 'pubmed_query',
          enabled: true,
          authorityScore: 9.4,
          builtIn: false,
          config: {
            kind: 'pubmed_query',
            query: input.subscriptions[0]?.query || 'clinical trial OR review',
            lookbackDays: 14,
            maxResults: 25,
          },
        });
      }
      if (input.engines.includes('europe_pmc')) {
        sources.push({
          id: `custom-epmc-${created.id}`,
          name: 'Europe PMC (开放医学全文库)',
          kind: 'europe_pmc',
          enabled: true,
          authorityScore: 9.2,
          builtIn: false,
          config: {
            kind: 'europe_pmc',
            query: input.subscriptions[0]?.query || 'clinical trial OR review',
            openAccessOnly: false,
            maxResults: 20,
          },
        });
      }
      if (input.engines.includes('biorxiv_medrxiv')) {
        sources.push({
          id: `custom-medrxiv-${created.id}`,
          name: 'medRxiv / bioRxiv 预印本',
          kind: 'biorxiv_medrxiv',
          enabled: true,
          authorityScore: 7.8,
          builtIn: false,
          config: {
            kind: 'biorxiv_medrxiv',
            server: 'medrxiv',
            categories: [],
            lookbackDays: 7,
            maxResults: 20,
          },
        });
      }
      if (input.engines.includes('arxiv')) {
        sources.push({
          id: `custom-arxiv-${created.id}`,
          name: 'arXiv 预印本',
          kind: 'arxiv_category',
          enabled: true,
          authorityScore: 8.2,
          builtIn: false,
          config: {
            kind: 'arxiv_category',
            categories: ['cs.AI', 'cs.LG', 'cs.CL'],
            maxResults: 25,
          },
        });
      }
      if (input.engines.includes('github')) {
        sources.push({
          id: `custom-gh-${created.id}`,
          name: 'GitHub 开源项目雷达',
          kind: 'github_trending',
          enabled: true,
          authorityScore: 8.6,
          builtIn: false,
          config: {
            kind: 'github_trending',
            since: 'daily',
            language: '',
            maxResults: 20,
          },
        });
      }
      if (input.engines.includes('hacker_news')) {
        sources.push({
          id: `custom-hn-${created.id}`,
          name: 'Hacker News 技术讨论',
          kind: 'hacker_news',
          enabled: true,
          authorityScore: 8.0,
          builtIn: false,
          config: {
            kind: 'hacker_news',
            minPoints: 45,
            maxResults: 25,
            keywords: input.subscriptions.flatMap((s) => (s.query ? extractPositiveTerms(s.query) : [])).slice(0, 10),
          },
        });
      }
      input.customExternalSources
        .filter((ext) => ext.mode === 'rss')
        .forEach((ext, idx) => {
          let host = `rss-${idx + 1}`;
          try {
            host = new URL(ext.url).hostname.replace(/^www\./, '');
          } catch {
            // keep fallback
          }
          sources.push({
            id: `custom-rss-${created.id}-${idx}`,
            name: ext.name || `RSS · ${host}`,
            kind: 'rss_feed',
            enabled: true,
            authorityScore: 8.8,
            builtIn: false,
            config: {
              kind: 'rss_feed',
              slug: host.replace(/[^a-z0-9]+/gi, '-').toLowerCase(),
              url: ext.url,
              itemType: 'paper',
              maxItems: 12,
              discipline: input.discipline,
            },
          });
        });

      const templates = input.customExternalSources.filter((ext) => ext.mode === 'search_template');
      if (templates.length > 0) {
        saveCustomSearchTemplates(
          created.id,
          templates.map((t) => ({
            id: t.id,
            name: t.name,
            urlTemplate: t.url,
            createdAt: Date.now(),
          })),
        );
      }

      const topics: TopicUpsertInput[] = input.subscriptions.map((sub) => {
        const terms = sub.query ? extractPositiveTerms(sub.query) : [];
        const label =
          sub.query ||
          (sub.authors[0] ? `作者:${sub.authors[0]}` : `期刊:${sub.journals[0] ?? '订阅'}`);
        return {
          label,
          keywords: terms.length > 0 ? terms : sub.query ? [sub.query.toLowerCase()] : [],
          query: sub.query || undefined,
          authors: sub.authors.length > 0 ? sub.authors : undefined,
          journals: sub.journals.length > 0 ? sub.journals : undefined,
          liveFetch: true,
          polarity: 'boost',
          weight: 4.2,
          color: 'cyan',
          pinned: true,
        };
      });

      await studioRepo.execute({
        type: 'import_bundle',
        bundle: { sources, topics },
        mode: 'replace',
      });
      await defaultWorkspaceRepository.execute({
        type: 'complete_onboarding',
        workspaceId: created.id,
        selectedSubfields: [],
        rankingPreset: input.rankingPreset,
      });
      setActiveWorkspaceId(created.id);

      // Kick off immediate live fetch for subscriptions in background
      const profile = await studioRepo.loadProfile();
      const http = createDefaultFeedHttpAdapter();
      const fetched: Array<{
        id: string;
        workspaceId: string;
        date: string;
        paper: Awaited<ReturnType<typeof fetchPapersForKeywordSubscription>>['items'][number];
        markdown: null;
        source: 'live_custom';
        updatedAt: number;
      }> = [];
      for (const topic of profile.topics.filter((item) => item.polarity === 'boost')) {
        const subRes = await fetchPapersForKeywordSubscription(topic, input.discipline, http, {
          maxPerSource: 10,
          timeoutMs: 12_000,
        });
        for (const p of subRes.items) {
          fetched.push({
            id: p.id,
            workspaceId: created.id,
            date: p.date,
            paper: p,
            markdown: null,
            source: 'live_custom',
            updatedAt: subRes.fetchedAt,
          });
        }
      }
      if (fetched.length > 0) {
        await saveCachedPapers(fetched);
        invalidateDataClientCache();
      }
    }
    setCreateModalOpen(false);
    onClose();
  };

  const handleThemeChange = (theme: ReaderTheme) => {
    applyTheme(theme);
    void saveReaderPrefs({ theme });
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    swipeRef.current = { startX: e.clientX, active: true };
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    if (!swipeRef.current.active) return;
    const dx = e.clientX - swipeRef.current.startX;
    swipeRef.current.active = false;
    if (dx < -56) onClose();
  };

  return (
    <>
    {open && (
    <div className="fixed inset-0 z-50 flex">
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="sp-backdrop-in fixed inset-0 bg-black/55 backdrop-blur-[2px]"
        aria-hidden="true"
      />

      {/* Drawer Panel */}
      <aside
        data-testid="agent-command-drawer"
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        className="sp-drawer-left relative z-10 flex h-full w-[82vw] max-w-[320px] flex-col border-r border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
          <div>
            <h2 className="text-sm font-bold tracking-tight">{t('科研空间', 'Workspaces')}</h2>
            <p className="text-[11px] text-[var(--text-muted)]">
              {t('数据、信源、实验与 Agent 权限完全隔离', 'Isolated data, sources, lab rules & agent policies')}
            </p>
          </div>
          <button
            type="button"
            data-testid="agent-drawer-close"
            onClick={onClose}
            aria-label={t('关闭侧边栏', 'Close drawer')}
            className="rounded-lg border border-[var(--border)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
          {/* Section 1: Workspace Switcher List */}
          <section className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {t('我的空间', 'Spaces')} ({workspacesSnap?.workspaces.length ?? 0})
              </span>
              <button
                type="button"
                data-testid="drawer-new-workspace-btn"
                onClick={() => setCreateModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-text)]"
              >
                <Plus className="w-3 h-3" />
                <span>{t('新建空间', 'New Space')}</span>
              </button>
            </div>

            <div className="space-y-1.5">
              {(workspacesSnap?.workspaces ?? []).map((ws) => {
                const isActive = ws.id === activeWorkspaceId;
                const displayName = localizeWorkspaceName(ws.id, ws.name, lang);
                return (
                  <div
                    key={ws.id}
                    className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-2 transition-colors ${
                      isActive
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface-muted)]/40 hover:border-[var(--accent)]/40'
                    }`}
                  >
                    <button
                      type="button"
                      data-testid={`drawer-workspace-${ws.id}`}
                      onClick={() => handleSelectWorkspace(ws.id)}
                      className="flex-1 flex items-center gap-2.5 min-w-0 text-left"
                    >
                      <DisciplineIcon discipline={ws.discipline} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-[var(--text)] truncate">
                            {displayName}
                          </span>
                          {isActive && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {disciplineLabel(ws.discipline, isEn)}
                          {!ws.onboardingCompleted ? t(' · 待引导', ' · Setup pending') : ''}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={t(`设置 ${displayName}`, `Configure ${displayName}`)}
                      title={t(`配置「${displayName}」`, `Configure ${displayName}`)}
                      onClick={() => {
                        if (!isActive) {
                          if (onSelectWorkspace) onSelectWorkspace(ws.id);
                          else setActiveWorkspaceId(ws.id);
                        }
                        onClose();
                        navigate('/space?tab=general');
                      }}
                      className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    >
                      <Settings2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Section 2: Direct Classic Navigation Hub (no bottom page-switcher needed) */}
          <section className="space-y-2">
            <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t('快捷导航', 'Quick Navigation')}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate('/space?tab=topics');
                }}
                className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/55 px-2.5 py-2 text-left text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Rss className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate">{t('信源与推荐', 'Sources & Feed')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate('/studio');
                }}
                className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/55 px-2.5 py-2 text-left text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate">{t('Agent 工作台', 'Agent Studio')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate('/map');
                }}
                className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/55 px-2.5 py-2 text-left text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Network className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate">{t('前置技能树', 'Prereq Tree')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate('/library');
                }}
                className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/55 px-2.5 py-2 text-left text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Bookmark className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate">{t('收藏与笔记', 'Library & Notes')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate('/settings');
                }}
                className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/55 px-2.5 py-2 text-left text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Settings className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate">{t('API 与设置', 'API & Settings')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  requestFloatingAgent({ state: 'half' });
                }}
                className="flex items-center gap-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-2 text-left text-xs font-semibold text-[var(--accent-text)]"
              >
                <Cpu className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t('唤起 Agent', 'Open Agent')}</span>
              </button>
            </div>
          </section>
        </div>

        {/* Footer: Engine Status Lights + Language Toggle + 4-Theme Quick Switcher */}
        <div className="border-t border-[var(--border)] bg-[var(--surface-muted)]/50 px-3 py-2.5 space-y-2 safe-pb">
          <div className="flex items-center justify-between gap-1 text-[10px] font-mono">
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[var(--text-secondary)]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${deepl.apiKey.trim() ? 'bg-emerald-400' : 'bg-slate-400'}`}
              />
              DeepL {deepl.apiKey.trim() ? 'ON' : 'OFF'}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[var(--text-secondary)]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${hasLlmConfigured(byok) ? 'bg-emerald-400' : 'bg-amber-400'}`}
              />
              {isLocalLlmGatewayUrl(byok.apiBaseUrl)
                ? 'Magpie ON'
                : `Agent ${hasLlmConfigured(byok) ? 'PRO' : 'LITE'}`}
            </span>
            <button
              type="button"
              data-testid="drawer-lang-toggle"
              onClick={() => void setLanguage(lang === 'en' ? 'zh' : 'en')}
              title={t('切换为英文界面', 'Switch to Chinese UI')}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/45 bg-[var(--accent-soft)] px-2 py-0.5 font-semibold text-[var(--accent-text)] hover:opacity-90"
            >
              {lang === 'en' ? 'EN → 中文' : '中文 → EN'}
            </button>
          </div>

          <div className="grid grid-cols-4 gap-1">
            {(
              [
                ['tactical', t('战术暗', 'Tactical')],
                ['light', t('亮色', 'Light')],
                ['sepia', t('护眼', 'Sepia')],
                ['oled', t('纯黑', 'OLED')],
              ] as const
            ).map(([themeId, label]) => (
              <button
                key={themeId}
                type="button"
                onClick={() => handleThemeChange(themeId)}
                className={`rounded-lg py-1.5 text-[11px] font-semibold border transition-colors ${
                  prefs.theme === themeId
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </aside>
    </div>
    )}
    <CreateWorkspaceModal
      open={createModalOpen}
      onClose={() => setCreateModalOpen(false)}
      onSubmit={handleCreateFullSubmit}
    />
    </>
  );
}
