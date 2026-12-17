import { useState } from 'react';
import {
  ArrowUpRight,
  Ban,
  Flame,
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
  const [weight, setWeight] = useState(3.2);
  const [muteBehavior, setMuteBehavior] = useState<MuteBehavior>('hide');
  const [color, setColor] = useState<TopicColor>('cyan');
  const [formError, setFormError] = useState<string | null>(null);

  const boostTopics = topics.filter((t) => t.polarity === 'boost');
  const muteTopics = topics.filter((t) => t.polarity === 'mute');

  const handleSaveTopic = async () => {
    setFormError(null);
    const cleanLabel = label.trim();
    const kws = keywordsText
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const effectiveKws = kws.length > 0 ? kws : cleanLabel ? [cleanLabel] : [];
    if (!cleanLabel || effectiveKws.length === 0) {
      setFormError('请填写主题名称或关键词');
      return;
    }

    const res = await onExecute({
      type: 'upsert_topic',
      input: {
        label: cleanLabel,
        keywords: effectiveKws,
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
    setShowAdd(false);
  };

  return (
    <section data-testid="studio-topics-panel" className="space-y-3">
      {/* Header Summary */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-[var(--text)]">
            {boostTopics.length} 个关注主题 · {muteTopics.length} 条屏蔽规则
          </p>
          <p className="text-[11px] text-[var(--text-muted)]">
            采用 Hill 抗饱和曲线 + 焦点提权（&gt;2.5×），实时重排全量情报并支持专题直达
          </p>
        </div>
        <button
          type="button"
          data-testid="studio-add-topic-btn"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-semibold text-white"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新增主题 / 屏蔽词</span>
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
              <span>正向关注加权</span>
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
            placeholder={polarity === 'boost' ? '主题名（如 World Model / RLVR）' : '屏蔽规则名（如 营销套壳）'}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)]"
          />

          <input
            type="text"
            data-testid="studio-topic-keywords-input"
            value={keywordsText}
            onChange={(e) => setKeywordsText(e.target.value)}
            placeholder="匹配关键词（逗号分隔，留空则默认使用主题名）"
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)]"
          />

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
              保存规则
            </button>
          </div>
        </div>
      )}

      {/* Boost Topics List */}
      <div className="space-y-2">
        <h2 className="text-[11px] font-mono font-bold uppercase tracking-wider text-[var(--text-muted)] px-1">
          关注主题（Boost）
        </h2>
        {boostTopics.map((topic) => {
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
                    <span className="text-[11px] font-mono text-[var(--text-muted)]">
                      命中 {hitCount} 条
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] break-words">
                    关键词：{topic.keywords.join(' · ')}
                  </p>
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
        })}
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
                  屏蔽词：{mute.keywords.join(' · ')}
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
