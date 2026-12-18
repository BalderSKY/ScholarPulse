import type { DisciplineId, RankingWeights } from '../types/paper';
import type {
  AgentPermissionPolicy,
  DisciplinePack,
  SourceUpsertInput,
  StudioImportBundle,
  TopicUpsertInput,
} from './contracts';
import { createDefaultSources } from './defaults';
import { extractPositiveTerms } from './keywordQueryEngine';
import {
  getJournalSourceBySlug,
  PUBMED_Q1_AGGREGATE_QUERY,
  PUBMED_Q2_OA_AGGREGATE_QUERY,
} from './journalCatalog';

export function createDefaultPermissionPolicy(): AgentPermissionPolicy {
  return {
    tiers: {
      L0_READ: 'allow',
      L1_UI: 'allow',
      L2_WRITE: 'allow',
      L3_HIGH_RISK: 'ask',
    },
    toolOverrides: {},
    allowCrossWorkspaceRead: false,
    allowedDomainsMode: 'pack_default',
    customAllowedDomains: [],
  };
}

export const BIOMEDICAL_RANKING_PRESETS: Record<
  'evidence_first' | 'frontier_science' | 'balanced',
  { label: string; weights: RankingWeights }
> = {
  evidence_first: {
    label: '循证临床优先',
    weights: {
      resonance: 0.34, // evidence strength
      authority: 0.24, // journal tier
      topic_match: 0.22,
      freshness: 0.12,
      popularity: 0.08, // OA depth / citations
    },
  },
  frontier_science: {
    label: '前沿科研探索',
    weights: {
      resonance: 0.14,
      authority: 0.16,
      topic_match: 0.34,
      freshness: 0.24,
      popularity: 0.12,
    },
  },
  balanced: {
    label: '均衡科研',
    weights: {
      resonance: 0.24,
      authority: 0.20,
      topic_match: 0.28,
      freshness: 0.16,
      popularity: 0.12,
    },
  },
};

const MEDICAL_JOURNAL_RSS_CATALOG: Record<string, SourceUpsertInput> = {
  nejm: {
    id: 'med-rss-nejm',
    name: 'NEJM (新英格兰医学杂志)',
    kind: 'rss_feed',
    enabled: true,
    authorityScore: 9.9,
    builtIn: true,
    config: {
      kind: 'rss_feed',
      slug: 'nejm',
      url: 'https://www.nejm.org/action/showFeed?jc=nejm&type=etoc&feed=rss',
      itemType: 'paper',
      maxItems: 10,
      discipline: 'medicine',
      journal: 'NEJM',
    },
  },
  lancet: {
    id: 'med-rss-lancet',
    name: 'The Lancet (柳叶刀)',
    kind: 'rss_feed',
    enabled: true,
    authorityScore: 9.8,
    builtIn: true,
    config: {
      kind: 'rss_feed',
      slug: 'lancet',
      url: 'https://www.thelancet.com/rssfeed/lancet_current.xml',
      itemType: 'paper',
      maxItems: 10,
      discipline: 'medicine',
      journal: 'The Lancet',
    },
  },
  jama: {
    id: 'med-rss-jama',
    name: 'JAMA',
    kind: 'rss_feed',
    enabled: true,
    authorityScore: 9.6,
    builtIn: true,
    config: {
      kind: 'rss_feed',
      slug: 'jama',
      url: 'https://jamanetwork.com/rss/site_3/67.xml',
      itemType: 'paper',
      maxItems: 10,
      discipline: 'medicine',
      journal: 'JAMA',
    },
  },
  natmed: {
    id: 'med-rss-natmed',
    name: 'Nature Medicine',
    kind: 'rss_feed',
    enabled: true,
    authorityScore: 9.7,
    builtIn: true,
    config: {
      kind: 'rss_feed',
      slug: 'natmed',
      url: 'https://www.nature.com/nm.rss',
      itemType: 'paper',
      maxItems: 10,
      discipline: 'medicine',
      journal: 'Nature Medicine',
    },
  },
  bmj: {
    id: 'med-rss-bmj',
    name: 'BMJ',
    kind: 'rss_feed',
    enabled: true,
    authorityScore: 9.3,
    builtIn: true,
    config: {
      kind: 'rss_feed',
      slug: 'bmj',
      url: 'https://www.bmj.com/rss/recent.xml',
      itemType: 'paper',
      maxItems: 10,
      discipline: 'medicine',
      journal: 'BMJ',
    },
  },
  natbio: {
    id: 'med-rss-natbio',
    name: 'Nature Biotechnology',
    kind: 'rss_feed',
    enabled: true,
    authorityScore: 9.5,
    builtIn: true,
    config: {
      kind: 'rss_feed',
      slug: 'natbio',
      url: 'https://www.nature.com/nbt.rss',
      itemType: 'paper',
      maxItems: 8,
      discipline: 'medicine',
      journal: 'Nature Biotechnology',
    },
  },
};

export const DISCIPLINE_PACKS: Record<DisciplineId, DisciplinePack> = {
  'ai-cs': {
    id: 'ai-cs',
    label: 'AI / CS 科研情报',
    shortLabel: 'AI/CS',
    defaultTheme: 'tactical',
    cardSchema: 'general',
    allowedSourceKinds: ['hf_daily', 'arxiv_category', 'github_query', 'hacker_news', 'rss_feed'],
    defaultRankingPreset: 'balanced',
    rankingDimensionLabels: {
      resonance: '跨源共振',
      popularity: '社区热度',
      topic_match: '主题匹配',
      freshness: '时效衰减',
      authority: '权威开源',
    },
    onboardingOptions: [
      {
        id: 'ai-agents',
        label: 'Agent 与推理系统',
        description: 'LLM Agent、MCP、多智能体编排与强化学习推理',
        defaultTopics: [
          { label: 'AI Agent', keywords: ['agent', 'agentic', 'tool use', 'mcp'], weight: 4.0 },
          { label: 'RLVR 推理', keywords: ['reasoning', 'rlvr', 'reinforcement learning'], weight: 3.6 },
        ],
      },
      {
        id: 'ai-multimodal',
        label: '多模态与世界模型',
        description: 'VLM、视频生成、具身智能与世界模型',
        defaultTopics: [
          { label: 'World Model', keywords: ['world model', 'video generation', 'embodied'], weight: 3.8 },
          { label: 'VLM 多模态', keywords: ['multimodal', 'vision-language', 'vlm'], weight: 3.2 },
        ],
      },
      {
        id: 'ai-systems',
        label: '推理加速与底层系统',
        description: '量化、KV Cache、长上下文与端侧部署',
        defaultTopics: [
          { label: 'Inference Systems', keywords: ['kv cache', 'quantization', 'speculative decoding', 'kernel'], weight: 3.5 },
        ],
      },
    ],
    agentSystemAddon:
      'Active ecosystem: AI/CS research. Emphasize architectures, ablations, benchmarks, GitHub reproducibility, and arXiv references.',
    defaultAllowedFetchDomains: ['*'],
  },
  medicine: {
    id: 'medicine',
    label: '医学循证科研',
    shortLabel: '医学',
    defaultTheme: 'light',
    cardSchema: 'clinical_ebm',
    allowedSourceKinds: ['pubmed_query', 'europe_pmc', 'biorxiv_medrxiv', 'rss_feed'],
    defaultRankingPreset: 'evidence_first',
    rankingDimensionLabels: {
      resonance: '证据强度',
      popularity: 'OA/引用',
      topic_match: '学科/MeSH',
      freshness: '时效衰减',
      authority: '期刊权威',
    },
    onboardingOptions: [
      {
        id: 'clinical-core',
        label: '综合临床与顶刊指南',
        description: 'NEJM / Lancet / JAMA / BMJ / Nature / Science 随机对照试验与指南',
        pubmedQueryFragment: '(Randomized Controlled Trial[pt] OR Meta-Analysis[pt] OR Practice Guideline[pt])',
        preprintCategories: ['epidemiology', 'public and global health'],
        defaultTopics: [
          { label: 'RCT / Meta 循证', keywords: ['randomized', 'meta-analysis', 'phase 3', 'clinical trial'], weight: 4.0 },
          { label: '临床指南', keywords: ['guideline', 'consensus', 'recommendation'], weight: 3.6 },
        ],
        defaultRssSlugs: ['nature', 'science', 'nejm', 'lancet', 'jama', 'bmj', 'natcommun'],
      },
      {
        id: 'oncology-io',
        label: '肿瘤与免疫治疗',
        description: '免疫检查点、CAR-T、ADC、Cancer Cell / Immunity / Lancet Oncology / JCO',
        pubmedQueryFragment: '(Neoplasms[mh] OR Immunotherapy[mh] OR "CAR-T"[tiab] OR oncology[tiab])',
        preprintCategories: ['oncology', 'immunology'],
        defaultTopics: [
          { label: '肿瘤免疫', keywords: ['immunotherapy', 'pd-1', 'car-t', 'oncology', 'tumor'], weight: 4.2 },
          { label: '精准靶向/ADC', keywords: ['antibody-drug conjugate', 'targeted therapy', 'biomarker'], weight: 3.5 },
        ],
        defaultRssSlugs: ['nejm', 'lancet', 'natmed', 'natcancer', 'cancercell', 'immunity', 'lancetoncol', 'jco'],
      },
      {
        id: 'medical-ai',
        label: '医学 AI / 临床大模型与影像',
        description: '临床 LLM、Nature Biomed Eng / Lancet Digital Health / npj Digital Medicine',
        pubmedQueryFragment: '("Artificial Intelligence"[mh] OR "large language model"[tiab] OR "radiology"[tiab] OR "digital pathology"[tiab])',
        preprintCategories: ['health informatics', 'radiology and imaging'],
        defaultTopics: [
          { label: '临床 AI / LLM', keywords: ['clinical llm', 'medical ai', 'foundation model', 'diagnostic accuracy'], weight: 4.2 },
          { label: '医学影像/病理', keywords: ['radiology', 'pathology', 'mri', 'ct scan'], weight: 3.4 },
        ],
        defaultRssSlugs: ['natmed', 'natbiomedeng', 'lancetdigit', 'npjdigitmed', 'jama'],
      },
      {
        id: 'neuro-cardio-metabolic',
        label: '神经 / 心血管 / 代谢内分泌',
        description: 'GLP-1、Circulation / Eur Heart J / Nature Neuroscience / Nature Metabolism',
        pubmedQueryFragment: '(Cardiovascular Diseases[mh] OR Nervous System Diseases[mh] OR "GLP-1"[tiab] OR Diabetes Mellitus[mh])',
        preprintCategories: ['cardiovascular medicine', 'neurology', 'endocrinology'],
        defaultTopics: [
          { label: 'GLP-1 与代谢', keywords: ['glp-1', 'semaglutide', 'tirzepatide', 'obesity', 'diabetes'], weight: 4.0 },
          { label: '心脑血管与神经', keywords: ['cardiovascular', 'alzheimer', 'stroke', 'heart failure'], weight: 3.6 },
        ],
        defaultRssSlugs: ['nejm', 'lancet', 'circulation', 'ehj', 'natneuro', 'natmetab'],
      },
      {
        id: 'genomics-omics',
        label: '基础医学 / 生信与多组学',
        description: 'Cell / Nature Genetics / Nature Biotech / Genome Biology / NAR / eLife',
        pubmedQueryFragment: '("Single-Cell Analysis"[mh] OR "spatial transcriptomics"[tiab] OR CRISPR[tiab] OR proteomics[mh])',
        preprintCategories: ['bioinformatics', 'genomics', 'genetics'],
        defaultTopics: [
          { label: '单细胞与空间组学', keywords: ['single-cell', 'spatial transcriptomics', 'scrna-seq', 'multi-omics'], weight: 4.0 },
          { label: '基因编辑 CRISPR', keywords: ['crispr', 'base editing', 'gene therapy'], weight: 3.6 },
        ],
        defaultRssSlugs: ['cell', 'nature', 'natbio', 'natgenet', 'genomebiol', 'nar', 'elife'],
      },
      {
        id: 'infectious-epi',
        label: '传染病 / 疫苗与流行病学',
        description: '疫苗保护效力、抗菌药物耐药、Lancet / NEJM / PLOS Medicine / BMC Medicine',
        pubmedQueryFragment: '(Communicable Diseases[mh] OR Vaccines[mh] OR "antimicrobial resistance"[tiab])',
        preprintCategories: ['infectious diseases', 'epidemiology'],
        defaultTopics: [
          { label: '传染病与耐药', keywords: ['infectious', 'antimicrobial resistance', 'vaccine', 'pathogen'], weight: 3.8 },
        ],
        defaultRssSlugs: ['lancet', 'nejm', 'bmj', 'plosmed', 'bmcmed'],
      },
    ],
    agentSystemAddon:
      'Active ecosystem: Evidence-Based Biomedical Research. Always distinguish study design (RCT/Meta/Cohort/Basic/Preprint), report exact sample size (n) and statistical endpoints (HR/OR/CI/p) only when verified in text, never fabricate clinical numbers, and never give personal medical diagnosis.',
    defaultAllowedFetchDomains: [
      'eutils.ncbi.nlm.nih.gov',
      'www.ebi.ac.uk',
      'api.biorxiv.org',
      'www.nejm.org',
      'www.thelancet.com',
      'jamanetwork.com',
      'www.bmj.com',
      'www.nature.com',
    ],
  },
  'github-radar': {
    id: 'github-radar',
    label: 'GitHub 开源雷达',
    shortLabel: 'GitHub',
    defaultTheme: 'tactical',
    cardSchema: 'repo_intel',
    allowedSourceKinds: ['github_trending', 'ossinsight_trends', 'github_query', 'rss_feed'],
    defaultRankingPreset: 'balanced',
    rankingDimensionLabels: {
      resonance: '学术/关联度',
      popularity: '星标与增速',
      topic_match: '主题匹配',
      freshness: '活跃时效',
      authority: '榜单权威',
    },
    onboardingOptions: [
      {
        id: 'trending-global',
        label: 'GitHub 全站日/周飙升榜',
        description: 'GitHub Trending 官方日/周榜 + 近 7 天高星飙升新星榜',
        githubLanguages: [''],
        defaultTopics: [
          { label: 'Trending 飙升', keywords: ['trending', 'open-source', 'framework', 'engine'], weight: 3.4 },
        ],
      },
      {
        id: 'ai-paper-code',
        label: 'AI / ML 顶会论文与开源复现',
        description: '附带 arXiv 论文、官方代码实现、推理加速与多模态前沿模型仓库',
        githubLanguages: ['python'],
        githubQueries: [
          'arxiv "official implementation" stars:>=40',
          'topic:llm stars:>=200',
        ],
        defaultTopics: [
          { label: '论文官方实现', keywords: ['arxiv', 'paper', 'official implementation', 'benchmark'], weight: 4.0 },
          { label: '大模型与推理', keywords: ['llm', 'agent', 'vlm', 'inference', 'quantization'], weight: 3.8 },
        ],
      },
      {
        id: 'devtools-agents',
        label: 'Agent 框架 / MCP 与科研工具',
        description: 'MCP Server、CLI 工具、自动化科研工作流与开源知识库',
        githubLanguages: ['typescript'],
        githubQueries: [
          '(topic:mcp OR topic:ai-agent OR "coding agent") stars:>=40',
        ],
        defaultTopics: [
          { label: 'MCP & Agent 工具', keywords: ['mcp', 'cli', 'workflow', 'coding agent', 'automation'], weight: 3.8 },
        ],
      },
      {
        id: 'systems-rust',
        label: 'Rust / C++ 与底层高性能系统',
        description: '编译器、GPU Kernel、数据库、端侧推理引擎与系统工具',
        githubLanguages: ['rust', 'c++'],
        githubQueries: [
          '(language:Rust OR language:C++) (cuda OR inference OR compiler OR database) stars:>=60',
        ],
        defaultTopics: [
          { label: 'Rust / 系统内核', keywords: ['rust', 'cuda', 'triton', 'kernel', 'compiler', 'wasm'], weight: 3.6 },
        ],
      },
    ],
    agentSystemAddon:
      'Active ecosystem: GitHub Open-Source & Research Radar. Prioritize repository architecture, linked arXiv/PDF papers, star velocity, license, and practical reproducibility.',
    defaultAllowedFetchDomains: [
      'github.com',
      'api.github.com',
      'raw.githubusercontent.com',
      'api.ossinsight.io',
      'mshibanami.github.io',
      'arxiv.org',
    ],
  },
};

export function getDisciplinePack(id: DisciplineId): DisciplinePack {
  return DISCIPLINE_PACKS[id] ?? DISCIPLINE_PACKS['ai-cs'];
}

export function buildOnboardingBundle(
  discipline: DisciplineId,
  selectedSubfields: string[],
  customKeywords: string[] = [],
  rankingPreset: 'evidence_first' | 'frontier_science' | 'balanced' = 'balanced',
): StudioImportBundle {
  if (discipline === 'ai-cs') {
    const now = Date.now();
    const sources: SourceUpsertInput[] = createDefaultSources(now).map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      enabled: s.enabled,
      authorityScore: s.authorityScore,
      builtIn: s.builtIn,
      config: s.config,
    }));
    const topics: TopicUpsertInput[] = [];
    const seen = new Set<string>();
    const aiPack = DISCIPLINE_PACKS['ai-cs'];
    for (const opt of aiPack.onboardingOptions.filter((o) => selectedSubfields.includes(o.id))) {
      for (const t of opt.defaultTopics) {
        const key = t.label.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        topics.push({
          label: t.label,
          keywords: t.keywords,
          query: t.keywords.join(' OR '),
          polarity: 'boost',
          weight: t.weight,
          color: 'cyan',
          pinned: true,
          liveFetch: true,
        });
      }
    }
    for (const rawKw of customKeywords) {
      const kw = rawKw.trim();
      if (!kw) continue;
      const key = kw.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const terms = extractPositiveTerms(kw);
      topics.push({
        label: kw,
        keywords: terms.length > 0 ? terms : [key],
        query: kw,
        polarity: 'boost',
        weight: 4.2,
        color: 'cyan',
        pinned: true,
        liveFetch: true,
      });
    }
    return { sources, topics };
  }

  if (discipline === 'github-radar') {
    const pack = DISCIPLINE_PACKS['github-radar'];
    const chosenOptions =
      selectedSubfields.length > 0
        ? pack.onboardingOptions.filter((o) => selectedSubfields.includes(o.id))
        : pack.onboardingOptions.slice(0, 3);
    const activeOptions = chosenOptions.length > 0 ? chosenOptions : pack.onboardingOptions.slice(0, 3);
    const cleanCustom = customKeywords.map((k) => k.trim()).filter(Boolean);

    const sources: SourceUpsertInput[] = [
      {
        id: 'gh-src-trending-daily',
        name: 'GitHub Trending 全站日榜',
        kind: 'github_trending',
        enabled: true,
        authorityScore: 9.2,
        builtIn: true,
        config: {
          kind: 'github_trending',
          since: 'daily',
          language: '',
          maxResults: 20,
        },
      },
      {
        id: 'gh-src-ossinsight-24h',
        name: 'GitHub 近 7 天新星飙升榜',
        kind: 'ossinsight_trends',
        enabled: true,
        authorityScore: 9.0,
        builtIn: true,
        config: {
          kind: 'ossinsight_trends',
          period: 'past_24_hours',
          language: 'All',
          maxResults: 20,
        },
      },
      {
        id: 'gh-src-trending-weekly',
        name: 'GitHub Trending 全站周榜',
        kind: 'github_trending',
        enabled: true,
        authorityScore: 8.8,
        builtIn: false,
        config: {
          kind: 'github_trending',
          since: 'weekly',
          language: '',
          maxResults: 20,
        },
      },
    ];

    const seenLang = new Set<string>(['']);
    for (const opt of activeOptions) {
      for (const lang of opt.githubLanguages ?? []) {
        const cleanLang = lang.trim().toLowerCase();
        if (!cleanLang || seenLang.has(cleanLang)) continue;
        seenLang.add(cleanLang);
        sources.push({
          id: `gh-src-trending-${cleanLang.replace(/[^a-z0-9]+/g, '')}`,
          name: `GitHub Trending (${lang.toUpperCase()} 周榜)`,
          kind: 'github_trending',
          enabled: true,
          authorityScore: cleanLang === 'lean' ? 8.2 : 8.6,
          builtIn: false,
          config: {
            kind: 'github_trending',
            since: 'weekly',
            language: cleanLang,
            maxResults: 15,
          },
        });
      }
      if (opt.githubQueries && opt.githubQueries.length > 0) {
        sources.push({
          id: `gh-src-query-${opt.id}`,
          name: `GitHub 专题：${opt.label}`,
          kind: 'github_query',
          enabled: true,
          authorityScore: 8.9,
          builtIn: false,
          config: {
            kind: 'github_query',
            queries: opt.githubQueries,
            lookbackDays: 30,
            maxResults: 18,
          },
        });
      }
    }

    if (cleanCustom.length > 0) {
      sources.push({
        id: 'gh-src-custom-keywords',
        name: `GitHub 自定义检索 (${cleanCustom.slice(0, 2).join('/')})`,
        kind: 'github_query',
        enabled: true,
        authorityScore: 9.2,
        builtIn: false,
        config: {
          kind: 'github_query',
          queries: [
            `(${cleanCustom.map((k) => `"${k.replace(/"/g, '')}"`).join(' OR ')}) stars:>=15`,
          ],
          lookbackDays: 30,
          maxResults: 18,
        },
      });
    }

    const topicSeen = new Set<string>();
    const topics: TopicUpsertInput[] = [];
    for (const opt of pack.onboardingOptions.filter((o) => selectedSubfields.includes(o.id))) {
      for (const t of opt.defaultTopics) {
        const key = t.label.toLowerCase();
        if (topicSeen.has(key)) continue;
        topicSeen.add(key);
        topics.push({
          label: t.label,
          keywords: t.keywords,
          query: t.keywords.join(' OR '),
          polarity: 'boost',
          weight: t.weight,
          color: 'violet',
          pinned: t.weight >= 3.8,
          liveFetch: true,
        });
      }
    }
    for (const kw of cleanCustom) {
      const key = kw.toLowerCase();
      if (topicSeen.has(key)) continue;
      topicSeen.add(key);
      const terms = extractPositiveTerms(kw);
      topics.push({
        label: kw,
        keywords: terms.length > 0 ? terms : [key],
        query: kw,
        polarity: 'boost',
        weight: 4.5,
        color: 'cyan',
        pinned: true,
        liveFetch: true,
      });
    }

    return { sources, topics };
  }

  const pack = DISCIPLINE_PACKS.medicine;
  const chosenOptions =
    selectedSubfields.length > 0
      ? pack.onboardingOptions.filter((o) => selectedSubfields.includes(o.id))
      : pack.onboardingOptions.slice(0, 2);
  const activeOptions = chosenOptions.length > 0 ? chosenOptions : pack.onboardingOptions.slice(0, 2);

  const pubmedFragments = activeOptions
    .map((o) => o.pubmedQueryFragment)
    .filter((f): f is string => Boolean(f));
  const cleanCustom = customKeywords.map((k) => k.trim()).filter(Boolean);
  const customPubMedClause =
    cleanCustom.length > 0
      ? `(${cleanCustom.map((k) => `"${k.replace(/"/g, '')}"[tiab]`).join(' OR ')})`
      : '';
  const combinedPubMedQuery = [
    ...pubmedFragments,
    ...(customPubMedClause ? [customPubMedClause] : []),
  ].join(' OR ') || '(Randomized Controlled Trial[pt] OR Meta-Analysis[pt])';

  const preprintCategories = Array.from(
    new Set(activeOptions.flatMap((o) => o.preprintCategories ?? [])),
  );
  const rssSlugs = Array.from(
    new Set(activeOptions.flatMap((o) => o.defaultRssSlugs ?? ['nejm', 'lancet'])),
  );

  const sources: SourceUpsertInput[] = [
    {
      id: 'med-src-pubmed-q1',
      name: 'PubMed 一区顶刊聚合 (CNS+四大+子刊)',
      kind: 'pubmed_query',
      enabled: true,
      authorityScore: 9.8,
      builtIn: true,
      config: {
        kind: 'pubmed_query',
        query: PUBMED_Q1_AGGREGATE_QUERY,
        lookbackDays: 14,
        maxResults: 30,
      },
    },
    {
      id: 'med-src-pubmed-q2-oa',
      name: 'PubMed 一/二区高影响 OA 聚合',
      kind: 'pubmed_query',
      enabled: true,
      authorityScore: 9.0,
      builtIn: false,
      config: {
        kind: 'pubmed_query',
        query: PUBMED_Q2_OA_AGGREGATE_QUERY,
        lookbackDays: 14,
        maxResults: 25,
      },
    },
    {
      id: 'med-src-pubmed',
      name: 'PubMed (NCBI 开放检索)',
      kind: 'pubmed_query',
      enabled: true,
      authorityScore: 9.2,
      builtIn: true,
      config: {
        kind: 'pubmed_query',
        query: combinedPubMedQuery,
        lookbackDays: 14,
        maxResults: 25,
      },
    },
    {
      id: 'med-src-europepmc',
      name: 'Europe PMC (OA 全文库)',
      kind: 'europe_pmc',
      enabled: true,
      authorityScore: 9.2,
      builtIn: true,
      config: {
        kind: 'europe_pmc',
        query:
          cleanCustom.length > 0
            ? cleanCustom.slice(0, 3).join(' OR ')
            : 'clinical trial OR immunotherapy OR medical ai',
        openAccessOnly: true,
        maxResults: 25,
      },
    },
    {
      id: 'med-src-medrxiv',
      name: 'medRxiv 医学预印本',
      kind: 'biorxiv_medrxiv',
      enabled: true,
      authorityScore: 7.4,
      builtIn: true,
      config: {
        kind: 'biorxiv_medrxiv',
        server: 'medrxiv',
        categories: preprintCategories.slice(0, 6),
        lookbackDays: 7,
        maxResults: 20,
      },
    },
    ...rssSlugs
      .map((slug) => getJournalSourceBySlug(slug) ?? MEDICAL_JOURNAL_RSS_CATALOG[slug])
      .filter((s): s is SourceUpsertInput => Boolean(s)),
  ];

  const topicSeen = new Set<string>();
  const topics: TopicUpsertInput[] = [];
  for (const opt of pack.onboardingOptions.filter((o) => selectedSubfields.includes(o.id))) {
    for (const t of opt.defaultTopics) {
      const key = t.label.toLowerCase();
      if (topicSeen.has(key)) continue;
      topicSeen.add(key);
      topics.push({
        label: t.label,
        keywords: t.keywords,
        query: t.keywords.join(' OR '),
        polarity: 'boost',
        weight: t.weight,
        color: 'emerald',
        pinned: t.weight >= 3.8,
        liveFetch: true,
      });
    }
  }
  for (const kw of cleanCustom) {
    const key = kw.toLowerCase();
    if (topicSeen.has(key)) continue;
    topicSeen.add(key);
    const terms = extractPositiveTerms(kw);
    topics.push({
      label: kw,
      keywords: terms.length > 0 ? terms : [key],
      query: kw,
      polarity: 'boost',
      weight: 4.4,
      color: 'cyan',
      pinned: true,
      liveFetch: true,
    });
  }

  return {
    sources,
    topics,
    weights: BIOMEDICAL_RANKING_PRESETS[rankingPreset]?.weights ?? BIOMEDICAL_RANKING_PRESETS.balanced.weights,
  };
}
