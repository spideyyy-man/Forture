import { describe, expect, it } from 'vitest';
import type { CaptionSegment, TextClip } from '../../types';
import { findActiveSegment, kineticPage, popScale } from './captions/pixi';
import { computeSlideOffset } from './text/pixi';

const line = (id: string, start: number, end: number): CaptionSegment => ({
  id,
  start,
  end,
  text: 'yes',
  words: [{ word: 'yes', start, end }],
});

describe('captions', () => {
  it('keeps a quick line up long enough to read, but never over the next one', () => {
    const lines = [line('a', 1, 1.2), line('b', 1.5, 3), line('c', 5, 5.1)];
    expect(findActiveSegment(lines, 0.9)).toBeNull();
    expect(findActiveSegment(lines, 1.4)?.id).toBe('a');
    expect(findActiveSegment(lines, 1.5)?.id).toBe('b');
    expect(findActiveSegment(lines, 4)).toBeNull();
    expect(findActiveSegment(lines, 5.7)?.id).toBe('c');
  });

  it('moves a word up and back without a jump', () => {
    expect(popScale(-0.1, -1)).toBe(1);
    expect(popScale(0, -1)).toBe(1);
    expect(popScale(0.08, -1)).toBeCloseTo(1.2);
    expect(popScale(0.5, -0.1)).toBeCloseTo(1.1);
    expect(popScale(0.7, 0.1)).toBe(1);
  });

  it('leaves the case alone when a line is only split to fit', () => {
    expect(kineticPage(line('a', 0, 1), 0.5, 5, false).text).toBe('yes');
  });
});

describe('text slides', () => {
  const clip = {
    start: 0,
    end: 10,
    animationIn: 'slide-up',
    animationInDuration: 1,
    animationOut: 'slide-down',
    animationOutDuration: 1,
  } as TextClip;

  it('comes up into place, rests, and goes down out of it', () => {
    expect(computeSlideOffset(clip, 0, 1)).toBe(20);
    expect(computeSlideOffset(clip, 5, 1)).toBe(0);
    expect(computeSlideOffset(clip, 10, 1)).toBe(20);
    expect(computeSlideOffset({ ...clip, animationOut: 'fade' }, 10, 1)).toBe(0);
    expect(computeSlideOffset({ ...clip, animationIn: 'slide-down' }, 0, 1)).toBe(-20);
  });
});
