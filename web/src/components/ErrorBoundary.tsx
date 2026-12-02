/** Catches a rendering error in one page so the app shows a way out instead of a blank screen. */
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[kino] page error', error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty-state" role="alert">
        <h1>Something went wrong</h1>
        <p>This page hit an unexpected error. Reloading usually fixes it; if Kino was just updated, the server may need a restart.</p>
        <div className="actions">
          <button className="primary" onClick={() => window.location.reload()}>Reload</button>
          <a className="button" href="/">Go home</a>
        </div>
      </div>
    );
  }
}
