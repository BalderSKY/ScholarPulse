import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Ban,
  Bookmark,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  EyeOff,
  FileText,
  FileUp,
  GitBranch,
  Globe,
  Languages,
  Link2,
  Loader2,
  Network,
  Plus,
  Radar,
  RefreshCw,
  Rss,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Stethoscope,
  Tag,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  DisciplineId,
  IndexManifest,
  IndexPaperSummary,
  IntelItemType,
  RankingPresetId,
  RankingWeights,
  ReaderPreferences,
} from '../types/paper';
import {
  fetchDailyBundle,
  fetchIndexManifest,
  importAnySourceToWorkspace,
  importLocalFileToWorkspace,
  invalidateDataClientCache,
  paperToSummary,
  syncLiveHfPapers,
} from '../lib/dataClient';
import { analyzeRawSourceInput, STRATEGY_LABELS } from '../ingestion';
import {
  buildCustomSearchUrl,
  loadCustomSearchTemplates,
  subscribeCustomSearchTemplates,
  type CustomSearchTemplate,
} from '../lib/customSearchTemplates';
import {
  buildOrganizedFeedTags,
  normalizeFeedTagKey,
  paperMatchesSelectedTag,
  resolveFullTextCapability,
} from '../lib/feedTags';
import { getLocalTodayIsoDate } from '../lib/hfLiveClient';
import {
  db,
  DEFAULT_READER_PREFS,
  getByokSettings,
  getDeepLSettings,
  getGitHubTokenSettings,
  getPaperTranslations,
  getReaderPrefs,
  saveCachedPapers,
  savePaperTranslations,
  saveReaderPrefs,
  setPaperReadState,
  toggleBookmark,
  useLiveQuery,
} from '../lib/db';
import {
  sanitizeTranslationMap,
  translateBlocksWithEngine,
  type MarkdownBlock,
} from '../lib/bilingual';
import {
  consumePendingFeedControl,
  requestFloatingAgent,
  subscribeAgentUiCommands,
  updateAgentViewportContext,
  type FeedControlPayload,
} from '../lib/agentUiBus';
import {
  buildOnboardingBundle,
  computeImpactSortValue,
  countNewSubscriptionHits,
  createDefaultFeedHttpAdapter,
  createSourceFetchPipeline,
  DEFAULT_WORKSPACE_ID,
  defaultLabRepository,
  defaultReadingRepository,
  defaultStudioRepository,
  defaultWorkspaceRepository,
  diffIsoDays,
  evaluateFeedWithProfile,
  evaluateViewWidgetBlocks,
  extractPositiveTerms,
  fetchPapersForKeywordSubscription,
  getActiveWorkspaceId,
  getDisciplinePack,
  getStudioRepositoryForWorkspace,
  matchesKeywordSubscription,
  searchLiveAcrossSources,
  setActiveWorkspaceId,
  subscribeActiveWorkspaceChanges,
  subscribeLabChanges,
  subscribeReadingChanges,
  subscribeStudioProfileChanges,
  subscribeWorkspaceChanges,
  type EvaluatedFeedItem,
  type InterestTopicRecord,
  type LabExtensionRecord,
  type ReadingQueueStatus,
  type StudioProfileSnapshot,
  type WorkspaceIcon,
  type WorkspaceSnapshot,
} from '../studio';
import { DeclarativeUiRenderer } from '../components/DeclarativeUiRenderer';
import { hapticTap } from '../lib/haptics';
import { localizeWorkspaceName, useAppLanguage } from '../lib/i18n';
import {
  buildLocalTagAffinity,
  computeWeightedScore,
  DEFAULT_RANKING_WEIGHTS,
  RANKING_PRESETS,
} from '../lib/ranking';
import { PaperCard } from '../components/PaperCard';
import { AgentCommandDrawer } from '../components/AgentCommandDrawer';
import { OnboardingModal, type OnboardingRankingChoice } from '../components/studio/OnboardingModal';
import { SearchWorkbenchModal } from '../components/SearchWorkbenchModal';

type FeedTab = 'today' | 'trending' | 'month' | 'all';
const PAGE_SIZE = 20;
const EMPTY_TAG_AFFINITY: ReadonlyMap<string, number> = new Map();

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function parseDateParts(
  isoDate: string,
  todayIso = getLocalTodayIsoDate(),
): {
  year: number;
  monthNum: number;
  monthLabel: string;
  day: string;
  weekday: string;
  isCurrentYear: boolean;
  isToday: boolean;
  isYesterday: boolean;
} {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) {
    return {
      year: 0,
      monthNum: 0,
      monthLabel: '---',
      day: isoDate.slice(-2),
      weekday: '',
      isCurrentYear: true,
      isToday: false,
      isYesterday: false,
    };
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  const currentYear = Number(todayIso.slice(0, 4)) || new Date().getFullYear();
  const delta = diffIsoDays(todayIso, isoDate);
  const isCurrentYear = y === currentYear;
  return {
    year: y,
    monthNum: m,
    monthLabel: isCurrentYear ? `${m}月` : `${y}/${String(m).padStart(2, '0')}`,
    day: String(d).padStart(2, '0'),
    weekday: WEEKDAYS_ZH[dt.getUTCDay()] ?? '',
    isCurrentYear,
    isToday: delta === 0,
    isYesterday: delta === 1,
  };
}

function groupDatesByYear(dates: string[]): Array<{ year: string; dates: string[] }> {
  const map = new Map<string, string[]>();
  for (const d of dates) {
    const year = /^\d{4}-/.test(d) ? d.slice(0, 4) : '其他';
    const arr = map.get(year);
    if (arr) arr.push(d);
    else map.set(year, [d]);
  }
  return Array.from(map.entries()).map(([year, list]) => ({ year, dates: list }));
}

function matchesSearch(paper: IndexPaperSummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const terms = q.split(/\s+/).filter(Boolean);
  const haystack = [
    paper.title_zh,
    paper.title_en,
    paper.one_liner_zh,
    paper.tags.join(' '),
    paper.authors.join(' '),
    paper.id,
  ]
    .join(' ')
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function isWithinDays(paperDate: string, anchorDate: string, days: number): boolean {
  const t1 = Date.parse(`${paperDate}T00:00:00Z`);
  const t2 = Date.parse(`${anchorDate}T00:00:00Z`);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return true;
  const diffDays = (t2 - t1) / (1000 * 60 * 60 * 24);
  return diffDays >= 0 && diffDays <= days;
}

const FEED_VIEW_STATE_KEY = 'hf_paper_pulse_feed_state_v1';
const FEED_RETURN_SNAPSHOT_PREFIX = 'hf_paper_pulse_feed_return_v1::';

type ClinicalFilterId = 'all' | 'rct_meta' | 'guideline' | 'oa' | 'preprint' | 'basic';
type RepoFilterId = 'all' | 'paper_code' | 'trending' | 'ai_system' | 'devtools';

interface FeedReturnSnapshot {
  scrollY: number;
  visibleCount: number;
  searchQuery: string;
  clinicalFilter: ClinicalFilterId;
  repoFilter: RepoFilterId;
  lastPaperId: string;
  /** Exact viewport-relative top offset of the clicked card so return lands on the exact same pixel even if heights shift. */
  lastPaperOffsetTop: number | null;
  savedAt: number;
}

// Module-level instant return cache so navigating back from Reader -> Feed paints on frame 0
// with identical studioProfile, translated titles, manifest, and exact card-anchored scroll position.
const cachedManifestByWorkspace = new Map<string, IndexManifest>();
const cachedDailyByKey = new Map<string, IndexPaperSummary[]>();
const cachedStudioProfileByWorkspace = new Map<string, StudioProfileSnapshot>();
let cachedWorkspacesSnap: WorkspaceSnapshot | null = null;
let cachedTitleTranslations: Record<string, string> = {};
const memoryReturnSnapshots = new Map<string, FeedReturnSnapshot>();

function loadFeedReturnSnapshot(workspaceId: string): FeedReturnSnapshot | null {
  const mem = memoryReturnSnapshots.get(workspaceId);
  if (mem) return mem;
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(`${FEED_RETURN_SNAPSHOT_PREFIX}${workspaceId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FeedReturnSnapshot>;
    return {
      scrollY: typeof parsed.scrollY === 'number' && parsed.scrollY >= 0 ? parsed.scrollY : 0,
      visibleCount:
        typeof parsed.visibleCount === 'number' && parsed.visibleCount >= PAGE_SIZE
          ? parsed.visibleCount
          : PAGE_SIZE,
      searchQuery: typeof parsed.searchQuery === 'string' ? parsed.searchQuery : '',
      clinicalFilter: (parsed.clinicalFilter as ClinicalFilterId) ?? 'all',
      repoFilter: (parsed.repoFilter as RepoFilterId) ?? 'all',
      lastPaperId: typeof parsed.lastPaperId === 'string' ? parsed.lastPaperId : '',
      lastPaperOffsetTop:
        typeof parsed.lastPaperOffsetTop === 'number' && Number.isFinite(parsed.lastPaperOffsetTop)
          ? parsed.lastPaperOffsetTop
          : null,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

function saveFeedReturnSnapshot(workspaceId: string, snap: FeedReturnSnapshot): void {
  memoryReturnSnapshots.set(workspaceId, snap);
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(`${FEED_RETURN_SNAPSHOT_PREFIX}${workspaceId}`, JSON.stringify(snap));
  } catch {
    // ignore storage quota errors
  }
}

function escapeAttrValue(val: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(val);
  }
  return val.replace(/["\\]/g, '\\$&');
}

interface SavedFeedViewState {
  activeTab: FeedTab;
  selectedType: 'all' | IntelItemType;
  selectedTag: string;
  unreadOnly: boolean;
  focusTopicId: string | null;
  selectedDate: string | null;
}

function feedViewStateKey(workspaceId: string): string {
  return workspaceId === DEFAULT_WORKSPACE_ID
    ? FEED_VIEW_STATE_KEY
    : `hf_paper_pulse_feed_state_v2::${workspaceId}`;
}

function loadSavedFeedViewState(workspaceId = DEFAULT_WORKSPACE_ID): SavedFeedViewState {
  const defaults: SavedFeedViewState = {
    activeTab: workspaceId === DEFAULT_WORKSPACE_ID ? 'today' : 'all',
    selectedType: workspaceId === 'github-radar' ? 'all' : 'paper',
    selectedTag: '全部',
    unreadOnly: false,
    focusTopicId: null,
    selectedDate: null,
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(feedViewStateKey(workspaceId));
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SavedFeedViewState>;
    const validTabs: FeedTab[] = ['today', 'trending', 'month', 'all'];
    const validTypes: Array<'all' | IntelItemType> = ['all', 'paper', 'repo', 'blog', 'discussion'];
    return {
      activeTab: parsed.activeTab && validTabs.includes(parsed.activeTab) ? parsed.activeTab : defaults.activeTab,
      selectedType: parsed.selectedType && validTypes.includes(parsed.selectedType) ? parsed.selectedType : defaults.selectedType,
      selectedTag: typeof parsed.selectedTag === 'string' && parsed.selectedTag ? parsed.selectedTag : defaults.selectedTag,
      unreadOnly: Boolean(parsed.unreadOnly),
      focusTopicId: typeof parsed.focusTopicId === 'string' ? parsed.focusTopicId : null,
      selectedDate: typeof parsed.selectedDate === 'string' ? parsed.selectedDate : null,
    };
  } catch {
    return defaults;
  }
}

function persistFeedViewState(workspaceId: string, state: SavedFeedViewState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(feedViewStateKey(workspaceId), JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export function FeedPage() {
  const navigate = useNavigate();
  const { lang, isEn, t } = useAppLanguage();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string>(() => getActiveWorkspaceId());
  const activeWorkspaceIdRef = useRef(activeWorkspaceId);
  activeWorkspaceIdRef.current = activeWorkspaceId;
  const prevWorkspaceIdRef = useRef(activeWorkspaceId);
  const [workspacesSnap, setWorkspacesSnap] = useState<WorkspaceSnapshot | null>(
    () => cachedWorkspacesSnap,
  );
  const initialSaved = useMemo(() => loadSavedFeedViewState(activeWorkspaceId), []);
  const initialReturnSnap = useMemo(() => loadFeedReturnSnapshot(activeWorkspaceId), []);
  const initialCachedManifest = useMemo(
    () => cachedManifestByWorkspace.get(activeWorkspaceId) ?? null,
    [],
  );

  const activeWorkspace = useMemo(
    () => workspacesSnap?.workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspacesSnap, activeWorkspaceId],
  );
  const activePack = useMemo(
    () =>
      getDisciplinePack(
        activeWorkspace?.discipline ??
          (activeWorkspaceId === 'medicine'
            ? 'medicine'
            : activeWorkspaceId === 'github-radar'
              ? 'github-radar'
              : 'ai-cs'),
      ),
    [activeWorkspace, activeWorkspaceId],
  );

  const [manifest, setManifest] = useState<IndexManifest | null>(initialCachedManifest);
  const [dailyPapers, setDailyPapers] = useState<IndexPaperSummary[] | null>(() => {
    const initDate = searchParams.get('date') ?? initialSaved.selectedDate ?? initialCachedManifest?.available_dates[0] ?? '';
    return initDate ? (cachedDailyByKey.get(`${activeWorkspaceId}::${initDate}`) ?? null) : null;
  });
  const [loading, setLoading] = useState(() => !initialCachedManifest);
  const [error, setError] = useState<string | null>(null);
  const [syncingLive, setSyncingLive] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const autoSyncedWorkspacesRef = useRef<Set<string>>(new Set());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [smartImportOpen, setSmartImportOpen] = useState(false);
  const [smartImportInput, setSmartImportInput] = useState('');
  const [smartImporting, setSmartImporting] = useState(false);
  const [smartImportError, setSmartImportError] = useState<string | null>(null);
  const localFileInputRef = useRef<HTMLInputElement | null>(null);

  const smartImportPreview = useMemo(() => {
    const trimmed = smartImportInput.trim();
    if (!trimmed) return null;
    return analyzeRawSourceInput(trimmed);
  }, [smartImportInput]);

  const [activeTab, setActiveTab] = useState<FeedTab>(initialSaved.activeTab);
  const [selectedType, setSelectedType] = useState<'all' | IntelItemType>(initialSaved.selectedType);
  const [weightTunerOpen, setWeightTunerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState(initialReturnSnap?.searchQuery ?? '');
  const [selectedTag, setSelectedTag] = useState<string>(initialSaved.selectedTag);
  const [tagDrawerOpen, setTagDrawerOpen] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(initialSaved.unreadOnly);
  const [oaOnly, setOaOnly] = useState(false);
  const [feedSortMode, setFeedSortMode] = useState<'default' | 'impact' | 'latest'>('default');
  const [quickSubOpen, setQuickSubOpen] = useState(false);
  const [quickSubQuery, setQuickSubQuery] = useState('');
  const [quickSubAuthor, setQuickSubAuthor] = useState('');
  const [quickSubJournal, setQuickSubJournal] = useState('');
  const [quickSubBusy, setQuickSubBusy] = useState(false);
  const [liveSearchBusy, setLiveSearchBusy] = useState(false);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchMode, setWorkbenchMode] = useState<'fast' | 'deep'>('fast');
  const [customSearchTemplates, setCustomSearchTemplates] = useState<CustomSearchTemplate[]>(() =>
    loadCustomSearchTemplates(activeWorkspaceId),
  );
  const [focusTopicId, setFocusTopicId] = useState<string | null>(initialSaved.focusTopicId);
  const [clinicalFilter, setClinicalFilter] = useState<ClinicalFilterId>(
    initialReturnSnap?.clinicalFilter ?? 'all',
  );
  const [repoFilter, setRepoFilter] = useState<RepoFilterId>(
    initialReturnSnap?.repoFilter ?? 'all',
  );
  const [viewOwnerWorkspaceId, setViewOwnerWorkspaceId] = useState<string>(() => activeWorkspaceId);
  const [savedDate, setSavedDate] = useState<string | null>(initialSaved.selectedDate);
  const [revealHiddenMuted, setRevealHiddenMuted] = useState(false);
  const [studioProfile, setStudioProfile] = useState<StudioProfileSnapshot | null>(
    () => cachedStudioProfileByWorkspace.get(activeWorkspaceId) ?? null,
  );
  const [readingStatusMap, setReadingStatusMap] = useState<Map<string, ReadingQueueStatus>>(() => new Map());
  const [visibleCount, setVisibleCount] = useState(initialReturnSnap?.visibleCount ?? PAGE_SIZE);
  const [dateJumpOpen, setDateJumpOpen] = useState(false);
  const pendingScrollRestoreRef = useRef<{
    scrollY: number;
    lastPaperId: string;
    lastPaperOffsetTop: number | null;
  } | null>(
    initialReturnSnap && (initialReturnSnap.scrollY > 0 || Boolean(initialReturnSnap.lastPaperId))
      ? {
          scrollY: initialReturnSnap.scrollY,
          lastPaperId: initialReturnSnap.lastPaperId,
          lastPaperOffsetTop: initialReturnSnap.lastPaperOffsetTop,
        }
      : null,
  );
  const isReturningFromSnapshotRef = useRef(Boolean(pendingScrollRestoreRef.current));
  const isRestoringScrollRef = useRef(false);
  const lastLiveScrollYRef = useRef<number>(initialReturnSnap?.scrollY ?? 0);
  const lastExplicitSaveAtRef = useRef<number>(0);
  const skipNextVisibleResetRef = useRef(true);
  const liveReturnStateRef = useRef({
    visibleCount,
    searchQuery,
    clinicalFilter,
    repoFilter,
  });
  liveReturnStateRef.current = { visibleCount, searchQuery, clinicalFilter, repoFilter };
  const [quickBoostInput, setQuickBoostInput] = useState('');
  const [quickMuteInput, setQuickMuteInput] = useState('');
  const [titleTranslations, setTitleTranslations] = useState<Record<string, string>>(
    () => cachedTitleTranslations,
  );
  const [translatingTitles, setTranslatingTitles] = useState(false);
  const titleTranslationsRef = useRef<Record<string, string>>(cachedTitleTranslations);
  const titleTranslatingRef = useRef(false);
  const [actionToast, setActionToast] = useState<{
    message: string;
    undo?: () => void;
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Header right-swipe gesture to open AI Agent Command Center (avoids Android left-edge back conflict)
  const headerDragRef = useRef<{ startX: number; active: boolean }>({ startX: 0, active: false });

  const queryDate = searchParams.get('date');
  const selectedDate = useMemo(() => {
    if (!manifest) return queryDate ?? savedDate ?? '';
    if (queryDate && manifest.available_dates.includes(queryDate)) {
      return queryDate;
    }
    if (savedDate && manifest.available_dates.includes(savedDate)) {
      return savedDate;
    }
    if (selectedType !== 'all') {
      const latestWithChannel = manifest.available_dates.find((d) =>
        manifest.recent_papers.some(
          (p) => p.date === d && (p.item_type ?? 'paper') === selectedType,
        ),
      );
      if (latestWithChannel) return latestWithChannel;
    }
    return manifest.available_dates[0] ?? '';
  }, [manifest, queryDate, savedDate, selectedType]);

  // Load Workspaces registry & stay synced with active workspace changes
  useEffect(() => {
    let alive = true;
    void defaultWorkspaceRepository.loadWorkspaces().then((snap) => {
      cachedWorkspacesSnap = snap;
      if (alive) setWorkspacesSnap(snap);
    });
    const unsubWs = subscribeWorkspaceChanges((snap) => {
      cachedWorkspacesSnap = snap;
      if (alive) setWorkspacesSnap(snap);
    });
    const unsubActive = subscribeActiveWorkspaceChanges((nextId) => {
      if (alive) setActiveWorkspaceIdState(nextId);
    });
    return () => {
      alive = false;
      unsubWs();
      unsubActive();
    };
  }, []);

  // Restore saved Feed view state & scroll memory cleanly whenever switching workspaces
  useEffect(() => {
    if (prevWorkspaceIdRef.current === activeWorkspaceId) return;
    const outgoingWsId = prevWorkspaceIdRef.current;
    // Save outgoing workspace scroll & filters before switching
    if (typeof window !== 'undefined') {
      const outgoingY = Math.max(0, Math.round(window.scrollY));
      const prevSnap = memoryReturnSnapshots.get(outgoingWsId);
      saveFeedReturnSnapshot(outgoingWsId, {
        scrollY: outgoingY,
        visibleCount: liveReturnStateRef.current.visibleCount,
        searchQuery: liveReturnStateRef.current.searchQuery,
        clinicalFilter: liveReturnStateRef.current.clinicalFilter,
        repoFilter: liveReturnStateRef.current.repoFilter,
        lastPaperId: prevSnap?.lastPaperId ?? '',
        lastPaperOffsetTop: prevSnap?.lastPaperOffsetTop ?? null,
        savedAt: Date.now(),
      });
    }
    prevWorkspaceIdRef.current = activeWorkspaceId;
    const nextSaved = loadSavedFeedViewState(activeWorkspaceId);
    const nextReturn = loadFeedReturnSnapshot(activeWorkspaceId);
    setActiveTab(nextSaved.activeTab);
    setSelectedType(nextSaved.selectedType);
    setSelectedTag(nextSaved.selectedTag);
    setUnreadOnly(nextSaved.unreadOnly);
    setFocusTopicId(nextSaved.focusTopicId);
    setSavedDate(nextSaved.selectedDate);
    setSearchQuery(nextReturn?.searchQuery ?? '');
    setVisibleCount(nextReturn?.visibleCount ?? PAGE_SIZE);
    skipNextVisibleResetRef.current = true;
    setTagDrawerOpen(false);
    setDailyPapers(null);
    setSyncNotice(null);
    setRevealHiddenMuted(false);
    setClinicalFilter(nextReturn?.clinicalFilter ?? 'all');
    setRepoFilter(nextReturn?.repoFilter ?? 'all');
    setStudioProfile(cachedStudioProfileByWorkspace.get(activeWorkspaceId) ?? null);
    pendingScrollRestoreRef.current =
      nextReturn && (nextReturn.scrollY > 0 || Boolean(nextReturn.lastPaperId))
        ? {
            scrollY: nextReturn.scrollY,
            lastPaperId: nextReturn.lastPaperId,
            lastPaperOffsetTop: nextReturn.lastPaperOffsetTop,
          }
        : { scrollY: 0, lastPaperId: '', lastPaperOffsetTop: null };
    lastLiveScrollYRef.current = nextReturn?.scrollY ?? 0;
    setViewOwnerWorkspaceId(activeWorkspaceId);
    if (searchParams.has('date')) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('date');
      setSearchParams(nextParams, { replace: true });
    }
  }, [activeWorkspaceId, searchParams, setSearchParams]);

  // Persist Feed multi-source view state per workspace so channel, time window, tag, unread, and date survive reload
  useEffect(() => {
    if (viewOwnerWorkspaceId !== activeWorkspaceId) return;
    persistFeedViewState(activeWorkspaceId, {
      activeTab,
      selectedType,
      selectedTag,
      unreadOnly,
      focusTopicId,
      selectedDate: queryDate ?? savedDate,
    });
  }, [viewOwnerWorkspaceId, activeWorkspaceId, activeTab, selectedType, selectedTag, unreadOnly, focusTopicId, queryDate, savedDate]);

  const prefs = useLiveQuery<ReaderPreferences>(
    () => getReaderPrefs(),
    [],
    DEFAULT_READER_PREFS,
  );
  const activeWeights: RankingWeights = prefs.rankingWeights ?? DEFAULT_RANKING_WEIGHTS;
  const activePreset: RankingPresetId = prefs.rankingPreset ?? 'balanced';
  const translateFeedTitles = prefs.translateFeedTitles ?? true;

  const [labExtensions, setLabExtensions] = useState<LabExtensionRecord[]>([]);
  const [labBannerCollapsed, setLabBannerCollapsed] = useState(true);

  // Load Research Studio profile (sources + topics), reading queue, and Experimental Lab extensions for active workspace
  useEffect(() => {
    let active = true;
    const syncReadingMap = (queue: Array<{ paperId: string; status: ReadingQueueStatus }>) => {
      const next = new Map<string, ReadingQueueStatus>();
      for (const q of queue) next.set(q.paperId, q.status);
      setReadingStatusMap(next);
    };
    void defaultStudioRepository.loadProfile().then((snap) => {
      cachedStudioProfileByWorkspace.set(activeWorkspaceId, snap);
      if (active) setStudioProfile(snap);
    });
    void defaultReadingRepository.loadReading().then((snap) => {
      if (active) syncReadingMap(snap.queue);
    });
    void defaultLabRepository.loadLab().then((snap) => {
      if (active) setLabExtensions(snap.extensions);
    });
    const unsub = subscribeStudioProfileChanges((snap, wsId) => {
      const targetWs = wsId ?? activeWorkspaceIdRef.current;
      cachedStudioProfileByWorkspace.set(targetWs, snap);
      if (active && (!wsId || wsId === activeWorkspaceIdRef.current)) {
        setStudioProfile(snap);
      }
    });
    const unsubReading = subscribeReadingChanges((snap, wsId) => {
      if (active && (!wsId || wsId === activeWorkspaceIdRef.current)) {
        syncReadingMap(snap.queue);
      }
    });
    const unsubLab = subscribeLabChanges((wsId) => {
      if (active && wsId === activeWorkspaceIdRef.current) {
        void defaultLabRepository.loadLab().then((snap) => {
          if (active) setLabExtensions(snap.extensions);
        });
      }
    });
    return () => {
      active = false;
      unsub();
      unsubReading();
      unsubLab();
    };
  }, [activeWorkspaceId]);

  // Load cached feed title translations from IndexedDB (dropping stale garbled entries)
  useEffect(() => {
    let active = true;
    void getPaperTranslations('__feed_titles__').then((cached) => {
      if (!active) return;
      const clean = sanitizeTranslationMap(cached);
      cachedTitleTranslations = clean;
      titleTranslationsRef.current = clean;
      setTitleTranslations(clean);
    });
    return () => {
      active = false;
    };
  }, []);

  const bookmarks = useLiveQuery(() => db.bookmarks.toArray(), [], []);
  const readStates = useLiveQuery(() => db.readStates.toArray(), [], []);
  const cachedCount = useLiveQuery(() => db.cachedPapers.count(), [], 0);

  const localTagAffinity = useMemo<ReadonlyMap<string, number>>(() => {
    // WHY: evaluateFeedWithProfile does not use localTagAffinity; avoid re-running tag affinity and
    // re-scoring all 200+ papers on every single bookmark/read toggle once studioProfile is loaded.
    if (studioProfile) return EMPTY_TAG_AFFINITY;
    const bmTags = bookmarks.flatMap((b) => b.tags);
    const readIds = new Set(readStates.filter((r) => r.isRead).map((r) => r.paperId));
    const readTags = (manifest?.recent_papers ?? [])
      .filter((p) => readIds.has(p.id))
      .flatMap((p) => p.tags);
    return buildLocalTagAffinity(bmTags, readTags);
  }, [studioProfile, bookmarks, readStates, manifest]);

  const handleSelectRankingPreset = (presetId: Exclude<RankingPresetId, 'custom'>) => {
    const preset = RANKING_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    hapticTap(8);
    void saveReaderPrefs({
      rankingPreset: preset.id,
      rankingWeights: { ...preset.weights },
    });
  };

  const showQuickToast = useCallback((message: string, undo?: () => void) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setActionToast({ message, undo });
    toastTimerRef.current = setTimeout(() => setActionToast(null), 3500);
  }, []);

  const handleToggleLabExtension = useCallback(
    async (ext: LabExtensionRecord, enabled: boolean) => {
      const res = await defaultLabRepository.execute({
        type: 'toggle_extension',
        id: ext.id,
        enabled,
      });
      if (res.ok) {
        setLabExtensions(res.value.snapshot.extensions);
        const undoPatch = res.value.undoPatch;
        showQuickToast(
          enabled ? `已启用实验扩展「${ext.name}」` : `已停用实验扩展「${ext.name}」`,
          async () => {
            const undone = await defaultLabRepository.undo(undoPatch);
            if (undone.ok) setLabExtensions(undone.value.extensions);
          },
        );
      }
    },
    [showQuickToast],
  );

  const handleDisableAllFeedLab = useCallback(
    async (targets: LabExtensionRecord[]) => {
      if (targets.length === 0) return;
      let disabledCount = 0;
      for (const ext of targets) {
        const res = await defaultLabRepository.execute({
          type: 'toggle_extension',
          id: ext.id,
          enabled: false,
        });
        if (res.ok) disabledCount += 1;
      }
      const latest = await defaultLabRepository.loadLab();
      setLabExtensions(latest.extensions);
      if (disabledCount > 0) {
        showQuickToast(`已停用 ${disabledCount} 项实验扩展`, async () => {
          for (const ext of targets) {
            await defaultLabRepository.execute({
              type: 'toggle_extension',
              id: ext.id,
              enabled: true,
            });
          }
          const restored = await defaultLabRepository.loadLab();
          setLabExtensions(restored.extensions);
        });
      }
    },
    [showQuickToast],
  );

  const handleToggleRead = useCallback(
    (paper: IndexPaperSummary, nextRead: boolean) => {
      void setPaperReadState(paper, nextRead);
      void defaultReadingRepository.execute({
        type: 'set_status',
        paperId: paper.id,
        status: nextRead ? 'done' : 'inbox',
        meta: { title: paper.title_zh || paper.title_en, date: paper.date, tags: paper.tags },
      });
      showQuickToast(nextRead ? '已标记为已读' : '已恢复为未读', () => {
        void setPaperReadState(paper, !nextRead);
        void defaultReadingRepository.execute({
          type: 'set_status',
          paperId: paper.id,
          status: !nextRead ? 'done' : 'inbox',
          meta: { title: paper.title_zh || paper.title_en, date: paper.date, tags: paper.tags },
        });
        setActionToast(null);
      });
    },
    [showQuickToast],
  );

  const handleToggleLater = useCallback(
    (paper: IndexPaperSummary, nextLater: boolean) => {
      void defaultReadingRepository
        .execute(
          nextLater
            ? {
                type: 'set_status',
                paperId: paper.id,
                status: 'later',
                meta: {
                  title: paper.title_zh || paper.title_en,
                  date: paper.date,
                  tags: paper.tags,
                },
              }
            : { type: 'remove_from_queue', paperId: paper.id },
        )
        .then((res) => {
          if (!res.ok) return;
          showQuickToast(nextLater ? '已加入稍后读队列' : '已移出稍后读队列', () => {
            void defaultReadingRepository.undo(res.value.undoPatch);
            setActionToast(null);
          });
        });
    },
    [showQuickToast],
  );

  const handleOpenPaper = useCallback(
    (paperId: string) => {
      const scrollY =
        typeof window !== 'undefined'
          ? Math.max(0, Math.round(window.scrollY))
          : 0;
      let lastPaperOffsetTop: number | null = null;
      if (typeof document !== 'undefined' && typeof window !== 'undefined') {
        const cardEl = document.querySelector<HTMLElement>(
          `[data-paper-id="${escapeAttrValue(paperId)}"]`,
        );
        if (cardEl) {
          const rect = cardEl.getBoundingClientRect();
          if (
            Number.isFinite(rect.top) &&
            rect.top >= -400 &&
            rect.top <= window.innerHeight + 200
          ) {
            lastPaperOffsetTop = Math.round(rect.top);
          }
        }
      }
      const now = Date.now();
      lastExplicitSaveAtRef.current = now;
      lastLiveScrollYRef.current = scrollY;
      saveFeedReturnSnapshot(activeWorkspaceIdRef.current, {
        scrollY,
        visibleCount: liveReturnStateRef.current.visibleCount,
        searchQuery: liveReturnStateRef.current.searchQuery,
        clinicalFilter: liveReturnStateRef.current.clinicalFilter,
        repoFilter: liveReturnStateRef.current.repoFilter,
        lastPaperId: paperId,
        lastPaperOffsetTop,
        savedAt: now,
      });
      navigate(`/paper/${encodeURIComponent(paperId)}`);
    },
    [navigate],
  );

  const handleToggleBookmarkCard = useCallback((paper: IndexPaperSummary) => {
    void toggleBookmark(paper);
  }, []);

  const handleTagClickCard = useCallback((tag: string) => {
    setSelectedTag((prev) =>
      normalizeFeedTagKey(prev) === normalizeFeedTagKey(tag) ? '全部' : tag,
    );
    setTagDrawerOpen(false);
    if (typeof window !== 'undefined' && window.scrollY > 180) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  // Report Feed viewport context to the single unified Agent
  useEffect(() => {
    updateAgentViewportContext({
      route: '/',
      activePaperId: null,
      activePaperTitle: null,
      activeChannel: selectedType,
      activeTimeTab: activeTab,
    });
  }, [selectedType, activeTab]);

  // Listen to live UI control actions from the unified Agent
  useEffect(() => {
    const applyFeedControl = (payload: FeedControlPayload) => {
      if (payload.itemType) setSelectedType(payload.itemType);
      if (payload.timeTab) setActiveTab(payload.timeTab);
      if (payload.date) {
        setActiveTab('today');
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('date', payload.date);
        setSearchParams(nextParams, { replace: true });
      }
      if (typeof payload.tag === 'string') setSelectedTag(payload.tag);
      if (typeof payload.search === 'string') setSearchQuery(payload.search);
      if (typeof payload.unreadOnly === 'boolean') setUnreadOnly(payload.unreadOnly);
      if (typeof payload.openWeightTuner === 'boolean') setWeightTunerOpen(payload.openWeightTuner);
      if (payload.focusTopicId !== undefined) setFocusTopicId(payload.focusTopicId);
    };

    const pending = consumePendingFeedControl();
    if (pending) applyFeedControl(pending);

    return subscribeAgentUiCommands((cmd) => {
      if (cmd.type === 'feed_control') {
        applyFeedControl(cmd.payload);
      }
    });
  }, [searchParams, setSearchParams]);

  // Track live scrollY passively (zero React re-renders) and persist return snapshot on unmount/pagehide
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onScroll = () => {
      // Ignore synthetic scroll resets while our restore guard is actively positioning the viewport
      if (isRestoringScrollRef.current || (pendingScrollRestoreRef.current !== null && window.scrollY === 0)) {
        return;
      }
      lastLiveScrollYRef.current = Math.max(0, Math.round(window.scrollY));
    };
    const persistCurrentSnapshot = () => {
      // Do not overwrite an explicit card-anchored snapshot just saved by handleOpenPaper()
      if (Date.now() - lastExplicitSaveAtRef.current < 400) return;
      const scrollY = Math.max(0, Math.round(lastLiveScrollYRef.current));
      saveFeedReturnSnapshot(activeWorkspaceIdRef.current, {
        scrollY,
        visibleCount: liveReturnStateRef.current.visibleCount,
        searchQuery: liveReturnStateRef.current.searchQuery,
        clinicalFilter: liveReturnStateRef.current.clinicalFilter,
        repoFilter: liveReturnStateRef.current.repoFilter,
        lastPaperId: '',
        lastPaperOffsetTop: null,
        savedAt: Date.now(),
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', persistCurrentSnapshot);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', persistCurrentSnapshot);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      persistCurrentSnapshot();
    };
  }, []);

  const handleQuickAddBoostTopic = async (rawLabel: string) => {
    const label = rawLabel.trim();
    if (!label) return;
    hapticTap(8);
    const res = await defaultStudioRepository.execute({
      type: 'upsert_topic',
      input: {
        label,
        keywords: label
          .split(/[,，、/]+/)
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
        polarity: 'boost',
        weight: 4.0,
        color: 'cyan',
        pinned: true,
      },
    });
    if (res.ok) {
      setStudioProfile(res.value.snapshot);
      setQuickBoostInput('');
      showQuickToast(`已加权关注「${label}」`, () => {
        void defaultStudioRepository.undo(res.value.undoPatch).then((u) => {
          if (u.ok) setStudioProfile(u.value);
        });
        setActionToast(null);
      });
    }
  };

  const handleQuickMuteTopic = useCallback(async (rawLabel: string, explicitKeywords?: string[]) => {
    const label = rawLabel.trim();
    if (!label) return;
    hapticTap(10);
    const kws =
      explicitKeywords && explicitKeywords.length > 0
        ? explicitKeywords
        : Array.from(
            new Set(
              label
                .split(/[,，、/]+/)
                .map((s) => s.trim().toLowerCase())
                .filter(Boolean)
                .flatMap((kw) =>
                  kw === '数学' || kw === 'lean' || kw === '数学/lean'
                    ? ['数学', 'lean', 'lean4', 'mathlib', 'blueprint', 'theorem', 'formal-mathematics']
                    : [kw],
                ),
            ),
          );
    const res = await defaultStudioRepository.execute({
      type: 'upsert_topic',
      input: {
        label: `屏蔽：${label}`,
        keywords: kws.length > 0 ? kws : [label.toLowerCase()],
        polarity: 'mute',
        weight: 0,
        muteBehavior: 'hide',
        color: 'rose',
      },
    });
    if (res.ok) {
      setStudioProfile(res.value.snapshot);
      setQuickMuteInput('');
      showQuickToast(`已屏蔽「${label}」相关推荐`, () => {
        void defaultStudioRepository.undo(res.value.undoPatch).then((u) => {
          if (u.ok) setStudioProfile(u.value);
        });
        setActionToast(null);
      });
    }
  }, [showQuickToast]);

  const handleQuickMuteCard = useCallback(
    (label: string, kws: string[]) => {
      void handleQuickMuteTopic(label, kws);
    },
    [handleQuickMuteTopic],
  );

  const handleQuickDeleteTopic = async (topicId: string, label: string) => {
    hapticTap(8);
    const res = await defaultStudioRepository.execute({ type: 'remove_topic', id: topicId });
    if (res.ok) {
      setStudioProfile(res.value.snapshot);
      showQuickToast(`已移除规则「${label}」`, () => {
        void defaultStudioRepository.undo(res.value.undoPatch).then((u) => {
          if (u.ok) setStudioProfile(u.value);
        });
        setActionToast(null);
      });
    }
  };

  const handleWeightSliderChange = (key: keyof RankingWeights, pct: number) => {
    const next: RankingWeights = {
      ...activeWeights,
      [key]: Math.max(0, Math.min(1, pct / 100)),
    };
    void saveReaderPrefs({
      rankingPreset: 'custom',
      rankingWeights: next,
    });
  };

  const bookmarkSet = useMemo(
    () => new Set(bookmarks.map((b) => b.paperId)),
    [bookmarks],
  );
  const readMap = useMemo(
    () => new Map(readStates.map((r) => [r.paperId, r])),
    [readStates],
  );

  const loadManifest = async (force = false, wsId = activeWorkspaceIdRef.current) => {
    const hasWarmCache = !force && cachedManifestByWorkspace.has(wsId);
    if (!hasWarmCache) {
      setLoading(true);
    } else if (wsId === activeWorkspaceIdRef.current) {
      setManifest(cachedManifestByWorkspace.get(wsId) ?? null);
      setLoading(false);
    }
    setError(null);
    try {
      const data = await fetchIndexManifest(force, wsId);
      cachedManifestByWorkspace.set(wsId, data);
      if (wsId === activeWorkspaceIdRef.current) {
        setManifest(data);
      }
    } catch (err) {
      if (wsId === activeWorkspaceIdRef.current) {
        setError(err instanceof Error ? err.message : '加载论文索引失败');
      }
    } finally {
      if (wsId === activeWorkspaceIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    const syncTemplates = () => setCustomSearchTemplates(loadCustomSearchTemplates(activeWorkspaceId));
    syncTemplates();
    return subscribeCustomSearchTemplates(syncTemplates);
  }, [activeWorkspaceId]);

  useEffect(() => {
    void loadManifest(false, activeWorkspaceId);
  }, [activeWorkspaceId]);

  const handleSelectWorkspace = (wsId: string) => {
    hapticTap(8);
    setActiveWorkspaceId(wsId);
  };

  const handleCreateWorkspace = async (input: {
    name: string;
    discipline: DisciplineId;
    icon?: WorkspaceIcon;
  }) => {
    const prevIds = new Set((workspacesSnap?.workspaces ?? []).map((w) => w.id));
    const res = await defaultWorkspaceRepository.execute({
      type: 'create_workspace',
      input,
    });
    if (!res.ok) {
      showQuickToast(res.message);
      return;
    }
    setWorkspacesSnap(res.value);
    const created = res.value.workspaces.find((w) => !prevIds.has(w.id));
    if (created) {
      setActiveWorkspaceId(created.id);
    }
    showQuickToast(`已创建科研空间「${input.name}」`);
  };

  const handleCompleteOnboarding = async (result: {
    selectedSubfields: string[];
    customKeywords: string[];
    rankingPreset: OnboardingRankingChoice;
  }) => {
    if (!activeWorkspace) return;
    const bundle = buildOnboardingBundle(
      activeWorkspace.discipline,
      result.selectedSubfields,
      result.customKeywords,
      result.rankingPreset,
    );
    await defaultStudioRepository.execute({
      type: 'import_bundle',
      bundle,
      mode: 'replace',
    });
    const wsRes = await defaultWorkspaceRepository.execute({
      type: 'complete_onboarding',
      workspaceId: activeWorkspace.id,
      selectedSubfields: result.selectedSubfields,
      rankingPreset: result.rankingPreset,
    });
    if (wsRes.ok) {
      setWorkspacesSnap(wsRes.value);
    }
    if (bundle.weights) {
      await saveReaderPrefs({
        rankingPreset: result.rankingPreset === 'balanced' ? 'balanced' : 'custom',
        rankingWeights: { ...DEFAULT_RANKING_WEIGHTS, ...bundle.weights },
      });
    }
    const latestProfile = await getStudioRepositoryForWorkspace(activeWorkspace.id).loadProfile();
    setStudioProfile(latestProfile);
    showQuickToast(`已完成「${activeWorkspace.name}」初始化配置，正在拉取实时文献…`);
    const isAutomatedTest = typeof navigator !== 'undefined' && Boolean(navigator.webdriver);
    if (!isAutomatedTest) {
      autoSyncedWorkspacesRef.current.add(activeWorkspace.id);
      void handleSyncLiveHf(false);
    }
  };

  const handleSkipOnboarding = async () => {
    if (!activeWorkspace) return;
    const wsRes = await defaultWorkspaceRepository.execute({
      type: 'complete_onboarding',
      workspaceId: activeWorkspace.id,
      selectedSubfields:
        activeWorkspace.selectedSubfields.length > 0
          ? activeWorkspace.selectedSubfields
          : activePack.onboardingOptions.slice(0, 2).map((o) => o.id),
    });
    if (wsRes.ok) {
      setWorkspacesSnap(wsRes.value);
    }
    showQuickToast('已跳过引导，正在为你同步实时文献…');
    const isAutomatedTest = typeof navigator !== 'undefined' && Boolean(navigator.webdriver);
    if (!isAutomatedTest) {
      autoSyncedWorkspacesRef.current.add(activeWorkspace.id);
      void handleSyncLiveHf(false);
    }
  };

  useEffect(() => {
    if (skipNextVisibleResetRef.current) {
      skipNextVisibleResetRef.current = false;
      return;
    }
    setVisibleCount(PAGE_SIZE);
  }, [activeTab, selectedDate, selectedTag, searchQuery, unreadOnly]);

  useEffect(() => {
    if (activeTab !== 'today' || !selectedDate) return;
    let mounted = true;
    const cacheKey = `${activeWorkspaceId}::${selectedDate}`;
    const warmDaily = cachedDailyByKey.get(cacheKey);
    if (warmDaily) {
      setDailyPapers(warmDaily);
    }
    fetchDailyBundle(selectedDate, false, activeWorkspaceId)
      .then((bundle) => {
        if (!mounted) return;
        const summaries = bundle.papers.map(paperToSummary);
        cachedDailyByKey.set(cacheKey, summaries);
        setDailyPapers(summaries);
      })
      .catch(() => {
        if (mounted && !warmDaily) setDailyPapers(null);
      });
    return () => {
      mounted = false;
    };
  }, [activeTab, selectedDate, cachedCount, syncVersion, activeWorkspaceId]);

  const handleSyncLiveHf = async (silent = false) => {
    if (syncingLive) return;
    const wsId = activeWorkspaceIdRef.current;
    const isAiWorkspace = activePack.id === 'ai-cs';
    setSyncingLive(true);
    if (!silent) setSyncNotice(null);
    let hfCount = 0;
    let hfDates = 0;
    let customCount = 0;
    let sourceOkCount = 0;
    let sourceTotalCount = 0;
    const errors: string[] = [];

    try {
      if (isAiWorkspace) {
        try {
          const res = await syncLiveHfPapers(7);
          hfCount = res.fetchedCount;
          hfDates = res.datesCount;
        } catch (err) {
          errors.push(err instanceof Error ? err.message : 'HF 论文拉取失败');
        }
      }

      // Always read the target workspace's fresh profile (avoid stale state across workspace switches)
      try {
        const profile = await getStudioRepositoryForWorkspace(wsId).loadProfile();
        const extraSources = profile.sources.filter(
          (s) => s.enabled && s.deletedAt === null && (!isAiWorkspace || s.kind !== 'hf_daily'),
        );
        sourceTotalCount = extraSources.length;
        if (extraSources.length > 0) {
          const ghCfg = await getGitHubTokenSettings();
          const fetcher = createSourceFetchPipeline();
          const batch = await fetcher.fetchAllEnabled(extraSources, {
            date: getLocalTodayIsoDate(),
            concurrency: 4,
            githubToken: ghCfg.token || undefined,
          });
          sourceOkCount = batch.succeeded.length;
          // WHY: Batch all telemetry + cachedPapers writes into a single IDB transaction each instead of
          // N sequential writes that would trigger N useLiveQuery storms & full-feed re-renders.
          const repo = getStudioRepositoryForWorkspace(wsId);
          const telemetryBatch: Array<{
            sourceId: string;
            fetchedAt: number;
            itemCount: number | null;
            error: string | null;
          }> = [];
          const papersToCache: Array<{
            id: string;
            workspaceId: string;
            date: string;
            paper: (typeof batch.succeeded)[number]['items'][number];
            markdown: null;
            source: 'live_custom';
            updatedAt: number;
          }> = [];
          for (const okRes of batch.succeeded) {
            customCount += okRes.items.length;
            telemetryBatch.push({
              sourceId: okRes.sourceId,
              fetchedAt: okRes.fetchedAt,
              itemCount: okRes.items.length,
              error: null,
            });
            for (const paper of okRes.items) {
              papersToCache.push({
                id: paper.id,
                workspaceId: wsId,
                date: paper.date,
                paper,
                markdown: null,
                source: 'live_custom',
                updatedAt: okRes.fetchedAt,
              });
            }
          }
          for (const failRes of batch.failed) {
            errors.push(`${failRes.sourceName}: ${failRes.message}`);
            telemetryBatch.push({
              sourceId: failRes.sourceId,
              fetchedAt: Date.now(),
              itemCount: null,
              error: failRes.message,
            });
          }
          if (telemetryBatch.length > 0) {
            if (repo.recordFetchTelemetryBatch) {
              await repo.recordFetchTelemetryBatch(telemetryBatch);
            } else {
              for (const t of telemetryBatch) {
                await repo.recordFetchTelemetry(t.sourceId, {
                  fetchedAt: t.fetchedAt,
                  itemCount: t.itemCount,
                  error: t.error,
                });
              }
            }
          }
          if (papersToCache.length > 0) {
            await saveCachedPapers(papersToCache);
          }
        }

        // Also live-fetch all Stork keyword subscriptions (boost topics with liveFetch !== false)
        const liveTopics = profile.topics.filter(
          (topic) => topic.polarity === 'boost' && topic.deletedAt === null && topic.liveFetch !== false,
        );
        if (liveTopics.length > 0) {
          const httpAdapter = createDefaultFeedHttpAdapter();
          const wsDiscipline: DisciplineId =
            workspacesSnap?.workspaces.find((w) => w.id === wsId)?.discipline ?? 'ai-cs';
          const repo = getStudioRepositoryForWorkspace(wsId);
          const subPapersToCache: Array<{
            id: string;
            workspaceId: string;
            date: string;
            paper: Awaited<ReturnType<typeof fetchPapersForKeywordSubscription>>['items'][number];
            markdown: null;
            source: 'live_custom';
            updatedAt: number;
          }> = [];
          for (const topic of liveTopics.slice(0, 8)) {
            const subRes = await fetchPapersForKeywordSubscription(
              topic,
              wsDiscipline,
              httpAdapter,
              { maxPerSource: 10, timeoutMs: 12_000 },
            );
            customCount += subRes.items.length;
            for (const paper of subRes.items) {
              subPapersToCache.push({
                id: paper.id,
                workspaceId: wsId,
                date: paper.date,
                paper,
                markdown: null,
                source: 'live_custom',
                updatedAt: subRes.fetchedAt,
              });
            }
            if (subRes.items.length > 0) {
              const upRes = await repo.execute({
                type: 'upsert_topic',
                input: {
                  id: topic.id,
                  label: topic.label,
                  keywords: topic.keywords,
                  query: topic.query,
                  authors: topic.authors,
                  journals: topic.journals,
                  liveFetch: topic.liveFetch ?? true,
                  lastFetchedAt: subRes.fetchedAt,
                  lastSeenAt: topic.lastSeenAt ?? null,
                  lastFetchedIds: subRes.items.map((p) => p.id).slice(0, 60),
                  polarity: topic.polarity,
                  weight: topic.weight,
                  muteBehavior: topic.muteBehavior,
                  color: topic.color,
                  pinned: topic.pinned,
                },
              });
              if (upRes.ok && wsId === activeWorkspaceIdRef.current) {
                setStudioProfile(upRes.value.snapshot);
              }
            }
          }
          if (subPapersToCache.length > 0) {
            await saveCachedPapers(subPapersToCache);
          }
        }
      } catch {
        // extra source errors are isolated
      }

      invalidateDataClientCache();
      const nextManifest = await fetchIndexManifest(true, wsId);
      if (wsId === activeWorkspaceIdRef.current) {
        setManifest(nextManifest);
        setSyncVersion((v) => v + 1);
      }

      // Jump cleanly to the newest active date matching the active channel (avoid stranding on 0-paper weekend dates!)
      const newestAny = nextManifest.available_dates[0];
      const newestForChannel =
        selectedType === 'all'
          ? newestAny
          : nextManifest.available_dates.find((d) =>
              nextManifest.recent_papers.some(
                (p) => p.date === d && (p.item_type ?? 'paper') === selectedType,
              ),
            ) ?? newestAny;
      if (newestForChannel && !silent && activeTab === 'today') {
        setSavedDate(newestForChannel);
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('date', newestForChannel);
        setSearchParams(nextParams, { replace: true });
      }

      if (hfCount > 0 || customCount > 0) {
        const parts: string[] = [];
        if (hfCount > 0) parts.push(`HF 近 ${hfDates} 天 ${hfCount} 篇`);
        if (customCount > 0) {
          const customLabel =
            activePack.id === 'github-radar'
              ? 'GitHub 开源项目'
              : activePack.id === 'medicine'
                ? '开放医学文献'
                : '多源扩展';
          const srcTag = sourceTotalCount > 0 ? `（${sourceOkCount}/${sourceTotalCount}源）` : '';
          parts.push(`${customLabel} ${customCount} 条${srcTag}`);
        }
        if (newestAny && newestForChannel && newestAny !== newestForChannel && selectedType === 'paper') {
          parts.push(`最新论文 ${newestForChannel}（${newestAny} 有多源动态）`);
        } else if (newestAny) {
          parts.push(`最新 ${newestAny}`);
        }
        setSyncNotice(`情报已刷新：${parts.join(' · ')}`);
      } else if (!silent) {
        setSyncNotice(
          errors[0] ??
            (isAiWorkspace
              ? '暂未拉取到更新内容，请检查当前网络是否可直连 HuggingFace / GitHub'
              : '暂未拉取到新增开放文献，请确认网络或前往研究工作台测试医学信源'),
        );
      }
    } finally {
      setSyncingLive(false);
    }
  };

  // Auto-refresh once per workspace in production / Android shell when still on stale or seed-only data
  useEffect(() => {
    if (!manifest || syncingLive) return;
    if (activeWorkspace && !activeWorkspace.onboardingCompleted) return;
    if (autoSyncedWorkspacesRef.current.has(activeWorkspaceId)) return;
    if (typeof navigator !== 'undefined' && navigator.webdriver) return;
    const latest = manifest.available_dates[0];
    const today = getLocalTodayIsoDate();
    const isSeedOnly = manifest.recent_papers.length <= 10;
    const isBehindToday = !latest || latest < today;
    if (!isSeedOnly && !isBehindToday) return;
    autoSyncedWorkspacesRef.current.add(activeWorkspaceId);
    void handleSyncLiveHf(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manifest, activeWorkspaceId, activeWorkspace?.onboardingCompleted]);

  // Per-date counts across all types AND per channel for the Tactical Date Mission Ribbon
  const dateStatsMap = useMemo(() => {
    const map = new Map<
      string,
      { total: number; cleared: number; byType: Record<IntelItemType, number> }
    >();
    for (const p of manifest?.recent_papers ?? []) {
      const entry = map.get(p.date) ?? {
        total: 0,
        cleared: 0,
        byType: { paper: 0, repo: 0, blog: 0, discussion: 0 },
      };
      entry.total += 1;
      const itemType: IntelItemType = p.item_type ?? 'paper';
      entry.byType[itemType] += 1;
      if (readMap.get(p.id)?.isRead) entry.cleared += 1;
      map.set(p.date, entry);
    }
    return map;
  }, [manifest, readMap]);

  const latestDateForSelectedType = useMemo(() => {
    const dates = manifest?.available_dates ?? [];
    if (selectedType === 'all') return dates[0] ?? null;
    return dates.find((d) => (dateStatsMap.get(d)?.byType[selectedType] ?? 0) > 0) ?? null;
  }, [manifest, selectedType, dateStatsMap]);

  const windowTabCounts = useMemo(() => {
    const papers = manifest?.recent_papers ?? [];
    const anchor = manifest?.available_dates[0] ?? selectedDate;
    let today = 0;
    let trending = 0;
    let month = 0;
    let all = 0;
    for (const p of papers) {
      if (selectedType !== 'all' && (p.item_type ?? 'paper') !== selectedType) continue;
      all += 1;
      if (!selectedDate || p.date === selectedDate) today += 1;
      if (!anchor || isWithinDays(p.date, anchor, 7)) trending += 1;
      if (!anchor || isWithinDays(p.date, anchor, 30)) month += 1;
    }
    return { today, trending, month, all };
  }, [manifest, selectedDate, selectedType]);

  const rawWindowList = useMemo<IndexPaperSummary[]>(() => {
    if (!manifest) return [];
    if (activeTab === 'today') {
      return (
        dailyPapers ??
        manifest.recent_papers.filter((p) => !selectedDate || p.date === selectedDate)
      );
    }
    if (activeTab === 'trending') {
      const anchor = manifest.available_dates[0] ?? selectedDate;
      return manifest.recent_papers.filter((p) => !anchor || isWithinDays(p.date, anchor, 7));
    }
    if (activeTab === 'month') {
      const anchor = manifest.available_dates[0] ?? selectedDate;
      return manifest.recent_papers.filter((p) => !anchor || isWithinDays(p.date, anchor, 30));
    }
    return manifest.recent_papers;
  }, [manifest, activeTab, dailyPapers, selectedDate]);

  const activeLabRules = useMemo(
    () =>
      labExtensions.filter(
        (e) => e.enabled && e.deletedAt === null && e.payload.kind === 'filter_rank_rule',
      ),
    [labExtensions],
  );

  const pinnedFeedWidgets = useMemo(
    () =>
      labExtensions.filter(
        (e) =>
          e.enabled &&
          e.deletedAt === null &&
          e.pinnedTo === 'feed_top' &&
          e.payload.kind === 'view_widget',
      ),
    [labExtensions],
  );

  const evaluatedFeed = useMemo(() => {
    if (!studioProfile) {
      const fallbackItems: EvaluatedFeedItem[] = rawWindowList
        .map((item) => ({
          item,
          finalScore: computeWeightedScore(item, activeWeights, localTagAffinity),
          effectiveBreakdown: item.score_breakdown ?? {
            total: item.metrics.relevance_score,
            resonance: 3.2,
            popularity: 5.0,
            topic_match: 5.0,
            freshness: 8.0,
            authority: 8.0,
          },
          matchedTopics: [],
          mutedBy: [],
          demoted: false,
        }))
        .sort((a, b) => b.finalScore - a.finalScore);
      return {
        items: fallbackItems,
        hiddenBySourceCount: 0,
        hiddenByMuteCount: 0,
        topicMatchCounts: {} as Record<string, number>,
      };
    }
    return evaluateFeedWithProfile(rawWindowList, studioProfile, activeWeights, {
      focusTopicId,
      includeHiddenMuted: revealHiddenMuted,
      labRules: activeLabRules,
    });
  }, [
    rawWindowList,
    studioProfile,
    activeWeights,
    localTagAffinity,
    focusTopicId,
    revealHiddenMuted,
    activeLabRules,
  ]);

  const evalById = useMemo(() => {
    const map = new Map<string, EvaluatedFeedItem>();
    for (const row of evaluatedFeed.items) {
      map.set(row.item.id, row);
    }
    return map;
  }, [evaluatedFeed]);

  const scoreMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of evaluatedFeed.items) {
      map.set(row.item.id, row.finalScore);
    }
    return map;
  }, [evaluatedFeed]);

  const baseList = useMemo<IndexPaperSummary[]>(() => {
    const items = evaluatedFeed.items.map((r) => r.item);
    if (feedSortMode === 'impact') {
      return [...items].sort(
        (a, b) =>
          computeImpactSortValue(b) - computeImpactSortValue(a) ||
          (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0),
      );
    }
    if (feedSortMode === 'latest' || activeTab === 'all') {
      return [...items].sort(
        (a, b) =>
          b.date.localeCompare(a.date) ||
          (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0),
      );
    }
    return items;
  }, [evaluatedFeed, activeTab, scoreMap, feedSortMode]);

  const activeFocusTopic = useMemo(
    () => (focusTopicId && studioProfile ? studioProfile.topics.find((t) => t.id === focusTopicId) ?? null : null),
    [focusTopicId, studioProfile],
  );

  const boostTopics = useMemo<InterestTopicRecord[]>(() => {
    if (!studioProfile) return [];
    return studioProfile.topics.filter((t) => t.polarity === 'boost' && t.deletedAt === null);
  }, [studioProfile]);

  const subscriptionMatchStats = useMemo(() => {
    const stats = new Map<string, { count: number; newCount: number }>();
    for (const topic of boostTopics) {
      const matchedIds: string[] = [];
      for (const item of rawWindowList) {
        if (matchesKeywordSubscription(item, topic)) {
          matchedIds.push(item.id);
        }
      }
      stats.set(topic.id, {
        count: matchedIds.length,
        newCount: countNewSubscriptionHits(rawWindowList, topic),
      });
    }
    return stats;
  }, [boostTopics, rawWindowList]);

  const handleFocusSubscriptionChip = useCallback(
    async (topic: InterestTopicRecord) => {
      hapticTap(6);
      const isActive = focusTopicId === topic.id;
      setFocusTopicId(isActive ? null : topic.id);
      if (!isActive) {
        setSelectedTag('全部');
        const wsId = activeWorkspaceIdRef.current;
        const repo = getStudioRepositoryForWorkspace(wsId);
        const now = Date.now();
        const res = await repo.execute({
          type: 'upsert_topic',
          input: {
            id: topic.id,
            label: topic.label,
            keywords: topic.keywords,
            query: topic.query,
            authors: topic.authors,
            journals: topic.journals,
            liveFetch: topic.liveFetch ?? true,
            lastFetchedAt: topic.lastFetchedAt ?? null,
            lastSeenAt: now,
            lastFetchedIds: topic.lastFetchedIds ?? [],
            polarity: topic.polarity,
            weight: topic.weight,
            muteBehavior: topic.muteBehavior,
            color: topic.color,
            pinned: topic.pinned,
          },
        });
        if (res.ok && wsId === activeWorkspaceIdRef.current) {
          setStudioProfile(res.value.snapshot);
        }
      }
    },
    [focusTopicId],
  );

  const handleQuickSubscribe = useCallback(
    async (overrideQuery?: string) => {
      const q = (overrideQuery ?? quickSubQuery).trim();
      const authors = quickSubAuthor
        .split(/[,，;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const journals = quickSubJournal
        .split(/[,，;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (!q && authors.length === 0 && journals.length === 0) return;

      setQuickSubBusy(true);
      try {
        const wsId = activeWorkspaceIdRef.current;
        const wsDiscipline: DisciplineId = activeWorkspace?.discipline ?? 'ai-cs';
        const repo = getStudioRepositoryForWorkspace(wsId);
        const terms = extractPositiveTerms(q);
        const label =
          q ||
          (authors.length > 0 ? `作者:${authors[0]}` : `期刊:${journals[0]}`);
        const createRes = await repo.execute({
          type: 'upsert_topic',
          input: {
            label,
            keywords: terms.length > 0 ? terms : q ? [q.toLowerCase()] : [],
            query: q || undefined,
            authors: authors.length > 0 ? authors : undefined,
            journals: journals.length > 0 ? journals : undefined,
            liveFetch: true,
            polarity: 'boost',
            weight: 4.2,
            color: 'cyan',
            pinned: true,
          },
        });
        if (!createRes.ok) {
          showQuickToast(createRes.message);
          return;
        }
        setStudioProfile(createRes.value.snapshot);
        const createdTopic = createRes.value.snapshot.topics.find(
          (t) => t.label === label && t.deletedAt === null,
        );
        setQuickSubQuery('');
        setQuickSubAuthor('');
        setQuickSubJournal('');
        setQuickSubOpen(false);
        if (createdTopic) {
          setFocusTopicId(createdTopic.id);
          setSelectedTag('全部');
          showQuickToast(t(`已订阅「${label}」，正在全网拉取...`, `Subscribed "${label}", fetching...`));
          const http = createDefaultFeedHttpAdapter();
          const fetchRes = await fetchPapersForKeywordSubscription(
            createdTopic,
            wsDiscipline,
            http,
            { maxPerSource: 12, timeoutMs: 12_000 },
          );
          if (fetchRes.items.length > 0) {
            await saveCachedPapers(
              fetchRes.items.map((paper) => ({
                id: paper.id,
                workspaceId: wsId,
                date: paper.date,
                paper,
                markdown: null,
                source: 'live_custom' as const,
                updatedAt: fetchRes.fetchedAt,
              })),
            );
            const markRes = await repo.execute({
              type: 'upsert_topic',
              input: {
                id: createdTopic.id,
                label: createdTopic.label,
                keywords: createdTopic.keywords,
                query: createdTopic.query,
                authors: createdTopic.authors,
                journals: createdTopic.journals,
                liveFetch: true,
                lastFetchedAt: fetchRes.fetchedAt,
                lastSeenAt: fetchRes.fetchedAt,
                lastFetchedIds: fetchRes.items.map((p) => p.id).slice(0, 60),
                polarity: createdTopic.polarity,
                weight: createdTopic.weight,
                muteBehavior: createdTopic.muteBehavior,
                color: createdTopic.color,
                pinned: createdTopic.pinned,
              },
            });
            if (markRes.ok && wsId === activeWorkspaceIdRef.current) {
              setStudioProfile(markRes.value.snapshot);
            }
            invalidateDataClientCache();
            await loadManifest(true, wsId);
            showQuickToast(
              t(`「${label}」已拉取 ${fetchRes.items.length} 篇文献`, `"${label}": fetched ${fetchRes.items.length} papers`),
            );
          } else {
            showQuickToast(
              t(`已订阅「${label}」（暂未拉到新文献，可稍后刷新）`, `Subscribed "${label}"`),
            );
          }
        }
      } finally {
        setQuickSubBusy(false);
      }
    },
    [quickSubQuery, quickSubAuthor, quickSubJournal, activeWorkspace?.discipline, showQuickToast, t],
  );

  const handleLiveSearchNow = useCallback(async () => {
    const q = searchQuery.trim();
    if (q.length < 2 || liveSearchBusy) return;
    setLiveSearchBusy(true);
    try {
      const wsId = activeWorkspaceIdRef.current;
      const wsDiscipline: DisciplineId = activeWorkspace?.discipline ?? 'ai-cs';
      const res = await searchLiveAcrossSources(
        q,
        wsDiscipline,
        createDefaultFeedHttpAdapter(),
        { maxPerSource: 12, timeoutMs: 12_000 },
      );
      if (res.items.length > 0) {
        await saveCachedPapers(
          res.items.map((paper) => ({
            id: paper.id,
            workspaceId: wsId,
            date: paper.date,
            paper,
            markdown: null,
            source: 'live_custom' as const,
            updatedAt: res.fetchedAt,
          })),
        );
        invalidateDataClientCache();
        await loadManifest(true, wsId);
        showQuickToast(
          t(`全网查到 ${res.items.length} 篇最新文献`, `Found ${res.items.length} papers across open APIs`),
        );
      } else {
        showQuickToast(
          t('全网检索暂无新结果，可尝试英文关键词或布尔式', 'No live results found; try English or boolean query'),
        );
      }
    } finally {
      setLiveSearchBusy(false);
    }
  }, [searchQuery, liveSearchBusy, activeWorkspace?.discipline, showQuickToast, t]);

  const preTagScopePapers = useMemo(() => {
    return baseList.filter((paper) => {
      if (selectedType !== 'all' && (paper.item_type ?? 'paper') !== selectedType) {
        return false;
      }
      if (activePack.cardSchema === 'clinical_ebm' && clinicalFilter !== 'all') {
        const design = paper.clinical_card?.study_design;
        if (clinicalFilter === 'rct_meta' && design !== 'rct' && design !== 'meta_analysis') {
          return false;
        }
        if (clinicalFilter === 'guideline' && design !== 'guideline') return false;
        if (clinicalFilter === 'oa' && !paper.open_access) return false;
        if (clinicalFilter === 'preprint' && design !== 'preprint') return false;
        if (clinicalFilter === 'basic' && design !== 'basic_science') return false;
      }
      if (activePack.cardSchema === 'repo_intel' && repoFilter !== 'all') {
        const cat = paper.repo_card?.category;
        if (repoFilter === 'trending' && !(paper.repo_card?.stars_delta && paper.repo_card.stars_delta > 0)) {
          return false;
        }
        if (repoFilter !== 'trending' && cat !== repoFilter) {
          return false;
        }
      }
      if (unreadOnly && readMap.get(paper.id)?.isRead) {
        return false;
      }
      if (oaOnly && !resolveFullTextCapability(paper).available) {
        return false;
      }
      return true;
    });
  }, [baseList, selectedType, activePack.cardSchema, clinicalFilter, repoFilter, unreadOnly, oaOnly, readMap]);

  const boostTagKeywords = useMemo(() => {
    if (!studioProfile) return [] as string[];
    return studioProfile.topics
      .filter((topic) => topic.polarity === 'boost' && topic.deletedAt === null)
      .flatMap((topic) => [topic.label, ...topic.keywords]);
  }, [studioProfile]);

  const organizedTags = useMemo(
    () =>
      buildOrganizedFeedTags(preTagScopePapers, {
        selectedTag,
        boostKeywords: boostTagKeywords,
        limit: 24,
      }),
    [preTagScopePapers, selectedTag, boostTagKeywords],
  );

  const typeCounts = useMemo(() => {
    const counts: Record<'all' | IntelItemType, number> = {
      all: baseList.length,
      paper: 0,
      repo: 0,
      blog: 0,
      discussion: 0,
    };
    for (const p of baseList) {
      const t: IntelItemType = p.item_type ?? 'paper';
      counts[t] += 1;
    }
    return counts;
  }, [baseList]);

  // Pre-build lowercase search haystacks once per baseList change so keystroke filtering is O(N) pure .includes()
  const searchHaystackById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of baseList) {
      map.set(
        p.id,
        `${p.title_zh}\n${p.title_en}\n${p.one_liner_zh}\n${p.tags.join(' ')}\n${p.authors.join(' ')}\n${p.id}`.toLowerCase(),
      );
    }
    return map;
  }, [baseList]);

  const filteredPapers = useMemo(() => {
    const rawQ = searchQuery.trim();
    const isStructuredQuery =
      rawQ.length > 0 &&
      (/\b(?:AND|OR|NOT)\b/.test(rawQ) ||
        /(?:^|\s)(?:au|author|journal|venue|ti|title):/i.test(rawQ) ||
        rawQ.includes('"') ||
        /(?:^|\s)-[a-zA-Z0-9\u4e00-\u9fff]/.test(rawQ));
    const q = rawQ.toLowerCase();
    const searchTerms = q && !isStructuredQuery ? q.split(/\s+/).filter(Boolean) : null;
    const transientSub: InterestTopicRecord | null = isStructuredQuery
      ? {
          id: 'transient-search',
          label: rawQ,
          keywords: [],
          query: rawQ,
          polarity: 'boost',
          weight: 1,
          muteBehavior: 'hide',
          color: 'cyan',
          pinned: false,
          createdAt: 0,
          updatedAt: 0,
          deletedAt: null,
        }
      : null;

    return preTagScopePapers.filter((paper) => {
      if (!paperMatchesSelectedTag(paper, selectedTag)) {
        return false;
      }
      if (transientSub) {
        return matchesKeywordSubscription(paper, transientSub);
      }
      if (!searchTerms) return true;
      const haystack = searchHaystackById.get(paper.id);
      if (haystack !== undefined) {
        return searchTerms.every((term) => haystack.includes(term));
      }
      return matchesSearch(paper, searchQuery);
    });
  }, [preTagScopePapers, searchHaystackById, selectedTag, searchQuery]);

  const pagedPapers = useMemo(
    () => filteredPapers.slice(0, visibleCount),
    [filteredPapers, visibleCount],
  );

  // Restore exact card-anchored scroll position synchronously before paint with a short settle guard
  // (resists Chromium WebView popstate scroll resets & async layout shifts, while canceling instantly on user touch)
  useLayoutEffect(() => {
    const pending = pendingScrollRestoreRef.current;
    if (!pending || loading || pagedPapers.length === 0) return;
    if (typeof window === 'undefined') return;

    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    const timers: Array<ReturnType<typeof setTimeout>> = [];

    const detachGuards = () => {
      if (cancelled) return;
      cancelled = true;
      isRestoringScrollRef.current = false;
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      for (const id of timers) clearTimeout(id);
      window.removeEventListener('touchstart', finishRestore);
      window.removeEventListener('pointerdown', finishRestore);
      window.removeEventListener('wheel', finishRestore);
      window.removeEventListener('keydown', finishRestore);
    };

    const finishRestore = () => {
      pendingScrollRestoreRef.current = null;
      detachGuards();
    };

    const applyExactScroll = () => {
      if (cancelled) return;
      isRestoringScrollRef.current = true;
      let targetY = pending.scrollY;
      if (pending.lastPaperId && pending.lastPaperOffsetTop !== null) {
        const cardEl = document.querySelector<HTMLElement>(
          `[data-paper-id="${escapeAttrValue(pending.lastPaperId)}"]`,
        );
        if (cardEl) {
          const cardDocTop = cardEl.getBoundingClientRect().top + window.scrollY;
          const anchored = Math.round(cardDocTop - pending.lastPaperOffsetTop);
          if (Number.isFinite(anchored) && anchored >= 0) {
            targetY = anchored;
          }
        }
      }
      const maxScroll = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight,
      );
      const clamped = Math.max(0, Math.min(targetY, maxScroll));
      window.scrollTo(0, clamped);
      lastLiveScrollYRef.current = clamped;
    };

    window.addEventListener('touchstart', finishRestore, { passive: true });
    window.addEventListener('pointerdown', finishRestore, { passive: true });
    window.addEventListener('wheel', finishRestore, { passive: true });
    window.addEventListener('keydown', finishRestore, { passive: true });

    // Frame 0 synchronous restore before first paint
    applyExactScroll();
    // Re-apply across next 2 animation frames + 120ms/260ms settle checkpoints in case WebView popstate
    // or content-visibility/Dexie async updates shift card heights right after mount.
    raf1 = window.requestAnimationFrame(() => {
      applyExactScroll();
      raf2 = window.requestAnimationFrame(() => {
        applyExactScroll();
      });
    });
    timers.push(setTimeout(applyExactScroll, 120));
    timers.push(
      setTimeout(() => {
        applyExactScroll();
        finishRestore();
      }, 280),
    );

    return () => {
      // WHY: Only detach timers/listeners on effect re-run (e.g. pagedPapers.length changing from 5->20)
      // without clearing pendingScrollRestoreRef, so the re-run still completes exact scroll restoration!
      detachGuards();
    };
  }, [loading, pagedPapers.length, activeWorkspaceId]);
  const remainingCount = Math.max(0, filteredPapers.length - pagedPapers.length);

  const pagedPapersRef = useRef<IndexPaperSummary[]>(pagedPapers);
  pagedPapersRef.current = pagedPapers;
  const pagedVisibleSignature = useMemo(
    () => pagedPapers.map((p) => p.id).join('|'),
    [pagedPapers],
  );

  // Auto-translate English feed card titles when translateFeedTitles is enabled in Chinese UI (cached in IndexedDB)
  useEffect(() => {
    if (isEn || !translateFeedTitles || !pagedVisibleSignature || titleTranslatingRef.current) return;
    const CJK_RE = /[\u4e00-\u9fff]/;
    const missing = pagedPapersRef.current.filter(
      (p) => !CJK_RE.test(p.title_zh) && !titleTranslationsRef.current[p.id],
    );
    if (missing.length === 0) return;

    let cancelled = false;
    titleTranslatingRef.current = true;
    setTranslatingTitles(true);

    void (async () => {
      try {
        const [byok, deepl, latestPrefs] = await Promise.all([
          getByokSettings(),
          getDeepLSettings(),
          getReaderPrefs(),
        ]);
        const engine = latestPrefs.translationEngine ?? 'free_nmt';
        const batchSize = engine === 'deepl' ? 12 : 8;

        for (let offset = 0; offset < missing.length && !cancelled; offset += batchSize) {
          const slice = missing.slice(offset, offset + batchSize);
          const blocks: MarkdownBlock[] = slice.map((p, idx) => ({
            index: idx,
            kind: 'paragraph',
            raw: p.title_en,
            hash: p.id,
            translatable: true,
          }));
          try {
            const { translations: res, usedSource } = await translateBlocksWithEngine({
              engine,
              blocks,
              paperTitle: 'HF PaperPulse Feed Titles',
              byok,
              deepl,
            });
            if (cancelled) break;
            const entries = Object.entries(res).map(([blockHash, zh]) => ({
              blockHash,
              zh,
              source: usedSource,
            }));
            if (entries.length > 0) {
              await savePaperTranslations('__feed_titles__', entries);
              const merged = { ...titleTranslationsRef.current, ...res };
              cachedTitleTranslations = merged;
              titleTranslationsRef.current = merged;
              setTitleTranslations(merged);
            }
          } catch {
            // Stop gracefully on offline/network error without breaking the feed
            break;
          }
        }
      } finally {
        titleTranslatingRef.current = false;
        if (!cancelled) setTranslatingTitles(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [translateFeedTitles, pagedVisibleSignature]);

  const handleDateChange = (nextDate: string) => {
    hapticTap(8);
    setActiveTab('today');
    setSavedDate(nextDate);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('date', nextDate);
    setSearchParams(nextParams, { replace: true });

    // If user taps a weekend/non-paper date that has 0 items in current channel but >0 multi-source items,
    // auto-switch to "全源" instead of stranding them on an empty screen!
    if (selectedType !== 'all') {
      const stat = dateStatsMap.get(nextDate);
      if (stat && stat.byType[selectedType] === 0 && stat.total > 0) {
        const prevType = selectedType;
        setSelectedType('all');
        const labelMap: Record<IntelItemType, string> = {
          paper: '论文',
          repo: '开源',
          blog: '博客',
          discussion: '社区',
        };
        showQuickToast(
          `${nextDate.slice(5)} 暂无${labelMap[prevType]}，已切至「全源」(${stat.total}条)`,
          () => {
            setSelectedType(prevType);
            setActionToast(null);
          },
        );
      }
    }
  };

  const availableDates = useMemo(() => {
    const all = manifest?.available_dates ?? [];
    // Hide empty 0-item weekend stubs so every tile in the ribbon has real intel
    const nonEmpty = all.filter((d) => (dateStatsMap.get(d)?.total ?? 0) > 0);
    return nonEmpty.length > 0 ? nonEmpty : all;
  }, [manifest, dateStatsMap]);
  const todayIso = getLocalTodayIsoDate();
  const ribbonDateItems = useMemo(
    () =>
      availableDates.slice(0, 60).map((d) => ({
        date: d,
        parts: parseDateParts(d, todayIso),
      })),
    [availableDates, todayIso],
  );
  const selectedDateIdx = availableDates.indexOf(selectedDate);
  const canStepNewer = selectedDateIdx > 0;
  const canStepOlder = selectedDateIdx >= 0 && selectedDateIdx < availableDates.length - 1;

  const handleSmartImportSubmit = useCallback(async () => {
    const trimmed = smartImportInput.trim();
    if (!trimmed || smartImporting) return;
    setSmartImporting(true);
    setSmartImportError(null);
    try {
      const imported = await importAnySourceToWorkspace(trimmed, activeWorkspaceIdRef.current);
      setSmartImportOpen(false);
      setSmartImportInput('');
      setSyncNotice(
        `已识别「${imported.outcome.profile.kindLabel}」并导入：${imported.paper.title_en.slice(0, 60)}`,
      );
      void loadManifest(true, activeWorkspaceIdRef.current);
      navigate(`/paper/${encodeURIComponent(imported.paper.id)}`);
    } catch (err) {
      setSmartImportError(err instanceof Error ? err.message : '导入失败，请检查链接或网络');
    } finally {
      setSmartImporting(false);
    }
  }, [smartImportInput, smartImporting, loadManifest, navigate]);

  const handleLocalFileImport = useCallback(
    async (file: File | null) => {
      if (!file || smartImporting) return;
      setSmartImporting(true);
      setSmartImportError(null);
      try {
        const buffer = await file.arrayBuffer();
        const imported = await importLocalFileToWorkspace(
          {
            name: file.name,
            bytes: new Uint8Array(buffer),
            type: file.type,
          },
          activeWorkspaceIdRef.current,
        );
        setSmartImportOpen(false);
        setSmartImportInput('');
        setSyncNotice(
          `已转换「${imported.outcome.profile.kindLabel}」并导入：${imported.paper.title_en.slice(0, 60)}`,
        );
        void loadManifest(true, activeWorkspaceIdRef.current);
        navigate(`/paper/${encodeURIComponent(imported.paper.id)}`);
      } catch (err) {
        setSmartImportError(err instanceof Error ? err.message : '本地文件转换失败，请确认文件未加密且包含文字层');
      } finally {
        setSmartImporting(false);
        if (localFileInputRef.current) {
          localFileInputRef.current.value = '';
        }
      }
    },
    [smartImporting, loadManifest, navigate],
  );

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.clientX > 28) {
      headerDragRef.current = { startX: e.clientX, active: true };
    }
  };
  const handleHeaderPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!headerDragRef.current.active) return;
    headerDragRef.current.active = false;
    if (e.clientX - headerDragRef.current.startX > 48) {
      setDrawerOpen(true);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] tac-grid-bg pb-12">
      {/* Global AI Agent Command Center Side-Drawer (mounted lazily when opened to avoid idle IDB subscriptions) */}
      {drawerOpen && (
        <AgentCommandDrawer
          open
          onClose={() => setDrawerOpen(false)}
          onSyncedLive={() => void loadManifest(true, activeWorkspaceIdRef.current)}
          onSelectWorkspace={handleSelectWorkspace}
          onCreateWorkspace={handleCreateWorkspace}
        />
      )}

      {/* Researcher 2-Step Onboarding Modal (auto-opens for uninitialized workspaces like medicine) */}
      {activeWorkspace && !activeWorkspace.onboardingCompleted && (
        <OnboardingModal
          open
          workspace={activeWorkspace}
          pack={activePack}
          onComplete={handleCompleteOnboarding}
          onSkip={handleSkipOnboarding}
        />
      )}

      {/* Smart Source-Analyzing URL/DOI/arXiv/PMID/GitHub Importer Modal */}
      {smartImportOpen && (
        <div
          data-testid="smart-import-modal"
          className="sp-backdrop-in fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-[2px] p-3"
          onClick={() => {
            if (!smartImporting) setSmartImportOpen(false);
          }}
        >
          <div
            className="sp-modal-pop w-full max-w-lg rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] p-4 shadow-2xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Radar className="w-4 h-4 text-[var(--accent)]" />
                <h2 className="text-sm font-bold text-[var(--text)]">智能来源分析导入</h2>
              </div>
              <button
                type="button"
                disabled={smartImporting}
                onClick={() => setSmartImportOpen(false)}
                aria-label="关闭导入弹窗"
                className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)] disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
              粘贴任意论文或技术链接、DOI、arXiv ID、PMID/PMCID、GitHub 仓库/文件或 PDF 地址，自动分析来源并匹配开放全文（JATS / TeX / PDF / OA 镜像）转入阅读。
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSmartImportSubmit();
              }}
              className="space-y-2.5"
            >
              <input
                type="text"
                autoFocus
                value={smartImportInput}
                onChange={(e) => {
                  setSmartImportInput(e.target.value);
                  if (smartImportError) setSmartImportError(null);
                }}
                data-testid="smart-import-input"
                placeholder="例如：10.1038/s41586-021-03819-2 或 https://arxiv.org/abs/2501.12345"
                className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />

              {!smartImportInput.trim() && (
                <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                  <span className="text-[var(--text-muted)]">支持格式：</span>
                  {[
                    { label: 'DOI', sample: '10.1038/s41586-021-03819-2' },
                    { label: 'arXiv', sample: '1706.03762' },
                    { label: 'PMC', sample: 'PMC8371605' },
                    { label: 'GitHub', sample: 'deepseek-ai/FlashMLA' },
                  ].map((ex) => (
                    <button
                      key={ex.label}
                      type="button"
                      onClick={() => setSmartImportInput(ex.sample)}
                      className="rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                    >
                      {ex.label}
                    </button>
                  ))}
                </div>
              )}

              {smartImportPreview && (
                <div
                  data-testid="smart-import-preview"
                  className="rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] p-2.5 space-y-1.5 text-[11px]"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-semibold text-[var(--accent-text)] border border-[var(--accent)]/30">
                      识别为：{smartImportPreview.kindLabel}
                    </span>
                    {smartImportPreview.identifiers.arxivId && (
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        arXiv:{smartImportPreview.identifiers.arxivId}
                      </span>
                    )}
                    {smartImportPreview.identifiers.doi && (
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        DOI:{smartImportPreview.identifiers.doi}
                      </span>
                    )}
                    {smartImportPreview.identifiers.pmcid && (
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {smartImportPreview.identifiers.pmcid}
                      </span>
                    )}
                    {smartImportPreview.identifiers.pmid && (
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        PMID:{smartImportPreview.identifiers.pmid}
                      </span>
                    )}
                    {smartImportPreview.identifiers.githubRepo && (
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {smartImportPreview.identifiers.githubRepo}
                      </span>
                    )}
                  </div>
                  <div className="text-[10.5px] text-[var(--text-secondary)] leading-relaxed">
                    <span className="text-[var(--text-muted)]">规划链路：</span>
                    {smartImportPreview.plannedStrategies
                      .slice(0, 5)
                      .map((s) => STRATEGY_LABELS[s] ?? s)
                      .join(' → ')}
                  </div>
                </div>
              )}

              {smartImportError && (
                <p className="rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-500">
                  {smartImportError}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center">
                  <input
                    ref={localFileInputRef}
                    type="file"
                    accept=".pdf,.md,.markdown,.txt,.tex,.tar.gz,.tgz,.html,.htm,application/pdf,text/markdown,text/plain,text/html"
                    data-testid="smart-import-file-input"
                    className="hidden"
                    onChange={(e) => {
                      const picked = e.target.files?.[0] ?? null;
                      void handleLocalFileImport(picked);
                    }}
                  />
                  <button
                    type="button"
                    data-testid="smart-import-local-file-btn"
                    disabled={smartImporting}
                    onClick={() => localFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] disabled:opacity-50"
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    <span>{t('导入本地 PDF / 文档', 'Import Local PDF / Doc')}</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={smartImporting}
                    onClick={() => setSmartImportOpen(false)}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-50"
                  >
                    {t('取消', 'Cancel')}
                  </button>
                  <button
                    type="submit"
                    data-testid="smart-import-submit-btn"
                    disabled={smartImporting || !smartImportInput.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--btn-accent-text)] disabled:opacity-50"
                  >
                    {smartImporting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Link2 className="w-3.5 h-3.5" />
                    )}
                    <span>{smartImporting ? t('正在分析抓取…', 'Analyzing & Fetching…') : t('分析并转入正文', 'Analyze & Open')}</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tactical HUD Sticky Header (solid opaque surface avoids Android WebView per-frame backdrop-blur GPU stalls) */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)] shadow-[0_4px_16px_rgba(0,0,0,0.06)]">
        {/* Top Luminous Discipline Accent Strip */}
        <div
          className={`h-[2.5px] w-full transition-colors duration-300 ${
            activePack.id === 'medicine'
              ? 'bg-gradient-to-r from-emerald-400 via-teal-400 to-transparent'
              : activePack.id === 'github-radar'
                ? 'bg-gradient-to-r from-violet-400 via-fuchsia-400 to-transparent'
                : 'bg-gradient-to-r from-[var(--accent)] via-[var(--accent-secondary)] to-transparent'
          }`}
        />

        <div className="mx-auto max-w-2xl px-3 pt-2.5 pb-2 space-y-2">
          {/* Row 1: Classic Direct Navigation Header (no bottom tab bar) */}
          <div
            onPointerDown={handleHeaderPointerDown}
            onPointerUp={handleHeaderPointerUp}
            className="flex items-center justify-between gap-1.5 min-w-0"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                data-testid="agent-drawer-trigger"
                onClick={() => {
                  hapticTap(10);
                  setDrawerOpen(true);
                }}
                aria-label="切换或管理科研空间"
                title="点击打开科研空间与快捷导航抽屉"
                className="inline-flex items-center gap-1 rounded-xl border border-[var(--accent)]/55 bg-[var(--accent-soft)] px-2 py-1.5 text-xs font-bold text-[var(--accent-text)] active:scale-95 transition-transform min-w-0 max-w-[155px]"
              >
                {activePack.id === 'medicine' ? (
                  <Stethoscope className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : activePack.id === 'github-radar' ? (
                  <GitBranch className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                ) : (
                  <Cpu className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                )}
                <span className="truncate">
                  {activeWorkspace
                    ? localizeWorkspaceName(activeWorkspace.id, activeWorkspace.name, lang)
                    : activePack.shortLabel}
                </span>
                <ChevronDown className="w-3 h-3 opacity-75 shrink-0" />
              </button>

              <span className="text-[10px] font-mono text-[var(--text-muted)] whitespace-nowrap tabular-nums">
                {t(`${filteredPapers.length}条`, `${filteredPapers.length}`)}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                data-testid="feed-smart-import-btn"
                onClick={() => {
                  hapticTap(10);
                  setSmartImportError(null);
                  setSmartImportOpen(true);
                }}
                aria-label={t('智能来源分析导入', 'Smart Source Import')}
                title={t('粘贴任意链接/DOI/arXiv/PMID/GitHub 自动分析并导入全文', 'Paste URL/DOI/arXiv/PMID/GitHub to import full text')}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-muted)] p-1.5 sm:px-2 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-95 transition-all"
              >
                <Link2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span className="hidden sm:inline">{t('导入', 'Import')}</span>
              </button>

              <button
                type="button"
                data-testid="feed-sync-live-btn"
                disabled={syncingLive}
                onClick={() => void handleSyncLiveHf()}
                aria-label={t('刷新当前空间情报', 'Sync live feed')}
                title={t('拉取当前空间启用信息源的最新情报', 'Fetch latest updates from enabled sources')}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-muted)] p-1.5 sm:px-2 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-95 transition-all disabled:opacity-50"
              >
                {syncingLive ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5 text-[var(--accent)]" />
                )}
                <span className="hidden sm:inline">{syncingLive ? t('刷新中', 'Syncing') : t('刷新', 'Sync')}</span>
              </button>

              <Link
                to="/space?tab=sources"
                data-testid="nav-studio"
                aria-label={t('信源与推荐管理', 'Sources & Feed')}
                title={t('管理信息源、关注主题与屏蔽规则', 'Manage sources, topics & mute rules')}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-1.5 sm:px-2 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] active:scale-95 transition-all"
              >
                <Rss className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span className="hidden sm:inline">{t('信源', 'Sources')}</span>
              </Link>

              <Link
                to="/map"
                data-testid="nav-map"
                aria-label={t('前置知识树', 'Prereq Tree')}
                title={t('AI 前置知识树', 'AI Prerequisite Tree')}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/45 bg-[var(--accent-soft)] p-1.5 sm:px-2 text-[11px] font-bold text-[var(--accent-text)] hover:opacity-90 active:scale-95 transition-all"
              >
                <Network className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{t('技能树', 'Tree')}</span>
              </Link>

              <Link
                to="/library"
                data-testid="nav-library"
                aria-label="收藏库"
                title="收藏、笔记与阅读轨迹"
                className="relative inline-flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-1.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]"
              >
                <Bookmark className="w-3.5 h-3.5" />
                {bookmarks.length > 0 && (
                  <span
                    data-testid="nav-library-count"
                    className="rounded-full bg-[var(--accent)] px-1 text-[9px] font-mono font-bold text-[#05101a] leading-3.5"
                  >
                    {bookmarks.length}
                  </span>
                )}
              </Link>

              <Link
                to="/settings"
                data-testid="nav-settings"
                aria-label="API 与设置"
                title="Magpie API 模型选择与系统设置"
                className="inline-flex items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-1.5 text-[var(--text-secondary)] hover:border-[var(--accent)]"
              >
                <Settings className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>

          {/* Row 2 (Pinned Constant-Height): Multi-Source Channel Type Strip + Translate & Weight Toggles */}
          <div className="flex items-center justify-between gap-1 min-w-0">
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 flex-1">
              {activePack.cardSchema === 'clinical_ebm'
                ? (
                    [
                      { id: 'all', label: t('全部医学', 'All Med') },
                      { id: 'rct_meta', label: 'RCT/Meta' },
                      { id: 'guideline', label: t('指南', 'Guidelines') },
                      { id: 'oa', label: t('OA全文', 'OA Full') },
                      { id: 'preprint', label: t('预印本', 'Preprints') },
                      { id: 'basic', label: t('基础机制', 'Basic') },
                    ] as const
                  ).map((cf) => {
                    const active = clinicalFilter === cf.id;
                    return (
                      <button
                        key={cf.id}
                        type="button"
                        data-testid={`clinical-filter-${cf.id}`}
                        aria-pressed={active}
                        onClick={() => {
                          hapticTap(6);
                          setClinicalFilter(cf.id);
                          setSelectedType('all');
                        }}
                        className={`shrink-0 inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10.5px] font-mono font-semibold transition-colors ${
                          active
                            ? 'border-emerald-400 bg-emerald-400 text-[#05101a]'
                            : 'border-[var(--border)] bg-[var(--bg)]/60 text-[var(--text-muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        <span>{cf.label}</span>
                      </button>
                    );
                  })
                : activePack.cardSchema === 'repo_intel'
                  ? (
                      [
                        { id: 'all', label: t('全部开源', 'All OSS') },
                        { id: 'paper_code', label: t('论文复现', 'Paper Code') },
                        { id: 'trending', label: t('今日飙升', 'Trending') },
                        { id: 'ai_system', label: t('AI 系统', 'AI Systems') },
                        { id: 'devtools', label: t('开发工具', 'DevTools') },
                      ] as const
                    ).map((rf) => {
                      const active = repoFilter === rf.id;
                      return (
                        <button
                          key={rf.id}
                          type="button"
                          data-testid={`repo-filter-${rf.id}`}
                          aria-pressed={active}
                          onClick={() => {
                            hapticTap(6);
                            setRepoFilter(rf.id);
                            setSelectedType('all');
                          }}
                          className={`shrink-0 inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10.5px] font-mono font-semibold transition-colors ${
                            active
                              ? 'border-violet-400 bg-violet-400 text-[#05101a]'
                              : 'border-[var(--border)] bg-[var(--bg)]/60 text-[var(--text-muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          <span>{rf.label}</span>
                        </button>
                      );
                    })
                  : (
                    [
                      { id: 'paper', label: t('论文', 'Papers') },
                      { id: 'all', label: t('全源', 'All') },
                      { id: 'repo', label: t('开源', 'Repos') },
                      { id: 'blog', label: t('博客', 'Blogs') },
                      { id: 'discussion', label: t('社区', 'Social') },
                    ] as const
                  ).map((ch) => {
                    const active = selectedType === ch.id;
                    const cnt = typeCounts[ch.id];
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        data-testid={`type-filter-${ch.id}`}
                        aria-pressed={active}
                        onClick={() => {
                          hapticTap(6);
                          setSelectedType(ch.id);
                        }}
                        className={`shrink-0 inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10.5px] font-mono font-semibold transition-colors ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[#05101a]'
                            : 'border-[var(--border)] bg-[var(--bg)]/60 text-[var(--text-muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        <span>{ch.label}</span>
                        <span className="opacity-75 tabular-nums">{cnt}</span>
                      </button>
                    );
                  })}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                data-testid="feed-translate-toggle"
                aria-pressed={translateFeedTitles}
                onClick={() => {
                  hapticTap(8);
                  void saveReaderPrefs({ translateFeedTitles: !translateFeedTitles });
                }}
                title={translateFeedTitles ? '已开启首页中文标题翻译（点击切回原文）' : '开启首页标题自动翻译'}
                className={`shrink-0 inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors ${
                  translateFeedTitles
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]'
                }`}
              >
                {translatingTitles ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Languages className="w-3 h-3" />
                )}
                <span>{t('译', 'ZH')}</span>
              </button>

              <button
                type="button"
                data-testid="weight-tuner-toggle"
                aria-expanded={weightTunerOpen}
                onClick={() => {
                  hapticTap(8);
                  setWeightTunerOpen((v) => !v);
                }}
                title={t('调节算法排序权重', 'Tune ranking weights & mute rules')}
                className={`shrink-0 inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors ${
                  weightTunerOpen || activePreset !== 'balanced'
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)]'
                }`}
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span>{t('调推荐', 'Tune')}</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Expandable 1-Tap Recommendation Tuner (Topics + Quick Mute + Weights, live right on the Feed!) */}
      {weightTunerOpen && (
        <div className="border-b border-[var(--border)] bg-[var(--surface)]/95">
          <div className="mx-auto max-w-2xl px-3 py-2.5">
            <div
              data-testid="weight-tuner-panel"
              className="rounded-xl border border-[var(--accent)]/45 bg-[var(--bg)]/95 p-3 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono font-bold text-[var(--accent-text)]">
                  推荐调教 · 关注 / 屏蔽 / 权重即时生效
                </span>
                <button
                  type="button"
                  onClick={() => setWeightTunerOpen(false)}
                  className="text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  收起
                </button>
              </div>

              {/* 1-Tap Mute Noisy Tags + Inline Boost/Mute Controls */}
              <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface)]/80 p-2.5">
                {organizedTags.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10.5px] font-medium text-[var(--text-muted)]">
                      {t('不想看哪类？点一下直接屏蔽：', 'Mute noisy tags in 1 tap:')}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {organizedTags.slice(0, 8).map((tagItem) => (
                        <button
                          key={tagItem.key}
                          type="button"
                          onClick={() => void handleQuickMuteTopic(tagItem.label, tagItem.variants)}
                          className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/8 px-2 py-0.5 text-[10.5px] font-medium text-rose-600 hover:bg-rose-500/15 sp-press"
                        >
                          <Ban className="w-2.5 h-2.5" />
                          <span>{t(`不看 #${tagItem.label}`, `Mute #${tagItem.label}`)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Active Boost & Mute Topics */}
                {studioProfile && (
                  <div className="space-y-1.5">
                    {studioProfile.topics.filter((t) => t.deletedAt === null && t.polarity === 'boost').length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[10px] font-mono text-[var(--text-muted)] mr-0.5">关注：</span>
                        {studioProfile.topics
                          .filter((t) => t.deletedAt === null && t.polarity === 'boost')
                          .map((t) => (
                            <span
                              key={t.id}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--accent-text)]"
                            >
                              <span>★ {t.label}</span>
                              <button
                                type="button"
                                aria-label={`移除关注 ${t.label}`}
                                onClick={() => void handleQuickDeleteTopic(t.id, t.label)}
                                className="opacity-70 hover:opacity-100"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </span>
                          ))}
                      </div>
                    )}
                    {studioProfile.topics.filter((t) => t.deletedAt === null && t.polarity === 'mute').length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[10px] font-mono text-[var(--text-muted)] mr-0.5">已屏蔽：</span>
                        {studioProfile.topics
                          .filter((t) => t.deletedAt === null && t.polarity === 'mute')
                          .map((t) => (
                            <span
                              key={t.id}
                              className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-rose-500"
                            >
                              <span>{t.label}</span>
                              <button
                                type="button"
                                aria-label={`取消屏蔽 ${t.label}`}
                                onClick={() => void handleQuickDeleteTopic(t.id, t.label)}
                                className="opacity-70 hover:opacity-100"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </span>
                          ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Inline Add Boost / Mute Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-0.5">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleQuickAddBoostTopic(quickBoostInput);
                    }}
                    className="flex items-center gap-1"
                  >
                    <input
                      type="text"
                      value={quickBoostInput}
                      onChange={(e) => setQuickBoostInput(e.target.value)}
                      placeholder="加关注词（如 Agent, LLM）"
                      className="flex-1 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="submit"
                      disabled={!quickBoostInput.trim()}
                      className="shrink-0 inline-flex items-center gap-0.5 rounded-lg bg-[var(--accent)] px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-40"
                    >
                      <Plus className="w-3 h-3" />
                      <span>关注</span>
                    </button>
                  </form>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleQuickMuteTopic(quickMuteInput);
                    }}
                    className="flex items-center gap-1"
                  >
                    <input
                      type="text"
                      value={quickMuteInput}
                      onChange={(e) => setQuickMuteInput(e.target.value)}
                      placeholder="屏蔽不看词（如 benchmark, survey）"
                      className="flex-1 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-rose-400"
                    />
                    <button
                      type="submit"
                      disabled={!quickMuteInput.trim()}
                      className="shrink-0 inline-flex items-center gap-0.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-semibold text-rose-600 disabled:opacity-40"
                    >
                      <Ban className="w-3 h-3" />
                      <span>屏蔽</span>
                    </button>
                  </form>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-1.5">
                {RANKING_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`weight-preset-${preset.id}`}
                    onClick={() => handleSelectRankingPreset(preset.id)}
                    className={`rounded-lg border py-1 px-1.5 text-[10.5px] font-semibold transition-colors ${
                      activePreset === preset.id
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5">
                {(
                  [
                    { key: 'resonance', label: activePack.rankingDimensionLabels.resonance },
                    { key: 'popularity', label: activePack.rankingDimensionLabels.popularity },
                    { key: 'topic_match', label: activePack.rankingDimensionLabels.topic_match },
                    { key: 'freshness', label: activePack.rankingDimensionLabels.freshness },
                    { key: 'authority', label: activePack.rankingDimensionLabels.authority },
                  ] as Array<{ key: keyof RankingWeights; label: string }>
                ).map((item) => {
                  const pct = Math.round((activeWeights[item.key] ?? 0) * 100);
                  return (
                    <label key={item.key} className="flex items-center gap-2 text-[11px]">
                      <span className="w-16 shrink-0 text-[var(--text-secondary)]">{item.label}</span>
                      <input
                        type="range"
                        min={0}
                        max={60}
                        step={2}
                        value={pct}
                        onChange={(e) => handleWeightSliderChange(item.key, Number(e.target.value))}
                        className="flex-1 accent-[var(--accent)] h-1.5"
                      />
                      <span className="w-8 text-right font-mono text-[10.5px] text-[var(--accent-text)] tabular-nums">
                        {pct}%
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="flex items-center justify-between pt-1 border-t border-[var(--border)] text-[11px]">
                <Link
                  to="/space?tab=sources"
                  className="font-medium text-[var(--accent-text)] hover:underline"
                >
                  管理订阅源（关闭不需要的频道）→
                </Link>
                <Link
                  to="/space?tab=topics"
                  className="text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  高级规则
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Natural-Flow Scrollable Control Deck (scrolls away smoothly at 120Hz with zero sticky reflow) */}
      <section className="border-b border-[var(--border)] bg-[var(--surface)]/55">
        <div className="mx-auto max-w-2xl px-3 py-2 space-y-2">
          {/* Tactical Date Mission Ribbon */}
          {availableDates.length > 0 && (
            <div className="flex items-center gap-1.5 min-w-0">
              {/* Visually hidden accessible select preserved for test/screenreader compatibility */}
              <select
                data-testid="date-selector"
                aria-label="选择日报日期"
                value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="sr-only"
              >
                {availableDates.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>

              <button
                type="button"
                aria-label="更新一天"
                disabled={!canStepNewer}
                onClick={() => canStepNewer && handleDateChange(availableDates[selectedDateIdx - 1])}
                className="shrink-0 h-11 w-6 inline-flex items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/70 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-25"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>

              <div
                data-testid="date-mission-ribbon"
                className="flex-1 flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 min-w-0"
              >
                {ribbonDateItems.map(({ date: d, parts }) => {
                  const active = activeTab === 'today' && selectedDate === d;
                  const stat = dateStatsMap.get(d) ?? {
                    total: 0,
                    cleared: 0,
                    byType: { paper: 0, repo: 0, blog: 0, discussion: 0 },
                  };
                  const channelCount =
                    selectedType === 'all' ? stat.total : stat.byType[selectedType];
                  const isMultiSourceOnly =
                    selectedType !== 'all' && channelCount === 0 && stat.total > 0;
                  const pct = stat.total > 0 ? Math.round((stat.cleared / stat.total) * 100) : 0;
                  const countUnit = activePack.id === 'github-radar' ? '项' : '篇';
                  const dayLabel = parts.isToday ? '今天' : parts.isYesterday ? '昨天' : parts.weekday;

                  return (
                    <button
                      key={d}
                      type="button"
                      data-testid="date-mission-tile"
                      data-date={d}
                      title={`${d} ${parts.weekday}`}
                      aria-pressed={active}
                      onClick={() => handleDateChange(d)}
                      className={`relative shrink-0 min-w-[74px] px-2.5 py-1.5 rounded-lg border text-left transition-colors active:scale-95 overflow-hidden ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : isMultiSourceOnly
                            ? 'border-[var(--border)]/75 bg-[var(--surface-muted)]/35 hover:border-[var(--border-strong)]'
                            : 'border-[var(--border)] bg-[var(--surface-muted)]/60 hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 text-[9.5px] font-mono leading-none">
                        <span className={active ? 'text-[var(--accent-text)] font-bold' : 'text-[var(--text-muted)]'}>
                          {parts.monthLabel}
                        </span>
                        <span
                          className={
                            parts.isToday
                              ? 'text-[var(--accent-text)] font-bold'
                              : 'text-[var(--text-muted)]'
                          }
                        >
                          {dayLabel}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-baseline justify-between gap-1">
                        <span
                          className={`text-[16px] font-mono font-black leading-none tabular-nums ${
                            active ? 'text-[var(--text)]' : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {parts.day}
                        </span>
                        <span className="text-[9px] font-mono text-[var(--text-muted)] tabular-nums whitespace-nowrap">
                          {isMultiSourceOnly ? `多源${stat.total}` : `${channelCount}${countUnit}`}
                        </span>
                      </div>
                      {/* Mini clearance progress rail */}
                      <div className="mt-1 h-[2px] w-full rounded-full bg-black/25 overflow-hidden">
                        <div
                          className={`h-full ${pct >= 100 ? 'bg-emerald-400' : 'bg-[var(--accent)]'}`}
                          style={{ width: `${pct > 0 ? Math.max(12, pct) : active ? 20 : 0}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                aria-label="更早一天"
                disabled={!canStepOlder}
                onClick={() => canStepOlder && handleDateChange(availableDates[selectedDateIdx + 1])}
                className="shrink-0 h-11 w-6 inline-flex items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/70 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-25"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                data-testid="date-calendar-toggle"
                aria-label="展开全部日期日历"
                title={`查看全部 ${availableDates.length} 个归档日期`}
                onClick={() => {
                  hapticTap(8);
                  setDateJumpOpen((v) => !v);
                }}
                className={`shrink-0 h-11 px-2 inline-flex flex-col items-center justify-center rounded-lg border text-[9px] font-mono font-bold transition-colors ${
                  dateJumpOpen
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border)] bg-[var(--surface-muted)]/70 text-[var(--text-secondary)] hover:border-[var(--accent)]'
                }`}
              >
                <Calendar className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span className="mt-0.5 tabular-nums">
                  {t(`${availableDates.length}天`, `${availableDates.length}d`)}
                </span>
              </button>
            </div>
          )}

          {/* Quick Full-Archive Calendar Grid Jump Panel (grouped by year so cross-year dates never collide) */}
          {dateJumpOpen && availableDates.length > 0 && (() => {
            const todayIso = getLocalTodayIsoDate();
            const yearGroups = groupDatesByYear(availableDates);
            return (
              <div
                data-testid="date-calendar-panel"
                className="rounded-xl border border-[var(--accent)]/40 bg-[var(--bg)]/95 p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between text-[10.5px] font-mono">
                  <span className="text-[var(--accent-text)] font-bold">
                    情报日历 · 共 {availableDates.length} 天（今日 {todayIso}）
                  </span>
                  <button
                    type="button"
                    onClick={() => setDateJumpOpen(false)}
                    className="text-[var(--text-muted)] hover:text-[var(--text)]"
                  >
                    收起
                  </button>
                </div>
                <div className="space-y-2.5 max-h-56 overflow-y-auto pr-0.5">
                  {yearGroups.map((group) => (
                    <div key={group.year} className="space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] font-mono font-bold text-[var(--text-muted)] px-0.5">
                        <span>{group.year} 年</span>
                        <span>{group.dates.length} 天</span>
                      </div>
                      <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
                        {group.dates.map((d) => {
                          const parts = parseDateParts(d, todayIso);
                          const active = activeTab === 'today' && selectedDate === d;
                          const stat = dateStatsMap.get(d) ?? {
                            total: 0,
                            cleared: 0,
                            byType: { paper: 0, repo: 0, blog: 0, discussion: 0 },
                          };
                          const chCount = selectedType === 'all' ? stat.total : stat.byType[selectedType];
                          const multiOnly = selectedType !== 'all' && chCount === 0 && stat.total > 0;
                          const tagLabel = parts.isToday ? '今天' : parts.isYesterday ? '昨天' : parts.weekday;
                          return (
                            <button
                              key={d}
                              type="button"
                              title={`${d} ${parts.weekday}`}
                              onClick={() => {
                                handleDateChange(d);
                                setDateJumpOpen(false);
                              }}
                              className={`rounded-lg border px-2 py-1.5 text-left transition-colors ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                  : 'border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-secondary)] hover:border-[var(--accent)]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1 text-[9.5px] font-mono leading-none opacity-85">
                                <span>{d.slice(5)}</span>
                                <span className={parts.isToday ? 'text-[var(--accent-text)] font-bold' : ''}>
                                  {tagLabel}
                                </span>
                              </div>
                              <div className="mt-1 text-[10.5px] font-mono font-bold tabular-nums">
                                {multiOnly ? `多源 ${stat.total}` : `${chCount} 条`}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* Mode Tabs + Search + Unread Filter */}
          <div className="flex items-center gap-1.5 min-w-0">
            <div
              role="tablist"
              aria-label="论文视图切换"
              className="inline-flex shrink-0 rounded-lg border border-[var(--border)] bg-[var(--bg)]/70 p-0.5 text-[10.5px] font-semibold"
            >
              {(
                [
                  { id: 'today', label: t('当日', 'Day'), count: windowTabCounts.today, testId: 'feed-tab-today' },
                  { id: 'trending', label: t('7日', '7d'), count: windowTabCounts.trending, testId: 'feed-tab-trending' },
                  { id: 'month', label: t('30日', '30d'), count: windowTabCounts.month, testId: 'feed-tab-month' },
                  { id: 'all', label: t('全量', 'All'), count: windowTabCounts.all, testId: 'feed-tab-all' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  data-testid={tab.testId}
                  onClick={() => {
                    hapticTap(6);
                    setActiveTab(tab.id);
                  }}
                  className={`rounded-md px-1.5 py-1 sp-press whitespace-nowrap tabular-nums ${
                    activeTab === tab.id
                      ? 'bg-[var(--accent)] text-[#05101a] font-bold shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {tab.label}
                  {tab.count > 0 && (
                    <span className="ml-0.5 text-[9.5px] opacity-75">{tab.count}</span>
                  )}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none" />
              <input
                type="search"
                data-testid="search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchQuery.trim().length >= 2) {
                    e.preventDefault();
                    void handleLiveSearchNow();
                  }
                }}
                placeholder={t('搜索或全网查（支持 AND/OR/au:/journal:）...', 'Search or live-query (AND/OR/au:/journal:)...')}
                aria-label={t('搜索论文', 'Search papers')}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 pl-7 pr-6 py-1 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label={t('清空搜索', 'Clear search')}
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {searchQuery.trim().length >= 2 ? (
              <div className="shrink-0 flex items-center gap-1">
                <button
                  type="button"
                  data-testid="feed-live-search-btn"
                  disabled={liveSearchBusy}
                  onClick={() => void handleLiveSearchNow()}
                  title={t('实时检索 Europe PMC / OpenAlex / arXiv', 'Live search across open academic APIs')}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--accent-text)] sp-press disabled:opacity-50"
                >
                  {liveSearchBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Globe className="w-3 h-3" />}
                  <span>{t('全网查', 'Live')}</span>
                </button>
                <button
                  type="button"
                  data-testid="feed-deep-research-btn"
                  onClick={() => {
                    hapticTap(6);
                    setWorkbenchMode('deep');
                    setWorkbenchOpen(true);
                  }}
                  title={t('启动联邦搜索与 AI 深度调研台（对比矩阵 + 引文滚雪球）', 'Open AI Deep Research Workbench')}
                  className="inline-flex items-center gap-0.5 rounded-lg border border-violet-500/50 bg-violet-500/15 px-2 py-1 text-[11px] font-bold text-violet-300 sp-press"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{t('调研', 'Deep')}</span>
                </button>
                <button
                  type="button"
                  data-testid="feed-quick-subscribe-search-btn"
                  disabled={quickSubBusy}
                  onClick={() => void handleQuickSubscribe(searchQuery.trim())}
                  title={t('将该查询保存为持续追踪的关键词订阅', 'Save as live keyword subscription')}
                  className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--accent)] px-2 py-1 text-[11px] font-bold text-[var(--btn-accent-text)] sp-press disabled:opacity-50"
                >
                  <Plus className="w-3 h-3" />
                  <span>{t('订阅', 'Sub')}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="feed-open-workbench-btn"
                onClick={() => {
                  hapticTap(6);
                  setWorkbenchMode('fast');
                  setWorkbenchOpen(true);
                }}
                title={t('打开联邦搜索与 AI 深度调研工作台', 'Open Federated Search & Deep Research Workbench')}
                className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--accent-text)] sp-press"
              >
                <Sparkles className="w-3 h-3" />
                <span>{t('深度搜', 'Deep')}</span>
              </button>
            )}

            <button
              type="button"
              data-testid="feed-unread-toggle"
              aria-pressed={unreadOnly}
              onClick={() => {
                hapticTap(6);
                setUnreadOnly((v) => !v);
              }}
              title={t('仅看未读', 'Unread only')}
              className={`shrink-0 inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors ${
                unreadOnly
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[#05101a]'
                  : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)]'
              }`}
            >
              <EyeOff className="w-3 h-3" />
              <span>{t('未读', 'Unread')}</span>
            </button>
          </div>

          {searchQuery.trim().length >= 2 && customSearchTemplates.length > 0 && (
            <div
              data-testid="feed-custom-search-templates"
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5"
            >
              <span className="shrink-0 text-[10px] font-semibold text-[var(--text-muted)]">
                {t('外部检索：', 'External:')}
              </span>
              {customSearchTemplates.map((tpl) => (
                <a
                  key={tpl.id}
                  href={buildCustomSearchUrl(tpl, searchQuery)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-muted)]/70 px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-text)] hover:border-[var(--accent)]"
                >
                  <span>{tpl.name} ↗</span>
                </a>
              ))}
            </div>
          )}

          {/* Hybrid Stork UX — Row 1: My Live Keyword Subscriptions + Quick Subscribe */}
          <div className="space-y-1.5">
            <div data-testid="stork-subscriptions-bar" className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                data-testid="tag-chip"
                data-tag="全部"
                aria-pressed={!focusTopicId && selectedTag === '全部'}
                onClick={() => {
                  hapticTap(6);
                  setFocusTopicId(null);
                  setSelectedTag('全部');
                  setTagDrawerOpen(false);
                }}
                className={`shrink-0 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-mono font-semibold border sp-press ${
                  !focusTopicId && selectedTag === '全部'
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                    : 'border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
                }`}
              >
                <span>ALL</span>
                <span className="text-[9.5px] opacity-80 tabular-nums">{preTagScopePapers.length}</span>
              </button>

              <div
                data-testid="tag-chip-list"
                className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5"
              >
                {boostTopics.length === 0 ? (
                  <span className="text-[11px] text-[var(--text-muted)] truncate px-1">
                    {t('暂无关键词订阅 · 点右侧「+ 订阅」按研究词实时追踪', 'No keyword subscriptions yet · Tap + Sub to track topics')}
                  </span>
                ) : (
                  boostTopics.map((topic) => {
                    const active = focusTopicId === topic.id;
                    const stat = subscriptionMatchStats.get(topic.id) ?? { count: 0, newCount: 0 };
                    const hasStructured =
                      (topic.authors && topic.authors.length > 0) ||
                      (topic.journals && topic.journals.length > 0);
                    return (
                      <button
                        key={topic.id}
                        type="button"
                        data-testid="stork-sub-chip"
                        data-topic-id={topic.id}
                        aria-pressed={active}
                        onClick={() => void handleFocusSubscriptionChip(topic)}
                        title={
                          [
                            topic.query || topic.keywords.join(', '),
                            topic.authors?.length ? `作者: ${topic.authors.join(', ')}` : '',
                            topic.journals?.length ? `期刊: ${topic.journals.join(', ')}` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        }
                        className={`shrink-0 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold border sp-press ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] shadow-xs'
                            : 'border-[var(--border)] bg-[var(--surface-muted)]/45 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
                        }`}
                      >
                        <span className="truncate max-w-[140px]">{topic.label}</span>
                        {hasStructured && (
                          <span className="text-[9px] font-mono opacity-75">
                            {topic.journals?.length ? '刊' : '作'}
                          </span>
                        )}
                        <span className="text-[9.5px] font-mono opacity-70 tabular-nums">{stat.count}</span>
                        {stat.newCount > 0 && !active && (
                          <span
                            data-testid="stork-sub-new-badge"
                            className="rounded-full bg-emerald-500 px-1.5 py-0 text-[9px] font-mono font-bold text-slate-950 tabular-nums"
                          >
                            +{stat.newCount}新
                          </span>
                        )}
                        {active && <X className="w-2.5 h-2.5 ml-0.5 opacity-85" />}
                      </button>
                    );
                  })
                )}
              </div>

              <button
                type="button"
                data-testid="stork-add-sub-btn"
                aria-expanded={quickSubOpen}
                onClick={() => {
                  hapticTap(6);
                  setQuickSubOpen((v) => !v);
                }}
                className={`shrink-0 inline-flex items-center gap-0.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold sp-press ${
                  quickSubOpen
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--btn-accent-text)]'
                    : 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent-text)] hover:border-[var(--accent)]'
                }`}
              >
                <Plus className="w-3 h-3" />
                <span>{t('订阅', 'Sub')}</span>
              </button>
            </div>

            {/* Inline Stork Quick-Subscribe Popover */}
            {quickSubOpen && (
              <div
                data-testid="stork-quick-sub-popover"
                className="sp-panel-expand rounded-xl border border-[var(--accent)]/45 bg-[var(--surface)] p-2.5 shadow-lg space-y-2"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-bold text-[var(--accent-text)]">
                    {t('新增文献鸟关键词订阅（自动全网拉取）', 'New Live Keyword Subscription')}
                  </span>
                  <button
                    type="button"
                    onClick={() => setQuickSubOpen(false)}
                    className="text-[var(--text-muted)] hover:text-[var(--text)]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <input
                  type="text"
                  data-testid="stork-quick-sub-query"
                  value={quickSubQuery}
                  onChange={(e) => setQuickSubQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleQuickSubscribe();
                    }
                  }}
                  placeholder={t('关键词或布尔式，如：GLP-1 AND obesity / "coding agent" NOT vision', 'Keywords or boolean: GLP-1 AND obesity')}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] px-2.5 py-1.5 text-xs font-mono text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    data-testid="stork-quick-sub-author"
                    value={quickSubAuthor}
                    onChange={(e) => setQuickSubAuthor(e.target.value)}
                    placeholder={t('可选：追踪作者/机构', 'Optional: Author / Org')}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <input
                    type="text"
                    data-testid="stork-quick-sub-journal"
                    value={quickSubJournal}
                    onChange={(e) => setQuickSubJournal(e.target.value)}
                    placeholder={t('可选：期刊如 NEJM, Nature', 'Optional: Journal e.g. NEJM')}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="text-[10px] text-[var(--text-muted)]">
                    {t('支持 AND / OR / NOT / "短语"', 'Supports AND / OR / NOT / "phrase"')}
                  </span>
                  <button
                    type="button"
                    data-testid="stork-quick-sub-submit"
                    disabled={quickSubBusy || (!quickSubQuery.trim() && !quickSubAuthor.trim() && !quickSubJournal.trim())}
                    onClick={() => void handleQuickSubscribe()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-[11px] font-bold text-[var(--btn-accent-text)] sp-press disabled:opacity-50"
                  >
                    {quickSubBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Globe className="w-3 h-3" />}
                    <span>{quickSubBusy ? t('拉取中...', 'Fetching...') : t('订阅并立即拉取', 'Subscribe & Fetch')}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Hybrid Stork UX — Row 2: Compact OA Full-Text + Impact Sort + Optional Channel Tags */}
            <div className="flex items-center justify-between gap-1.5 min-w-0">
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  data-testid="feed-oa-toggle"
                  aria-pressed={oaOnly}
                  onClick={() => {
                    hapticTap(6);
                    setOaOnly((v) => !v);
                  }}
                  className={`shrink-0 inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-semibold sp-press ${
                    oaOnly
                      ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                      : 'border-[var(--border)] bg-[var(--surface-muted)]/50 text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <FileText className="w-3 h-3" />
                  <span>{t('可抓全文', 'Full-Text OA')}</span>
                </button>

                <div className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--surface-muted)]/40 p-0.5 shrink-0">
                  {(
                    [
                      { id: 'default', label: t('综合', 'Smart') },
                      { id: 'impact', label: t('引用/影响', 'Impact') },
                      { id: 'latest', label: t('最新', 'Latest') },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`feed-sort-${opt.id}`}
                      aria-pressed={feedSortMode === opt.id}
                      onClick={() => {
                        hapticTap(6);
                        setFeedSortMode(opt.id);
                      }}
                      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors ${
                        feedSortMode === opt.id
                          ? 'bg-[var(--accent)] text-[var(--btn-accent-text)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {opt.id === 'impact' && <TrendingUp className="w-2.5 h-2.5" />}
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {organizedTags.length > 0 && (
                <button
                  type="button"
                  data-testid="tag-drawer-toggle"
                  aria-expanded={tagDrawerOpen}
                  onClick={() => {
                    hapticTap(6);
                    setTagDrawerOpen((v) => !v);
                  }}
                  title={t('按频道标签筛选', 'Filter by channel tags')}
                  className={`shrink-0 inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold sp-press ${
                    tagDrawerOpen || selectedTag !== '全部'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border)] bg-[var(--surface-muted)]/50 text-[var(--text-secondary)] hover:border-[var(--accent)]'
                  }`}
                >
                  <Tag className="w-3 h-3" />
                  <span>{selectedTag !== '全部' ? `#${selectedTag}` : t('标签', 'Tags')}</span>
                  <ChevronDown
                    className={`w-3 h-3 transition-transform duration-150 ${tagDrawerOpen ? 'rotate-180' : ''}`}
                  />
                </button>
              )}
            </div>

            {tagDrawerOpen && (
              <div
                data-testid="tag-drawer-panel"
                className="sp-panel-expand rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-2.5 shadow-lg space-y-2"
              >
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                  <span className="font-semibold text-[var(--text-secondary)]">
                    {t(`当前频道标签（${organizedTags.length} 个）· 点选即切换`, `Channel Tags (${organizedTags.length}) · Tap to switch`)}
                  </span>
                  {selectedTag !== '全部' && (
                    <button
                      type="button"
                      onClick={() => {
                        hapticTap(6);
                        setSelectedTag('全部');
                        setTagDrawerOpen(false);
                      }}
                      className="text-[var(--accent-text)] font-semibold hover:underline"
                    >
                      {t('清空已选', 'Clear')}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-44 overflow-y-auto">
                  {organizedTags.map((tagItem) => {
                    const active =
                      selectedTag !== '全部' &&
                      normalizeFeedTagKey(selectedTag) === tagItem.key;
                    return (
                      <button
                        key={`grid-${tagItem.key}`}
                        type="button"
                        data-testid="tag-drawer-chip"
                        data-tag={tagItem.label}
                        aria-pressed={active}
                        onClick={() => {
                          hapticTap(6);
                          setSelectedTag(active ? '全部' : tagItem.label);
                          setTagDrawerOpen(false);
                        }}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-mono font-semibold sp-press ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--btn-accent-text)]'
                            : 'border-[var(--border)] bg-[var(--surface-muted)]/55 text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text)]'
                        }`}
                      >
                        {tagItem.pinned && <span>★</span>}
                        <span>#{tagItem.label}</span>
                        <span className="text-[9.5px] opacity-75 tabular-nums">{tagItem.count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {activeFocusTopic && (
            <div
              data-testid="feed-topic-lens-banner"
              className="flex items-center justify-between gap-2 rounded-lg border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px] text-[var(--accent-text)]"
            >
              <span className="font-semibold truncate">
                专题视角：{activeFocusTopic.label}（{filteredPapers.length} 条）
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    requestFloatingAgent({
                      state: 'half',
                      prompt: `帮我总结一下「${activeFocusTopic.label}」专题下最值得关注的核心进展`,
                    })
                  }
                  className="inline-flex items-center gap-0.5 rounded bg-[var(--accent)] px-2 py-0.5 text-[10.5px] font-bold text-[#05101a]"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>总结</span>
                </button>
                <button
                  type="button"
                  data-testid="feed-exit-topic-lens"
                  onClick={() => setFocusTopicId(null)}
                  className="rounded border border-[var(--accent)]/40 px-1.5 py-0.5 text-[10.5px]"
                >
                  退出
                </button>
              </div>
            </div>
          )}

          {(evaluatedFeed.hiddenBySourceCount > 0 || evaluatedFeed.hiddenByMuteCount > 0 || revealHiddenMuted) && (
            <div
              data-testid="feed-policy-filter-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/70 px-2.5 py-1 text-[11px] text-[var(--text-muted)]"
            >
              <span>
                已按策略过滤：
                {evaluatedFeed.hiddenBySourceCount > 0 ? `关闭源 ${evaluatedFeed.hiddenBySourceCount} 条` : ''}
                {evaluatedFeed.hiddenBySourceCount > 0 && evaluatedFeed.hiddenByMuteCount > 0 ? ' · ' : ''}
                {evaluatedFeed.hiddenByMuteCount > 0 ? `屏蔽词 ${evaluatedFeed.hiddenByMuteCount} 条` : ''}
                {revealHiddenMuted && evaluatedFeed.hiddenByMuteCount === 0 ? '正临时展示已屏蔽条目' : ''}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {(evaluatedFeed.hiddenByMuteCount > 0 || revealHiddenMuted) && (
                  <button
                    type="button"
                    data-testid="feed-toggle-hidden-muted"
                    onClick={() => setRevealHiddenMuted((v) => !v)}
                    className="font-semibold text-[var(--accent-text)] underline underline-offset-2"
                  >
                    {revealHiddenMuted ? '重新隐藏' : '临时查看'}
                  </button>
                )}
                <Link to="/studio" className="font-semibold text-[var(--text-secondary)] hover:text-[var(--accent-text)]">
                  管理
                </Link>
              </div>
            </div>
          )}

          {syncNotice && (
            <div className="flex items-start justify-between gap-2 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px] leading-snug text-[var(--accent-text)]">
              <span className="break-words min-w-0">{syncNotice}</span>
              <button
                type="button"
                onClick={() => setSyncNotice(null)}
                aria-label="关闭同步提示"
                className="shrink-0 mt-0.5"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Main Mission Feed */}
      <main className="mx-auto max-w-2xl px-3 pt-3 pb-10">
        {(pinnedFeedWidgets.length > 0 || activeLabRules.length > 0) && (() => {
          const allBannerLabItems: LabExtensionRecord[] = [
            ...activeLabRules,
            ...pinnedFeedWidgets.filter((w) => !activeLabRules.some((r) => r.id === w.id)),
          ];
          return (
            <div
              data-testid="feed-lab-slot"
              className="mb-3 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent)]/8 p-2.5 space-y-2"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  data-testid="feed-lab-toggle-btn"
                  aria-expanded={!labBannerCollapsed}
                  onClick={() => setLabBannerCollapsed((v) => !v)}
                  className="flex-1 min-w-0 py-1 text-left font-semibold text-[var(--accent-text)] flex items-center gap-1.5 flex-wrap active:opacity-80"
                >
                  <span>🧪 实验扩展生效中</span>
                  {activeLabRules.length > 0 && (
                    <span className="rounded bg-[var(--accent)]/20 px-1.5 py-0.5 text-[10px]">
                      {activeLabRules.length} 条规则
                    </span>
                  )}
                  {pinnedFeedWidgets.length > 0 && (
                    <span className="rounded bg-[var(--accent)]/20 px-1.5 py-0.5 text-[10px]">
                      {pinnedFeedWidgets.length} 个视图
                    </span>
                  )}
                  <ChevronDown
                    className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                      labBannerCollapsed ? '' : 'rotate-180'
                    }`}
                  />
                </button>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-testid="feed-lab-manage-btn"
                    onClick={() => navigate('/studio?tab=lab')}
                    className="sp-press rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    管理
                  </button>
                  <button
                    type="button"
                    data-testid="feed-lab-disable-all-btn"
                    onClick={() => void handleDisableAllFeedLab(allBannerLabItems)}
                    className="sp-press inline-flex items-center gap-0.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[11px] font-semibold text-rose-600 dark:text-rose-300"
                    title="停用当前生效的实验扩展"
                  >
                    <X className="w-3 h-3" />
                    <span>停用</span>
                  </button>
                </div>
              </div>
              {!labBannerCollapsed && (
                <div className="space-y-2 pt-1.5 border-t border-[var(--accent)]/20">
                  <div className="space-y-1.5">
                    {allBannerLabItems.map((ext) => (
                      <div
                        key={ext.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px]"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--text)] truncate">{ext.name}</div>
                          {ext.description && (
                            <div className="text-[10.5px] text-[var(--text-muted)] truncate">
                              {ext.description}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleToggleLabExtension(ext, false)}
                          className="sp-press shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[10.5px] font-semibold text-[var(--text-secondary)] hover:border-rose-500/40 hover:text-rose-500"
                        >
                          停用
                        </button>
                      </div>
                    ))}
                  </div>
                  {pinnedFeedWidgets.map((widget) => {
                    if (widget.payload.kind !== 'view_widget') return null;
                    const blocks = evaluateViewWidgetBlocks(manifest?.recent_papers ?? [], widget.payload);
                    if (blocks.length === 0) return null;
                    return (
                      <DeclarativeUiRenderer
                        key={widget.id}
                        blocks={blocks}
                        compact
                        onOpenPaper={(paperId) => navigate(`/paper/${encodeURIComponent(paperId)}`)}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
        {loading ? (
          <div className="space-y-2.5">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5"
              >
                <div className="flex items-center gap-2">
                  <div className="h-4 w-16 rounded sp-skeleton" />
                  <div className="h-4 w-12 rounded sp-skeleton" />
                  <div className="h-4 w-20 rounded sp-skeleton" />
                </div>
                <div className="h-4 w-11/12 rounded sp-skeleton" />
                <div className="h-3.5 w-3/4 rounded sp-skeleton" />
                <div className="flex items-center gap-1.5 pt-1">
                  <div className="h-4 w-14 rounded sp-skeleton" />
                  <div className="h-4 w-16 rounded sp-skeleton" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="mt-6 rounded-2xl border border-red-500/30 bg-red-500/5 p-5 text-center space-y-2">
            <p className="text-sm font-medium text-red-400">{error}</p>
            <button
              type="button"
              onClick={() => void loadManifest(true)}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-bold text-[#05101a]"
            >
              重新扫描信号
            </button>
          </div>
        ) : filteredPapers.length === 0 ? (
          <div
            data-testid="empty-feed-state"
            className="mt-6 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)]/85 p-6 text-center space-y-3"
          >
            <p className="text-sm font-bold text-[var(--text)]">
              {selectedType === 'paper' && typeCounts.all > 0
                ? t(
                    `${activeTab === 'today' && selectedDate ? `${selectedDate.slice(5)} ` : ''}暂无新论文（周末/非发刊日）`,
                    `${activeTab === 'today' && selectedDate ? `${selectedDate.slice(5)} ` : ''}No new papers (weekend / non-publishing day)`,
                  )
                : t('当前频道无匹配情报', 'No matching items in this channel')}
            </p>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              {selectedType !== 'all' && typeCounts.all > 0
                ? t(
                    `当日仍有 ${typeCounts.all} 条多源动态（开源 ${typeCounts.repo} · 博客 ${typeCounts.blog} · 社区 ${typeCounts.discussion}），可一键切至全源或跳至最近论文日。`,
                    `${typeCounts.all} multi-source items available today (Repos ${typeCounts.repo} · Blogs ${typeCounts.blog} · Social ${typeCounts.discussion}).`,
                  )
                : t(
                    '试试切换上方日期滑轨、关闭「未读」筛选，或点右上角同步最新情报。',
                    'Try another date above, clear the Unread filter, or tap Sync to fetch updates.',
                  )}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {selectedType !== 'all' && typeCounts.all > 0 && (
                <button
                  type="button"
                  data-testid="empty-switch-all-btn"
                  onClick={() => {
                    hapticTap(8);
                    setSelectedType('all');
                  }}
                  className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-bold text-[#05101a]"
                >
                  {t(`切至「全源」看今日 ${typeCounts.all} 条`, `Switch to All (${typeCounts.all} items)`)}
                </button>
              )}
              {activeTab === 'today' &&
                latestDateForSelectedType &&
                latestDateForSelectedType !== selectedDate && (
                  <button
                    type="button"
                    data-testid="empty-jump-latest-type-btn"
                    onClick={() => handleDateChange(latestDateForSelectedType)}
                    className="rounded-lg border border-[var(--accent)]/45 bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-text)]"
                  >
                    {t(
                      `跳至最近有内容日 (${latestDateForSelectedType.slice(5)})`,
                      `Jump to latest day (${latestDateForSelectedType.slice(5)})`,
                    )}
                  </button>
                )}
              {(searchQuery || selectedTag !== '全部' || unreadOnly) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedTag('全部');
                    setUnreadOnly(false);
                  }}
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)]"
                >
                  {t('重置筛选', 'Reset Filters')}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div data-testid="paper-list" className="space-y-2.5">
            {pagedPapers.map((paper, idx) => {
              const readState = readMap.get(paper.id);
              const evaluated = evalById.get(paper.id);
              return (
                <PaperCard
                  key={paper.id}
                  enterIndex={isReturningFromSnapshotRef.current ? undefined : idx}
                  paper={paper}
                  weightedScore={evaluated?.finalScore ?? scoreMap.get(paper.id)}
                  matchedTopics={evaluated?.matchedTopics}
                  translatedTitle={titleTranslations[paper.id]}
                  showTranslatedTitle={translateFeedTitles}
                  isBookmarked={bookmarkSet.has(paper.id)}
                  isRead={Boolean(readState?.isRead)}
                  progress={readState?.progress ?? 0}
                  readingStatus={readingStatusMap.get(paper.id) ?? null}
                  onOpen={handleOpenPaper}
                  onToggleBookmark={handleToggleBookmarkCard}
                  onToggleLater={handleToggleLater}
                  onToggleRead={handleToggleRead}
                  onTagClick={handleTagClickCard}
                  onQuickMuteTag={handleQuickMuteCard}
                />
              );
            })}

            {remainingCount > 0 && (
              <button
                type="button"
                data-testid="feed-load-more-btn"
                onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] py-2.5 text-xs font-mono font-bold text-[var(--accent-text)] hover:border-[var(--accent)] sp-press"
              >
                {t(`LOAD MORE INTEL · 剩余 ${remainingCount} 篇`, `LOAD MORE · ${remainingCount} remaining`)}
              </button>
            )}
          </div>
        )}
      </main>

      {/* Federated Search & AI Deep Research Workbench */}
      <SearchWorkbenchModal
        open={workbenchOpen}
        initialQuery={searchQuery}
        initialMode={workbenchMode}
        workspaceId={activeWorkspaceId}
        discipline={activeWorkspace?.discipline ?? 'ai-cs'}
        localPapers={rawWindowList}
        onClose={() => setWorkbenchOpen(false)}
        onOpenPaper={handleOpenPaper}
        onPapersCached={() => {
          void loadManifest(true, activeWorkspaceIdRef.current);
        }}
        onSaveSubscription={async (spec) => {
          const wsId = activeWorkspaceIdRef.current;
          const repo = getStudioRepositoryForWorkspace(wsId);
          const terms = extractPositiveTerms(spec.query);
          const label =
            spec.query ||
            (spec.authors[0] ? `作者:${spec.authors[0]}` : spec.journals[0] ? `期刊:${spec.journals[0]}` : spec.rawInput);
          const res = await repo.execute({
            type: 'upsert_topic',
            input: {
              label,
              keywords: terms.length > 0 ? terms : spec.query ? [spec.query.toLowerCase()] : [],
              query: spec.query || undefined,
              authors: spec.authors.length > 0 ? spec.authors : undefined,
              journals: spec.journals.length > 0 ? spec.journals : undefined,
              liveFetch: true,
              polarity: 'boost',
              weight: 4.2,
              color: 'cyan',
              pinned: true,
            },
          });
          if (res.ok && wsId === activeWorkspaceIdRef.current) {
            setStudioProfile(res.value.snapshot);
            showQuickToast(`已保存关键词订阅「${label}」`);
          }
        }}
      />

      {/* Action Feedback Toast with Instant Undo */}
      {actionToast && (
        <div
          data-testid="feed-action-toast"
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2.5 rounded-full border border-[var(--accent)]/50 bg-[var(--surface-elevated)] px-3.5 py-1.5 text-xs font-medium text-[var(--text)] shadow-lg"
        >
          <span>{actionToast.message}</span>
          {actionToast.undo && (
            <button
              type="button"
              onClick={actionToast.undo}
              className="font-mono font-bold text-[var(--accent-text)] underline underline-offset-2"
            >
              {t('撤销', 'Undo')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
