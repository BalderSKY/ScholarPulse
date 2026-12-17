import { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileJson,
  Lock,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type {
  AgentAuditLogRecord,
  AgentPermissionPolicy,
  PermissionDecision,
  PermissionRiskTier,
  WorkspaceRecord,
} from '../../studio/contracts';
import { PERMISSION_TIER_META } from '../../studio/agentPermissions';

export interface PermissionsPanelProps {
  workspace: WorkspaceRecord;
  auditLogs: AgentAuditLogRecord[];
  undonePatchIds: Record<string, boolean>;
  onUpdatePolicy: (nextPolicy: AgentPermissionPolicy) => Promise<void> | void;
  onUndoAuditPatch: (patchId: string) => Promise<void> | void;
  onBuildConfigJson: () => string;
  onDownloadConfigJson: (json: string) => void;
  onImportConfigJson: (jsonText: string) => Promise<{ ok: boolean; message: string }>;
}

const TIERS: PermissionRiskTier[] = ['L0_READ', 'L1_UI', 'L2_WRITE', 'L3_HIGH_RISK'];

const DECISIONS: Array<{ id: PermissionDecision; label: string; activeClass: string }> = [
  {
    id: 'allow',
    label: '允许',
    activeClass:
      'border-[var(--tone-good-border)] bg-[var(--tone-good-bg)] text-[var(--tone-good-text)]',
  },
  {
    id: 'ask',
    label: '每次确认',
    activeClass:
      'border-[var(--tone-warn-border)] bg-[var(--tone-warn-bg)] text-[var(--tone-warn-text)]',
  },
  {
    id: 'deny',
    label: '禁用',
    activeClass:
      'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-text)]',
  },
];

const AUDIT_DECISION_BADGE: Record<
  AgentAuditLogRecord['decision'],
  { label: string; cls: string }
> = {
  allowed: {
    label: '自动允许',
    cls: 'border-[var(--tone-good-border)] bg-[var(--tone-good-bg)] text-[var(--tone-good-text)]',
  },
  approved_once: {
    label: '单次放行',
    cls: 'border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-text)]',
  },
  approved_trusted: {
    label: '已信任空间',
    cls: 'border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-text)]',
  },
  denied: {
    label: '已拒绝',
    cls: 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-text)]',
  },
};

export function PermissionsPanel({
  workspace,
  auditLogs,
  undonePatchIds,
  onUpdatePolicy,
  onUndoAuditPatch,
  onBuildConfigJson,
  onDownloadConfigJson,
  onImportConfigJson,
}: PermissionsPanelProps) {
  const policy = workspace.permissionPolicy;
  const [configOpen, setConfigOpen] = useState(false);
  const [configMode, setConfigMode] = useState<'export' | 'import'>('export');
  const [configText, setConfigText] = useState('');
  const [configNotice, setConfigNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const handleSetTier = (tier: PermissionRiskTier, decision: PermissionDecision) => {
    const next: AgentPermissionPolicy = {
      ...policy,
      tiers: {
        ...policy.tiers,
        [tier]: decision,
      },
    };
    void onUpdatePolicy(next);
  };

  const handleToggleCrossWorkspace = () => {
    void onUpdatePolicy({
      ...policy,
      allowCrossWorkspaceRead: !policy.allowCrossWorkspaceRead,
    });
  };

  const handleOpenExport = () => {
    setConfigText(onBuildConfigJson());
    setConfigMode('export');
    setConfigNotice(null);
    setConfigOpen(true);
  };

  const handleOpenImport = () => {
    setConfigText('');
    setConfigMode('import');
    setConfigNotice(null);
    setConfigOpen(true);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(configText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setConfigNotice('剪贴板不可用，请点击下载 JSON');
    }
  };

  const handleImport = async () => {
    const res = await onImportConfigJson(configText);
    setConfigNotice(res.message);
    if (res.ok) {
      setTimeout(() => setConfigOpen(false), 800);
    }
  };

  return (
    <div data-testid="studio-permissions-panel" className="space-y-3">
      {/* Header Banner */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-[13.5px] font-extrabold text-[var(--text)] truncate">
                内置 Agent 权限守卫 · {workspace.name}
              </h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                权限按空间严格隔离；禁用工具会从提示词与执行引擎中物理移除
              </p>
            </div>
          </div>
          <span className="shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--tone-good-border)] bg-[var(--tone-good-bg)] px-2 py-0.5 text-[10px] font-mono font-bold text-[var(--tone-good-text)]">
            <ShieldCheck className="w-3 h-3" />
            FAIL-CLOSED
          </span>
        </div>

        {/* 4 Risk Tiers */}
        <div className="space-y-2 pt-1">
          {TIERS.map((tier) => {
            const meta = PERMISSION_TIER_META[tier];
            const current = policy.tiers[tier];
            return (
              <div
                key={tier}
                data-testid={`perm-tier-row-${tier}`}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-2.5 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[12px] font-bold text-[var(--text)]">{meta.label}</div>
                    <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                      {meta.description}
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {DECISIONS.map((d) => {
                    const active = current === d.id;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        data-testid={`perm-tier-${tier}-${d.id}`}
                        aria-pressed={active}
                        onClick={() => handleSetTier(tier, d.id)}
                        className={`rounded-lg border py-1.5 text-[11px] font-bold transition-all active:scale-95 ${
                          active
                            ? d.activeClass
                            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {d.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Cross-Workspace Isolation Toggle */}
        <div className="pt-2 border-t border-[var(--border)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--text)]">
              <Lock className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>允许跨空间只读检索</span>
            </div>
            <p className="text-[10.5px] text-[var(--text-muted)] leading-snug">
              默认关闭。即使开启，跨空间读取仍需人工确认，跨空间写入永远禁止。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={policy.allowCrossWorkspaceRead}
            data-testid="perm-cross-workspace-toggle"
            onClick={handleToggleCrossWorkspace}
            className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-mono font-bold border transition-all active:scale-95 ${
              policy.allowCrossWorkspaceRead
                ? 'border-[var(--tone-warn-border)] bg-[var(--tone-warn-bg)] text-[var(--tone-warn-text)]'
                : 'border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--text-muted)]'
            }`}
          >
            {policy.allowCrossWorkspaceRead ? '已开启(需确认)' : '已隔离'}
          </button>
        </div>
      </div>

      {/* Workspace Portable Config JSON (Zero Secrets) */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 text-[12.5px] font-bold text-[var(--text)]">
            <FileJson className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span>空间配置导出 / 导入（零密钥脱敏）</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="perm-export-config-btn"
              onClick={handleOpenExport}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)]"
            >
              <Download className="w-3 h-3" />
              <span>导出配置</span>
            </button>
            <button
              type="button"
              data-testid="perm-import-config-btn"
              onClick={handleOpenImport}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)]"
            >
              <Upload className="w-3 h-3" />
              <span>导入配置</span>
            </button>
          </div>
        </div>

        {configOpen && (
          <div className="space-y-2 pt-1">
            <textarea
              data-testid="perm-config-textarea"
              value={configText}
              onChange={(e) => setConfigText(e.target.value)}
              readOnly={configMode === 'export'}
              rows={6}
              placeholder="粘贴 paperpulse-workspace-config/v1 JSON 配置..."
              className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg)] p-2.5 font-mono text-[10.5px] text-[var(--text)]"
            />
            {configNotice && <p className="text-[11px] text-[var(--accent-text)]">{configNotice}</p>}
            <div className="flex items-center justify-end gap-1.5">
              {configMode === 'export' ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1 text-[11px] font-semibold"
                  >
                    {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copied ? '已复制' : '复制'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDownloadConfigJson(configText)}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-[11px] font-bold text-[#05101a]"
                  >
                    <Download className="w-3 h-3" />
                    <span>下载 JSON</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  data-testid="perm-config-apply-btn"
                  onClick={() => void handleImport()}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-[11px] font-bold text-[#05101a]"
                >
                  <span>应用至当前空间</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Audit Log Viewer */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12.5px] font-bold text-[var(--text)]">
            <ShieldAlert className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span>本空间 Agent 操作审计日志（近 {auditLogs.length} 条）</span>
          </div>
        </div>

        {auditLogs.length === 0 ? (
          <p
            data-testid="agent-audit-empty"
            className="rounded-xl border border-dashed border-[var(--border)] py-5 text-center text-[11.5px] text-[var(--text-muted)]"
          >
            当前空间暂无 Agent 工具调用记录
          </p>
        ) : (
          <div data-testid="agent-audit-log-list" className="space-y-1.5 max-h-80 overflow-y-auto">
            {auditLogs.map((log) => {
              const badge = AUDIT_DECISION_BADGE[log.decision];
              const patchId = log.undoPatchId ?? null;
              const undone = patchId ? Boolean(undonePatchIds[patchId]) : false;
              const timeStr = new Date(log.createdAt).toLocaleTimeString('zh-CN', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              });
              return (
                <div
                  key={log.id}
                  data-testid="agent-audit-log-item"
                  data-decision={log.decision}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/55 px-2.5 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[9.5px] font-mono font-bold ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="font-mono text-[11px] font-bold text-[var(--text)] truncate">
                        {log.tool}:{log.action}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                      {log.tier} · {timeStr}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] text-[var(--text-secondary)] truncate">
                      {log.argsSummary || '无参数'}
                    </p>
                    {patchId &&
                      (undone ? (
                        <span className="shrink-0 text-[10px] font-mono text-emerald-400">
                          已撤销
                        </span>
                      ) : (
                        <button
                          type="button"
                          data-testid="audit-undo-btn"
                          onClick={() => void onUndoAuditPatch(patchId)}
                          className="shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          <span>撤销</span>
                        </button>
                      ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
