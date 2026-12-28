import { expect, it, vi } from 'vitest';
import { outlineBounds, outlineShape } from './outline';

vi.mock('electron', () => ({ BrowserWindow: vi.fn() }));

const display = { x: 1920, y: 0, width: 1366, height: 768 };

it('frames an area from just outside it, on whichever monitor it is', () => {
  expect(outlineBounds({ x: 2000, y: 100, width: 400, height: 300 }, display)).toEqual({
    x: 1996,
    y: 96,
    width: 408,
    height: 308,
  });
});

it('stays on the monitor when all of it is recorded', () => {
  expect(outlineBounds(display, display)).toEqual(display);
});

it('is only a border, with nothing over what is recorded', () => {
  const middle = { x: 200, y: 150 };
  const covers = outlineShape({ x: 0, y: 0, width: 400, height: 300 }).some(
    (r) =>
      middle.x >= r.x && middle.x < r.x + r.width && middle.y >= r.y && middle.y < r.y + r.height,
  );
  expect(covers).toBe(false);
});
