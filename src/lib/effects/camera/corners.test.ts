import { describe, expect, it } from 'vitest';
import { getCameraCornerPosition } from './layout';

describe('getCameraCornerPosition', () => {
  it('keeps a margin from the chosen corner', () => {
    expect(getCameraCornerPosition('topLeft', 200, 100, 1000, 500)).toEqual({ x: 0.02, y: 0.04 });
    expect(getCameraCornerPosition('bottomRight', 200, 100, 1000, 500)).toEqual({
      x: 0.78,
      y: 0.76,
    });
  });
});
