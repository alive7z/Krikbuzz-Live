import { useEffect, useState } from 'react';

const BUCKETS = ['0-5', '6-10', '11-15', '16+'];
const DEMO_MATCH_ID = 'demo';

function getStatusBadge(pred) {
  if (pred.status === 'voided') {
    return {
      text: 'Voided',
      style: {
        backgroundColor: 'rgba(148, 163, 184, 0.14)',
        color: 'var(--kb-text-secondary)',
        border: '1px solid var(--kb-border-strong)',
      },
    };
  }

  if (pred.status === 'scored') {
    const pts = pred.points ?? 0;
    if (pts === 10) {
      return {
        text: '+10',
        style: {
          backgroundImage: 'var(--kb-accent-gradient)',
          color: 'var(--kb-text)',
          border: '1px solid transparent',
        },
      };
    }
    if (pts === 3) {
      return {
        text: '+3',
        style: {
          backgroundColor: 'var(--kb-accent-blue)',
          color: 'var(--kb-text)',
          border: '1px solid transparent',
        },
      };
    }
    return {
      text: '0',
      style: {
        backgroundColor: 'var(--kb-bg-elevated)',
        color: 'var(--kb-text-secondary)',
        border: '1px solid var(--kb-border)',
      },
    };
  }

  return {
    text: 'Pending',
    style: {
      backgroundColor: 'rgba(245, 158, 11, 0.12)',
      color: 'var(--kb-notice-text)',
      border: '1px solid var(--kb-notice-border)',
    },
  };
}

export default function Predict({
  match,
  user,
  token,
  myPredictions = [],
  onOpenAuth,
  onPredictionCreated,
  onUnauthorized,
  onConflict,
}) {
  const [selectedBucket, setSelectedBucket] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState('');

  useEffect(() => {
    setSelectedBucket(null);
    setError('');
    setConfirmation('');
  }, [user?.id]);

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
          Predict the next over
        </h2>
        <p
          className="mt-[var(--kb-space-2)] max-w-md text-sm sm:text-base"
          style={{ color: 'var(--kb-text-secondary)' }}
        >
          Pick the run range before ball 1 of the next over to score points and climb the leaderboard.
        </p>
        <p
          className="mt-[var(--kb-space-2)] text-xs"
          style={{ color: 'var(--kb-text-muted)' }}
        >
          10 pts exact · 3 pts neighbouring bucket · 0 otherwise. Locks before ball 1.
        </p>
        <div className="mt-[var(--kb-space-6)] flex flex-wrap items-center justify-center gap-[var(--kb-space-3)]">
          <button
            type="button"
            onClick={() => onOpenAuth('login')}
            className="kb-btn-primary"
          >
            Log in
          </button>
          <button
            type="button"
            onClick={() => onOpenAuth('signup')}
            className="kb-btn-secondary"
            style={{ padding: 'var(--kb-space-3) var(--kb-space-5)' }}
          >
            Sign up
          </button>
        </div>
      </div>
    );
  }

  const cycle = match?.cycle ?? 1;
  const innings = match?.innings ?? 1;
  const nextPredictOver = match ? match.nextPredictOver ?? null : null;
  const isPreviewMode = !token;

  const existingForNextOver =
    nextPredictOver !== null
      ? myPredictions.find(
          (p) =>
            p.cycle === cycle &&
            p.innings === innings &&
            p.over === nextPredictOver
        )
      : null;

  const formDisabled =
    isPreviewMode ||
    submitting ||
    nextPredictOver === null ||
    Boolean(existingForNextOver);

  async function handleSubmit(event) {
    event.preventDefault();
    if (formDisabled || !selectedBucket) return;

    setError('');
    setConfirmation('');
    setSubmitting(true);

    try {
      const res = await fetch(`/api/matches/${DEMO_MATCH_ID}/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          innings,
          over: nextPredictOver,
          bucket: selectedBucket,
        }),
      });

      const data = await res.json().catch(() => null);

      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }

      if (res.status === 409) {
        setError(data?.error || 'That over is already locked or predicted.');
        setSelectedBucket(null);
        onConflict?.();
        return;
      }

      if (!res.ok) {
        setError(data?.error || 'Could not save prediction. Please try again.');
        return;
      }

      onPredictionCreated?.(data);
      setConfirmation(`Locked in: ${data.bucket} runs for Over ${data.over}.`);
      setSelectedBucket(null);
    } catch {
      setError('Network error while saving prediction. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-[var(--kb-space-4)]">
      <section
        className="kb-surface-card p-[var(--kb-space-4)] sm:p-[var(--kb-space-6)]"
        aria-labelledby="predict-heading"
      >
        <div className="flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]">
          <h2
            id="predict-heading"
            className="text-lg font-bold tracking-tight"
            style={{ color: 'var(--kb-text)' }}
          >
            {nextPredictOver !== null
              ? `Predict Over ${nextPredictOver} runs · Innings ${innings}`
              : 'Predictions paused'}
          </h2>
          <span className="kb-status-pill">Innings {innings}</span>
        </div>

        <p
          className="mt-[var(--kb-space-2)] text-xs sm:text-sm"
          style={{ color: 'var(--kb-text-secondary)' }}
        >
          10 pts exact · 3 pts neighbouring bucket · 0 otherwise. Locks before ball 1.
        </p>

        {isPreviewMode && (
          <div className="kb-notice mt-[var(--kb-space-4)] flex flex-wrap items-center justify-between gap-[var(--kb-space-3)]" role="status">
            <span>Preview mode has no server token. Log in to lock a real prediction.</span>
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="kb-btn-secondary"
              style={{ padding: 'var(--kb-space-1) var(--kb-space-3)', fontSize: '0.8125rem' }}
            >
              Log in
            </button>
          </div>
        )}

        {nextPredictOver === null ? (
          <div className="kb-notice mt-[var(--kb-space-4)]" role="status">
            Over 20 is in progress — predictions open next innings.
          </div>
        ) : existingForNextOver ? (
          <div
            className="mt-[var(--kb-space-4)] p-[var(--kb-space-4)] flex items-center justify-between gap-[var(--kb-space-3)]"
            role="status"
            style={{
              backgroundColor: 'rgba(37, 99, 235, 0.14)',
              border: '1px solid rgba(96, 165, 250, 0.45)',
              borderRadius: 'var(--kb-radius-lg)',
              color: 'var(--kb-text)',
            }}
          >
            <span className="text-sm font-semibold">
              Locked in: {existingForNextOver.bucket} runs for Over {existingForNextOver.over}
            </span>
            <span className="kb-status-pill">Pending</span>
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="mt-[var(--kb-space-5)] space-y-[var(--kb-space-4)]">
          <div
            role="radiogroup"
            aria-label={`Run range buckets for over ${nextPredictOver ?? ''}`}
            className="grid grid-cols-2 sm:grid-cols-4 gap-[var(--kb-space-3)]"
          >
            {BUCKETS.map((bucket) => {
              const isSelected = selectedBucket === bucket;
              return (
                <button
                  key={bucket}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  disabled={formDisabled}
                  onClick={() => {
                    setSelectedBucket(bucket);
                    setError('');
                    setConfirmation('');
                  }}
                  className="kb-focusable font-extrabold text-base sm:text-lg py-[var(--kb-space-4)] px-[var(--kb-space-3)]"
                  style={{
                    minHeight: '3.75rem',
                    borderRadius: 'var(--kb-radius-lg)',
                    border: isSelected
                      ? '2px solid transparent'
                      : '1px solid var(--kb-border-strong)',
                    backgroundImage: isSelected ? 'var(--kb-accent-gradient)' : 'none',
                    backgroundColor: isSelected ? 'transparent' : 'var(--kb-bg-elevated)',
                    color: 'var(--kb-text)',
                    opacity: formDisabled ? 0.5 : 1,
                    cursor: formDisabled ? 'not-allowed' : 'pointer',
                    boxShadow: isSelected ? 'var(--kb-accent-glow)' : 'none',
                    transition: 'all var(--kb-transition-fast)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {bucket}
                </button>
              );
            })}
          </div>

          {error && (
            <div className="kb-notice" role="alert">
              {error}
            </div>
          )}

          {confirmation && (
            <div
              className="p-[var(--kb-space-3)] text-sm font-medium"
              role="status"
              style={{
                borderRadius: 'var(--kb-radius-md)',
                backgroundColor: 'rgba(37, 99, 235, 0.14)',
                border: '1px solid rgba(96, 165, 250, 0.45)',
                color: 'var(--kb-text)',
              }}
            >
              {confirmation}
            </div>
          )}

          <button
            type="submit"
            disabled={formDisabled || !selectedBucket}
            className="kb-btn-primary w-full"
            style={{ minHeight: '3rem' }}
          >
            {submitting && <span className="kb-spinner" aria-hidden="true" />}
            {submitting ? 'Locking prediction...' : 'Lock Prediction'}
          </button>
        </form>
      </section>

      {/* My recent predictions */}
      <section
        className="kb-surface-card p-[var(--kb-space-4)] sm:p-[var(--kb-space-6)]"
        aria-labelledby="recent-predictions-heading"
      >
        <h3
          id="recent-predictions-heading"
          className="text-sm font-bold uppercase tracking-wider"
          style={{ color: 'var(--kb-text-secondary)' }}
        >
          My recent predictions
        </h3>

        {myPredictions.length === 0 ? (
          <p
            className="mt-[var(--kb-space-3)] text-sm"
            style={{ color: 'var(--kb-text-muted)' }}
          >
            No predictions yet. Pick a run range for the next over above.
          </p>
        ) : (
          <ul className="mt-[var(--kb-space-3)] space-y-[var(--kb-space-2)] list-none m-0 p-0">
            {myPredictions.map((pred) => {
              const badge = getStatusBadge(pred);
              return (
                <li
                  key={pred.id}
                  className="flex items-center justify-between gap-[var(--kb-space-3)] px-[var(--kb-space-3)] py-[var(--kb-space-3)]"
                  style={{
                    backgroundColor: 'var(--kb-bg-elevated)',
                    border: '1px solid var(--kb-border)',
                    borderRadius: 'var(--kb-radius-md)',
                  }}
                >
                  <div className="min-w-0">
                    <div
                      className="text-sm font-semibold"
                      style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
                    >
                      Innings {pred.innings} · Over {pred.over}
                    </div>
                    <div
                      className="text-xs mt-0.5"
                      style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
                    >
                      Pick: <span style={{ color: 'var(--kb-text)' }}>{pred.bucket}</span> runs
                    </div>
                  </div>
                  <span
                    className="inline-flex items-center justify-center shrink-0 px-3 py-1 rounded-full text-xs font-bold"
                    style={{ fontVariantNumeric: 'tabular-nums', ...badge.style }}
                  >
                    {badge.text}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
