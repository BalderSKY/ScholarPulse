import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Languages,
  Link2,
  Loader2,
  Network,
  Radar,
  RefreshCw,
  RotateCw,
  Square,
  X,
} from 'lucide-react';
import type { BilingualMode, PaperItem, ReaderPreferences, TranslationEngine } from '../types/paper';
import { fetchPaperDetail, peekCachedPaperDetail } from '../lib/dataClient';
import { analyzePaperSource, STRATEGY_LABELS, type IngestionOutcome } from '../ingestion';
import {
  clearPaperTranslations,
  db,
  DEFAULT_READER_PREFS,
  getByokSettings,
  getDeepLSettings,
  getPaperTranslations,
  getReaderPrefs,
  markPaperRead,
  saveCachedPapers,
  savePaperNote,
  savePaperTranslations,
  saveReaderPrefs,
  toggleBookmark,
  useLiveQuery,
} from '../lib/db';
import { applyTheme } from '../lib/theme';
import { useAppLanguage } from '../lib/i18n';
import { extractTocHeadings, safeExternalHttpUrl } from '../lib/markdown';
import {
  parseMarkdownBlocks,
  sanitizeTranslationMap,
  translateBlocksWithEngine,
  type MarkdownBlock,
} from '../lib/bilingual';
import { lookupPresetTranslation } from '../lib/presetTranslations';
import { StudyCardPanel } from '../components/StudyCardPanel';
import { ClinicalStudyCardPanel } from '../components/ClinicalStudyCardPanel';
import { RepoIntelCardPanel } from '../components/RepoIntelCardPanel';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { ReaderToolbar } from '../components/ReaderToolbar';
import { TocDrawer } from '../components/TocDrawer';
import { NotesExportSheet } from '../components/NotesExportSheet';
import {
  consumePendingReaderHeading,
  subscribeAgentUiCommands,
  updateAgentViewportContext,
} from '../lib/agentUiBus';
import {
  createDefaultFeedHttpAdapter,
  defaultNotesRepository,
  defaultReadingRepository,
  fetchEuropePmcFullTextMarkdown,
  fetchGitHubRepoReadme,
  getActiveWorkspaceId,
  getLocalTodayIsoDate,
  subscribeNotesChanges,
  type NotesUndoPatch,
  type StructuredNoteRecord,
} from '../studio';

export function ReaderPage() {
  const { id } = useParams<{ id: string }>();
  const { isEn, t } = useAppLanguage();
  const [paper, setPaper] = useState<PaperItem | null>(null);
  const [markdown, setMarkdown] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [upgradingOa, setUpgradingOa] = useState(false);
  const [refreshingReadme, setRefreshingReadme] = useState(false);
  const [refreshingFullText, setRefreshingFullText] = useState(false);
  const [upgradingFullText, setUpgradingFullText] = useState(false);
  const [ingestionReport, setIngestionReport] = useState<IngestionOutcome | null>(null);
  const [ingestionTraceOpen, setIngestionTraceOpen] = useState(false);
  const [alternateUrlOpen, setAlternateUrlOpen] = useState(false);
  const [alternateUrlInput, setAlternateUrlInput] = useState('');

  const [resumeProgress, setResumeProgress] = useState<number | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [paperStructuredNotes, setPaperStructuredNotes] = useState<StructuredNoteRecord[]>([]);
  const [quoteToast, setQuoteToast] = useState<{ text: string; undoPatch?: NotesUndoPatch } | null>(null);

  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [translatingHashes, setTranslatingHashes] = useState<Set<string>>(new Set());
  const [translateNotice, setTranslateNotice] = useState<string | null>(null);
  const [activeEngineLabel, setActiveEngineLabel] = useState<string>('免Key机翻');

  const paperRef = useRef<PaperItem | null>(null);
  paperRef.current = paper;
  const translationsRef = useRef<Record<string, string>>({});
  const pendingQueueRef = useRef<string[]>([]);
  const isDrainingRef = useRef(false);
  const translateAbortRef = useRef<AbortController | null>(null);

  const lastSavedProgressRef = useRef<number>(-1);
  const scrollProgressRef = useRef<number>(0);
  const progressTextRef = useRef<HTMLSpanElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const markedReadRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const syncScrollProgressDom = useCallback((pct: number) => {
    scrollProgressRef.current = pct;
    if (progressTextRef.current) {
      progressTextRef.current.textContent = `${pct}%`;
    }
    if (progressBarRef.current) {
      progressBarRef.current.style.transform = `scaleX(${pct / 100})`;
    }
  }, []);

  // Phase 3 foreground-only visibility reading timer (flushes on hidden & unmount; repo enforces <3s jitter guard & 1800s cap)
  useEffect(() => {
    if (!paper) return;
    const activePaper = paper;
    let visibleStartMs: number | null =
      typeof document !== 'undefined' && document.visibilityState === 'visible' ? Date.now() : null;
    let accumulatedMs = 0;

    const flushSession = () => {
      if (visibleStartMs !== null) {
        accumulatedMs += Math.max(0, Date.now() - visibleStartMs);
        visibleStartMs = null;
      }
      const durationSec = Math.floor(accumulatedMs / 1000);
      accumulatedMs = 0;
      const pct = Math.max(lastSavedProgressRef.current, scrollProgressRef.current, 0);
      if (durationSec < 3 && pct < 15) return;
      void defaultReadingRepository.execute({
        type: 'log_session',
        paperId: activePaper.id,
        day: getLocalTodayIsoDate(),
        durationSec,
        progressPercent: pct,
        meta: {
          title: activePaper.title_zh || activePaper.title_en,
          date: activePaper.date,
          tags: activePaper.tags,
        },
      });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushSession();
      } else if (document.visibilityState === 'visible') {
        visibleStartMs = Date.now();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      flushSession();
    };
  }, [paper]);

  useEffect(() => {
    translationsRef.current = translations;
  }, [translations]);

  // Keep current paper's structured highlights/notes synced live with NotesRepository
  useEffect(() => {
    if (!paper?.id) {
      setPaperStructuredNotes([]);
      return;
    }
    const targetId = paper.id;
    let alive = true;
    const syncList = (notes: StructuredNoteRecord[]) => {
      if (!alive) return;
      setPaperStructuredNotes(
        notes.filter((n) => n.paperId === targetId && n.kind === 'highlight'),
      );
    };
    void defaultNotesRepository.loadNotes().then((snap) => syncList(snap.notes));
    const unsub = subscribeNotesChanges((snap) => syncList(snap.notes));
    return () => {
      alive = false;
      unsub();
    };
  }, [paper?.id]);

  useEffect(() => {
    if (!quoteToast) return;
    const timer = setTimeout(() => setQuoteToast(null), 4500);
    return () => clearTimeout(timer);
  }, [quoteToast]);

  const translatableBlocks = useMemo(
    () => parseMarkdownBlocks(markdown, paper?.links.github_repo).filter((b) => b.translatable),
    [markdown, paper?.links.github_repo],
  );
  const blockByHash = useMemo(() => {
    const map = new Map<string, MarkdownBlock>();
    for (const b of translatableBlocks) {
      map.set(b.hash, b);
    }
    return map;
  }, [translatableBlocks]);

  const prefs = useLiveQuery<ReaderPreferences>(
    () => getReaderPrefs(),
    [],
    DEFAULT_READER_PREFS,
  );

  const isBookmarked = useLiveQuery(
    async () => {
      if (!id) return false;
      return Boolean(await db.bookmarks.get(id));
    },
    [id],
    false,
  );

  const savedNote = useLiveQuery(
    async () => {
      if (!id) return '';
      const row = await db.notes.get(id);
      return row?.content ?? '';
    },
    [id],
    '',
  );

  useEffect(() => {
    if (!id) {
      setError('无效的论文 ID');
      setLoading(false);
      return;
    }

    let active = true;
    const abortController = new AbortController();
    setLoading(true);
    setUpgradingFullText(false);
    setIngestionReport(null);
    setIngestionTraceOpen(false);
    setAlternateUrlOpen(false);
    setAlternateUrlInput('');
    setError(null);
    setResumeProgress(null);
    markedReadRef.current = false;
    syncScrollProgressDom(0);
    window.scrollTo({ top: 0 });

    const applyReadState = (prevRead: { progress: number; isRead: boolean } | undefined) => {
      if (prevRead && prevRead.progress > 10) {
        setResumeProgress(prevRead.progress);
      }
      markedReadRef.current = Boolean(prevRead?.isRead);
      lastSavedProgressRef.current = prevRead?.progress ?? 0;
    };

    // WHY: Paint cached paper metadata + fallback abstract immediately (<20ms) instead of blocking on
    // 10-30s sequential network full-text upgrades (TeX/PDF/PMC OA), then upgrade smoothly in background.
    Promise.all([peekCachedPaperDetail(id), db.readStates.get(id)])
      .then(([peek, prevRead]) => {
        if (!active) return;
        if (peek) {
          setPaper(peek.paper);
          setMarkdown(peek.markdown);
          setIngestionReport(peek.lastIngestion);
          setLoading(false);
          applyReadState(prevRead);
          if (peek.needsFullTextUpgrade) {
            setUpgradingFullText(true);
            void fetchPaperDetail(id, peek.paper.date, undefined, {
              forceRefresh: false,
              signal: abortController.signal,
            })
              .then((upgraded) => {
                if (!active || abortController.signal.aborted) return;
                setPaper(upgraded.paper);
                if (upgraded.ingestion) {
                  setIngestionReport(upgraded.ingestion);
                }
                if (upgraded.markdown && upgraded.markdown !== peek.markdown) {
                  setMarkdown(upgraded.markdown);
                }
              })
              .catch(() => {
                // Keep immediate fallback summary visible when upstream full-text upgrade fails
              })
              .finally(() => {
                if (active) setUpgradingFullText(false);
              });
          }
          return;
        }

        return fetchPaperDetail(id, undefined, undefined, { signal: abortController.signal })
          .then(({ paper: loadedPaper, markdown: loadedMd, ingestion }) => {
            if (!active) return;
            setPaper(loadedPaper);
            setMarkdown(loadedMd);
            if (ingestion) {
              setIngestionReport(ingestion);
            }
            setLoading(false);
            applyReadState(prevRead);
          });
      })
      .catch((err) => {
        if (!active || abortController.signal.aborted) return;
        setError(err instanceof Error ? err.message : '加载论文正文失败');
        setLoading(false);
      });

    return () => {
      active = false;
      abortController.abort();
    };
  }, [id, syncScrollProgressDom]);

  // Delayed read detection: mark read only after staying >= 8s or scrolling >= 15%
  useEffect(() => {
    if (!paper) return;
    const activePaper = paper;
    const dwellTimer = setTimeout(() => {
      if (!markedReadRef.current) {
        markedReadRef.current = true;
        void markPaperRead(activePaper, Math.max(lastSavedProgressRef.current, scrollProgressRef.current), true);
      }
    }, 8000);
    return () => clearTimeout(dwellTimer);
  }, [paper]);

  // Track and persist scroll progress with zero React re-renders during scroll (RAF + direct DOM ref)
  useEffect(() => {
    if (!paper) return;
    const activePaper = paper;

    const flushProgress = () => {
      scrollRafRef.current = null;
      const doc = document.documentElement;
      const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
      const pct = Math.max(0, Math.min(100, Math.round((window.scrollY / maxScroll) * 100)));
      if (pct !== scrollProgressRef.current) {
        syncScrollProgressDom(pct);
      }

      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        const currentPct = scrollProgressRef.current;
        const shouldMarkRead = markedReadRef.current || currentPct >= 15;
        if (shouldMarkRead) {
          markedReadRef.current = true;
        }
        if (Math.abs(currentPct - lastSavedProgressRef.current) >= 2 || currentPct === 100) {
          lastSavedProgressRef.current = currentPct;
          void markPaperRead(activePaper, currentPct, shouldMarkRead);
        }
      }, 350);
    };

    const handleScroll = () => {
      if (scrollRafRef.current === null) {
        scrollRafRef.current = window.requestAnimationFrame(flushProgress);
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [paper, syncScrollProgressDom]);

  const headings = useMemo(() => extractTocHeadings(markdown), [markdown]);
  const sourceProfile = useMemo(() => (paper ? analyzePaperSource(paper) : null), [paper]);

  const handleUpdatePrefs = useCallback(async (partial: Partial<ReaderPreferences>) => {
    const next = await saveReaderPrefs(partial);
    applyTheme(next.theme);
  }, []);

  // Report active paper context & listen for Agent reader_control commands
  useEffect(() => {
    updateAgentViewportContext({
      route: id ? `/paper/${id}` : '/paper',
      activePaperId: id ?? null,
      activePaperTitle: paper?.title_zh ?? null,
    });
  }, [id, paper?.title_zh]);

  useEffect(() => {
    if (!markdown) return;
    const pendingHeading = consumePendingReaderHeading();
    if (pendingHeading) {
      setTimeout(() => handleSelectHeading(pendingHeading), 120);
    }
    return subscribeAgentUiCommands((cmd) => {
      if (cmd.type === 'reader_control' && cmd.payload.headingId) {
        handleSelectHeading(cmd.payload.headingId);
      }
    });
  }, [markdown]);

  const handleJumpToResume = () => {
    if (resumeProgress == null) return;
    const doc = document.documentElement;
    const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
    window.scrollTo({
      top: Math.round((resumeProgress / 100) * maxScroll),
      behavior: 'smooth',
    });
    setResumeProgress(null);
  };

  const handleSelectHeading = useCallback((headingId: string) => {
    const target = document.getElementById(headingId);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  // WHY: Stable callback identity prevents MarkdownRenderer and every memoized MarkdownBlockItem
  // from re-rendering when unrelated ReaderPage state changes.
  const handleQuickQuote = useCallback(
    (payload: { quote: string; quoteZh?: string; blockHash: string }) => {
      const currentPaper = paperRef.current;
      if (!currentPaper) return;
      void defaultNotesRepository
        .execute({
          type: 'upsert_note',
          input: {
            kind: 'highlight',
            paperId: currentPaper.id,
            paperTitle: currentPaper.title_zh || currentPaper.title_en,
            quote: payload.quote,
            quoteZh: payload.quoteZh ?? null,
            blockHash: payload.blockHash,
            bodyMarkdown: '',
          },
        })
        .then((res) => {
          if (res.ok) {
            setQuoteToast({ text: '已摘录到笔记中心', undoPatch: res.value.undoPatch });
          }
        });
    },
    [],
  );

  const handleForceRefreshFullText = useCallback(
    async (customAlternateUrl?: string) => {
      if (!paper || refreshingFullText) return;
      const trimmedAlt = customAlternateUrl?.trim() || undefined;
      setRefreshingFullText(true);
      try {
        const {
          paper: refreshedPaper,
          markdown: refreshedMd,
          ingestion,
        } = await fetchPaperDetail(paper.id, paper.date, undefined, {
          forceRefresh: true,
          alternateUrl: trimmedAlt,
        });
        setPaper(refreshedPaper);
        setMarkdown(refreshedMd);
        if (ingestion) {
          setIngestionReport(ingestion);
        }
        if (trimmedAlt && ingestion?.upgraded) {
          setAlternateUrlInput('');
          setAlternateUrlOpen(false);
        }
        const sourceLabel: Record<string, string> = {
          hf_md: 'HF 全文',
          arxiv_html: 'arXiv HTML 全文',
          ar5iv_html: 'ar5iv 镜像全文',
          arxiv_tex: 'arXiv TeX 源码转换',
          pdf_extracted: 'PDF 全文解析',
          github_readme: 'GitHub README',
          pmc_oa_fulltext: 'PMC 开放全文',
          web_article: '网页原文',
          pubmed_abstract: 'PubMed 完整摘要',
          abstract_only: '摘要',
          rss_summary: '源摘要',
        };
        const tag = sourceLabel[refreshedPaper.content_source] ?? refreshedPaper.content_source;
        const suffix =
          ingestion && !ingestion.upgraded && ingestion.summaryReason
            ? ` · ${ingestion.summaryReason}`
            : '';
        setQuoteToast({
          text: `来源分析完成（${tag} · ${refreshedMd.length.toLocaleString()} 字）${suffix}`,
        });
      } catch (err) {
        setQuoteToast({
          text: `刷新正文失败：${err instanceof Error ? err.message : '网络异常'}`,
        });
      } finally {
        setRefreshingFullText(false);
      }
    },
    [paper, refreshingFullText],
  );

  const handleUpgradeOaFullText = useCallback(async () => {
    if (!paper?.identifiers?.pmcid || upgradingOa) return;
    setUpgradingOa(true);
    try {
      const adapter = createDefaultFeedHttpAdapter();
      const res = await fetchEuropePmcFullTextMarkdown(paper.identifiers.pmcid, adapter);
      if (res.ok) {
        const updatedPaper: PaperItem = {
          ...paper,
          open_access: true,
          content_source: 'pmc_oa_fulltext',
        };
        setPaper(updatedPaper);
        setMarkdown(res.value);
        await saveCachedPapers([
          {
            id: updatedPaper.id,
            workspaceId: getActiveWorkspaceId(),
            date: updatedPaper.date,
            paper: updatedPaper,
            markdown: res.value,
            source: 'live_custom',
            updatedAt: Date.now(),
          },
        ]);
      }
    } finally {
      setUpgradingOa(false);
    }
  }, [paper, upgradingOa]);

  const stopTranslation = useCallback(() => {
    pendingQueueRef.current = [];
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    isDrainingRef.current = false;
    setTranslatingHashes(new Set());
  }, []);

  // Load cached + preset translations whenever paper changes
  useEffect(() => {
    if (!id) return;
    let active = true;
    stopTranslation();
    setTranslateNotice(null);
    void getPaperTranslations(id).then((cached) => {
      if (active) {
        const clean = sanitizeTranslationMap(cached);
        translationsRef.current = clean;
        setTranslations(clean);
      }
    });
    return () => {
      active = false;
      stopTranslation();
    };
  }, [id, stopTranslation]);

  // Apply built-in presets immediately when entering bilingual/zh mode (zero network cost)
  useEffect(() => {
    if (!id || !paper || !markdown || prefs.bilingualMode === 'original') return;
    let active = true;
    void (async () => {
      const existing = sanitizeTranslationMap(await getPaperTranslations(id));
      if (!active) return;
      const presetEntries: Array<{ blockHash: string; zh: string; source: 'preset' }> = [];
      let nextMap = { ...existing };
      for (const block of translatableBlocks) {
        if (nextMap[block.hash]) continue;
        const preset = lookupPresetTranslation(id, block.raw);
        if (preset) {
          nextMap = { ...nextMap, [block.hash]: preset };
          presetEntries.push({ blockHash: block.hash, zh: preset, source: 'preset' });
        }
      }
      if (presetEntries.length > 0) {
        await savePaperTranslations(id, presetEntries);
      }
      if (active) {
        translationsRef.current = nextMap;
        setTranslations(nextMap);
      }
    })();
    return () => {
      active = false;
    };
  }, [id, paper, markdown, prefs.bilingualMode, translatableBlocks]);

  const drainTranslationQueue = useCallback(async () => {
    if (isDrainingRef.current || !paper || !id) return;
    isDrainingRef.current = true;

    const controller = new AbortController();
    translateAbortRef.current = controller;

    try {
      const [byok, deepl, latestPrefs] = await Promise.all([
        getByokSettings(),
        getDeepLSettings(),
        getReaderPrefs(),
      ]);
      const engine: TranslationEngine = latestPrefs.translationEngine ?? 'free_nmt';
      const batchSize = engine === 'deepl' ? 8 : 3;

      setTranslateNotice(null);

      while (pendingQueueRef.current.length > 0 && !controller.signal.aborted) {
        const batchHashes: string[] = [];
        while (pendingQueueRef.current.length > 0 && batchHashes.length < batchSize) {
          const nextHash = pendingQueueRef.current.shift()!;
          if (!translationsRef.current[nextHash] && blockByHash.has(nextHash) && !batchHashes.includes(nextHash)) {
            batchHashes.push(nextHash);
          }
        }
        if (batchHashes.length === 0) continue;

        const batchBlocks = batchHashes
          .map((h) => blockByHash.get(h))
          .filter((b): b is MarkdownBlock => Boolean(b));
        if (batchBlocks.length === 0) continue;

        setTranslatingHashes(new Set(batchHashes));
        try {
          const { translations: batchResult, usedSource, fallbackNotice } =
            await translateBlocksWithEngine({
              engine,
              blocks: batchBlocks,
              paperTitle: paper.title_en,
              byok,
              deepl,
              signal: controller.signal,
            });
          if (controller.signal.aborted) return;

          setActiveEngineLabel(
            usedSource === 'deepl' ? 'DeepL' : usedSource === 'byok' ? 'BYOK精译' : '免Key机翻',
          );
          if (fallbackNotice) setTranslateNotice(fallbackNotice);

          const entries = Object.entries(batchResult).map(([blockHash, zh]) => ({
            blockHash,
            zh,
            source: usedSource,
          }));
          if (entries.length > 0) {
            await savePaperTranslations(id, entries);
            const merged = { ...translationsRef.current, ...batchResult };
            translationsRef.current = merged;
            setTranslations(merged);
          }
        } catch (err) {
          if (controller.signal.aborted) return;
          setTranslateNotice(err instanceof Error ? err.message : '翻译请求失败');
          pendingQueueRef.current = [];
          break;
        }
      }
    } finally {
      isDrainingRef.current = false;
      setTranslatingHashes(new Set());
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
      }
    }
  }, [blockByHash, id, paper]);

  const handleRefreshGithubReadme = useCallback(async () => {
    if (!paper || refreshingReadme) return;
    const repoFullName =
      paper.repo_card?.full_name ||
      paper.links.github_repo?.replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
    if (!repoFullName) return;
    setRefreshingReadme(true);
    try {
      const res = await fetchGitHubRepoReadme(repoFullName, createDefaultFeedHttpAdapter());
      if (res.ok) {
        const updatedPaper: PaperItem = {
          ...paper,
          content_source: 'github_readme',
        };
        setPaper(updatedPaper);
        setMarkdown(res.value.markdown);
        await saveCachedPapers([
          {
            id: updatedPaper.id,
            workspaceId: getActiveWorkspaceId(),
            date: updatedPaper.date,
            source: 'live_hf',
            paper: updatedPaper,
            markdown: res.value.markdown,
            updatedAt: Date.now(),
          },
        ]);
        setQuoteToast({ text: `已从 GitHub (${res.value.branch}) 拉取最新 README.md` });
      } else {
        setQuoteToast({ text: `拉取 README 失败：${res.message}` });
      }
    } finally {
      setRefreshingReadme(false);
    }
  }, [paper, refreshingReadme]);

  // Enqueue visible blocks reported by MarkdownRenderer's IntersectionObserver
  const handleBlocksVisible = useCallback(
    (hashes: string[]) => {
      if (prefs.bilingualMode === 'original' || !paper || !id) return;
      let added = false;
      for (const h of hashes) {
        if (!translationsRef.current[h] && blockByHash.has(h) && !pendingQueueRef.current.includes(h)) {
          pendingQueueRef.current.push(h);
          added = true;
        }
      }
      if (added) {
        void drainTranslationQueue();
      }
    },
    [blockByHash, drainTranslationQueue, id, paper, prefs.bilingualMode],
  );

  const handleTranslateAllRemaining = useCallback(() => {
    if (!paper || !id) return;
    const remaining = translatableBlocks
      .filter((b) => !translationsRef.current[b.hash])
      .map((b) => b.hash);
    if (remaining.length === 0) return;
    pendingQueueRef.current = remaining;
    void drainTranslationQueue();
  }, [drainTranslationQueue, id, paper, translatableBlocks]);

  const handleForceRetranslate = useCallback(async () => {
    if (!paper || !id) return;
    stopTranslation();
    await clearPaperTranslations(id);
    translationsRef.current = {};
    setTranslations({});

    pendingQueueRef.current = translatableBlocks.slice(0, 12).map((b) => b.hash);
    void drainTranslationQueue();
  }, [drainTranslationQueue, id, paper, stopTranslation, translatableBlocks]);

  const handleSetTranslationEngine = (engine: TranslationEngine) => {
    void handleUpdatePrefs({ translationEngine: engine });
    setActiveEngineLabel(
      engine === 'deepl' ? 'DeepL' : engine === 'byok' ? 'BYOK精译' : '免Key机翻',
    );
  };

  const handleSetBilingualMode = (mode: BilingualMode) => {
    if (mode === 'original') {
      stopTranslation();
    }
    void handleUpdatePrefs({ bilingualMode: mode });
  };

  const translatedCount = useMemo(
    () => translatableBlocks.filter((b) => Boolean(translations[b.hash])).length,
    [translatableBlocks, translations],
  );
  const remainingCount = Math.max(0, translatableBlocks.length - translatedCount);
  const isTranslating = translatingHashes.size > 0;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] pb-28">
      {/* Top sticky reader header (solid opaque surface avoids Android WebView per-frame backdrop-blur GPU stalls) */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto max-w-2xl px-3 h-12 flex items-center justify-between gap-2 min-w-0">
          <Link
            to="/"
            data-testid="reader-back-btn"
            aria-label={t('返回列表', 'Back to feed')}
            className="shrink-0 inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t('列表', 'Feed')}</span>
          </Link>

          <p className="flex-1 min-w-0 text-xs font-semibold text-[var(--text)] truncate text-center">
            {(isEn ? paper?.title_en : paper?.title_zh) ?? id ?? t('精读', 'Reader')}
          </p>

          <div className="flex items-center gap-1.5 shrink-0">
            <span
              ref={progressTextRef}
              data-testid="reader-progress"
              className="text-[11px] text-[var(--text-muted)] tabular-nums"
            >
              0%
            </span>
            {paper && (
              <button
                type="button"
                data-testid="reader-header-bookmark-btn"
                onClick={() => void toggleBookmark(paper)}
                aria-label={isBookmarked ? '取消收藏' : '收藏论文'}
                aria-pressed={isBookmarked}
                className={`rounded-lg p-1.5 transition-colors ${
                  isBookmarked
                    ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--surface-muted)]'
                }`}
              >
                <Bookmark className="w-4 h-4" fill={isBookmarked ? 'currentColor' : 'none'} />
              </button>
            )}
          </div>
        </div>
        {/* Thin reading progress bar (GPU scaleX transform, zero layout reflow) */}
        <div className="h-[2px] w-full bg-[var(--surface-muted)] overflow-hidden">
          <div
            ref={progressBarRef}
            className="h-full w-full origin-left bg-[var(--accent)]"
            style={{ transform: 'scaleX(0)', willChange: 'transform' }}
          />
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-3.5 pt-4 min-w-0">
        {loading ? (
          <div className="space-y-4">
            <div className="h-14 rounded-xl bg-[var(--surface)] animate-pulse" />
            <div className="h-52 rounded-2xl bg-[var(--surface)] animate-pulse" />
            <div className="h-80 rounded-xl bg-[var(--surface)] animate-pulse" />
          </div>
        ) : error || !paper ? (
          <div className="mt-8 rounded-2xl border border-red-500/30 bg-red-500/5 p-6 text-center space-y-3">
            <p className="text-sm font-medium text-red-500">{error ?? '论文不存在'}</p>
            <Link
              to="/"
              className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white"
            >
              返回首页
            </Link>
          </div>
        ) : (
          <article className="space-y-5 min-w-0">
            {/* Resume reading banner */}
            {resumeProgress !== null && (
              <div
                data-testid="resume-banner"
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--accent-text)]"
              >
                <span className="truncate">
                  {t(`上次读到 ${resumeProgress}%，是否继续？`, `Resume reading at ${resumeProgress}%?`)}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleJumpToResume}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 font-semibold text-[var(--btn-accent-text)]"
                  >
                    <RotateCw className="w-3 h-3" />
                    {t('跳转', 'Jump')}
                  </button>
                  <button
                    type="button"
                    aria-label={t('关闭恢复提示', 'Dismiss resume banner')}
                    onClick={() => setResumeProgress(null)}
                    className="rounded-lg p-1 hover:bg-black/10"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Paper Title & Meta */}
            <header className="space-y-2 min-w-0">
              <h1
                data-testid="reader-title-zh"
                className="text-xl font-bold leading-snug text-[var(--text)] break-words"
              >
                {isEn ? paper.title_en : paper.title_zh}
              </h1>
              {!isEn && paper.title_en.trim() !== paper.title_zh.trim() && (
                <p className="text-[15px] font-medium leading-snug text-[var(--reader-orig-text)] break-words">
                  {paper.title_en}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-muted)]">
                <span>{paper.authors.join(' · ') || 'Authors on arXiv'}</span>
                <span>•</span>
                <span className="tabular-nums">{paper.date}</span>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {paper.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full bg-[var(--surface-muted)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </header>

            {/* Structured Clinical EBM PICO Card (Medicine / Biomedical papers) */}
            {paper.clinical_card && (
              <ClinicalStudyCardPanel
                card={paper.clinical_card}
                identifiers={paper.identifiers}
                journal={paper.journal}
                openAccess={paper.open_access}
                contentSource={paper.content_source}
                meshTerms={paper.mesh_terms}
                upgradingOa={upgradingOa}
                onUpgradeOaFullText={() => void handleUpgradeOaFullText()}
              />
            )}

            {/* Structured GitHub Repository Intel Card */}
            {paper.repo_card && (
              <RepoIntelCardPanel
                paper={paper}
                refreshingReadme={refreshingReadme}
                onRefreshReadme={() => void handleRefreshGithubReadme()}
              />
            )}

            {/* Collapsible 5-Minute Study Card */}
            <StudyCardPanel paper={paper} />

            {/* Bilingual Translation & Prerequisite Knowledge Tree Bar */}
            <div
              data-testid="bilingual-control-bar"
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1 rounded-lg bg-[var(--surface-muted)] p-0.5">
                  {(
                    [
                      { key: 'original', label: t('原文', 'Original') },
                      { key: 'bilingual', label: t('双语对照', 'Bilingual') },
                      { key: 'zh', label: t('纯中文', 'Chinese') },
                    ] as const
                  ).map((item) => {
                    const active = prefs.bilingualMode === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        data-testid={`bilingual-mode-${item.key}`}
                        onClick={() => handleSetBilingualMode(item.key)}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                        }`}
                      >
                        {item.key === 'bilingual' && <Languages className="w-3.5 h-3.5" />}
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5">
                  {prefs.bilingualMode !== 'original' &&
                    (isTranslating ? (
                      <button
                        type="button"
                        data-testid="bilingual-stop-btn"
                        onClick={stopTranslation}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] font-semibold text-red-500"
                      >
                        <Square className="w-3 h-3" />
                        <span>{t('停止', 'Stop')}</span>
                      </button>
                    ) : (
                      <>
                        {remainingCount > 0 && (
                          <button
                            type="button"
                            data-testid="bilingual-translate-all-btn"
                            onClick={handleTranslateAllRemaining}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]"
                          >
                            <span>{t(`译全文(${remainingCount})`, `All (${remainingCount})`)}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid="bilingual-retranslate-btn"
                          onClick={() => void handleForceRetranslate()}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>{t('重译', 'Redo')}</span>
                        </button>
                      </>
                    ))}

                  <button
                    type="button"
                    data-testid="reader-refresh-fulltext-btn"
                    disabled={refreshingFullText}
                    onClick={() => void handleForceRefreshFullText()}
                    title={t('在线重新拉取完整正文', 'Refetch full text online')}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] disabled:opacity-50"
                  >
                    {refreshingFullText ? (
                      <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    <span>{refreshingFullText ? t('拉取中', 'Fetching') : t('刷新全文', 'Refresh')}</span>
                  </button>

                  {(() => {
                    const directPdfHref = safeExternalHttpUrl(
                      ingestionReport?.discoveredPdfUrl ?? paper.links.pdf_url,
                    );
                    const externalHref =
                      directPdfHref ??
                      safeExternalHttpUrl(
                        paper.links.primary_url ??
                          paper.links.arxiv_url ??
                          paper.links.hf_url ??
                          paper.links.github_repo,
                      );
                    if (!externalHref) return null;
                    return (
                      <a
                        href={externalHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="reader-download-pdf-link"
                        title={directPdfHref ? t('打开或下载原始 PDF', 'Open / download original PDF') : t('打开论文原始页面', 'Open source page')}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300 hover:border-emerald-500"
                      >
                        <Download className="w-3 h-3" />
                        <span>{directPdfHref ? t('下载 PDF', 'PDF') : t('原站下载', 'Source')}</span>
                      </a>
                    );
                  })()}

                  <Link
                    to={`/map?paperId=${encodeURIComponent(paper.id)}`}
                    data-testid="reader-goto-map-btn"
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-text)] hover:opacity-90"
                  >
                    <Network className="w-3.5 h-3.5" />
                    <span>{t('反推前置树', 'Prereq Tree')}</span>
                  </Link>
                </div>
              </div>

              {prefs.bilingualMode !== 'original' && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                  <span data-testid="bilingual-status" className="inline-flex items-center gap-1">
                    {isTranslating && <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />}
                    {isTranslating
                      ? `${activeEngineLabel} 按视口翻译中（${translatedCount}/${translatableBlocks.length} 段）...`
                      : `已缓存 ${translatedCount}/${translatableBlocks.length} 段 · 引擎：`}
                  </span>
                  <div className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-muted)] p-0.5">
                    {(
                      [
                        { id: 'deepl', label: 'DeepL' },
                        { id: 'free_nmt', label: '免Key机翻' },
                        { id: 'byok', label: 'BYOK' },
                      ] as const
                    ).map((eng) => {
                      const active = (prefs.translationEngine ?? 'free_nmt') === eng.id;
                      return (
                        <button
                          key={eng.id}
                          type="button"
                          data-testid={`translate-engine-${eng.id}`}
                          onClick={() => handleSetTranslationEngine(eng.id)}
                          className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors ${
                            active
                              ? 'bg-[var(--surface)] text-[var(--accent)] shadow-xs'
                              : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {eng.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {translateNotice && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400">{translateNotice}</p>
              )}
            </div>

            {/* Background Full-Text Upgrade Progress Banner (non-blocking while user reads instant summary) */}
            {upgradingFullText && (
              <div
                data-testid="reader-upgrading-banner"
                className="flex items-center gap-2 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--accent-text)]"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>
                  正在自动分析「{sourceProfile?.kindLabel ?? '文献来源'}」并检索开放全文（PMC / TeX / PDF / OA 镜像），你可先阅读精读卡与摘要…
                </span>
              </div>
            )}

            {/* Source Analysis & Ingestion Diagnostics + Alternate Mirror Import Panel */}
            {!upgradingFullText &&
              (Boolean(ingestionReport) ||
                paper.content_source === 'abstract_only' ||
                paper.content_source === 'rss_summary' ||
                paper.content_source === 'pubmed_abstract') && (() => {
                const isSummaryOnly =
                  paper.content_source === 'abstract_only' ||
                  paper.content_source === 'rss_summary' ||
                  paper.content_source === 'pubmed_abstract';
                const detectedKind =
                  ingestionReport?.profile.kindLabel ?? sourceProfile?.kindLabel ?? '学术文献';
                const statusSummary =
                  ingestionReport?.summaryReason ??
                  '当前仅展示摘要，可自动分析来源并检索合法开放全文 / 转换 TeX·PDF';
                const hasBlocked = Boolean(
                  ingestionReport?.paywallDetected || ingestionReport?.antiBotBlocked,
                );
                const disc = ingestionReport?.discoveredIds;
                return (
                  <div
                    data-testid="reader-ingestion-panel"
                    className={`rounded-xl border px-3 py-2.5 text-xs space-y-2 ${
                      ingestionReport?.upgraded && !isSummaryOnly
                        ? 'border-emerald-500/35 bg-emerald-500/5'
                        : hasBlocked
                          ? 'border-amber-500/40 bg-amber-500/5'
                          : 'border-[var(--accent)]/35 bg-[var(--accent-soft)]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        {ingestionReport?.upgraded && !isSummaryOnly ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                        ) : hasBlocked ? (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        ) : (
                          <Radar className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                        )}
                        <span className="shrink-0 rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text)] border border-[var(--border)]">
                          {detectedKind}
                        </span>
                        <span className="text-[var(--text-secondary)] truncate" title={statusSummary}>
                          {statusSummary}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {ingestionReport && ingestionReport.attempts.length > 0 && (
                          <button
                            type="button"
                            data-testid="reader-ingestion-trace-toggle"
                            onClick={() => setIngestionTraceOpen((v) => !v)}
                            className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]"
                          >
                            <span>链路({ingestionReport.attempts.length})</span>
                            {ingestionTraceOpen ? (
                              <ChevronUp className="w-3 h-3" />
                            ) : (
                              <ChevronDown className="w-3 h-3" />
                            )}
                          </button>
                        )}
                        {isSummaryOnly && (
                          <>
                            <button
                              type="button"
                              data-testid="reader-alt-url-toggle"
                              onClick={() => setAlternateUrlOpen((v) => !v)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]"
                            >
                              <Link2 className="w-3 h-3" />
                              <span>贴镜像</span>
                            </button>
                            <button
                              type="button"
                              data-testid="reader-smart-reingest-btn"
                              disabled={refreshingFullText}
                              onClick={() => void handleForceRefreshFullText()}
                              className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-50"
                            >
                              {refreshingFullText ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <RefreshCw className="w-3 h-3" />
                              )}
                              <span>{refreshingFullText ? '分析中…' : '智能重抓'}</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {alternateUrlOpen && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (alternateUrlInput.trim()) {
                            void handleForceRefreshFullText(alternateUrlInput);
                          }
                        }}
                        className="flex items-center gap-1.5 pt-1 border-t border-[var(--border)]/60"
                      >
                        <input
                          type="text"
                          value={alternateUrlInput}
                          onChange={(e) => setAlternateUrlInput(e.target.value)}
                          data-testid="reader-alt-url-input"
                          placeholder="粘贴 PDF / arXiv / PMC / DOI / GitHub 链接或编号"
                          className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        <button
                          type="submit"
                          data-testid="reader-alt-url-submit"
                          disabled={refreshingFullText || !alternateUrlInput.trim()}
                          className="shrink-0 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                        >
                          {refreshingFullText ? '解析中' : '转入正文'}
                        </button>
                      </form>
                    )}

                    {ingestionTraceOpen && ingestionReport && (
                      <div
                        data-testid="reader-ingestion-trace"
                        className="space-y-1.5 pt-1.5 border-t border-[var(--border)]/60 text-[11px]"
                      >
                        {disc && (disc.arxivId || disc.pmcid || disc.doi || disc.pmid || ingestionReport.discoveredPdfUrl) && (
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="text-[var(--text-muted)]">已自动识别：</span>
                            {disc.arxivId && (
                              <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] border border-[var(--border)]">
                                arXiv:{disc.arxivId}
                              </span>
                            )}
                            {disc.pmcid && (
                              <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] border border-[var(--border)]">
                                {disc.pmcid}
                              </span>
                            )}
                            {disc.pmid && (
                              <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] border border-[var(--border)]">
                                PMID:{disc.pmid}
                              </span>
                            )}
                            {disc.doi && (
                              <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] border border-[var(--border)]">
                                DOI:{disc.doi}
                              </span>
                            )}
                            {ingestionReport.discoveredPdfUrl && (
                              <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] border border-[var(--border)]">
                                OA PDF
                              </span>
                            )}
                          </div>
                        )}
                        <div className="space-y-1">
                          {ingestionReport.attempts.map((att, idx) => (
                            <div
                              key={`${att.strategy}-${idx}`}
                              className="flex items-start justify-between gap-2 rounded-lg bg-[var(--surface)]/80 px-2 py-1"
                            >
                              <div className="flex items-start gap-1.5 min-w-0">
                                <span
                                  className={`font-mono font-bold shrink-0 ${
                                    att.status === 'success'
                                      ? 'text-emerald-500'
                                      : att.status === 'skipped'
                                        ? 'text-[var(--text-muted)]'
                                        : 'text-amber-500'
                                  }`}
                                >
                                  {att.status === 'success' ? '✓' : att.status === 'skipped' ? '–' : '✗'}
                                </span>
                                <span className="font-medium text-[var(--text)] shrink-0">
                                  {STRATEGY_LABELS[att.strategy] ?? att.strategy}
                                </span>
                                <span className="text-[var(--text-muted)] break-all">
                                  {att.status === 'success' && att.charsExtracted
                                    ? `${att.charsExtracted.toLocaleString()} 字`
                                    : att.reason ?? ''}
                                </span>
                              </div>
                              <span className="font-mono text-[10px] text-[var(--text-muted)] shrink-0 tabular-nums">
                                {att.durationMs}ms
                              </span>
                            </div>
                          ))}
                        </div>
                        {hasBlocked && (
                          <p className="text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                            原出版商页面存在付费墙或人机校验，系统已通过 OpenAlex / Semantic Scholar / PMC / arXiv 检索合法开放版本；若你有作者主页 PDF 或预印本链接，可点上方「贴镜像」直接转入。
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

            {/* Streaming Markdown Body */}
            <section className="pt-1 min-w-0">
              <MarkdownRenderer
                markdown={markdown}
                fontSize={prefs.fontSize}
                githubRepo={paper.links.github_repo}
                bilingualMode={prefs.bilingualMode}
                translations={translations}
                translatingHashes={translatingHashes}
                onBlocksVisible={handleBlocksVisible}
                onQuickQuote={handleQuickQuote}
              />
            </section>
          </article>
        )}
      </main>

      {quoteToast && (
        <div
          data-testid="reader-quote-toast"
          className="fixed bottom-16 left-3 right-3 z-40 mx-auto max-w-md flex items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/50 bg-[var(--surface-elevated)] px-3 py-2 text-xs shadow-lg"
        >
          <span className="text-[var(--text)] truncate">{quoteToast.text}</span>
          <div className="flex items-center gap-2 shrink-0">
            <Link
              to="/studio?tab=notes"
              className="font-semibold text-[var(--accent-text)]"
            >
              查看
            </Link>
            {quoteToast.undoPatch && (
              <button
                type="button"
                onClick={async () => {
                  if (!quoteToast.undoPatch) return;
                  await defaultNotesRepository.undo(quoteToast.undoPatch);
                  setQuoteToast(null);
                }}
                className="rounded bg-[var(--surface-muted)] px-2 py-0.5 font-semibold text-[var(--text)]"
              >
                撤销
              </button>
            )}
          </div>
        </div>
      )}

      {paper && (
        <>
          <ReaderToolbar
            paper={paper}
            prefs={prefs}
            isBookmarked={isBookmarked}
            hasNote={Boolean(savedNote.trim()) || paperStructuredNotes.length > 0}
            onUpdatePrefs={handleUpdatePrefs}
            onSetBilingualMode={handleSetBilingualMode}
            onSetTranslationEngine={handleSetTranslationEngine}
            onTranslateAllRemaining={handleTranslateAllRemaining}
            onForceRetranslate={() => void handleForceRetranslate()}
            onStopTranslation={stopTranslation}
            translatedCount={translatedCount}
            totalTranslatableCount={translatableBlocks.length}
            isTranslating={isTranslating}
            onOpenToc={() => setTocOpen(true)}
            onOpenNotes={() => setNotesOpen(true)}
          />
          <TocDrawer
            open={tocOpen}
            headings={headings}
            onClose={() => setTocOpen(false)}
            onSelect={handleSelectHeading}
          />
          <NotesExportSheet
            open={notesOpen}
            paper={paper}
            isBookmarked={isBookmarked}
            initialNote={savedNote}
            structuredNotes={paperStructuredNotes}
            onClose={() => setNotesOpen(false)}
            onToggleBookmark={() => void toggleBookmark(paper)}
            onSaveNote={async (content) => {
              await savePaperNote(paper, content);
              if (content.trim()) {
                await defaultNotesRepository.execute({
                  type: 'upsert_note',
                  input: {
                    id: `note-legacy-${paper.id}`,
                    kind: 'paper_note',
                    paperId: paper.id,
                    paperTitle: paper.title_zh || paper.title_en,
                    bodyMarkdown: content.trim(),
                  },
                });
              }
            }}
            onDeleteStructuredNote={async (noteId) => {
              await defaultNotesRepository.execute({ type: 'remove_note', id: noteId });
            }}
          />
        </>
      )}
    </div>
  );
}
