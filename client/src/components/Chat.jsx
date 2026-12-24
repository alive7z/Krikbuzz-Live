import { useEffect, useRef, useState } from 'react';
import { apiUrl } from '../config.js';

const MAX_MESSAGE_LENGTH = 280;
const SHOW_COUNT_THRESHOLD = 220;

function formatTime(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function Chat({
  matchId,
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
  const listRef = useRef(null);
  const cardRef = useRef(null);
  const [composerSticky, setComposerSticky] = useState(false);

  // Mobile: keep composer in normal flow while above Fan Chat.
  // Once Fan Chat shows a portion of messages on top, stick it above the footer.
  // At the bottom of the card, CSS sticky releases it naturally.
  useEffect(() => {
    const updateSticky = () => {
      if (typeof window === 'undefined' || window.innerWidth >= 1024) {
        setComposerSticky(false);
        return;
      }

      const card = cardRef.current;
      if (!card) return;

      const footerEl = document.querySelector('nav[aria-label="Match sections"]');
      const footerHeight = footerEl?.getBoundingClientRect().height ?? 68;
      const cardRect = card.getBoundingClientRect();

      const enoughChatVisible = cardRect.top <= window.innerHeight - footerHeight - 220;
      const beforeCardBottom = cardRect.bottom > window.innerHeight - footerHeight;
      setComposerSticky(enoughChatVisible && beforeCardBottom);
    };

    let rafId = null;
    const onScroll = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        updateSticky();
      });
    };

    updateSticky();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [user, messages.length]);

  // Scroll only the inner chat list — never scrollIntoView (which jumps the whole page).
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const remaining = MAX_MESSAGE_LENGTH - text.length;

  async function sendMessage() {
    const trimmed = text.trim();
    if (!trimmed || sending || !token || !matchId) return;

    setSending(true);
    setError('');
    setRetryable(false);

    try {
      const res = await fetch(apiUrl(`/api/matches/${encodeURIComponent(matchId)}/chat`), {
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

  const composerPositionClass = composerSticky
    ? 'sticky bottom-[calc(var(--kb-bottom-nav-height)+env(safe-area-inset-bottom,0px))] lg:bottom-0 z-10'
    : 'relative lg:sticky lg:bottom-0 lg:z-10';

  return (
    <div
      ref={cardRef}
      className="kb-surface-card p-[var(--kb-space-4)] sm:p-[var(--kb-space-6)] flex flex-col gap-[var(--kb-space-4)]"
    >
      <div
        className="flex items-center justify-between gap-[var(--kb-space-2)] pb-3 border-b"
        style={{ borderColor: 'var(--kb-border)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="inline-block w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: 'var(--kb-status-ok)' }}
            aria-hidden="true"
          />
          <h2
            className="text-base sm:text-lg font-bold tracking-tight truncate"
            style={{ color: 'var(--kb-text)' }}
          >
            Fan Chat
          </h2>
        </div>
        <span
          className="inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium border shrink-0"
          style={{
            backgroundColor: 'var(--kb-surface-inset-soft)',
            borderColor: 'var(--kb-border)',
            color: 'var(--kb-text-secondary)',
            fontVariantNumeric: 'tabular-nums',
          }}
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
        ref={listRef}
        className="flex-1 lg:overflow-y-auto kb-dark-scroll space-y-[var(--kb-space-2)] pr-1 lg:max-h-[22rem]"
        style={{ minHeight: '12rem' }}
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
                  style={{ backgroundColor: 'var(--kb-skeleton-strong)' }}
                />
                <div
                  className="h-4 w-3/4 rounded mt-2"
                  style={{ backgroundColor: 'var(--kb-skeleton)' }}
                />
              </div>
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div
            className="h-full flex flex-col items-center justify-center text-center p-[var(--kb-space-6)]"
            style={{
              minHeight: '12rem',
              borderRadius: 'var(--kb-radius-lg)',
              backgroundColor: 'var(--kb-surface-inset-soft)',
              border: '1px solid var(--kb-border)',
            }}
          >
            <div
              className="w-10 h-10 rounded-full flex items-center justify-center mb-2.5 border"
              style={{
                backgroundColor: 'var(--kb-bg-elevated)',
                borderColor: 'var(--kb-border)',
                color: 'var(--kb-text-muted)',
              }}
              aria-hidden="true"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            </div>
            <p className="text-sm font-semibold" style={{ color: 'var(--kb-text)' }}>
              No messages yet
            </p>
            <p className="mt-1 text-xs" style={{ color: 'var(--kb-text-muted)' }}>
              Start the conversation for this match.
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5 list-none m-0 p-0">
            {messages.map((msg) => {
              const isMine = user && msg.userId === user.id;
              const initial = (msg.name || '?').trim().charAt(0).toUpperCase();
              return (
                <li
                  key={msg.id}
                  className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[88%] px-3.5 py-2.5 rounded-2xl border ${
                      isMine ? 'rounded-tr-md' : 'rounded-tl-md'
                    }`}
                    style={
                      isMine
                        ? {
                            background: 'linear-gradient(135deg, var(--kb-bat-tint) 0%, var(--kb-bowl-tint) 100%)',
                            borderColor: 'var(--kb-bat-border)',
                          }
                        : {
                            backgroundColor: 'var(--kb-bg-elevated)',
                            borderColor: 'var(--kb-border)',
                          }
                    }
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        {!isMine && (
                          <span
                            className="inline-flex items-center justify-center w-4 h-4 rounded-full text-[9px] font-bold shrink-0"
                            style={{
                              backgroundColor: 'var(--kb-skeleton-strong)',
                              color: 'var(--kb-text-secondary)',
                            }}
                            aria-hidden="true"
                          >
                            {initial}
                          </span>
                        )}
                        <span
                          className="text-[11px] font-semibold truncate"
                          style={{
                            color: isMine ? 'var(--kb-bat-text)' : 'var(--kb-text-secondary)',
                          }}
                        >
                          {isMine ? 'You' : msg.name}
                        </span>
                      </span>
                      <span
                        className="text-[10px] shrink-0"
                        style={{
                          color: 'var(--kb-text-muted)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {formatTime(msg.createdAt)}
                      </span>
                    </div>
                    <p
                      className="mt-1 text-sm leading-relaxed"
                      style={{
                        color: 'var(--kb-text)',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {msg.text}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Composer or login CTA (sticks only after Fan Chat shows messages on top; releases at card bottom) */}
      {!user ? (
        <div
          className={`mt-auto ${composerPositionClass} -mx-[var(--kb-space-4)] sm:-mx-[var(--kb-space-6)] -mb-[var(--kb-space-4)] sm:-mb-[var(--kb-space-6)] px-[var(--kb-space-4)] sm:px-[var(--kb-space-6)] py-[var(--kb-space-3)] border-t rounded-b-[var(--kb-radius-xl)]`}
          style={{
            backgroundColor: 'var(--kb-card)',
            borderColor: 'var(--kb-border)',
          }}
        >
          <div
            className="p-2.5 pl-3.5 flex items-center justify-between gap-2.5 rounded-full border"
            style={{
              backgroundColor: 'var(--kb-surface-inset-soft)',
              borderColor: 'var(--kb-border)',
            }}
          >
            <span className="text-xs sm:text-sm font-medium truncate" style={{ color: 'var(--kb-text-secondary)' }}>
              Log in to join the chat
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onOpenAuth?.('login')}
                className="kb-focusable rounded-full px-3.5 py-1.5 text-xs font-semibold border transition-colors"
                style={{
                  minHeight: '2.15rem',
                  backgroundColor: 'var(--kb-bat-tint)',
                  borderColor: 'var(--kb-bat-border)',
                  color: 'var(--kb-bat-text)',
                  cursor: 'pointer',
                }}
              >
                Log in
              </button>
              <button
                type="button"
                onClick={() => onOpenAuth?.('signup')}
                className="kb-btn-secondary"
                style={{
                  minHeight: '2.15rem',
                  padding: '0.35rem 0.85rem',
                  fontSize: '0.75rem',
                }}
              >
                Sign up
              </button>
            </div>
          </div>
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          className={`mt-auto ${composerPositionClass} -mx-[var(--kb-space-4)] sm:-mx-[var(--kb-space-6)] -mb-[var(--kb-space-4)] sm:-mb-[var(--kb-space-6)] px-[var(--kb-space-4)] sm:px-[var(--kb-space-6)] py-[var(--kb-space-3)] border-t rounded-b-[var(--kb-radius-xl)] space-y-[var(--kb-space-2)]`}
          style={{
            backgroundColor: 'var(--kb-card)',
            borderColor: 'var(--kb-border)',
          }}
        >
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

          <div
            className="flex items-center gap-2 rounded-full border pl-4 pr-1.5 py-1.5"
            style={{
              backgroundColor: 'var(--kb-bg-elevated)',
              borderColor: 'var(--kb-border-strong)',
            }}
          >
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
              disabled={sending}
              placeholder="Write a message…"
              className="min-w-0 flex-1 bg-transparent border-none outline-none text-sm sm:text-[0.9375rem] placeholder:text-[var(--kb-text)] placeholder:opacity-85"
              style={{ color: 'var(--kb-text)', minHeight: '2.25rem' }}
              autoComplete="off"
            />
            <button
              type="submit"
              disabled={sending || !text.trim()}
              aria-label={sending ? 'Sending message' : 'Send message'}
              className="kb-btn-primary shrink-0"
              style={{
                minHeight: '2.25rem',
                padding: '0.4rem 0.95rem',
                fontSize: '0.75rem',
                opacity: sending || !text.trim() ? 0.55 : 1,
                cursor: sending || !text.trim() ? 'not-allowed' : 'pointer',
              }}
            >
              {sending ? (
                <span className="kb-spinner" style={{ width: '0.85rem', height: '0.85rem' }} aria-hidden="true" />
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M22 2 11 13" />
                  <path d="M22 2 15 22l-4-9-9-4 20-7z" />
                </svg>
              )}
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
