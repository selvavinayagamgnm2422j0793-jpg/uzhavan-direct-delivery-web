import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    let display = error.message;
    try {
      const parsed = JSON.parse(error.message) as { error?: string; operationType?: string; path?: string };
      if (parsed.error && parsed.operationType) {
        display = `${parsed.operationType.toUpperCase()} failed on ${parsed.path || 'Firestore'}: ${parsed.error}`;
      }
    } catch {
      // Plain error message
    }
    return { hasError: true, message: display };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled UI Error:', error, info);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F7F6] p-6">
        <div className="max-w-md w-full rounded-xl border border-[#E0E5E2] bg-white p-6">
          <h2 className="text-lg font-semibold text-[#111816]">Something interrupted the workspace</h2>
          <p className="mt-2 text-sm text-[#52605B] break-words">{this.state.message}</p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="mt-4 inline-flex items-center justify-center rounded-lg bg-[#1B5E3F] px-4 py-2 text-sm font-medium text-white hover:bg-[#144930] transition-colors"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }
}
