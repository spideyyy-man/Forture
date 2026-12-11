import { describe, expect, it } from 'vitest';
import {
  resolveAudioDecodeCandidates,
  resolveTimelineAudioPath,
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
