import { Graphics } from 'pixi.js';
import { useStore } from '../../../store';
import type { PixiEffect, PixiEffectUpdater, PixiScene } from '../../pixi/types';
import { mapSourceTimeToTimelineTime } from '../../helpers/segments';
import type { DrawStroke } from '../../../types/timeline';

/** The part of a stroke that is on screen at a timeline time. */
export function visiblePoints(stroke: DrawStroke, time: number): DrawStroke['points'] {
  // Half a frame of slack: a paused video rarely reports the exact time drawn at.
  return time >= stroke.end ? [] : stroke.points.filter((p) => p.t <= time + 0.02);
}

export const drawPixiEffect: PixiEffect<null> = {
  id: 'draw',

  analyze() {
    return null;
  },

  setup(_data, _allData, scene: PixiScene): PixiEffectUpdater {
    const graphics = new Graphics();
    graphics.eventMode = 'none';
    scene.overlayContainer.addChild(graphics);

    return (t) => {
      const { drawStrokes, mediaSegments } = useStore.getState();
      const time = mapSourceTimeToTimelineTime(mediaSegments, t) ?? t;
      const width = scene.app.renderer.width - 2 * scene.app.stage.x;
      const height = scene.app.renderer.height - 2 * scene.app.stage.y;

      graphics.clear();
      for (const stroke of drawStrokes) {
        const points = visiblePoints(stroke, time);
        if (points.length === 0) {
          continue;
        }
        const size = (stroke.width * height) / 1080;
        if (points.length === 1) {
          graphics.circle(points[0].x * width, points[0].y * height, size / 2).fill(stroke.color);
          continue;
        }
        graphics.moveTo(points[0].x * width, points[0].y * height);
        for (const p of points.slice(1)) {
          graphics.lineTo(p.x * width, p.y * height);
        }
        graphics.stroke({ color: stroke.color, width: size, cap: 'round', join: 'round' });
      }
    };
  },
};
