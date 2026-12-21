import { useEffect, useRef, useState } from 'react';

const DEMO_MATCH_ID = 'demo';
const MAX_MESSAGE_LENGTH = 280;
const SHOW_COUNT_THRESHOLD = 220;

function formatTime(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function Chat({
  messages = [],
  loading = false,
  error: loadError = '',
  onRetry,
  user,
  token,
  onOpenAuth,
  onMessageSent,
  onUnauthorized,
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [retryable, setRetryable] = useState(false);
  const listEndRef = useRef(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const isPreviewMode = Boolean(user) && !token;
  const remaining = MAX_MESSAGE_LENGTH - text.length;

  async function sendMessage() {
    const trimmed = text.trim();
    if (!trimmed || sending || !token) return;

    setSending(true);
    setError('');
    setRetryable(false);

    try {
      const res = await fetch(`/api/matches/${DEMO_MATCH_ID}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text: trimmed }),
      });

      const data = await res.json().catch(() => null);

      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }

      if (res.status === 422) {
        // Keep input editable so the fan can revise their message.
        setError(data?.error || 'Message blocked by moderation. Please keep chat respectful.');
        return;
      }

      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('Retry-After'));
        const waitText =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? ` Please wait ${Math.ceil(retryAfter)}s.`
            : ' Please slow down.';
        setError(`You are sending messages too fast.${waitText}`);
        return;
      }

      if (!res.ok) {
        setError(data?.error || 'Could not send message. Please try again.');
        setRetryable(res.status >= 500);
        return;
      }

      if (data?.message) {
        onMessageSent?.(data.message);
      }
      setText('');
    } catch {
      setError('Network error while sending message. Please try again.');
      setRetryable(true);
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(event) {
    event.preventDefault();
    sendMessage();
  }

  return (
    <div className="kb-surface-card p-[var(--kb-space-4)] sm:p-[var(--kb-space-6)] space-y-[var(--kb-space-4)]">
      <div className="flex items-center justify-between gap-[var(--kb-space-2)]">
        <h2
          className="text-lg font-bold tracking-tight"
          style={{ color: 'var(--kb-text)' }}
        >
          Fan Chat
        </h2>
        <span
          className="text-xs font-medium"
          style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
        >
          {messages.length} recent
        </span>
      </div>

      {/* Public message stream */}
      {loadError && (
        <div
          className="kb-notice flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]"
          role="alert"
        >
          <span>{loadError}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="kb-btn-secondary"
              style={{ padding: 'var(--kb-space-1) var(--kb-space-3)', fontSize: '0.8125rem' }}
            >
              Retry
            </button>
          )}
        </div>
      )}

      <div
        className="overflow-y-auto space-y-[var(--kb-space-2)] pr-1"
        style={{ minHeight: '12rem', maxHeight: '22rem' }}
        aria-live="polite"
        aria-label="Fan chat messages"
      >
        {loading && messages.length === 0 ? (
          <div className="space-y-[var(--kb-space-2)] animate-pulse" aria-busy="true">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div
                key={idx}
                className="p-[var(--kb-space-3)] rounded-xl"
                style={{ backgroundColor: 'var(--kb-bg-elevated)' }}
              >
                <div
                  className="h-3 w-20 rounded"
                  style={{ backgroundColor: 'rgba(148, 163, 184, 0.2)' }}
                />
                <div
                  className="h-4 w-3/4 rounded mt-2"
                  style={{ backgroundColor: 'rgba(148, 163, 184, 0.14)' }}
                />
              </div>
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center text-center p-[var(--kb-space-6)]"
            style={{
              minHeight: '11rem',
              borderRadius: 'var(--kb-radius-lg)',
              backgroundColor: 'var(--kb-bg-elevated)',
              border: '1px solid var(--kb-border)',
            }}
          >
            <p className="text-sm font-semibold" style={{ color: 'var(--kb-text)' }}>
              No messages yet
            </p>
            <p className="mt-1 text-xs" style={{ color: 'var(--kb-text-secondary)' }}>
              Start the conversation for this match.
            </p>
          </div>
        ) : (
          <ul className="space-y-[var(--kb-space-2)] list-none m-0 p-0">
            {messages.map((msg) => {
              const isMine = user && msg.userId === user.id;
              return (
                <li
                  key={msg.id}
                  className="p-[var(--kb-space-3)]"
                  style={{
                    borderRadius: 'var(--kb-radius-md)',
                    backgroundColor: isMine
                      ? 'rgba(37, 99, 235, 0.14)'
                      : 'var(--kb-bg-elevated)',
                    border: isMine
                      ? '1px solid rgba(96, 165, 250, 0.35)'
                      : '1px solid var(--kb-border)',
                  }}
                >
                  <div className="flex items-baseline justify-between gap-[var(--kb-space-2)]">
                    <span
                      className="text-xs font-bold truncate"
                      style={{ color: isMine ? 'var(--kb-focus)' : 'var(--kb-text)' }}
                    >
                      {msg.name}
                    </span>
                    <span
                      className="text-[11px] shrink-0"
                      style={{
                        color: 'var(--kb-text-muted)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {formatTime(msg.createdAt)}
                    </span>
                  </div>
                  <p
                    className="mt-1 text-sm leading-snug"
                    style={{ color: 'var(--kb-text)', overflowWrap: 'anywhere' }}
                  >
                    {msg.text}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        <div ref={listEndRef} />
      </div>

      {/* Composer or login CTA */}
      {!user ? (
        <div
          className="p-[var(--kb-space-4)] flex flex-wrap items-center justify-between gap-[var(--kb-space-3)]"
          style={{
            borderRadius: 'var(--kb-radius-lg)',
            backgroundColor: 'var(--kb-bg-elevated)',
            border: '1px solid var(--kb-border)',
          }}
        >
          <span className="text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
            Log in to join the live chat.
          </span>
          <div className="flex items-center gap-[var(--kb-space-2)]">
            <button
              type="button"
              onClick={() => onOpenAuth?.('login')}
              className="kb-btn-primary"
              style={{
                padding: 'var(--kb-space-2) var(--kb-space-4)',
                fontSize: '0.875rem',
              }}
            >
              Log in
            </button>
            <button
              type="button"
              onClick={() => onOpenAuth?.('signup')}
              className="kb-btn-secondary"
              style={{
                padding: 'var(--kb-space-2) var(--kb-space-4)',
                fontSize: '0.8125rem',
              }}
            >
              Sign up
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-[var(--kb-space-2)]">
          {isPreviewMode && (
            <div className="kb-notice flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]" role="status">
              <span>Preview mode has no server token. Log in to send messages.</span>
              <button
                type="button"
                onClick={() => onOpenAuth?.('login')}
                className="kb-btn-secondary"
                style={{ padding: 'var(--kb-space-1) var(--kb-space-3)', fontSize: '0.8125rem' }}
              >
                Log in
              </button>
            </div>
          )}

          {error && (
            <div
              className="kb-notice flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]"
              role="alert"
            >
              <span>{error}</span>
              {retryable && (
                <button
                  type="button"
                  onClick={sendMessage}
                  disabled={sending}
                  className="kb-btn-secondary"
                  style={{ padding: 'var(--kb-space-1) var(--kb-space-3)', fontSize: '0.8125rem' }}
                >
                  Retry
                </button>
              )}
            </div>
          )}

          <div className="flex items-center gap-[var(--kb-space-2)]">
            <label htmlFor="chat-message-input" className="sr-only">
              Chat message
            </label>
            <input
              id="chat-message-input"
              type="text"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (error) setError('');
              }}
              maxLength={MAX_MESSAGE_LENGTH}
              disabled={sending || isPreviewMode}
              placeholder="Say something about the match…"
              className="kb-input min-w-0 flex-1"
              autoComplete="off"
            />
            <button
              type="submit"
              disabled={sending || isPreviewMode || !text.trim()}
              className="kb-btn-primary shrink-0"
              style={{ minHeight: '2.9rem', paddingInline: 'var(--kb-space-4)' }}
            >
              {sending && <span className="kb-spinner" aria-hidden="true" />}
              <span>{sending ? 'Sending' : 'Send'}</span>
            </button>
          </div>

          {text.length > SHOW_COUNT_THRESHOLD && (
            <p
              className="text-xs text-right"
              style={{
                color: remaining <= 15 ? 'var(--kb-notice-text)' : 'var(--kb-text-muted)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {remaining} characters left
            </p>
          )}
        </form>
      )}
    </div>
  );
}
