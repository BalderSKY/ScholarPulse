import { useState } from 'react';
import {
  AlertTriangle,
  FlaskConical,
  History,
  Loader2,
  Pin,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
  Trash2,
  Workflow,
  Rss,
  LayoutGrid,
  Network,
  PenTool,
} from 'lucide-react';
import type {
  DeclarativeUiBlock,
  LabCommand,
  LabExtensionKind,
  LabExtensionRecord,
  LabPinTarget,
} from '../../studio/contracts';
import { DeclarativeUiRenderer } from '../DeclarativeUiRenderer';

export interface LabPanelProps {
  extensions: LabExtensionRecord[];
  previewBlocksById: Record<string, DeclarativeUiBlock[]>;
  busyExtensionId?: string | null;
  onExecute: (cmd: LabCommand) => void;
  onRunExtension: (ext: LabExtensionRecord) => void;
  onAskAgentCreate: (presetPrompt?: string) => void;
  onOpenPaper?: (paperId: string) => void;
}

const KIND_META: Record<LabExtensionKind, { label: string; badgeClass: string }> = {
  filter_rank_rule: {
    label: '过滤/排序规则',
    badgeClass:
      'bg-[var(--tone-info-bg)] text-[var(--tone-info-text)] border-[var(--tone-info-border)]',
  },
  view_widget: {
    label: '声明式视图',
    badgeClass:
      'bg-[var(--tone-purple-bg)] text-[var(--tone-purple-text)] border-[var(--tone-purple-border)]',
  },
  source_recipe: {
    label: '信源抓取配方',
    badgeClass:
      'bg-[var(--tone-good-bg)] text-[var(--tone-good-text)] border-[var(--tone-good-border)]',
  },
  workflow_macro: {
    label: '一键工作流',
    badgeClass:
      'bg-[var(--tone-warn-bg)] text-[var(--tone-warn-text)] border-[var(--tone-warn-border)]',
  },
};

const PIN_LABELS: Record<LabPinTarget, string> = {
  none: '未钉选',
  feed_top: '钉在「情报」顶部',
  studio_lab: '钉在「实验」台',
};

function nextPinTarget(cur: LabPinTarget): LabPinTarget {
  if (cur === 'none') return 'feed_top';
  if (cur === 'feed_top') return 'studio_lab';
  return 'none';
}

export function LabPanel({
  extensions,
  previewBlocksById,
  busyExtensionId,
  onExecute,
  onRunExtension,
  onAskAgentCreate,
  onOpenPaper,
}: LabPanelProps) {
  const [kindFilter, setKindFilter] = useState<'all' | LabExtensionKind>('all');
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const visible =
    kindFilter === 'all' ? extensions : extensions.filter((e) => e.kind === kindFilter);

  return (
    <div className="space-y-4">
      {/* Header banner & quick Agent creation */}
      <div className="rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-sm font-bold text-[var(--text)]">
              <FlaskConical className="h-4 w-4 text-[var(--accent)]" />
              <span>🧪 声明式实验实验室</span>
            </div>
            <p className="mt-1 text-xs text-[var(--text-secondary)] leading-relaxed">
              所有实验功能均按当前空间隔离、零 eval 安全解释执行，经 L3 审批生效并支持版本回滚与异常自动熔断。
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onAskAgentCreate(
                '帮我创建一个实验功能：可以选择过滤排序规则、对比视图卡片、思维导图、JSON/RSS 信源配方或一键工作流。',
              )
            }
            className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-[var(--btn-accent-text)] shadow-xs active:scale-95 transition-transform"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>让 Agent 创造</span>
          </button>
        </div>

        {/* 6 quick templates (incl. Mindmap & SVG Visual Studio) */}
        <div className="mt-3 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          <button
            type="button"
            onClick={() =>
              onAskAgentCreate(
                '帮我创建一个 filter_rank_rule 实验规则：把近 7 天内评分 >= 7 且含代码的条目加分 +1.5 并置顶。',
              )
            }
            className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]/60 active:scale-[0.98] transition-all"
          >
            <Sliders className="h-3.5 w-3.5 text-[var(--tone-info-text)] shrink-0" />
            <span>+ 过滤/排序规则</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onAskAgentCreate(
                '帮我创建一个 view_widget 实验视图并钉在情报顶部：用 comparison_table 实时对比当前空间评分最高的 6 篇条目。',
              )
            }
            className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]/60 active:scale-[0.98] transition-all"
          >
            <LayoutGrid className="h-3.5 w-3.5 text-[var(--tone-purple-text)] shrink-0" />
            <span>+ 声明式视图</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onAskAgentCreate(
                '帮我基于当前空间最新高分论文生成一张 mindmap 思维导图（使用 view_widget static_blocks 保存并挂载到 Studio 实验台），按研究方向与核心方法分层展示。',
              )
            }
            className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]/60 active:scale-[0.98] transition-all"
          >
            <Network className="h-3.5 w-3.5 text-[var(--accent-text)] shrink-0" />
            <span>+ 思维导图视图</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onAskAgentCreate(
                '帮我画一张包含核心模块与数据流的 diagram_flow 架构流程图或 svg_canvas 矢量示意图，并以 view_widget 存入 Studio 实验台。',
              )
            }
            className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]/60 active:scale-[0.98] transition-all"
          >
            <PenTool className="h-3.5 w-3.5 text-[var(--tone-danger-text)] shrink-0" />
            <span>+ 架构/SVG 画布</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onAskAgentCreate(
                '帮我创建一个 source_recipe 实验信源配方，从我提供的 HTTPS JSON API 或 RSS 抓取最新条目。',
              )
            }
            className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]/60 active:scale-[0.98] transition-all"
          >
            <Rss className="h-3.5 w-3.5 text-[var(--tone-good-text)] shrink-0" />
            <span>+ 信源抓取配方</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onAskAgentCreate(
                '帮我创建一个 workflow_macro 一键工作流：先搜索高分本地情报，再生成每周阅读统计简报。',
              )
            }
            className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]/60 active:scale-[0.98] transition-all"
          >
            <Workflow className="h-3.5 w-3.5 text-[var(--tone-warn-text)] shrink-0" />
            <span>+ 一键工作流</span>
          </button>
        </div>
      </div>

      {/* Kind filter pills */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ['all', `全部 (${extensions.length})`],
            ['filter_rank_rule', '过滤/排序'],
            ['view_widget', '声明式视图'],
            ['source_recipe', '信源配方'],
            ['workflow_macro', '工作流'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setKindFilter(key)}
            className={`rounded-full px-3 py-1 text-xs font-semibold border transition-all active:scale-95 ${
              kindFilter === key
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:text-[var(--text)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Extensions list */}
      {visible.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)]/60 p-6 text-center text-xs text-[var(--text-muted)] leading-relaxed">
          当前空间还没有实验扩展。点击右侧 <strong className="text-[var(--accent-text)]">AGENT</strong> 悬浮按钮（长按发送键可唤出技能气泡板）或上方快捷模板，用自然语言现场生成一个！
        </div>
      ) : (
        <div className="space-y-3">
          {visible.map((ext) => {
            const meta = KIND_META[ext.kind];
            const isTripped = Boolean(ext.circuitBreaker.trippedAt);
            const isBusy = busyExtensionId === ext.id;
            const blocks = previewBlocksById[ext.id];
            const isConfirmingDelete = confirmDeleteId === ext.id;

            return (
              <div
                key={ext.id}
                className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5 shadow-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${meta.badgeClass}`}>
                        {meta.label}
                      </span>
                      <span className="text-[10px] font-mono text-[var(--text-muted)]">v{ext.version}</span>
                      {ext.pinnedTo !== 'none' && (
                        <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent-text)]">
                          {PIN_LABELS[ext.pinnedTo]}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-sm font-bold text-[var(--text)] truncate">
                      {ext.name}
                    </div>
                    {ext.description && (
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{ext.description}</p>
                    )}
                  </div>

                  {/* Enable / Disable switch */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={ext.enabled}
                    onClick={() =>
                      onExecute({
                        type: 'toggle_extension',
                        id: ext.id,
                        enabled: !ext.enabled,
                      })
                    }
                    className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold border transition-all active:scale-95 ${
                      ext.enabled
                        ? 'border-[var(--tone-good-border)] bg-[var(--tone-good-bg)] text-[var(--tone-good-text)]'
                        : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]'
                    }`}
                  >
                    {ext.enabled ? '● 已启用' : '○ 已停用'}
                  </button>
                </div>

                {/* Circuit breaker alert */}
                {isTripped && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--tone-warn-border)] bg-[var(--tone-warn-bg)] px-2.5 py-2 text-xs text-[var(--tone-warn-text)]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span className="truncate font-medium">
                        已自动熔断（连续失败 {ext.circuitBreaker.consecutiveErrors} 次）：
                        {ext.circuitBreaker.lastError}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onExecute({ type: 'reset_circuit_breaker', id: ext.id })}
                      className="shrink-0 rounded-lg border border-[var(--tone-warn-border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-bold text-[var(--tone-warn-text)] active:scale-95 transition-transform"
                    >
                      重置熔断
                    </button>
                  </div>
                )}

                {/* Live preview for view_widget */}
                {ext.kind === 'view_widget' && blocks && blocks.length > 0 && (
                  <DeclarativeUiRenderer
                    blocks={blocks}
                    compact
                    onOpenPaper={onOpenPaper}
                  />
                )}

                {/* Action bar */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-[var(--border)]/60">
                  {(ext.kind === 'workflow_macro' || ext.kind === 'source_recipe') && (
                    <button
                      type="button"
                      disabled={isBusy || isTripped}
                      onClick={() => onRunExtension(ext)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-text)] disabled:opacity-40 active:scale-95 transition-transform"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Play className="h-3 w-3" />
                      )}
                      <span>{isBusy ? '运行中…' : '立即试跑'}</span>
                    </button>
                  )}

                  {ext.kind === 'view_widget' && (
                    <button
                      type="button"
                      onClick={() =>
                        onExecute({
                          type: 'pin_extension',
                          id: ext.id,
                          pinnedTo: nextPinTarget(ext.pinnedTo),
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] active:scale-95 transition-all"
                    >
                      <Pin className="h-3 w-3" />
                      <span>切换钉选（{PIN_LABELS[ext.pinnedTo]}）</span>
                    </button>
                  )}

                  {ext.history.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedHistoryId(expandedHistoryId === ext.id ? null : ext.id)
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] active:scale-95 transition-all"
                    >
                      <History className="h-3 w-3" />
                      <span>历史版本 ({ext.history.length})</span>
                    </button>
                  )}

                  {!isConfirmingDelete ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(ext.id)}
                      className="ml-auto inline-flex items-center gap-1 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-1 text-[11px] font-semibold text-[var(--tone-danger-text)] active:scale-95 transition-transform"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>删除</span>
                    </button>
                  ) : (
                    <div className="ml-auto inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          onExecute({ type: 'remove_extension', id: ext.id });
                        }}
                        className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white active:scale-95 transition-transform"
                      >
                        确认删除
                      </button>
                    </div>
                  )}
                </div>

                {/* Version history drawer */}
                {expandedHistoryId === ext.id && ext.history.length > 0 && (
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/70 p-2.5 space-y-1.5">
                    {ext.history.map((snap) => (
                      <div
                        key={snap.version}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="text-[var(--text-secondary)] truncate">
                          v{snap.version} · {snap.note} · {snap.savedAt.slice(0, 16).replace('T', ' ')}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            onExecute({
                              type: 'rollback_extension',
                              id: ext.id,
                              targetVersion: snap.version,
                            })
                          }
                          className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-text)] active:scale-95 transition-transform"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          <span>回滚至此版</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
