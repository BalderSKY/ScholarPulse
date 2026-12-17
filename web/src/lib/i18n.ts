import { useCallback, useEffect, useState } from 'react';
import type { AppLanguage } from '../types/paper';
import { saveReaderPrefs } from './db';

const LANG_STORAGE_KEY = 'scholarpulse_lang_v1';

type LangListener = (lang: AppLanguage) => void;
const listeners = new Set<LangListener>();

export function normalizeAppLanguage(raw: unknown): AppLanguage {
  return raw === 'en' ? 'en' : 'zh';
}

export function getInitialLanguage(): AppLanguage {
  if (typeof window === 'undefined') return 'zh';
  try {
    const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // ignore storage access errors
  }
  return 'zh';
}

let currentLanguage: AppLanguage = getInitialLanguage();

export function getCurrentLanguage(): AppLanguage {
  return currentLanguage;
}

export function applyLanguage(lang: AppLanguage): void {
  const next = normalizeAppLanguage(lang);
  currentLanguage = next;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next === 'en' ? 'en' : 'zh-CN';
    document.documentElement.dataset.lang = next;
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, next);
    } catch {
      // ignore storage quota errors
    }
  }
  for (const fn of listeners) {
    fn(next);
  }
}

export function subscribeLanguageChanges(listener: LangListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function pickLocalized(lang: AppLanguage, zh: string, en: string): string {
  return lang === 'en' ? en : zh;
}

/**
 * Translates well-known built-in workspace display names when switching UI language
 * while leaving user-created custom workspace titles untouched.
 */
export function localizeWorkspaceName(
  wsId: string,
  name: string,
  lang: AppLanguage,
): string {
  if (lang !== 'en') return name;
  if (wsId === 'ai-cs' || name === 'AI / 计算机前沿') return 'AI / CS Research';
  if (wsId === 'medicine' || name === '生物医学 / 临床循证') return 'Biomedical & Clinical';
  if (wsId === 'github-radar' || name === 'GitHub 开源雷达' || name === 'GitHub 开源与数学雷达') {
    return 'GitHub OSS Radar';
  }
  return name;
}

export function localizeResearcherRankTitle(level: number, zhTitle: string, lang: AppLanguage): string {
  if (lang !== 'en') return zhTitle;
  const titles: Record<number, string> = {
    1: 'Field Scout',
    2: 'Paper Analyst',
    3: 'Domain Specialist',
    4: 'Principal Investigator',
    5: 'Frontier Architect',
    6: 'Distinguished Fellow',
  };
  return titles[level] ?? 'Frontier Researcher';
}

export function useAppLanguage(): {
  lang: AppLanguage;
  isEn: boolean;
  t: (zh: string, en: string) => string;
  setLanguage: (next: AppLanguage) => Promise<void>;
} {
  const [lang, setLangState] = useState<AppLanguage>(() => getCurrentLanguage());

  useEffect(() => {
    setLangState(getCurrentLanguage());
    return subscribeLanguageChanges((next) => {
      setLangState(next);
    });
  }, []);

  const t = useCallback(
    (zh: string, en: string) => (lang === 'en' ? en : zh),
    [lang],
  );

  const setLanguage = useCallback(async (next: AppLanguage) => {
    const normalized = normalizeAppLanguage(next);
    applyLanguage(normalized);
    await saveReaderPrefs({ language: normalized });
  }, []);

  return { lang, isEn: lang === 'en', t, setLanguage };
}
