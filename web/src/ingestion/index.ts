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
  clearIngestionReports,
  createDefaultIngestionTransport,
  getLastIngestionReport,
  importLocalFileBytes,
  importSourceFromInput,
  ingestPaperFullText,
  recordIngestionReport,
  type IngestPaperOptions,
  type LocalFileImportInput,
} from './ingestionEngine';
