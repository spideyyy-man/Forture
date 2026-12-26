// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readPeople, subjectCenter } from './subject';

const at = (cx: number, size = 0.4) => ({ cx, width: size, height: size });

describe('subject framing', () => {
  it('keeps confident people only', () => {
    // Two boxes, three classes: a sure person, then something else.
    const people = readPeople([0, 9, 0, 9, 0, 0], [0.2, 0.5, 0.3, 0.8, 0.7, 0.5, 0.1, 0.1], 3);
    expect(people).toEqual([{ cx: 0.2, width: 0.3, height: 0.8 }]);
  });

  it('follows the largest person and ignores an odd frame', () => {
    expect(subjectCenter([[at(0.8), at(0.2, 0.1)], [at(0.78)], [at(0.1)], [at(0.82)], []])).toBe(
      0.78,
    );
  });

  it('picks one of two speakers, never the gap between them', () => {
    expect(subjectCenter([[at(0.2)], [at(0.8)]])).toBe(0.2);
  });

  it('is null when nobody is found', () => {
    expect(subjectCenter([[], []])).toBeNull();
  });
});
