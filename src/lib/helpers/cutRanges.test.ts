import { describe, expect, it } from 'vitest';
import type { AppStore } from '../../store/types';
import { cutRanges, invertRanges } from './cutRanges';

const state = {
  mediaSegments: [{ id: 'a', timelineStart: 0, timelineEnd: 20, sourceStart: 0, sourceEnd: 20 }],
  cameraMediaSegments: [],
  zoomClips: [],
  motionClips: [],
  textClips: [{ id: 't', start: 12, end: 14 }],
  maskClips: [{ id: 'm', start: 4, end: 18 }],
  cameraClips: [],
  drawStrokes: [],
  recordingResult: {
    audioTimelineClips: {
      microphone: [{ id: 'x', timelineStart: 0, timelineEnd: 20, sourceStart: 0, sourceEnd: 20 }],
    },
  },
} as unknown as AppStore;

describe('cutRanges', () => {
  it('removes several parts and moves overlays and audio with the footage', () => {
    const patch = cutRanges(state, [
      { start: 2, end: 5 },
      { start: 8, end: 10 },
    ]);
    const total = patch!.mediaSegments!.reduce((n, s) => n + s.timelineEnd - s.timelineStart, 0);
    expect(total).toBeCloseTo(15);
    expect(patch!.textClips![0]).toMatchObject({ start: 7, end: 9 });
    expect(patch!.maskClips![0]).toMatchObject({ start: 2, end: 13 });
    expect(
      patch!.recordingResult!.audioTimelineClips!.microphone!.map((c) => c.sourceStart),
    ).toEqual([0, 5, 10]);
  });

  it('refuses to remove the whole video', () => {
    expect(cutRanges(state, [{ start: 0, end: 20 }])).toBeNull();
  });

  it('inverts a selection', () => {
    expect(invertRanges([{ start: 2, end: 5 }], 10)).toEqual([
      { start: 0, end: 2 },
      { start: 5, end: 10 },
    ]);
  });
});
