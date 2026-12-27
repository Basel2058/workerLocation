import { Component, type ErrorInfo, type ReactNode } from 'react';
import { appBase } from '../lib/acting';
import { t } from '../lib/i18n';
import { reportError } from '../lib/report';
import { Button, ButtonAnchor } from './ui';

/** When a screen crashes: a way out instead of a blank page. The error goes to the owner's system log. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    reportError(error.message || String(error), error.stack, { component: info.componentStack?.slice(0, 2000) });
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="grid min-h-dvh place-items-center p-6 text-center" role="alert">
        <div className="max-w-sm">
          <h1 className="text-xl font-semibold text-ink">{t('common.somethingWrong')}</h1>
          <p className="mt-1.5 text-[15px] text-muted">{t('ui.errors.crashed')}</p>
          <div className="mt-6 grid gap-2">
            <Button variant="brand" size="lg" onClick={() => window.location.reload()}>
              {t('common.tryAgain')}
            </Button>
            <ButtonAnchor variant="ghost" href={appBase}>
              {t('ui.errors.startPage')}
            </ButtonAnchor>
          </div>
        </div>
      </div>
    );
  }
}
