import { useEffect, useState } from 'react';
import { Check, Sparkles, SlidersHorizontal, Tag, X } from 'lucide-react';
import type { DisciplinePack, WorkspaceIcon, WorkspaceRecord } from '../../studio/contracts';

export type OnboardingRankingChoice = 'balanced' | 'evidence_first' | 'frontier_science';

export interface OnboardingModalProps {
  open: boolean;
  workspace: WorkspaceRecord;
  pack: DisciplinePack;
  onComplete: (result: {
    selectedSubfields: string[];
    customKeywords: string[];
    rankingPreset: OnboardingRankingChoice;
  }) => Promise<void> | void;
  onSkip: () => Promise<void> | void;
}

const ICON_EMOJI: Record<WorkspaceIcon, string> = {
  cpu: '⚡',
  stethoscope: '🩺',
  flask: '🧪',
  book: '📚',
  github: '🐙',
};

const PRESET_CHOICES: Array<{
  id: OnboardingRankingChoice;
  aiLabel: string;
  medLabel: string;
  aiDesc: string;
  medDesc: string;
}> = [
  {
    id: 'evidence_first',
    aiLabel: '硬核学术优先',
    medLabel: '循证临床优先',
    aiDesc: '侧重权威会议期刊与深度论文',
    medDesc: '优先 NEJM/Lancet/JAMA 与高级别 RCT/Meta',
  },
  {
    id: 'balanced',
    aiLabel: '均衡科研',
    medLabel: '均衡科研',
    aiDesc: '兼顾热点、主题匹配与权威度',
    medDesc: '兼顾证据等级、MeSH 匹配与期刊权威',
  },
  {
    id: 'frontier_science',
    aiLabel: '前沿探索',
    medLabel: '前沿科研探索',
    aiDesc: '优先最新预印本与社区共振',
    medDesc: '优先最新 medRxiv/bioRxiv 与机制突破',
  },
];

function normalizePresetChoice(raw: string, isMed: boolean): OnboardingRankingChoice {
  if (raw === 'evidence_first' || raw === 'frontier_science' || raw === 'balanced') {
    return raw;
  }
  return isMed ? 'evidence_first' : 'balanced';
}

export function OnboardingModal({
  open,
  workspace,
  pack,
  onComplete,
  onSkip,
}: OnboardingModalProps) {
  const isMed = pack.id === 'medicine';
  const isGithub = pack.id === 'github-radar';
  const defaultSelected =
    workspace.selectedSubfields.length > 0
      ? workspace.selectedSubfields
      : pack.onboardingOptions.slice(0, 2).map((o) => o.id);

  const [selectedSubfields, setSelectedSubfields] = useState<string[]>(defaultSelected);
  const [keywordsText, setKeywordsText] = useState('');
  const [rankingPreset, setRankingPreset] = useState<OnboardingRankingChoice>(() =>
    normalizePresetChoice(workspace.rankingPreset, isMed),
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedSubfields(
      workspace.selectedSubfields.length > 0
        ? workspace.selectedSubfields
        : pack.onboardingOptions.slice(0, 2).map((o) => o.id),
    );
    setKeywordsText('');
    setRankingPreset(normalizePresetChoice(workspace.rankingPreset, isMed));
  }, [open, workspace.id, workspace.selectedSubfields, workspace.rankingPreset, pack.onboardingOptions, isMed]);

  if (!open) return null;

  const toggleSubfield = (id: string) => {
    setSelectedSubfields((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const customKeywords = keywordsText
        .split(/[,，;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const chosen =
        selectedSubfields.length > 0
          ? selectedSubfields
          : pack.onboardingOptions.slice(0, 1).map((o) => o.id);
      await onComplete({
        selectedSubfields: chosen,
        customKeywords,
        rankingPreset,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSkipClick = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onSkip();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="researcher-onboarding-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`${workspace.name} 科研方向配置`}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs p-2.5 sm:p-4"
    >
      <div className="w-full max-w-lg max-h-[88dvh] flex flex-col rounded-2xl border border-[var(--accent)]/40 bg-[var(--surface)] text-[var(--text)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border)] bg-[var(--surface-muted)]/70 flex items-start justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[10.5px] font-mono font-bold text-[var(--accent-text)] uppercase tracking-wider">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>RESEARCHER ONBOARDING · 2-STEP SETUP</span>
            </div>
            <h2 className="mt-1 text-[16px] font-extrabold tracking-tight text-[var(--text)] leading-snug">
              {ICON_EMOJI[workspace.icon] ?? '⚡'} 初始化「{workspace.name}」科研空间
            </h2>
            <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)] leading-relaxed">
              {pack.label} · 信源、主题、笔记与 Agent 权限均与其它学科空间完全隔离
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleSkipClick()}
            aria-label="跳过配置"
            className="shrink-0 rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable 2-Step Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3 space-y-4">
          {/* STEP 1: Sub-specialties */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-bold text-[var(--text)]">
                STEP 1 · 选择关注方向（可多选，已选 {selectedSubfields.length} 项）
              </span>
              <span className="text-[10.5px] font-mono text-[var(--text-muted)]">
                自动装配精选开放信源
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {pack.onboardingOptions.map((opt) => {
                const selected = selectedSubfields.includes(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`onboarding-subfield-${opt.id}`}
                    aria-pressed={selected}
                    onClick={() => toggleSubfield(opt.id)}
                    className={`text-left rounded-xl border p-2.5 transition-all ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] shadow-xs'
                        : 'border-[var(--border)] bg-[var(--surface-muted)]/60 hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-bold text-[var(--text)] leading-tight">
                        {opt.label}
                      </span>
                      <span
                        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                          selected
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[#05101a]'
                            : 'border-[var(--border-strong)]'
                        }`}
                      >
                        {selected && <Check className="w-3 h-3 stroke-[3]" />}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-[var(--text-secondary)] leading-snug">
                      {opt.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* STEP 2: Custom keywords + Ranking preference */}
          <section className="space-y-2.5 pt-2 border-t border-[var(--border)]">
            <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--text)]">
              <Tag className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>
                STEP 2 ·{' '}
                {isMed
                  ? '自定义关键词 / MeSH 主题词（可选）'
                  : isGithub
                    ? '自定义 GitHub Topic 或项目关键词（可选）'
                    : '自定义研究关键词（可选）'}
              </span>
            </div>
            <input
              type="text"
              data-testid="onboarding-keywords-input"
              value={keywordsText}
              onChange={(e) => setKeywordsText(e.target.value)}
              placeholder={
                isMed
                  ? '如：CAR-T, GLP-1, PD-1, single-cell（逗号分隔）'
                  : isGithub
                    ? '如：lean4, mathlib, formal-mathematics, vllm, mcp（逗号分隔）'
                    : '如：RLVR, World Model, Test-Time Compute（逗号分隔）'
              }
              className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 text-[12.5px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />

            <div className="space-y-1.5 pt-1">
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span>排序策略偏好</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {PRESET_CHOICES.map((p) => {
                  const active = rankingPreset === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      data-testid={`onboarding-preset-${p.id}`}
                      aria-pressed={active}
                      onClick={() => setRankingPreset(p.id)}
                      className={`rounded-xl border px-2 py-2 text-left transition-colors ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-secondary)]'
                      }`}
                    >
                      <div className="text-[11.5px] font-bold truncate">
                        {isMed ? p.medLabel : p.aiLabel}
                      </div>
                      <div className="mt-0.5 text-[10px] text-[var(--text-muted)] line-clamp-2 leading-tight">
                        {isMed ? p.medDesc : p.aiDesc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        </div>

        {/* Footer Actions */}
        <div className="px-4 py-3 border-t border-[var(--border)] bg-[var(--surface-muted)]/70 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            data-testid="onboarding-skip-btn"
            disabled={submitting}
            onClick={() => void handleSkipClick()}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px] font-semibold text-[var(--text-secondary)] hover:border-[var(--border-strong)] disabled:opacity-50"
          >
            跳过，用默认配置
          </button>
          <button
            type="button"
            data-testid="onboarding-complete-btn"
            disabled={submitting}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-[12.5px] font-bold text-[#05101a] shadow-sm active:scale-[0.98] transition-transform disabled:opacity-50"
          >
            <Check className="w-4 h-4" />
            <span>{submitting ? '正在装配...' : '完成配置并进入空间'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
