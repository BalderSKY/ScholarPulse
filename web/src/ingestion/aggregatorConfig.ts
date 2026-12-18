import type { DisciplineId } from '../types/paper';

export type FullTextAggregatorId =
  | 'europe_pmc'
  | 'openalex'
  | 'unpaywall'
  | 'semantic_scholar'
  | 'core'
  | 'arxiv'
  | 'cshl_preprints'
  | 'chinaxiv'
  | 'pubscholar'
  | 'nsfc_or'
  | 'sinomed';

export type AggregatorSelectionMode = 'auto_best' | 'custom';

export type AggregatorCapabilityKind = 'in_app_api' | 'in_app_probe' | 'external_index';

export interface FullTextAggregatorDescriptor {
  id: FullTextAggregatorId;
  name: string;
  nameEn: string;
  region: 'intl' | 'cn';
  capability: AggregatorCapabilityKind;
  badgeZh: string;
  badgeEn: string;
  descZh: string;
  descEn: string;
  domains: readonly DisciplineId[];
  defaultEnabled: boolean;
}

export const FULLTEXT_AGGREGATOR_CATALOG: readonly FullTextAggregatorDescriptor[] = [
  {
    id: 'europe_pmc',
    name: 'Europe PMC',
    nameEn: 'Europe PMC',
    region: 'intl',
    capability: 'in_app_api',
    badgeZh: 'App内XML/PDF',
    badgeEn: 'In-App XML/PDF',
    descZh: 'PMC 欧洲镜像与医学开源全文，优先直拉结构化 JATS XML 与免费 PDF',
    descEn: 'European PMC mirror with structured JATS XML & OA PDF extraction',
    domains: ['medicine'],
    defaultEnabled: true,
  },
  {
    id: 'openalex',
    name: 'OpenAlex',
    nameEn: 'OpenAlex',
    region: 'intl',
    capability: 'in_app_api',
    badgeZh: 'App内反查PDF',
    badgeEn: 'In-App OA PDF',
    descZh: '2.5 亿开源学术图谱，按 DOI/PMID/标题自动反查合法免费 PDF',
    descEn: '250M+ open scholarly graph locating legal OA PDFs by DOI/PMID/title',
    domains: ['ai-cs', 'medicine', 'github-radar'],
    defaultEnabled: true,
  },
  {
    id: 'unpaywall',
    name: 'Unpaywall',
    nameEn: 'Unpaywall',
    region: 'intl',
    capability: 'in_app_api',
    badgeZh: 'App内DOI反查',
    badgeEn: 'In-App DOI OA',
    descZh: '通过 DOI 合法抓取高校机构知识库与期刊网站的免费开源 PDF',
    descEn: 'Finds legal institutional repository & journal OA PDFs via DOI',
    domains: ['ai-cs', 'medicine'],
    defaultEnabled: true,
  },
  {
    id: 'semantic_scholar',
    name: 'Semantic Scholar',
    nameEn: 'Semantic Scholar',
    region: 'intl',
    capability: 'in_app_api',
    badgeZh: 'App内PDF/关联',
    badgeEn: 'In-App Graph',
    descZh: 'S2 学术图谱关联 arXiv / PMC ID 并提取开放 PDF',
    descEn: 'Resolves arXiv/PMC cross-IDs and openAccessPdf links in-app',
    domains: ['ai-cs', 'medicine', 'github-radar'],
    defaultEnabled: true,
  },
  {
    id: 'core',
    name: 'CORE (core.ac.uk)',
    nameEn: 'CORE (core.ac.uk)',
    region: 'intl',
    capability: 'in_app_api',
    badgeZh: 'App内机构库',
    badgeEn: 'In-App Repo',
    descZh: '全球最大开放获取论文聚合引擎，自动拉取高校与研究机构开源 PDF/全文',
    descEn: 'Global open-access repository aggregator for PDF & full text',
    domains: ['ai-cs', 'medicine'],
    defaultEnabled: true,
  },
  {
    id: 'arxiv',
    name: 'arXiv / ar5iv',
    nameEn: 'arXiv / ar5iv',
    region: 'intl',
    capability: 'in_app_api',
    badgeZh: 'App内TeX/HTML',
    badgeEn: 'In-App TeX/HTML',
    descZh: '优先抓取 ar5iv 网页全文、LaTeX 源码包或直解析 PDF',
    descEn: 'Fetches ar5iv HTML, LaTeX source archives, or direct PDF in-app',
    domains: ['ai-cs', 'github-radar'],
    defaultEnabled: true,
  },
  {
    id: 'cshl_preprints',
    name: 'medRxiv / bioRxiv',
    nameEn: 'medRxiv / bioRxiv',
    region: 'intl',
    capability: 'in_app_api',
    badgeZh: 'App内XML',
    badgeEn: 'In-App XML',
    descZh: '直连 CSHL 官方 API 提取临床与基础医学预印本 JATS XML 全文',
    descEn: 'Fetches clinical & life-science preprint JATS XML via official API',
    domains: ['medicine'],
    defaultEnabled: true,
  },
  {
    id: 'chinaxiv',
    name: 'ChinaXiv（中科院预印本）',
    nameEn: 'ChinaXiv (CAS)',
    region: 'cn',
    capability: 'in_app_probe',
    badgeZh: 'App内尝试PDF',
    badgeEn: 'In-App Probe',
    descZh: '国内主流科技与医药卫生预印本，支持 App 内探测开放 PDF 全文',
    descEn: 'CAS open preprints incl. medicine; probes open PDFs in-app',
    domains: ['ai-cs', 'medicine'],
    defaultEnabled: true,
  },
  {
    id: 'pubscholar',
    name: 'PubScholar（中科院公益）',
    nameEn: 'PubScholar (CAS)',
    region: 'cn',
    capability: 'external_index',
    badgeZh: '公益检索兜底',
    badgeEn: 'CN OA Index',
    descZh: '中科院文献情报中心公益学术平台，未命中直抓时一键复制词直达',
    descEn: 'CAS public scholarly platform for Chinese & international OA papers',
    domains: ['ai-cs', 'medicine'],
    defaultEnabled: true,
  },
  {
    id: 'nsfc_or',
    name: 'NSFC-OR（国自然知识库）',
    nameEn: 'NSFC-OR',
    region: 'cn',
    capability: 'external_index',
    badgeZh: '基金开源兜底',
    badgeEn: 'NSFC OA',
    descZh: '国家自然科学基金资助成果基础研究知识库（ir.nsfc.gov.cn）',
    descEn: 'National Natural Science Foundation open research repository',
    domains: ['ai-cs', 'medicine'],
    defaultEnabled: true,
  },
  {
    id: 'sinomed',
    name: 'SinoMed（中国生物医学）',
    nameEn: 'SinoMed',
    region: 'cn',
    capability: 'external_index',
    badgeZh: '中文医学题录',
    badgeEn: 'CN Biomed',
    descZh: '医科院中国生物医学文献服务系统，用于中文医学题录与 OA 检索',
    descEn: 'CAMS Chinese biomedical literature service',
    domains: ['medicine'],
    defaultEnabled: true,
  },
] as const;

export function getAggregatorsForDiscipline(
  discipline: DisciplineId,
): readonly FullTextAggregatorDescriptor[] {
  return FULLTEXT_AGGREGATOR_CATALOG.filter((item) => item.domains.includes(discipline));
}

export const DEFAULT_AGGREGATOR_ORDER: FullTextAggregatorId[] = FULLTEXT_AGGREGATOR_CATALOG.map(
  (item) => item.id,
);

export const IN_APP_CAPABLE_AGGREGATORS: FullTextAggregatorId[] = FULLTEXT_AGGREGATOR_CATALOG.filter(
  (item) => item.capability !== 'external_index',
).map((item) => item.id);

export interface FullTextAggregatorConfig {
  /** 'auto_best' (default) lets ScholarPulse pick the fastest/highest-fidelity source automatically. */
  mode: AggregatorSelectionMode;
  /** Per-aggregator enabled switches (honored in both auto_best and custom modes; auto_best defaults all true). */
  enabled: Record<FullTextAggregatorId, boolean>;
  /** Priority order used when trying OA PDFs & choosing primary in-app source. */
  priorityOrder: FullTextAggregatorId[];
  /** Optional free CORE API v3 key for higher CORE institutional repository quota. */
  coreApiKey?: string;
}

const STORAGE_KEY = 'scholarpulse.fulltext_aggregator_config.v1';

const listeners = new Set<(cfg: FullTextAggregatorConfig) => void>();

export function createDefaultAggregatorConfig(): FullTextAggregatorConfig {
  const enabled = {} as Record<FullTextAggregatorId, boolean>;
  for (const item of FULLTEXT_AGGREGATOR_CATALOG) {
    enabled[item.id] = item.defaultEnabled;
  }
  return {
    mode: 'auto_best',
    enabled,
    priorityOrder: [...DEFAULT_AGGREGATOR_ORDER],
    coreApiKey: '',
  };
}

export function normalizeAggregatorConfig(
  raw?: Partial<FullTextAggregatorConfig> | null,
): FullTextAggregatorConfig {
  const base = createDefaultAggregatorConfig();
  if (!raw || typeof raw !== 'object') return base;

  const mode: AggregatorSelectionMode = raw.mode === 'custom' ? 'custom' : 'auto_best';
  const enabled: Record<FullTextAggregatorId, boolean> = { ...base.enabled };
  if (raw.enabled && typeof raw.enabled === 'object') {
    for (const id of DEFAULT_AGGREGATOR_ORDER) {
      if (typeof raw.enabled[id] === 'boolean') {
        enabled[id] = raw.enabled[id];
      }
    }
  }

  const seen = new Set<FullTextAggregatorId>();
  const priorityOrder: FullTextAggregatorId[] = [];
  if (Array.isArray(raw.priorityOrder)) {
    for (const item of raw.priorityOrder) {
      if (
        typeof item === 'string' &&
        (DEFAULT_AGGREGATOR_ORDER as readonly string[]).includes(item) &&
        !seen.has(item as FullTextAggregatorId)
      ) {
        seen.add(item as FullTextAggregatorId);
        priorityOrder.push(item as FullTextAggregatorId);
      }
    }
  }
  for (const id of DEFAULT_AGGREGATOR_ORDER) {
    if (!seen.has(id)) priorityOrder.push(id);
  }

  const coreApiKey = typeof raw.coreApiKey === 'string' ? raw.coreApiKey.trim() : '';

  return { mode, enabled, priorityOrder, coreApiKey };
}

let cachedConfig: FullTextAggregatorConfig | null = null;

export function getFullTextAggregatorConfig(): FullTextAggregatorConfig {
  if (cachedConfig) return cachedConfig;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        cachedConfig = normalizeAggregatorConfig(JSON.parse(raw) as Partial<FullTextAggregatorConfig>);
        return cachedConfig;
      }
    } catch {
      // ignore corrupted storage
    }
  }
  cachedConfig = createDefaultAggregatorConfig();
  return cachedConfig;
}

export function saveFullTextAggregatorConfig(
  patch: Partial<FullTextAggregatorConfig>,
): FullTextAggregatorConfig {
  const prev = getFullTextAggregatorConfig();
  const next = normalizeAggregatorConfig({
    ...prev,
    ...patch,
    enabled: patch.enabled ? { ...prev.enabled, ...patch.enabled } : prev.enabled,
    priorityOrder: patch.priorityOrder ?? prev.priorityOrder,
  });
  cachedConfig = next;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  }
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      // ignore subscriber errors
    }
  }
  return next;
}

export function resetFullTextAggregatorConfig(): FullTextAggregatorConfig {
  const fresh = createDefaultAggregatorConfig();
  cachedConfig = fresh;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
    } catch {
      // ignore quota errors
    }
  }
  for (const fn of listeners) {
    try {
      fn(fresh);
    } catch {
      // ignore subscriber errors
    }
  }
  return fresh;
}

export function subscribeAggregatorConfigChanges(
  listener: (cfg: FullTextAggregatorConfig) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Resolves whether an aggregator is active for an ingestion run.
 * - In 'auto_best' mode (default), all built-in aggregators are enabled automatically unless a
 *   specific preferredProvider is explicitly requested.
 * - In 'custom' mode, honors each user toggle (while still allowing explicit preferredProvider override).
 */
export function isAggregatorActive(
  id: FullTextAggregatorId,
  config: FullTextAggregatorConfig,
  preferredProvider?: FullTextAggregatorId,
): boolean {
  if (preferredProvider === id) return true;
  if (config.mode === 'auto_best') return true;
  return Boolean(config.enabled[id]);
}

/**
 * Returns the effective priority order for in-app full-text extraction, putting any explicitly
 * selected preferredProvider first, followed by auto-best or user-customized priority.
 */
export function resolveAggregatorPriority(
  config: FullTextAggregatorConfig,
  preferredProvider?: FullTextAggregatorId,
): FullTextAggregatorId[] {
  const baseOrder =
    config.mode === 'custom'
      ? config.priorityOrder.filter((id) => config.enabled[id])
      : [...DEFAULT_AGGREGATOR_ORDER];

  if (!preferredProvider) return baseOrder;
  return [preferredProvider, ...baseOrder.filter((id) => id !== preferredProvider)];
}

export function getAggregatorDescriptor(
  id: FullTextAggregatorId,
): FullTextAggregatorDescriptor {
  return (
    FULLTEXT_AGGREGATOR_CATALOG.find((d) => d.id === id) ?? FULLTEXT_AGGREGATOR_CATALOG[0]
  );
}
