import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Plus, X } from 'lucide-react';
import type { WorkspaceIcon, WorkspaceRecord } from '../../studio/contracts';
import type { DisciplineId } from '../../types/paper';

export interface WorkspaceSwitcherProps {
  workspaces: WorkspaceRecord[];
  activeWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onCreateWorkspace: (input: {
    name: string;
    discipline: DisciplineId;
    icon?: WorkspaceIcon;
  }) => Promise<void> | void;
  align?: 'left' | 'right';
}

const ICON_EMOJI: Record<WorkspaceIcon, string> = {
  cpu: '⚡',
  stethoscope: '🩺',
  flask: '🧪',
  book: '📚',
  github: '🐙',
};

function shortWorkspaceLabel(ws: WorkspaceRecord | undefined): string {
  if (!ws) return 'AI/CS';
  if (ws.id === 'ai-cs') return 'AI/CS';
  if (ws.id === 'medicine') return '医学';
  if (ws.id === 'github-radar') return 'GitHub';
  return ws.name.length > 7 ? `${ws.name.slice(0, 7)}…` : ws.name;
}

export function WorkspaceSwitcher({
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onCreateWorkspace,
  align = 'left',
}: WorkspaceSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDiscipline, setNewDiscipline] = useState<DisciplineId>('medicine');
  const [submitting, setSubmitting] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const activeWs = workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
        setCreating(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setOpen(false);
        setCreating(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onCreateWorkspace({
        name: trimmed,
        discipline: newDiscipline,
        icon:
          newDiscipline === 'medicine'
            ? 'stethoscope'
            : newDiscipline === 'github-radar'
              ? 'github'
              : 'cpu',
      });
      setNewName('');
      setCreating(false);
      setOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        data-testid="workspace-switcher-btn"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] font-bold text-[var(--text)] hover:border-[var(--accent)] active:scale-95 transition-all max-w-[110px]"
      >
        <span className="text-[12px] leading-none shrink-0">
          {ICON_EMOJI[activeWs?.icon ?? 'cpu'] ?? '⚡'}
        </span>
        <span className="truncate">{shortWorkspaceLabel(activeWs)}</span>
        <ChevronDown
          className={`w-3 h-3 text-[var(--text-muted)] shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          data-testid="workspace-switcher-menu"
          role="menu"
          className={`absolute top-full mt-1.5 z-50 w-64 max-w-[calc(100vw-24px)] rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] p-2 shadow-2xl space-y-1.5 ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          <div className="px-2 py-1 flex items-center justify-between">
            <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-[var(--text-muted)]">
              科研空间 · WORKSPACES
            </span>
            <span className="text-[10px] font-mono text-[var(--text-muted)]">
              数据与权限独立
            </span>
          </div>

          <div className="space-y-1 max-h-56 overflow-y-auto">
            {workspaces.map((ws) => {
              const isActive = ws.id === activeWorkspaceId;
              return (
                <button
                  key={ws.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isActive}
                  data-testid={`workspace-option-${ws.id}`}
                  onClick={() => {
                    onSelectWorkspace(ws.id);
                    setOpen(false);
                    setCreating(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                    isActive
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-transparent hover:bg-[var(--surface-muted)]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[15px] leading-none shrink-0">
                      {ICON_EMOJI[ws.icon] ?? '⚡'}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[12px] font-bold text-[var(--text)] truncate">
                        {ws.name}
                      </div>
                      <div className="text-[10px] font-mono text-[var(--text-muted)] truncate">
                        {ws.discipline === 'medicine'
                          ? '生物医学 · EBM'
                          : ws.discipline === 'github-radar'
                            ? 'GitHub · 开源雷达'
                            : 'AI / CS · 前沿'}
                        {!ws.onboardingCompleted ? ' · 待引导' : ''}
                      </div>
                    </div>
                  </div>
                  {isActive && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                </button>
              );
            })}
          </div>

          <div className="pt-1.5 border-t border-[var(--border)]">
            {!creating ? (
              <button
                type="button"
                data-testid="workspace-create-btn"
                onClick={() => setCreating(true)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-strong)] py-1.5 text-[11.5px] font-semibold text-[var(--accent-text)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/50 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新建独立科研空间</span>
              </button>
            ) : (
              <div className="space-y-2 p-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-[var(--text)]">新建科研空间</span>
                  <button
                    type="button"
                    onClick={() => setCreating(false)}
                    className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text)]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <input
                  type="text"
                  data-testid="workspace-create-name-input"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="空间名称（如：肿瘤免疫课题）"
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                />
                <div className="grid grid-cols-3 gap-1">
                  <button
                    type="button"
                    data-testid="workspace-create-disc-ai"
                    aria-pressed={newDiscipline === 'ai-cs'}
                    onClick={() => setNewDiscipline('ai-cs')}
                    className={`rounded-lg border py-1 text-[10.5px] font-semibold ${
                      newDiscipline === 'ai-cs'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border)] text-[var(--text-muted)]'
                    }`}
                  >
                    ⚡ AI/CS
                  </button>
                  <button
                    type="button"
                    data-testid="workspace-create-disc-github"
                    aria-pressed={newDiscipline === 'github-radar'}
                    onClick={() => setNewDiscipline('github-radar')}
                    className={`rounded-lg border py-1 text-[10.5px] font-semibold ${
                      newDiscipline === 'github-radar'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border)] text-[var(--text-muted)]'
                    }`}
                  >
                    🐙 GitHub
                  </button>
                  <button
                    type="button"
                    data-testid="workspace-create-disc-medicine"
                    aria-pressed={newDiscipline === 'medicine'}
                    onClick={() => setNewDiscipline('medicine')}
                    className={`rounded-lg border py-1 text-[10.5px] font-semibold ${
                      newDiscipline === 'medicine'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border)] text-[var(--text-muted)]'
                    }`}
                  >
                    🩺 医学
                  </button>
                </div>
                <button
                  type="button"
                  data-testid="workspace-create-submit-btn"
                  disabled={!newName.trim() || submitting}
                  onClick={() => void handleCreate()}
                  className="w-full rounded-lg bg-[var(--accent)] py-1.5 text-[11.5px] font-bold text-[#05101a] disabled:opacity-50"
                >
                  {submitting ? '创建中...' : '创建并进入引导'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
