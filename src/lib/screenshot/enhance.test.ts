import { describe, expect, it } from 'vitest';
import { clampScale, scaleTo4k } from './enhance';

describe('clampScale', () => {
  it('keeps upscales inside the encodable size and never shrinks', () => {
    expect(clampScale(1000, 500, 4)).toBe(4);
    expect(clampScale(4096, 100, 4)).toBe(2);
    expect(clampScale(9000, 100, 2)).toBe(1);
  });
});

describe('scaleTo4k', () => {
  it('makes the longest side 3840 and never shrinks', () => {
    expect(scaleTo4k(1920, 1080)).toBe(2);
    expect(scaleTo4k(1080, 1920)).toBe(2);
    expect(scaleTo4k(700, 16_000)).toBe(1);
  });
});
