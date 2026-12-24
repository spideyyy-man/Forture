import { cutMediaSegments, findPauseRanges, sourceRangesToTimeline } from './segments';
import { describe, expect, it } from 'vitest';
import type { MediaSegment } from 'src/types/timeline';
import {
  findSegmentIdAtPlayhead,
  rippleTimeline,
  sortMediaSegments,
  splitMediaSegmentsAtTime,
  trimSegmentAtTime,
} from './segments';
import { getMusicSourceTime } from './segments';
import type { RippleState } from './segments';

const seg = (id: string, timelineStart: number, timelineEnd: number): MediaSegment => ({
  id,
  timelineStart,
  timelineEnd,
  sourceStart: timelineStart,
  sourceEnd: timelineEnd,
});

describe('findSegmentIdAtPlayhead', () => {
  it('finds the segment under the playhead, end excluded', () => {
    const segments = [seg('a', 0, 10), seg('b', 10, 20)];
    expect(findSegmentIdAtPlayhead(segments, 5)).toBe('a');
    expect(findSegmentIdAtPlayhead(segments, 10)).toBe('b');
    expect(findSegmentIdAtPlayhead(segments, 20)).toBeNull();
  });

  it('picks the earliest-starting segment where unsorted segments overlap', () => {
    // Moving A from [0,10] to [12,22] leaves [A, B] with B = [10,20]: at 15 both match.
    const segments = [seg('a', 12, 22), seg('b', 10, 20)];
    expect(findSegmentIdAtPlayhead(segments, 15)).toBe('b');
  });

  it('agrees with a lookup over the sorted segments, ties included', () => {
    const segments = [seg('c', 5, 30), seg('a', 12, 22), seg('b', 5, 20), seg('d', 25, 40)];
    for (const time of [0, 5, 12, 15, 21, 26, 35, 40]) {
      const sorted = sortMediaSegments(segments).find(
        (s) => time >= s.timelineStart && time < s.timelineEnd,
      );
      expect(findSegmentIdAtPlayhead(segments, time)).toBe(sorted?.id ?? null);
    }
  });

  it('finds nothing on an empty timeline', () => {
    expect(findSegmentIdAtPlayhead([], 3)).toBeNull();
  });
});

describe('trimSegmentAtTime', () => {
  const segments = [seg('a', 0, 10), seg('b', 10, 20)];

  it('cuts the start of the clip under the playhead and closes the gap', () => {
    const trim = trimSegmentAtTime(segments, 13, 'start');
    expect(trim?.range).toEqual({ start: 10, end: 13 });
    expect(trim?.segments[1]).toMatchObject({
      timelineStart: 10,
      timelineEnd: 17,
      sourceStart: 13,
      sourceEnd: 20,
    });
  });

  it('cuts the end and pulls later clips left', () => {
    const trim = trimSegmentAtTime(segments, 4, 'end');
    expect(trim?.segments.map((s) => [s.timelineStart, s.timelineEnd, s.sourceEnd])).toEqual([
      [0, 4, 4],
      [4, 14, 20],
    ]);
  });

  it('maps the cut through the clip speed', () => {
    const fast = [{ ...seg('a', 0, 10), sourceEnd: 20, speed: 2 }];
    expect(trimSegmentAtTime(fast, 3, 'start')?.segments[0].sourceStart).toBe(6);
    expect(splitMediaSegmentsAtTime(fast, 3)[1].sourceStart).toBe(6);
  });

  it('does nothing on a clip edge', () => {
    expect(trimSegmentAtTime(segments, 10, 'start')).toBeNull();
  });
});

describe('rippleTimeline', () => {
  const music = {
    id: 'm',
    name: 'song',
    filePath: '/song.mp3',
    startTime: 5,
    duration: 100,
    timelineStart: 0,
    timelineEnd: 20,
    fitToVideo: false,
    volume: 1,
    fadeInDuration: 1,
    fadeOutDuration: 1,
  };
  const state = {
    mediaSegments: [seg('a', 0, 20)],
    cameraMediaSegments: [seg('cam', 0, 20)],
    zoomClips: [],
    textClips: [{ id: 't', start: 9, end: 12 }],
    cameraClips: [{ id: 'c', start: 0, end: 20 }],
    maskClips: [{ id: 'gone', start: 5, end: 7 }],
    motionClips: [],
    drawStrokes: [],
    musicClips: [music],
    recordingResult: {
      audioTimelineClips: {
        microphone: [
          { id: 'mic', timelineStart: 0, timelineEnd: 20, sourceStart: 1, sourceEnd: 21 },
        ],
      },
    },
  } as unknown as RippleState;
  const result = rippleTimeline(state, [{ start: 4, end: 10 }]);

  it('shifts, shortens or drops overlay clips', () => {
    expect(result.textClips[0]).toMatchObject({ start: 4, end: 6 });
    expect(result.cameraClips[0]).toMatchObject({ start: 0, end: 14 });
    expect(result.maskClips).toEqual([]);
  });

  it('cuts media-backed clips so the source stays in step', () => {
    expect(result.musicClips).toMatchObject([
      { timelineStart: 0, timelineEnd: 4, startTime: 5, fadeInDuration: 1, fadeOutDuration: 0 },
      { timelineStart: 4, timelineEnd: 14, startTime: 15, fadeInDuration: 0, fadeOutDuration: 1 },
    ]);
    expect(result.recordingResult?.audioTimelineClips?.microphone).toMatchObject([
      { timelineStart: 0, timelineEnd: 4, sourceStart: 1, sourceEnd: 5 },
      { timelineStart: 4, timelineEnd: 14, sourceStart: 11, sourceEnd: 21 },
    ]);
    expect(result.cameraMediaSegments).toMatchObject([
      { timelineStart: 0, timelineEnd: 4, sourceStart: 0, sourceEnd: 4 },
      { timelineStart: 4, timelineEnd: 14, sourceStart: 10, sourceEnd: 20 },
    ]);
  });
});

describe('getMusicSourceTime', () => {
  it('starts at startTime and loops back to it', () => {
    const clip = { startTime: 4, duration: 10 } as Parameters<typeof getMusicSourceTime>[0];
    expect(getMusicSourceTime(clip, 1)).toBe(5);
    expect(getMusicSourceTime(clip, 7)).toBe(5);
  });
});

describe('cutting from the transcript', () => {
  const clip = { id: 'a', timelineStart: 0, timelineEnd: 10, sourceStart: 0, sourceEnd: 10 };

  it('cuts a word out of the middle and closes the gap', () => {
    const ranges = sourceRangesToTimeline([clip], [{ start: 4, end: 5 }]);
    expect(cutMediaSegments([clip], ranges)).toMatchObject([
      { timelineStart: 0, timelineEnd: 4, sourceStart: 0, sourceEnd: 4 },
      { timelineStart: 4, timelineEnd: 9, sourceStart: 5, sourceEnd: 10 },
    ]);
  });

  it('finds the silence around speech', () => {
    const pauses = findPauseRanges(
      [
        { start: 2, end: 3 },
        { start: 3.2, end: 4 },
        { start: 7, end: 8 },
      ],
      10,
    );
    expect(pauses).toEqual([
      { start: 0, end: 1.8 },
      { start: 4.2, end: 6.8 },
      { start: 8.2, end: 10 },
    ]);
    expect(findPauseRanges([], 10)).toEqual([]);
  });
});
