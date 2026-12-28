import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';

const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
beforeEach(() => {
  vi.resetModules();
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
});
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
});

it('Windows: takes the bar shape while recording and gives click-through back after', async () => {
  const { setToolbarMouseInteractivity, setToolbarShape } = await import('./toolbar-mouse');
  const win = {
    getBounds: () => ({ x: 0, y: 0, width: 1366, height: 728 }),
    setShape: vi.fn(),
    setIgnoreMouseEvents: vi.fn(),
  };
  const toolbar = win as unknown as BrowserWindow;
  const bar = { x: 500, y: 600, width: 300, height: 106 };

  setToolbarShape(toolbar, [bar]);
  expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
  expect(win.setShape).toHaveBeenLastCalledWith([bar]);

  // Hovered: the whole window, for menus and dragging.
  setToolbarMouseInteractivity(toolbar, true);
  expect(win.setShape).toHaveBeenLastCalledWith([{ x: 0, y: 0, width: 1366, height: 728 }]);
  setToolbarMouseInteractivity(toolbar, false);
  expect(win.setShape).toHaveBeenLastCalledWith([bar]);

  setToolbarShape(toolbar, []);
  expect(win.setShape).toHaveBeenLastCalledWith([]);
  expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true });
});
