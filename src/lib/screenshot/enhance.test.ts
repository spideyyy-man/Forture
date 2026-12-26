import { describe, expect, it } from 'vitest';
import { clampScale } from './enhance';

describe('clampScale', () => {
  it('keeps upscales inside the encodable size and never shrinks', () => {
    expect(clampScale(1000, 500, 4)).toBe(4);
    expect(clampScale(4096, 100, 4)).toBe(2);
    expect(clampScale(9000, 100, 2)).toBe(1);
  });
});
