// Central API & WebSocket URL helper.
// When VITE_API_URL / VITE_WS_URL are unset (local dev proxy & single-origin Render Docker),
// every call stays same-origin. On split deployments (e.g. Vercel -> Render), set both env vars.

function trimTrailingSlashes(raw) {
  return String(raw ?? '').trim().replace(/\/+$/, '');
}

function getEnv() {
  let VITE_API_URL;
  let VITE_WS_URL;
  try {
    VITE_API_URL = import.meta.env.VITE_API_URL;
  } catch {}
  try {
    VITE_WS_URL = import.meta.env.VITE_WS_URL;
  } catch {}
  return { VITE_API_URL, VITE_WS_URL };
}

export function resolveApiBase(env = getEnv()) {
  return trimTrailingSlashes(env.VITE_API_URL);
}

export function resolveWsBase(env = getEnv(), win = typeof window !== 'undefined' ? window : undefined) {
  const explicit = trimTrailingSlashes(env.VITE_WS_URL);
  if (explicit) return explicit;

  const apiBase = resolveApiBase(env);
  if (apiBase) {
    if (apiBase.startsWith('https://')) return `wss://${apiBase.slice('https://'.length)}`;
    if (apiBase.startsWith('http://')) return `ws://${apiBase.slice('http://'.length)}`;
  }

  if (win?.location?.host) {
    const protocol = win.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${win.location.host}`;
  }

  return '';
}

function normalizePath(path) {
  const s = String(path ?? '');
  return s.startsWith('/') ? s : `/${s}`;
}

export function apiUrl(path, env = getEnv()) {
  return `${resolveApiBase(env)}${normalizePath(path)}`;
}

export function wsUrl(
  path,
  env = getEnv(),
  win = typeof window !== 'undefined' ? window : undefined
) {
  return `${resolveWsBase(env, win)}${normalizePath(path)}`;
}
