import { describe, expect, it } from 'vitest';
import {
  buildActiveAudioWindow,
  buildWaylandSystemAudioCaptureArgs,
  buildWaylandSystemAudioTrimArgs,
} from './wayland-audio';

describe('Wayland system audio helpers', () => {
  it('captures the default monitor as 48 kHz stereo FLAC through PulseAudio', () => {
    expect(
      buildWaylandSystemAudioCaptureArgs('alsa_output.default.monitor', '/tmp/system.flac'),
    ).toEqual([
      '-hide_banner',
      '-loglevel',
      'info',
      '-nostats',
      '-thread_queue_size',
      '512',
      '-f',
      'pulse',
      '-i',
      'alsa_output.default.monitor',
      '-vn',
      '-c:a',
      'flac',
      '-compression_level',
      '5',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-y',
      '/tmp/system.flac',
    ]);
  });

  it('removes paused spans and accounts for audio starting before video', () => {
    const window = buildActiveAudioWindow({
      audioStartTime: 1000,
      videoStartTime: 1200,
      stopTime: 6200,
      pauseSpans: [
        { startTime: 2200, endTime: 3200 },
        { startTime: 4200, endTime: 4700 },
      ],
    });

    expect(window).toEqual({
      leadingSilenceMs: 0,
      intervals: [
        { startSeconds: 0.2, endSeconds: 1.2 },
        { startSeconds: 2.2, endSeconds: 3.2 },
        { startSeconds: 3.7, endSeconds: 5.2 },
      ],
    });
  });

  it('adds leading silence when the audio input starts after video', () => {
    expect(
      buildActiveAudioWindow({
        audioStartTime: 1250,
        videoStartTime: 1000,
        stopTime: 5000,
        pauseSpans: [],
      }),
    ).toEqual({
      leadingSilenceMs: 250,
      intervals: [{ startSeconds: 0, endSeconds: 3.75 }],
    });
  });

  it('closes a pause that is still active when recording stops', () => {
    expect(
      buildActiveAudioWindow({
        audioStartTime: 0,
        videoStartTime: 1000,
        stopTime: 5000,
        pauseSpans: [{ startTime: 2500, endTime: null }],
      }),
    ).toEqual({
      leadingSilenceMs: 0,
      intervals: [{ startSeconds: 1, endSeconds: 2.5 }],
    });
  });

  it('returns no intervals for a recording with no active video time', () => {
    expect(
      buildActiveAudioWindow({
        audioStartTime: 0,
        videoStartTime: 1000,
        stopTime: 1000,
        pauseSpans: [],
      }),
    ).toEqual({ intervals: [], leadingSilenceMs: 0 });
  });

  it('trims and joins active intervals, then applies any startup offset', () => {
    const args = buildWaylandSystemAudioTrimArgs('/tmp/system.flac', '/tmp/trimmed.flac', {
      intervals: [
        { startSeconds: 0.2, endSeconds: 1.2 },
        { startSeconds: 2.2, endSeconds: 3.2 },
      ],
      leadingSilenceMs: 125,
    });

    const graph = args[args.indexOf('-filter_complex') + 1];
    expect(graph).toContain('atrim=start=0.200000:end=1.200000');
    expect(graph).toContain('atrim=start=2.200000:end=3.200000');
    expect(graph).toContain('concat=n=2:v=0:a=1');
    expect(graph).toContain('adelay=125:all=1');
    expect(args).toContain('[delayed]');
    expect(args).toContain('flac');
  });

  it('uses a simple trim filter for a single active interval', () => {
    const args = buildWaylandSystemAudioTrimArgs('/tmp/system.flac', '/tmp/trimmed.flac', {
      intervals: [{ startSeconds: 0.5, endSeconds: 2.5 }],
      leadingSilenceMs: 0,
    });

    expect(args[args.indexOf('-filter_complex') + 1]).toBe(
      '[0:a]atrim=start=0.500000:end=2.500000,asetpts=PTS-STARTPTS[aout]',
    );
  });

  it('rejects an empty active window instead of creating a corrupt audio file', () => {
    expect(() =>
      buildWaylandSystemAudioTrimArgs('/tmp/system.flac', '/tmp/trimmed.flac', {
        intervals: [],
        leadingSilenceMs: 0,
      }),
    ).toThrow(/No active system-audio samples/);
  });
});
