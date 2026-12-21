import { useState } from 'react';

const DEMO_MATCH_ID = 'demo';
const MAX_QUESTION_LENGTH = 300;
const SAMPLE_QUESTIONS = [
  'Score',
  'Target',
  'Run rate',
  'Top scorer',
  'Last over',
  'Partnership',
  'Extras',
];

export default function Ask({
  user,
  token,
  onOpenAuth,
  onUnauthorized,
  micSlot = null,
}) {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState([]);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');

  if (!user) {
    return (
      <div
        className="kb-surface-card p-[var(--kb-space-6)] sm:p-[var(--kb-space-10)] text-center flex flex-col items-center justify-center"
        style={{ minHeight: '14rem' }}
      >
        <h2
          className="text-lg sm:text-xl font-bold tracking-tight"
          style={{ color: 'var(--kb-text)' }}
        >
          Ask the match
        </h2>
        <p
          className="mt-[var(--kb-space-2)] max-w-md text-sm sm:text-base"
          style={{ color: 'var(--kb-text-secondary)' }}
        >
          Get instant answers about live score, run rate, partnerships, top scorers, extras, and more.
        </p>
        <div className="mt-[var(--kb-space-6)] flex flex-wrap items-center justify-center gap-[var(--kb-space-3)]">
          <button
            type="button"
            onClick={() => onOpenAuth?.('login')}
            className="kb-btn-primary"
          >
            Log in
          </button>
          <button
            type="button"
            onClick={() => onOpenAuth?.('signup')}
            className="kb-btn-secondary"
            style={{ padding: 'var(--kb-space-3) var(--kb-space-5)' }}
          >
            Sign up
          </button>
        </div>
      </div>
    );
  }

  const isPreviewMode = !token;

  async function submitQuestion(rawQuestion) {
    const trimmed = String(rawQuestion ?? '').trim();
    if (!trimmed || asking || !token) return;

    setAsking(true);
    setError('');
    setQuestion('');

    try {
      const res = await fetch(`/api/matches/${DEMO_MATCH_ID}/ask`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ question: trimmed }),
      });

      const data = await res.json().catch(() => null);

      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }

      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('Retry-After'));
        const waitText =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? ` Try again in ${Math.ceil(retryAfter)}s.`
            : ' Please wait a minute.';
        setError(`Question limit reached.${waitText}`);
        setQuestion(trimmed);
        return;
      }

      if (!res.ok) {
        setError(data?.error || 'Could not answer that right now. Please try again.');
        setQuestion(trimmed);
        return;
      }

      setHistory((prev) => [
        {
          id: `${Date.now()}-${prev.length}`,
          question: trimmed,
          answer: data?.answer ?? '',
        },
        ...prev,
      ]);
    } catch {
      setError('Network error while asking the match. Please try again.');
      setQuestion(trimmed);
    } finally {
      setAsking(false);
    }
  }

  function handleSubmit(event) {
    event.preventDefault();
    submitQuestion(question);
  }

  return (
    <div className="kb-surface-card p-[var(--kb-space-4)] sm:p-[var(--kb-space-6)] space-y-[var(--kb-space-4)]">
      <div>
        <h2
          className="text-lg font-bold tracking-tight"
          style={{ color: 'var(--kb-text)' }}
        >
          Ask the match
        </h2>
        <p className="mt-1 text-xs sm:text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
          Answers are calculated strictly from live match balls.
        </p>
      </div>

      {isPreviewMode && (
        <div className="kb-notice flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]" role="status">
          <span>Preview mode has no server token. Log in to ask live stats.</span>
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

      {/* Quick-tap sample chips */}
      <div className="flex flex-wrap gap-[var(--kb-space-2)]" role="group" aria-label="Sample match questions">
        {SAMPLE_QUESTIONS.map((chip) => (
          <button
            key={chip}
            type="button"
            disabled={asking || isPreviewMode}
            onClick={() => submitQuestion(chip)}
            className="kb-btn-secondary"
            style={{
              padding: 'var(--kb-space-2) var(--kb-space-3)',
              fontSize: '0.8125rem',
            }}
          >
            {chip}
          </button>
        ))}
      </div>

      {/* Composer with optional mic slot for voice input */}
      <form onSubmit={handleSubmit} className="space-y-[var(--kb-space-2)]">
        <div className="flex items-center gap-[var(--kb-space-2)]">
          <label htmlFor="ask-question-input" className="sr-only">
            Ask a question about the match
          </label>
          <input
            id="ask-question-input"
            type="text"
            value={question}
            onChange={(e) => {
              setQuestion(e.target.value);
              if (error) setError('');
            }}
            maxLength={MAX_QUESTION_LENGTH}
            disabled={asking || isPreviewMode}
            placeholder="e.g. How many runs did A. Rao score?"
            className="kb-input min-w-0 flex-1"
            autoComplete="off"
          />
          {micSlot}
          <button
            type="submit"
            disabled={asking || isPreviewMode || !question.trim()}
            className="kb-btn-primary shrink-0"
            style={{ minHeight: '2.9rem', paddingInline: 'var(--kb-space-4)' }}
          >
            {asking && <span className="kb-spinner" aria-hidden="true" />}
            <span>{asking ? 'Asking' : 'Send'}</span>
          </button>
        </div>

        {error && (
          <div className="kb-notice" role="alert">
            {error}
          </div>
        )}
      </form>

      {/* Scrollable Q&A list */}
      <div
        className="overflow-y-auto space-y-[var(--kb-space-3)] pr-1"
        style={{ minHeight: '8rem', maxHeight: '20rem' }}
        aria-live="polite"
      >
        {asking && (
          <div
            className="p-[var(--kb-space-3)] rounded-xl animate-pulse space-y-2"
            style={{
              backgroundColor: 'var(--kb-bg-elevated)',
              border: '1px solid var(--kb-border)',
            }}
            aria-label="Finding answer"
          >
            <div
              className="h-3.5 w-32 rounded"
              style={{ backgroundColor: 'rgba(148, 163, 184, 0.2)' }}
            />
            <div
              className="h-4 w-4/5 rounded"
              style={{ backgroundColor: 'rgba(148, 163, 184, 0.14)' }}
            />
          </div>
        )}

        {history.length === 0 && !asking ? (
          <div
            className="p-[var(--kb-space-5)] text-center"
            style={{
              borderRadius: 'var(--kb-radius-lg)',
              backgroundColor: 'var(--kb-bg-elevated)',
              border: '1px solid var(--kb-border)',
            }}
          >
            <p className="text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
              Tap a quick chip above or type a question about this match.
            </p>
          </div>
        ) : (
          <ul className="space-y-[var(--kb-space-3)] list-none m-0 p-0">
            {history.map((item) => (
              <li
                key={item.id}
                className="p-[var(--kb-space-3)] space-y-2"
                style={{
                  borderRadius: 'var(--kb-radius-md)',
                  backgroundColor: 'var(--kb-bg-elevated)',
                  border: '1px solid var(--kb-border)',
                }}
              >
                <p
                  className="text-xs font-semibold"
                  style={{ color: 'var(--kb-text-secondary)' }}
                >
                  Q: <span style={{ color: 'var(--kb-text)' }}>{item.question}</span>
                </p>
                <p
                  className="text-sm font-medium leading-snug"
                  style={{ color: 'var(--kb-text)' }}
                >
                  {item.answer}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
