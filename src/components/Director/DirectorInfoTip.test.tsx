import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorInfoTip } from './DirectorInfoTip';

afterEach(cleanup);

describe('DirectorInfoTip', () => {
  it('says what Framewright Director is when focused', async () => {
    render(<DirectorInfoTip />);

    const button = screen.getByRole('button', { name: 'What is Framewright Director?' });
    await userEvent.tab();
    expect(button).toHaveFocus();

    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Framewright Director is our cloud app.',
    );
  });
});
