import { useMemo, useState } from 'react';
import {
  Archive,
  BookOpen,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Flame,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  DailyHeatmapCell,
  InterestTopicRecord,
  ReadingAnalyticsSummary,
  ReadingCommand,
  ReadingQueueRecord,
  ReadingQueueStatus,
  WeeklyDigestResult,
} from '../../studio/contracts';

interface ReadingPanelProps {
  queue: ReadingQueueRecord[];
  analytics: ReadingAnalyticsSummary;
  topics: InterestTopicRecord[];
  digest: WeeklyDigestResult | null;
  onExecute: (cmd: ReadingCommand) => Promise<{ ok: boolean; error?: string }>;
  onOpenPaper: (paperId: string) => void;
  onGenerateDigest: () => void;
  onCopyDigest: (markdown: string) => void;
  onDownloadDigest: (digest: WeeklyDigestResult) => void;
  onAskAgentReview: () => void;
}

const QUEUE_TABS: Array<{ id: ReadingQueueStatus; label: string }> = [
  { id: 'later', label: '稍后读' },
  { id: 'reading', label: '精读中' },
  { id: 'done', label: '已完读' },
  { id: 'archived', label: '已归档' },
];

const INTENSITY_CLASSES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'bg-[var(--surface-muted)] border-[var(--border)]',
  1: 'bg-cyan-500/25 border-cyan-500/40',
  2: 'bg-cyan-500/50 border-cyan-400/60',
  3: 'bg-emerald-500/70 border-emerald-400/80',
  4: 'bg-emerald-400 border-emerald-300',
};

function formatDurationShort(sec: number): string {
  if (sec <= 0) return '0 分钟';
  if (sec < 60) return `${sec} 秒`;
  const mins = Math.round(sec / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs} 小时`;
}

export function ReadingPanel({
  queue,
  analytics,
  digest,
  onExecute,
  onOpenPaper,
  onGenerateDigest,
  onCopyDigest,
  onDownloadDigest,
  onAskAgentReview,
}: ReadingPanelProps) {
  const [statusFilter, setStatusFilter] = useState<ReadingQueueStatus>('later');
  const [selectedCell, setSelectedCell] = useState<DailyHeatmapCell | null>(null);
  const [copied, setCopied] = useState(false);

  const countsByStatus = useMemo(() => {
    const counts: Record<ReadingQueueStatus, number> = {
      inbox: 0,
      later: 0,
      reading: 0,
      done: 0,
      archived: 0,
    };
    for (const item of queue) {
      counts[item.status] = (counts[item.status] ?? 0) + 1;
    }
    return counts;
  }, [queue]);

  const visibleItems = useMemo(
    () =>
      queue
        .filter((item) => item.status === statusFilter)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [queue, statusFilter],
  );

  const weeklyMinutes = Math.round(analytics.weeklyReadingSec / 60);

  const handleCopy = () => {
    if (!digest) return;
    onCopyDigest(digest.markdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div data-testid="reading-panel" className="space-y-3 pb-4">
      {/* 4 KPI Telemetry Cards */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
          <div className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-muted)]">
            <Clock className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>本周精读</span>
          </div>
          <div className="mt-1 text-lg font-bold font-mono tabular-nums text-[var(--text)]">
            {weeklyMinutes}
            <span className="ml-1 text-[11px] font-normal text-[var(--text-muted)]">分钟</span>
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
          <div className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-muted)]">
            <Flame className="w-3.5 h-3.5 text-amber-400" />
            <span>连续学习</span>
          </div>
          <div className="mt-1 text-lg font-bold font-mono tabular-nums text-[var(--text)]">
            {analytics.streakDays}
            <span className="ml-1 text-[11px] font-normal text-[var(--text-muted)]">天</span>
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
          <div className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-muted)]">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
            <span>累计完读</span>
          </div>
          <div className="mt-1 text-lg font-bold font-mono tabular-nums text-[var(--text)]">
            {analytics.completedTotal}
            <span className="ml-1 text-[11px] font-normal text-[var(--text-muted)]">
              篇（本周 {analytics.completedThisWeek}）
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
          <div className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-muted)]">
            <BookOpen className="w-3.5 h-3.5 text-purple-400" />
            <span>稍后读待清</span>
          </div>
          <div className="mt-1 text-lg font-bold font-mono tabular-nums text-[var(--text)]">
            {analytics.laterQueueCount}
            <span className="ml-1 text-[11px] font-normal text-[var(--text-muted)]">篇</span>
          </div>
        </div>
      </div>

      {/* 30-Day Activity Heatmap */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-bold text-[var(--text)]">近 30 天阅读热力图</h2>
            <p className="text-[11px] text-[var(--text-muted)]">
              仅统计前台聚焦阅读时长（单次封顶 30 分钟，过滤 &lt;3 秒误触）
            </p>
          </div>
          <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)] shrink-0">
            <span>少</span>
            {([0, 1, 2, 3, 4] as const).map((lvl) => (
              <span
                key={lvl}
                className={`h-2.5 w-2.5 rounded-[3px] border ${INTENSITY_CLASSES[lvl]}`}
              />
            ))}
            <span>多</span>
          </div>
        </div>

        <div
          data-testid="reading-heatmap-grid"
          className="grid grid-cols-10 gap-1.5"
        >
          {analytics.heatmap30d.map((cell) => {
            const active = selectedCell?.day === cell.day;
            return (
              <button
                key={cell.day}
                type="button"
                data-testid="reading-heatmap-cell"
                data-day={cell.day}
                data-intensity={cell.intensity}
                onClick={() => setSelectedCell(cell)}
                title={`${cell.day} · ${formatDurationShort(cell.durationSec)} · 完读 ${cell.completedCount} 篇`}
                className={`h-6 rounded-md border transition-transform active:scale-95 ${
                  INTENSITY_CLASSES[cell.intensity]
                } ${active ? 'ring-2 ring-[var(--accent)]' : ''}`}
              >
                <span className="sr-only">{cell.day}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)] font-mono">
          {selectedCell ? (
            <span>
              {selectedCell.day} · {formatDurationShort(selectedCell.durationSec)} ·{' '}
              {selectedCell.sessionsCount} 次会话 · 完读 {selectedCell.completedCount} 篇
            </span>
          ) : (
            <span>
              {analytics.heatmap30d[0]?.day} → {analytics.heatmap30d[analytics.heatmap30d.length - 1]?.day}
            </span>
          )}
          <span className="text-[var(--text-muted)]">
            累计 {formatDurationShort(analytics.totalReadingSec)}
          </span>
        </div>
      </section>

      {/* Topic Time-Share Breakdown */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-bold text-[var(--text)]">关注主题精力分布</h2>
          <span className="text-[10.5px] text-[var(--text-muted)]">按阅读主题画像自动归因</span>
        </div>
        {analytics.topicBreakdown.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">
            在阅读页停留精读或标记完读论文后，这里会自动统计你在各关注主题上的时间占比。
          </p>
        ) : (
          <div className="space-y-2">
            {analytics.topicBreakdown.slice(0, 6).map((row) => (
              <div key={row.topicId} className="space-y-1">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="font-medium text-[var(--text)] truncate">{row.label}</span>
                  <span className="font-mono text-[11px] text-[var(--text-secondary)] shrink-0 tabular-nums">
                    {row.percent}% · {row.paperCount} 篇
                    {row.durationSec > 0 ? ` · ${formatDurationShort(row.durationSec)}` : ''}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[var(--surface-muted)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[var(--accent)] to-emerald-400"
                    style={{ width: `${Math.max(4, Math.min(100, row.percent))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Reading Queue State Machine */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-bold text-[var(--text)]">阅读队列管理</h2>
          <span className="text-[11px] font-mono text-[var(--text-muted)]">共 {queue.length} 条</span>
        </div>

        <div className="grid grid-cols-4 gap-1 rounded-xl bg-[var(--surface-muted)] p-1">
          {QUEUE_TABS.map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`reading-filter-${tab.id}`}
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--accent-text)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                {tab.label} ({countsByStatus[tab.id]})
              </button>
            );
          })}
        </div>

        {visibleItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border)] p-5 text-center text-xs text-[var(--text-muted)]">
            {statusFilter === 'later'
              ? '稍后读队列为空。在情报流卡片右上角点时钟图标即可一键加入稍后读。'
              : statusFilter === 'reading'
                ? '暂无进行中的精读论文。打开任意论文阅读将自动进入精读中。'
                : statusFilter === 'done'
                  ? '暂无已完读论文。读到 85% 或点击「完读」按钮即可计入里程碑。'
                  : '归档列表为空。'}
          </div>
        ) : (
          <div className="space-y-2">
            {visibleItems.map((item) => (
              <div
                key={item.paperId}
                data-testid="reading-queue-item"
                data-paper-id={item.paperId}
                data-status={item.status}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/60 p-2.5 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenPaper(item.paperId)}
                    className="text-left text-xs font-semibold text-[var(--text)] hover:text-[var(--accent-text)] leading-snug break-words min-w-0 flex-1"
                  >
                    {item.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenPaper(item.paperId)}
                    aria-label="打开精读"
                    className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--text-muted)] hover:text-[var(--accent-text)]"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-mono text-[var(--text-muted)]">
                  <span>{item.paperId}</span>
                  <span>·</span>
                  <span>进度 {item.progressPercent}%</span>
                  {item.totalDurationSec > 0 && (
                    <>
                      <span>·</span>
                      <span>耗时 {formatDurationShort(item.totalDurationSec)}</span>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {item.status !== 'done' && (
                    <button
                      type="button"
                      data-testid="reading-mark-done-btn"
                      onClick={() =>
                        void onExecute({
                          type: 'set_status',
                          paperId: item.paperId,
                          status: 'done',
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-400"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      <span>标记完读</span>
                    </button>
                  )}

                  {item.status !== 'later' && (
                    <button
                      type="button"
                      data-testid="reading-move-later-btn"
                      onClick={() =>
                        void onExecute({
                          type: 'set_status',
                          paperId: item.paperId,
                          status: 'later',
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)]"
                    >
                      <Clock className="w-3 h-3" />
                      <span>放回稍后读</span>
                    </button>
                  )}

                  {item.status !== 'archived' && (
                    <button
                      type="button"
                      onClick={() =>
                        void onExecute({
                          type: 'set_status',
                          paperId: item.paperId,
                          status: 'archived',
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-muted)]"
                    >
                      <Archive className="w-3 h-3" />
                      <span>归档</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      void onExecute({
                        type: 'remove_from_queue',
                        paperId: item.paperId,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/25 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-400 ml-auto"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>移出</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Weekly Research Digest Generator */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-bold text-[var(--text)] flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>每周研究简报（Weekly Digest）</span>
            </h2>
            <p className="text-[11px] text-[var(--text-muted)]">
              自动串联近 7 天完读论文、段落摘录与主题笔记，一键导出 Obsidian Markdown
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="reading-weekly-digest-btn"
            onClick={onGenerateDigest}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-bold text-[#05101a]"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>生成本周研究简报</span>
          </button>

          <button
            type="button"
            data-testid="reading-ask-agent-btn"
            onClick={onAskAgentReview}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-text)]"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>让 Agent 深度复盘</span>
          </button>
        </div>

        {digest && (
          <div
            data-testid="reading-weekly-digest-preview"
            className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg)]/85 p-3 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-mono font-bold text-[var(--accent-text)]">
                {digest.rangeLabel} · 完读 {digest.stats.completedCount} · {digest.stats.weeklyMinutes}m · 笔记{' '}
                {digest.stats.notesCreatedCount}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  <Copy className="w-3 h-3" />
                  <span>{copied ? '已复制' : '复制'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDownloadDigest(digest)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  <Download className="w-3 h-3" />
                  <span>下载 .md</span>
                </button>
              </div>
            </div>
            <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 text-[11.5px] leading-relaxed font-mono text-[var(--text-secondary)]">
              {digest.markdown}
            </pre>
          </div>
        )}
      </section>
    </div>
  );
}
