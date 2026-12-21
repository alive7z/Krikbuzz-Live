import { useState } from 'react';

export default function Login({
  initialMode = 'login',
  onLogin,
  onSignup,
  onPreviewLogin,
  onCancel,
}) {
  const [mode, setMode] = useState(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const isSignup = mode === 'signup';

  function switchMode(nextMode) {
    setMode(nextMode);
    setError('');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    const trimmedEmail = email.trim();
    const trimmedName = name.trim();

    if (isSignup && (trimmedName.length < 1 || trimmedName.length > 40)) {
      setError('Please enter a name between 1 and 40 characters.');
      return;
    }

    if (!trimmedEmail) {
      setError('Please enter your email address.');
      return;
    }

    if (isSignup && password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    if (!isSignup && !password) {
      setError('Please enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      if (isSignup) {
        await onSignup({ email: trimmedEmail, password, name: trimmedName });
      } else {
        await onLogin({ email: trimmedEmail, password });
      }
    } catch (err) {
      setError(err.message || 'Unable to complete request. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="min-h-screen flex flex-col justify-center items-center px-[var(--kb-space-4)] py-[var(--kb-space-8)]"
      style={{
        background:
          'radial-gradient(circle at 18% 0%, rgba(37, 99, 235, 0.2), transparent 45%), radial-gradient(circle at 86% 12%, rgba(236, 72, 153, 0.14), transparent 42%), var(--kb-bg)',
      }}
    >
      <div className="w-full max-w-md kb-panel-enter">
        <div className="flex items-center justify-between mb-[var(--kb-space-6)]">
          <button
            type="button"
            onClick={onCancel}
            className="kb-btn-secondary"
          >
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M15 18l-6-6 6-6" />
            </svg>
            Back to match
          </button>

          <span
            className="text-sm font-bold tracking-tight"
            style={{ color: 'var(--kb-text)' }}
          >
            Krikbuzz Live
          </span>
        </div>

        <section
          className="kb-surface-card p-[var(--kb-space-6)] sm:p-[var(--kb-space-8)]"
          aria-labelledby="auth-heading"
        >
          <div
            className="grid grid-cols-2 gap-[var(--kb-space-1)] p-[var(--kb-space-1)] mb-[var(--kb-space-6)]"
            role="tablist"
            aria-label="Authentication mode"
            style={{
              backgroundColor: 'var(--kb-bg-elevated)',
              borderRadius: 'var(--kb-radius-pill)',
              border: '1px solid var(--kb-border)',
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={!isSignup}
              onClick={() => switchMode('login')}
              className={`kb-focusable py-[var(--kb-space-2)] px-[var(--kb-space-3)] text-sm font-semibold ${
                !isSignup ? 'kb-tab-active' : 'kb-tab-idle'
              }`}
              style={{
                borderRadius: 'var(--kb-radius-pill)',
                border: 'none',
                cursor: 'pointer',
                transition: 'all var(--kb-transition-fast)',
              }}
            >
              Log in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isSignup}
              onClick={() => switchMode('signup')}
              className={`kb-focusable py-[var(--kb-space-2)] px-[var(--kb-space-3)] text-sm font-semibold ${
                isSignup ? 'kb-tab-active' : 'kb-tab-idle'
              }`}
              style={{
                borderRadius: 'var(--kb-radius-pill)',
                border: 'none',
                cursor: 'pointer',
                transition: 'all var(--kb-transition-fast)',
              }}
            >
              Sign up
            </button>
          </div>

          <h1
            id="auth-heading"
            className="text-2xl font-bold tracking-tight"
            style={{ color: 'var(--kb-text)' }}
          >
            {isSignup ? 'Create your account' : 'Welcome back'}
          </h1>
          <p
            className="mt-[var(--kb-space-2)] text-sm"
            style={{ color: 'var(--kb-text-secondary)' }}
          >
            {isSignup
              ? 'Join to predict overs, chat with fans, and ask match questions.'
              : 'Log in to unlock predictions, fan chat, and match Q&A.'}
          </p>

          <form
            onSubmit={handleSubmit}
            className="mt-[var(--kb-space-6)] space-y-[var(--kb-space-4)]"
            noValidate
          >
            {isSignup && (
              <div>
                <label
                  htmlFor="auth-name"
                  className="block text-sm font-medium mb-[var(--kb-space-2)]"
                  style={{ color: 'var(--kb-text)' }}
                >
                  Name
                </label>
                <input
                  id="auth-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  maxLength={40}
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your display name"
                  className="kb-input"
                  disabled={submitting}
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="block text-sm font-medium mb-[var(--kb-space-2)]"
                style={{ color: 'var(--kb-text)' }}
              >
                Email
              </label>
              <input
                id="auth-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="kb-input"
                disabled={submitting}
              />
            </div>

            <div>
              <label
                htmlFor="auth-password"
                className="block text-sm font-medium mb-[var(--kb-space-2)]"
                style={{ color: 'var(--kb-text)' }}
              >
                Password
              </label>
              <input
                id="auth-password"
                name="password"
                type="password"
                autoComplete={isSignup ? 'new-password' : 'current-password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isSignup ? 'At least 6 characters' : 'Enter your password'}
                className="kb-input"
                disabled={submitting}
              />
            </div>

            {error && (
              <div className="kb-notice" role="alert" aria-live="assertive">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="kb-btn-primary w-full mt-[var(--kb-space-2)]"
              style={{ minHeight: '2.875rem' }}
            >
              {submitting && <span className="kb-spinner" aria-hidden="true" />}
              {submitting
                ? isSignup
                  ? 'Creating account...'
                  : 'Logging in...'
                : isSignup
                  ? 'Create account'
                  : 'Log in'}
            </button>

            {onPreviewLogin && (
              <div className="pt-[var(--kb-space-2)]">
                <button
                  type="button"
                  onClick={onPreviewLogin}
                  disabled={submitting}
                  className="kb-btn-secondary w-full"
                  style={{ minHeight: '2.75rem' }}
                >
                  Continue in preview mode (no auth)
                </button>
                <p
                  className="mt-[var(--kb-space-2)] text-center text-xs"
                  style={{ color: 'var(--kb-text-muted)' }}
                >
                  Temporary UI review only — no server token or backend access.
                </p>
              </div>
            )}
          </form>

          <p
            className="mt-[var(--kb-space-6)] text-center text-sm"
            style={{ color: 'var(--kb-text-secondary)' }}
          >
            {isSignup ? 'Already have an account?' : 'New to Krikbuzz Live?'}{' '}
            <button
              type="button"
              onClick={() => switchMode(isSignup ? 'login' : 'signup')}
              className="kb-focusable font-semibold underline underline-offset-4"
              style={{
                background: 'none',
                border: 'none',
                padding: '0 2px',
                color: 'var(--kb-text)',
                cursor: 'pointer',
              }}
            >
              {isSignup ? 'Log in' : 'Sign up'}
            </button>
          </p>
        </section>
      </div>
    </div>
  );
}
