export {
  SOURCE_KIND_LABELS,
  STRATEGY_LABELS,
  type HtmlProbeMetadata,
  type ImportedSourceResult,
  type IngestionOutcome,
  type IngestionStrategyId,
  type IngestionTransport,
  type OaDiscoveryResult,
  type SourceIdentifiers,
  type SourceKind,
  type SourceProfile,
  type StrategyAttempt,
  type TextFetchResult,
} from './contracts';

export {
  analyzePaperSource,
  analyzeRawSourceInput,
  normalizeArxivId,
  normalizeDoi,
  normalizePmcid,
  normalizePmid,
} from './sourceAnalyzer';

export {
  discoverLegalOaMirrors,
  probeHtmlDocument,
  reconstructOpenAlexAbstract,
} from './oaDiscovery';

export {
  buildLegalOaMirrorSites,
  type LegalOaMirrorBundle,
  type OaMirrorRegion,
  type OaMirrorSiteLink,
} from './oaMirrors';

export {
  createDefaultAggregatorConfig,
  DEFAULT_AGGREGATOR_ORDER,
  FULLTEXT_AGGREGATOR_CATALOG,
  getAggregatorsForDiscipline,
  getAggregatorDescriptor,
  getFullTextAggregatorConfig,
  IN_APP_CAPABLE_AGGREGATORS,
  isAggregatorActive,
  normalizeAggregatorConfig,
  resetFullTextAggregatorConfig,
  resolveAggregatorPriority,
  saveFullTextAggregatorConfig,
  subscribeAggregatorConfigChanges,
  type AggregatorCapabilityKind,
  type AggregatorSelectionMode,
  type FullTextAggregatorConfig,
  type FullTextAggregatorDescriptor,
  type FullTextAggregatorId,
} from './aggregatorConfig';

export {
  clearIngestionReports,
  createDefaultIngestionTransport,
  formatStructuredTextToNativeMarkdown,
  getLastIngestionReport,
  importLocalFileBytes,
  importSourceFromInput,
  ingestPaperFullText,
  recordIngestionReport,
  type IngestPaperOptions,
  type LocalFileImportInput,
} from './ingestionEngine';
