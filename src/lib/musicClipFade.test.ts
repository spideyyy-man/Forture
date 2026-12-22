import { describe, expect, it } from 'vitest';
import { getMusicClipFadeGain } from './timeline';
import type { MusicClip } from './timeline';

const clip: MusicClip = {
  id: 'music-1',
  name: 'Test track',
  filePath: '/music.wav',
  startTime: 0,
  duration: 20,
  timelineStart: 5,
  timelineEnd: 15,
  fitToVideo: false,
  volume: 0.8,
  fadeInDuration: 2,
  fadeOutDuration: 4,
};

describe('getMusicClipFadeGain', () => {
  it('ramps up from zero and holds full gain between fades', () => {
    expect(getMusicClipFadeGain(clip, 5)).toBe(0);
    expect(getMusicClipFadeGain(clip, 6)).toBeCloseTo(0.5);
    expect(getMusicClipFadeGain(clip, 7)).toBe(1);
    expect(getMusicClipFadeGain(clip, 10)).toBe(1);
  });

  it('ramps down to zero at the effective clip end', () => {
    expect(getMusicClipFadeGain(clip, 13)).toBeCloseTo(0.5);
    expect(getMusicClipFadeGain(clip, 15)).toBe(0);
    expect(getMusicClipFadeGain(clip, 4.9)).toBe(0);
  });

  it('clamps overlapping fades to half the clip duration', () => {
    const shortClip = { ...clip, fadeInDuration: 20, fadeOutDuration: 20 };
    expect(getMusicClipFadeGain(shortClip, 10)).toBe(1);
    expect(getMusicClipFadeGain(shortClip, 7.5)).toBeCloseTo(0.5);
    expect(getMusicClipFadeGain(shortClip, 12.5)).toBeCloseTo(0.5);
  });

  it('uses the supplied effective end for fit-to-video playback', () => {
    const loopingClip = { ...clip, fitToVideo: true, fadeOutDuration: 2 };
    expect(getMusicClipFadeGain(loopingClip, 18, 20)).toBe(1);
    expect(getMusicClipFadeGain(loopingClip, 19, 20)).toBeCloseTo(0.5);
    expect(getMusicClipFadeGain(loopingClip, 20, 20)).toBe(0);
  });
});
