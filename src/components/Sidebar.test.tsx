import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitForElementToBeRemoved,
} from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Sidebar } from './Sidebar';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Sidebar', () => {
  afterEach(() => {
    cleanup();
    document.body.style.pointerEvents = '';
  });

  it('opens when the left edge is hovered, and closes once the pointer moves away', async () => {
    render(<Sidebar closed>tools</Sidebar>);
    expect(screen.queryByText('tools')).toBeNull();

    fireEvent.pointerEnter(screen.getByTestId('sidebar-edge'));
    const panel = await screen.findByText('tools');
    // Radix does this while a menu or dialog is open: the sidebar must wait for it.
    document.body.style.pointerEvents = 'none';
    fireEvent.pointerMove(document.body);
    await wait(500);
    expect(panel).toBeInTheDocument();

    document.body.style.pointerEvents = '';
    fireEvent.pointerMove(document.body);
    await waitForElementToBeRemoved(panel, { timeout: 4000 });
  });

  it('ignores a pointer that only crosses the edge', async () => {
    render(<Sidebar closed>tools</Sidebar>);
    const edge = screen.getByTestId('sidebar-edge');
    fireEvent.pointerEnter(edge);
    fireEvent.pointerLeave(edge);
    await wait(300);
    expect(screen.queryByText('tools')).toBeNull();
  });

  it('has no hover edge while it is open', () => {
    render(<Sidebar closed={false}>tools</Sidebar>);
    expect(screen.getByText('tools')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-edge')).toBeNull();
  });
});
