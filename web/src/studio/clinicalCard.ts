import type {
  ClinicalEvidenceCard,
  ClinicalPico,
  ClinicalStudyDesign,
  EvidenceLevel,
} from '../types/paper';

export interface ClinicalCardExtractInput {
  title: string;
  abstract: string;
  journal?: string | null;
  publicationTypes?: string[];
  meshTerms?: string[];
  sourceKind?: string;
}

export interface StudyDesignMeta {
  id: ClinicalStudyDesign;
  labelZh: string;
  shortLabel: string;
  levelLabel: string;
  evidenceLevel: EvidenceLevel;
  /** Semantic color token key for thin UI badges. */
  tone: 'emerald' | 'cyan' | 'amber' | 'violet' | 'slate' | 'rose';
}

export const STUDY_DESIGN_META: Record<ClinicalStudyDesign, StudyDesignMeta> = {
  meta_analysis: {
    id: 'meta_analysis',
    labelZh: '系统综述 / Meta 分析',
    shortLabel: 'Meta',
    levelLabel: 'Level I',
    evidenceLevel: 'I',
    tone: 'emerald',
  },
  guideline: {
    id: 'guideline',
    labelZh: '临床实践指南',
    shortLabel: '指南',
    levelLabel: 'Level I',
    evidenceLevel: 'I',
    tone: 'emerald',
  },
  rct: {
    id: 'rct',
    labelZh: '随机对照试验 (RCT)',
    shortLabel: 'RCT',
    levelLabel: 'Level I',
    evidenceLevel: 'I',
    tone: 'emerald',
  },
  cohort: {
    id: 'cohort',
    labelZh: '队列研究 (Cohort)',
    shortLabel: '队列',
    levelLabel: 'Level II',
    evidenceLevel: 'II',
    tone: 'cyan',
  },
  case_control: {
    id: 'case_control',
    labelZh: '病例对照研究',
    shortLabel: '病例对照',
    levelLabel: 'Level III',
    evidenceLevel: 'III',
    tone: 'cyan',
  },
  case_report: {
    id: 'case_report',
    labelZh: '病例报告 / 系列',
    shortLabel: '病例报告',
    levelLabel: 'Level IV',
    evidenceLevel: 'IV',
    tone: 'slate',
  },
  basic_science: {
    id: 'basic_science',
    labelZh: '基础医学 / 机制多组学',
    shortLabel: '基础机制',
    levelLabel: '基础研究',
    evidenceLevel: 'basic',
    tone: 'violet',
  },
  preprint: {
    id: 'preprint',
    labelZh: '预印本 (未同行评议)',
    shortLabel: '预印本',
    levelLabel: 'Preprint',
    evidenceLevel: 'preprint',
    tone: 'amber',
  },
  review: {
    id: 'review',
    labelZh: '综述 / 评论',
    shortLabel: '综述',
    levelLabel: 'Level V',
    evidenceLevel: 'V',
    tone: 'slate',
  },
  other: {
    id: 'other',
    labelZh: '临床 / 科研文献',
    shortLabel: '文献',
    levelLabel: 'Level V',
    evidenceLevel: 'V',
    tone: 'slate',
  },
};

function cleanSnippet(raw: string, maxLen = 170): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

function splitSentences(text: string): string[] {
  if (!text) return [];
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?。！？])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
}

function parseStructuredAbstractSections(abstract: string): Record<string, string> {
  const sections: Record<string, string> = {};
  if (!abstract) return sections;
  const headerRe =
    /(?:^|\n|\s)(BACKGROUND|INTRODUCTION|OBJECTIVE|OBJECTIVES|PURPOSE|IMPORTANCE|METHODS?|DESIGN|PARTICIPANTS|PATIENTS|INTERVENTIONS?|RESULTS?|FINDINGS?|OUTCOMES?|CONCLUSIONS?|INTERPRETATION)\s*:\s*/gi;
  const matches = Array.from(abstract.matchAll(headerRe));
  if (matches.length === 0) return sections;
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const key = (m[1] ?? '').toLowerCase();
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? abstract.length) : abstract.length;
    const body = abstract.slice(start, end).replace(/\s+/g, ' ').trim();
    if (!body) continue;
    if (/^(background|introduction|objective|objectives|purpose|importance)$/.test(key)) {
      sections.background = sections.background ? `${sections.background} ${body}` : body;
    } else if (/^(methods?|design|participants|patients|interventions?)$/.test(key)) {
      sections.methods = sections.methods ? `${sections.methods} ${body}` : body;
    } else if (/^(results?|findings?|outcomes?)$/.test(key)) {
      sections.results = sections.results ? `${sections.results} ${body}` : body;
    } else if (/^(conclusions?|interpretation)$/.test(key)) {
      sections.conclusions = sections.conclusions ? `${sections.conclusions} ${body}` : body;
    }
  }
  return sections;
}

function detectStudyDesign(input: ClinicalCardExtractInput): ClinicalStudyDesign {
  const pubTypes = (input.publicationTypes ?? []).map((t) => t.toLowerCase());
  const journal = (input.journal ?? '').toLowerCase();
  const text = `${input.title} ${input.abstract}`.toLowerCase();

  // Safety invariant 0: retracted / withdrawn papers must never be classified as Level I clinical evidence
  if (
    pubTypes.some((p) => p.includes('retracted') || p.includes('retraction') || p.includes('expression of concern')) ||
    /^(?:retracted|withdrawn)\s*:/i.test(input.title.trim())
  ) {
    return 'other';
  }

  // Safety invariant 1: un-peer-reviewed preprints are always marked 'preprint'
  // so clinicians never mistake them for peer-reviewed Level I evidence.
  if (
    input.sourceKind === 'biorxiv_medrxiv' ||
    journal.includes('medrxiv') ||
    journal.includes('biorxiv')
  ) {
    return 'preprint';
  }

  // 1. Authoritative PubMed PublicationType tags first
  if (pubTypes.some((p) => p.includes('practice guideline') || p === 'guideline' || p.includes('consensus'))) {
    return 'guideline';
  }
  if (pubTypes.some((p) => p.includes('meta-analysis') || p.includes('systematic review'))) {
    return 'meta_analysis';
  }
  if (pubTypes.some((p) => p.includes('randomized controlled trial') || p.includes('clinical trial, phase iii'))) {
    return 'rct';
  }
  if (pubTypes.some((p) => p.includes('case reports'))) {
    return 'case_report';
  }

  // 2. High-precision title & abstract heuristics
  if (/\b(clinical practice guideline|consensus statement|esmo guideline|nccn guideline|aha\/acc guideline)\b/i.test(text)) {
    return 'guideline';
  }
  if (/\b(meta-analysis|systematic review and meta-analysis|umbrella review|network meta-analysis)\b/i.test(text)) {
    return 'meta_analysis';
  }
  const hasHumanClinicalCue =
    /\b(patients|participants|clinical trial|cohort|hospitalized|outpatients|diagnostic accuracy|retrospective|prospective|case-control)\b/i.test(
      text,
    );
  const hasBasicScienceCue =
    /\b(single-cell|scrna-seq|spatial transcriptomics|organoid|murine|mouse model|mice|zebrafish|in vitro|cell line|crispr screen|cryo-em|knockout|xenograft|transcriptomic atlas|proteomic)\b/i.test(
      text,
    );

  // Exclude non-randomized, Mendelian randomization, study protocols, and animal-only models from Level I RCT
  const isExcludedFromRct =
    /\b(non[-\s]?randomized|non[-\s]?randomised|quasi[-\s]?randomized|mendelian randomization|study protocol|protocol for a|trial protocol)\b/i.test(
      text,
    ) ||
    pubTypes.some((p) => p.includes('protocol')) ||
    (hasBasicScienceCue && !hasHumanClinicalCue);

  if (
    !isExcludedFromRct &&
    /\b(randomized controlled trial|randomised controlled trial|randomized\s+(?:clinical\s+)?trial|randomised\s+(?:clinical\s+)?trial|double-blind|randomly assigned|phase\s*(?:2|3|ii|iii)\b[^.]{0,40}\b(?:trial|randomized|randomised))\b/i.test(
      text,
    )
  ) {
    return 'rct';
  }

  if (hasBasicScienceCue && !hasHumanClinicalCue) {
    return 'basic_science';
  }

  if (/\b(prospective cohort|retrospective cohort|cohort study|population-based cohort|longitudinal cohort|biobank cohort)\b/i.test(text)) {
    return 'cohort';
  }
  if (/\b(case-control|case control)\b/i.test(text)) {
    return 'case_control';
  }
  if (/\b(case report|case series)\b/i.test(text)) {
    return 'case_report';
  }
  if (pubTypes.some((p) => p === 'review') || /\b(narrative review|state-of-the-art review|review article)\b/i.test(text)) {
    return 'review';
  }
  if (hasBasicScienceCue) {
    return 'basic_science';
  }
  return 'other';
}

/**
 * Strictly extracts explicit sample size from text; NEVER fabricates numbers.
 */
function extractSampleSize(text: string): string | null {
  if (!text) return null;

  // Explicit `n = 1,248` or `(N=512)`
  const directN = text.match(/\b[nN]\s*=\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{2,7})\b/);
  if (directN?.[1]) {
    return `n = ${directN[1]}`;
  }

  // `randomly assigned 1,248 patients` / `enrolled a total of 420 participants`
  const verbCount = text.match(
    /\b(?:randomly assigned|randomized|randomised|enrolled|recruited|included|evaluated|analyzed|analysed|among)\s+(?:a total of\s+)?([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{2,7})\s+(?:[a-z-]+\s+){0,2}(?:patients|participants|subjects|individuals|adults|children|women|men|cases)\b/i,
  );
  if (verbCount?.[1]) {
    return `n = ${verbCount[1]}`;
  }

  // `12,400 patients` / `32 randomized trials`
  const nounCount = text.match(
    /\b([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{2,7})\s+(?:[a-z-]+\s+){0,2}(?:patients|participants|subjects|individuals|adults|cases|studies|trials)\b/i,
  );
  if (nounCount?.[1]) {
    const unit = nounCount[0].toLowerCase();
    if (unit.includes('studies') || unit.includes('trials')) {
      return `${nounCount[1]} studies`;
    }
    return `n = ${nounCount[1]}`;
  }

  return null;
}

/**
 * Extracts explicit primary statistical effect size / endpoint (HR, OR, RR, CI, p, AUC, OS/PFS).
 * Returns null if absent (zero fabrication).
 */
function extractPrimaryEndpoint(text: string): string | null {
  if (!text) return null;
  const sentences = splitSentences(text);
  const statRe =
    /\b(HR|hazard ratio|OR|odds ratio|RR|relative risk|AUC|AUROC|C-index|95%\s*CI|median\s+(?:overall\s+survival|OS|PFS|progression-free survival)|ARR|NNT)\b|[pP]\s*[<=>]\s*0?\.\d+/;

  for (const s of sentences) {
    if (statRe.test(s)) {
      // If parenthetical statistical clause exists, prefer keeping concise sentence
      return cleanSnippet(s, 160);
    }
  }
  return null;
}

function buildPico(
  input: ClinicalCardExtractInput,
  variant: 'clinical' | 'basic_science',
  sections: Record<string, string>,
  primaryEndpoint: string | null,
): ClinicalPico {
  const sentences = splitSentences(input.abstract);
  const methodsText = sections.methods ?? '';
  const resultsText = sections.results ?? '';
  const conclusionsText = sections.conclusions ?? '';
  const backgroundText = sections.background ?? '';

  if (variant === 'basic_science') {
    const modelSentence =
      sentences.find((s) => /\b(mouse|mice|murine|organoid|in vitro|cell line|single-cell|spatial|model|human tissue|zebrafish)\b/i.test(s)) ??
      backgroundText ??
      sentences[0] ??
      input.title;
    const targetSentence =
      sentences.find((s) => /\b(pathway|signaling|axis|receptor|gene|protein|crispr|knockout|inhibit|target|transcription|cytokine|cxcl|tgf)\b/i.test(s)) ??
      methodsText ??
      sentences[1] ??
      input.title;
    const validationSentence =
      sentences.find((s) => /\b(validate|control|wild-type|compared|co-culture|sequencing|assay|rescue|ablation)\b/i.test(s)) ??
      (methodsText || '详见全文实验对照与方法章节');
    const findingSentence =
      primaryEndpoint ??
      (resultsText || conclusionsText || sentences[sentences.length - 1] || '详见摘要与正文核心发现');

    return {
      population: cleanSnippet(modelSentence, 150) || cleanSnippet(input.title, 150),
      intervention: cleanSnippet(targetSentence, 150) || '详见原文核心机制靶点',
      comparator: cleanSnippet(validationSentence, 150) || '详见原文对照设计',
      outcome: cleanSnippet(findingSentence, 170) || '详见原文实验结论',
    };
  }

  // Clinical PICO extraction
  const popSentence =
    sentences.find((s) => /\b(patients|participants|adults|children|women|men|individuals|subjects|with\s+[a-z])/i.test(s)) ??
    methodsText ??
    backgroundText ??
    input.title;

  const interventionSentence =
    sentences.find((s) => /\b(receive|assigned to|treated with|administered|undergoing|intervention|therapy|vaccine|screening|model|algorithm)\b/i.test(s)) ??
    methodsText ??
    input.title;

  const comparatorMatch = input.abstract.match(
    /\b(?:compared with|versus|vs\.?|or matching|or standard of care|or usual care|or placebo)\s+([^.;,]{3,80})/i,
  );
  const comparatorSentence =
    comparatorMatch?.[0] ??
    sentences.find((s) => /\b(placebo|standard of care|usual care|control group|active comparator|sham|baseline)\b/i.test(s)) ??
    '常规对照 / 标准治疗（详见全文方法）';

  const outcomeSentence =
    primaryEndpoint ??
    (resultsText || conclusionsText || sentences[sentences.length - 1] || '详见摘要与正文结果章节');

  return {
    population: cleanSnippet(popSentence, 150) || cleanSnippet(input.title, 150),
    intervention: cleanSnippet(interventionSentence, 150) || cleanSnippet(input.title, 150),
    comparator: cleanSnippet(comparatorSentence, 140),
    outcome: cleanSnippet(outcomeSentence, 170),
  };
}

export function extractClinicalEvidenceCard(input: ClinicalCardExtractInput): ClinicalEvidenceCard {
  const safeTitle = (input.title ?? '').trim();
  const safeAbstract = (input.abstract ?? '').trim();
  const combined = `${safeTitle}\n${safeAbstract}`;
  const sections = parseStructuredAbstractSections(safeAbstract);
  const studyDesign = detectStudyDesign(input);
  const meta = STUDY_DESIGN_META[studyDesign];
  const cardVariant: 'clinical' | 'basic_science' =
    studyDesign === 'basic_science' ? 'basic_science' : 'clinical';

  const sampleSize = extractSampleSize(combined);
  const primaryEndpoint = extractPrimaryEndpoint(sections.results || safeAbstract);
  const pico = buildPico(input, cardVariant, sections, primaryEndpoint);

  const rawTakeaway =
    sections.conclusions ||
    primaryEndpoint ||
    splitSentences(safeAbstract).slice(-1)[0] ||
    safeTitle;
  const clinicalTakeaway = cleanSnippet(rawTakeaway, 180) || '详见原文摘要与循证正文。';

  return {
    study_design: studyDesign,
    evidence_level: meta.evidenceLevel,
    sample_size: sampleSize,
    primary_endpoint: primaryEndpoint,
    pico,
    clinical_takeaway: clinicalTakeaway,
    card_variant: cardVariant,
  };
}
