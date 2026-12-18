import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowDown,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  FileText,
  KeyRound,
  Loader2,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  Minimize2,
  Pencil,
  Pin,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type { ByokSettings, ChatMessage } from '../types/paper';
import { DEFAULT_BYOK_SETTINGS, getByokSettings, saveByokSettings, useLiveQuery } from '../lib/db';
import {
  fetchAvailableModels,
  getCachedAvailableModels,
  groupGatewayModels,
  hasLlmConfigured,
  streamChatCompletion,
  type GatewayModelInfo,
} from '../lib/llmClient';
import { buildPaperSystemPrompt } from '../lib/chatStream';
import { peekCachedPaperDetail } from '../lib/dataClient';
import { copyTextToClipboard, downloadTextFile } from '../lib/exportMarkdown';
import { getLocalTodayIsoDate } from '../lib/hfLiveClient';
import { hapticSuccess, hapticTap } from '../lib/haptics';
import {
  CHAT_PERSONA_PRESETS,
  createNewSessionId,
  deleteChatSession,
  formatSessionExportMarkdown,
  listWorkspaceChatSessions,
  loadSessionMessages,
  persistSessionMessages,
  renameChatSession,
  truncateMessagesBefore,
  type ChatSessionMeta,
  type ChatWindowMode,
} from '../lib/chatSessions';
import {
  defaultWorkspaceRepository,
  getActiveWorkspaceId,
  getLabRepositoryForWorkspace,
  getNotesRepositoryForWorkspace,
  subscribeActiveWorkspaceChanges,
  subscribeWorkspaceChanges,
  undoStudioPatchById,
  type AgentApprovalRequest,
  type AgentApprovalResolution,
  type DeclarativeUiBlock,
  type WorkspaceSnapshot,
} from '../studio';
import {
  dispatchAgentUiCommand,
  subscribeAgentContext,
  subscribeAgentUiCommands,
  subscribeFloatingAgentRequests,
  type AgentUiCommand,
  type AgentViewportContext,
  type FloatingAgentState,
} from '../lib/agentUiBus';
import {
  MAX_AGENT_STEPS,
  runUnifiedAgentTurn,
  type AgentTraceStep,
} from '../lib/unifiedAgent';
import { DeclarativeUiRenderer } from './DeclarativeUiRenderer';
import { AgentSkillBubbleBoard } from './AgentSkillBubbleBoard';
import {
  buildAgentSkillCatalog,
  resolveSkillExecution,
  type AgentSkillBubble,
  type SkillCategoryId,
} from '../lib/agentSkillCatalog';
import {
  computeDrawerDragPreview,
  computeKeyboardSafeDrawerMetrics,
  resolveTargetHalfHeightVh,
  shouldSubmitOnEnterKey,
  type DrawerSnapZone,
} from '../lib/chatWindowGestures';
import { ChatMessageBody } from './ChatMessageBody';
import { useAppLanguage } from '../lib/i18n';

interface AgentChatEntry extends ChatMessage {
  steps?: AgentTraceStep[];
  uiActions?: AgentUiCommand[];
  uiBlocks?: DeclarativeUiBlock[];
}

function formatMessageTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatRelativeSessionTime(ts: number): string {
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay}天前`;
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

function TraceCard({ steps }: { steps: AgentTraceStep[] }) {
  const [open, setOpen] = useState(false);
  if (steps.length === 0) return null;

  const doneCount = steps.filter((s) => s.status === 'done').length;
  const running = steps.find((s) => s.status === 'running');

  return (
    <div
      data-testid="agent-tool-trace"
      className="mb-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)]/85 overflow-hidden text-[11px]"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--surface-muted)]/50 transition-colors"
      >
        <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-[var(--accent-text)] truncate">
          {running ? (
            <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)] shrink-0" />
          ) : (
            <Terminal className="w-3 h-3 text-[var(--accent)] shrink-0" />
          )}
          <span className="truncate">
            {running
              ? `Step ${running.step}/${MAX_AGENT_STEPS} · ${running.tool ?? '思考中'}`
              : `已执行 ${doneCount} 步工具调用`}
          </span>
        </span>
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
        )}
      </button>

      {open && (
        <div className="border-t border-[var(--border)] px-2.5 py-2 space-y-1.5 max-h-48 overflow-y-auto">
          {steps.map((s) => (
            <div key={s.id} className="space-y-0.5 text-[10.5px]">
              <div className="flex items-center gap-1.5 font-mono">
                {s.status === 'running' ? (
                  <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)] shrink-0" />
                ) : s.status === 'done' ? (
                  <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                ) : (
                  <X className="w-3 h-3 text-red-400 shrink-0" />
                )}
                <Wrench className="w-2.5 h-2.5 text-[var(--text-muted)] shrink-0" />
                <span className="font-bold text-[var(--text)]">{s.tool}</span>
                {s.argsSummary && (
                  <span className="text-[var(--text-muted)] truncate">({s.argsSummary})</span>
                )}
              </div>
              <p className="pl-4 text-[var(--text-secondary)] leading-snug">{s.thought}</p>
              {s.observation && (
                <p className="pl-4 font-mono text-[10px] text-[var(--text-muted)] line-clamp-3 whitespace-pre-wrap">
                  → {s.observation}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function FloatingAgentWindow() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useAppLanguage();

  const [winState, setWinState] = useState<FloatingAgentState>('collapsed');
  const [halfHeightVh, setHalfHeightVh] = useState<number>(56);
  const [vpState, setVpState] = useState(() => {
    if (typeof window === 'undefined') {
      return { vvH: 800, lvH: 800, offsetTop: 0 };
    }
    const vv = window.visualViewport;
    return {
      vvH: vv?.height ?? window.innerHeight,
      lvH: window.innerHeight,
      offsetTop: vv?.offsetTop ?? 0,
    };
  });
  const [dragPreview, setDragPreview] = useState<{
    snapZone: DrawerSnapZone;
    label: string;
    nextVh: number;
  } | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const drawerDragRef = useRef<{
    pointerId: number;
    startY: number;
    startHeightPx: number;
    wasExpanded: boolean;
    lastClientY: number;
    lastTs: number;
    velocityDownPxPerMs: number;
    lastVh?: number;
    lastPx?: number;
    lastZone?: DrawerSnapZone;
    moved: boolean;
  } | null>(null);
  const lastHandleTapRef = useRef<number>(0);
  const isComposingRef = useRef<boolean>(false);
  const [orbSide, setOrbSide] = useState<'right' | 'left'>('right');
  const [orbBottom, setOrbBottom] = useState<number>(80);
  const orbDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origBottom: number;
    lastBottom?: number;
    moved: boolean;
  } | null>(null);

  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string>(() => getActiveWorkspaceId());
  const [workspacesSnap, setWorkspacesSnap] = useState<WorkspaceSnapshot | null>(null);
  const [viewportCtx, setViewportCtx] = useState<AgentViewportContext>({ route: '/' });

  // Multi-session & Chat App state
  const [chatMode, setChatMode] = useState<ChatWindowMode>('agent');
  const [sessions, setSessions] = useState<ChatSessionMeta[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>(() => createNewSessionId());
  const [sessionsDrawerOpen, setSessionsDrawerOpen] = useState(false);
  const [sessionSearch, setSessionSearch] = useState('');
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Persona / system prompt & paper context attachment
  const [personaPanelOpen, setPersonaPanelOpen] = useState(false);
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>('research');
  const [customSystemPrompt, setCustomSystemPrompt] = useState('');
  const [attachPaperCtx, setAttachPaperCtx] = useState(true);

  const [entries, setEntries] = useState<AgentChatEntry[]>([]);
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [streamingEntryId, setStreamingEntryId] = useState<string | null>(null);
  const [liveSteps, setLiveSteps] = useState<AgentTraceStep[]>([]);
  const [undonePatches, setUndonePatches] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedNoteIds, setSavedNoteIds] = useState<Record<string, boolean>>({});
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [pendingApproval, setPendingApproval] = useState<{
    request: AgentApprovalRequest;
    resolve: (res: AgentApprovalResolution) => void;
  } | null>(null);
  const pendingApprovalRef = useRef<{
    request: AgentApprovalRequest;
    resolve: (res: AgentApprovalResolution) => void;
  } | null>(null);
  pendingApprovalRef.current = pendingApproval;

  const [pinnedEntryIds, setPinnedEntryIds] = useState<Record<string, boolean>>({});

  // Game-style long-press Send Skill Bubble Board state
  const [skillBoardOpen, setSkillBoardOpen] = useState(false);
  const [skillBoardCategory, setSkillBoardCategory] = useState<SkillCategoryId>('recommended');
  const [isChargingLongPress, setIsChargingLongPress] = useState(false);
  const [isLongPressDragging, setIsLongPressDragging] = useState(false);
  const [hoveredSkillId, setHoveredSkillId] = useState<string | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const lastLongPressOpenAtRef = useRef<number>(0);
  const hoveredSkillIdRef = useRef<string | null>(null);
  const suppressNextSendClickRef = useRef(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [gatewayModels, setGatewayModels] = useState<GatewayModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelGroupFilter, setModelGroupFilter] = useState<string>('全部');
  const [modelSearch, setModelSearch] = useState('');

  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const isNearBottomRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const sessionsRef = useRef<ChatSessionMeta[]>(sessions);
  sessionsRef.current = sessions;
  const activeSessionIdRef = useRef<string>(activeSessionId);
  activeSessionIdRef.current = activeSessionId;

  const byok = useLiveQuery<ByokSettings>(() => getByokSettings(), [], DEFAULT_BYOK_SETTINGS);
  const hasKey = hasLlmConfigured(byok);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 2200);
  }, []);

  const loadGatewayModels = useCallback(
    async (force = false) => {
      if (!hasLlmConfigured(byok)) return;
      if (!force) {
        const cached = getCachedAvailableModels(byok.apiBaseUrl);
        if (cached.length > 0) {
          setGatewayModels(cached);
          setModelsError(null);
          return;
        }
      }
      setLoadingModels(true);
      setModelsError(null);
      try {
        const list = await fetchAvailableModels(byok, { timeoutMs: 8000 });
        setGatewayModels(list);
        if (list.length === 0) {
          setModelsError('当前接口未返回可选模型列表，可在「设置」手动填写 Model Name');
        }
      } catch (err) {
        setModelsError(err instanceof Error ? err.message : '拉取模型列表失败');
      } finally {
        setLoadingModels(false);
      }
    },
    [byok],
  );

  useEffect(() => {
    if (modelPickerOpen && hasKey) {
      void loadGatewayModels(false);
    }
  }, [modelPickerOpen, hasKey, loadGatewayModels]);

  const modelGroups = useMemo(() => groupGatewayModels(gatewayModels), [gatewayModels]);
  const activeModelInfo = useMemo(
    () => gatewayModels.find((m) => m.id === byok.model.trim()) ?? null,
    [gatewayModels, byok.model],
  );
  const filteredGatewayModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return gatewayModels.filter((m) => {
      if (modelGroupFilter !== '全部' && m.providerGroup !== modelGroupFilter) return false;
      if (!q) return true;
      const text = `${m.displayName} ${m.id} ${m.providerGroup} ${m.isFree ? 'free 免费' : ''}`.toLowerCase();
      return q.split(/\s+/).every((t) => text.includes(t));
    });
  }, [gatewayModels, modelGroupFilter, modelSearch]);

  const handleQuickSwitchModel = async (modelId: string) => {
    hapticTap(8);
    await saveByokSettings({ ...byok, model: modelId });
    setModelPickerOpen(false);
    showToast(`已切换模型：${modelId.split('/').pop() ?? modelId}`);
  };

  // Subscribe to workspace registry & active workspace changes
  useEffect(() => {
    let alive = true;
    void defaultWorkspaceRepository.loadWorkspaces().then((snap) => {
      if (alive) setWorkspacesSnap(snap);
    });
    const unsubWs = subscribeWorkspaceChanges((snap) => {
      if (alive) setWorkspacesSnap(snap);
    });
    const unsubActive = subscribeActiveWorkspaceChanges((wsId) => {
      if (alive) {
        if (pendingApprovalRef.current) {
          pendingApprovalRef.current.resolve('deny');
          setPendingApproval(null);
        }
        abortRef.current?.abort();
        setActiveWorkspaceIdState(wsId);
      }
    });
    return () => {
      alive = false;
      unsubWs();
      unsubActive();
    };
  }, []);

  // Load workspace sessions & active session messages
  useEffect(() => {
    let alive = true;
    void listWorkspaceChatSessions(activeWorkspaceId, 'ai-cs').then(async (list) => {
      if (!alive) return;
      setSessions(list);
      if (list.length > 0) {
        const latest = list[0];
        setActiveSessionId(latest.id);
        const msgs = await loadSessionMessages(activeWorkspaceId, latest.id);
        if (alive) {
          setEntries(msgs);
        }
      } else {
        setActiveSessionId(createNewSessionId());
        setEntries([]);
      }
    });
    return () => {
      alive = false;
    };
  }, [activeWorkspaceId]);

  // Subscribe to viewport context
  useEffect(() => {
    return subscribeAgentContext(setViewportCtx);
  }, []);

  // Global navigation handler for Agent UI commands
  useEffect(() => {
    return subscribeAgentUiCommands((cmd) => {
      if (cmd.type === 'open_paper') {
        navigate(`/paper/${encodeURIComponent(cmd.paperId)}`);
      } else if (cmd.type === 'open_map') {
        const params = new URLSearchParams();
        if (cmd.paperId) params.set('paperId', cmd.paperId);
        if (cmd.topic) params.set('topic', cmd.topic);
        const qs = params.toString();
        navigate(qs ? `/map?${qs}` : '/map');
      } else if (cmd.type === 'navigate') {
        navigate(cmd.path);
      } else if (cmd.type === 'feed_control' && location.pathname !== '/') {
        navigate('/');
      }
    });
  }, [navigate, location.pathname]);

  // Escape key collapses floating window (or closes popovers first)
  useEffect(() => {
    if (winState === 'collapsed') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (sessionsDrawerOpen) {
          setSessionsDrawerOpen(false);
        } else if (modelPickerOpen) {
          setModelPickerOpen(false);
        } else if (personaPanelOpen) {
          setPersonaPanelOpen(false);
        } else {
          setWinState('collapsed');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [winState, sessionsDrawerOpen, modelPickerOpen, personaPanelOpen]);

  // Track visualViewport for real Android/iOS IME soft-keyboard adaptation
  const drawerMetrics = useMemo(
    () =>
      computeKeyboardSafeDrawerMetrics({
        winState,
        halfHeightVh,
        visualViewportHeight: vpState.vvH,
        layoutViewportHeight: vpState.lvH,
        offsetTop: vpState.offsetTop,
      }),
    [winState, halfHeightVh, vpState],
  );
  const prevKeyboardOpenRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncViewport = () => {
      const vv = window.visualViewport;
      setVpState({
        vvH: vv?.height ?? window.innerHeight,
        lvH: window.innerHeight,
        offsetTop: vv?.offsetTop ?? 0,
      });
    };
    syncViewport();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);
    window.addEventListener('resize', syncViewport);
    return () => {
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
      window.removeEventListener('resize', syncViewport);
    };
  }, []);

  useEffect(() => {
    const nowOpen = drawerMetrics.keyboardOpen;
    if (nowOpen && !prevKeyboardOpenRef.current && winState !== 'collapsed') {
      // Soft keyboard just opened: close competing popovers & keep latest message visible
      setSessionsDrawerOpen(false);
      setModelPickerOpen(false);
      setPersonaPanelOpen(false);
      if (isNearBottomRef.current) {
        requestAnimationFrame(() => {
          if (listRef.current) {
            listRef.current.scrollTop = listRef.current.scrollHeight;
          }
        });
        window.setTimeout(() => {
          if (listRef.current && isNearBottomRef.current) {
            listRef.current.scrollTop = listRef.current.scrollHeight;
          }
        }, 180);
      }
    }
    prevKeyboardOpenRef.current = nowOpen;
  }, [drawerMetrics.keyboardOpen, winState]);

  // Smart sticky scroll: follow output only if user hasn't scrolled up to read history
  useEffect(() => {
    if (winState !== 'collapsed' && listRef.current && isNearBottomRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [entries, liveSteps, winState, drawerMetrics.heightPx]);

  // Auto-grow multiline composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(120, Math.max(36, el.scrollHeight))}px`;
  }, [input, winState]);

  const handleListScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distFromBottom < 80;
    isNearBottomRef.current = nearBottom;
    setShowScrollBottom(!nearBottom && entries.length > 0);
  };

  const scrollToBottom = () => {
    const el = listRef.current;
    if (!el) return;
    isNearBottomRef.current = true;
    setShowScrollBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const persistCurrent = useCallback(
    async (next: AgentChatEntry[], modeOverride?: ChatWindowMode) => {
      const updated = await persistSessionMessages({
        workspaceId: activeWorkspaceId,
        sessionId: activeSessionIdRef.current,
        messages: next.map((e) => ({
          id: e.id,
          role: e.role,
          content: e.content,
          reasoning: e.reasoning,
          model: e.model,
          mode: e.mode,
          createdAt: e.createdAt,
        })),
        mode: modeOverride ?? chatMode,
        existingSessions: sessionsRef.current,
        paperId: viewportCtx.activePaperId ?? null,
        paperTitle: viewportCtx.activePaperTitle ?? null,
      });
      setSessions(updated);
    },
    [activeWorkspaceId, chatMode, viewportCtx.activePaperId, viewportCtx.activePaperTitle],
  );

  const handleStop = () => {
    if (pendingApprovalRef.current) {
      pendingApprovalRef.current.resolve('deny');
      setPendingApproval(null);
    }
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setStreamingEntryId(null);
  };

  const handleResolveApproval = (resolution: AgentApprovalResolution) => {
    if (!pendingApprovalRef.current) return;
    const { resolve } = pendingApprovalRef.current;
    setPendingApproval(null);
    resolve(resolution);
  };

  const activePersona = useMemo(
    () => CHAT_PERSONA_PRESETS.find((p) => p.id === selectedPersonaId) ?? CHAT_PERSONA_PRESETS[0],
    [selectedPersonaId],
  );

  const executeTurn = useCallback(
    async (
      prompt: string,
      baseHistory: AgentChatEntry[],
      modeOverride?: ChatWindowMode,
    ) => {
      const effectiveMode: ChatWindowMode = modeOverride ?? chatMode;
      const userEntry: AgentChatEntry = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: prompt,
        createdAt: Date.now(),
      };
      const nextWithUser = [...baseHistory, userEntry];
      isNearBottomRef.current = true;
      setEntries(nextWithUser);
      void persistCurrent(nextWithUser, effectiveMode);

      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(true);
      setLiveSteps([]);

      // ---- MODE A: Direct Streaming Chat App Mode ----
      if (effectiveMode === 'chat' && hasLlmConfigured(byok)) {
        const assistantId = `a-${Date.now()}`;
        const modelUsed = byok.model.trim() || 'gpt-4o-mini';
        const initialAssistant: AgentChatEntry = {
          id: assistantId,
          role: 'assistant',
          content: '',
          reasoning: '',
          model: modelUsed,
          mode: 'stream_chat',
          createdAt: Date.now(),
        };
        setStreamingEntryId(assistantId);
        setEntries([...nextWithUser, initialAssistant]);

        let accContent = '';
        let accReasoning = '';

        try {
          let systemPrompt = customSystemPrompt.trim() || activePersona.systemPrompt;
          if (attachPaperCtx && location.pathname.startsWith('/paper/') && viewportCtx.activePaperId) {
            const detail = await peekCachedPaperDetail(viewportCtx.activePaperId).catch(() => null);
            if (detail) {
              systemPrompt = `${systemPrompt}\n\n${buildPaperSystemPrompt(detail.paper, detail.markdown, prompt)}`;
            }
          }

          const chatHistoryWindow = nextWithUser.slice(-16).map((m) => ({
            role: m.role,
            content: m.content,
          }));

          await streamChatCompletion({
            config: byok,
            temperature: activePersona.temperature,
            signal: controller.signal,
            messages: [
              { role: 'system', content: systemPrompt },
              ...chatHistoryWindow,
            ],
            onToken(chunk) {
              accContent += chunk;
              setEntries((prev) =>
                prev.map((item) =>
                  item.id === assistantId ? { ...item, content: accContent } : item,
                ),
              );
            },
            onReasoning(chunk) {
              accReasoning += chunk;
              setEntries((prev) =>
                prev.map((item) =>
                  item.id === assistantId ? { ...item, reasoning: accReasoning } : item,
                ),
              );
            },
          });

          hapticSuccess();
          const finalAssistant: AgentChatEntry = {
            ...initialAssistant,
            content: accContent.trim() ? accContent : '（模型返回空响应）',
            reasoning: accReasoning || undefined,
          };
          const finalEntries = [...nextWithUser, finalAssistant];
          setEntries(finalEntries);
          void persistCurrent(finalEntries, 'chat');
        } catch (err) {
          const isAbort = err instanceof Error && err.name === 'AbortError';
          const finalAssistant: AgentChatEntry = {
            ...initialAssistant,
            content: isAbort
              ? accContent.trim()
                ? `${accContent}\n\n*(已停止生成)*`
                : '已停止生成。'
              : accContent.trim()
                ? `${accContent}\n\n*(流式中断：${err instanceof Error ? err.message : '未知错误'})*`
                : `请求失败：${err instanceof Error ? err.message : '未知错误'}`,
            reasoning: accReasoning || undefined,
          };
          const finalEntries = [...nextWithUser, finalAssistant];
          setEntries(finalEntries);
          void persistCurrent(finalEntries, 'chat');
        } finally {
          setStreamingEntryId(null);
          setRunning(false);
          abortRef.current = null;
        }
        return;
      }

      // ---- MODE B: Unified Research Agent (ReAct + 18 Tools / LITE offline) ----
      try {
        const wsRec = workspacesSnap?.workspaces.find((w) => w.id === activeWorkspaceId);
        const result = await runUnifiedAgentTurn({
          userPrompt: prompt,
          history: nextWithUser.slice(-10).map((m) => ({ role: m.role, content: m.content })),
          workspaceId: activeWorkspaceId,
          workspaceName: wsRec?.name,
          discipline: wsRec?.discipline,
          permissionPolicy: wsRec?.permissionPolicy,
          onRequestApproval: (request) =>
            new Promise<AgentApprovalResolution>((resolve) => {
              setPendingApproval({ request, resolve });
            }),
          signal: controller.signal,
          onStep: (steps) => setLiveSteps(steps),
        });

        hapticSuccess();
        const assistantEntry: AgentChatEntry = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: result.answer,
          steps: result.steps,
          uiActions: result.uiActions,
          uiBlocks: result.uiBlocks,
          mode: result.mode,
          model: result.mode === 'react_byok' ? byok.model.trim() : 'LITE',
          createdAt: Date.now(),
        };
        const finalEntries = [...nextWithUser, assistantEntry];
        setEntries(finalEntries);
        void persistCurrent(finalEntries, 'agent');
      } catch (err) {
        const msg =
          err instanceof Error && err.name === 'AbortError'
            ? '已手动停止本次 Agent 执行。'
            : `执行遇到异常：${err instanceof Error ? err.message : '未知错误'}`;
        const errEntry: AgentChatEntry = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: msg,
          steps: liveSteps,
          createdAt: Date.now(),
        };
        const finalEntries = [...nextWithUser, errEntry];
        setEntries(finalEntries);
        void persistCurrent(finalEntries, 'agent');
      } finally {
        setPendingApproval(null);
        setRunning(false);
        setLiveSteps([]);
        abortRef.current = null;
      }
    },
    [
      activePersona,
      activeWorkspaceId,
      attachPaperCtx,
      byok,
      chatMode,
      customSystemPrompt,
      liveSteps,
      location.pathname,
      persistCurrent,
      viewportCtx.activePaperId,
      workspacesSnap,
    ],
  );

  const handleSend = useCallback(
    async (rawPrompt?: string, modeOverride?: ChatWindowMode) => {
      const prompt = (rawPrompt ?? input).trim();
      if (!prompt || running) return;
      hapticTap(8);
      setInput('');
      setSkillBoardOpen(false);
      if (winState === 'collapsed') setWinState('half');
      await executeTurn(prompt, entries, modeOverride);
    },
    [entries, executeTurn, input, running, winState],
  );

  const skillCatalog = useMemo(
    () => buildAgentSkillCatalog(viewportCtx, chatMode),
    [viewportCtx, chatMode],
  );

  const handleSelectSkillBubble = useCallback(
    (skill: AgentSkillBubble) => {
      hapticTap(10);
      setSkillBoardOpen(false);
      setIsChargingLongPress(false);
      setIsLongPressDragging(false);
      setHoveredSkillId(null);
      hoveredSkillIdRef.current = null;

      let targetMode: ChatWindowMode | undefined;
      if (skill.requiresAgentMode && chatMode !== 'agent') {
        setChatMode('agent');
        targetMode = 'agent';
      }

      const exec = resolveSkillExecution(skill, input);
      if (exec.mode === 'send') {
        if (targetMode === 'agent') {
          showToast(`已切至 Agent 模式施放「${skill.emoji} ${skill.label}」`);
        }
        void handleSend(exec.text, targetMode);
      } else {
        setInput(exec.text);
        showToast(`已填入「${skill.emoji} ${skill.label}」模板，补齐关键词后点发送`);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(exec.text.length, exec.text.length);
          }
        });
      }
    },
    [chatMode, handleSend, input, showToast],
  );

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    setIsChargingLongPress(false);
  }, []);

  useEffect(() => {
    return () => {
      clearLongPressTimer();
    };
  }, [clearLongPressTimer]);

  useEffect(() => {
    if (!skillBoardOpen) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setSkillBoardOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [skillBoardOpen]);

  const handleSendPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (running) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      clearLongPressTimer();
      longPressTriggeredRef.current = false;
      hoveredSkillIdRef.current = null;
      setIsChargingLongPress(true);

      const activePointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;

      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        setIsChargingLongPress(false);
        longPressTriggeredRef.current = true;
        lastLongPressOpenAtRef.current = Date.now();
        suppressNextSendClickRef.current = true;
        hapticTap(16);
        setSkillBoardCategory('recommended');
        setSkillBoardOpen(true);
        setIsLongPressDragging(true);
      }, 300);

      const onWindowPointerMove = (ev: PointerEvent) => {
        if (ev.pointerId !== activePointerId) return;
        if (!longPressTriggeredRef.current) {
          const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
          if (dist > 14) {
            clearLongPressTimer();
          }
          return;
        }
        const hit = document.elementFromPoint(ev.clientX, ev.clientY);
        const bubbleEl = hit?.closest?.('[data-skill-bubble-id]') as HTMLElement | null;
        const nextId = bubbleEl?.getAttribute('data-skill-bubble-id') ?? null;
        if (nextId !== hoveredSkillIdRef.current) {
          hoveredSkillIdRef.current = nextId;
          setHoveredSkillId(nextId);
          if (nextId) hapticTap(5);
        }
      };

      const finishPointer = (ev: PointerEvent) => {
        if (ev.pointerId !== activePointerId) return;
        clearLongPressTimer();
        window.removeEventListener('pointermove', onWindowPointerMove);
        window.removeEventListener('pointerup', finishPointer);
        window.removeEventListener('pointercancel', finishPointer);

        if (longPressTriggeredRef.current) {
          setIsLongPressDragging(false);
          const pickedId = ev.type === 'pointerup' ? hoveredSkillIdRef.current : null;
          hoveredSkillIdRef.current = null;
          setHoveredSkillId(null);
          if (pickedId) {
            const picked = skillCatalog.find((s) => s.id === pickedId);
            if (picked) {
              handleSelectSkillBubble(picked);
            }
          }
          window.setTimeout(() => {
            suppressNextSendClickRef.current = false;
            longPressTriggeredRef.current = false;
          }, 120);
        }
      };

      window.addEventListener('pointermove', onWindowPointerMove);
      window.addEventListener('pointerup', finishPointer);
      window.addEventListener('pointercancel', finishPointer);
    },
    [clearLongPressTimer, handleSelectSkillBubble, running, skillCatalog],
  );

  // Android hardware/gesture Back & desktop Escape step down cleanly: overlays -> expanded -> half -> collapsed
  useEffect(() => {
    const winObj = window as unknown as { __paperPulseHandleBack?: () => boolean };
    const handleBack = (): boolean => {
      if (winState === 'collapsed') return false;
      if (skillBoardOpen) {
        setSkillBoardOpen(false);
        return true;
      }
      if (sessionsDrawerOpen) {
        setSessionsDrawerOpen(false);
        return true;
      }
      if (modelPickerOpen) {
        setModelPickerOpen(false);
        return true;
      }
      if (personaPanelOpen) {
        setPersonaPanelOpen(false);
        return true;
      }
      if (winState === 'expanded') {
        hapticTap(8);
        setWinState('half');
        return true;
      }
      hapticTap(6);
      setWinState('collapsed');
      return true;
    };
    winObj.__paperPulseHandleBack = handleBack;
    return () => {
      if (winObj.__paperPulseHandleBack === handleBack) {
        delete winObj.__paperPulseHandleBack;
      }
    };
  }, [winState, skillBoardOpen, sessionsDrawerOpen, modelPickerOpen, personaPanelOpen]);

  // Allow external surfaces (AgentCommandDrawer, etc.) to wake & prompt the single floating Agent
  useEffect(() => {
    return subscribeFloatingAgentRequests((req) => {
      if (req.state) {
        setWinState(req.state);
      } else {
        setWinState((prev) => (prev === 'collapsed' ? 'half' : prev));
      }
      if (req.prompt && req.prompt.trim()) {
        void handleSend(req.prompt);
      }
    });
  }, [handleSend]);

  const handleNewSession = () => {
    if (running) handleStop();
    hapticTap(8);
    const nextId = createNewSessionId();
    setActiveSessionId(nextId);
    setEntries([]);
    setEditingEntryId(null);
    setSessionsDrawerOpen(false);
    showToast('已开启新对话');
  };

  const handleSwitchSession = async (meta: ChatSessionMeta) => {
    if (running) handleStop();
    hapticTap(6);
    setActiveSessionId(meta.id);
    setChatMode(meta.mode);
    const msgs = await loadSessionMessages(activeWorkspaceId, meta.id);
    setEntries(msgs);
    setEditingEntryId(null);
    setSessionsDrawerOpen(false);
    isNearBottomRef.current = true;
  };

  const handleDeleteSession = async (sessionId: string) => {
    hapticTap(8);
    const nextList = await deleteChatSession(activeWorkspaceId, sessionId, sessions);
    setSessions(nextList);
    if (sessionId === activeSessionId) {
      if (nextList.length > 0) {
        const fallback = nextList[0];
        setActiveSessionId(fallback.id);
        const msgs = await loadSessionMessages(activeWorkspaceId, fallback.id);
        setEntries(msgs);
      } else {
        setActiveSessionId(createNewSessionId());
        setEntries([]);
      }
    }
  };

  const handleCommitRename = async (sessionId: string) => {
    if (renameDraft.trim()) {
      const next = await renameChatSession(activeWorkspaceId, sessionId, renameDraft, sessions);
      setSessions(next);
    }
    setRenamingSessionId(null);
    setRenameDraft('');
  };

  const handleCopyMessage = async (entry: AgentChatEntry) => {
    const ok = await copyTextToClipboard(entry.content);
    if (ok) {
      hapticTap(6);
      setCopiedId(entry.id);
      setTimeout(() => setCopiedId((cur) => (cur === entry.id ? null : cur)), 1800);
    }
  };

  const handleRegenerate = async (assistantEntryId: string) => {
    if (running) return;
    const idx = entries.findIndex((m) => m.id === assistantEntryId);
    if (idx <= 0) return;
    // Find nearest preceding user message
    let userIdx = idx - 1;
    while (userIdx >= 0 && entries[userIdx].role !== 'user') {
      userIdx -= 1;
    }
    if (userIdx < 0) return;
    const prompt = entries[userIdx].content;
    const baseHistory = entries.slice(0, userIdx);
    hapticTap(8);
    await executeTurn(prompt, baseHistory);
  };

  const handleSaveEditAndResend = async (userEntryId: string) => {
    const trimmed = editingDraft.trim();
    if (!trimmed || running) return;
    const baseHistory = truncateMessagesBefore(entries, userEntryId);
    setEditingEntryId(null);
    setEditingDraft('');
    hapticTap(8);
    await executeTurn(trimmed, baseHistory);
  };

  const handleDeleteSingleMessage = (entryId: string) => {
    hapticTap(6);
    const next = entries.filter((m) => m.id !== entryId);
    setEntries(next);
    void persistCurrent(next);
    showToast('已删除该条消息');
  };

  const handleSaveReplyToNote = async (entry: AgentChatEntry) => {
    const repo = getNotesRepositoryForWorkspace(activeWorkspaceId);
    const onPaper = location.pathname.startsWith('/paper/') && viewportCtx.activePaperId;
    const res = await repo.execute(
      onPaper
        ? {
            type: 'upsert_note',
            input: {
              kind: 'paper_note',
              paperId: viewportCtx.activePaperId!,
              title: viewportCtx.activePaperTitle
                ? `AI 对话摘录 · ${viewportCtx.activePaperTitle.slice(0, 32)}`
                : `AI 对话摘录 · ${viewportCtx.activePaperId}`,
              bodyMarkdown: entry.content,
              tags: ['ai-chat'],
            },
          }
        : {
            type: 'upsert_note',
            input: {
              kind: 'topic_note',
              paperId: null,
              title: `AI 对话笔记 · ${activeSessionMeta?.title ?? getLocalTodayIsoDate()}`,
              bodyMarkdown: entry.content,
              tags: ['ai-chat'],
            },
          },
    );
    if (res.ok) {
      hapticSuccess();
      setSavedNoteIds((prev) => ({ ...prev, [entry.id]: true }));
      showToast('已存入当前空间笔记库');
    }
  };

  const handleExportSession = () => {
    if (entries.length === 0) return;
    const meta = activeSessionMeta ?? {
      title: 'ScholarPulse 对话记录',
      createdAt: entries[0]?.createdAt ?? Date.now(),
      paperTitle: viewportCtx.activePaperTitle ?? null,
    };
    const md = formatSessionExportMarkdown(meta, entries);
    const res = downloadTextFile(
      `scholarpulse-chat-${getLocalTodayIsoDate()}.md`,
      md,
      'text/markdown;charset=utf-8',
    );
    hapticSuccess();
    showToast(res.via === 'native' && res.location ? `已导出至 ${res.location}` : '已导出 Markdown 对话');
  };

  const isTouchPrimary = useMemo(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(pointer: coarse)').matches;
  }, []);

  const handleComposerKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const canSubmit = shouldSubmitOnEnterKey({
      key: e.key,
      shiftKey: e.shiftKey,
      isComposing: isComposingRef.current || Boolean(e.nativeEvent.isComposing),
      keyCode: e.keyCode,
      isTouchDevice: isTouchPrimary,
    });
    if (canSubmit) {
      e.preventDefault();
      void handleSend();
    }
  };

  const activeSessionMeta = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const filteredSessions = useMemo(() => {
    const q = sessionSearch.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.preview.toLowerCase().includes(q),
    );
  }, [sessions, sessionSearch]);

  const quickPrompts = useMemo(() => {
    if (chatMode === 'chat') {
      if (location.pathname.startsWith('/paper/') && viewportCtx.activePaperId) {
        return [
          '用 Mermaid 思维导图梳理这篇论文的核心方法与实验结论',
          '帮我梳理这篇论文的方法局限性与可复现风险',
          '把这篇论文与主流基线做成对比表格',
        ];
      }
      return [
        '用思维导图梳理 Transformer 推理加速（KV Cache/MLA/投机采样）',
        '用 SVG 画一张 RAG 检索增强生成架构示意图',
        '帮我设计一个消融实验方案与评测指标表',
      ];
    }
    if (location.pathname.startsWith('/paper/') && viewportCtx.activePaperId) {
      return [
        '画一张这篇论文的思维导图并总结核心突破',
        '切护眼纯中文并放大字号',
        '反推这篇的前置知识树',
      ];
    }
    return [
      '🧠 用思维导图梳理当前空间高分论文脉络',
      '🖼️ 搜图：Transformer architecture diagram',
      '📊 对比当前空间高分情报',
      '🧪 查看实验功能列表',
    ];
  }, [chatMode, location.pathname, viewportCtx.activePaperId]);

  const contextLabel = useMemo(() => {
    if (location.pathname.startsWith('/paper/') && viewportCtx.activePaperId) {
      return `精读 · ${viewportCtx.activePaperId}`;
    }
    if (location.pathname.startsWith('/map')) return '前置技能树';
    if (location.pathname.startsWith('/library')) return '本地档案库';
    if (location.pathname.startsWith('/studio')) return '研究工作台';
    if (location.pathname.startsWith('/settings')) return '系统设置';
    return '多源情报流';
  }, [location.pathname, viewportCtx.activePaperId]);

  const handlePinUiBlocksToFeed = async (entryId: string, blocks: DeclarativeUiBlock[]) => {
    const repo = getLabRepositoryForWorkspace(activeWorkspaceId);
    const title =
      (blocks[0] && 'title' in blocks[0] && typeof blocks[0].title === 'string' && blocks[0].title) ||
      'Agent 实验视图';
    const res = await repo.execute({
      type: 'upsert_extension',
      input: {
        name: title,
        description: '由 Agent 声明式视图一键钉选至情报顶部',
        enabled: true,
        pinnedTo: 'feed_top',
        payload: {
          kind: 'view_widget',
          mode: 'static_blocks',
          blocks,
        },
      },
    });
    if (res.ok) {
      hapticSuccess();
      setPinnedEntryIds((prev) => ({ ...prev, [entryId]: true }));
      showToast('已存为实验视图并钉到「情报」顶部');
    }
  };

  // Draggable orb pointer handlers (classic unobtrusive edge-snapping Agent pill, zero bottom tab bar)
  const handleOrbPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    orbDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origBottom: orbBottom,
      moved: false,
    };
  };

  const handleOrbPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = orbDragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) > 8) {
      d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (d.moved) {
      const nextBottom = Math.max(
        24,
        Math.min(window.innerHeight - 110, d.origBottom - dy),
      );
      // WHY: Update DOM bottom position directly during pointermove so dragging never triggers React re-renders.
      e.currentTarget.style.bottom = `${nextBottom}px`;
      d.lastBottom = nextBottom;
    }
  };

  const handleOrbPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = orbDragRef.current;
    orbDragRef.current = null;
    if (!d) return;
    if (d.moved) {
      if (typeof d.lastBottom === 'number') {
        setOrbBottom(d.lastBottom);
      }
      setOrbSide(e.clientX < window.innerWidth / 2 ? 'left' : 'right');
      hapticTap(6);
    } else {
      hapticTap(10);
      setWinState('half');
    }
  };

  // STATE 1: Collapsed -> Classic draggable edge-snapping Agent orb
  if (winState === 'collapsed') {
    return (
      <button
        type="button"
        data-testid="chat-fab"
        data-agent-state="collapsed"
        onPointerDown={handleOrbPointerDown}
        onPointerMove={handleOrbPointerMove}
        onPointerUp={handleOrbPointerUp}
        onPointerCancel={() => {
          orbDragRef.current = null;
        }}
        aria-label="展开 AI 对话与 Agent 指挥窗"
        style={{
          bottom: `${orbBottom}px`,
          [orbSide]: '12px',
          touchAction: 'none',
        }}
        className="fixed z-[35] inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/80 bg-[var(--surface-elevated)] px-3.5 py-2.5 text-xs font-mono font-bold text-[var(--accent-text)] shadow-xl tac-glow-accent sp-press transition-[left,right] duration-200"
      >
        <span className="relative flex items-center justify-center">
          {running ? (
            <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          ) : (
            <Cpu className="w-4 h-4 text-[var(--accent)]" />
          )}
          {(running || pendingApproval) && (
            <span
              aria-hidden="true"
              className={`sp-orb-sonar absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ${
                pendingApproval ? 'bg-amber-400' : 'bg-emerald-400'
              }`}
            />
          )}
          <span
            className={`absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full ${
              pendingApproval ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400'
            }`}
          />
        </span>
        <span>
          {running && liveSteps.length > 0
            ? `AI ${liveSteps.length}/${MAX_AGENT_STEPS}`
            : pendingApproval
              ? t('待批', 'Review')
              : t('AI 对话', 'AI Chat')}
        </span>
      </button>
    );
  }

  const handleDrawerResizeDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button,a,input,textarea,select')) return;
    const el = drawerRef.current;
    if (!el) return;
    // Blur soft keyboard when user begins resizing the drawer so heights don't fight the IME
    if (document.activeElement === textareaRef.current) {
      textareaRef.current?.blur();
    }
    const startH = el.getBoundingClientRect().height;
    const now = performance.now();
    drawerDragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeightPx: startH,
      wasExpanded: winState === 'expanded',
      lastClientY: e.clientY,
      lastTs: now,
      velocityDownPxPerMs: 0,
      moved: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // synthetic pointer events in tests may not have an active pointerId to capture
    }
  };

  const handleDrawerResizeMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drawerDragRef.current;
    const el = drawerRef.current;
    if (!d || !el || d.pointerId !== e.pointerId) return;
    const deltaY = d.startY - e.clientY;
    if (!d.moved && Math.abs(deltaY) < 5) return;
    d.moved = true;

    const now = performance.now();
    const dt = Math.max(1, now - d.lastTs);
    const instantVelDown = (e.clientY - d.lastClientY) / dt;
    d.velocityDownPxPerMs = d.velocityDownPxPerMs * 0.4 + instantVelDown * 0.6;
    d.lastClientY = e.clientY;
    d.lastTs = now;

    const vh = Math.max(220, window.visualViewport?.height ?? window.innerHeight);
    const preview = computeDrawerDragPreview(d.startHeightPx, deltaY, vh, {
      isExpanded: d.wasExpanded,
      velocityDownPxPerMs: d.velocityDownPxPerMs,
    });

    // WHY: Direct DOM height update during pointermove avoids React re-render jank on mobile WebView.
    el.style.transition = 'none';
    el.style.height = `${Math.round(preview.nextPx)}px`;

    // Fire crisp tactile tick ONLY when crossing a snap-zone boundary (expand/collapse/resize)
    if (d.lastZone !== preview.snapZone) {
      if (preview.snapZone === 'expand' || preview.snapZone === 'collapse') {
        hapticTap(12);
      } else if (d.lastZone) {
        hapticTap(5);
      }
      d.lastZone = preview.snapZone;
      setDragPreview({
        snapZone: preview.snapZone,
        label: preview.label,
        nextVh: Math.round(preview.nextVh),
      });
    } else if (
      d.lastVh === undefined ||
      Math.abs(Math.round(preview.nextVh) - Math.round(d.lastVh)) >= 3
    ) {
      setDragPreview({
        snapZone: preview.snapZone,
        label: preview.label,
        nextVh: Math.round(preview.nextVh),
      });
    }
    d.lastVh = preview.nextVh;
    d.lastPx = preview.nextPx;
  };

  const restoreDrawerStyleToMetrics = (
    targetState: FloatingAgentState,
    targetHalfVh: number,
  ) => {
    const el = drawerRef.current;
    if (!el) return;
    const targetMetrics = computeKeyboardSafeDrawerMetrics({
      winState: targetState,
      halfHeightVh: targetHalfVh,
      visualViewportHeight: vpState.vvH,
      layoutViewportHeight: vpState.lvH,
      offsetTop: vpState.offsetTop,
    });
    // WHY: Never assign el.style.height = '' — if winState didn't change, React won't re-write style.height!
    el.style.transition = '';
    el.style.height = `${targetMetrics.heightPx}px`;
  };

  const handleDrawerResizeCancel = () => {
    const d = drawerDragRef.current;
    drawerDragRef.current = null;
    setDragPreview(null);
    if (!d) return;
    // If Android intercepted a downward pull from fullscreen (e.g. near status bar) after moving >=48px, still honor exit!
    if (d.moved && d.wasExpanded && d.lastZone === 'resize') {
      const nextHalf = resolveTargetHalfHeightVh(d.lastVh ?? 58, true);
      setHalfHeightVh(nextHalf);
      setWinState('half');
      restoreDrawerStyleToMetrics('half', nextHalf);
      return;
    }
    restoreDrawerStyleToMetrics(winState, halfHeightVh);
  };

  const handleDrawerResizeUp = () => {
    const d = drawerDragRef.current;
    drawerDragRef.current = null;
    setDragPreview(null);

    if (!d) return;

    // Double-tap on the top drag bar toggles Half <-> Fullscreen cleanly
    if (!d.moved) {
      const now = Date.now();
      if (now - lastHandleTapRef.current < 320) {
        lastHandleTapRef.current = 0;
        hapticTap(10);
        const nextState = winState === 'expanded' ? 'half' : 'expanded';
        setWinState(nextState);
        restoreDrawerStyleToMetrics(nextState, halfHeightVh);
      } else {
        lastHandleTapRef.current = now;
      }
      return;
    }

    const finalZone = d.lastZone ?? 'resize';
    const finalVh = d.lastVh ?? halfHeightVh;

    if (finalZone === 'expand') {
      hapticSuccess();
      setWinState('expanded');
      restoreDrawerStyleToMetrics('expanded', halfHeightVh);
    } else if (finalZone === 'collapse') {
      hapticTap(8);
      setWinState('collapsed');
    } else {
      const nextHalf = resolveTargetHalfHeightVh(finalVh, d.wasExpanded);
      hapticTap(8);
      setHalfHeightVh(nextHalf);
      setWinState('half');
      restoreDrawerStyleToMetrics('half', nextHalf);
    }
  };

  const isExpanded = winState === 'expanded';
  const onPaperPage = location.pathname.startsWith('/paper/') && Boolean(viewportCtx.activePaperId);

  // STATE 2 (resizable half companion) & STATE 3 (true full Chat App, always bottom-anchored for smooth IME & drag!)
  return (
    <>
      {/* Subtle scrim when dragging upward into Fullscreen snap zone */}
      {dragPreview?.snapZone === 'expand' && !isExpanded && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-[45] bg-slate-950/35 transition-opacity duration-150 pointer-events-none"
        />
      )}

      <section
        ref={drawerRef}
        data-testid="chat-drawer"
        data-agent-state={winState}
        role="dialog"
        aria-label="ScholarPulse AI 对话窗"
        style={{
          height: `${drawerMetrics.heightPx}px`,
          bottom: `${drawerMetrics.bottomOffsetPx}px`,
        }}
        className={`sp-sheet-up fixed left-0 right-0 z-50 flex flex-col bg-[var(--surface)] transition-[height,bottom,border-radius] duration-200 ease-out safe-pb overflow-hidden ${
          isExpanded
            ? 'w-full max-w-none rounded-none border-0 shadow-none'
            : 'mx-auto max-w-2xl rounded-t-2xl border-t border-x border-[var(--accent)]/55 shadow-[var(--shadow-sheet)]'
        } ${
          dragPreview?.snapZone === 'expand'
            ? 'ring-2 ring-[var(--accent)]'
            : dragPreview?.snapZone === 'collapse'
              ? 'ring-2 ring-[var(--tone-warn-border)] opacity-90'
              : ''
        }`}
      >
        {/* Top Accent Strip & Generous Draggable Resize Handle (safe below status bar, double-tap toggles full screen) */}
        <div
          data-testid="chat-drawer-drag-handle"
          onPointerDown={handleDrawerResizeDown}
          onPointerMove={handleDrawerResizeMove}
          onPointerUp={handleDrawerResizeUp}
          onPointerCancel={handleDrawerResizeCancel}
          style={{ touchAction: 'none' }}
          title="上下拖拽调节高度（拉到顶部全屏 / 下拉退出全屏或收起 / 双击切换）"
          className={`relative w-full shrink-0 flex flex-col items-center justify-center cursor-ns-resize select-none transition-colors ${
            isExpanded ? 'pt-3 pb-1.5' : 'pt-2.5 pb-1.5'
          } ${dragPreview?.snapZone === 'expand' && !isExpanded ? 'bg-[var(--accent-soft)]' : ''}`}
        >
          {!isExpanded && (
            <div
              className={`h-[2px] w-full -mt-2.5 mb-2 rounded-t-2xl transition-all ${
                dragPreview?.snapZone === 'expand'
                  ? 'bg-[var(--accent)]'
                  : 'bg-gradient-to-r from-transparent via-[var(--accent)] to-transparent'
              }`}
            />
          )}
          <div className="flex items-center justify-center gap-2">
            <div
              className={`h-1.5 rounded-full transition-all duration-150 ${
                dragPreview?.snapZone === 'expand' && !isExpanded
                  ? 'w-16 bg-[var(--accent)]'
                  : dragPreview?.snapZone === 'collapse'
                    ? 'w-12 bg-amber-500'
                    : dragPreview
                      ? 'w-14 bg-[var(--accent)]/80'
                      : 'w-12 bg-[var(--border-strong)]/90'
              }`}
            />
            {isExpanded && !dragPreview && (
              <span className="text-[10px] font-medium text-[var(--text-muted)]">
                下拉切回半屏
              </span>
            )}
          </div>
          {dragPreview && (
            <span
              data-testid="chat-drag-feedback-pill"
              className={`animate-sp-hud mt-1.5 inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold shadow-xs ${
                dragPreview.snapZone === 'expand' && !isExpanded
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--btn-accent-text)]'
                  : dragPreview.snapZone === 'collapse'
                    ? 'border-[var(--tone-warn-border)] bg-[var(--tone-warn-bg)] text-[var(--tone-warn-text)]'
                    : 'border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--text)]'
              }`}
            >
              {dragPreview.snapZone === 'expand' && !isExpanded
                ? '⬆️ '
                : dragPreview.snapZone === 'collapse'
                  ? '⬇️ '
                  : '↕️ '}
              {dragPreview.label}
            </span>
          )}
        </div>

        {/* Chat App Header (non-button areas also act as a generous drag bar so fullscreen is effortless to pull down!) */}
        <div
          data-testid="chat-drawer-header"
          onPointerDown={handleDrawerResizeDown}
          onPointerMove={handleDrawerResizeMove}
          onPointerUp={handleDrawerResizeUp}
          onPointerCancel={handleDrawerResizeCancel}
          style={{ touchAction: 'none' }}
          className="flex items-center justify-between gap-1 px-2 py-1.5 border-b border-[var(--border)] shrink-0 select-none"
        >
          <div className="flex items-center gap-1 min-w-0">
            {/* Multi-Session History Drawer Toggle */}
            <button
              type="button"
              data-testid="chat-sessions-btn"
              onClick={() => {
                hapticTap(6);
                setSessionsDrawerOpen((v) => !v);
                setModelPickerOpen(false);
                setPersonaPanelOpen(false);
              }}
              aria-label="历史对话列表"
              title="历史对话"
              className={`relative rounded-lg p-1.5 transition-colors shrink-0 ${
                sessionsDrawerOpen
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]'
              }`}
            >
              <MessageSquare className="w-4 h-4" />
              {sessions.length > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] rounded-full bg-[var(--accent)] px-1 text-[9px] font-bold text-[var(--btn-accent-text)] flex items-center justify-center">
                  {sessions.length > 9 ? '9+' : sessions.length}
                </span>
              )}
            </button>

            {/* Segmented Mode Switcher: Agent vs Stream Chat */}
            <div className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-0.5 shrink-0">
              <button
                type="button"
                data-testid="chat-mode-chat"
                onClick={() => {
                  hapticTap(6);
                  setChatMode('chat');
                }}
                className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors ${
                  chatMode === 'chat'
                    ? 'bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                {t('直聊', 'Chat')}
              </button>
              <button
                type="button"
                data-testid="chat-mode-agent"
                onClick={() => {
                  hapticTap(6);
                  setChatMode('agent');
                  setPersonaPanelOpen(false);
                }}
                className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors ${
                  chatMode === 'agent'
                    ? 'bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                Agent
              </button>
            </div>

            {/* Inline Model Switcher */}
            {hasKey ? (
              <button
                type="button"
                data-testid="agent-model-switcher-btn"
                onClick={() => {
                  hapticTap(6);
                  setModelPickerOpen((v) => !v);
                  setSessionsDrawerOpen(false);
                  setPersonaPanelOpen(false);
                }}
                title={`当前模型：${byok.model}（点击切换）`}
                className={`inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10.5px] font-mono transition-colors min-w-0 max-w-[94px] sm:max-w-[144px] ${
                  modelPickerOpen
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                    : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)] hover:border-[var(--accent)]'
                }`}
              >
                <span className="truncate">
                  {activeModelInfo?.displayName ?? byok.model.split('/').pop() ?? byok.model}
                </span>
                <ChevronDown
                  className={`w-3 h-3 shrink-0 transition-transform ${modelPickerOpen ? 'rotate-180' : ''}`}
                />
              </button>
            ) : (
              <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--text-secondary)] truncate">
                {contextLabel}
              </span>
            )}
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              data-testid="chat-new-session-btn"
              onClick={handleNewSession}
              aria-label="新建对话"
              title="新建对话"
              className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--accent)]"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
            </button>

            {chatMode === 'chat' && (
              <button
                type="button"
                data-testid="chat-persona-btn"
                onClick={() => {
                  hapticTap(6);
                  setPersonaPanelOpen((v) => !v);
                  setModelPickerOpen(false);
                  setSessionsDrawerOpen(false);
                }}
                aria-label="对话角色与系统提示词"
                title="角色与系统提示词"
                className={`rounded-lg p-1.5 transition-colors ${
                  personaPanelOpen
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
              </button>
            )}

            {entries.length > 0 && (
              <button
                type="button"
                data-testid="chat-export-md-btn"
                onClick={handleExportSession}
                aria-label="导出 Markdown"
                title="导出整段对话为 Markdown"
                className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              type="button"
              data-testid="floating-agent-resize-btn"
              onClick={() => {
                hapticTap(8);
                const nextState: FloatingAgentState = isExpanded ? 'half' : 'expanded';
                setWinState(nextState);
                restoreDrawerStyleToMetrics(nextState, halfHeightVh);
              }}
              aria-label={isExpanded ? t('切回半屏伴随模式', 'Switch to half-screen') : t('展开全屏深聊', 'Expand fullscreen')}
              title={isExpanded ? t('切回半屏（上方可看界面）', 'Switch to half-screen') : t('全屏 Chat 模式', 'Fullscreen Chat')}
              className={`inline-flex items-center gap-1 rounded-lg transition-colors active:scale-95 ${
                isExpanded
                  ? 'border border-[var(--accent)]/45 bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-bold text-[var(--accent-text)]'
                  : 'p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--accent)]'
              }`}
            >
              {isExpanded ? (
                <>
                  <Minimize2 className="w-3.5 h-3.5" />
                  <span>{t('半屏', 'Half')}</span>
                </>
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              data-testid="floating-agent-collapse-btn"
              onClick={() => {
                hapticTap(6);
                setWinState('collapsed');
              }}
              aria-label="收起为悬浮球"
              title="收起为贴边悬浮球"
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)] active:scale-95"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Header inline spacing stays stable; toast floats gently above composer */}

        {/* Multi-Session History Overlay Drawer */}
        {sessionsDrawerOpen && (
          <div
            data-testid="chat-sessions-drawer"
            className="mx-3 mt-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg)] p-2.5 space-y-2 shrink-0 max-h-[55%] flex flex-col"
          >
            <div className="flex items-center justify-between gap-2 shrink-0">
              <span className="text-xs font-bold text-[var(--text)]">
                历史对话（{sessions.length}）
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleNewSession}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2 py-1 text-[10.5px] font-semibold text-white"
                >
                  <MessageSquarePlus className="w-3 h-3" />
                  <span>新对话</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSessionsDrawerOpen(false)}
                  aria-label="关闭历史对话"
                  className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {sessions.length > 3 && (
              <div className="relative shrink-0">
                <Search className="w-3 h-3 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="search"
                  value={sessionSearch}
                  onChange={(e) => setSessionSearch(e.target.value)}
                  placeholder="搜索对话标题或内容..."
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] pl-7 pr-2.5 py-1 text-[11px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            )}

            <div className="overflow-y-auto space-y-1 pr-0.5 min-h-0 flex-1">
              {filteredSessions.length === 0 ? (
                <p className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                  暂无历史对话，发送消息即自动保存
                </p>
              ) : (
                filteredSessions.map((meta) => {
                  const isCurrent = meta.id === activeSessionId;
                  const isRenaming = renamingSessionId === meta.id;
                  return (
                    <div
                      key={meta.id}
                      className={`rounded-lg border px-2.5 py-1.5 transition-colors ${
                        isCurrent
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/70'
                          : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]/50'
                      }`}
                    >
                      {isRenaming ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleCommitRename(meta.id);
                          }}
                          className="flex items-center gap-1"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            className="flex-1 min-w-0 rounded border border-[var(--accent)] bg-[var(--bg)] px-2 py-0.5 text-[11px] text-[var(--text)] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="rounded bg-[var(--accent)] px-2 py-0.5 text-[10.5px] font-semibold text-white"
                          >
                            存
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingSessionId(null)}
                            className="rounded px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]"
                          >
                            消
                          </button>
                        </form>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => void handleSwitchSession(meta)}
                            className="flex-1 min-w-0 text-left space-y-0.5"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11.5px] font-semibold text-[var(--text)] truncate">
                                {meta.title}
                              </span>
                              <span className="shrink-0 rounded bg-[var(--surface-muted)] px-1 py-0.2 text-[9px] font-mono text-[var(--text-muted)]">
                                {meta.mode === 'chat' ? '直聊' : 'Agent'}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                              <span className="truncate">{meta.preview || '空对话'}</span>
                              <span className="shrink-0">· {meta.messageCount}条 · {formatRelativeSessionTime(meta.updatedAt)}</span>
                            </div>
                          </button>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingSessionId(meta.id);
                                setRenameDraft(meta.title);
                              }}
                              aria-label="重命名对话"
                              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSession(meta.id)}
                              aria-label="删除对话"
                              className="rounded p-1 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-500"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Persona / System Prompt Popover (Stream Chat Mode) */}
        {chatMode === 'chat' && personaPanelOpen && (
          <div
            data-testid="chat-persona-panel"
            className="mx-3 mt-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg)] p-2.5 space-y-2 shrink-0"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-[var(--text)]">对话角色与系统提示词</span>
              <button
                type="button"
                onClick={() => setPersonaPanelOpen(false)}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {CHAT_PERSONA_PRESETS.map((p) => {
                const active = selectedPersonaId === p.id && !customSystemPrompt.trim();
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setSelectedPersonaId(p.id);
                      setCustomSystemPrompt('');
                      hapticTap(6);
                    }}
                    className={`rounded-lg border px-2 py-1.5 text-left transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]/60'
                    }`}
                  >
                    <div className="text-[11px] font-semibold text-[var(--text)]">{p.label}</div>
                    <div className="text-[9.5px] text-[var(--text-muted)] truncate">{p.description}</div>
                  </button>
                );
              })}
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                <span>内置 Plinth 7 业务面调用地图（默认生效）</span>
                <button
                  type="button"
                  onClick={() => {
                    setCustomSystemPrompt(activePersona.systemPrompt);
                    hapticTap(6);
                  }}
                  className="text-[var(--accent-text)] hover:underline font-medium"
                >
                  载入当前提示词微调
                </button>
              </div>
              <textarea
                rows={4}
                value={customSystemPrompt}
                onChange={(e) => setCustomSystemPrompt(e.target.value)}
                placeholder="留空则使用上方带 Plinth 业务面调用地图的预设系统提示词；点击右上角可载入原文微调..."
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] font-mono leading-relaxed text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>
        )}

        {/* Inline Quick API / Model Switcher Popover */}
        {hasKey && modelPickerOpen && (
          <div
            data-testid="agent-model-picker"
            className="mx-3 mt-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg)]/95 p-2.5 space-y-2 shrink-0"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--text)] truncate">
                切换 API 模型（{gatewayModels.length > 0 ? `${gatewayModels.length} 个可用` : contextLabel}）
              </span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => void loadGatewayModels(true)}
                  disabled={loadingModels}
                  title="刷新模型列表"
                  className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--accent)] disabled:opacity-40"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setModelPickerOpen(false)}
                  aria-label="关闭模型选择"
                  className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {modelsError && (
              <div className="text-[10.5px] text-amber-500 leading-snug">{modelsError}</div>
            )}

            {gatewayModels.length > 0 && (
              <>
                {modelGroups.length > 1 && (
                  <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5">
                    <button
                      type="button"
                      onClick={() => setModelGroupFilter('全部')}
                      className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-medium border ${
                        modelGroupFilter === '全部'
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                          : 'border-[var(--border)] bg-[var(--surface-muted)]/70 text-[var(--text-secondary)]'
                      }`}
                    >
                      全部 ({gatewayModels.length})
                    </button>
                    {modelGroups.map((grp) => (
                      <button
                        key={grp.group}
                        type="button"
                        onClick={() => setModelGroupFilter(grp.group)}
                        className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-medium border ${
                          modelGroupFilter === grp.group
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                            : 'border-[var(--border)] bg-[var(--surface-muted)]/70 text-[var(--text-secondary)]'
                        }`}
                      >
                        {grp.isRoutingGroup ? `★ ${grp.group}` : grp.group} ({grp.models.length})
                      </button>
                    ))}
                  </div>
                )}

                {gatewayModels.length > 5 && (
                  <div className="relative">
                    <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none" />
                    <input
                      type="search"
                      value={modelSearch}
                      onChange={(e) => setModelSearch(e.target.value)}
                      placeholder="搜索模型名或渠道..."
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] pl-6 pr-2 py-1 text-[11px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                )}

                <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
                  {filteredGatewayModels.map((m) => {
                    const active = byok.model.trim() === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => void handleQuickSwitchModel(m.id)}
                        className={`w-full rounded-lg border px-2 py-1.5 text-left flex items-center justify-between gap-2 transition-colors ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border)] bg-[var(--surface)]/80 hover:border-[var(--accent)]/60'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1 text-[11px] font-semibold text-[var(--text)]">
                            <span className="truncate">{m.displayName}</span>
                            <span className="shrink-0 rounded bg-[var(--surface-muted)] px-1 py-0.2 text-[9px] text-[var(--text-muted)]">
                              {m.providerGroup}
                            </span>
                            {m.isFree && (
                              <span className="shrink-0 rounded bg-emerald-500/15 px-1 py-0.2 text-[9px] text-emerald-600">
                                免费
                              </span>
                            )}
                          </div>
                          <div className="text-[9.5px] font-mono text-[var(--text-muted)] truncate">
                            {m.id}
                          </div>
                        </div>
                        {active && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        {/* Missing BYOK Key Prompt (non-blocking: LITE mode still controls UI live!) */}
        {!hasKey && (
          <div
            data-testid="chat-missing-key-prompt"
            className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] shrink-0"
          >
            <span className="text-[var(--text-secondary)] truncate">
              <strong className="text-amber-500">LITE 直控</strong> · 配 Key 解锁流式对话与深度推演
            </span>
            <button
              type="button"
              data-testid="chat-goto-settings-btn"
              onClick={() => {
                setWinState('collapsed');
                navigate('/settings');
              }}
              className="shrink-0 inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2 py-0.5 text-[10.5px] font-bold text-[var(--btn-accent-text)]"
            >
              <KeyRound className="w-3 h-3" />
              <span>去配 Key</span>
            </button>
          </div>
        )}

        {/* Messages & Live Tool Trace Area */}
        <div className="relative flex-1 min-h-0 flex flex-col">
          <div
            ref={listRef}
            onScroll={handleListScroll}
            onClick={(e) => {
              // Tapping empty message backdrop dismisses soft keyboard cleanly on mobile
              if (
                drawerMetrics.keyboardOpen &&
                document.activeElement === textareaRef.current &&
                !(e.target as HTMLElement)?.closest?.('button,a,input,textarea,pre,code')
              ) {
                textareaRef.current?.blur();
              }
            }}
            className="flex-1 overflow-y-auto px-3 py-2.5 space-y-3 min-h-0 overscroll-contain"
          >
            {entries.length === 0 && !running && (
              <div className="space-y-2.5 py-2">
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {chatMode === 'chat'
                    ? '流式直聊模式：支持逐字输出、深度思考折叠、多轮历史、代码复制与公式渲染。直接提问或试试下面：'
                    : 'Agent 指挥模式：可直接操控上方界面、调权排序、跨篇检索或反推知识树。试试点下面或切「直聊」畅聊：'}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {quickPrompts.map((prompt, idx) => (
                    <button
                      key={prompt}
                      type="button"
                      data-testid={`chat-quick-prompt-${idx}`}
                      onClick={() => void handleSend(prompt)}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-muted)]/75 px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] active:scale-95 transition-all text-left"
                    >
                      <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                      <span>{prompt}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {entries.map((entry) => {
              const isStreamingThis = streamingEntryId === entry.id;
              const isEditingThis = editingEntryId === entry.id;
              return (
                <div
                  key={entry.id}
                  className={`flex flex-col ${entry.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  {entry.role === 'user' ? (
                    <div className="max-w-[88%] flex flex-col items-end gap-1">
                      {isEditingThis ? (
                        <div className="w-full min-w-[240px] rounded-2xl border border-[var(--accent)] bg-[var(--bg)] p-2 space-y-1.5">
                          <textarea
                            rows={3}
                            autoFocus
                            value={editingDraft}
                            onChange={(e) => setEditingDraft(e.target.value)}
                            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingEntryId(null)}
                              className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSaveEditAndResend(entry.id)}
                              className="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--btn-accent-text)]"
                            >
                              保存并重发
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="sp-msg-in rounded-2xl rounded-br-sm bg-[var(--accent)] px-3.5 py-2 text-[13px] leading-relaxed font-medium text-[var(--btn-accent-text)] break-words whitespace-pre-wrap shadow-sm">
                            {entry.content}
                          </div>
                          {!running && (
                            <div className="flex items-center gap-2 px-1 text-[10px] text-[var(--text-muted)]">
                              <span>{formatMessageTime(entry.createdAt)}</span>
                              <button
                                type="button"
                                onClick={() => void handleCopyMessage(entry)}
                                className="inline-flex items-center gap-0.5 hover:text-[var(--text)]"
                                title="复制"
                              >
                                {copiedId === entry.id ? (
                                  <Check className="w-3 h-3 text-emerald-500" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingEntryId(entry.id);
                                  setEditingDraft(entry.content);
                                }}
                                className="inline-flex items-center gap-0.5 hover:text-[var(--accent)]"
                                title="编辑并重发"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteSingleMessage(entry.id)}
                                className="inline-flex items-center gap-0.5 hover:text-rose-500"
                                title="删除"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="sp-msg-in w-full rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)]/55 px-3 py-2.5 text-xs text-[var(--text)] min-w-0">
                      {entry.steps && entry.steps.length > 0 && <TraceCard steps={entry.steps} />}

                      {entry.uiActions && entry.uiActions.length > 0 && (
                        <div className="mb-2 flex flex-wrap gap-1.5">
                          {entry.uiActions.map((act, i) => {
                            const patchId = act.undoPatchId;
                            const undoneMsg = patchId ? undonePatches[patchId] : undefined;
                            return (
                              <span
                                key={`${entry.id}-act-${i}`}
                                data-testid="agent-ui-action-pill"
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-mono font-bold text-[var(--accent-text)]"
                              >
                                <Zap className="w-3 h-3 shrink-0" />
                                <span>{act.label}</span>
                                {patchId &&
                                  (undoneMsg ? (
                                    <span className="ml-1 rounded bg-emerald-500/20 px-1 py-0.2 text-[9.5px] text-emerald-500">
                                      已撤销
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      data-testid="agent-undo-btn"
                                      onClick={async () => {
                                        const res = await undoStudioPatchById(patchId);
                                        if (res.ok) {
                                          setUndonePatches((prev) => ({ ...prev, [patchId]: res.message }));
                                        }
                                      }}
                                      className="ml-1 inline-flex items-center gap-0.5 rounded bg-[var(--surface)] px-1.5 py-0.2 text-[9.5px] font-sans font-semibold text-[var(--text)] border border-[var(--border)] hover:border-[var(--accent)]"
                                    >
                                      <RotateCcw className="w-2.5 h-2.5" />
                                      <span>撤销</span>
                                    </button>
                                  ))}
                              </span>
                            );
                          })}
                        </div>
                      )}

                      <ChatMessageBody
                        content={entry.content}
                        reasoning={entry.reasoning}
                        streaming={isStreamingThis}
                      />

                      {entry.uiBlocks && entry.uiBlocks.length > 0 && (
                        <div className="mt-2 space-y-2">
                          <DeclarativeUiRenderer
                            blocks={entry.uiBlocks}
                            compact
                            onOpenPaper={(paperId) => {
                              setWinState('collapsed');
                              navigate(`/paper/${encodeURIComponent(paperId)}`);
                            }}
                            onAction={(act) => {
                              if (act.kind === 'navigate' && typeof act.payload.path === 'string') {
                                setWinState('collapsed');
                                navigate(act.payload.path);
                              } else if (act.kind === 'feed_control') {
                                dispatchAgentUiCommand({
                                  type: 'feed_control',
                                  payload: act.payload,
                                  label: act.label,
                                });
                              } else if (act.kind === 'run_workflow' && typeof act.payload.id === 'string') {
                                void handleSend(`运行工作流 ${act.payload.id}`);
                              }
                            }}
                          />
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={Boolean(pinnedEntryIds[entry.id])}
                              onClick={() => void handlePinUiBlocksToFeed(entry.id, entry.uiBlocks!)}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--accent)]/40 bg-[var(--accent)]/15 px-2 py-1 text-[10.5px] font-medium text-[var(--accent)] disabled:opacity-60"
                            >
                              <Pin className="w-3 h-3" />
                              <span>
                                {pinnedEntryIds[entry.id] ? '已钉选到「情报」顶部' : '存为实验视图并钉到首页'}
                              </span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Assistant Message Action Bar */}
                      {!isStreamingThis && (
                        <div className="mt-2 pt-1.5 border-t border-[var(--border)]/60 flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                          <div className="flex items-center gap-2.5">
                            <button
                              type="button"
                              data-testid="chat-copy-btn"
                              onClick={() => void handleCopyMessage(entry)}
                              className="inline-flex items-center gap-1 hover:text-[var(--text)] transition-colors"
                            >
                              {copiedId === entry.id ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-500" />
                                  <span className="text-emerald-600">已复制</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>复制</span>
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              data-testid="chat-regenerate-btn"
                              disabled={running}
                              onClick={() => void handleRegenerate(entry.id)}
                              className="inline-flex items-center gap-1 hover:text-[var(--accent)] disabled:opacity-40 transition-colors"
                            >
                              <RefreshCw className="w-3 h-3" />
                              <span>重答</span>
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(savedNoteIds[entry.id])}
                              onClick={() => void handleSaveReplyToNote(entry)}
                              className="inline-flex items-center gap-1 hover:text-[var(--accent)] disabled:opacity-60 transition-colors"
                            >
                              <BookmarkPlus className="w-3 h-3" />
                              <span>{savedNoteIds[entry.id] ? '已存笔记' : '存笔记'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteSingleMessage(entry.id)}
                              aria-label="删除回复"
                              className="inline-flex items-center gap-0.5 hover:text-rose-500 transition-colors"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                          <span className="truncate font-mono text-[9.5px]">
                            {entry.model ? `${entry.model.split('/').pop()} · ` : ''}
                            {formatMessageTime(entry.createdAt)}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {pendingApproval && (
              <div
                data-testid="agent-approval-card"
                className="w-full rounded-xl border border-amber-500/55 bg-amber-500/10 p-3 space-y-2 text-xs shadow-md"
              >
                <div className="flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-bold text-[var(--text)]">
                      需要权限确认 · {pendingApproval.request.tier}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--text-secondary)] break-words">
                      空间「{pendingApproval.request.workspaceName}」请求执行：
                      <span className="font-mono font-bold text-[var(--text)]">
                        {' '}{pendingApproval.request.summary}
                      </span>
                    </p>
                    <p className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                      {pendingApproval.request.reason}
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    data-testid="agent-approve-once-btn"
                    onClick={() => handleResolveApproval('allow_once')}
                    className="rounded-lg bg-emerald-500 px-2 py-1.5 text-[11px] font-bold text-[#05101a]"
                  >
                    仅本次允许
                  </button>
                  <button
                    type="button"
                    data-testid="agent-approve-trust-btn"
                    onClick={() => handleResolveApproval('trust_workspace')}
                    className="rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-2 py-1.5 text-[11px] font-semibold text-emerald-500"
                  >
                    本空间信任
                  </button>
                  <button
                    type="button"
                    data-testid="agent-approve-deny-btn"
                    onClick={() => handleResolveApproval('deny')}
                    className="rounded-lg border border-rose-500/50 bg-rose-500/15 px-2 py-1.5 text-[11px] font-semibold text-rose-500"
                  >
                    拒绝
                  </button>
                </div>
              </div>
            )}

            {running && !streamingEntryId && (
              <div className="w-full rounded-xl border border-[var(--accent)]/40 bg-[var(--surface-muted)]/50 px-3 py-2 text-xs">
                {liveSteps.length > 0 ? (
                  <TraceCard steps={liveSteps} />
                ) : (
                  <div className="inline-flex items-center gap-1.5 text-[var(--accent-text)] font-mono text-[11px]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Agent 正在思考并选择工具...</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Floating Jump-to-Bottom Button */}
          {showScrollBottom && (
            <button
              type="button"
              onClick={scrollToBottom}
              aria-label="回到底部"
              className="absolute right-3 bottom-2 inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-2.5 py-1 text-[10.5px] font-semibold text-[var(--text)] shadow-md hover:border-[var(--accent)]"
            >
              <ArrowDown className="w-3 h-3 text-[var(--accent)]" />
              <span>回到底部</span>
            </button>
          )}
        </div>

        {/* Context Bar (Paper Context Attachment Pill on Reader Page) */}
        {chatMode === 'chat' && onPaperPage && (
          <div className="px-3 pt-1.5 flex items-center justify-between gap-2 text-[10.5px] border-t border-[var(--border)]/50 bg-[var(--surface)] shrink-0">
            <button
              type="button"
              onClick={() => {
                hapticTap(5);
                setAttachPaperCtx((v) => !v);
              }}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition-colors max-w-full ${
                attachPaperCtx
                  ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                  : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]'
              }`}
            >
              <FileText className="w-3 h-3 shrink-0" />
              <span className="truncate">
                {attachPaperCtx
                  ? `已附带当前论文：${viewportCtx.activePaperTitle ?? viewportCtx.activePaperId}`
                  : '未附带当前论文（点击开启上下文）'}
              </span>
            </button>
          </div>
        )}

        {/* Floating Zero-Jitter Composer Overlays & Multiline Auto-Grow Chat Composer */}
        <div className="relative shrink-0">
          {toastMsg && (
            <div
              role="status"
              aria-live="polite"
              className="animate-sp-toast pointer-events-none absolute left-3 right-3 bottom-full mb-1.5 z-20 flex items-center justify-between gap-2 rounded-xl border border-[var(--tone-good-border)] bg-[var(--tone-good-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--tone-good-text)] shadow-md"
            >
              <span className="truncate">{toastMsg}</span>
            </div>
          )}

          {isChargingLongPress && !skillBoardOpen && (
            <div className="pointer-events-none absolute right-3 bottom-full mb-1.5 z-20 flex justify-end">
              <span className="animate-sp-hud inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/55 bg-[var(--surface-elevated)] px-2.5 py-0.5 text-[10.5px] font-bold text-[var(--accent-text)] shadow-md">
                <Zap className="w-3 h-3 animate-pulse" />
                <span>{t('继续按住呼出技能气泡板…', 'Keep holding for Skill Board…')}</span>
              </span>
            </div>
          )}

          {/* Game-Style Long-Press Skill Bubble Board (floating above composer without shifting messages) */}
          {skillBoardOpen && !running && (
            <div className="absolute left-0 right-0 bottom-full z-30">
              <AgentSkillBubbleBoard
                open
                catalog={skillCatalog}
                category={skillBoardCategory}
                viewportCtx={viewportCtx}
                currentInput={input}
                isDragging={isLongPressDragging}
                hoveredSkillId={hoveredSkillId}
                onCategoryChange={(cat) => {
                  hapticTap(5);
                  setSkillBoardCategory(cat);
                }}
                onSelectSkill={handleSelectSkillBubble}
                onClose={() => setSkillBoardOpen(false)}
              />
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (suppressNextSendClickRef.current) {
                suppressNextSendClickRef.current = false;
                return;
              }
              if (!input.trim()) {
                hapticTap(5);
                showToast('长按发送键可唤出游戏技能气泡板');
                return;
              }
              void handleSend();
            }}
            className="px-3 py-2 border-t border-[var(--border)] bg-[var(--surface)] flex items-end gap-1.5"
          >
          <div className="relative flex-1 min-w-0 flex items-end">
            <textarea
              ref={textareaRef}
              rows={1}
              data-testid="floating-agent-input"
              enterKeyHint={isTouchPrimary ? 'enter' : 'send'}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
              }}
              onFocus={() => {
                setSkillBoardOpen(false);
                if (isNearBottomRef.current) {
                  window.setTimeout(() => {
                    if (listRef.current && isNearBottomRef.current) {
                      listRef.current.scrollTop = listRef.current.scrollHeight;
                    }
                  }, 200);
                }
              }}
              onKeyDown={handleComposerKeyDown}
              placeholder={
                chatMode === 'chat'
                  ? t('输入消息（长按发送键调出技能气泡板）...', 'Message AI (long-press Send for Skills)...')
                  : t('下达指令，或长按发送键呼出技能气泡板...', 'Give a command, or long-press Send for Skills...')
              }
              className={`w-full resize-none rounded-xl border border-[var(--border-strong)] bg-[var(--bg)]/90 py-2 text-[13px] leading-relaxed text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] max-h-[120px] overflow-y-auto ${
                input.length > 20 ? 'pl-3 pr-7' : 'px-3'
              }`}
            />
            {input.length > 20 && (
              <button
                type="button"
                onClick={() => {
                  hapticTap(4);
                  setInput('');
                  textareaRef.current?.focus();
                }}
                aria-label="清空输入框"
                className="absolute right-1.5 bottom-2 rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {running ? (
            <button
              type="button"
              data-testid="floating-agent-stop-btn"
              onClick={handleStop}
              aria-label="停止生成"
              className="shrink-0 inline-flex items-center justify-center rounded-xl bg-red-500 px-3 py-2 text-xs font-bold text-white h-[36px]"
            >
              <Square className="w-3.5 h-3.5" fill="currentColor" />
            </button>
          ) : (
            <button
              type="submit"
              data-testid="floating-agent-send-btn"
              aria-disabled={!input.trim()}
              aria-label="发送消息（长按调出技能气泡板）"
              title="短按发送 · 长按调出技能气泡板"
              onPointerDown={handleSendPointerDown}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                // WHY: Android WebView fires contextmenu ~500ms into a touch hold (often alongside
                // pointercancel), AFTER our 300ms long-press timer has already opened the skill board.
                // Never close the skill board from contextmenu — keep it pinned open!
                if (
                  longPressTriggeredRef.current ||
                  isLongPressDragging ||
                  Date.now() - lastLongPressOpenAtRef.current < 1500
                ) {
                  setSkillBoardOpen(true);
                  return;
                }
                hapticTap(10);
                setSkillBoardOpen(true);
              }}
              style={{ WebkitTouchCallout: 'none' }}
              className={`relative shrink-0 inline-flex items-center justify-center rounded-xl px-3 py-2 text-xs font-bold text-[var(--btn-accent-text)] h-[36px] touch-none select-none sp-press ${
                isChargingLongPress
                  ? 'bg-[var(--accent)] ring-4 ring-[var(--accent)]/40 scale-95'
                  : skillBoardOpen
                    ? 'bg-[var(--accent)] ring-2 ring-[var(--accent)]/55 scale-95 shadow-md'
                    : input.trim()
                      ? 'bg-[var(--accent)] shadow-sm'
                      : 'bg-[var(--accent)]/60 hover:bg-[var(--accent)]/80'
              }`}
            >
              {isChargingLongPress && (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 40 40"
                  className="pointer-events-none absolute -inset-1.5 h-[calc(100%+12px)] w-[calc(100%+12px)] -rotate-90"
                >
                  <circle
                    cx="20"
                    cy="20"
                    r="18"
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    className="sp-charge-ring"
                  />
                </svg>
              )}
              <Send className="w-3.5 h-3.5" />
              <span
                aria-hidden="true"
                className="absolute -top-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-amber-400 text-[8px] text-slate-950 font-black shadow-xs"
              >
                ⚡
              </span>
            </button>
          )}
          </form>
        </div>
      </section>
    </>
  );
}
