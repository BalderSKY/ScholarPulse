import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Download,
  Pin,
  Plus,
  Quote,
  Search,
  Sparkles,
  StickyNote,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  InterestTopicRecord,
  NotesCommand,
  StructuredNoteKind,
  StructuredNoteRecord,
} from '../../studio/contracts';
import { queryStructuredNotes } from '../../studio/notesQuery';

interface NotesPanelProps {
  notes: StructuredNoteRecord[];
  topics: InterestTopicRecord[];
  onExecute: (cmd: NotesCommand) => Promise<{ ok: boolean; error?: string }>;
  onOpenPaper: (paperId: string) => void;
  onExportObsidian: (title: string, filteredNotes: StructuredNoteRecord[]) => void;
  onAskAgentSynthesize: (queryHint: string) => void;
}

const KIND_META: Record<StructuredNoteKind, { label: string; badge: string }> = {
  highlight: { label: '段落摘录', badge: 'border-amber-500/40 bg-amber-500/10 text-amber-300' },
  paper_note: { label: '论文笔记', badge: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300' },
  topic_note: { label: '主题笔记', badge: 'border-violet-500/40 bg-violet-500/10 text-violet-300' },
};

export function NotesPanel({
  notes,
  topics,
  onExecute,
  onOpenPaper,
  onExportObsidian,
  onAskAgentSynthesize,
}: NotesPanelProps) {
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | StructuredNoteKind>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [topicFilter, setTopicFilter] = useState<string>('');

  const [showAdd, setShowAdd] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [newTopicId, setNewTopicId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const boostTopics = useMemo(
    () => topics.filter((t) => t.polarity === 'boost' && t.deletedAt === null),
    [topics],
  );
  const topicLabelMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const t of boostTopics) m[t.id] = t.label;
    return m;
  }, [boostTopics]);

  const searchResult = useMemo(
    () =>
      queryStructuredNotes(notes, {
        query,
        kind: kindFilter,
        tag: tagFilter,
        topicId: topicFilter || null,
      }),
    [notes, query, kindFilter, tagFilter, topicFilter],
  );

  const handleSaveTopicNote = async () => {
    setFormError(null);
    if (!newBody.trim()) {
      setFormError('请输入笔记内容（支持 #标签 和 [[论文ID]] 双向引用）');
      return;
    }
    const res = await onExecute({
      type: 'upsert_note',
      input: {
        kind: 'topic_note',
        title: newTitle.trim() || undefined,
        bodyMarkdown: newBody.trim(),
        topicIds: newTopicId ? [newTopicId] : [],
      },
    });
    if (!res.ok) {
      setFormError(res.error ?? '保存失败');
      return;
    }
    setNewTitle('');
    setNewBody('');
    setNewTopicId('');
    setShowAdd(false);
  };

  return (
    <section data-testid="studio-notes-panel" className="space-y-3">
      {/* Top Control & Search Card */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-[var(--text)]">
              共 {notes.length} 条结构化笔记 · 当前命中 {searchResult.items.length} 条
            </p>
            <p className="text-[11px] text-[var(--text-muted)]">
              支持 #标签 自动解析、[[论文ID]] 双向直达与 Obsidian 合集导出
            </p>
          </div>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none" />
          <input
            type="search"
            data-testid="studio-notes-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="全文检索笔记、摘录、#标签 或 [[论文ID]]..."
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)]/60 pl-8 pr-8 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
          />
          {query && (
            <button
              type="button"
              aria-label="清空笔记搜索"
              onClick={() => setQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Kind Filter + Topic Selector */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 flex-wrap">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'highlight', label: '摘录' },
                { id: 'paper_note', label: '论文' },
                { id: 'topic_note', label: '主题' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`studio-notes-kind-${opt.id}`}
                onClick={() => setKindFilter(opt.id)}
                className={`rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors ${
                  kindFilter === opt.id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-muted)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {boostTopics.length > 0 && (
            <select
              aria-label="按主题筛选笔记"
              value={topicFilter}
              onChange={(e) => setTopicFilter(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] text-[var(--text-secondary)] max-w-[140px]"
            >
              <option value="">全部研究主题</option>
              {boostTopics.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* #Tag Filter Strip */}
        {searchResult.allTags.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            <Tag className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
            {searchResult.allTags.slice(0, 14).map((t) => {
              const active = tagFilter === t.tag;
              return (
                <button
                  key={t.tag}
                  type="button"
                  data-testid={`studio-notes-tag-${t.tag}`}
                  onClick={() => setTagFilter(active ? null : t.tag)}
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-mono transition-colors ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-bold'
                      : 'border-[var(--border)] bg-[var(--surface-muted)]/50 text-[var(--text-muted)]'
                  }`}
                >
                  #{t.tag} ({t.count})
                </button>
              );
            })}
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            type="button"
            data-testid="studio-add-note-btn"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-semibold text-[#05101a]"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建主题笔记</span>
          </button>

          <button
            type="button"
            data-testid="studio-export-notes-btn"
            onClick={() =>
              onExportObsidian(
                topicFilter ? `${topicLabelMap[topicFilter] ?? '专题'}笔记合集` : 'HF PaperPulse 笔记合集',
                searchResult.items,
              )
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)]"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出 Obsidian .md</span>
          </button>

          <button
            type="button"
            onClick={() => onAskAgentSynthesize(topicFilter ? (topicLabelMap[topicFilter] ?? query) : query)}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-text)]"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Agent 汇总</span>
          </button>
        </div>
      </div>

      {/* Create Standalone Topic Note Form */}
      {showAdd && (
        <div
          data-testid="studio-add-note-form"
          className="rounded-2xl border border-[var(--accent)]/50 bg-[var(--surface-elevated)] p-3.5 space-y-2.5"
        >
          <input
            type="text"
            data-testid="studio-note-title-input"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="笔记标题（如 Context Compression 方案对比）"
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)]"
          />

          <textarea
            data-testid="studio-note-body-input"
            rows={4}
            value={newBody}
            onChange={(e) => setNewBody(e.target.value)}
            placeholder="写下你的跨论文洞察，支持 #标签 与 [[2512.01234]] 双向引用..."
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)]"
          />

          {boostTopics.length > 0 && (
            <select
              aria-label="关联研究主题"
              value={newTopicId}
              onChange={(e) => setNewTopicId(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-secondary)]"
            >
              <option value="">不绑定特定主题（可选）</option>
              {boostTopics.map((t) => (
                <option key={t.id} value={t.id}>
                  关联主题：{t.label}
                </option>
              ))}
            </select>
          )}

          {formError && <p className="text-[11px] text-rose-400">{formError}</p>}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-[var(--text-muted)]"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="studio-note-save-btn"
              onClick={() => void handleSaveTopicNote()}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[#05101a]"
            >
              保存笔记
            </button>
          </div>
        </div>
      )}

      {/* Notes Cards */}
      {searchResult.items.length === 0 ? (
        <div
          data-testid="studio-notes-empty"
          className="rounded-2xl border border-dashed border-[var(--border)] p-6 text-center space-y-1.5"
        >
          <StickyNote className="w-5 h-5 mx-auto text-[var(--text-muted)]" />
          <p className="text-xs font-semibold text-[var(--text)]">暂无匹配笔记</p>
          <p className="text-[11px] text-[var(--text-muted)]">
            在阅读页轻点任意段落右上角「摘录」，或点上方「新建主题笔记」开始沉淀
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {searchResult.items.map((note) => {
            const meta = KIND_META[note.kind];
            const linkTargets = Array.from(
              new Set([
                ...(note.paperId ? [note.paperId] : []),
                ...note.linkedPaperIds,
              ]),
            );
            return (
              <article
                key={note.id}
                data-testid="studio-note-card"
                className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${meta.badge}`}>
                        {meta.label}
                      </span>
                      {note.pinned && <Pin className="w-3 h-3 text-amber-400" />}
                      <span className="text-[10.5px] font-mono text-[var(--text-muted)]">
                        {new Date(note.updatedAt).toLocaleDateString('zh-CN')}
                      </span>
                    </div>
                    <h3 className="text-xs font-bold text-[var(--text)] break-words">{note.title}</h3>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      aria-label={note.pinned ? '取消置顶' : '置顶笔记'}
                      onClick={() => void onExecute({ type: 'toggle_pin', id: note.id, pinned: !note.pinned })}
                      className={`rounded-lg border p-1 ${
                        note.pinned
                          ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                          : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]'
                      }`}
                    >
                      <Pin className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`删除笔记 ${note.title}`}
                      onClick={() => void onExecute({ type: 'remove_note', id: note.id })}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1 text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {note.quote && (
                  <blockquote className="rounded-r-xl border-l-2 border-amber-400/70 bg-[var(--surface-muted)]/60 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--reader-orig-text)] space-y-1">
                    <div className="flex items-start gap-1">
                      <Quote className="w-3 h-3 shrink-0 mt-0.5 text-amber-400" />
                      <span className="break-words">{note.quote}</span>
                    </div>
                    {note.quoteZh && (
                      <p className="text-[11.5px] text-[var(--text)] pl-4">{note.quoteZh}</p>
                    )}
                  </blockquote>
                )}

                {note.bodyMarkdown && (
                  <p className="text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">
                    {note.bodyMarkdown}
                  </p>
                )}

                {(note.tags.length > 0 || linkTargets.length > 0 || note.topicIds.length > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[var(--border)]/60">
                    {linkTargets.map((pid) => (
                      <button
                        key={pid}
                        type="button"
                        data-testid={`studio-note-wikilink-${pid}`}
                        onClick={() => onOpenPaper(pid)}
                        className="inline-flex items-center gap-0.5 rounded-md border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--accent-text)]"
                      >
                        <span>[[{pid}]]</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                    ))}
                    {note.topicIds.map((tid) => (
                      <span
                        key={tid}
                        className="rounded-md bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]"
                      >
                        ★ {topicLabelMap[tid] ?? tid}
                      </span>
                    ))}
                    {note.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setTagFilter(tag)}
                        className="rounded-md bg-[var(--surface-muted)]/80 px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)] hover:text-[var(--accent-text)]"
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
