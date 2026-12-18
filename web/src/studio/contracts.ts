import type {
  DisciplineId,
  IndexPaperSummary,
  IntelItemType,
  PaperItem,
  RankingWeights,
  ReaderTheme,
  ScoreBreakdown,
} from '../types/paper';

/**
 * ============================================================================
 * HF PaperPulse Research Studio — Public Contracts (Interface-First)
 *
 * Architectural invariants enforced by `web/tests/studio.contract.test.ts`:
 *  1. `web/src/studio/*` MUST NOT import React, JSX, `pages/*`, or `components/*`.
 *  2. `web/src/components/studio/*` MUST NOT import `lib/db`, `DOMParser`, or raw `fetch`.
 *  3. Every persistence entity carries `SyncEntityMeta` (`createdAt`, `updatedAt`, `deletedAt`)
 *     so future cloud/Gist/WebDAV sync requires zero schema rewrites.
 * ============================================================================
 */

export interface SyncEntityMeta {
  id: string;
  createdAt: number;
  updatedAt: number;
  /** Soft-delete tombstone timestamp; null means active. */
  deletedAt: number | null;
}

export type StudioErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'DUPLICATE_ID'
  | 'CORS_BLOCKED'
  | 'SSRF_BLOCKED'
  | 'PERMISSION_DENIED'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'INVALID_FEED'
  | 'INVALID_YAML'
  | 'ABORTED';

export type StudioResult<T, E extends StudioErrorCode = StudioErrorCode> =
  | { ok: true; value: T }
  | { ok: false; code: E; message: string };

// ----------------------------------------------------------------------------
// 1. Intel Sources Domain Model
// ----------------------------------------------------------------------------

export type IntelSourceKind =
  | 'hf_daily'
  | 'arxiv_category'
  | 'github_query'
  | 'github_trending'
  | 'ossinsight_trends'
  | 'hacker_news'
  | 'rss_feed'
  | 'pubmed_query'
  | 'europe_pmc'
  | 'biorxiv_medrxiv';

export type IntelSourceConfigPayload =
  | { kind: 'hf_daily'; limit: number }
  | { kind: 'arxiv_category'; categories: string[]; maxResults: number }
  | { kind: 'github_query'; queries: string[]; lookbackDays: number; maxResults: number }
  | {
      kind: 'github_trending';
      since: 'daily' | 'weekly' | 'monthly';
      language: string;
      maxResults: number;
    }
  | {
      kind: 'ossinsight_trends';
      period: 'past_24_hours' | 'past_7_days' | 'past_28_days';
      language: string;
      maxResults: number;
    }
  | { kind: 'hacker_news'; minPoints: number; keywords: string[]; maxResults: number }
  | {
      kind: 'rss_feed';
      url: string;
      slug: string;
      itemType: Exclude<IntelItemType, 'repo'>;
      maxItems: number;
      discipline?: DisciplineId;
      journal?: string;
    }
  | {
      kind: 'pubmed_query';
      query: string;
      lookbackDays: number;
      maxResults: number;
    }
  | {
      kind: 'europe_pmc';
      query: string;
      openAccessOnly: boolean;
      maxResults: number;
    }
  | {
      kind: 'biorxiv_medrxiv';
      server: 'medrxiv' | 'biorxiv';
      categories: string[];
      lookbackDays: number;
      maxResults: number;
    };

export interface IntelSourceRecord extends SyncEntityMeta {
  /** Workspace scope ('ai-cs' | 'medicine' | custom project workspace id). */
  workspaceId?: string;
  name: string;
  kind: IntelSourceKind;
  enabled: boolean;
  /** Clamped strictly to [1.0, 10.0]. */
  authorityScore: number;
  builtIn: boolean;
  config: IntelSourceConfigPayload;
  lastFetchedAt: number | null;
  lastItemCount: number | null;
  lastError: string | null;
}

export interface SourceUpsertInput {
  id?: string;
  name: string;
  kind: IntelSourceKind;
  enabled?: boolean;
  authorityScore?: number;
  builtIn?: boolean;
  config: IntelSourceConfigPayload;
}

// ----------------------------------------------------------------------------
// 2. Topics & Interest Radar Domain Model
// ----------------------------------------------------------------------------

export type TopicPolarity = 'boost' | 'mute';
export type MuteBehavior = 'hide' | 'demote';
export type TopicColor = 'cyan' | 'emerald' | 'amber' | 'violet' | 'rose' | 'slate';

export interface InterestTopicRecord extends SyncEntityMeta {
  workspaceId?: string;
  label: string;
  /** Normalized lowercase non-empty matching terms (length >= 1). */
  keywords: string[];
  /** Optional Stork-style boolean expression (e.g. '"pressure injury" AND prone NOT pediatric'). */
  query?: string;
  /** Optional tracked authors / labs (e.g. ['Yann LeCun', 'Kaiming He']). */
  authors?: string[];
  /** Optional tracked journals / venues (e.g. ['NEJM', 'The Lancet', 'Nature Medicine']). */
  journals?: string[];
  /** When true, this subscription actively fetches live papers from PubMed/EuropePMC/arXiv/OpenAlex/GitHub. */
  liveFetch?: boolean;
  /** Last live fetch timestamp (epoch ms) for this keyword subscription. */
  lastFetchedAt?: number | null;
  /** Last time user viewed this keyword subscription (drives '+N 新' new-hit badge). */
  lastSeenAt?: number | null;
  /** Paper IDs discovered in the latest live fetch (capped to 40) for new-hit tracking. */
  lastFetchedIds?: string[];
  polarity: TopicPolarity;
  /** Boost weight clamped to [0.5, 5.0]; mute weight fixed at 0. */
  weight: number;
  /** Applies when polarity === 'mute'; defaults to 'hide'. */
  muteBehavior: MuteBehavior;
  color: TopicColor;
  pinned: boolean;
}

export interface TopicUpsertInput {
  id?: string;
  label: string;
  keywords: string[];
  query?: string;
  authors?: string[];
  journals?: string[];
  liveFetch?: boolean;
  lastFetchedAt?: number | null;
  lastSeenAt?: number | null;
  lastFetchedIds?: string[];
  polarity: TopicPolarity;
  weight?: number;
  muteBehavior?: MuteBehavior;
  color?: TopicColor;
  pinned?: boolean;
}

// ----------------------------------------------------------------------------
// 3. Profile Snapshot, Commands & Atomic Undo (Seam #1: StudioRepository)
// ----------------------------------------------------------------------------

export interface StudioProfileSnapshot {
  sources: IntelSourceRecord[];
  topics: InterestTopicRecord[];
  /** Monotonic counter incremented on every mutation or undo. */
  revision: number;
}

export interface StudioImportBundle {
  sources: SourceUpsertInput[];
  topics: TopicUpsertInput[];
  weights?: Partial<RankingWeights>;
}

export type StudioCommand =
  | { type: 'upsert_source'; input: SourceUpsertInput }
  | { type: 'toggle_source'; id: string; enabled: boolean }
  | { type: 'remove_source'; id: string }
  | { type: 'upsert_topic'; input: TopicUpsertInput }
  | { type: 'remove_topic'; id: string }
  | { type: 'import_bundle'; bundle: StudioImportBundle; mode: 'merge' | 'replace' };

export interface StudioUndoPatch {
  patchId: string;
  summary: string;
  createdAt: number;
  previousSources: IntelSourceRecord[];
  previousTopics: InterestTopicRecord[];
}

export interface StudioCommandReceipt {
  snapshot: StudioProfileSnapshot;
  affectedId: string | null;
  undoPatch: StudioUndoPatch;
}

/**
 * Seam #1: 4-method deep repository interface.
 * Real adapters:
 *  - `DexieStudioRepository` (production IndexedDB v4)
 *  - `InMemoryStudioRepository` (offline contract & agent tests)
 */
export interface StudioRepository {
  /** Idempotently seeds defaults on first boot; returns only active (deletedAt === null) rows. */
  loadProfile(): Promise<StudioProfileSnapshot>;
  /** Single transactional mutation pipeline guaranteeing validation + atomic StudioUndoPatch. */
  execute(command: StudioCommand): Promise<StudioResult<StudioCommandReceipt>>;
  /** Atomically rolls back to the snapshot captured before a command. */
  undo(patch: StudioUndoPatch): Promise<StudioResult<StudioProfileSnapshot>>;
  /** Lightweight telemetry update (does not emit an undo patch). */
  recordFetchTelemetry(
    sourceId: string,
    telemetry: { fetchedAt: number; itemCount: number | null; error: string | null },
  ): Promise<void>;
  /** Optional batched telemetry update to avoid per-source IDB write & re-render storms. */
  recordFetchTelemetryBatch?(
    entries: Array<{
      sourceId: string;
      fetchedAt: number;
      itemCount: number | null;
      error: string | null;
    }>,
  ): Promise<void>;
}

// ----------------------------------------------------------------------------
// 4. Live Source Fetching & Parsing (Seam #2: FeedHttpAdapter + SourceFetchPipeline)
// ----------------------------------------------------------------------------

export interface FeedHttpResponse {
  status: number;
  contentType: string;
  body: string;
}

/**
 * Seam #2: Transport seam for fetching public RSS/Atom/arXiv/GitHub/HN feeds.
 * Real adapters:
 *  - `AndroidNativeFeedHttpAdapter` (SSRF-hardened & GZIP-aware `/_feed_proxy`)
 *  - `BrowserDirectFeedHttpAdapter` (standard `fetch` with typed CORS classification)
 *  - `StubFeedHttpAdapter` (offline deterministic tests)
 */
export interface FeedHttpAdapter {
  readonly kind: 'android_proxy' | 'browser_direct' | 'stub';
  getText(
    url: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number; headers?: Record<string, string> },
  ): Promise<StudioResult<FeedHttpResponse>>;
}

export interface SourceFetchResult {
  sourceId: string;
  sourceLabel: string;
  fetchedAt: number;
  items: PaperItem[];
}

export interface SourceFetchBatchResult {
  succeeded: SourceFetchResult[];
  failed: Array<{
    sourceId: string;
    sourceName: string;
    code: StudioErrorCode;
    message: string;
  }>;
}

export interface SourceFetchPipeline {
  fetchOne(
    source: IntelSourceRecord,
    opts?: { signal?: AbortSignal; limit?: number; date?: string; githubToken?: string },
  ): Promise<StudioResult<SourceFetchResult>>;
  fetchAllEnabled(
    sources: IntelSourceRecord[],
    opts?: { signal?: AbortSignal; concurrency?: number; date?: string; githubToken?: string },
  ): Promise<SourceFetchBatchResult>;
}

// ----------------------------------------------------------------------------
// 5. Pure Personalization Engine Contract (Formula D)
// ----------------------------------------------------------------------------

export interface MatchedTopicBadge {
  id: string;
  label: string;
  color: TopicColor;
  weight: number;
}

export interface EvaluatedFeedItem {
  item: IndexPaperSummary;
  finalScore: number;
  effectiveBreakdown: ScoreBreakdown;
  matchedTopics: MatchedTopicBadge[];
  mutedBy: Array<{ id: string; label: string }>;
  demoted: boolean;
  labPinned?: boolean;
  matchedLabRules?: Array<{ id: string; name: string }>;
}

export interface EvaluatedFeedResult {
  items: EvaluatedFeedItem[];
  hiddenBySourceCount: number;
  hiddenByMuteCount: number;
  hiddenByLabCount?: number;
  labRuleErrors?: Array<{ extensionId: string; message: string }>;
  topicMatchCounts: Record<string, number>;
}

export interface EvaluateFeedOptions {
  /** Focus into a single boost topic (Topic Lens). */
  focusTopicId?: string | null;
  /** Temporarily bypass source-disabled filtering. */
  includeDisabledSources?: boolean;
  /** Temporarily reveal hidden muted items (still annotated with mutedBy). */
  includeHiddenMuted?: boolean;
  /** Optional active Experimental Lab filter/rank rules for current workspace. */
  labRules?: LabExtensionRecord[];
  /** Reference ISO date (YYYY-MM-DD) for deterministic age_days calculation. */
  referenceDate?: string;
}

// ----------------------------------------------------------------------------
// 6. Phase 2 — Structured Notes Studio Contracts (Seam #3: NotesRepository)
// ----------------------------------------------------------------------------

export type StructuredNoteKind = 'paper_note' | 'highlight' | 'topic_note';

export interface StructuredNoteRecord extends SyncEntityMeta {
  workspaceId?: string;
  kind: StructuredNoteKind;
  /** Bound paper/item ID for paper_note & highlight; always null for topic_note. */
  paperId: string | null;
  paperTitle?: string | null;
  /** Linked Research Studio topic IDs (InterestTopicRecord.id). */
  topicIds: string[];
  /** Normalized lowercase unique tags (explicit + auto-extracted #tags). */
  tags: string[];
  /** Auto-extracted [[paperId]] bidirectional references. */
  linkedPaperIds: string[];
  /** Original quoted excerpt (used by highlight cards). */
  quote?: string | null;
  quoteZh?: string | null;
  /** Paragraph block hash anchor for deduplicating quick-quotes. */
  blockHash?: string | null;
  title: string;
  bodyMarkdown: string;
  pinned: boolean;
}

/** Backwards-compatible alias for Phase 1 forward declaration. */
export type StructuredNoteContract = StructuredNoteRecord;

export interface NoteUpsertInput {
  id?: string;
  kind: StructuredNoteKind;
  paperId?: string | null;
  paperTitle?: string | null;
  topicIds?: string[];
  tags?: string[];
  quote?: string | null;
  quoteZh?: string | null;
  blockHash?: string | null;
  title?: string;
  bodyMarkdown: string;
  pinned?: boolean;
}

export interface NotesSnapshot {
  notes: StructuredNoteRecord[];
  revision: number;
}

export type NotesCommand =
  | { type: 'upsert_note'; input: NoteUpsertInput }
  | { type: 'remove_note'; id: string }
  | { type: 'toggle_pin'; id: string; pinned: boolean };

export interface NotesUndoPatch {
  patchId: string;
  summary: string;
  createdAt: number;
  previousNotes: StructuredNoteRecord[];
}

export interface NotesCommandReceipt {
  snapshot: NotesSnapshot;
  affectedId: string;
  undoPatch: NotesUndoPatch;
}

/**
 * Seam #3: 3-method deep repository interface for Structured Notes.
 * Real adapters:
 *  - `DexieNotesRepository` (production IndexedDB v5 + idempotent db.notes migration)
 *  - `InMemoryNotesRepository` (offline contract & agent tests)
 */
export interface NotesRepository {
  loadNotes(): Promise<NotesSnapshot>;
  execute(command: NotesCommand): Promise<StudioResult<NotesCommandReceipt>>;
  undo(patch: NotesUndoPatch): Promise<StudioResult<NotesSnapshot>>;
}

export interface NotesFilterOptions {
  query?: string;
  kind?: 'all' | StructuredNoteKind;
  tag?: string | null;
  topicId?: string | null;
  paperId?: string | null;
}

export interface NotesSearchSummary {
  items: StructuredNoteRecord[];
  allTags: Array<{ tag: string; count: number }>;
  backlinksByPaperId: Record<string, StructuredNoteRecord[]>;
}

// ----------------------------------------------------------------------------
// 7. Phase 3 — Reading Telemetry & Weekly Digest Contracts (Seam #4)
// ----------------------------------------------------------------------------

export type ReadingQueueStatus = 'inbox' | 'later' | 'reading' | 'done' | 'archived';

export interface ReadingQueueRecord extends SyncEntityMeta {
  workspaceId?: string;
  /** Primary key equals paperId (matches SyncEntityMeta.id). */
  paperId: string;
  title: string;
  date: string;
  tags: string[];
  status: ReadingQueueStatus;
  progressPercent: number;
  totalDurationSec: number;
  sessionCount: number;
  lastReadAt: number | null;
  finishedAt: number | null;
}

export interface ReadingSessionRecord extends SyncEntityMeta {
  workspaceId?: string;
  paperId: string;
  /** Local calendar date YYYY-MM-DD (avoids UTC midnight skew). */
  day: string;
  startedAt: number;
  endedAt: number;
  /** Clamped strictly to [1, 1800] seconds (30-min cap against sleep/clock jumps). */
  durationSec: number;
  maxProgressPercent: number;
}

/** Backwards-compatible alias for Phase 1 forward declaration. */
export type ReadingSessionContract = ReadingSessionRecord;

export interface ReadingSnapshot {
  queue: ReadingQueueRecord[];
  sessions: ReadingSessionRecord[];
  revision: number;
}

export type ReadingCommand =
  | {
      type: 'set_status';
      paperId: string;
      status: ReadingQueueStatus;
      meta?: { title?: string; date?: string; tags?: string[]; progressPercent?: number };
    }
  | {
      type: 'log_session';
      paperId: string;
      day: string;
      durationSec: number;
      progressPercent: number;
      meta?: { title?: string; date?: string; tags?: string[] };
    }
  | { type: 'remove_from_queue'; paperId: string };

export interface ReadingUndoPatch {
  patchId: string;
  summary: string;
  createdAt: number;
  previousQueue: ReadingQueueRecord[];
  previousSessions: ReadingSessionRecord[];
}

export interface ReadingCommandReceipt {
  snapshot: ReadingSnapshot;
  affectedPaperId: string;
  undoPatch: ReadingUndoPatch;
}

/**
 * Seam #4: 3-method deep repository interface for Reading Queue & Session Telemetry.
 * Real adapters:
 *  - `DexieReadingRepository` (production IndexedDB v5 + idempotent db.readStates migration)
 *  - `InMemoryReadingRepository` (offline contract & agent tests)
 */
export interface ReadingRepository {
  loadReading(): Promise<ReadingSnapshot>;
  execute(command: ReadingCommand): Promise<StudioResult<ReadingCommandReceipt>>;
  undo(patch: ReadingUndoPatch): Promise<StudioResult<ReadingSnapshot>>;
}

export interface DailyHeatmapCell {
  day: string;
  durationSec: number;
  sessionsCount: number;
  completedCount: number;
  intensity: 0 | 1 | 2 | 3 | 4;
}

export interface TopicTimeShare {
  topicId: string;
  label: string;
  durationSec: number;
  paperCount: number;
  percent: number;
}

export interface ReadingAnalyticsSummary {
  totalReadingSec: number;
  weeklyReadingSec: number;
  completedTotal: number;
  completedThisWeek: number;
  laterQueueCount: number;
  readingNowCount: number;
  streakDays: number;
  heatmap30d: DailyHeatmapCell[];
  topicBreakdown: TopicTimeShare[];
  backlogTopItems: ReadingQueueRecord[];
}

export interface WeeklyDigestResult {
  rangeLabel: string;
  markdown: string;
  stats: {
    completedCount: number;
    weeklyMinutes: number;
    notesCreatedCount: number;
    laterBacklogCount: number;
  };
}

// ----------------------------------------------------------------------------
// 8. v3.0 — Multi-Discipline Workspaces & Built-in Agent Permission Contracts
// ----------------------------------------------------------------------------

export type WorkspaceCardSchema = 'general' | 'clinical_ebm' | 'repo_intel';
export type WorkspaceIcon = 'cpu' | 'stethoscope' | 'flask' | 'book' | 'github';

export type PermissionRiskTier = 'L0_READ' | 'L1_UI' | 'L2_WRITE' | 'L3_HIGH_RISK';
export type PermissionDecision = 'allow' | 'ask' | 'deny';
export type AgentApprovalResolution = 'allow_once' | 'trust_workspace' | 'deny';

export interface AgentPermissionPolicy {
  tiers: Record<PermissionRiskTier, PermissionDecision>;
  /** Optional per-tool or 'tool:action' overrides. */
  toolOverrides: Record<string, PermissionDecision>;
  /** Strictly false by default: blocks any read/write outside active workspaceId. */
  allowCrossWorkspaceRead: boolean;
  allowedDomainsMode: 'pack_default' | 'strict_list';
  customAllowedDomains: string[];
}

export interface AgentApprovalRequest {
  requestId: string;
  workspaceId: string;
  workspaceName: string;
  tool: string;
  action: string;
  tier: PermissionRiskTier;
  summary: string;
  reason: string;
  targetDomain?: string;
}

export interface AgentAuditLogRecord {
  id: string;
  workspaceId: string;
  tool: string;
  action: string;
  tier: PermissionRiskTier;
  decision: 'allowed' | 'approved_once' | 'approved_trusted' | 'denied';
  argsSummary: string;
  undoPatchId?: string | null;
  createdAt: number;
}

export interface DisciplineOnboardingOption {
  id: string;
  label: string;
  description: string;
  pubmedQueryFragment?: string;
  preprintCategories?: string[];
  githubQueries?: string[];
  githubLanguages?: string[];
  defaultTopics: Array<{ label: string; keywords: string[]; weight: number }>;
  defaultRssSlugs?: string[];
}

export interface DisciplinePack {
  id: DisciplineId;
  label: string;
  shortLabel: string;
  defaultTheme: ReaderTheme;
  cardSchema: WorkspaceCardSchema;
  allowedSourceKinds: IntelSourceKind[];
  defaultRankingPreset: string;
  rankingDimensionLabels: {
    resonance: string;
    popularity: string;
    topic_match: string;
    freshness: string;
    authority: string;
  };
  onboardingOptions: DisciplineOnboardingOption[];
  agentSystemAddon: string;
  defaultAllowedFetchDomains: string[];
}

export interface WorkspaceRecord extends SyncEntityMeta {
  name: string;
  discipline: DisciplineId;
  icon: WorkspaceIcon;
  builtIn: boolean;
  onboardingCompleted: boolean;
  selectedSubfields: string[];
  rankingPreset: string;
  permissionPolicy: AgentPermissionPolicy;
}

export interface WorkspaceSnapshot {
  workspaces: WorkspaceRecord[];
  activeWorkspaceId: string;
  revision: number;
}

export type WorkspaceCommand =
  | {
      type: 'create_workspace';
      input: {
        name: string;
        discipline: DisciplineId;
        icon?: WorkspaceIcon;
      };
    }
  | {
      type: 'complete_onboarding';
      workspaceId: string;
      selectedSubfields: string[];
      rankingPreset?: string;
    }
  | {
      type: 'reopen_onboarding';
      workspaceId: string;
    }
  | {
      type: 'update_permissions';
      workspaceId: string;
      policy: AgentPermissionPolicy;
    }
  | {
      type: 'rename_workspace';
      workspaceId: string;
      name: string;
    }
  | {
      type: 'remove_workspace';
      workspaceId: string;
    };

export interface WorkspaceRepository {
  loadWorkspaces(): Promise<WorkspaceSnapshot>;
  execute(command: WorkspaceCommand): Promise<StudioResult<WorkspaceSnapshot>>;
}

// ----------------------------------------------------------------------------
// 9. Future Multi-Device Sync Seam (Pure Type Only)
// ----------------------------------------------------------------------------

/** Future multi-device sync seam (GitHub Gist / WebDAV / custom backend). */
export interface SyncTransportAdapter {
  readonly id: string;
  pullSince(cursor: string | null): Promise<StudioResult<{ cursor: string; changesJson: string }>>;
  pushDelta(cursor: string | null, changesJson: string): Promise<StudioResult<{ nextCursor: string }>>;
}

// ----------------------------------------------------------------------------
// 10. v3.3 — Capability Registry, Declarative UI Protocol & Experimental Lab
// ----------------------------------------------------------------------------

export type CapabilityDomain =
  | 'intel'
  | 'studio'
  | 'ui'
  | 'workspace'
  | 'settings'
  | 'lab';

export type CapabilityFieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'string_array'
  | 'object'
  | 'enum';

export interface CapabilityFieldSpec {
  name: string;
  type: CapabilityFieldType;
  required?: boolean;
  enumValues?: readonly string[];
  min?: number;
  max?: number;
  description: string;
}

export interface CapabilityActionSpec {
  /** Use 'execute' for single-action tools without an explicit `action` arg. */
  action: string;
  summary: string;
  riskTier: PermissionRiskTier;
  undoable: boolean;
  fields: readonly CapabilityFieldSpec[];
}

export interface CapabilitySpec {
  name: string;
  domain: CapabilityDomain;
  summary: string;
  defaultRiskTier: PermissionRiskTier;
  actions: readonly CapabilityActionSpec[];
}

// -- Declarative UI Protocol (10 safe whitelist blocks) --

export type DeclarativeUiTone = 'default' | 'good' | 'warn';
export type DeclarativeCalloutTone = 'info' | 'success' | 'warning';

export interface MetricGridBlock {
  type: 'metric_grid';
  title?: string;
  items: Array<{
    label: string;
    value: string;
    delta?: string;
    tone?: DeclarativeUiTone;
  }>;
}

export interface ComparisonTableBlock {
  type: 'comparison_table';
  title?: string;
  columns: string[];
  rows: Array<{
    paperId?: string;
    cells: string[];
  }>;
}

export interface PaperListBlock {
  type: 'paper_list';
  title?: string;
  items: Array<{
    paperId: string;
    title: string;
    badge?: string;
    subtitle?: string;
    score?: number;
  }>;
}

export interface CalloutCardBlock {
  type: 'callout_card';
  title: string;
  body: string;
  tone: DeclarativeCalloutTone;
  linkUrl?: string;
}

export interface ActionBarBlock {
  type: 'action_bar';
  title?: string;
  actions: Array<{
    label: string;
    kind: 'feed_control' | 'navigate' | 'run_workflow';
    payload: Record<string, unknown>;
  }>;
}

export interface MindmapNode {
  id: string;
  label: string;
  note?: string;
  tone?: DeclarativeUiTone;
  paperId?: string;
  children?: MindmapNode[];
}

export interface MindmapBlock {
  type: 'mindmap';
  title?: string;
  layout?: 'horizontal' | 'radial';
  root: MindmapNode;
}

export interface DiagramFlowNode {
  id: string;
  label: string;
  subtitle?: string;
  shape?: 'rect' | 'rounded' | 'diamond' | 'pill';
  tone?: DeclarativeUiTone;
  group?: string;
  paperId?: string;
}

export interface DiagramFlowEdge {
  from: string;
  to: string;
  label?: string;
  style?: 'solid' | 'dashed';
}

export interface DiagramFlowBlock {
  type: 'diagram_flow';
  title?: string;
  direction?: 'TB' | 'LR';
  nodes: DiagramFlowNode[];
  edges: DiagramFlowEdge[];
}

export interface ChartSeries {
  name: string;
  values: number[];
  color?: string;
}

export interface ChartBlock {
  type: 'chart';
  title?: string;
  chartType: 'bar' | 'line' | 'scatter';
  labels: string[];
  xAxisLabel?: string;
  yAxisLabel?: string;
  series: ChartSeries[];
}

export type SvgPrimitiveElement =
  | {
      tag: 'rect';
      x: number;
      y: number;
      width: number;
      height: number;
      rx?: number;
      fill?: string;
      stroke?: string;
      strokeWidth?: number;
      opacity?: number;
    }
  | {
      tag: 'circle';
      cx: number;
      cy: number;
      r: number;
      fill?: string;
      stroke?: string;
      strokeWidth?: number;
      opacity?: number;
    }
  | {
      tag: 'ellipse';
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      fill?: string;
      stroke?: string;
      strokeWidth?: number;
      opacity?: number;
    }
  | {
      tag: 'line';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      stroke?: string;
      strokeWidth?: number;
      strokeDasharray?: string;
      opacity?: number;
    }
  | {
      tag: 'polyline';
      points: string;
      fill?: string;
      stroke?: string;
      strokeWidth?: number;
      opacity?: number;
    }
  | {
      tag: 'polygon';
      points: string;
      fill?: string;
      stroke?: string;
      strokeWidth?: number;
      opacity?: number;
    }
  | {
      tag: 'path';
      d: string;
      fill?: string;
      stroke?: string;
      strokeWidth?: number;
      strokeDasharray?: string;
      opacity?: number;
    }
  | {
      tag: 'text';
      x: number;
      y: number;
      text: string;
      fontSize?: number;
      fontWeight?: 'normal' | 'bold';
      textAnchor?: 'start' | 'middle' | 'end';
      fill?: string;
      opacity?: number;
    };

export interface SvgCanvasBlock {
  type: 'svg_canvas';
  title?: string;
  caption?: string;
  width: number;
  height: number;
  background?: string;
  elements: SvgPrimitiveElement[];
}

export interface ImageGalleryItem {
  url: string;
  alt: string;
  caption?: string;
  sourceUrl?: string;
  sourceLabel?: string;
  width?: number;
  height?: number;
}

export interface ImageGalleryBlock {
  type: 'image_gallery';
  title?: string;
  items: ImageGalleryItem[];
}

export type DeclarativeUiBlock =
  | MetricGridBlock
  | ComparisonTableBlock
  | PaperListBlock
  | CalloutCardBlock
  | ActionBarBlock
  | MindmapBlock
  | DiagramFlowBlock
  | ChartBlock
  | SvgCanvasBlock
  | ImageGalleryBlock;

// -- Experimental Lab (4 polymorphic declarative extension kinds) --

export type LabExtensionKind =
  | 'filter_rank_rule'
  | 'view_widget'
  | 'source_recipe'
  | 'workflow_macro';

export type LabPinTarget = 'none' | 'feed_top' | 'studio_lab';

export type LabConditionField =
  | 'title'
  | 'tags'
  | 'item_type'
  | 'sources'
  | 'score'
  | 'age_days'
  | 'has_code'
  | 'is_open_access'
  | 'evidence_level'
  | 'study_design'
  | 'github_stars'
  | 'stars_per_day'
  | 'language';

export type LabConditionOp =
  | 'contains'
  | 'not_contains'
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in';

export interface LabCondition {
  field: LabConditionField;
  op: LabConditionOp;
  value: string | number | boolean | string[];
}

export interface LabFilterRankRulePayload {
  kind: 'filter_rank_rule';
  match: 'all' | 'any';
  conditions: LabCondition[];
  action: 'hide' | 'boost' | 'demote' | 'pin_top';
  /** Score delta clamped to [-3, +3] for boost/demote. */
  delta?: number;
}

export interface LabViewWidgetPayload {
  kind: 'view_widget';
  mode: 'static_blocks' | 'live_query';
  blocks?: DeclarativeUiBlock[];
  liveQuery?: {
    match: 'all' | 'any';
    conditions: LabCondition[];
    sortBy: 'score' | 'date' | 'stars';
    limit: number;
    layout: 'metric_grid' | 'comparison_table' | 'paper_list';
    title?: string;
  };
}

export interface LabSourceRecipePayload {
  kind: 'source_recipe';
  endpointUrl: string;
  format: 'json_api' | 'rss_atom';
  /** Dot-separated path into JSON payload (e.g. 'data.items'). Ignored for rss_atom. */
  itemsPath?: string;
  fieldMap?: {
    id: string;
    title: string;
    url: string;
    summary?: string;
    date?: string;
    tags?: string;
  };
  itemType: IntelItemType;
  maxItems: number;
  authorityScore: number;
}

export interface WorkflowMacroStep {
  id: string;
  label: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface LabWorkflowMacroPayload {
  kind: 'workflow_macro';
  steps: WorkflowMacroStep[];
}

export type LabExtensionPayload =
  | LabFilterRankRulePayload
  | LabViewWidgetPayload
  | LabSourceRecipePayload
  | LabWorkflowMacroPayload;

export interface LabExtensionVersionSnapshot {
  version: number;
  savedAt: string;
  note: string;
  payload: LabExtensionPayload;
}

export interface LabCircuitBreakerState {
  consecutiveErrors: number;
  lastError: string | null;
  lastRunAt: string | null;
  trippedAt: string | null;
}

export interface LabExtensionRecord extends SyncEntityMeta {
  workspaceId: string;
  kind: LabExtensionKind;
  name: string;
  description: string;
  enabled: boolean;
  pinnedTo: LabPinTarget;
  version: number;
  history: LabExtensionVersionSnapshot[];
  payload: LabExtensionPayload;
  circuitBreaker: LabCircuitBreakerState;
}

export interface LabExtensionUpsertInput {
  id?: string;
  name: string;
  description?: string;
  enabled?: boolean;
  pinnedTo?: LabPinTarget;
  note?: string;
  payload: LabExtensionPayload;
}

export interface LabSnapshot {
  extensions: LabExtensionRecord[];
  revision: number;
}

export type LabCommand =
  | { type: 'upsert_extension'; input: LabExtensionUpsertInput }
  | { type: 'toggle_extension'; id: string; enabled: boolean }
  | { type: 'pin_extension'; id: string; pinnedTo: LabPinTarget }
  | { type: 'rollback_extension'; id: string; targetVersion?: number }
  | { type: 'reset_circuit_breaker'; id: string }
  | { type: 'record_run_result'; id: string; ok: boolean; error?: string }
  | { type: 'remove_extension'; id: string };

export interface LabUndoPatch {
  patchId: string;
  summary: string;
  createdAt: number;
  previousExtensions: LabExtensionRecord[];
}

export interface LabCommandReceipt {
  snapshot: LabSnapshot;
  affectedId: string;
  undoPatch: LabUndoPatch;
}

/**
 * Seam #5: 3-method deep repository interface for Experimental Lab extensions.
 * Real adapters:
 *  - `DexieLabRepository` (production IndexedDB v7, isolated by workspaceId)
 *  - `InMemoryLabRepository` (offline contract & agent tests)
 */
export interface LabRepository {
  loadLab(): Promise<LabSnapshot>;
  execute(command: LabCommand): Promise<StudioResult<LabCommandReceipt>>;
  undo(patch: LabUndoPatch): Promise<StudioResult<LabSnapshot>>;
}
