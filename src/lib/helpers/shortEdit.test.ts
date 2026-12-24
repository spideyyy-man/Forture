import { describe, expect, it } from 'vitest';
import type { AppStore } from '../../store/types';
import { kineticPage } from '../effects/captions/pixi';
import { DEFAULT_FRAME } from '../effects/frame/analyze';
import { makeShortPatch } from './shortEdit';

const word = (start: number, text: string) => ({ word: ` ${text}`, start, end: start + 0.5 });
const line = {
  id: 'l',
  start: 0,
  end: 8,
  text: 'a b c d',
  words: [word(0, 'a'), word(0.5, 'b'), word(5, 'c'), word(5.5, 'd')],
};
const state = {
  mediaSegments: [{ id: 'a', timelineStart: 0, timelineEnd: 8, sourceStart: 0, sourceEnd: 8 }],
  cameraMediaSegments: [],
  zoomClips: [],
  motionClips: [],
  textClips: [],
  maskClips: [],
  cameraClips: [],
  musicClips: [],
  drawStrokes: [],
  frame: DEFAULT_FRAME,
  captions: { segments: [line] },
  recordingResult: { duration: 8, recordingArea: { width: 1920, height: 1080 } },
} as unknown as AppStore;

describe('makeShortPatch', () => {
  it('cuts the pause, goes vertical and turns on kinetic captions', () => {
    const patch = makeShortPatch(state, []);
    const length = Math.max(...patch!.mediaSegments!.map((s) => s.timelineEnd));
    expect(length).toBeLessThan(5);
    expect(patch?.frame?.aspectRatioId).toBe('9:16');
    expect(patch!.frame!.cropRect.width).toBeCloseTo(0.316, 2);
    expect(patch?.captions?.kinetic).toBe(true);
  });

  it('does nothing without captions', () => {
    expect(makeShortPatch({ ...state, captions: { segments: [] } } as never, [])).toBeNull();
  });

  it('shows three words at a time around the spoken one', () => {
    expect(kineticPage(line, 0.6).text).toBe('A B C');
    expect(kineticPage(line, 5.6).text).toBe('D');
  });
});
