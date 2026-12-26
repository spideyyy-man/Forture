import { describe, expect, it } from 'vitest';
import type { AppStore } from '../../store/types';
import { keptWords } from '../effects/captions/pixi';
import { DEFAULT_FRAME } from '../effects/frame/analyze';
import { cutRanges } from './cutRanges';
import { trimMediaSegmentEdge } from './segments';
import { makeShortPatch } from './shortEdit';

const clip = (end: number) => ({
  id: 'a',
  timelineStart: 0,
  timelineEnd: end,
  sourceStart: 0,
  sourceEnd: end,
});

const base = {
  cameraMediaSegments: [],
  zoomClips: [],
  motionClips: [],
  textClips: [],
  maskClips: [],
  cameraClips: [],
  musicClips: [],
  drawStrokes: [],
  frame: DEFAULT_FRAME,
  recordingResult: { duration: 10, recordingArea: { width: 1920, height: 1080 } },
};

describe('clipping edge cases', () => {
  it('trims a 2x clip by twice as much source', () => {
    const [seg] = trimMediaSegmentEdge(
      [{ ...clip(5), sourceEnd: 10, speed: 2 }],
      'a',
      'end',
      4,
      10,
    );
    expect(seg.sourceEnd).toBe(8);
  });

  it('takes a sliver along with the cut', () => {
    const patch = cutRanges({ ...base, mediaSegments: [clip(5)] } as unknown as AppStore, [
      { start: 0.05, end: 3 },
    ]);
    expect(patch?.mediaSegments).toHaveLength(1);
    expect(patch?.mediaSegments?.[0]).toMatchObject({ timelineStart: 0, sourceStart: 3 });
  });

  it('refuses to cut everything', () => {
    const state = { ...base, mediaSegments: [clip(5)] } as unknown as AppStore;
    expect(cutRanges(state, [{ start: 0, end: 5 }])).toBeNull();
    expect(cutRanges(state, [])).toBeNull();
  });

  it('drops words whose footage was cut', () => {
    const line = {
      id: 'l',
      start: 0,
      end: 3,
      text: 'is um good',
      words: [
        { word: 'is', start: 0, end: 1 },
        { word: 'um', start: 1, end: 2 },
        { word: 'good', start: 2, end: 3 },
      ],
    };
    const media = [
      { sourceStart: 0, sourceEnd: 1 },
      { sourceStart: 2, sourceEnd: 3 },
    ];
    expect(keptWords(line, media)?.text).toBe('is good');
    expect(keptWords(line, [{ sourceStart: 5, sourceEnd: 6 }])).toBeNull();
  });

  it('adds no second set of zooms on a second Make short', () => {
    const lines = [0, 2, 4, 6].map((start) => ({
      id: String(start),
      start,
      end: start + 2,
      text: 'a',
      words: [{ word: 'a', start, end: start + 2 }],
    }));
    const state = {
      ...base,
      mediaSegments: [clip(8)],
      captions: { segments: lines },
    } as unknown as AppStore;
    const first = makeShortPatch(state, [])!;
    expect(first.zoomClips!.length).toBeGreaterThan(0);
    const second = makeShortPatch({ ...state, ...first } as AppStore, [{ start: 2, end: 8 }])!;
    expect(second.zoomClips!.length).toBeLessThanOrEqual(first.zoomClips!.length);
  });
});
