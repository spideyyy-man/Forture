import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../i18n';
import { ErrorBoundary } from './ErrorBoundary';

const Boom = (): null => {
  throw new Error('boom');
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ErrorBoundary', () => {
  it('shows a reload button and logs the error instead of going blank', () => {
    const writeDiagnosticLog = vi.fn();
    Object.assign(window, { screenforge: { writeDiagnosticLog } });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(writeDiagnosticLog).toHaveBeenCalledWith(
      'renderer.error',
      expect.objectContaining({ message: 'boom' }),
    );
  });
});
