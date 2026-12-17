import type { ReaderTheme } from '../types/paper';

const THEME_META_COLOR: Record<ReaderTheme, string> = {
  tactical: '#070b14',
  light: '#f4f7fb',
  sepia: '#f4ecd8',
  oled: '#000000',
};

export function applyTheme(theme: ReaderTheme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', THEME_META_COLOR[theme] ?? THEME_META_COLOR.light);
  }
  try {
    localStorage.setItem('paperpulse_theme', theme);
  } catch {
    // ignore storage errors
  }
}

export function getInitialTheme(): ReaderTheme {
  try {
    const saved = localStorage.getItem('paperpulse_theme');
    if (saved === 'tactical' || saved === 'light' || saved === 'sepia' || saved === 'oled') {
      return saved;
    }
  } catch {
    // ignore
  }
  return 'light';
}
