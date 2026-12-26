import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NavRail, RailButton } from './NavRail';

afterEach(cleanup);

it('opens on hover to say what each tool does, and closes once one is picked', () => {
  const onClick = vi.fn();
  render(
    <NavRail>
      <RailButton
        icon={null}
        label="Zoom"
        description="Zoom in on what matters"
        onClick={onClick}
      />
    </NavRail>,
  );
  const rail = screen.getByTestId('nav-rail');
  expect(rail).not.toHaveAttribute('data-open');

  fireEvent.pointerEnter(rail);
  expect(rail).toHaveAttribute('data-open');

  fireEvent.click(screen.getByRole('button', { name: /Zoom in on what matters/ }));
  expect(onClick).toHaveBeenCalledOnce();
  expect(rail).not.toHaveAttribute('data-open');
});
