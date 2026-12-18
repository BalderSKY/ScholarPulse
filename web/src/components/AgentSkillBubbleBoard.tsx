import { Sparkles, X, Zap } from 'lucide-react';
import {
  AGENT_SKILL_CATEGORIES,
  resolveSkillExecution,
  selectSkillBubblesForCategory,
  type AgentSkillBubble,
  type SkillCategoryId,
} from '../lib/agentSkillCatalog';
import type { AgentViewportContext } from '../lib/agentUiBus';
import { useAppLanguage } from '../lib/i18n';

export interface AgentSkillBubbleBoardProps {
  open: boolean;
  catalog: readonly AgentSkillBubble[];
  category: SkillCategoryId;
  viewportCtx: AgentViewportContext;
  currentInput: string;
  isDragging: boolean;
  hoveredSkillId: string | null;
  onCategoryChange: (cat: SkillCategoryId) => void;
  onSelectSkill: (skill: AgentSkillBubble) => void;
  onClose: () => void;
}

const ORB_ACCENT_STYLES: Record<AgentSkillBubble['category'], { ring: string; orbBg: string }> = {
  visual: {
    ring: 'border-[var(--tone-info-border)] hover:border-[var(--accent)]',
    orbBg: 'bg-[var(--tone-info-bg)] text-[var(--tone-info-text)]',
  },
  crawl: {
    ring: 'border-[var(--accent)]/45 hover:border-[var(--accent)]',
    orbBg: 'bg-[var(--accent-soft)] text-[var(--accent-text)]',
  },
  ui: {
    ring: 'border-[var(--tone-purple-border)] hover:border-[var(--tone-purple-text)]',
    orbBg: 'bg-[var(--tone-purple-bg)] text-[var(--tone-purple-text)]',
  },
  recipe: {
    ring: 'border-[var(--tone-good-border)] hover:border-[var(--tone-good-text)]',
    orbBg: 'bg-[var(--tone-good-bg)] text-[var(--tone-good-text)]',
  },
  notes: {
    ring: 'border-[var(--tone-warn-border)] hover:border-[var(--tone-warn-text)]',
    orbBg: 'bg-[var(--tone-warn-bg)] text-[var(--tone-warn-text)]',
  },
  lab: {
    ring: 'border-[var(--tone-danger-border)] hover:border-[var(--tone-danger-text)]',
    orbBg: 'bg-[var(--tone-danger-bg)] text-[var(--tone-danger-text)]',
  },
};

const CAT_ACTIVE_STYLE: Record<SkillCategoryId, string> = {
  recommended: 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]',
  visual: 'border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-text)]',
  crawl: 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]',
  ui: 'border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-text)]',
  recipe: 'border-[var(--tone-good-border)] bg-[var(--tone-good-bg)] text-[var(--tone-good-text)]',
  notes: 'border-[var(--tone-warn-border)] bg-[var(--tone-warn-bg)] text-[var(--tone-warn-text)]',
  lab: 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-text)]',
};

export function AgentSkillBubbleBoard({
  open,
  catalog,
  category,
  viewportCtx,
  currentInput,
  isDragging,
  hoveredSkillId,
  onCategoryChange,
  onSelectSkill,
  onClose,
}: AgentSkillBubbleBoardProps) {
  const { isEn, t } = useAppLanguage();
  if (!open) return null;

  const bubbles = selectSkillBubblesForCategory(catalog, category, viewportCtx, 8);
  const hoveredSkill = hoveredSkillId
    ? catalog.find((s) => s.id === hoveredSkillId) ?? null
    : null;
  const hoveredExec = hoveredSkill ? resolveSkillExecution(hoveredSkill, currentInput) : null;

  return (
    <div
      data-testid="agent-skill-bubble-board"
      className="animate-sp-hud mx-2.5 mb-2 rounded-2xl border border-[var(--accent)]/55 bg-[var(--surface-elevated)] shadow-xl overflow-hidden select-none shrink-0"
    >
      {/* Game HUD Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--accent-soft)] px-3 py-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          {isDragging ? (
            <Zap className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0 animate-pulse" />
          ) : (
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
          )}
          <span className="text-[11px] font-bold text-[var(--text)] truncate">
            {isDragging
              ? hoveredSkill
                ? `${hoveredExec?.mode === 'send' ? t('🎯 松手立即施放', '🎯 Release to cast') : t('✎ 松手填入模板', '✎ Release to prefill')}：${hoveredSkill.emoji} ${hoveredSkill.label}`
                : t('👆 滑到气泡松手即放 · 原地松手停驻点选', '👆 Slide to a bubble & release, or lift to tap')
              : t('⚡ Agent 技能气泡板（19 能力 · 10 视图）', '⚡ Agent Skill Board (19 Skills · 10 Views)')}
          </span>
        </div>
        {!isDragging && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t('关闭技能板', 'Close skill board')}
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)] active:scale-90 transition-transform"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Category Tabs (interactive once pinned open) */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border)]/70 px-2.5 py-1.5">
        {AGENT_SKILL_CATEGORIES.map((cat) => {
          const active = category === cat.id;
          const catEnMap: Record<SkillCategoryId, string> = {
            recommended: 'Recommended',
            visual: 'Visuals',
            crawl: 'Web & Crawl',
            ui: 'UI Control',
            recipe: 'Sources',
            notes: 'Notes',
            lab: 'Lab',
          };
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => onCategoryChange(cat.id)}
              className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold transition-all active:scale-95 ${
                active
                  ? CAT_ACTIVE_STYLE[cat.id]
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:text-[var(--text)]'
              }`}
            >
              {isEn ? (catEnMap[cat.id] ?? cat.shortLabel) : cat.shortLabel}
            </button>
          );
        })}
      </div>

      {/* Skill Bubble Orbs Grid */}
      <div className="grid grid-cols-4 gap-2 p-2.5 bg-[var(--bg)]/45">
        {bubbles.map((skill, idx) => {
          const hovered = hoveredSkillId === skill.id;
          const styles = ORB_ACCENT_STYLES[skill.category];
          const execPreview = resolveSkillExecution(skill, currentInput);
          const isInstantSend = execPreview.mode === 'send';
          return (
            <button
              key={skill.id}
              type="button"
              data-skill-bubble-id={skill.id}
              data-testid={`skill-bubble-${skill.id}`}
              onClick={() => onSelectSkill(skill)}
              style={{ animationDelay: `${idx * 22}ms` }}
              className={`sp-bubble-pop group relative flex flex-col items-center justify-center gap-1 rounded-2xl border px-1.5 py-2 text-center transition-[transform,box-shadow,background-color,border-color] duration-150 ${
                styles.ring
              } ${
                hovered
                  ? 'scale-105 -translate-y-0.5 bg-[var(--accent-soft)] ring-2 ring-[var(--accent)] shadow-lg z-10'
                  : 'bg-[var(--surface)] active:scale-95 shadow-xs hover:-translate-y-0.5'
              }`}
            >
              {/* Instant vs Prefill corner pip */}
              <span
                aria-hidden="true"
                className={`absolute top-1 right-1.5 text-[8.5px] font-mono leading-none ${
                  isInstantSend ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'
                }`}
              >
                {isInstantSend ? '⚡' : '✎'}
              </span>

              {/* Circular Game Skill Orb */}
              <span
                className={`flex h-9 w-9 items-center justify-center rounded-full text-[17px] shadow-[inset_0_1px_1px_rgba(255,255,255,0.28)] transition-transform duration-150 ${
                  styles.orbBg
                } ${hovered ? 'scale-115 shadow-md' : 'group-hover:scale-105'}`}
              >
                {skill.emoji}
              </span>

              <span className="text-[11px] font-bold leading-tight text-[var(--text)] truncate max-w-full">
                {skill.label}
              </span>
              <span className="text-[9.5px] leading-none text-[var(--text-muted)] truncate max-w-full">
                {skill.sublabel}
              </span>
            </button>
          );
        })}
      </div>

      {/* Footer legend */}
      <div className="flex items-center justify-between gap-2 border-t border-[var(--border)]/60 bg-[var(--surface-muted)]/60 px-3 py-1 text-[9.5px] text-[var(--text-muted)]">
        <span className="truncate">
          {currentInput.trim()
            ? t(
                `已输入「${currentInput.trim().slice(0, 14)}」· 选气泡可直接融合施放`,
                `Input "${currentInput.trim().slice(0, 14)}" · tap a bubble to cast`,
              )
            : t('⚡ 点选即发 · ✎ 填入模板补关键词', '⚡ Tap to cast · ✎ Prefill template')}
        </span>
        <span className="font-mono shrink-0">{bubbles.length}/{catalog.length}</span>
      </div>
    </div>
  );
}
