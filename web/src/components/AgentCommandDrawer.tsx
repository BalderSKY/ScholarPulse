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
  defaultWorkspaceRepository,
  getActiveWorkspaceId,
  setActiveWorkspaceId,
  subscribeActiveWorkspaceChanges,
  subscribeWorkspaceChanges,
  type WorkspaceIcon,
  type WorkspaceSnapshot,
} from '../studio';

interface AgentCommandDrawerProps {
  open: boolean;
  onClose: () => void;
  onSyncedLive?: () => void;
  onSelectWorkspace?: (workspaceId: string) => void;
  onCreateWorkspace?: (input: { name: string; discipline: DisciplineId; icon?: WorkspaceIcon }) => Promise<void>;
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
  onCreateWorkspace,
}: AgentCommandDrawerProps) {
  const navigate = useNavigate();
  const { lang, isEn, t, setLanguage } = useAppLanguage();
  const [workspacesSnap, setWorkspacesSnap] = useState<WorkspaceSnapshot | null>(null);
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string>(() => getActiveWorkspaceId());
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDiscipline, setNewDiscipline] = useState<DisciplineId>('ai-cs');
  const [submitting, setSubmitting] = useState(false);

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
    if (!open) {
      setCreating(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSelectWorkspace = (wsId: string) => {
    if (onSelectWorkspace) {
      onSelectWorkspace(wsId);
    } else {
      setActiveWorkspaceId(wsId);
    }
    onClose();
  };

  const handleCreateSubmit = async () => {
    const trimmed = newName.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const icon: WorkspaceIcon =
        newDiscipline === 'medicine'
          ? 'stethoscope'
          : newDiscipline === 'github-radar'
            ? 'github'
            : 'cpu';
      if (onCreateWorkspace) {
        await onCreateWorkspace({ name: trimmed, discipline: newDiscipline, icon });
      } else {
        const res = await defaultWorkspaceRepository.execute({
          type: 'create_workspace',
          input: { name: trimmed, discipline: newDiscipline, icon },
        });
        if (res.ok) {
          setWorkspacesSnap(res.value);
          const created = res.value.workspaces[res.value.workspaces.length - 1];
          if (created) setActiveWorkspaceId(created.id);
        }
      }
      setNewName('');
      setCreating(false);
      onClose();
    } finally {
      setSubmitting(false);
    }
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
                onClick={() => setCreating((v) => !v)}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-text)]"
              >
                <Plus className="w-3 h-3" />
                <span>{t('新建空间', 'New Space')}</span>
              </button>
            </div>

            {creating && (
              <div className="rounded-xl border border-[var(--accent)]/40 bg-[var(--surface-muted)]/70 p-2.5 space-y-2">
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={t('空间名称（如：心血管顶刊 / Rust 系统）', 'Space name (e.g. Cardiology / Rust Systems)')}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--text)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      ['ai-cs', 'AI / CS'],
                      ['github-radar', 'GitHub'],
                      ['medicine', t('生物医学', 'Biomed')],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setNewDiscipline(id)}
                      className={`rounded-lg py-1 text-[11px] font-medium border ${
                        newDiscipline === id
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCreating(false)}
                    className="rounded-lg px-2.5 py-1 text-[11px] text-[var(--text-muted)]"
                  >
                    {t('取消', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={!newName.trim() || submitting}
                    onClick={() => void handleCreateSubmit()}
                    className="rounded-lg bg-[var(--accent)] px-3 py-1 text-[11px] font-semibold text-[var(--btn-accent-text)] disabled:opacity-40"
                  >
                    {submitting ? t('创建中…', 'Creating…') : t('创建并切换', 'Create & Switch')}
                  </button>
                </div>
              </div>
            )}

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
  );
}
