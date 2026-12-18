import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Plus, Sparkles, SlidersHorizontal, Tag, X } from 'lucide-react';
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

const EXAMPLE_SUBSCRIPTIONS: Record<'ai-cs' | 'medicine' | 'github-radar', string[]> = {
  medicine: [
    'GLP-1 AND obesity',
    'CAR-T AND NOT mouse',
    'journal:"NEJM"',
    'PD-1 OR PD-L1',
    'single-cell RNA-seq',
  ],
  'ai-cs': [
    '"context engineering" OR "coding agent"',
    'RLVR OR "test-time compute"',
    'MCP AND agent',
    'world model',
  ],
  'github-radar': [
    'mcp server',
    'vllm OR sglang',
    'coding agent',
    'rust cli',
  ],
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

  // Clean Stork canvas: do NOT force-preselect hardcoded subfields.
  const [selectedSubfields, setSelectedSubfields] = useState<string[]>(
    workspace.selectedSubfields.length > 0 ? workspace.selectedSubfields : [],
  );
  const [keywordsText, setKeywordsText] = useState('');
  const [showSubfields, setShowSubfields] = useState(workspace.selectedSubfields.length > 0);
  const [rankingPreset, setRankingPreset] = useState<OnboardingRankingChoice>(() =>
    normalizePresetChoice(workspace.rankingPreset, isMed),
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedSubfields(workspace.selectedSubfields.length > 0 ? workspace.selectedSubfields : []);
    setShowSubfields(workspace.selectedSubfields.length > 0);
    setKeywordsText('');
    setRankingPreset(normalizePresetChoice(workspace.rankingPreset, isMed));
  }, [open, workspace.id, workspace.selectedSubfields, workspace.rankingPreset, isMed]);

  if (!open) return null;

  const toggleSubfield = (id: string) => {
    setSelectedSubfields((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const appendExample = (example: string) => {
    setKeywordsText((prev) => {
      const existing = prev
        .split(/[\n,;，；]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (existing.some((e) => e.toLowerCase() === example.toLowerCase())) {
        return prev;
      }
      return existing.length > 0 ? `${existing.join('\n')}\n${example}` : example;
    });
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const customKeywords = keywordsText
        .split(/[\n,;，；]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await onComplete({
        selectedSubfields,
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

  const examples = EXAMPLE_SUBSCRIPTIONS[pack.id] ?? EXAMPLE_SUBSCRIPTIONS['ai-cs'];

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
              <span>STORK KEYWORD RADAR · 按关键词实时追踪</span>
            </div>
            <h2 className="mt-1 text-[16px] font-extrabold tracking-tight text-[var(--text)] leading-snug">
              {ICON_EMOJI[workspace.icon] ?? '⚡'} 配置「{workspace.name}」关键词订阅
            </h2>
            <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)] leading-relaxed">
              零硬编码预设标签 · 输入你的研究关键词、作者或期刊，系统直接全网检索并持续追踪新文献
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

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3 space-y-4">
          {/* STEP 1: Free-text Stork Keyword / Boolean / Author / Journal Canvas */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--text)]">
                <Tag className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span>
                  {isMed
                    ? '输入你的关键词 / 布尔式 / 作者 / 期刊（每行或逗号一条）'
                    : isGithub
                      ? '输入关注的开源关键词 / 技术栈（每行或逗号一条）'
                      : '输入你的研究关键词 / 布尔式 / 作者（每行或逗号一条）'}
                </span>
              </div>
            </div>
            <textarea
              rows={3}
              data-testid="onboarding-keywords-input"
              value={keywordsText}
              onChange={(e) => setKeywordsText(e.target.value)}
              placeholder={
                isMed
                  ? '例如：\nGLP-1 AND obesity\nCAR-T AND NOT mouse\nau:"Zhang"\njournal:"NEJM"'
                  : isGithub
                    ? '例如：\nmcp server\nvllm OR sglang\nrust cli'
                    : '例如：\n"context engineering" OR "coding agent"\nRLVR AND NOT vision\nau:"Karpathy"'
              }
              className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 text-[12.5px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none font-mono leading-relaxed"
            />
            <div className="space-y-1">
              <div className="text-[10.5px] text-[var(--text-muted)]">
                支持 <code className="font-mono text-[var(--accent-text)]">AND / OR / NOT / &quot;短语&quot; / au:&quot;作者&quot; / journal:&quot;期刊&quot;</code> · 点选示例快速填入：
              </div>
              <div className="flex flex-wrap gap-1.5">
                {examples.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => appendExample(ex)}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1 text-[11px] font-mono text-[var(--text-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--text)] transition-colors"
                  >
                    <Plus className="w-3 h-3 text-[var(--accent)]" />
                    <span>{ex}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* Optional Discipline Source Packs (Collapsed by default so nothing is forced) */}
          <section className="space-y-2 pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              data-testid="onboarding-subfields-toggle"
              onClick={() => setShowSubfields((v) => !v)}
              className="w-full flex items-center justify-between gap-2 text-left text-[12px] font-bold text-[var(--text-secondary)] hover:text-[var(--text)]"
            >
              <span>
                可选 · 叠加学科信源模板（已选 {selectedSubfields.length} 项）
              </span>
              {showSubfields ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {showSubfields && (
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
            )}
          </section>

          {/* Ranking Preference */}
          <section className="space-y-1.5 pt-2 border-t border-[var(--border)]">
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
            先逛逛，稍后订阅
          </button>
          <button
            type="button"
            data-testid="onboarding-complete-btn"
            disabled={submitting}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-[12.5px] font-bold text-[#05101a] shadow-sm active:scale-[0.98] transition-transform disabled:opacity-50"
          >
            <Check className="w-4 h-4" />
            <span>{submitting ? '正在装配...' : '开始追踪并进入空间'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
