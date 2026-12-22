import { describe, expect, it } from 'vitest';
import {
  resolveAudioDecodeCandidates,
  resolveTimelineAudioPath,
  getTimelineAudioSourceGain,
  resolveTimelineAudioSources,
} from './audioSource';

describe('resolveTimelineAudioPath', () => {
  it('prefers the explicit audio path when present', () => {
    expect(
      resolveTimelineAudioPath({
        filePath: '/tmp/video.mp4',
        audioPath: '/tmp/audio.wav',
        hasEmbeddedAudio: true,
      }),
    ).toBe('/tmp/audio.wav');
  });

  it('falls back to the recording file when it already contains audio', () => {
    expect(
      resolveTimelineAudioPath({
        filePath: '/tmp/video.mp4',
        audioPath: undefined,
        hasEmbeddedAudio: true,
      }),
    ).toBe('/tmp/video.mp4');
  });

  it('returns null for silent recordings without a separate audio track', () => {
    expect(
      resolveTimelineAudioPath({
        filePath: '/tmp/video.mp4',
        audioPath: undefined,
        hasEmbeddedAudio: false,
      }),
    ).toBeNull();
  });
});

describe('resolveTimelineAudioSources', () => {
  it('keeps system audio and microphone as separate sources', () => {
    expect(
      resolveTimelineAudioSources({
        filePath: '/tmp/video.mp4',
        systemAudioPath: '/tmp/system.flac',
        microphonePath: '/tmp/mic.webm',
        hasEmbeddedAudio: true,
      }),
    ).toEqual([
      { id: 'system', path: '/tmp/system.flac' },
      { id: 'microphone', path: '/tmp/mic.webm' },
    ]);
  });

  it('falls back to the embedded desktop track when microphone capture exists but extraction failed', () => {
    expect(
      resolveTimelineAudioSources({
        filePath: '/tmp/video.mp4',
        microphonePath: '/tmp/mic.webm',
        hasEmbeddedAudio: true,
      }),
    ).toEqual([
      { id: 'system', path: '/tmp/video.mp4' },
      { id: 'microphone', path: '/tmp/mic.webm' },
    ]);
  });

  it('uses the embedded track as the new system source when extraction failed without a mic', () => {
    expect(
      resolveTimelineAudioSources({
        filePath: '/tmp/video.mp4',
        hasEmbeddedAudio: true,
      }),
    ).toEqual([{ id: 'system', path: '/tmp/video.mp4' }]);
  });

  it('keeps imported embedded audio on the legacy lane', () => {
    expect(
      resolveTimelineAudioSources({
        filePath: '/tmp/import.mp4',
        hasEmbeddedAudio: true,
        isImported: true,
      }),
    ).toEqual([{ id: 'legacy', path: '/tmp/import.mp4' }]);
  });

  it('uses the legacy mixed audio path for older recordings', () => {
    expect(
      resolveTimelineAudioSources({
        filePath: '/tmp/video.mp4',
        audioPath: '/tmp/mixed.mp4',
        hasEmbeddedAudio: true,
      }),
    ).toEqual([{ id: 'legacy', path: '/tmp/mixed.mp4' }]);
  });
});

describe('resolveAudioDecodeCandidates', () => {
  it('deduplicates the recording file when it is both the timeline and fallback source', () => {
    expect(
      resolveAudioDecodeCandidates({
        filePath: '/tmp/video.mp4',
        audioPath: undefined,
        hasEmbeddedAudio: true,
      }),
    ).toEqual(['/tmp/video.mp4']);
  });

  it('keeps the explicit audio path first and the recording file as fallback', () => {
    expect(
      resolveAudioDecodeCandidates({
        filePath: '/tmp/video.mp4',
        audioPath: '/tmp/audio.wav',
        hasEmbeddedAudio: true,
      }),
    ).toEqual(['/tmp/audio.wav', '/tmp/video.mp4']);
  });
});

describe('getTimelineAudioSourceGain', () => {
  it('defaults missing source levels to 100 percent', () => {
    expect(getTimelineAudioSourceGain('system', {}, 2)).toBe(0.5);
    expect(getTimelineAudioSourceGain('microphone', {}, 2)).toBe(0.5);
  });

  it('applies each independent source level and normalizes by source count', () => {
    expect(
      getTimelineAudioSourceGain('system', { systemAudioVolume: 80, microphoneVolume: 25 }, 2),
    ).toBe(0.4);
    expect(
      getTimelineAudioSourceGain('microphone', { systemAudioVolume: 80, microphoneVolume: 25 }, 2),
    ).toBe(0.125);
  });

  it('clamps invalid levels and keeps legacy tracks at unity before normalization', () => {
    expect(getTimelineAudioSourceGain('system', { systemAudioVolume: 150 }, 1)).toBe(1);
    expect(getTimelineAudioSourceGain('microphone', { microphoneVolume: -20 }, 1)).toBe(0);
    expect(getTimelineAudioSourceGain('legacy', {}, 1)).toBe(1);
  });

  it('falls back safely for non-finite persisted volume and source counts', () => {
    expect(getTimelineAudioSourceGain('system', { systemAudioVolume: Number.NaN }, 2)).toBe(0.5);
    expect(getTimelineAudioSourceGain('microphone', { microphoneVolume: Number.POSITIVE_INFINITY }, 2)).toBe(0.5);
    expect(getTimelineAudioSourceGain('system', {}, Number.NaN)).toBe(1);
    expect(getTimelineAudioSourceGain('system', {}, Number.POSITIVE_INFINITY)).toBe(1);
  });
});
