import React from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  sectionName?: string;
  resetKey?: string | number | null;
  compact?: boolean;
  onReset?: () => void;
  onGoHome?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message = error instanceof Error ? error.message : 'Something unexpected happened while rendering this view.';
    return {
      hasError: true,
      errorMessage: message,
    };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error(`[Wheel of Words] ErrorBoundary caught in ${this.props.sectionName || 'App'}:`, error, info.componentStack);
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { sectionName, compact, onGoHome } = this.props;

    if (compact) {
      return (
        <div
          role="alert"
          className="rounded-2xl bg-white dark:bg-[#111318] border border-red-500/30 p-4 text-center space-y-2.5"
        >
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-red-400">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{sectionName ? `${sectionName} failed to load` : 'Section error'}</span>
          </div>
          <p className="text-xs text-[#5A5F72] dark:text-[#9699A5] line-clamp-2">
            {this.state.errorMessage || 'A rendering issue occurred.'}
          </p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="px-3 py-1.5 rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] text-white text-xs font-medium inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Reload
          </button>
        </div>
      );
    }

    return (
      <div
        role="alert"
        className="w-full rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] p-6 sm:p-8 text-center space-y-4 my-2"
      >
        <div className="w-12 h-12 rounded-2xl bg-red-500/15 text-red-400 flex items-center justify-center mx-auto">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base sm:text-lg font-display font-bold text-[#090B10] dark:text-white">
            {sectionName ? `${sectionName} ran into an issue` : 'Something went wrong'}
          </h2>
          <p className="text-xs sm:text-sm text-[#5A5F72] dark:text-[#9699A5] max-w-md mx-auto">
            {this.state.errorMessage || 'We prevented a blank screen so you can retry or switch sections safely.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={this.handleRetry}
            className="px-4 py-2.5 rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Try Again
          </button>
          {onGoHome && (
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, errorMessage: '' });
                onGoHome();
              }}
              className="px-4 py-2.5 rounded-xl border border-black/10 dark:border-white/10 text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 hover:border-[#8B5CF6] transition-colors"
            >
              <Home className="w-4 h-4" />
              Back to Discover
            </button>
          )}
        </div>
      </div>
    );
  }
}
