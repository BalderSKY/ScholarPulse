import type { DisciplineId } from '../types/paper';
import type { SourceUpsertInput, StudioImportBundle } from './contracts';

export type JournalTier = 'CNS' | 'Q1' | 'Q2' | 'TOP_LAB';
export type SourceAccessTier = 'A' | 'B' | 'C' | 'D';

export const SOURCE_ACCESS_TIER_META: Record<
  SourceAccessTier,
  { tier: SourceAccessTier; shortLabel: string; description: string }
> = {
  A: {
    tier: 'A',
    shortLabel: 'A·直出全文',
    description: '官方开放 API / TeX / JATS / 直链 PDF，零付费墙',
  },
  B: {
    tier: 'B',
    shortLabel: 'B·黄金OA',
    description: '100% 黄金开放获取期刊，原文/PDF/PMC 公开可读',
  },
  C: {
    tier: 'C',
    shortLabel: 'C·镜像兜底',
    description: '混合/订阅顶刊或含反爬，自动优先检索合法 OA 镜像',
  },
  D: {
    tier: 'D',
    shortLabel: 'D·网页抽取',
    description: '旗舰实验室与科技博客，直接抽取网页正文',
  },
};

export interface JournalCatalogEntry {
  slug: string;
  discipline: DisciplineId;
  name: string;
  shortName: string;
  tier: JournalTier;
  tierLabel: string;
  accessTier: SourceAccessTier;
  category: string;
  source: SourceUpsertInput;
}

/**
 * Curated PubMed journal-abbreviation ([ta]) aggregate queries for 1-call reliable
 * retrieval across 25+ CAS Q1 / JCR Q1-Q2 biomedical journals without RSS rate-limits.
 */
export const PUBMED_Q1_AGGREGATE_QUERY =
  '("N Engl J Med"[ta] OR "Lancet"[ta] OR "JAMA"[ta] OR "BMJ"[ta] OR "Nature"[ta] OR "Science"[ta] OR "Cell"[ta] OR "Proc Natl Acad Sci U S A"[ta] OR "Nat Med"[ta] OR "Nat Biotechnol"[ta] OR "Nat Genet"[ta] OR "Nat Immunol"[ta] OR "Nat Cancer"[ta] OR "Nat Neurosci"[ta] OR "Nat Metab"[ta] OR "Nat Biomed Eng"[ta] OR "Sci Transl Med"[ta] OR "Lancet Oncol"[ta] OR "Lancet Digit Health"[ta] OR "J Clin Oncol"[ta] OR "Circulation"[ta] OR "Eur Heart J"[ta] OR "Cancer Cell"[ta] OR "Immunity"[ta])';

export const PUBMED_Q2_OA_AGGREGATE_QUERY =
  '("Nat Commun"[ta] OR "NPJ Digit Med"[ta] OR "PLoS Med"[ta] OR "BMC Med"[ta] OR "Elife"[ta] OR "Genome Biol"[ta] OR "Nucleic Acids Res"[ta] OR "JAMA Netw Open"[ta] OR "Radiology"[ta] OR "Diabetes Care"[ta] OR "Gastroenterology"[ta] OR "Gut"[ta] OR "Hepatology"[ta] OR "Brain"[ta])';

export const PUBMED_ONCOLOGY_AGGREGATE_QUERY =
  '("Lancet Oncol"[ta] OR "J Clin Oncol"[ta] OR "Cancer Cell"[ta] OR "Nat Cancer"[ta] OR "Immunity"[ta] OR "JAMA Oncol"[ta] OR "Ann Oncol"[ta] OR "Cancer Discov"[ta])';

export const PUBMED_CARDIO_NEURO_AGGREGATE_QUERY =
  '("Circulation"[ta] OR "Eur Heart J"[ta] OR "J Am Coll Cardiol"[ta] OR "Nat Neurosci"[ta] OR "Lancet Neurol"[ta] OR "Brain"[ta] OR "Alzheimers Dement"[ta])';

export const PUBMED_MEDAI_AGGREGATE_QUERY =
  '("Nat Biomed Eng"[ta] OR "Lancet Digit Health"[ta] OR "NPJ Digit Med"[ta] OR "Radiology"[ta] OR "J Am Med Inform Assoc"[ta])';

function medRss(params: {
  slug: string;
  name: string;
  shortName: string;
  url: string;
  tier: JournalTier;
  tierLabel: string;
  accessTier?: SourceAccessTier;
  category: string;
  authority: number;
  builtIn?: boolean;
}): JournalCatalogEntry {
  return {
    slug: params.slug,
    discipline: 'medicine',
    name: params.name,
    shortName: params.shortName,
    tier: params.tier,
    tierLabel: params.tierLabel,
    accessTier: params.accessTier ?? 'C',
    category: params.category,
    source: {
      id: `med-rss-${params.slug}`,
      name: params.name,
      kind: 'rss_feed',
      enabled: true,
      authorityScore: params.authority,
      builtIn: params.builtIn ?? false,
      config: {
        kind: 'rss_feed',
        slug: params.slug,
        url: params.url,
        itemType: 'paper',
        maxItems: 10,
        discipline: 'medicine',
        journal: params.shortName,
      },
    },
  };
}

function aiRss(params: {
  slug: string;
  name: string;
  shortName: string;
  url: string;
  tier: JournalTier;
  tierLabel: string;
  accessTier?: SourceAccessTier;
  category: string;
  authority: number;
  itemType?: 'paper' | 'blog';
}): JournalCatalogEntry {
  return {
    slug: params.slug,
    discipline: 'ai-cs',
    name: params.name,
    shortName: params.shortName,
    tier: params.tier,
    tierLabel: params.tierLabel,
    accessTier: params.accessTier ?? (params.itemType === 'blog' ? 'D' : 'C'),
    category: params.category,
    source: {
      id: `src-rss-${params.slug}`,
      name: params.name,
      kind: 'rss_feed',
      enabled: true,
      authorityScore: params.authority,
      builtIn: false,
      config: {
        kind: 'rss_feed',
        slug: params.slug,
        url: params.url,
        itemType: params.itemType ?? 'paper',
        maxItems: 10,
      },
    },
  };
}

export const JOURNAL_CATALOG: JournalCatalogEntry[] = [
  // ============================================================================
  // MEDICINE — PubMed 一区 / 二区聚合高速通道（官方免费，支持 MeSH/PMID/PMCID）
  // ============================================================================
  {
    slug: 'pubmed-q1-pack',
    discipline: 'medicine',
    name: 'PubMed 一区顶刊聚合 (CNS + 四大临床 + Nature/Cell 子刊)',
    shortName: 'PubMed 一区聚合',
    tier: 'CNS',
    tierLabel: 'CNS / 一区聚合',
    accessTier: 'A',
    category: '综合顶刊',
    source: {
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
        maxResults: 20,
      },
    },
  },
  {
    slug: 'pubmed-q2-oa-pack',
    discipline: 'medicine',
    name: 'PubMed 一/二区高影响 OA 聚合 (Nat Commun / npj / BMC / eLife)',
    shortName: 'PubMed 二区/OA聚合',
    tier: 'Q2',
    tierLabel: '中科院一/二区 OA',
    accessTier: 'A',
    category: '综合 OA',
    source: {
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
        maxResults: 20,
      },
    },
  },
  {
    slug: 'pubmed-oncology-pack',
    discipline: 'medicine',
    name: 'PubMed 肿瘤与免疫一区聚合 (Lancet Oncol / JCO / Cancer Cell)',
    shortName: 'PubMed 肿瘤免疫',
    tier: 'Q1',
    tierLabel: '肿瘤一区聚合',
    accessTier: 'A',
    category: '肿瘤免疫',
    source: {
      id: 'med-src-pubmed-oncology',
      name: 'PubMed 肿瘤与免疫一区聚合',
      kind: 'pubmed_query',
      enabled: true,
      authorityScore: 9.5,
      builtIn: false,
      config: {
        kind: 'pubmed_query',
        query: PUBMED_ONCOLOGY_AGGREGATE_QUERY,
        lookbackDays: 14,
        maxResults: 20,
      },
    },
  },
  {
    slug: 'pubmed-cardio-neuro-pack',
    discipline: 'medicine',
    name: 'PubMed 心血管与神经顶刊聚合 (Circulation / EHJ / Brain)',
    shortName: 'PubMed 心脑神经',
    tier: 'Q1',
    tierLabel: '心脑一区聚合',
    accessTier: 'A',
    category: '心血管代谢',
    source: {
      id: 'med-src-pubmed-cardio-neuro',
      name: 'PubMed 心血管与神经顶刊聚合',
      kind: 'pubmed_query',
      enabled: true,
      authorityScore: 9.4,
      builtIn: false,
      config: {
        kind: 'pubmed_query',
        query: PUBMED_CARDIO_NEURO_AGGREGATE_QUERY,
        lookbackDays: 14,
        maxResults: 20,
      },
    },
  },
  {
    slug: 'pubmed-medai-pack',
    discipline: 'medicine',
    name: 'PubMed 医学 AI 与数字医疗聚合 (Nat Biomed Eng / npj / Radiology)',
    shortName: 'PubMed 医学 AI',
    tier: 'Q1',
    tierLabel: '医学 AI 聚合',
    accessTier: 'A',
    category: '医学 AI / 工程',
    source: {
      id: 'med-src-pubmed-medai',
      name: 'PubMed 医学 AI 与数字医疗聚合',
      kind: 'pubmed_query',
      enabled: true,
      authorityScore: 9.3,
      builtIn: false,
      config: {
        kind: 'pubmed_query',
        query: PUBMED_MEDAI_AGGREGATE_QUERY,
        lookbackDays: 21,
        maxResults: 20,
      },
    },
  },
  {
    slug: 'epmc-oa-clinical',
    discipline: 'medicine',
    name: 'Europe PMC 开放获取临床研究直通车 (JATS 全文)',
    shortName: 'Europe PMC OA',
    tier: 'Q1',
    tierLabel: '开放全文直通',
    accessTier: 'A',
    category: '综合 OA',
    source: {
      id: 'med-src-epmc-oa-clinical',
      name: 'Europe PMC 开放获取临床研究',
      kind: 'europe_pmc',
      enabled: true,
      authorityScore: 9.1,
      builtIn: false,
      config: {
        kind: 'europe_pmc',
        query: '(randomized controlled trial OR meta-analysis OR clinical guideline) AND OPEN_ACCESS:y',
        openAccessOnly: true,
        maxResults: 20,
      },
    },
  },

  // CNS 综合顶刊
  medRss({
    slug: 'nature',
    name: 'Nature (自然)',
    shortName: 'Nature',
    url: 'https://www.nature.com/nature.rss',
    tier: 'CNS',
    tierLabel: 'CNS 顶刊',
    category: '综合顶刊',
    authority: 9.9,
  }),
  medRss({
    slug: 'science',
    name: 'Science (科学)',
    shortName: 'Science',
    url: 'https://www.science.org/action/showFeed?type=etoc&feed=rss&jc=science',
    tier: 'CNS',
    tierLabel: 'CNS 顶刊',
    category: '综合顶刊',
    authority: 9.9,
  }),
  medRss({
    slug: 'cell',
    name: 'Cell (细胞)',
    shortName: 'Cell',
    url: 'https://www.cell.com/cell/current.rss',
    tier: 'CNS',
    tierLabel: 'CNS 顶刊',
    category: '综合顶刊',
    authority: 9.9,
  }),

  // 临床医学四大顶刊
  medRss({
    slug: 'nejm',
    name: 'NEJM (新英格兰医学杂志)',
    shortName: 'NEJM',
    url: 'https://www.nejm.org/action/showFeed?jc=nejm&type=etoc&feed=rss',
    tier: 'CNS',
    tierLabel: '临床四大 · 一区',
    category: '临床综合',
    authority: 9.9,
    builtIn: true,
  }),
  medRss({
    slug: 'lancet',
    name: 'The Lancet (柳叶刀)',
    shortName: 'The Lancet',
    url: 'https://www.thelancet.com/rssfeed/lancet_current.xml',
    tier: 'CNS',
    tierLabel: '临床四大 · 一区',
    category: '临床综合',
    authority: 9.8,
    builtIn: true,
  }),
  medRss({
    slug: 'jama',
    name: 'JAMA (美国医学会杂志)',
    shortName: 'JAMA',
    url: 'https://jamanetwork.com/rss/site_3/67.xml',
    tier: 'Q1',
    tierLabel: '临床四大 · 一区',
    category: '临床综合',
    authority: 9.6,
    builtIn: true,
  }),
  medRss({
    slug: 'bmj',
    name: 'BMJ (英国医学杂志)',
    shortName: 'BMJ',
    url: 'https://www.bmj.com/rss/recent.xml',
    tier: 'Q1',
    tierLabel: '临床四大 · 一区',
    accessTier: 'B',
    category: '临床综合',
    authority: 9.4,
    builtIn: true,
  }),

  // Nature / Science / Cell 医学与生命一区子刊
  medRss({
    slug: 'natmed',
    name: 'Nature Medicine',
    shortName: 'Nature Medicine',
    url: 'https://www.nature.com/nm.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '转化与临床',
    authority: 9.7,
    builtIn: true,
  }),
  medRss({
    slug: 'natbio',
    name: 'Nature Biotechnology',
    shortName: 'Nature Biotech',
    url: 'https://www.nature.com/nbt.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '生信与多组学',
    authority: 9.6,
    builtIn: true,
  }),
  medRss({
    slug: 'natgenet',
    name: 'Nature Genetics',
    shortName: 'Nature Genetics',
    url: 'https://www.nature.com/ng.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '生信与多组学',
    authority: 9.6,
  }),
  medRss({
    slug: 'natimmunol',
    name: 'Nature Immunology',
    shortName: 'Nature Immunology',
    url: 'https://www.nature.com/ni.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '肿瘤免疫',
    authority: 9.5,
  }),
  medRss({
    slug: 'natcancer',
    name: 'Nature Cancer',
    shortName: 'Nature Cancer',
    url: 'https://www.nature.com/natcancer.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '肿瘤免疫',
    authority: 9.5,
  }),
  medRss({
    slug: 'natneuro',
    name: 'Nature Neuroscience',
    shortName: 'Nature Neuro',
    url: 'https://www.nature.com/neuro.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '神经科学',
    authority: 9.5,
  }),
  medRss({
    slug: 'natmetab',
    name: 'Nature Metabolism',
    shortName: 'Nature Metabolism',
    url: 'https://www.nature.com/natmetab.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '代谢内分泌',
    authority: 9.4,
  }),
  medRss({
    slug: 'natbiomedeng',
    name: 'Nature Biomedical Engineering',
    shortName: 'Nat Biomed Eng',
    url: 'https://www.nature.com/natbiomedeng.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '医学 AI / 工程',
    authority: 9.5,
  }),
  medRss({
    slug: 'scitranslmed',
    name: 'Science Translational Medicine',
    shortName: 'Sci Transl Med',
    url: 'https://www.science.org/action/showFeed?type=etoc&feed=rss&jc=stm',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '转化与临床',
    authority: 9.5,
  }),
  medRss({
    slug: 'cancercell',
    name: 'Cancer Cell',
    shortName: 'Cancer Cell',
    url: 'https://www.cell.com/cancer-cell/current.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '肿瘤免疫',
    authority: 9.6,
  }),
  medRss({
    slug: 'immunity',
    name: 'Immunity',
    shortName: 'Immunity',
    url: 'https://www.cell.com/immunity/current.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '肿瘤免疫',
    authority: 9.5,
  }),

  // 临床专科一区顶刊
  medRss({
    slug: 'lancetoncol',
    name: 'The Lancet Oncology',
    shortName: 'Lancet Oncology',
    url: 'https://www.thelancet.com/rssfeed/lanonc_current.xml',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '肿瘤免疫',
    authority: 9.6,
  }),
  medRss({
    slug: 'lancetdigit',
    name: 'The Lancet Digital Health',
    shortName: 'Lancet Digital Health',
    url: 'https://www.thelancet.com/rssfeed/landig_current.xml',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1 OA)',
    accessTier: 'B',
    category: '医学 AI / 工程',
    authority: 9.5,
  }),
  medRss({
    slug: 'jamaoncol',
    name: 'JAMA Oncology',
    shortName: 'JAMA Oncology',
    url: 'https://jamanetwork.com/rss/site_171/0.xml',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '肿瘤免疫',
    authority: 9.4,
  }),
  medRss({
    slug: 'circulation',
    name: 'Circulation (循环)',
    shortName: 'Circulation',
    url: 'https://www.ahajournals.org/action/showFeed?type=etoc&feed=rss&jc=circ',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '心血管代谢',
    authority: 9.5,
  }),
  medRss({
    slug: 'ehj',
    name: 'European Heart Journal',
    shortName: 'Eur Heart J',
    url: 'https://academic.oup.com/rss/site_5375/3236.xml',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '心血管代谢',
    authority: 9.5,
  }),
  medRss({
    slug: 'jco',
    name: 'Journal of Clinical Oncology (JCO)',
    shortName: 'JCO',
    url: 'https://ascopubs.org/action/showFeed?type=etoc&feed=rss&jc=jco',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '肿瘤免疫',
    authority: 9.5,
  }),

  // 一区 / 二区高影响 OA 期刊（全文友好！）
  medRss({
    slug: 'natcommun',
    name: 'Nature Communications (OA)',
    shortName: 'Nat Commun',
    url: 'https://www.nature.com/ncomms.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1 OA)',
    accessTier: 'B',
    category: '综合 OA',
    authority: 9.2,
  }),
  medRss({
    slug: 'npjdigitmed',
    name: 'npj Digital Medicine (OA)',
    shortName: 'npj Digit Med',
    url: 'https://www.nature.com/npjdigitalmed.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1 OA)',
    accessTier: 'B',
    category: '医学 AI / 工程',
    authority: 9.2,
  }),
  medRss({
    slug: 'npjprecisiononcology',
    name: 'npj Precision Oncology (OA)',
    shortName: 'npj Precis Oncol',
    url: 'https://www.nature.com/npjprecisiononcology.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1 OA)',
    accessTier: 'B',
    category: '肿瘤免疫',
    authority: 9.1,
  }),
  medRss({
    slug: 'commsbio',
    name: 'Communications Biology (Nature OA)',
    shortName: 'Commun Biol',
    url: 'https://www.nature.com/commsbio.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1 OA)',
    accessTier: 'B',
    category: '基础与多组学',
    authority: 8.9,
  }),
  medRss({
    slug: 'commsmed',
    name: 'Communications Medicine (Nature OA)',
    shortName: 'Commun Med',
    url: 'https://www.nature.com/commsmed.rss',
    tier: 'Q2',
    tierLabel: 'Nature 医学 OA',
    accessTier: 'B',
    category: '转化与临床',
    authority: 8.8,
  }),
  medRss({
    slug: 'pnas',
    name: 'PNAS (美国科学院院刊)',
    shortName: 'PNAS',
    url: 'https://www.pnas.org/action/showFeed?type=etoc&feed=rss&jc=pnas',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    accessTier: 'C',
    category: '综合顶刊',
    authority: 9.1,
  }),
  medRss({
    slug: 'plosmed',
    name: 'PLOS Medicine (OA)',
    shortName: 'PLOS Medicine',
    url: 'https://journals.plos.org/plosmedicine/feed/atom',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1 OA)',
    accessTier: 'B',
    category: '临床综合',
    authority: 9.0,
  }),
  medRss({
    slug: 'plosbio',
    name: 'PLOS Biology (OA)',
    shortName: 'PLOS Biology',
    url: 'https://journals.plos.org/plosbiology/feed/atom',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1 OA)',
    accessTier: 'B',
    category: '基础与多组学',
    authority: 9.1,
  }),
  medRss({
    slug: 'ploscompbiol',
    name: 'PLOS Computational Biology (OA)',
    shortName: 'PLOS Comp Biol',
    url: 'https://journals.plos.org/ploscompbiol/feed/atom',
    tier: 'Q2',
    tierLabel: '中科院二区 (OA)',
    accessTier: 'B',
    category: '生信与多组学',
    authority: 8.7,
  }),
  medRss({
    slug: 'bmcmed',
    name: 'BMC Medicine (OA)',
    shortName: 'BMC Medicine',
    url: 'https://bmcmedicine.biomedcentral.com/articles/most-recent/rss.xml',
    tier: 'Q2',
    tierLabel: '中科院一/二区 OA',
    accessTier: 'B',
    category: '临床综合',
    authority: 8.8,
  }),
  medRss({
    slug: 'elife',
    name: 'eLife (OA 生命科学)',
    shortName: 'eLife',
    url: 'https://elifesciences.org/rss/recent.xml',
    tier: 'Q2',
    tierLabel: '中科院二区 (Q1/Q2 OA)',
    accessTier: 'B',
    category: '基础与多组学',
    authority: 8.8,
  }),
  medRss({
    slug: 'genomebiol',
    name: 'Genome Biology (OA)',
    shortName: 'Genome Biology',
    url: 'https://genomebiology.biomedcentral.com/articles/most-recent/rss.xml',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1 OA)',
    accessTier: 'B',
    category: '生信与多组学',
    authority: 9.1,
  }),
  medRss({
    slug: 'nar',
    name: 'Nucleic Acids Research (OA)',
    shortName: 'NAR',
    url: 'https://academic.oup.com/rss/site_5127/3091.xml',
    tier: 'Q2',
    tierLabel: '中科院一/二区 OA',
    accessTier: 'B',
    category: '生信与多组学',
    authority: 9.0,
  }),
  medRss({
    slug: 'jamanetwopen',
    name: 'JAMA Network Open (OA)',
    shortName: 'JAMA Netw Open',
    url: 'https://jamanetwork.com/rss/site_198/0.xml',
    tier: 'Q2',
    tierLabel: '中科院一/二区 OA',
    accessTier: 'B',
    category: '临床综合',
    authority: 8.9,
  }),

  // ============================================================================
  // AI / CS — 中科院一区 / 二区顶刊 & 旗舰实验室
  // ============================================================================
  aiRss({
    slug: 'natmachintell',
    name: 'Nature Machine Intelligence',
    shortName: 'Nat Mach Intell',
    url: 'https://www.nature.com/natmachintell.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: 'AI 顶刊',
    authority: 9.8,
  }),
  aiRss({
    slug: 'natcomputsci',
    name: 'Nature Computational Science',
    shortName: 'Nat Comput Sci',
    url: 'https://www.nature.com/natcomputsci.rss',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '计算科学',
    authority: 9.5,
  }),
  aiRss({
    slug: 'ieee-tpami',
    name: 'IEEE TPAMI (模式分析与机器智能)',
    shortName: 'IEEE TPAMI',
    url: 'https://ieeexplore.ieee.org/rss/TOC34.XML',
    tier: 'Q1',
    tierLabel: '中科院一区 / CCF-A',
    category: 'AI / CV 顶刊',
    authority: 9.7,
  }),
  aiRss({
    slug: 'jmlr',
    name: 'JMLR (机器学习研究期刊 · OA)',
    shortName: 'JMLR',
    url: 'https://www.jmlr.org/jmlr.xml',
    tier: 'Q1',
    tierLabel: '中科院一区 / CCF-A OA',
    accessTier: 'B',
    category: '机器学习顶刊',
    authority: 9.5,
  }),
  aiRss({
    slug: 'iacr-eprint',
    name: 'IACR Cryptology ePrint Archive (OA)',
    shortName: 'IACR ePrint',
    url: 'https://eprint.iacr.org/rss/rss.xml',
    tier: 'Q1',
    tierLabel: '密码安全顶会 OA',
    accessTier: 'B',
    category: '安全与密码学',
    authority: 9.2,
  }),
  {
    slug: 'arxiv-robotics',
    discipline: 'ai-cs',
    name: 'arXiv 机器人与具身智能 (cs.RO)',
    shortName: 'arXiv cs.RO',
    tier: 'Q1',
    tierLabel: '开放预印本直出',
    accessTier: 'A',
    category: '具身与机器人',
    source: {
      id: 'src-arxiv-cs-ro',
      name: 'arXiv 机器人与具身智能 (cs.RO)',
      kind: 'arxiv_category',
      enabled: true,
      authorityScore: 8.8,
      builtIn: false,
      config: { kind: 'arxiv_category', categories: ['cs.RO'], maxResults: 30 },
    },
  },
  {
    slug: 'arxiv-statml',
    discipline: 'ai-cs',
    name: 'arXiv 统计学习与数学优化 (stat.ML / math.OC)',
    shortName: 'arXiv stat.ML',
    tier: 'Q1',
    tierLabel: '开放预印本直出',
    accessTier: 'A',
    category: '机器学习理论',
    source: {
      id: 'src-arxiv-stat-ml',
      name: 'arXiv 统计学习与数学优化 (stat.ML/math.OC)',
      kind: 'arxiv_category',
      enabled: true,
      authorityScore: 8.9,
      builtIn: false,
      config: { kind: 'arxiv_category', categories: ['stat.ML', 'math.OC'], maxResults: 30 },
    },
  },
  {
    slug: 'arxiv-systems',
    discipline: 'ai-cs',
    name: 'arXiv 分布式系统与安全 (cs.DC / cs.OS / cs.CR)',
    shortName: 'arXiv 系统安全',
    tier: 'Q2',
    tierLabel: '开放预印本直出',
    accessTier: 'A',
    category: '系统与安全',
    source: {
      id: 'src-arxiv-systems',
      name: 'arXiv 分布式系统与安全 (cs.DC/OS/CR)',
      kind: 'arxiv_category',
      enabled: true,
      authorityScore: 8.6,
      builtIn: false,
      config: { kind: 'arxiv_category', categories: ['cs.DC', 'cs.OS', 'cs.CR'], maxResults: 30 },
    },
  },
  aiRss({
    slug: 'aij',
    name: 'Artificial Intelligence (AIJ)',
    shortName: 'AIJ',
    url: 'https://rss.sciencedirect.com/publication/science/00043702',
    tier: 'Q1',
    tierLabel: '中科院一区 / CCF-A',
    category: 'AI 顶刊',
    authority: 9.4,
  }),
  aiRss({
    slug: 'ieee-tnnls',
    name: 'IEEE TNNLS (神经网络与学习系统)',
    shortName: 'IEEE TNNLS',
    url: 'https://ieeexplore.ieee.org/rss/TOC5962385.XML',
    tier: 'Q1',
    tierLabel: '中科院一区 (Q1)',
    category: '神经网络',
    authority: 9.2,
  }),
  aiRss({
    slug: 'ieee-tkde',
    name: 'IEEE TKDE (知识与数据工程)',
    shortName: 'IEEE TKDE',
    url: 'https://ieeexplore.ieee.org/rss/TOC69.XML',
    tier: 'Q2',
    tierLabel: '中科院二区 / CCF-A',
    category: '数据与知识',
    authority: 9.0,
  }),
  aiRss({
    slug: 'acm-csur',
    name: 'ACM Computing Surveys (CSUR)',
    shortName: 'ACM CSUR',
    url: 'https://dl.acm.org/action/showFeed?type=etoc&feed=rss&jc=csur',
    tier: 'Q1',
    tierLabel: '中科院一区 (综述顶刊)',
    category: '权威综述',
    authority: 9.4,
  }),
  aiRss({
    slug: 'cacm',
    name: 'Communications of the ACM',
    shortName: 'CACM',
    url: 'https://cacm.acm.org/feed/',
    tier: 'Q2',
    tierLabel: '中科院二区 (Q1/Q2)',
    category: '计算机综合',
    authority: 8.9,
    itemType: 'blog',
  }),
  {
    slug: 'anthropic',
    discipline: 'ai-cs',
    name: 'Anthropic 官方开源生态 (GitHub)',
    shortName: 'Anthropic GitHub',
    tier: 'TOP_LAB',
    tierLabel: '旗舰 AI 实验室',
    accessTier: 'A',
    category: '前沿实验室',
    source: {
      id: 'src-gh-anthropic',
      name: 'Anthropic 官方开源生态 (GitHub)',
      kind: 'github_query',
      enabled: true,
      authorityScore: 9.6,
      builtIn: false,
      config: {
        kind: 'github_query',
        queries: ['org:anthropics stars:>=100'],
        lookbackDays: 60,
        maxResults: 15,
      },
    },
  },
  aiRss({
    slug: 'google-research',
    name: 'Google Research Blog',
    shortName: 'Google Research',
    url: 'https://research.google/blog/rss/',
    tier: 'TOP_LAB',
    tierLabel: '旗舰 AI 实验室',
    category: '前沿实验室',
    authority: 9.4,
    itemType: 'blog',
  }),
  aiRss({
    slug: 'msr-blog',
    name: 'Microsoft Research',
    shortName: 'Microsoft Research',
    url: 'https://www.microsoft.com/en-us/research/feed/',
    tier: 'TOP_LAB',
    tierLabel: '旗舰 AI 实验室',
    category: '前沿实验室',
    authority: 9.2,
    itemType: 'blog',
  }),
  aiRss({
    slug: 'mit-tech-review',
    name: 'MIT Technology Review (AI)',
    shortName: 'MIT Tech Review',
    url: 'https://www.technologyreview.com/topic/artificial-intelligence/feed',
    tier: 'TOP_LAB',
    tierLabel: '权威科技评论',
    category: '前沿综述',
    authority: 8.8,
    itemType: 'blog',
  }),

  // ============================================================================
  // GITHUB RADAR — 热门飙升榜 / 数学形式化证明 (Lean 4) / 论文复现专项
  // ============================================================================
  {
    slug: 'gh-trending-daily',
    discipline: 'github-radar',
    name: 'GitHub Trending 全站日榜',
    shortName: 'Trending 日榜',
    tier: 'CNS',
    tierLabel: '官方日榜',
    accessTier: 'A',
    category: '全站飙升',
    source: {
      id: 'gh-src-trending-daily',
      name: 'GitHub Trending 全站日榜',
      kind: 'github_trending',
      enabled: true,
      authorityScore: 9.2,
      builtIn: true,
      config: { kind: 'github_trending', since: 'daily', language: '', maxResults: 20 },
    },
  },
  {
    slug: 'gh-trending-weekly',
    discipline: 'github-radar',
    name: 'GitHub Trending 全站周榜',
    shortName: 'Trending 周榜',
    tier: 'Q1',
    tierLabel: '官方周榜',
    accessTier: 'A',
    category: '全站飙升',
    source: {
      id: 'gh-src-trending-weekly',
      name: 'GitHub Trending 全站周榜',
      kind: 'github_trending',
      enabled: true,
      authorityScore: 8.8,
      builtIn: false,
      config: { kind: 'github_trending', since: 'weekly', language: '', maxResults: 20 },
    },
  },
  {
    slug: 'gh-ossinsight-24h',
    discipline: 'github-radar',
    name: 'OSS Insight 24h 星标飙升榜',
    shortName: 'OSS Insight 24h',
    tier: 'CNS',
    tierLabel: '实时增速',
    accessTier: 'A',
    category: '全站飙升',
    source: {
      id: 'gh-src-ossinsight-24h',
      name: 'OSS Insight 24h 星标飙升榜',
      kind: 'ossinsight_trends',
      enabled: true,
      authorityScore: 9.0,
      builtIn: true,
      config: { kind: 'ossinsight_trends', period: 'past_24_hours', language: 'All', maxResults: 20 },
    },
  },
  {
    slug: 'gh-ossinsight-7d',
    discipline: 'github-radar',
    name: 'OSS Insight 7天热门趋势',
    shortName: 'OSS Insight 7d',
    tier: 'Q1',
    tierLabel: '周增速榜',
    accessTier: 'A',
    category: '全站飙升',
    source: {
      id: 'gh-src-ossinsight-7d',
      name: 'OSS Insight 7天热门趋势',
      kind: 'ossinsight_trends',
      enabled: true,
      authorityScore: 8.8,
      builtIn: false,
      config: { kind: 'ossinsight_trends', period: 'past_7_days', language: 'All', maxResults: 20 },
    },
  },
  {
    slug: 'gh-trending-python',
    discipline: 'github-radar',
    name: 'GitHub Trending · Python 日榜',
    shortName: 'Trending Python',
    tier: 'Q1',
    tierLabel: '语言日榜',
    accessTier: 'A',
    category: 'AI 与科学计算',
    source: {
      id: 'gh-src-trending-python',
      name: 'GitHub Trending (Python 日榜)',
      kind: 'github_trending',
      enabled: true,
      authorityScore: 9.0,
      builtIn: false,
      config: { kind: 'github_trending', since: 'daily', language: 'python', maxResults: 18 },
    },
  },
  {
    slug: 'gh-trending-rust',
    discipline: 'github-radar',
    name: 'GitHub Trending · Rust 周榜',
    shortName: 'Trending Rust',
    tier: 'Q2',
    tierLabel: '语言周榜',
    accessTier: 'A',
    category: '底层与推理系统',
    source: {
      id: 'gh-src-trending-rust',
      name: 'GitHub Trending (Rust 周榜)',
      kind: 'github_trending',
      enabled: true,
      authorityScore: 8.8,
      builtIn: false,
      config: { kind: 'github_trending', since: 'weekly', language: 'rust', maxResults: 15 },
    },
  },
  {
    slug: 'gh-trending-typescript',
    discipline: 'github-radar',
    name: 'GitHub Trending · TypeScript 周榜',
    shortName: 'Trending TS',
    tier: 'Q2',
    tierLabel: '语言周榜',
    accessTier: 'A',
    category: '工具与前端',
    source: {
      id: 'gh-src-trending-typescript',
      name: 'GitHub Trending (TypeScript 周榜)',
      kind: 'github_trending',
      enabled: true,
      authorityScore: 8.6,
      builtIn: false,
      config: { kind: 'github_trending', since: 'weekly', language: 'typescript', maxResults: 15 },
    },
  },
  {
    slug: 'gh-paper-implementations',
    discipline: 'github-radar',
    name: '顶会论文官方代码复现 (arXiv + GitHub)',
    shortName: '论文官方复现',
    tier: 'Q1',
    tierLabel: '论文复现',
    accessTier: 'A',
    category: 'AI 与科学计算',
    source: {
      id: 'gh-src-paper-code',
      name: 'GitHub 顶会论文官方复现',
      kind: 'github_query',
      enabled: true,
      authorityScore: 9.2,
      builtIn: false,
      config: {
        kind: 'github_query',
        queries: [
          '(arxiv OR "official implementation") (neurips OR iclr OR icml OR cvpr) stars:>=50',
        ],
        lookbackDays: 30,
        maxResults: 18,
      },
    },
  },
  {
    slug: 'gh-mcp-coding-agents',
    discipline: 'github-radar',
    name: 'AI Agent / MCP 生态热门新星',
    shortName: 'Agent / MCP',
    tier: 'TOP_LAB',
    tierLabel: '前沿生态',
    accessTier: 'A',
    category: '工具与前端',
    source: {
      id: 'gh-src-mcp-agents',
      name: 'GitHub Agent & MCP 热门新星',
      kind: 'github_query',
      enabled: true,
      authorityScore: 8.9,
      builtIn: false,
      config: {
        kind: 'github_query',
        queries: ['(topic:mcp OR topic:ai-agent OR "coding agent") stars:>=50'],
        lookbackDays: 21,
        maxResults: 18,
      },
    },
  },
];

export function getJournalCatalog(discipline: DisciplineId): JournalCatalogEntry[] {
  return JOURNAL_CATALOG.filter((j) => j.discipline === discipline);
}

export function getJournalSourceBySlug(slug: string): SourceUpsertInput | undefined {
  return JOURNAL_CATALOG.find((j) => j.slug === slug)?.source;
}

export function buildJournalTierImportBundle(
  discipline: DisciplineId,
  tiers: JournalTier[],
): StudioImportBundle {
  const tierSet = new Set(tiers);
  const sources = JOURNAL_CATALOG.filter(
    (j) => j.discipline === discipline && tierSet.has(j.tier),
  ).map((j) => j.source);
  return { sources, topics: [] };
}

export function buildOpenAccessImportBundle(
  discipline: DisciplineId,
  accessTiers: SourceAccessTier[] = ['A', 'B'],
): StudioImportBundle {
  const tierSet = new Set(accessTiers);
  const sources = JOURNAL_CATALOG.filter(
    (j) => j.discipline === discipline && tierSet.has(j.accessTier),
  ).map((j) => j.source);
  return { sources, topics: [] };
}

const CATALOG_ACCESS_BY_ID = new Map<string, SourceAccessTier>(
  JOURNAL_CATALOG.filter((j) => Boolean(j.source.id)).map((j) => [j.source.id!, j.accessTier]),
);
const CATALOG_ACCESS_BY_URL = new Map<string, SourceAccessTier>(
  JOURNAL_CATALOG.filter((j) => j.source.config.kind === 'rss_feed').map((j) => [
    (j.source.config as { url: string }).url.toLowerCase(),
    j.accessTier,
  ]),
);

/**
 * Classifies any configured source (built-in, catalog, or custom) into full-text
 * availability tier A (Direct Full Text), B (Gold OA), C (OA Mirror Fallback), or D (Web HTML).
 */
export function classifySourceAccessTier(source: {
  id?: string;
  kind: SourceUpsertInput['kind'];
  config: SourceUpsertInput['config'];
}): SourceAccessTier {
  if (source.id && CATALOG_ACCESS_BY_ID.has(source.id)) {
    return CATALOG_ACCESS_BY_ID.get(source.id)!;
  }
  if (source.config.kind !== 'rss_feed') {
    return 'A';
  }
  const urlLower = source.config.url.toLowerCase();
  if (CATALOG_ACCESS_BY_URL.has(urlLower)) {
    return CATALOG_ACCESS_BY_URL.get(urlLower)!;
  }
  if (
    /(?:plos\.org|biomedcentral\.com|elifesciences\.org|jmlr\.org|eprint\.iacr\.org|mdpi\.com|frontiersin\.org|ncomms\.rss|npj|commsbio|commsmed|bmj\.com)/i.test(
      urlLower,
    )
  ) {
    return 'B';
  }
  if (
    /(?:nature\.com|science\.org|cell\.com|thelancet\.com|nejm\.org|jamanetwork\.com|academic\.oup\.com|ieeexplore\.ieee\.org|dl\.acm\.org|sciencedirect\.com|pnas\.org|ahajournals\.org|ascopubs\.org)/i.test(
      urlLower,
    )
  ) {
    return 'C';
  }
  return source.config.itemType === 'paper' ? 'C' : 'D';
}
