import { useRegisterSW } from 'virtual:pwa-register/react';

export default function SwUpdateToast() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisterError(err) {
      // Non-fatal in dev or restricted browser contexts.
      if (import.meta.env.DEV) {
        console.warn('[sw] registration skipped:', err?.message || err);
      }
    },
  });

  if (!needRefresh) {
    return null;
  }

  return (
    <div
      role="status"
      className="fixed z-50 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm flex items-center justify-between gap-3 px-4 py-3 kb-surface-card shadow-2xl"
      style={{
        bottom: 'calc(var(--kb-bottom-nav-height) + env(safe-area-inset-bottom, 0px) + 0.75rem)',
        borderColor: 'var(--kb-focus)',
      }}
    >
      <span className="text-sm font-semibold" style={{ color: 'var(--kb-text)' }}>
        Update available
      </span>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => updateServiceWorker(true)}
          className="kb-btn-primary"
          style={{ padding: '0.4rem 0.9rem', fontSize: '0.8125rem', minHeight: '2.25rem' }}
        >
          Reload
        </button>
        <button
          type="button"
          aria-label="Dismiss update notice"
          onClick={() => setNeedRefresh(false)}
          className="kb-focusable rounded-full px-2 py-1 text-xs font-semibold"
          style={{
            color: 'var(--kb-text-secondary)',
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            minHeight: '2.25rem',
            minWidth: '2.25rem',
          }}
        >
          ✕
        </button>
      </div>
    </div>
  );
}
