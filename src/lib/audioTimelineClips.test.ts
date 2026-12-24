import { describe, expect, it } from 'vitest';
import {
  createAudioTimelineClips,
  findAudioTimelineClipAtTime,
  getAudioTimelineClipPlayback,
  getAudioTimelineClipFadeGain,
  getAudioTimelineClipVolumeGain,
  getAudioTimelineClipProcessingSettings,
  moveAudioTimelineClip,
  splitAudioTimelineClipsAtTime,
  trimAudioTimelineClip,
} from './audioTimelineClips';
import type { MediaSegment } from '../types/timeline';

const segments: MediaSegment[] = [
  {
    id: 'segment-1',
    timelineStart: 2,
    timelineEnd: 6,
    sourceStart: 10,
    sourceEnd: 14,
    speed: 1.5,
  },
];

const separatedSegments: MediaSegment[] = [
  { id: 'first', timelineStart: 2, timelineEnd: 4, sourceStart: 0, sourceEnd: 2 },
  { id: 'second', timelineStart: 6, timelineEnd: 8, sourceStart: 4, sourceEnd: 6 },
];

describe('audio timeline clips', () => {
  it('creates source ranges from linked video segments, including playback speed', () => {
    expect(createAudioTimelineClips(segments, 'systemAudio')).toEqual([
      {
        id: 'systemAudio-segment-1',
        timelineStart: 2,
        timelineEnd: 6,
        sourceStart: 10,
        sourceEnd: 16,
      },
    ]);
  });

  it('aligns a delayed microphone source without shifting desktop audio', () => {
    const initial: MediaSegment[] = [
      { id: 'initial', timelineStart: 0, timelineEnd: 5, sourceStart: 0, sourceEnd: 5 },
    ];
    expect(createAudioTimelineClips(initial, 'microphone', 0.25)).toEqual([
      {
        id: 'microphone-initial',
        timelineStart: 0.25,
        timelineEnd: 5,
        sourceStart: 0,
        sourceEnd: 4.75,
      },
    ]);
    expect(createAudioTimelineClips(initial, 'systemAudio', 0.25)).toEqual([
      {
        id: 'systemAudio-initial',
        timelineStart: 0,
        timelineEnd: 5,
        sourceStart: 0,
        sourceEnd: 5,
      },
    ]);
  });

  it('moves a clip without changing its source range or duration', () => {
    const clips = createAudioTimelineClips(segments, 'microphone');
    expect(moveAudioTimelineClip(clips, clips[0].id, 8)[0]).toMatchObject({
      timelineStart: 8,
      timelineEnd: 12,
      sourceStart: 10,
      sourceEnd: 16,
    });
  });

  it('trims clip edges while keeping source and timeline ranges aligned', () => {
    const clips = createAudioTimelineClips(segments, 'systemAudio');
    expect(trimAudioTimelineClip(clips, clips[0].id, 'start', 3)[0]).toMatchObject({
      timelineStart: 3,
      timelineEnd: 6,
      sourceStart: 11.5,
      sourceEnd: 16,
    });
    expect(trimAudioTimelineClip(clips, clips[0].id, 'end', 5)[0]).toMatchObject({
      timelineStart: 2,
      timelineEnd: 5,
      sourceStart: 10,
      sourceEnd: 14.5,
    });
  });

  it('prevents moving clips into another clip on the same source lane', () => {
    const clips = createAudioTimelineClips(separatedSegments, 'systemAudio');
    const movedFirst = moveAudioTimelineClip(clips, clips[0].id, 5);
    expect(movedFirst[0].timelineStart).toBe(4);
    expect(movedFirst[0].timelineEnd).toBe(6);
    const movedSecond = moveAudioTimelineClip(clips, clips[1].id, 0);
    expect(movedSecond[1].timelineStart).toBe(4);
  });

  it('clamps trim edges to adjacent clips instead of creating overlaps', () => {
    const clips = createAudioTimelineClips(separatedSegments, 'microphone');
    const trimEnd = trimAudioTimelineClip(clips, clips[0].id, 'end', 7);
    expect(trimEnd[0].timelineEnd).toBe(6);
    const trimStart = trimAudioTimelineClip(clips, clips[1].id, 'start', 3);
    expect(trimStart[1].timelineStart).toBe(4);
  });

  it('returns no active clip while the playhead is in a gap', () => {
    const clips = createAudioTimelineClips(segments, 'systemAudio');
    const moved = moveAudioTimelineClip(clips, clips[0].id, 8);
    expect(findAudioTimelineClipAtTime(moved, 7.99)).toBeUndefined();
    expect(findAudioTimelineClipAtTime(moved, 8)).toEqual(moved[0]);
    expect(findAudioTimelineClipAtTime(moved, 12)).toBeUndefined();
  });

  it('maps preview playback time and rate to the same source range as export', () => {
    const clip = {
      id: 'speed-clip',
      timelineStart: 5,
      timelineEnd: 7,
      sourceStart: 10,
      sourceEnd: 14,
    };
    expect(getAudioTimelineClipPlayback(clip, 5)).toEqual({
      sourceTime: 10,
      playbackRate: 2,
    });
    expect(getAudioTimelineClipPlayback(clip, 5.5)).toEqual({
      sourceTime: 11,
      playbackRate: 2,
    });
    expect(getAudioTimelineClipPlayback(clip, 6.5)).toEqual({
      sourceTime: 13,
      playbackRate: 2,
    });
    expect(getAudioTimelineClipPlayback(clip, 7)).toBeUndefined();
  });

  it('returns no playback mapping for invalid or out-of-range clips', () => {
    const clip = {
      id: 'invalid',
      timelineStart: 2,
      timelineEnd: 2,
      sourceStart: 0,
      sourceEnd: 1,
    };
    expect(getAudioTimelineClipPlayback(clip, 2)).toBeUndefined();
  });

  it('splits a clip into contiguous timeline and source ranges', () => {
    const clips = createAudioTimelineClips(segments, 'systemAudio');
    const split = splitAudioTimelineClipsAtTime(clips, 4);
    expect(split).toHaveLength(2);
    expect(split[0]).toMatchObject({
      timelineStart: 2,
      timelineEnd: 4,
      sourceStart: 10,
      sourceEnd: 13,
    });
    expect(split[1]).toMatchObject({
      timelineStart: 4,
      timelineEnd: 6,
      sourceStart: 13,
      sourceEnd: 16,
    });
  });
  it('defaults recording clip gain to unity and clamps invalid values', () => {
    const clip = { id: 'gain', timelineStart: 0, timelineEnd: 2, sourceStart: 0, sourceEnd: 2 };
    expect(getAudioTimelineClipVolumeGain(clip)).toBe(1);
    expect(getAudioTimelineClipVolumeGain({ ...clip, volume: 65 })).toBe(0.65);
    expect(getAudioTimelineClipVolumeGain({ ...clip, volume: -10 })).toBe(0);
    expect(getAudioTimelineClipVolumeGain({ ...clip, volume: 150 })).toBe(1);
    expect(getAudioTimelineClipVolumeGain({ ...clip, volume: Number.NaN })).toBe(1);
  });
  it('defaults and clamps per-clip EQ and compressor settings', () => {
    const clip = { id: 'processing', timelineStart: 0, timelineEnd: 2, sourceStart: 0, sourceEnd: 2 };
    expect(getAudioTimelineClipProcessingSettings(clip)).toEqual({
      eq: { bass: 0, mid: 0, treble: 0 },
      compressor: { threshold: -24, ratio: 1, attack: 0.003, release: 0.25 },
    });
    expect(getAudioTimelineClipProcessingSettings({
      ...clip,
      processing: {
        eq: { bass: -30, mid: 4, treble: 30 },
        compressor: { threshold: -90, ratio: 30, attack: 0, release: 4 },
      },
    })).toEqual({
      eq: { bass: -12, mid: 4, treble: 12 },
      compressor: { threshold: -60, ratio: 20, attack: 0.001, release: 1 },
    });
  });

  it('calculates recording clip fade-in and fade-out envelopes', () => {
    const clip = {
      id: 'faded-mic',
      timelineStart: 2,
      timelineEnd: 12,
      sourceStart: 0,
      sourceEnd: 10,
      fadeInDuration: 2,
      fadeOutDuration: 4,
    };
    expect(getAudioTimelineClipFadeGain(clip, 2)).toBe(0);
    expect(getAudioTimelineClipFadeGain(clip, 3)).toBeCloseTo(0.5);
    expect(getAudioTimelineClipFadeGain(clip, 5)).toBe(1);
    expect(getAudioTimelineClipFadeGain(clip, 10)).toBeCloseTo(0.5);
    expect(getAudioTimelineClipFadeGain(clip, 12)).toBe(0);
    expect(getAudioTimelineClipFadeGain(clip, 1.9)).toBe(0);
  });

  it('clamps overlapping recording fades to half the clip duration', () => {
    const clip = {
      id: 'short-mic',
      timelineStart: 4,
      timelineEnd: 6,
      sourceStart: 0,
      sourceEnd: 2,
      fadeInDuration: 10,
      fadeOutDuration: 10,
    };
    expect(getAudioTimelineClipFadeGain(clip, 4.5)).toBeCloseTo(0.5);
    expect(getAudioTimelineClipFadeGain(clip, 5.5)).toBeCloseTo(0.5);
  });

});
