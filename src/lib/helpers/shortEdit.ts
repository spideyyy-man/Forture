import type { AppStore, EditableStorePatch } from '../../store/types';
import type { MediaSegment, ZoomClip } from '../../types/timeline';
import type { CropRect } from '../effects/frame';
import { getLargestCenteredCropRect } from '../effects/frame/analyze';
import { cutRanges, invertRanges, mergeRanges, type TimeRange } from './cutRanges';
import { findPauseRanges, sortMediaSegments, sourceRangesToTimeline } from './segments';

/**
 * One-press social edit: keep the chosen parts, drop pauses, crop to 9:16, punch in on every
 * other line and turn on kinetic captions. Returns null when there is nothing to work with.
 * shortcut: one crop for the whole short; crop per clip if speakers on both sides are common.
 */
export function makeShortPatch(state: AppStore, keep: TimeRange[]): EditableStorePatch | null {
  const { captions, recordingResult, frame } = state;
  const total = Math.max(0, ...state.mediaSegments.map((s) => s.timelineEnd));
  if (!recordingResult || total <= 0 || captions.segments.length === 0) {
    return null;
  }
  const speech = captions.speech ?? captions.segments.flatMap((s) => s.words);
  const pauses = sourceRangesToTimeline(
    sortMediaSegments(state.mediaSegments),
    findPauseRanges(speech, recordingResult.duration, 0.7),
  );
  const cuts = mergeRanges([...(keep.length ? invertRanges(keep, total) : []), ...pauses]);
  const cut = cuts.length ? cutRanges(state, cuts) : {};
  if (!cut) {
    return null;
  }

  const segments = cut.mediaSegments ?? state.mediaSegments;
  const zooms = cut.zoomClips ?? state.zoomClips;
  // A second run keeps the first run's zooms instead of filling the gaps between them.
  const lines = zooms.some((z) => z.id.startsWith('short-zoom-')) ? [] : captions.segments;
  const punchIns: ZoomClip[] = lines
    .flatMap((line) => sourceRangesToTimeline(segments, [line]))
    .sort((a, b) => a.start - b.start)
    .filter((r, i) => i % 2 === 1 && r.end - r.start >= 1)
    .filter((r) => !zooms.some((z) => z.start < r.end && z.end > r.start))
    .map((r, i) => ({
      id: `short-zoom-${i}-${r.start.toFixed(2)}`,
      start: r.start,
      end: r.end,
      scale: 1.15,
      cx: 0.5,
      cy: 0.45,
      easeIn: 0.15,
      easeOut: 0.15,
      mode: 'manual',
      preset: 'standard',
      cinematicIntensity: 0,
      cinematicDepth: 0,
      cinematicFocus: 0,
      cinematicBackgroundFade: 0,
    }));

  const { width, height } = recordingResult.recordingArea;
  return {
    ...cut,
    zoomClips: [...zooms, ...punchIns].sort((a, b) => a.start - b.start),
    frame: {
      ...frame,
      aspectRatioId: '9:16',
      cropRect: getLargestCenteredCropRect(width, height, 9 / 16),
      background: { ...frame.background, padding: 0, cornerRadius: 0, shadowOpacity: 0 },
    },
    captions: {
      ...captions,
      captionsEnabled: true,
      kinetic: true,
      bold: true,
      backgroundEnabled: false,
      highlightColor: '#ffd60a',
      textColor: '#ffffff',
      textOpacity: 100,
      position: 'bottom',
    },
  };
}

/** Source times spread evenly over what the timeline keeps, to look for the speaker in. */
export function sampleSourceTimes(segments: MediaSegment[], count = 6): number[] {
  const total = segments.reduce((sum, s) => sum + s.sourceEnd - s.sourceStart, 0);
  return Array.from({ length: count }, (_, i) => {
    let left = ((i + 0.5) / count) * total;
    for (const s of segments) {
      const length = s.sourceEnd - s.sourceStart;
      if (left < length) {
        return s.sourceStart + left;
      }
      left -= length;
    }
    return 0;
  });
}

/** Slides a crop sideways to centre on `x`, without leaving the picture. */
export function slideCrop(crop: CropRect, x: number): CropRect {
  return { ...crop, x: Math.min(1 - crop.width, Math.max(0, x - crop.width / 2)) };
}
