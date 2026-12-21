import { Component } from 'react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    // Error details are intentionally hidden from the UI to avoid leaking internals.
  }

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <main
          className="min-h-screen flex items-center justify-center p-[var(--kb-space-4)]"
          style={{ backgroundColor: 'var(--kb-bg)', color: 'var(--kb-text)' }}
        >
          <section
            className="kb-surface-card w-full max-w-md p-[var(--kb-space-6)] text-center space-y-[var(--kb-space-4)]"
            role="alert"
          >
            <h1 className="text-xl font-bold tracking-tight">Something went wrong</h1>
            <p className="text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
              The app hit an unexpected display error. Reload to jump back into the match.
            </p>
            <button
              type="button"
              onClick={this.handleReload}
              className="kb-btn-primary w-full"
              style={{ minHeight: '2.75rem' }}
            >
              Reload
            </button>
          </section>
        </main>
      );
    }

    return this.props.children;
  }
}
