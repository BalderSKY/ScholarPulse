export * from './contracts';
export {
  clampFeedDate,
  diffIsoDays,
  getLocalIsoDate,
  isValidIsoDate,
  toLocalIsoDate,
} from './dateUtils';
export { createDefaultSources, createDefaultTopics } from './defaults';
export {
  BIOMEDICAL_RANKING_PRESETS,
  DISCIPLINE_PACKS,
  buildOnboardingBundle,
  createDefaultPermissionPolicy,
  getDisciplinePack,
} from './disciplinePacks';
export {
  JOURNAL_CATALOG,
  PUBMED_CARDIO_NEURO_AGGREGATE_QUERY,
  PUBMED_MEDAI_AGGREGATE_QUERY,
  PUBMED_ONCOLOGY_AGGREGATE_QUERY,
  PUBMED_Q1_AGGREGATE_QUERY,
  PUBMED_Q2_OA_AGGREGATE_QUERY,
  SOURCE_ACCESS_TIER_META,
  buildJournalTierImportBundle,
  buildOpenAccessImportBundle,
  classifySourceAccessTier,
  getJournalCatalog,
  getJournalSourceBySlug,
  type JournalCatalogEntry,
  type JournalTier,
  type SourceAccessTier,
} from './journalCatalog';
export {
  DEFAULT_WORKSPACE_ID,
  DexieWorkspaceRepository,
  InMemoryWorkspaceRepository,
  defaultWorkspaceRepository,
  getActiveWorkspaceId,
  setActiveWorkspaceId,
  subscribeActiveWorkspaceChanges,
  subscribeWorkspaceChanges,
} from './workspaceRepository';
export {
  DexieStudioRepository,
  InMemoryStudioRepository,
  defaultStudioRepository,
  getStudioRepositoryForWorkspace,
  subscribeStudioProfileChanges,
} from './studioRepository';
export {
  STUDY_DESIGN_META,
  extractClinicalEvidenceCard,
  type ClinicalCardExtractInput,
  type StudyDesignMeta,
} from './clinicalCard';
export {
  convertJatsXmlToMarkdown,
  fetchBiomedicalSource,
  fetchEuropePmcFullTextMarkdown,
  lookupBiomedicalPaper,
  parsePubMedEfetchXml,
} from './biomedicalFetcher';
export {
  REPO_CATEGORY_META,
  extractRepoIntelCard,
  fetchGitHubRadarSource,
  fetchGitHubRepoReadme,
  parseGitHubTrendingHtml,
  parseOssInsightTrendsJson,
  rewriteGithubRelativeMarkdownUrls,
  slugifyGitHubRepoId,
  type ParsedOssInsightRepo,
  type ParsedTrendingRepo,
  type RepoExtractInput,
} from './githubRadarFetcher';
export {
  AndroidNativeFeedHttpAdapter,
  BrowserDirectFeedHttpAdapter,
  createDefaultFeedHttpAdapter,
  createSourceFetchPipeline,
  parseRssOrAtomXml,
} from './sourceFetcher';
export { evaluateFeedWithProfile } from './personalization';
export {
  parseSourcesYamlToBundle,
  serializeProfileToSourcesYaml,
} from './sourcesYamlCodec';
export {
  DexieNotesRepository,
  InMemoryNotesRepository,
  defaultNotesRepository,
  getNotesRepositoryForWorkspace,
  subscribeNotesChanges,
} from './notesRepository';
export {
  exportNotesCollectionToObsidianMarkdown,
  extractHashtagsFromMarkdown,
  extractWikiLinksFromMarkdown,
  queryStructuredNotes,
} from './notesQuery';
export {
  AUTO_DONE_PROGRESS_PERCENT,
  DexieReadingRepository,
  InMemoryReadingRepository,
  MAX_SESSION_DURATION_SEC,
  MIN_SESSION_DURATION_SEC,
  defaultReadingRepository,
  getLocalTodayIsoDate,
  getReadingRepositoryForWorkspace,
  subscribeReadingChanges,
} from './readingRepository';
export {
  buildWeeklyResearchDigest,
  computeReadingAnalytics,
  listConsecutiveDaysEndingAt,
  shiftIsoDay,
} from './readingAnalytics';
export {
  DexieAgentAuditRepository,
  InMemoryAgentAuditRepository,
  PERMISSION_TIER_META,
  buildPermittedToolSet,
  defaultAgentAuditRepository,
  evaluateAgentToolPermission,
  exportWorkspaceConfigJson,
  parseWorkspaceConfigJson,
  resolveToolRiskTier,
  subscribeAuditLogChanges,
  type AgentAuditRepository,
  type PermissionEvaluation,
  type WorkspaceConfigExportBundle,
} from './agentPermissions';
export {
  clearStudioUndoRegistry,
  executeManageNotesTool,
  executeManageReadingTool,
  executeManageSourcesTool,
  executeManageTopicsTool,
  isStudioPatchUndone,
  registerLabUndoPatch,
  registerNotesUndoPatch,
  registerReadingUndoPatch,
  registerStudioUndoPatch,
  undoStudioPatchById,
} from './studioAgentTools';
export {
  ALL_CAPABILITY_NAMES,
  CAPABILITY_REGISTRY,
  extractNormalizedAction,
  getCapabilitySpec,
  normalizeCapabilityArgs,
  renderPermittedToolDocs,
  resolveCapabilityRiskTier,
  validateCapabilityArgs,
  type CapabilityValidationResult,
} from './capabilityRegistry';
export {
  DECLARATIVE_UI_PROMPT_GUIDE,
  sanitizeDeclarativeHttpUrl,
  sanitizeDeclarativeImageUrl,
  sanitizeDeclarativeUiBlocks,
  sanitizeSafeSvgColor,
} from './uiProtocol';
export {
  computeFlowLayout,
  computeMindmapLayout,
  escapeSvgXml,
  exportChartToSvgXml,
  exportFlowToSvgXml,
  exportMindmapToSvgXml,
  parseDeclarativeUiFence,
  parseMermaidFence,
  parseSafeSvgMarkup,
  serializeSvgCanvasToXml,
  type FlowLayoutEdge,
  type FlowLayoutNode,
  type FlowLayoutResult,
  type MindmapLayoutEdge,
  type MindmapLayoutNode,
  type MindmapLayoutResult,
} from './diagramParser';
export {
  extractImagesFromHtml,
  fetchWebImagesFromUrl,
  searchOpenWebImages,
} from './webImageFetcher';
export {
  LAB_MAX_CONDITIONS,
  LAB_MAX_SOURCE_ITEMS,
  LAB_MAX_VIEW_ITEMS,
  LAB_MAX_WORKFLOW_STEPS,
  LAB_RULE_DELTA_MAX,
  LAB_RULE_DELTA_MIN,
  applyFilterRankRulesToItem,
  evaluateLabCondition,
  evaluateViewWidgetBlocks,
  executeSourceRecipe,
  isSafeDotPath,
  matchesLabConditions,
  safeGetByDotPath,
  validateLabPayload,
  type AppliedLabRulesOutcome,
} from './labEngine';
export {
  DexieLabRepository,
  InMemoryLabRepository,
  defaultLabRepository,
  getLabRepositoryForWorkspace,
  subscribeLabChanges,
} from './labRepository';
export {
  compileToArxivQuery,
  compileToEuropePmcQuery,
  compileToGitHubQuery,
  compileToOpenAlexSearch,
  compileToPubMedQuery,
  computeImpactSortValue,
  countNewSubscriptionHits,
  extractPositiveTerms,
  matchesKeywordSubscription,
  parseKeywordQueryAst,
  tokenizeKeywordQuery,
  type QueryAstNode,
} from './keywordQueryEngine';
export {
  fetchPapersForKeywordSubscription,
  searchLiveAcrossSources,
  type KeywordFetchOptions,
  type KeywordFetchResult,
  type KeywordFetchSourceError,
} from './keywordLiveFetcher';
export {
  buildDeepResearchSynthesis,
  compileNaturalLanguageToSearchSpec,
  executeFederatedSearch,
  fetchCitationSnowball,
  type CitationSnowballResult,
  type DeepResearchMatrixRow,
  type DeepResearchSynthesis,
  type FederatedSearchHit,
  type FederatedSearchResult,
  type FederatedSearchSpec,
  type SearchSortMode,
} from './searchEngine';
