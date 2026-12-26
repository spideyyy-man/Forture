import { ColorMatrixFilter } from 'pixi.js';
import type { VideoFilter } from './index';

export function createVideoFilter(look: VideoFilter): ColorMatrixFilter {
  const filter = new ColorMatrixFilter();
  if (look === 'grayscale') {
    filter.desaturate();
  } else if (look === 'sepia') {
    filter.sepia(false);
  } else if (look === 'vivid') {
    filter.saturate(0.4, false);
  } else if (look === 'bright') {
    filter.brightness(1.15, false);
  } else {
    filter.contrast(0.25, false);
  }
  return filter;
}
