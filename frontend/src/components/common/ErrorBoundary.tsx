import React from 'react';

interface Props {
  fallback: (error: Error, reset: () => void) => React.ReactNode;
  children: React.ReactNode;
}

/** Keeps a failing subtree (e.g. WebGL map) from taking down the whole page. */
export class ErrorBoundary extends React.Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[VoyageIQ] UI error', error);
  }

  render() {
    if (this.state.error) return this.props.fallback(this.state.error, () => this.setState({ error: null }));
    return this.props.children;
  }
}
