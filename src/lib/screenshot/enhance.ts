import { MAX_SCREENSHOT_DIMENSION } from './compose';

/** [translation key, CSS filter] */
export const SCREENSHOT_FILTERS = [
  ['filterNone', 'none'],
  ['filterGrayscale', 'grayscale(1)'],
  ['filterSepia', 'sepia(0.8)'],
  ['filterVivid', 'saturate(1.5) contrast(1.08)'],
  ['filterBright', 'brightness(1.15)'],
  ['filterContrast', 'contrast(1.35)'],
] as const;

/** Clamps a requested upscale so the longest side stays within what can be encoded. */
export function clampScale(width: number, height: number, scale: number): number {
  return Math.max(1, Math.min(scale, MAX_SCREENSHOT_DIMENSION / Math.max(width, height, 1)));
}

/** High-quality resample. It adds pixels, not detail. */
export function resizeCanvas(source: HTMLCanvasElement, scale: number): HTMLCanvasElement {
  const factor = clampScale(source.width, source.height, scale);
  if (factor === 1) {
    return source;
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(source.width * factor);
  canvas.height = Math.round(source.height * factor);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return source;
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
