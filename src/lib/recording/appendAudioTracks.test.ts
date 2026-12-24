import { describe, expect, it, vi } from 'vitest';
import type { AudioTrackPart, RecordingResult } from '../../types';
import { appendAudioTracks } from './appendAudioTracks';
import { buildConcatAudioTrackArgs } from './audioMerge';

const session = (extra: Partial<RecordingResult>): RecordingResult => ({
  filePath: '/v.mp4',
  mouseData: [],
  duration: 4,
  startTime: 0,
  recordingArea: { x: 0, y: 0, width: 10, height: 10 },
  ...extra,
});

describe('appendAudioTracks', () => {
  it('joins each track, pads the missing one and extends edited clips', async () => {
    const concat = vi.fn(async (parts: AudioTrackPart[]) => `/joined-${parts[0].path ?? 'x'}`);
    const first = session({
      microphonePath: '/mic1.webm',
      microphoneStartOffsetSeconds: 0.5,
      microphoneVolume: 40,
      audioTimelineClips: { microphone: [] },
    });
    const second = session({ filePath: '/b.mp4', duration: 3, systemAudioPath: '/sys2.flac' });

    const patch = await appendAudioTracks(
      first,
      second,
      10,
      { id: 's', timelineStart: 10, timelineEnd: 13, sourceStart: 10, sourceEnd: 13 },
      concat,
    );

    expect(
      concat.mock.calls.map(([parts]) => parts.map((p) => [p.path, p.durationSeconds])),
    ).toEqual([
      [
        [undefined, 10],
        ['/sys2.flac', 3],
      ],
      [
        ['/mic1.webm', 9.5],
        [undefined, 3],
      ],
    ]);
    expect(patch.microphoneStartOffsetSeconds).toBe(0.5);
    expect(patch.audioTimelineClips?.microphone?.[0]).toMatchObject({
      timelineStart: 10,
      sourceStart: 9.5,
    });
  });

  it('leaves embedded-only audio to the video join', async () => {
    const concat = vi.fn();
    const embedded = session({ hasEmbeddedAudio: true });
    const segment = { id: 's', timelineStart: 4, timelineEnd: 8, sourceStart: 4, sourceEnd: 8 };
    expect(await appendAudioTracks(embedded, embedded, 4, segment, concat)).toEqual({});
    expect(concat).not.toHaveBeenCalled();
  });

  it('builds silence for a missing part and delays a late mic', () => {
    const args = buildConcatAudioTrackArgs(
      [{ durationSeconds: 2 }, { path: '/mic.webm', durationSeconds: 3, delaySeconds: 0.25 }],
      '/out.webm',
    );
    const graph = args[args.indexOf('-filter_complex') + 1];
    expect(graph).toContain('anullsrc=r=48000:cl=stereo,atrim=duration=2.000');
    expect(graph).toContain('[0:a:0]');
    expect(graph).toContain('adelay=250:all=1');
    expect(args).toContain('libopus');
  });
});
