import { useState } from 'react';
import {
  ArrowUpRight,
  Ban,
  Flame,
  Globe,
  Pin,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  InterestTopicRecord,
  MuteBehavior,
  StudioCommand,
  TopicColor,
} from '../../studio/contracts';
import { extractPositiveTerms } from '../../studio/keywordQueryEngine';

interface TopicsPanelProps {
  topics: InterestTopicRecord[];
  topicMatchCounts: Record<string, number>;
  onExecute: (cmd: StudioCommand) => Promise<{ ok: boolean; error?: string }>;
  onOpenTopicLens: (topicId: string) => void;
}

const COLOR_RING: Record<TopicColor, string> = {
  cyan: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
  emerald: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  amber: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  violet: 'border-violet-500/40 bg-violet-500/10 text-violet-300',
  rose: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
  slate: 'border-slate-500/40 bg-slate-500/10 text-slate-300',
};

const COLOR_OPTIONS: TopicColor[] = ['cyan', 'emerald', 'amber', 'violet', 'rose', 'slate'];
const QUICK_JOURNAL_PICKS = ['NEJM', 'The Lancet', 'Nature', 'Science', 'Cell', 'JAMA', 'Nature Medicine', 'BMJ'];

export function TopicsPanel({
  topics,
  topicMatchCounts,
  onExecute,
  onOpenTopicLens,
}: TopicsPanelProps) {
  const [showAdd, setShowAdd] = useState(false);
  const [polarity, setPolarity] = useState<'boost' | 'mute'>('boost');
  const [label, setLabel] = useState('');
  const [keywordsText, setKeywordsText] = useState('');
  const [authorsText, setAuthorsText] = useState('');
  const [journalsText, setJournalsText] = useState('');
  const [liveFetch, setLiveFetch] = useState(true);
  const [weight, setWeight] = useState(3.2);
  const [muteBehavior, setMuteBehavior] = useState<MuteBehavior>('hide');
  const [color, setColor] = useState<TopicColor>('cyan');
  const [formError, setFormError] = useState<string | null>(null);

  const boostTopics = topics.filter((t) => t.polarity === 'boost');
  const muteTopics = topics.filter((t) => t.polarity === 'mute');

  const appendJournalPick = (journal: string) => {
    const existing = journalsText
      .split(/[,，;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (existing.some((j) => j.toLowerCase() === journal.toLowerCase())) return;
    setJournalsText(existing.length > 0 ? `${existing.join(', ')}, ${journal}` : journal);
  };

  const handleSaveTopic = async () => {
    setFormError(null);
    const rawQuery = keywordsText.trim();
    const authors = authorsText
      .split(/[,，;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const journals = journalsText
      .split(/[,，;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const cleanLabel =
      label.trim() ||
      rawQuery ||
      (authors.length > 0 ? `作者:${authors[0]}` : journals.length > 0 ? `期刊:${journals[0]}` : '');

    const hasBooleanSyntax =
      /\b(?:AND|OR|NOT)\b/.test(rawQuery) ||
      rawQuery.includes('"') ||
      /(?:^|\s)(?:au|author|journal|venue|ti|title):/i.test(rawQuery) ||
      /(?:^|\s)-[a-zA-Z0-9\u4e00-\u9fff]/.test(rawQuery);

    const kws = hasBooleanSyntax
      ? extractPositiveTerms(rawQuery)
      : rawQuery
          .split(/[,，\n]+/)
          .map((s) => s.trim())
          .filter(Boolean);

    const effectiveKws =
      kws.length > 0
        ? kws
        : cleanLabel && authors.length === 0 && journals.length === 0
          ? [cleanLabel]
          : [];

    if (!cleanLabel || (effectiveKws.length === 0 && !rawQuery && authors.length === 0 && journals.length === 0)) {
      setFormError('请填写订阅名称、关键词/布尔式、作者或期刊中的至少一项');
      return;
    }

    const res = await onExecute({
      type: 'upsert_topic',
      input: {
        label: cleanLabel,
        keywords: effectiveKws,
        query: rawQuery || undefined,
        authors: authors.length > 0 ? authors : undefined,
        journals: journals.length > 0 ? journals : undefined,
        liveFetch: polarity === 'boost' ? liveFetch : false,
        polarity,
        weight: polarity === 'boost' ? weight : 0,
        muteBehavior,
        color,
        pinned: polarity === 'boost' && weight >= 3.5,
      },
    });
    if (!res.ok) {
      setFormError(res.error ?? '保存失败');
      return;
    }
    setLabel('');
    setKeywordsText('');
    setAuthorsText('');
    setJournalsText('');
    setLiveFetch(true);
    setShowAdd(false);
  };

  return (
    <section data-testid="studio-topics-panel" className="space-y-3">
      {/* Header Summary */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-[var(--text)]">
            {boostTopics.length} 个关键词订阅 · {muteTopics.length} 条屏蔽规则
          </p>
          <p className="text-[11px] text-[var(--text-muted)]">
            文献鸟模式：支持布尔逻辑（AND/OR/NOT）、作者追踪、指定期刊与全网实时拉取
          </p>
        </div>
        <button
          type="button"
          data-testid="studio-add-topic-btn"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-semibold text-white"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新增订阅 / 屏蔽词</span>
        </button>
      </div>

      {/* Add Topic / Mute Form */}
      {showAdd && (
        <div
          data-testid="studio-add-topic-form"
          className="rounded-2xl border border-[var(--accent)]/50 bg-[var(--surface-elevated)] p-3.5 space-y-2.5"
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="studio-polarity-boost"
              onClick={() => setPolarity('boost')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold border ${
                polarity === 'boost'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'
              }`}
            >
              <Flame className="w-3.5 h-3.5" />
              <span>关键词订阅（正向追踪）</span>
            </button>
            <button
              type="button"
              data-testid="studio-polarity-mute"
              onClick={() => setPolarity('mute')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold border ${
                polarity === 'mute'
                  ? 'border-rose-500/60 bg-rose-500/15 text-rose-300'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'
              }`}
            >
              <Ban className="w-3.5 h-3.5" />
              <span>负向屏蔽 / 降噪</span>
            </button>
          </div>

          <input
            type="text"
            data-testid="studio-topic-label-input"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={polarity === 'boost' ? '订阅名称（如 GLP-1 临床 / RLVR 推理，留空自动生成）' : '屏蔽规则名（如 营销套壳）'}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)]"
          />

          <input
            type="text"
            data-testid="studio-topic-keywords-input"
            value={keywordsText}
            onChange={(e) => setKeywordsText(e.target.value)}
            placeholder={
              polarity === 'boost'
                ? '关键词或布尔式（如：CAR-T AND NOT mouse / "context engineering" OR agent）'
                : '屏蔽词或布尔式（逗号分隔）'
            }
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-mono text-[var(--text)] placeholder:text-[var(--text-muted)]"
          />

          {polarity === 'boost' && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  data-testid="studio-topic-authors-input"
                  value={authorsText}
                  onChange={(e) => setAuthorsText(e.target.value)}
                  placeholder="可选：追踪作者/机构（逗号分隔，如 Zhang Wei）"
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)]"
                />
                <input
                  type="text"
                  data-testid="studio-topic-journals-input"
                  value={journalsText}
                  onChange={(e) => setJournalsText(e.target.value)}
                  placeholder="可选：指定期刊/会议（如 NEJM, Nature）"
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)]"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[10.5px] text-[var(--text-muted)]">快捷期刊：</span>
                {QUICK_JOURNAL_PICKS.map((j) => (
                  <button
                    key={j}
                    type="button"
                    onClick={() => appendJournalPick(j)}
                    className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                  >
                    +{j}
                  </button>
                ))}
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  data-testid="studio-topic-livefetch-checkbox"
                  checked={liveFetch}
                  onChange={(e) => setLiveFetch(e.target.checked)}
                  className="accent-[var(--accent)] rounded"
                />
                <Globe className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>刷新时自动全网拉取新文献（Europe PMC / OpenAlex / arXiv）</span>
              </label>
            </div>
          )}

          {polarity === 'boost' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-[var(--text-secondary)]">
                  兴趣权重：×{weight.toFixed(1)} {weight > 2.5 ? '（高优焦点提权）' : ''}
                </span>
                <input
                  type="range"
                  min={0.5}
                  max={5}
                  step={0.1}
                  value={weight}
                  onChange={(e) => setWeight(Number(e.target.value))}
                  className="w-36 accent-[var(--accent)]"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[var(--text-muted)]">胶囊色：</span>
                {COLOR_OPTIONS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`rounded-md border px-2 py-0.5 text-[10px] font-mono ${COLOR_RING[c]} ${
                      color === c ? 'ring-1 ring-white/80' : 'opacity-60'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-[var(--text-muted)]">处理方式：</span>
              <button
                type="button"
                onClick={() => setMuteBehavior('hide')}
                className={`rounded-lg px-2.5 py-1 border ${
                  muteBehavior === 'hide'
                    ? 'border-rose-500/60 bg-rose-500/15 text-rose-300 font-semibold'
                    : 'border-[var(--border)] text-[var(--text-muted)]'
                }`}
              >
                默认隐藏（可展开）
              </button>
              <button
                type="button"
                onClick={() => setMuteBehavior('demote')}
                className={`rounded-lg px-2.5 py-1 border ${
                  muteBehavior === 'demote'
                    ? 'border-amber-500/60 bg-amber-500/15 text-amber-300 font-semibold'
                    : 'border-[var(--border)] text-[var(--text-muted)]'
                }`}
              >
                降权沉底（×0.5）
              </button>
            </div>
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
              data-testid="studio-topic-save-btn"
              onClick={() => void handleSaveTopic()}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-white"
            >
              保存订阅
            </button>
          </div>
        </div>
      )}

      {/* Boost Topics List */}
      <div className="space-y-2">
        <h2 className="text-[11px] font-mono font-bold uppercase tracking-wider text-[var(--text-muted)] px-1">
          我的关键词订阅（Boost）
        </h2>
        {boostTopics.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border)] p-4 text-center text-xs text-[var(--text-muted)]">
            暂无关键词订阅。点击上方「新增订阅」，输入任意研究词、布尔表达式、作者或期刊即可持续追踪。
          </div>
        ) : (
          boostTopics.map((topic) => {
            const hitCount = topicMatchCounts[topic.id] ?? 0;
            return (
              <article
                key={topic.id}
                data-testid={`studio-topic-card-${topic.id}`}
                className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${COLOR_RING[topic.color]}`}>
                        {topic.label}
                      </span>
                      {topic.pinned && <Pin className="w-3 h-3 text-amber-400" />}
                      {topic.liveFetch !== false && (
                        <span className="inline-flex items-center gap-0.5 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[9.5px] font-mono text-emerald-300">
                          <Globe className="w-2.5 h-2.5" />
                          实时拉取
                        </span>
                      )}
                      <span className="text-[11px] font-mono text-[var(--text-muted)]">
                        命中 {hitCount} 条
                      </span>
                    </div>
                    {topic.query ? (
                      <p className="text-[11px] font-mono text-[var(--text-secondary)] break-words">
                        检索式：{topic.query}
                      </p>
                    ) : topic.keywords.length > 0 ? (
                      <p className="text-[11px] text-[var(--text-muted)] break-words">
                        关键词：{topic.keywords.join(' · ')}
                      </p>
                    ) : null}
                    {topic.authors && topic.authors.length > 0 && (
                      <p className="text-[10.5px] text-cyan-300/90 break-words">
                        作者/机构：{topic.authors.join(' · ')}
                      </p>
                    )}
                    {topic.journals && topic.journals.length > 0 && (
                      <p className="text-[10.5px] text-amber-300/90 break-words">
                        指定期刊：{topic.journals.join(' · ')}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      data-testid={`studio-topic-lens-${topic.id}`}
                      onClick={() => onOpenTopicLens(topic.id)}
                      className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--accent-text)]"
                    >
                      <span>专题</span>
                      <ArrowUpRight className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`删除主题 ${topic.label}`}
                      onClick={() => void onExecute({ type: 'remove_topic', id: topic.id })}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1 text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border)]/60 text-[11px]">
                  <span className="font-mono text-[var(--text-secondary)]">
                    权重 ×{topic.weight.toFixed(1)} {topic.weight > 2.5 ? '· 焦点提权' : ''}
                  </span>
                  <input
                    type="range"
                    min={0.5}
                    max={5}
                    step={0.1}
                    value={topic.weight}
                    onChange={(e) =>
                      void onExecute({
                        type: 'upsert_topic',
                        input: {
                          id: topic.id,
                          label: topic.label,
                          keywords: topic.keywords,
                          query: topic.query,
                          authors: topic.authors,
                          journals: topic.journals,
                          liveFetch: topic.liveFetch,
                          lastFetchedAt: topic.lastFetchedAt,
                          lastSeenAt: topic.lastSeenAt,
                          lastFetchedIds: topic.lastFetchedIds,
                          polarity: 'boost',
                          weight: Number(e.target.value),
                          color: topic.color,
                          pinned: topic.pinned,
                        },
                      })
                    }
                    className="w-36 accent-[var(--accent)]"
                  />
                </div>
              </article>
            );
          })
        )}
      </div>

      {/* Mute Topics List */}
      <div className="space-y-2 pt-1">
        <h2 className="text-[11px] font-mono font-bold uppercase tracking-wider text-[var(--text-muted)] px-1">
          屏蔽与降噪（Mute）
        </h2>
        {muteTopics.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border)] p-4 text-center text-xs text-[var(--text-muted)]">
            暂无屏蔽词。你可以点上方「新增」或直接对悬浮窗 Agent 说“屏蔽含 wrapper 的条目”。
          </div>
        ) : (
          muteTopics.map((mute) => (
            <article
              key={mute.id}
              data-testid={`studio-mute-card-${mute.id}`}
              className="rounded-2xl border border-rose-500/30 bg-rose-500/5 p-3 flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs font-bold text-rose-300">{mute.label}</span>
                  <button
                    type="button"
                    onClick={() =>
                      void onExecute({
                        type: 'upsert_topic',
                        input: {
                          id: mute.id,
                          label: mute.label,
                          keywords: mute.keywords,
                          query: mute.query,
                          polarity: 'mute',
                          weight: 0,
                          muteBehavior: mute.muteBehavior === 'hide' ? 'demote' : 'hide',
                          color: mute.color,
                        },
                      })
                    }
                    className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300"
                  >
                    {mute.muteBehavior === 'hide' ? '默认隐藏（点切沉底）' : '降权沉底 ×0.5（点切隐藏）'}
                  </button>
                </div>
                <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                  屏蔽词：{mute.query || mute.keywords.join(' · ')}
                </p>
              </div>

              <button
                type="button"
                aria-label={`删除屏蔽词 ${mute.label}`}
                onClick={() => void onExecute({ type: 'remove_topic', id: mute.id })}
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-400 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
