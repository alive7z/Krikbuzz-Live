import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getSpeechRecognitionCtor,
  mapSpeechError,
  normalizeTranscript,
} from '../utils/voiceAsk.js';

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

function MicIcon({ listening }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {listening ? (
        <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
      ) : (
        <>
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0" />
          <path d="M12 18v3" />
          <path d="M8.5 21h7" />
        </>
      )}
    </svg>
  );
}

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

  const [isListening, setIsListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [voiceHint, setVoiceHint] = useState('');

  const recognitionRef = useRef(null);
  const submittedRef = useRef(false);

  const SpeechRecognitionCtor = useMemo(() => getSpeechRecognitionCtor(), []);

  const abortRecognition = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      rec.onstart = null;
      try {
        rec.abort();
      } catch {
        // Ignore abort errors on already-stopped recognition instances.
      }
      recognitionRef.current = null;
    }
    setIsListening(false);
    setInterimText('');
  }, []);

  useEffect(() => {
    if (!user || !token) {
      abortRecognition();
    }
  }, [user, token, abortRecognition]);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.hidden) {
        abortRecognition();
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      abortRecognition();
    };
  }, [abortRecognition]);

  const submitQuestion = useCallback(
    async (rawQuestion) => {
      const trimmed = String(rawQuestion ?? '').trim();
      if (!trimmed || asking || !token) return;

      setAsking(true);
      setError('');
      setVoiceHint('');
      setQuestion(trimmed);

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
          abortRecognition();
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
          return;
        }

        if (!res.ok) {
          setError(data?.error || 'Could not answer that right now. Please try again.');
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
        setQuestion('');
      } catch {
        setError('Network error while asking the match. Please try again.');
      } finally {
        setAsking(false);
      }
    },
    [asking, token, abortRecognition, onUnauthorized]
  );

  function handleMicToggle() {
    if (!SpeechRecognitionCtor || !user || !token) return;

    if (isListening && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        abortRecognition();
      }
      return;
    }

    if (asking) return;

    setError('');
    setVoiceHint('');
    setInterimText('');
    submittedRef.current = false;

    let recognition;
    try {
      recognition = new SpeechRecognitionCtor();
    } catch {
      setVoiceHint(mapSpeechError('unknown'));
      return;
    }

    recognition.lang = 'en-IN';
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setIsListening(true);
    };

    recognition.onresult = (event) => {
      let finalChunk = '';
      let interimChunk = '';

      for (let i = event.resultIndex ?? 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript ?? '';
        if (result?.isFinal) {
          finalChunk += ` ${transcript}`;
        } else {
          interimChunk += ` ${transcript}`;
        }
      }

      const normalizedInterim = normalizeTranscript(interimChunk, MAX_QUESTION_LENGTH);
      if (normalizedInterim) {
        setInterimText(normalizedInterim);
      }

      const cleanFinal = normalizeTranscript(finalChunk, MAX_QUESTION_LENGTH);
      if (cleanFinal && !submittedRef.current) {
        submittedRef.current = true;
        setInterimText('');
        setQuestion(cleanFinal);
        submitQuestion(cleanFinal);
      }
    };

    recognition.onerror = (event) => {
      const hint = mapSpeechError(event?.error);
      if (hint) {
        setVoiceHint(hint);
      }
    };

    recognition.onend = () => {
      if (recognitionRef.current === recognition) {
        recognitionRef.current = null;
      }
      setIsListening(false);
      setInterimText('');
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      abortRecognition();
      setVoiceHint(mapSpeechError('unknown'));
    }
  }

  function handleSubmit(event) {
    event.preventDefault();
    if (isListening) {
      abortRecognition();
    }
    submitQuestion(question);
  }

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

  const renderedMicSlot =
    micSlot ??
    (SpeechRecognitionCtor ? (
      <button
        type="button"
        onClick={handleMicToggle}
        disabled={isPreviewMode || (asking && !isListening)}
        aria-label={isListening ? 'Stop listening' : 'Ask by voice'}
        aria-pressed={isListening}
        className={`kb-focusable inline-flex items-center justify-center shrink-0 rounded-full ${
          isListening ? 'kb-mic-pulse' : ''
        }`}
        style={{
          minWidth: '2.9rem',
          minHeight: '2.9rem',
          border: isListening
            ? '1px solid transparent'
            : '1px solid var(--kb-border-strong)',
          backgroundImage: isListening ? 'var(--kb-accent-gradient)' : 'none',
          backgroundColor: isListening ? 'transparent' : 'var(--kb-bg-elevated)',
          color: 'var(--kb-text)',
          cursor: isPreviewMode || (asking && !isListening) ? 'not-allowed' : 'pointer',
          opacity: isPreviewMode || (asking && !isListening) ? 0.5 : 1,
          transition: 'all var(--kb-transition-fast)',
        }}
      >
        <MicIcon listening={isListening} />
      </button>
    ) : null);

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
        <div
          className="kb-notice flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]"
          role="status"
        >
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
      <div
        className="flex flex-wrap gap-[var(--kb-space-2)]"
        role="group"
        aria-label="Sample match questions"
      >
        {SAMPLE_QUESTIONS.map((chip) => (
          <button
            key={chip}
            type="button"
            disabled={asking || isPreviewMode}
            onClick={() => {
              if (isListening) abortRecognition();
              submitQuestion(chip);
            }}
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

      {/* Composer with Voice Ask mic button when supported */}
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
              if (voiceHint) setVoiceHint('');
            }}
            maxLength={MAX_QUESTION_LENGTH}
            disabled={asking || isPreviewMode}
            placeholder="Ask about score, run rate, extras, or a player…"
            className="kb-input min-w-0 flex-1"
            autoComplete="off"
          />
          {renderedMicSlot}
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

        {/* Live listening transcript / status */}
        <div aria-live="polite" className="min-h-[1rem]">
          {isListening && (
            <p className="text-xs font-medium" style={{ color: 'var(--kb-focus)' }}>
              {interimText ? `Hearing: “${interimText}”` : 'Listening… speak your question.'}
            </p>
          )}
        </div>

        {voiceHint && (
          <p className="text-xs" role="status" style={{ color: 'var(--kb-text-secondary)' }}>
            {voiceHint}
          </p>
        )}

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
                  style={{ color: 'var(--kb-text-secondary)', overflowWrap: 'anywhere' }}
                >
                  Q: <span style={{ color: 'var(--kb-text)' }}>{item.question}</span>
                </p>
                <p
                  className="text-sm font-medium leading-snug"
                  style={{ color: 'var(--kb-text)', overflowWrap: 'anywhere' }}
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
