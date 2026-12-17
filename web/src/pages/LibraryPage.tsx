import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bookmark,
  Check,
  Clock,
  Download,
  GitBranch,
  RotateCcw,
  Settings,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { db, useLiveQuery } from '../lib/db';
import { useAppLanguage } from '../lib/i18n';
import { fetchPaperDetail } from '../lib/dataClient';
import {
  buildExportMarkdown,
  copyTextToClipboard,
  downloadTextFile,
} from '../lib/exportMarkdown';
import { requestFloatingAgent, updateAgentViewportContext } from '../lib/agentUiBus';
import {
  buildWeeklyResearchDigest,
  computeReadingAnalytics,
  defaultNotesRepository,
  defaultReadingRepository,
  defaultStudioRepository,
  exportNotesCollectionToObsidianMarkdown,
  getActiveWorkspaceId,
  getLocalTodayIsoDate,
  subscribeActiveWorkspaceChanges,
  subscribeNotesChanges,
  subscribeReadingChanges,
  subscribeStudioProfileChanges,
  type NotesCommand,
  type NotesSnapshot,
  type NotesUndoPatch,
  type ReadingCommand,
  type ReadingSnapshot,
  type ReadingUndoPatch,
  type StructuredNoteRecord,
  type StudioProfileSnapshot,
  type WeeklyDigestResult,
} from '../studio';
import { NotesPanel } from '../components/studio/NotesPanel';
import { ReadingPanel } from '../components/studio/ReadingPanel';

type LibraryTab = 'bookmarks' | 'notes' | 'reading' | 'trees';

function parseLibraryTab(raw: string | null): LibraryTab {
  if (raw === 'notes') return 'notes';
  if (raw === 'reading' || raw === 'history') return 'reading';
  if (raw === 'trees') return 'trees';
  return 'bookmarks';
}

export function LibraryPage() {
  const navigate = useNavigate();
  const { t } = useAppLanguage();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<LibraryTab>(() => parseLibraryTab(searchParams.get('tab')));
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string>(() => getActiveWorkspaceId());
  const [profile, setProfile] = useState<StudioProfileSnapshot | null>(null);
  const [notesSnap, setNotesSnap] = useState<NotesSnapshot>({ notes: [], revision: 0 });
  const [readingSnap, setReadingSnap] = useState<ReadingSnapshot>({ queue: [], sessions: [], revision: 0 });
  const [weeklyDigest, setWeeklyDigest] = useState<WeeklyDigestResult | null>(null);
  const [exportedId, setExportedId] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    text: string;
    notesUndoPatch?: NotesUndoPatch;
    readingUndoPatch?: ReadingUndoPatch;
  } | null>(null);

  useEffect(() => {
    const qTab = searchParams.get('tab');
    if (qTab) setActiveTab(parseLibraryTab(qTab));
  }, [searchParams]);

  useEffect(() => {
    updateAgentViewportContext({ route: `/library?tab=${activeTab}` });
  }, [activeTab]);

  useEffect(() => {
    return subscribeActiveWorkspaceChanges((wsId) => {
      setActiveWorkspaceIdState(wsId);
    });
  }, []);

  useEffect(() => {
    let alive = true;
    setWeeklyDigest(null);
    void defaultStudioRepository.loadProfile().then((snap) => {
      if (alive) setProfile(snap);
    });
    void defaultNotesRepository.loadNotes().then((snap) => {
      if (alive) setNotesSnap(snap);
    });
    void defaultReadingRepository.loadReading().then((snap) => {
      if (alive) setReadingSnap(snap);
    });
    const unsubProfile = subscribeStudioProfileChanges((snap, wsId) => {
      if (alive && (!wsId || wsId === activeWorkspaceId)) setProfile(snap);
    });
    const unsubNotes = subscribeNotesChanges((snap, wsId) => {
      if (alive && (!wsId || wsId === activeWorkspaceId)) setNotesSnap(snap);
    });
    const unsubReading = subscribeReadingChanges((snap, wsId) => {
      if (alive && (!wsId || wsId === activeWorkspaceId)) setReadingSnap(snap);
    });
    return () => {
      alive = false;
      unsubProfile();
      unsubNotes();
      unsubReading();
    };
  }, [activeWorkspaceId]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const bookmarks = useLiveQuery(
    () => db.bookmarks.orderBy('createdAt').reverse().toArray(),
    [],
    [],
  );
  const knowledgeTrees = useLiveQuery(
    () => db.knowledgeTrees.orderBy('updatedAt').reverse().toArray(),
    [],
    [],
  );

  const showToast = useCallback(
    (text: string, notesUndoPatch?: NotesUndoPatch, readingUndoPatch?: ReadingUndoPatch) => {
      setToast({ text, notesUndoPatch, readingUndoPatch });
    },
    [],
  );

  const handleTabChange = (tab: LibraryTab) => {
    setActiveTab(tab);
    setSearchParams({ tab }, { replace: true });
  };

  const handleExecuteNotes = useCallback(
    async (cmd: NotesCommand): Promise<{ ok: boolean; error?: string }> => {
      const res = await defaultNotesRepository.execute(cmd);
      if (!res.ok) {
        showToast(res.message);
        return { ok: false, error: res.message };
      }
      setNotesSnap(res.value.snapshot);
      showToast(res.value.undoPatch.summary, res.value.undoPatch);
      return { ok: true };
    },
    [showToast],
  );

  const handleExecuteReading = useCallback(
    async (cmd: ReadingCommand): Promise<{ ok: boolean; error?: string }> => {
      const res = await defaultReadingRepository.execute(cmd);
      if (!res.ok) {
        showToast(res.message);
        return { ok: false, error: res.message };
      }
      setReadingSnap(res.value.snapshot);
      showToast(res.value.undoPatch.summary, undefined, res.value.undoPatch);
      return { ok: true };
    },
    [showToast],
  );

  const handleUndo = useCallback(async () => {
    if (toast?.notesUndoPatch) {
      const res = await defaultNotesRepository.undo(toast.notesUndoPatch);
      if (res.ok) {
        setNotesSnap(res.value);
        setToast({ text: '已撤销笔记变更' });
      }
    } else if (toast?.readingUndoPatch) {
      const res = await defaultReadingRepository.undo(toast.readingUndoPatch);
      if (res.ok) {
        setReadingSnap(res.value);
        setToast({ text: '已撤销阅读队列变更' });
      }
    }
  }, [toast]);

  const readingAnalytics = useMemo(
    () =>
      computeReadingAnalytics({
        reading: readingSnap,
        topics: profile?.topics ?? [],
        todayDay: getLocalTodayIsoDate(),
      }),
    [readingSnap, profile?.topics],
  );

  const handleGenerateDigest = useCallback(() => {
    const res = buildWeeklyResearchDigest({
      reading: readingSnap,
      notes: notesSnap.notes,
      topics: profile?.topics ?? [],
      todayDay: getLocalTodayIsoDate(),
    });
    setWeeklyDigest(res);
    showToast(`已生成本周研究简报（${res.rangeLabel}）`);
  }, [readingSnap, notesSnap.notes, profile?.topics, showToast]);

  const handleCopyDigest = useCallback(
    (md: string) => {
      void copyTextToClipboard(md).then((ok) => {
        showToast(ok ? '已复制本周研究简报 Markdown' : '复制失败，请使用下载 .md');
      });
    },
    [showToast],
  );

  const handleDownloadDigest = useCallback(
    (digest: WeeklyDigestResult) => {
      downloadTextFile(`paperpulse-weekly-digest-${getLocalTodayIsoDate()}.md`, digest.markdown);
      showToast('已下载本周研究简报 .md');
    },
    [showToast],
  );

  const handleExportObsidianNotes = useCallback(
    (title: string, filteredNotes: StructuredNoteRecord[]) => {
      const topicLabelsById: Record<string, string> = {};
      for (const t of profile?.topics ?? []) {
        topicLabelsById[t.id] = t.label;
      }
      const md = exportNotesCollectionToObsidianMarkdown({
        title,
        notes: filteredNotes,
        topicLabelsById,
      });
      downloadTextFile(`paperpulse-notes-${getLocalTodayIsoDate()}.md`, md);
      showToast(`已导出 ${filteredNotes.length} 条 Obsidian 笔记合集`);
    },
    [profile, showToast],
  );

  const handleExportPaper = async (paperId: string, date: string) => {
    try {
      const [detail, noteRow] = await Promise.all([
        fetchPaperDetail(paperId, date),
        db.notes.get(paperId),
      ]);
      const md = buildExportMarkdown(detail.paper, noteRow?.content);
      downloadTextFile(`${paperId}-paperpulse.md`, md);
      setExportedId(paperId);
      setTimeout(() => setExportedId(null), 1800);
    } catch {
      const [bm, noteRow] = await Promise.all([
        db.bookmarks.get(paperId),
        db.notes.get(paperId),
      ]);
      if (bm) {
        const md = buildExportMarkdown(
          {
            id: bm.paperId,
            date: bm.date,
            title_zh: bm.title_zh,
            title_en: bm.title_en,
            authors: [],
            published_at: null,
            metrics: bm.metrics,
            links: bm.links,
            tags: bm.tags,
            one_liner_zh: bm.one_liner_zh,
            content_source: 'hf_md',
            content_path: `content/${bm.paperId}.md`,
          },
          noteRow?.content,
        );
        downloadTextFile(`${paperId}-paperpulse.md`, md);
        setExportedId(paperId);
        setTimeout(() => setExportedId(null), 1800);
      }
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] pb-12">
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto max-w-2xl px-3 pt-2.5 pb-2 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Link
              to="/"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{t('首页', 'Home')}</span>
            </Link>
            <div className="flex items-center gap-1.5 min-w-0">
              <h1 className="text-[15px] font-bold">{t('知识库', 'Library')}</h1>
              <span className="rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                {activeTab === 'bookmarks' || activeTab === 'trees'
                  ? t('全空间', 'All Spaces')
                  : activeWorkspaceId}
              </span>
            </div>
            <Link
              to="/settings"
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-xs text-[var(--text-secondary)]"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>{t('设置', 'Settings')}</span>
            </Link>
          </div>

          <div className="grid grid-cols-4 gap-1 rounded-xl bg-[var(--surface-muted)] p-1 text-xs font-medium">
            <button
              type="button"
              data-testid="library-tab-bookmarks"
              onClick={() => handleTabChange('bookmarks')}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 transition-colors ${
                activeTab === 'bookmarks'
                  ? 'bg-[var(--surface)] text-[var(--text)] shadow-xs font-semibold'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <Bookmark className="w-3.5 h-3.5 shrink-0" />
              <span>{t(`收藏 (${bookmarks.length})`, `Saved (${bookmarks.length})`)}</span>
            </button>
            <button
              type="button"
              data-testid="library-tab-notes"
              onClick={() => handleTabChange('notes')}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 transition-colors ${
                activeTab === 'notes'
                  ? 'bg-[var(--surface)] text-[var(--text)] shadow-xs font-semibold'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <StickyNote className="w-3.5 h-3.5 shrink-0" />
              <span>{t(`笔记 (${notesSnap.notes.length})`, `Notes (${notesSnap.notes.length})`)}</span>
            </button>
            <button
              type="button"
              data-testid="library-tab-history"
              onClick={() => handleTabChange('reading')}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 transition-colors ${
                activeTab === 'reading'
                  ? 'bg-[var(--surface)] text-[var(--text)] shadow-xs font-semibold'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>{t('轨迹', 'Reading')}</span>
            </button>
            <button
              type="button"
              data-testid="library-tab-trees"
              onClick={() => handleTabChange('trees')}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 transition-colors ${
                activeTab === 'trees'
                  ? 'bg-[var(--surface)] text-[var(--text)] shadow-xs font-semibold'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5 shrink-0" />
              <span>{t(`知识树 (${knowledgeTrees.length})`, `Trees (${knowledgeTrees.length})`)}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-3 pt-3">
        {activeTab === 'bookmarks' && (
          <div className="space-y-3">
            {bookmarks.length === 0 ? (
              <div className="mt-8 rounded-2xl border border-dashed border-[var(--border)] p-8 text-center text-sm text-[var(--text-muted)]">
                {t(
                  '暂无收藏论文，可在情报页右滑或点击书签图标收藏。',
                  'No saved papers yet. Swipe right on any feed card or tap bookmark inside the reader.',
                )}
              </div>
            ) : (
              bookmarks.map((bm) => (
                <article
                  key={bm.paperId}
                  data-testid="library-bookmark-item"
                  data-paper-id={bm.paperId}
                  className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      to={`/paper/${bm.paperId}?date=${bm.date}`}
                      className="text-sm font-semibold leading-snug text-[var(--text)] hover:text-[var(--accent)]"
                    >
                      {bm.title_zh}
                    </Link>
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)]">{bm.date}</span>
                  </div>
                  <p className="text-xs text-[var(--text-muted)] line-clamp-1">{bm.title_en}</p>
                  <p className="text-xs text-[var(--text-secondary)] line-clamp-2">{bm.one_liner_zh}</p>
                  <div className="flex items-center justify-between pt-1">
                    <div className="flex flex-wrap gap-1">
                      {bm.tags.slice(0, 3).map((tag) => (
                        <span
                          key={tag}
                          className="rounded-md bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleExportPaper(bm.paperId, bm.date)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]"
                      >
                        {exportedId === bm.paperId ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-500" />
                            <span>已导出</span>
                          </>
                        ) : (
                          <>
                            <Download className="w-3 h-3" />
                            <span>导出 MD</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void db.bookmarks.delete(bm.paperId)}
                        aria-label="移除收藏"
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-red-500/10 hover:text-red-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </article>
              ))
            )}
          </div>
        )}

        {activeTab === 'notes' && (
          <NotesPanel
            notes={notesSnap.notes}
            topics={profile?.topics ?? []}
            onExecute={handleExecuteNotes}
            onOpenPaper={(paperId) => navigate(`/paper/${encodeURIComponent(paperId)}`)}
            onExportObsidian={handleExportObsidianNotes}
            onAskAgentSynthesize={(hint) =>
              requestFloatingAgent({
                state: 'half',
                prompt: hint
                  ? `请汇总分析我关于「${hint}」的全部笔记与摘录`
                  : '请汇总分析我最近记录的全部笔记与摘录',
              })
            }
          />
        )}

        {activeTab === 'reading' && (
          <ReadingPanel
            queue={readingSnap.queue}
            analytics={readingAnalytics}
            topics={profile?.topics ?? []}
            digest={weeklyDigest}
            onExecute={handleExecuteReading}
            onOpenPaper={(paperId) => navigate(`/paper/${encodeURIComponent(paperId)}`)}
            onGenerateDigest={handleGenerateDigest}
            onCopyDigest={handleCopyDigest}
            onDownloadDigest={handleDownloadDigest}
            onAskAgentReview={() =>
              requestFloatingAgent({
                state: 'half',
                prompt: '请生成本周研究简报并结合我的笔记给出下周阅读建议',
              })
            }
          />
        )}

        {activeTab === 'trees' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-[var(--text-secondary)]">
                已反推并缓存的前置知识树，点击可继续下钻学习节点。
              </p>
              <Link
                to="/map"
                className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-semibold text-slate-950"
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>新建知识树</span>
              </Link>
            </div>

            {knowledgeTrees.length === 0 ? (
              <div className="mt-6 rounded-2xl border border-dashed border-[var(--border)] p-8 text-center text-sm text-[var(--text-muted)]">
                暂无前置知识树，可在任意论文页点「前置知识树」或点击右上角新建。
              </div>
            ) : (
              knowledgeTrees.map((tree) => {
                const total = Math.max(1, tree.nodes.length);
                const mastered = tree.masteredNodeIds.length;
                const pct = Math.round((mastered / total) * 100);
                return (
                  <Link
                    key={tree.id}
                    to={
                      tree.rootPaperId
                        ? `/map?paperId=${encodeURIComponent(tree.rootPaperId)}`
                        : `/map?topic=${encodeURIComponent(tree.topic)}`
                    }
                    className="block rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 hover:border-[var(--accent)]/50 transition-colors space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-semibold text-[var(--text)] line-clamp-2">
                        {tree.topic}
                      </span>
                      <span className="shrink-0 text-[11px] font-mono text-[var(--accent)]">
                        {mastered}/{tree.nodes.length} 已掌握
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[var(--surface-muted)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--accent)]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </Link>
                );
              })
            )}
          </div>
        )}
      </main>

      {toast && (
        <div
          data-testid="library-toast"
          className="fixed bottom-4 left-3 right-3 z-40 mx-auto max-w-md flex items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/50 bg-[var(--surface-elevated)] px-3.5 py-2.5 text-xs shadow-lg"
        >
          <span className="text-[var(--text)] truncate">{toast.text}</span>
          {(toast.notesUndoPatch || toast.readingUndoPatch) && (
            <button
              type="button"
              onClick={() => void handleUndo()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 font-semibold text-white shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              <span>撤销</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
