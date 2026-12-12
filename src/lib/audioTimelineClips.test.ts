import { describe, expect, it } from 'vitest';
import {
  createAudioTimelineClips,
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
});
