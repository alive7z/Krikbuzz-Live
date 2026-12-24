import { useEffect, useState } from 'react';
import { apiUrl } from '../config.js';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

function isPushSupported() {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

function isIosNonStandalone() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua);
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
  return isIos && !isStandalone;
}

function BellIcon({ active }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill={active ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

export default function PushAlertToggle({ token, user, onUnauthorized }) {
  const [serverEnabled, setServerEnabled] = useState(false);
  const [publicKey, setPublicKey] = useState(null);
  const [subscribed, setSubscribed] = useState(false);
  const [permission, setPermission] = useState(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'default'
  );
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');

  const supported = isPushSupported();
  const iosNeedsInstall = isIosNonStandalone();

  useEffect(() => {
    if (!user || !token || !supported) return undefined;
    let cancelled = false;

    async function checkState() {
      try {
        const res = await fetch(apiUrl('/api/push/public-key'));
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        setServerEnabled(Boolean(data.enabled && data.publicKey));
        setPublicKey(data.publicKey ?? null);

        if (data.enabled) {
          const reg = await navigator.serviceWorker.getRegistration();
          const sub = reg ? await reg.pushManager.getSubscription() : null;
          if (!cancelled) {
            setSubscribed(Boolean(sub));
          }
        }
      } catch {
        // Non-fatal: keep toggle hidden if unreachable.
      }
    }

    checkState();
    return () => {
      cancelled = true;
    };
  }, [user, token, supported]);

  if (!user || !token || !supported || !serverEnabled || !publicKey) {
    return null;
  }

  async function handleToggle() {
    setHint('');
    if (iosNeedsInstall) {
      setHint('Add to Home Screen for iOS alerts');
      return;
    }
    if (busy) return;
    setBusy(true);

    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();

      if (subscribed && existing) {
        const res = await fetch(apiUrl('/api/push/unsubscribe'), {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ endpoint: existing.endpoint }),
        });
        if (res.status === 401) {
          onUnauthorized?.();
          return;
        }
        await existing.unsubscribe();
        setSubscribed(false);
        return;
      }

      // Permission prompt ONLY after explicit user button tap.
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== 'granted') {
        setHint(result === 'denied' ? 'Alerts blocked in browser' : 'Permission dismissed');
        return;
      }

      const sub =
        existing ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        }));

      const json = sub.toJSON();
      const res = await fetch(apiUrl('/api/push/subscribe'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: json.keys,
          prefs: { wickets: true, milestones: true, inningsEnd: true },
        }),
      });

      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setHint(body?.error || 'Could not enable alerts');
        return;
      }
      setSubscribed(true);
    } catch {
      setHint('Could not update alerts');
    } finally {
      setBusy(false);
    }
  }

  const label = busy
    ? subscribed
      ? 'Turning off...'
      : 'Enabling...'
    : permission === 'denied'
      ? 'Blocked'
      : subscribed
        ? 'Alerts On'
        : 'Alerts';

  return (
    <div className="relative flex items-center shrink-0">
      <button
        type="button"
        onClick={handleToggle}
        disabled={busy}
        aria-busy={busy}
        aria-pressed={subscribed}
        aria-label={
          busy
            ? subscribed
              ? 'Turning off match push alerts'
              : 'Enabling match push alerts'
            : subscribed
              ? 'Turn off match push alerts'
              : 'Turn on match push alerts'
        }
        className="kb-focusable kb-icon-btn px-2 text-xs font-semibold"
        style={{
          backgroundImage: subscribed ? 'var(--kb-accent-gradient)' : 'none',
          color: subscribed
            ? 'var(--kb-on-accent)'
            : permission === 'denied'
              ? 'var(--kb-text-muted)'
              : 'var(--kb-text)',
          cursor: busy ? 'wait' : 'pointer',
          opacity: busy ? 0.85 : 1,
        }}
        title={hint || (iosNeedsInstall ? 'Add to Home Screen for iOS alerts' : 'Wicket & milestone alerts')}
      >
        {busy ? (
          <span
            className="kb-spinner"
            aria-hidden="true"
            style={{
              width: '0.875rem',
              height: '0.875rem',
              borderColor: 'var(--kb-border-strong)',
              borderTopColor: 'currentColor',
            }}
          />
        ) : (
          <BellIcon active={subscribed} />
        )}
        <span className="hidden md:inline">{label}</span>
      </button>

      {hint && (
        <span
          role="status"
          className="absolute right-0 top-full mt-1.5 z-50 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[11px] font-medium shadow-lg"
          style={{
            backgroundColor: 'var(--kb-card)',
            border: '1px solid var(--kb-notice-border)',
            color: 'var(--kb-notice-text)',
          }}
        >
          {hint}
        </span>
      )}
    </div>
  );
}
