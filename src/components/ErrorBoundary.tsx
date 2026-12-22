import { Component, type ErrorInfo, type ReactNode } from 'react';
import i18n from 'src/i18n';
import { captureException } from 'src/lib/analytics';
import { Button } from 'src/lib/ui';

/** Last resort for a render error: without it the window goes blank. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  // React does not send caught errors to window 'error', so report them here.
  componentDidCatch(error: Error, info: ErrorInfo) {
    window.screenforge.writeDiagnosticLog('renderer.error', {
      message: error.message,
      stack: error.stack,
      componentStack: info.componentStack,
    });
    captureException(error, { window: window.location.hash.slice(1) || 'main', kind: 'error' });
  }

  render() {
    if (!this.state.failed) {
      return this.props.children;
    }
    return (
      <div
        role="alert"
        className="flex h-screen flex-wrap items-center justify-center gap-3 bg-sf-bg p-3 text-sm text-sf-primary"
      >
        {i18n.t('common:errorTitle')}
        <Button size="sm" onClick={() => window.location.reload()}>
          {i18n.t('common:reload')}
        </Button>
      </div>
    );
  }
}
