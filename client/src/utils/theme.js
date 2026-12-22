export const THEME_STORAGE_KEY = 'krikbuzz_theme';
export const DEFAULT_THEME = 'dark';

export const THEME_META_COLORS = {
  light: '#f5f7fb',
  dark: '#070a12',
};

export function normalizeTheme(value) {
  return value === 'light' ? 'light' : 'dark';
}

export function readStoredTheme() {
  if (typeof window === 'undefined') return DEFAULT_THEME;
  try {
    return normalizeTheme(window.localStorage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME;
  }
}

export function getActiveTheme() {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement?.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') return attr;
  }
  return readStoredTheme();
}

export function applyTheme(theme) {
  const next = normalizeTheme(theme);
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', next);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', THEME_META_COLORS[next]);
    }
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors in private browsing.
    }
  }
  return next;
}
