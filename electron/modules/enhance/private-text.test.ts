import { describe, expect, it } from 'vitest';
import { findPrivateBoxes, trackPrivateBoxes, type OcrWord } from './private-text';

/** Words of ten pixels a letter on one line. */
const line = (text: string): OcrWord[] => {
  let x = 0;
  return text.split(' ').map((word) => {
    const box: OcrWord = [word, x, 100, word.length * 10, 20];
    x += (word.length + 1) * 10;
    return box;
  });
};
const count = (text: string) => findPrivateBoxes([line(text)], 1000, 500).length > 0;

describe('findPrivateBoxes', () => {
  it.each([
    'Contact:jane.doe@example.com for access',
    'Card 4242 4242 4242 4242 exp 04/29',
    'API sk-proj-abcdEFGH 1234567890abcdEFGH',
    'Call +1 (415) 555-0132 today',
    'Call +91 98765 43210',
    'Password: hunter2',
    'Server 192.168.14.22 port 8080',
  ])('finds the detail in "%s"', (text) => {
    expect(count(text)).toBe(true);
  });

  it.each([
    'Just a normal sentence about 2026 plans',
    'Order 1234567890123456',
    'Recorded 2026-12-25 at 10:17:38',
    'Version 9.0.2 has 1,315 tests',
    'Forgot your password? Reset it',
  ])('leaves "%s" alone', (text) => {
    expect(count(text)).toBe(false);
  });

  it('covers only the detail, across all its words', () => {
    const [box] = findPrivateBoxes([line('Card 4242 4242 4242 4242 exp')], 1000, 500);
    // The digits run from 50 to 240 px, with 8 px of room.
    expect(box.x).toBeCloseTo(0.042);
    expect(box.x + box.width).toBeCloseTo(0.248);
  });
});

describe('trackPrivateBoxes', () => {
  const box = { x: 0.25, y: 0.25, width: 0.25, height: 0.125 };

  it('joins a detail that stays, and starts and ends it early and late', () => {
    const tracks = trackPrivateBoxes(
      [4, 5, 6].map((time) => ({ time, boxes: [box] })),
      1,
    );
    expect(tracks).toEqual([{ ...box, start: 2.5, end: 7.5 }]);
  });

  it('keeps details in other places, or much later, apart', () => {
    const tracks = trackPrivateBoxes(
      [
        { time: 0, boxes: [box, { ...box, y: 0.75 }] },
        { time: 9, boxes: [box] },
      ],
      1,
    );
    expect(tracks).toHaveLength(3);
    expect(tracks[0]!.start).toBe(0);
  });
});
