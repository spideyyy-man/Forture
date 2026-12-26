import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sidebar } from './Sidebar';

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe('Sidebar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    document.body.style.pointerEvents = '';
    vi.useRealTimers();
  });

  it('opens a closed sidebar when the left edge is hovered', () => {
    render(<Sidebar closed>tools</Sidebar>);
    expect(screen.queryByText('tools')).toBeNull();

    fireEvent.pointerEnter(screen.getByTestId('sidebar-edge'));
    wait(200);
    expect(screen.getByText('tools')).toBeInTheDocument();
  });

  it('ignores a pointer that only crosses the edge', () => {
    render(<Sidebar closed>tools</Sidebar>);
    const edge = screen.getByTestId('sidebar-edge');
    fireEvent.pointerEnter(edge);
    wait(50);
    fireEvent.pointerLeave(edge);
    wait(1000);
    expect(screen.queryByText('tools')).toBeNull();
  });

  it('stays open while a menu or dialog opened from it is up', () => {
    render(<Sidebar closed>tools</Sidebar>);
    fireEvent.pointerEnter(screen.getByTestId('sidebar-edge'));
    wait(200);
    document.body.style.pointerEvents = 'none';
    fireEvent.pointerLeave(screen.getByText('tools'));
    wait(1000);
    expect(screen.getByText('tools')).toBeInTheDocument();
  });

  it('has no hover edge while it is open', () => {
    render(<Sidebar closed={false}>tools</Sidebar>);
    expect(screen.getByText('tools')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-edge')).toBeNull();
  });
});
