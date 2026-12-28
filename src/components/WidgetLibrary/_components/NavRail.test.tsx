import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { NavRail, RailButton } from './NavRail';

afterEach(cleanup);

it('names each icon, in a tooltip too, and passes the pick on', async () => {
  const user = userEvent.setup();
  const onClick = vi.fn();
  render(
    <NavRail>
      <RailButton icon={null} label="Zoom" onClick={onClick} />
    </NavRail>,
  );
  const button = screen.getByRole('button', { name: 'Zoom' });
  expect(button).toHaveTextContent('');

  await user.hover(button);
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Zoom');

  await user.click(button);
  expect(onClick).toHaveBeenCalledOnce();
});
