import { useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FlaskConical,
  Loader2,
  ShieldAlert,
  Stethoscope,
} from 'lucide-react';
import type {
  BiomedicalIdentifiers,
  ClinicalEvidenceCard,
  ContentSource,
} from '../types/paper';
import { STUDY_DESIGN_META } from '../studio';

export interface ClinicalStudyCardPanelProps {
  card: ClinicalEvidenceCard;
  identifiers?: BiomedicalIdentifiers;
  journal?: string | null;
  openAccess?: boolean;
  contentSource?: ContentSource;
  meshTerms?: string[];
  upgradingOa?: boolean;
  onUpgradeOaFullText?: () => void;
  defaultExpanded?: boolean;
}

const TONE_BADGE: Record<string, string> = {
  emerald: 'border-emerald-500/45 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  cyan: 'border-cyan-500/45 bg-cyan-500/12 text-cyan-700 dark:text-cyan-300',
  amber: 'border-amber-500/45 bg-amber-500/12 text-amber-700 dark:text-amber-300',
  violet: 'border-violet-500/45 bg-violet-500/12 text-violet-700 dark:text-violet-300',
  rose: 'border-rose-500/45 bg-rose-500/12 text-rose-700 dark:text-rose-300',
  slate: 'border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--text-secondary)]',
};

export function ClinicalStudyCardPanel({
  card,
  identifiers,
  journal,
  openAccess,
  contentSource,
  meshTerms,
  upgradingOa = false,
  onUpgradeOaFullText,
  defaultExpanded = false,
}: ClinicalStudyCardPanelProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const meta = STUDY_DESIGN_META[card.study_design];
  const isBasic = card.card_variant === 'basic_science';
  const isPreprint = card.study_design === 'preprint';

  const quadrants = isBasic
    ? [
        { key: 'P', label: '模型 / 样本体系', value: card.pico.population },
        { key: 'I', label: '核心机制 / 靶点', value: card.pico.intervention },
        { key: 'C', label: '实验对照 / 验证', value: card.pico.comparator },
        { key: 'O', label: '关键发现 / 结论', value: card.pico.outcome },
      ]
    : [
        { key: 'P', label: '人群 (Population)', value: card.pico.population },
        { key: 'I', label: '干预 (Intervention)', value: card.pico.intervention },
        { key: 'C', label: '对照 (Comparator)', value: card.pico.comparator },
        { key: 'O', label: '结局 (Outcome)', value: card.pico.outcome },
      ];

  const canUpgradeOa =
    Boolean(identifiers?.pmcid) &&
    contentSource === 'pubmed_abstract' &&
    Boolean(onUpgradeOaFullText);

  return (
    <section
      data-testid="clinical-study-card"
      className="w-full rounded-none sm:rounded-2xl border-t border-b border-x-0 sm:border-x border-emerald-500/35 bg-[var(--surface)] overflow-hidden shadow-sm"
    >
      <button
        type="button"
        data-testid="clinical-study-card-toggle"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3 py-2.5 sm:px-4 bg-[var(--surface-muted)]/70 border-b border-[var(--border)] flex items-center justify-between gap-2 text-left"
      >
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          {isBasic ? (
            <FlaskConical className="w-4 h-4 text-violet-400 shrink-0" />
          ) : (
            <Stethoscope className="w-4 h-4 text-emerald-400 shrink-0" />
          )}
          <span className="text-[12.5px] font-extrabold text-[var(--text)]">
            {isBasic ? '基础医学结构化解读卡' : '循证医学 EBM · PICO 研究卡'}
          </span>
          <span
            data-testid="clinical-evidence-pill"
            className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-mono font-bold ${
              TONE_BADGE[meta.tone] ?? TONE_BADGE.slate
            }`}
          >
            {meta.levelLabel} · {meta.shortLabel}
          </span>
          {card.sample_size && (
            <span
              data-testid="clinical-sample-size"
              className="inline-flex items-center rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-mono font-bold text-[var(--text)]"
            >
              {card.sample_size}
            </span>
          )}
        </div>
        {expanded ? (
          <ChevronUp className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
        ) : (
          <ChevronDown className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="px-2 py-2.5 sm:p-4 space-y-2.5">
          {/* Meta row: Journal + OA Status + Preprint safety notice */}
          <div className="px-1 sm:px-0 flex items-center gap-1.5 flex-wrap text-[11px]">
            {journal && (
              <span className="rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 font-semibold text-[var(--text)]">
                {journal}
              </span>
            )}
            <span
              className={`rounded-md border px-2 py-0.5 font-mono font-semibold ${
                openAccess
                  ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300'
              }`}
            >
              {openAccess ? 'OA 开放获取' : '仅开放摘要（版权保护）'}
            </span>
            {canUpgradeOa && (
              <button
                type="button"
                data-testid="upgrade-pmc-oa-btn"
                disabled={upgradingOa}
                onClick={onUpgradeOaFullText}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-text)] disabled:opacity-50"
              >
                {upgradingOa ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Download className="w-3 h-3" />
                )}
                <span>{upgradingOa ? '拉取 PMC 全文中...' : '拉取 PMC OA 全文'}</span>
              </button>
            )}
          </div>

          {isPreprint && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11.5px] text-amber-800 dark:text-amber-200 leading-snug">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>该文献为未经过同行评议的预印本，请勿直接作为临床诊疗依据。</span>
            </div>
          )}

          {/* Primary Statistical Endpoint Highlight */}
          {card.primary_endpoint && (
            <div
              data-testid="clinical-primary-endpoint"
              className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 space-y-1"
            >
              <div className="flex items-center gap-1.5 text-[10.5px] font-mono font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                <Activity className="w-3.5 h-3.5 shrink-0" />
                <span>主要终点 / 关键效应量</span>
              </div>
              <p className="text-[12.5px] font-semibold text-[var(--text)] leading-relaxed">
                {card.primary_endpoint}
              </p>
            </div>
          )}

          {/* 4-Quadrant Adaptive PICO / Basic-Science Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {quadrants.map((q) => (
              <div
                key={q.key}
                data-testid={`clinical-pico-${q.key.toLowerCase()}`}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/55 p-2.5 space-y-1"
              >
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center justify-center w-4 h-4 rounded bg-[var(--accent-soft)] text-[10px] font-mono font-extrabold text-[var(--accent-text)] shrink-0">
                    {q.key}
                  </span>
                  <span className="text-[11px] font-bold text-[var(--text-secondary)]">
                    {q.label}
                  </span>
                </div>
                <p className="text-[12px] text-[var(--text)] leading-relaxed">{q.value}</p>
              </div>
            ))}
          </div>

          {/* Identifiers & MeSH Terms */}
          <div className="px-1 sm:px-0 flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-[var(--border)] text-[11px]">
            <div className="flex items-center gap-1.5 flex-wrap">
              {identifiers?.pmid && (
                <a
                  href={`https://pubmed.ncbi.nlm.nih.gov/${identifiers.pmid}/`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[var(--accent-text)] hover:border-[var(--accent)]"
                >
                  <span>PMID:{identifiers.pmid}</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
              {identifiers?.pmcid && (
                <a
                  href={`https://europepmc.org/article/PMC/${identifiers.pmcid}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-emerald-700 dark:text-emerald-300 hover:border-emerald-400"
                >
                  <span>{identifiers.pmcid}</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
              {identifiers?.doi && (
                <a
                  href={`https://doi.org/${identifiers.doi}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[var(--text-secondary)] hover:border-[var(--accent)] max-w-[180px] truncate"
                >
                  <span className="truncate">DOI:{identifiers.doi}</span>
                  <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                </a>
              )}
            </div>

            {meshTerms && meshTerms.length > 0 && (
              <div className="flex items-center gap-1 flex-wrap">
                {meshTerms.slice(0, 3).map((m) => (
                  <span
                    key={m}
                    className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]"
                  >
                    MeSH: {m}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
