import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Bookmark,
  Download,
  FileSearch,
  Headphones,
  Languages,
  List,
  Loader2,
  Network,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Type,
  Wrench,
  X,
} from 'lucide-react';
import type {
  BilingualMode,
  PaperItem,
  ReaderFontSize,
  ReaderPreferences,
  ReaderTheme,
  TranslationEngine,
  TtsRate,
} from '../types/paper';
import { buildStudyCardTtsText, safeExternalHttpUrl } from '../lib/markdown';
import { useAppLanguage } from '../lib/i18n';

export type TypographyTab = 'display' | 'fulltext' | 'tools';

interface ReaderToolbarProps {
  paper: PaperItem;
  prefs: ReaderPreferences;
  isBookmarked: boolean;
  hasNote: boolean;
  onUpdatePrefs: (partial: Partial<ReaderPreferences>) => void;
  onSetBilingualMode?: (mode: BilingualMode) => void;
  onSetTranslationEngine?: (engine: TranslationEngine) => void;
  onTranslateAllRemaining?: () => void;
  onForceRetranslate?: () => void;
  onStopTranslation?: () => void;
  translatedCount?: number;
  totalTranslatableCount?: number;
  isTranslating?: boolean;
  activeEngineLabel?: string;
  translateNotice?: string | null;
  onDismissTranslateNotice?: () => void;
  needsFullText?: boolean;
  refreshingFullText?: boolean;
  discoveredPdfUrl?: string | null;
  onRefreshFullText?: () => void;
  renderFullTextPanel?: (closePanel: () => void) => ReactNode;
  typographySheetRequest?: { tab: TypographyTab; seq: number } | null;
  onOpenToc: () => void;
  onOpenNotes: () => void;
}

const FONT_SIZES: ReaderFontSize[] = ['S', 'M', 'L'];
const THEMES: Array<{ value: ReaderTheme; labelZh: string; labelEn: string; swatch: string }> = [
  { value: 'tactical', labelZh: '战术暗', labelEn: 'Tactical', swatch: '#0e1525' },
  { value: 'light', labelZh: '亮色', labelEn: 'Light', swatch: '#ffffff' },
  { value: 'sepia', labelZh: '护眼', labelEn: 'Sepia', swatch: '#f4ecd8' },
  { value: 'oled', labelZh: '纯黑', labelEn: 'OLED', swatch: '#000000' },
];
const TTS_RATES: TtsRate[] = [1, 1.25, 1.5];
const BILINGUAL_MODES: Array<{ id: BilingualMode; labelZh: string; labelEn: string }> = [
  { id: 'original', labelZh: '原文', labelEn: 'Original' },
  { id: 'bilingual', labelZh: '双语对照', labelEn: 'Bilingual' },
  { id: 'zh', labelZh: '纯中文', labelEn: 'Chinese' },
];
const TRANSLATION_ENGINES: Array<{ id: TranslationEngine; labelZh: string; labelEn: string }> = [
  { id: 'deepl', labelZh: 'DeepL', labelEn: 'DeepL' },
  { id: 'free_nmt', labelZh: '免Key机翻', labelEn: 'Free NMT' },
  { id: 'byok', labelZh: 'BYOK', labelEn: 'BYOK' },
];

export function ReaderToolbar({
  paper,
  prefs,
  isBookmarked,
  hasNote,
  onUpdatePrefs,
  onSetBilingualMode,
  onSetTranslationEngine,
  onTranslateAllRemaining,
  onForceRetranslate,
  onStopTranslation,
  translatedCount = 0,
  totalTranslatableCount = 0,
  isTranslating = false,
  activeEngineLabel,
  translateNotice,
  onDismissTranslateNotice,
  needsFullText = false,
  refreshingFullText = false,
  discoveredPdfUrl,
  onRefreshFullText,
  renderFullTextPanel,
  typographySheetRequest,
  onOpenToc,
  onOpenNotes,
}: ReaderToolbarProps) {
  const { isEn, t } = useAppLanguage();
  const [showTypography, setShowTypography] = useState(false);
  const [activeTab, setActiveTab] = useState<TypographyTab>('display');
  const [showTts, setShowTts] = useState(false);
  const [ttsState, setTtsState] = useState<'idle' | 'playing' | 'paused'>('idle');
  const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const ttsRunIdRef = useRef(0);

  useEffect(() => {
    if (!typographySheetRequest) return;
    setShowTts(false);
    setActiveTab(typographySheetRequest.tab);
    setShowTypography(true);
  }, [typographySheetRequest]);

  useEffect(() => {
    return () => {
      ttsRunIdRef.current += 1;
      activeUtteranceRef.current = null;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [paper.id]);

  const startSpeaking = (rate: TtsRate) => {
    if (!ttsSupported) return;
    const synth = window.speechSynthesis;
    const runId = ++ttsRunIdRef.current;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(buildStudyCardTtsText(paper));
    utterance.lang = 'zh-CN';
    utterance.rate = rate;
    utterance.onend = () => {
      if (ttsRunIdRef.current === runId) {
        activeUtteranceRef.current = null;
        setTtsState('idle');
      }
    };
    utterance.onerror = (ev) => {
      if (ttsRunIdRef.current !== runId) return;
      if (ev.error === 'canceled' || ev.error === 'interrupted') return;
      activeUtteranceRef.current = null;
      setTtsState('idle');
    };
    activeUtteranceRef.current = utterance;
    synth.speak(utterance);
    setTtsState('playing');
  };

  const handleTtsPlayPause = () => {
    if (!ttsSupported) return;
    const synth = window.speechSynthesis;
    if (ttsState === 'idle') {
      startSpeaking(prefs.ttsRate);
    } else if (ttsState === 'playing') {
      synth.pause();
      setTtsState('paused');
    } else {
      synth.resume();
      setTtsState('playing');
    }
  };

  const handleTtsStop = () => {
    if (!ttsSupported) return;
    window.speechSynthesis.cancel();
    setTtsState('idle');
  };

  const handleCycleRate = () => {
    const idx = TTS_RATES.indexOf(prefs.ttsRate);
    const nextRate = TTS_RATES[(idx + 1) % TTS_RATES.length];
    onUpdatePrefs({ ttsRate: nextRate });
    if (ttsState === 'playing') {
      startSpeaking(nextRate);
    }
  };

  const closePanels = () => {
    setShowTypography(false);
    setShowTts(false);
  };

  const directPdfHref = safeExternalHttpUrl(discoveredPdfUrl ?? paper.links.pdf_url);
  const externalHref =
    directPdfHref ??
    safeExternalHttpUrl(
      paper.links.primary_url ??
        paper.links.arxiv_url ??
        paper.links.hf_url ??
        paper.links.github_repo,
    );

  const remainingCount = Math.max(0, totalTranslatableCount - translatedCount);

  return (
    <>
      {(showTypography || showTts) && (
        <div
          aria-hidden="true"
          onClick={closePanels}
          className="fixed inset-0 z-[35] bg-black/25"
        />
      )}

      <div
        className={`fixed bottom-0 left-0 right-0 pointer-events-none ${
          showTypography || showTts ? 'z-40' : 'z-30'
        }`}
      >
        <div className="mx-auto max-w-2xl px-2.5 sm:px-3 relative pointer-events-auto">
          {/* Unified 3-Tab Reading Control Center (Display & Translation / Full Text & Mirrors / Tools) */}
          {showTypography && (
            <div
              data-testid="typography-popover"
              className="sp-popover-up mb-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-2xl overflow-hidden flex flex-col max-h-[75vh]"
            >
              {/* Segmented Sheet Tabs */}
              <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border)] bg-[var(--surface-muted)]/60 shrink-0">
                <div className="inline-flex items-center gap-1 rounded-xl bg-[var(--surface)] border border-[var(--border)] p-0.5 flex-1 min-w-0">
                  <button
                    type="button"
                    data-testid="typography-tab-display"
                    onClick={() => setActiveTab('display')}
                    className={`flex-1 inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition-colors ${
                      activeTab === 'display'
                        ? 'bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{t('排版与翻译', 'Display')}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="typography-tab-fulltext"
                    onClick={() => setActiveTab('fulltext')}
                    className={`relative flex-1 inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition-colors ${
                      activeTab === 'fulltext'
                        ? 'bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                    }`}
                  >
                    <FileSearch className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{t('全文与镜像', 'Full Text')}</span>
                    {needsFullText && activeTab !== 'fulltext' && (
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="typography-tab-tools"
                    onClick={() => setActiveTab('tools')}
                    className={`flex-1 inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition-colors ${
                      activeTab === 'tools'
                        ? 'bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                    }`}
                  >
                    <Wrench className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{t('工具', 'Tools')}</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setShowTypography(false)}
                  aria-label={t('关闭排版面板', 'Close display panel')}
                  className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface)] shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Tab Content Body */}
              <div className="p-3.5 overflow-y-auto space-y-3">
                {activeTab === 'display' && (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text-secondary)]">
                        {t('字号', 'Size')}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {FONT_SIZES.map((size) => (
                          <button
                            key={size}
                            type="button"
                            data-testid={`font-size-${size}`}
                            onClick={() => onUpdatePrefs({ fontSize: size })}
                            className={`min-w-[2.5rem] rounded-lg px-2.5 py-1 text-xs font-semibold sp-press ${
                              prefs.fontSize === size
                                ? 'bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                                : 'bg-[var(--surface-muted)] text-[var(--text-secondary)] hover:text-[var(--text)]'
                            }`}
                          >
                            {size}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text-secondary)]">
                        {t('主题', 'Theme')}
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap justify-end">
                        {THEMES.map((item) => (
                          <button
                            key={item.value}
                            type="button"
                            data-testid={`theme-${item.value}`}
                            onClick={() => onUpdatePrefs({ theme: item.value })}
                            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium border sp-press ${
                              prefs.theme === item.value
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] shadow-xs'
                                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]'
                            }`}
                          >
                            <span
                              className="w-3 h-3 rounded-full border border-black/20 shrink-0"
                              style={{ backgroundColor: item.swatch }}
                            />
                            <span>{isEn ? item.labelEn : item.labelZh}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* In-page translation controls unified inside Display tab */}
                    <div className="pt-2.5 border-t border-[var(--border)] space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--text-secondary)]">
                          <Languages className="w-3.5 h-3.5 text-[var(--accent)]" />
                          <span>{t('页内翻译', 'Translation')}</span>
                        </span>
                        <div className="inline-flex items-center rounded-lg bg-[var(--surface-muted)] p-0.5">
                          {BILINGUAL_MODES.map((m) => {
                            const active = prefs.bilingualMode === m.id;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                data-testid={`typography-bilingual-${m.id}`}
                                onClick={() => {
                                  if (onSetBilingualMode) onSetBilingualMode(m.id);
                                  else onUpdatePrefs({ bilingualMode: m.id });
                                }}
                                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                                  active
                                    ? 'bg-[var(--accent)] text-[var(--btn-accent-text)] shadow-xs'
                                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                                }`}
                              >
                                {isEn ? m.labelEn : m.labelZh}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {prefs.bilingualMode !== 'original' && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-[var(--text-muted)]">
                              {t('翻译引擎', 'Engine')}
                            </span>
                            <div className="inline-flex items-center gap-1 rounded-lg bg-[var(--surface-muted)] p-0.5">
                              {TRANSLATION_ENGINES.map((eng) => {
                                const active = (prefs.translationEngine ?? 'free_nmt') === eng.id;
                                return (
                                  <button
                                    key={eng.id}
                                    type="button"
                                    data-testid={`typography-engine-${eng.id}`}
                                    onClick={() => {
                                      if (onSetTranslationEngine) onSetTranslationEngine(eng.id);
                                      else onUpdatePrefs({ translationEngine: eng.id });
                                    }}
                                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                                      active
                                        ? 'bg-[var(--surface)] text-[var(--accent-text)] shadow-xs'
                                        : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                                    }`}
                                  >
                                    {isEn ? eng.labelEn : eng.labelZh}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                            <span
                              data-testid="bilingual-status"
                              className="inline-flex items-center gap-1 tabular-nums"
                            >
                              {isTranslating && (
                                <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
                              )}
                              {isTranslating
                                ? t(
                                    `${activeEngineLabel ?? '译'} 翻译中 ${translatedCount}/${totalTranslatableCount} 段`,
                                    `Translating ${translatedCount}/${totalTranslatableCount}`,
                                  )
                                : t(
                                    `已译 ${translatedCount}/${totalTranslatableCount} 段`,
                                    `Translated ${translatedCount}/${totalTranslatableCount}`,
                                  )}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {isTranslating && onStopTranslation ? (
                                <button
                                  type="button"
                                  data-testid="typography-stop-translate-btn"
                                  onClick={onStopTranslation}
                                  className="rounded-md border border-red-500/35 bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold text-red-500"
                                >
                                  {t('停止', 'Stop')}
                                </button>
                              ) : (
                                <>
                                  {remainingCount > 0 && onTranslateAllRemaining && (
                                    <button
                                      type="button"
                                      data-testid="typography-translate-all-btn"
                                      onClick={onTranslateAllRemaining}
                                      className="rounded-md border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-text)]"
                                    >
                                      {t(`译全篇(${remainingCount})`, `Translate All (${remainingCount})`)}
                                    </button>
                                  )}
                                  {translatedCount > 0 && onForceRetranslate && (
                                    <button
                                      type="button"
                                      data-testid="typography-retranslate-btn"
                                      onClick={onForceRetranslate}
                                      className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)]"
                                    >
                                      <RotateCcw className="w-2.5 h-2.5" />
                                      <span>{t('重译', 'Redo')}</span>
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          </div>

                          {translateNotice && (
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                              <span className="min-w-0">{translateNotice}</span>
                              {remainingCount > 0 && !isTranslating && onTranslateAllRemaining && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onDismissTranslateNotice?.();
                                    onTranslateAllRemaining();
                                  }}
                                  className="shrink-0 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-semibold"
                                >
                                  {t('重试', 'Retry')}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}

                {activeTab === 'fulltext' && renderFullTextPanel && (
                  renderFullTextPanel(() => setShowTypography(false))
                )}

                {activeTab === 'tools' && (
                  <div className="space-y-2">
                    <Link
                      to={`/map?paperId=${encodeURIComponent(paper.id)}`}
                      data-testid="reader-goto-map-btn"
                      onClick={() => setShowTypography(false)}
                      className="w-full flex items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-2.5 text-xs font-semibold text-[var(--accent-text)] sp-press"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Network className="w-4 h-4 shrink-0" />
                        <span>{t('反推前置知识树', 'Prerequisite Knowledge Tree')}</span>
                      </span>
                      <span className="text-[11px] opacity-75">→</span>
                    </Link>

                    <div className="grid grid-cols-2 gap-2">
                      {onRefreshFullText && (
                        <button
                          type="button"
                          disabled={refreshingFullText}
                          onClick={() => {
                            onRefreshFullText();
                            setActiveTab('fulltext');
                          }}
                          className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-xs font-semibold text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50 sp-press"
                        >
                          {refreshingFullText ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5 text-[var(--accent)]" />
                          )}
                          <span>{refreshingFullText ? t('拉取中', 'Fetching') : t('刷新全文', 'Refetch')}</span>
                        </button>
                      )}

                      {externalHref && (
                        <a
                          href={externalHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 sp-press"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{directPdfHref ? t('下载 PDF', 'Download PDF') : t('打开原站', 'Open Source')}</span>
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TTS Mini Control Bar */}
          {showTts && (
            <div
              data-testid="tts-controls"
              className="sp-popover-up mb-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3.5 py-2.5 shadow-2xl flex items-center justify-between gap-2"
            >
              {!ttsSupported ? (
                <span className="text-xs text-[var(--text-muted)]">
                  {t('当前浏览器不支持 Web Speech 语音播报', 'Web Speech synthesis is not supported in this browser')}
                </span>
              ) : (
                <>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--text)] truncate">
                      {t('听读精读卡', 'Listen to Summary')}
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {ttsState === 'playing'
                        ? t('正在播报中...', 'Playing...')
                        : ttsState === 'paused'
                          ? t('已暂停', 'Paused')
                          : t('点击播放中文精读摘要', 'Tap to play audio summary')}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      data-testid="tts-speed-btn"
                      onClick={handleCycleRate}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-1 text-xs font-semibold text-[var(--text)] tabular-nums"
                    >
                      {prefs.ttsRate.toFixed(prefs.ttsRate === 1 ? 1 : 2).replace(/0$/, '')}x
                    </button>
                    <button
                      type="button"
                      data-testid="tts-play-pause"
                      onClick={handleTtsPlayPause}
                      aria-label={ttsState === 'playing' ? t('暂停朗读', 'Pause') : t('开始朗读', 'Play')}
                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-medium text-[var(--btn-accent-text)]"
                    >
                      {ttsState === 'playing' ? (
                        <Pause className="w-3.5 h-3.5" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      <span>{ttsState === 'playing' ? t('暂停', 'Pause') : t('播放', 'Play')}</span>
                    </button>
                    {ttsState !== 'idle' && (
                      <button
                        type="button"
                        data-testid="tts-stop"
                        onClick={handleTtsStop}
                        aria-label={t('停止朗读', 'Stop')}
                        className="rounded-lg bg-[var(--surface-muted)] p-1.5 text-[var(--text-secondary)]"
                      >
                        <Square className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Bottom Floating Toolbar Bar */}
        <div className="border-t border-[var(--border)] bg-[var(--surface-elevated)] shadow-[0_-6px_22px_rgba(0,0,0,0.08)] safe-pb pointer-events-auto">
          <div className="mx-auto max-w-2xl grid grid-cols-4 gap-1 px-2 py-1.5">
            <button
              type="button"
              data-testid="toolbar-typography-btn"
              onClick={() => {
                setShowTypography((v) => !v);
                setShowTts(false);
              }}
              className={`relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium sp-press ${
                showTypography
                  ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]'
              }`}
            >
              <Type className="w-4 h-4" />
              <span>{t('排版', 'Display')}</span>
              {needsFullText && !showTypography && (
                <span className="absolute top-1.5 right-6 w-1.5 h-1.5 rounded-full bg-amber-500" />
              )}
            </button>

            <button
              type="button"
              data-testid="toolbar-toc-btn"
              onClick={() => {
                setShowTypography(false);
                setShowTts(false);
                onOpenToc();
              }}
              className="flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] sp-press"
            >
              <List className="w-4 h-4" />
              <span>{t('目录', 'Outline')}</span>
            </button>

            <button
              type="button"
              data-testid="toolbar-tts-btn"
              onClick={() => {
                setShowTts((v) => !v);
                setShowTypography(false);
              }}
              className={`relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium sp-press ${
                showTts || ttsState === 'playing'
                  ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]'
              }`}
            >
              <Headphones className={`w-4 h-4 ${ttsState === 'playing' ? 'animate-pulse' : ''}`} />
              <span>{ttsState === 'playing' ? t('播报中', 'Playing') : t('听读', 'Listen')}</span>
            </button>

            <button
              type="button"
              data-testid="toolbar-notes-btn"
              onClick={() => {
                setShowTypography(false);
                setShowTts(false);
                onOpenNotes();
              }}
              className="relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] sp-press"
            >
              <Bookmark
                className={`w-4 h-4 ${isBookmarked ? 'text-[var(--accent)]' : ''}`}
                fill={isBookmarked ? 'currentColor' : 'none'}
              />
              <span>{t('笔记/导出', 'Notes')}</span>
              {hasNote && (
                <span className="absolute top-1 right-5 w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
              )}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
