import { expect, it } from 'vitest';
import { toFileName } from './file-name';

it('makes any project name usable as a file name', () => {
  expect(toFileName('Recording Dec 28, 2026, 4:01\u202fPM')).toBe(
    'Recording Dec 28, 2026, 4-01 PM',
  );
  expect(toFileName('..\\a/b?*"<>| ')).toBe('..-a-b------');
  expect(toFileName('録画 2026/12/28 16:01')).toBe('録画 2026-12-28 16-01');
});
