import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bookmark,
  FileSearch,
  Loader2,
  RotateCw,
  X,
} from 'lucide-react';
import type {
  BilingualMode,
  ByokSettings,
  DeepLSettings,
  PaperItem,
  ReaderPreferences,
  TranslationEngine,
} from '../types/paper';
import { fetchPaperDetail, peekCachedPaperDetail } from '../lib/dataClient';
import {
  analyzePaperSource,
  getAggregatorDescriptor,
  type FullTextAggregatorId,
  type IngestionOutcome,
} from '../ingestion';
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
import { extractReadableWebArticleMarkdown } from '../lib/hfLiveClient';
import {
  subscribeInAppMirrorHtmlImport,
  subscribeInAppMirrorImport,
} from '../lib/nativeBridge';
import { useAppLanguage } from '../lib/i18n';
import { extractTocHeadings } from '../lib/markdown';
import {
  collectSectionPriorityHashes,
  collectTocHeadingHashes,
  findActiveHeadingId,
  mergePriorityTranslationQueue,
  parseMarkdownBlocks,
  sanitizeTranslationMap,
  translateBlocksWithEngine,
  type MarkdownBlock,
  type PriorityTranslationQueues,
} from '../lib/bilingual';
import { lookupPresetTranslation } from '../lib/presetTranslations';
import { StudyCardPanel } from '../components/StudyCardPanel';
import { ClinicalStudyCardPanel } from '../components/ClinicalStudyCardPanel';
import { RepoIntelCardPanel } from '../components/RepoIntelCardPanel';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { ReaderFullTextPanel } from '../components/ReaderFullTextPanel';
import { ReaderToolbar, type TypographyTab } from '../components/ReaderToolbar';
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
  const navigate = useNavigate();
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
  const [activeAggregatorAttempt, setActiveAggregatorAttempt] = useState<FullTextAggregatorId | 'auto' | null>(null);
  const [typographySheetRequest, setTypographySheetRequest] = useState<{
    tab: TypographyTab;
    seq: number;
  } | null>(null);
  const openTypographySheet = useCallback((tab: TypographyTab) => {
    setTypographySheetRequest((prev) => ({ tab, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const [resumeProgress, setResumeProgress] = useState<number | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [activeTocHeadingId, setActiveTocHeadingId] = useState<string | null>(null);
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
  const queuesRef = useRef<PriorityTranslationQueues>({ urgent: [], prefetch: [] });
  const inFlightMapRef = useRef<Map<AbortController, { hashes: string[]; lane: 'fast' | 'prefetch' }>>(
    new Map(),
  );
  const engineConfigRef = useRef<{
    byok: ByokSettings;
    deepl: DeepLSettings;
    engine: TranslationEngine;
  } | null>(null);
  const tocFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tocSettleCleanupRef = useRef<(() => void) | null>(null);
  const enqueueTranslationHashesRef = useRef<
    (hashes: readonly string[], mode: 'urgent' | 'prefetch', opts?: { preemptStale?: boolean }) => void
  >(() => {});
  const allBlocksRef = useRef<MarkdownBlock[]>([]);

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

  const allBlocks = useMemo(
    () => parseMarkdownBlocks(markdown, paper?.links.github_repo),
    [markdown, paper?.links.github_repo],
  );
  allBlocksRef.current = allBlocks;
  const translatableBlocks = useMemo(
    () => allBlocks.filter((b) => b.translatable),
    [allBlocks],
  );
  const blockByHash = useMemo(() => {
    const map = new Map<string, MarkdownBlock>();
    for (const b of translatableBlocks) {
      map.set(b.hash, b);
    }
    return map;
  }, [translatableBlocks]);
  const validTranslatableHashes = useMemo(
    () => new Set(blockByHash.keys()),
    [blockByHash],
  );
  const headingTranslations = useMemo(() => {
    const out: Record<string, string> = {};
    for (const b of allBlocks) {
      if (b.headingId && translations[b.hash]) {
        out[b.headingId] = translations[b.hash];
      }
    }
    return out;
  }, [allBlocks, translations]);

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
    setActiveTocHeadingId(headingId);
    tocSettleCleanupRef.current?.();
    tocSettleCleanupRef.current = null;

    const scrollToTargetExact = (): HTMLElement | null => {
      const target = document.getElementById(headingId);
      if (!target) return null;
      const headerOffset = 58;
      const top = Math.max(0, Math.round(target.getBoundingClientRect().top + window.scrollY - headerOffset));
      window.scrollTo({ top, behavior: 'auto' });
      return target;
    };

    // 1. Instant 0ms teleport to the heading (avoids sluggish smooth scroll polluting intermediate blocks)
    const target = scrollToTargetExact();
    if (target) {
      // Visual lock-on pulse so the reader's eye lands on the jumped heading immediately
      target.classList.remove('sp-toc-flash');
      void target.offsetWidth;
      target.classList.add('sp-toc-flash');
      if (tocFlashTimerRef.current) clearTimeout(tocFlashTimerRef.current);
      tocFlashTimerRef.current = setTimeout(() => {
        target.classList.remove('sp-toc-flash');
      }, 1200);

      // 2. Single-frame settle calibration (yields immediately if user touches/scrolls)
      let cancelled = false;
      const cancelSettle = () => {
        cancelled = true;
        window.removeEventListener('touchstart', cancelSettle);
        window.removeEventListener('wheel', cancelSettle);
        window.removeEventListener('pointerdown', cancelSettle);
      };
      window.addEventListener('touchstart', cancelSettle, { passive: true, once: true });
      window.addEventListener('wheel', cancelSettle, { passive: true, once: true });
      window.addEventListener('pointerdown', cancelSettle, { passive: true, once: true });
      const raf = window.requestAnimationFrame(() => {
        if (!cancelled) {
          scrollToTargetExact();
        }
        cancelSettle();
      });
      tocSettleCleanupRef.current = () => {
        window.cancelAnimationFrame(raf);
        cancelSettle();
      };
    }

    // 3. Immediately preempt translation queue for the destination heading + next 8 blocks
    const sectionHashes = collectSectionPriorityHashes(allBlocksRef.current, headingId, 8);
    if (sectionHashes.length > 0) {
      enqueueTranslationHashesRef.current(sectionHashes, 'urgent', { preemptStale: true });
    }
  }, []);

  useEffect(() => {
    return () => {
      tocSettleCleanupRef.current?.();
      if (tocFlashTimerRef.current) clearTimeout(tocFlashTimerRef.current);
    };
  }, []);

  const handleOpenToc = useCallback(() => {
    const headingTops: Array<{ id: string; top: number }> = [];
    for (const h of headings) {
      const el = document.getElementById(h.id);
      if (el) {
        headingTops.push({ id: h.id, top: el.getBoundingClientRect().top });
      }
    }
    const doc = document.documentElement;
    const isAtPageBottom =
      window.scrollY > 40 && window.scrollY + window.innerHeight >= doc.scrollHeight - 36;
    const activeId = findActiveHeadingId(headingTops, 110, {
      isAtPageBottom,
      viewportHeight: window.innerHeight,
    });
    if (activeId) {
      setActiveTocHeadingId(activeId);
    }
    setTocOpen(true);
  }, [headings]);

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
    async (customAlternateUrl?: string, preferredProvider?: FullTextAggregatorId) => {
      if (!paper || refreshingFullText) return;
      const trimmedAlt = customAlternateUrl?.trim() || undefined;
      setRefreshingFullText(true);
      setActiveAggregatorAttempt(preferredProvider ?? 'auto');
      try {
        const {
          paper: refreshedPaper,
          markdown: refreshedMd,
          ingestion,
        } = await fetchPaperDetail(paper.id, paper.date, undefined, {
          forceRefresh: true,
          alternateUrl: trimmedAlt,
          preferredProvider,
        });
        setPaper(refreshedPaper);
        setMarkdown(refreshedMd);
        if (ingestion) {
          setIngestionReport(ingestion);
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
        const providerHint = preferredProvider
          ? `${getAggregatorDescriptor(preferredProvider).name} `
          : '';
        const suffix =
          ingestion && !ingestion.upgraded && ingestion.summaryReason
            ? ` · ${ingestion.summaryReason}`
            : '';
        setQuoteToast({
          text: `${providerHint}App内分析完成（${tag} · ${refreshedMd.length.toLocaleString()} 字）${suffix}`,
        });
      } catch (err) {
        setQuoteToast({
          text: `刷新正文失败：${err instanceof Error ? err.message : '网络异常'}`,
        });
      } finally {
        setRefreshingFullText(false);
        setActiveAggregatorAttempt(null);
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

  const syncTranslatingHashes = useCallback(() => {
    const active = new Set<string>();
    for (const info of inFlightMapRef.current.values()) {
      for (const h of info.hashes) active.add(h);
    }
    setTranslatingHashes(active);
  }, []);

  const stopTranslation = useCallback(() => {
    queuesRef.current = { urgent: [], prefetch: [] };
    for (const controller of inFlightMapRef.current.keys()) {
      controller.abort();
    }
    inFlightMapRef.current.clear();
    setTranslatingHashes(new Set());
  }, []);

  // Pre-warm engine settings into ref so translation lanes fire with zero IndexedDB wait
  useEffect(() => {
    let alive = true;
    void Promise.all([getByokSettings(), getDeepLSettings(), getReaderPrefs()]).then(
      ([byok, deepl, readerPrefs]) => {
        if (!alive) return;
        engineConfigRef.current = {
          byok,
          deepl,
          engine: readerPrefs.translationEngine ?? 'free_nmt',
        };
      },
    );
    return () => {
      alive = false;
    };
  }, [prefs.translationEngine]);

  const pumpTranslationLanes = useCallback(() => {
    const currentPaper = paperRef.current;
    if (!currentPaper || !id) return;

    const launchLane = async (lane: 'fast' | 'prefetch') => {
      let cfg = engineConfigRef.current;
      if (!cfg) {
        const [byok, deepl, latestPrefs] = await Promise.all([
          getByokSettings(),
          getDeepLSettings(),
          getReaderPrefs(),
        ]);
        cfg = { byok, deepl, engine: latestPrefs.translationEngine ?? 'free_nmt' };
        engineConfigRef.current = cfg;
      }

      const { byok, deepl, engine } = cfg;
      const inFlightSet = new Set<string>();
      for (const info of inFlightMapRef.current.values()) {
        for (const h of info.hashes) inFlightSet.add(h);
      }

      const pullingUrgent = queuesRef.current.urgent.length > 0;
      const sourceQueue = pullingUrgent ? queuesRef.current.urgent : queuesRef.current.prefetch;
      // Fast lane uses micro-batches (3 blocks) for urgent viewport/TOC targets so first paint lands in <450ms
      const batchLimit =
        lane === 'fast' && pullingUrgent
          ? engine === 'byok'
            ? 2
            : 3
          : engine === 'deepl'
            ? 8
            : engine === 'byok'
              ? 4
              : 6;

      const batchHashes: string[] = [];
      while (sourceQueue.length > 0 && batchHashes.length < batchLimit) {
        const nextHash = sourceQueue.shift()!;
        if (
          !translationsRef.current[nextHash] &&
          blockByHash.has(nextHash) &&
          !inFlightSet.has(nextHash) &&
          !batchHashes.includes(nextHash)
        ) {
          batchHashes.push(nextHash);
        }
      }
      if (batchHashes.length === 0) {
        if (queuesRef.current.urgent.length > 0 || queuesRef.current.prefetch.length > 0) {
          pumpTranslationLanes();
        }
        return;
      }

      const batchBlocks = batchHashes
        .map((h) => blockByHash.get(h))
        .filter((b): b is MarkdownBlock => Boolean(b));
      if (batchBlocks.length === 0) return;

      const controller = new AbortController();
      inFlightMapRef.current.set(controller, { hashes: batchHashes, lane });
      syncTranslatingHashes();
      setTranslateNotice(null);

      try {
        const { translations: batchResult, usedSource, fallbackNotice } =
          await translateBlocksWithEngine({
            engine,
            blocks: batchBlocks,
            paperTitle: currentPaper.title_en,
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
          // WHY: Paint translated blocks immediately before IndexedDB disk commit so UI latency drops 30-150ms per batch.
          const merged = { ...translationsRef.current, ...batchResult };
          translationsRef.current = merged;
          setTranslations(merged);
          void savePaperTranslations(id, entries);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setTranslateNotice(err instanceof Error ? err.message : '翻译请求失败');
        queuesRef.current = { urgent: [], prefetch: [] };
        return;
      } finally {
        inFlightMapRef.current.delete(controller);
        syncTranslatingHashes();
        if (
          !controller.signal.aborted &&
          (queuesRef.current.urgent.length > 0 || queuesRef.current.prefetch.length > 0)
        ) {
          pumpTranslationLanes();
        }
      }
    };

    const activeEngine = engineConfigRef.current?.engine ?? prefs.translationEngine ?? 'free_nmt';
    const maxLanes = activeEngine === 'byok' ? 1 : 2;
    if (
      inFlightMapRef.current.size < maxLanes &&
      (queuesRef.current.urgent.length > 0 || queuesRef.current.prefetch.length > 0)
    ) {
      const hasFast = Array.from(inFlightMapRef.current.values()).some((v) => v.lane === 'fast');
      void launchLane(hasFast ? 'prefetch' : 'fast');
      // Immediately kick a second parallel lane when more work awaits so viewport + lookahead/TOC run concurrently
      if (
        maxLanes > 1 &&
        inFlightMapRef.current.size < maxLanes &&
        (queuesRef.current.urgent.length > 0 || queuesRef.current.prefetch.length > 0)
      ) {
        void launchLane('prefetch');
      }
    }
  }, [blockByHash, id, prefs.translationEngine, syncTranslatingHashes]);

  const enqueueTranslationHashes = useCallback(
    (hashes: readonly string[], mode: 'urgent' | 'prefetch', opts?: { preemptStale?: boolean }) => {
      if (prefs.bilingualMode === 'original' || !paperRef.current || !id || hashes.length === 0) return;

      // Apply curated local presets synchronously before queueing network calls (0ms, zero wasted NMT requests)
      const instantPresets: Record<string, string> = {};
      const instantEntries: Array<{ blockHash: string; zh: string; source: 'preset' }> = [];
      for (const h of hashes) {
        if (translationsRef.current[h]) continue;
        const blk = blockByHash.get(h);
        if (!blk) continue;
        const preset = lookupPresetTranslation(id, blk.raw);
        if (preset) {
          instantPresets[h] = preset;
          instantEntries.push({ blockHash: h, zh: preset, source: 'preset' });
        }
      }
      if (instantEntries.length > 0) {
        const merged = { ...translationsRef.current, ...instantPresets };
        translationsRef.current = merged;
        setTranslations(merged);
        void savePaperTranslations(id, instantEntries);
      }

      // On TOC jump or explicit urgent preemption, abort stale off-screen batches so the destination translates immediately
      if (opts?.preemptStale && mode === 'urgent' && inFlightMapRef.current.size > 0) {
        const targetSet = new Set(hashes);
        let abortedAny = false;
        for (const [controller, info] of Array.from(inFlightMapRef.current.entries())) {
          const overlapsTarget = info.hashes.some((h) => targetSet.has(h));
          if (!overlapsTarget) {
            controller.abort();
            inFlightMapRef.current.delete(controller);
            abortedAny = true;
          }
        }
        if (abortedAny) {
          syncTranslatingHashes();
        }
      }

      const inFlightSet = new Set<string>();
      for (const info of inFlightMapRef.current.values()) {
        for (const h of info.hashes) inFlightSet.add(h);
      }

      const { queues, addedUrgent, addedPrefetch } = mergePriorityTranslationQueue(
        queuesRef.current,
        hashes,
        mode,
        translationsRef.current,
        validTranslatableHashes,
        inFlightSet,
      );
      queuesRef.current = queues;
      if (addedUrgent || addedPrefetch) {
        pumpTranslationLanes();
      }
    },
    [blockByHash, id, prefs.bilingualMode, pumpTranslationLanes, syncTranslatingHashes, validTranslatableHashes],
  );
  enqueueTranslationHashesRef.current = enqueueTranslationHashes;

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

  // Apply built-in presets synchronously (0ms) before IndexedDB merge, then zero-wait ignite first screen + TOC headings
  useEffect(() => {
    if (!id || !paper || !markdown || prefs.bilingualMode === 'original') return;
    let active = true;

    // 1. Synchronously apply built-in presets so IntersectionObserver & live NMT never race against curated presets
    const syncPresets: Record<string, string> = {};
    const presetEntries: Array<{ blockHash: string; zh: string; source: 'preset' }> = [];
    for (const block of translatableBlocks) {
      if (translationsRef.current[block.hash]) continue;
      const preset = lookupPresetTranslation(id, block.raw);
      if (preset) {
        syncPresets[block.hash] = preset;
        presetEntries.push({ blockHash: block.hash, zh: preset, source: 'preset' });
      }
    }
    if (presetEntries.length > 0) {
      const immediateMap = { ...translationsRef.current, ...syncPresets };
      translationsRef.current = immediateMap;
      setTranslations(immediateMap);
      void savePaperTranslations(id, presetEntries);
    }

    void (async () => {
      const existing = sanitizeTranslationMap(await getPaperTranslations(id));
      if (!active) return;
      const mergedMap = { ...existing, ...translationsRef.current, ...syncPresets };
      translationsRef.current = mergedMap;
      setTranslations(mergedMap);

      // Zero-wait ignition: start translating first 6 visible blocks + all H2/H3 TOC headings immediately
      const firstScreenHashes = translatableBlocks.slice(0, 6).map((b) => b.hash);
      const tocHeadingHashes = collectTocHeadingHashes(allBlocks);
      enqueueTranslationHashes(firstScreenHashes, 'urgent');
      if (tocHeadingHashes.length > 0) {
        enqueueTranslationHashes(tocHeadingHashes, 'prefetch');
      }
    })();
    return () => {
      active = false;
    };
  }, [id, paper, markdown, prefs.bilingualMode, allBlocks, translatableBlocks, enqueueTranslationHashes]);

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

  // Enqueue visible blocks reported by MarkdownRenderer's dual-tier IntersectionObserver
  const handleBlocksVisible = useCallback(
    (hashes: string[], priority: 'viewport' | 'prefetch' = 'viewport') => {
      if (prefs.bilingualMode === 'original' || !paper || !id) return;
      enqueueTranslationHashes(hashes, priority === 'viewport' ? 'urgent' : 'prefetch');
    },
    [enqueueTranslationHashes, id, paper, prefs.bilingualMode],
  );

  const handleTranslateAllRemaining = useCallback(() => {
    if (!paper || !id) return;
    const remaining = translatableBlocks
      .filter((b) => !translationsRef.current[b.hash])
      .map((b) => b.hash);
    if (remaining.length === 0) return;
    enqueueTranslationHashes(remaining, 'prefetch');
  }, [enqueueTranslationHashes, id, paper, translatableBlocks]);

  const handleForceRetranslate = useCallback(async () => {
    if (!paper || !id) return;
    stopTranslation();
    await clearPaperTranslations(id);
    translationsRef.current = {};
    setTranslations({});

    enqueueTranslationHashes(
      translatableBlocks.slice(0, 12).map((b) => b.hash),
      'urgent',
    );
  }, [enqueueTranslationHashes, id, paper, stopTranslation, translatableBlocks]);

  const handleSetTranslationEngine = (engine: TranslationEngine) => {
    if (engineConfigRef.current) {
      engineConfigRef.current = { ...engineConfigRef.current, engine };
    }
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

  // Listen for URL/PDF or live rendered DOM HTML extracted from Android's embedded In-App Mirror WebView,
  // converting it directly into App-native Markdown + native TOC headings (overwriting the abstract).
  useEffect(() => {
    const unsubUrl = subscribeInAppMirrorImport((mirrorUrl) => {
      void handleForceRefreshFullText(mirrorUrl);
    });
    const unsubHtml = subscribeInAppMirrorHtmlImport(({ url, title, html }) => {
      const currentPaper = paperRef.current;
      if (!currentPaper) return;
      const baseUrl = url || currentPaper.links.primary_url || 'https://europepmc.org/';
      const extractedBody = extractReadableWebArticleMarkdown(html, baseUrl).trim();
      if (extractedBody.length < 180) {
        if (url) void handleForceRefreshFullText(url);
        return;
      }
      const headingTitle = currentPaper.title_en || title || currentPaper.title_zh;
      const finalMd = extractedBody.startsWith('# ')
        ? extractedBody
        : `# ${headingTitle}\n\n${extractedBody}`;
      const tocCount = extractTocHeadings(finalMd).length;
      const updatedPaper: PaperItem = {
        ...currentPaper,
        content_source: 'web_article',
        open_access: true,
      };
      setPaper(updatedPaper);
      setMarkdown(finalMd);
      setIngestionReport(null);
      void saveCachedPapers([
        {
          id: updatedPaper.id,
          workspaceId: getActiveWorkspaceId(),
          date: updatedPaper.date,
          paper: updatedPaper,
          markdown: finalMd,
          source: 'live_custom',
          updatedAt: Date.now(),
        },
      ]);
      setQuoteToast({
        text: `已导入正文与目录至 App 原生排版（${finalMd.length.toLocaleString()} 字 · ${tocCount} 节目录）`,
      });
    });
    return () => {
      unsubUrl();
      unsubHtml();
    };
  }, [handleForceRefreshFullText]);

  const translatedCount = useMemo(
    () => translatableBlocks.filter((b) => Boolean(translations[b.hash])).length,
    [translatableBlocks, translations],
  );
  const isTranslating = translatingHashes.size > 0;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] pb-28">
      {/* Top sticky reader header (solid opaque surface avoids Android WebView per-frame backdrop-blur GPU stalls) */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)] shadow-[0_4px_16px_rgba(0,0,0,0.05)]">
        <div className="mx-auto max-w-2xl px-3 h-12 flex items-center justify-between gap-2 min-w-0">
          <button
            type="button"
            data-testid="reader-back-btn"
            aria-label={t('返回列表', 'Back to feed')}
            onClick={() => {
              const histIdx = (window.history.state as { idx?: number } | null)?.idx;
              if (typeof histIdx === 'number' && histIdx > 0) {
                navigate(-1);
              } else {
                navigate('/');
              }
            }}
            className="shrink-0 inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] sp-press"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t('列表', 'Feed')}</span>
          </button>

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
                className={`rounded-lg p-1.5 sp-press ${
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
        <div className="h-[2.5px] w-full bg-[var(--surface-muted)] overflow-hidden">
          <div
            ref={progressBarRef}
            className="h-full w-full origin-left bg-gradient-to-r from-[var(--accent)] via-emerald-400 to-[var(--accent-secondary)] transition-transform duration-100 ease-out"
            style={{ transform: 'scaleX(0)', willChange: 'transform' }}
          />
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl px-0 sm:px-4 pt-3 min-w-0">
        {loading ? (
          <div className="space-y-4 px-3 sm:px-0 sp-page-enter">
            <div className="h-14 rounded-xl sp-skeleton" />
            <div className="h-52 rounded-2xl sp-skeleton" />
            <div className="h-80 rounded-xl sp-skeleton" />
          </div>
        ) : error || !paper ? (
          <div className="mx-3 sm:mx-0 mt-8 rounded-2xl border border-red-500/30 bg-red-500/5 p-6 text-center space-y-3 sp-page-enter">
            <p className="text-sm font-medium text-red-500">{error ?? '论文不存在'}</p>
            <Link
              to="/"
              className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white sp-press"
            >
              返回首页
            </Link>
          </div>
        ) : (
          <article className="space-y-4 min-w-0 sp-page-enter">
            {/* Resume reading banner */}
            {resumeProgress !== null && (
              <div
                data-testid="resume-banner"
                className="mx-3 sm:mx-0 animate-sp-hud flex items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--accent-text)]"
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
            <header className="space-y-2 px-3 sm:px-0 min-w-0">
              <h1
                data-testid="reader-title-zh"
                className="text-xl font-bold leading-snug text-[var(--text)] break-words"
              >
                {isEn ? paper.title_en : paper.title_zh}
              </h1>
              {!isEn && paper.title_en.trim() !== paper.title_zh.trim() && (
                <p className="text-[17px] font-bold leading-snug text-[var(--reader-orig-text)] break-words">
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

            {/* Single quiet 1-line status strip (ONLY shown when upgrading, abstract-only, or translation error;
                all Display, Translation, Full-Text & Mirror controls live cleanly inside the bottom 「排版」 drawer) */}
            {upgradingFullText ? (
              <div
                data-testid="reader-upgrading-banner"
                className="mx-3 sm:mx-0 flex items-center gap-2 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-1.5 text-[11.5px] text-[var(--accent-text)]"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span className="truncate">
                  {t(
                    `正在自动检索「${sourceProfile?.kindLabel ?? '文献'}」开放全文…`,
                    `Searching open-access full text (${sourceProfile?.kindLabel ?? 'source'})…`,
                  )}
                </span>
              </div>
            ) : (paper.content_source === 'abstract_only' ||
                paper.content_source === 'rss_summary' ||
                paper.content_source === 'pubmed_abstract') ? (
              <div
                data-testid="reader-summary-only-banner"
                className="mx-3 sm:mx-0 flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/8 px-3 py-1.5 text-[11.5px]"
              >
                <span className="text-[var(--text-secondary)] truncate">
                  {t('当前仅开放摘要 · 可在「排版」中提取全文或镜像', 'Summary only · Extract full text or mirrors in Display')}
                </span>
                <button
                  type="button"
                  data-testid="reader-open-fulltext-sheet-btn"
                  onClick={() => openTypographySheet('fulltext')}
                  className="sp-press shrink-0 inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--btn-accent-text)]"
                >
                  <FileSearch className="w-3 h-3" />
                  <span>{t('全文/镜像', 'Full Text')}</span>
                </button>
              </div>
            ) : translateNotice ? (
              <div className="mx-3 sm:mx-0 flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/8 px-3 py-1.5 text-[11.5px] text-amber-700 dark:text-amber-300">
                <span className="truncate">{translateNotice}</span>
                <button
                  type="button"
                  onClick={() => openTypographySheet('display')}
                  className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold"
                >
                  {t('排版设置', 'Display')}
                </button>
              </div>
            ) : null}

            {/* Streaming Markdown Body */}
            <section className="pt-1 min-w-0 w-full">
              <MarkdownRenderer
                markdown={markdown}
                blocks={allBlocks}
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
            activeEngineLabel={activeEngineLabel}
            translateNotice={translateNotice}
            onDismissTranslateNotice={() => setTranslateNotice(null)}
            needsFullText={
              paper.content_source === 'abstract_only' ||
              paper.content_source === 'rss_summary' ||
              paper.content_source === 'pubmed_abstract'
            }
            refreshingFullText={refreshingFullText}
            discoveredPdfUrl={ingestionReport?.discoveredPdfUrl ?? null}
            onRefreshFullText={() => void handleForceRefreshFullText()}
            typographySheetRequest={typographySheetRequest}
            renderFullTextPanel={(closePanel) => (
              <ReaderFullTextPanel
                paper={paper}
                sourceProfile={sourceProfile}
                ingestionReport={ingestionReport}
                refreshingFullText={refreshingFullText}
                activeAggregatorAttempt={activeAggregatorAttempt}
                onRefreshFullText={(altUrl, provider) =>
                  void handleForceRefreshFullText(altUrl, provider)
                }
                onCloseParent={closePanel}
              />
            )}
            onOpenToc={handleOpenToc}
            onOpenNotes={() => setNotesOpen(true)}
          />
          <TocDrawer
            open={tocOpen}
            headings={headings}
            activeHeadingId={activeTocHeadingId}
            headingTranslations={headingTranslations}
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
