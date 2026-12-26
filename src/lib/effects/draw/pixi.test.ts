import { describe, expect, it } from 'vitest';
import { visiblePoints } from './pixi';

const stroke = {
  id: 's',
  color: '#ffffff',
  width: 6,
  end: 5,
  points: [
    { x: 0, y: 0, t: 1 },
    { x: 1, y: 1, t: 2 },
  ],
};

describe('visiblePoints', () => {
  it('reveals a stroke as the video reaches each point, then hides it', () => {
    expect(visiblePoints(stroke, 0.5)).toHaveLength(0);
    expect(visiblePoints(stroke, 1.5)).toHaveLength(1);
    expect(visiblePoints(stroke, 3)).toHaveLength(2);
    expect(visiblePoints(stroke, 5)).toHaveLength(0);
  });
});
