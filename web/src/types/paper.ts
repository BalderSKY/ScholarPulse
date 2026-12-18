export interface StudyCard {
  one_liner_zh: string;
  pain_point: string;
  core_method: string[];
  key_results: string;
  limitations: string;
  why_read: string;
}

export type IntelItemType = 'paper' | 'repo' | 'blog' | 'discussion';

export interface ScoreBreakdown {
  total: number;
  resonance: number;
  popularity: number;
  topic_match: number;
  freshness: number;
  authority: number;
  llm_score?: number | null;
  why_recommended?: string | null;
}

export interface RankingWeights {
  resonance: number;
  popularity: number;
  topic_match: number;
  freshness: number;
  authority: number;
}

export type RankingPresetId = 'balanced' | 'resonance' | 'academic' | 'opensource' | 'custom';

export interface PaperMetrics {
  upvotes: number;
  github_stars: number;
  relevance_score: number;
  citations?: number;
  hn_points?: number;
  comments?: number;
  source_count?: number;
}

export interface PaperLinks {
  hf_url: string | null;
  arxiv_url: string | null;
  pdf_url: string | null;
  github_repo: string | null;
  project_page: string | null;
  primary_url?: string | null;
  discussion_url?: string | null;
}

export type DisciplineId = 'ai-cs' | 'medicine' | 'github-radar';

export type RepoCategory =
  | 'math_formal'
  | 'paper_code'
  | 'ai_system'
  | 'devtools'
  | 'science'
  | 'general';

export interface RepoIntelCard {
  full_name: string;
  language?: string | null;
  license?: string | null;
  stars: number;
  forks: number;
  stars_delta?: number | null;
  delta_window?: 'daily' | 'weekly' | 'monthly' | null;
  category: RepoCategory;
  homepage?: string | null;
  arxiv_url?: string | null;
  paper_url?: string | null;
  has_lean_blueprint?: boolean;
  topics?: string[];
}

export type ClinicalStudyDesign =
  | 'rct'
  | 'meta_analysis'
  | 'guideline'
  | 'cohort'
  | 'case_control'
  | 'case_report'
  | 'basic_science'
  | 'preprint'
  | 'review'
  | 'other';

export type EvidenceLevel = 'I' | 'II' | 'III' | 'IV' | 'V' | 'basic' | 'preprint';

export interface ClinicalPico {
  population: string;
  intervention: string;
  comparator: string;
  outcome: string;
}

export interface ClinicalEvidenceCard {
  study_design: ClinicalStudyDesign;
  evidence_level: EvidenceLevel;
  sample_size: string | null;
  primary_endpoint: string | null;
  pico: ClinicalPico;
  clinical_takeaway: string;
  card_variant: 'clinical' | 'basic_science';
}

export interface BiomedicalIdentifiers {
  pmid?: string | null;
  pmcid?: string | null;
  doi?: string | null;
}

export type ContentSource =
  | 'hf_md'
  | 'arxiv_html'
  | 'ar5iv_html'
  | 'arxiv_tex'
  | 'pdf_extracted'
  | 'abstract_only'
  | 'github_readme'
  | 'web_article'
  | 'rss_summary'
  | 'pmc_oa_fulltext'
  | 'pubmed_abstract';
export type EnrichmentSource = 'llm' | 'fallback';

export interface PaperItem {
  id: string;
  date: string;
  discipline?: DisciplineId;
  item_type?: IntelItemType;
  sources?: string[];
  source_label?: string;
  journal?: string | null;
  open_access?: boolean;
  identifiers?: BiomedicalIdentifiers;
  mesh_terms?: string[];
  clinical_card?: ClinicalEvidenceCard | null;
  repo_card?: RepoIntelCard | null;
  score_breakdown?: ScoreBreakdown;
  title_en: string;
  title_zh: string;
  authors: string[];
  published_at: string | null;
  metrics: PaperMetrics;
  links: PaperLinks;
  tags: string[];
  hf_ai_summary: string | null;
  study_card: StudyCard;
  content_source: ContentSource;
  content_path: string;
  enrichment_source?: EnrichmentSource;
}

export interface IndexPaperSummary {
  id: string;
  date: string;
  discipline?: DisciplineId;
  item_type?: IntelItemType;
  sources?: string[];
  source_label?: string;
  journal?: string | null;
  open_access?: boolean;
  identifiers?: BiomedicalIdentifiers;
  mesh_terms?: string[];
  clinical_card?: ClinicalEvidenceCard | null;
  repo_card?: RepoIntelCard | null;
  score_breakdown?: ScoreBreakdown;
  title_en: string;
  title_zh: string;
  authors: string[];
  published_at: string | null;
  metrics: PaperMetrics;
  links: PaperLinks;
  tags: string[];
  one_liner_zh: string;
  content_source: ContentSource;
  content_path: string;
  enrichment_source?: EnrichmentSource;
}

export interface DailyBundle {
  date: string;
  generated_at: string;
  papers: PaperItem[];
}

export interface IndexManifest {
  updated_at: string;
  available_dates: string[];
  recent_papers: IndexPaperSummary[];
}

export type ReaderTheme = 'tactical' | 'light' | 'sepia' | 'oled';
export type ReaderFontSize = 'S' | 'M' | 'L';
export type TtsRate = 1 | 1.25 | 1.5;
export type BilingualMode = 'original' | 'bilingual' | 'zh';
export type TranslationEngine = 'free_nmt' | 'deepl' | 'byok';
export type AppLanguage = 'zh' | 'en';

export interface ReaderPreferences {
  theme: ReaderTheme;
  fontSize: ReaderFontSize;
  ttsRate: TtsRate;
  bilingualMode: BilingualMode;
  translationEngine: TranslationEngine;
  language?: AppLanguage;
  translateFeedTitles?: boolean;
  rankingPreset?: RankingPresetId;
  rankingWeights?: RankingWeights;
}

export interface ByokSettings {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
}

export type SavedApiProfilesMap = Record<string, ByokSettings>;

export interface DeepLSettings {
  apiKey: string;
}

export interface GitHubTokenSettings {
  token: string;
}

export type PushChannelKind =
  | 'local_device'
  | 'ntfy'
  | 'bark'
  | 'feishu'
  | 'dingtalk'
  | 'wecom'
  | 'webhook';

export interface DailyPushSettings {
  enabled: boolean;
  /** Local wall-clock time in 24h "HH:MM" format, e.g. "08:30" */
  time: string;
  /** Optional second evening briefing slot "HH:MM" or null */
  secondTime: string | null;
  includeWeekends: boolean;
  /** Target workspace ID or "all" */
  workspaceId: string;
  minScore: number;
  maxItems: number;
  localNotificationEnabled: boolean;
  ntfyUrl: string;
  ntfyToken: string;
  barkUrl: string;
  feishuWebhookUrl: string;
  feishuSecret: string;
  dingtalkWebhookUrl: string;
  dingtalkSecret: string;
  wecomWebhookUrl: string;
  customWebhookUrl: string;
  customWebhookSecret: string;
  pwaBaseUrl: string;
  lastPushedAt: number | null;
  lastPushedDay: string | null;
}

export interface DataSourceSettings {
  remoteBaseUrl: string;
  preferLiveHf: boolean;
  lastSyncedAt: number | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  model?: string;
  mode?: 'stream_chat' | 'react_byok' | 'lite_offline';
  createdAt: number;
}

// Legacy v1/v2 Learning Map types (kept for backup migration compatibility)
export type LearningStage = 'foundation' | 'core' | 'frontier';

export interface LearningMapNode {
  id: string;
  title_zh: string;
  title_en: string;
  stage: LearningStage;
  paperId: string | null;
  summary: string;
  why_here: string;
  tags: string[];
  year?: string;
  externalUrl?: string;
}

export interface LearningMapEdge {
  from: string;
  to: string;
  label?: string;
}

export interface LearningMapRecord {
  id: string;
  topic: string;
  mode: 'local' | 'byok';
  nodes: LearningMapNode[];
  edges: LearningMapEdge[];
  masteredNodeIds: string[];
  createdAt: number;
  updatedAt: number;
}

// v2 Prerequisite Knowledge Tree types
export type KnowledgeNodeType = 'target' | 'concept' | 'paper';
export type VerificationStatus = 'local' | 'verified' | 'unverified' | 'concept';
export type DependencyRelation =
  | 'builds_on'
  | 'requires_math'
  | 'extends_method'
  | 'replaces_bottleneck'
  | 'evaluates_on';

export interface KnowledgeNode {
  id: string;
  type: KnowledgeNodeType;
  depth: number;
  title_zh: string;
  title_en: string;
  summary: string;
  prerequisite_why: string;
  key_formula?: string | null;
  self_check_question?: string | null;
  tags: string[];
  year?: string | null;
  arxivId?: string | null;
  localPaperId?: string | null;
  citationCount?: number | null;
  verificationStatus: VerificationStatus;
  externalUrl?: string | null;
  expandedDepth?: boolean;
  cachedExplanation?: string | null;
}

export interface KnowledgeEdge {
  from: string;
  to: string;
  relation: DependencyRelation;
  label: string;
  causal_note: string;
}

export interface AgentStepLog {
  step: 'anatomy' | 'hypothesize' | 'verify' | 'synthesize' | 'expand';
  label: string;
  status: 'pending' | 'running' | 'done' | 'degraded' | 'error';
  detail?: string;
}

export interface KnowledgeTreeRecord {
  id: string;
  rootPaperId: string | null;
  topic: string;
  mode: 'agent_byok' | 'offline_anatomy';
  maxDepth: number;
  nodes: KnowledgeNode[];
  edges: KnowledgeEdge[];
  masteredNodeIds: string[];
  agentTrace: AgentStepLog[];
  createdAt: number;
  updatedAt: number;
}
