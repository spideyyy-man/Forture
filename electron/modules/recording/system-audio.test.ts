import { describe, expect, it } from 'vitest';
import { getSystemAudioSupport } from './system-audio';

describe('getSystemAudioSupport', () => {
  it('is supported on macOS 13+ (ScreenCaptureKit records system audio)', () => {
    expect(getSystemAudioSupport({ platform: 'darwin', captureBackend: 'native' })).toEqual({
      supported: true,
    });
  });

  it('is unsupported on macOS 12 and earlier (the AVFoundation fallback has no audio input)', () => {
    expect(getSystemAudioSupport({ platform: 'darwin', captureBackend: 'ffmpeg-x11' })).toEqual({
      supported: false,
      reason: 'macos-too-old',
    });
  });

  it('is supported on Windows (the native helper records WASAPI loopback)', () => {
    expect(getSystemAudioSupport({ platform: 'win32', captureBackend: 'native' })).toEqual({
      supported: true,
    });
  });

  it('supports Linux X11 when a PulseAudio/PipeWire monitor source is available', () => {
    expect(
      getSystemAudioSupport({
        platform: 'linux',
        captureBackend: 'ffmpeg-x11',
        linuxSystemAudioAvailable: true,
      }),
    ).toEqual({ supported: true });
  });

  it('supports Linux Wayland when a PulseAudio/PipeWire monitor source is available', () => {
    expect(
      getSystemAudioSupport({
        platform: 'linux',
        captureBackend: 'wayland-portal',
        linuxSystemAudioAvailable: true,
      }),
    ).toEqual({ supported: true });
  });

  it('keeps Linux video-only when the default monitor source is unavailable', () => {
    for (const captureBackend of ['ffmpeg-x11', 'wayland-portal'] as const) {
      expect(
        getSystemAudioSupport({
          platform: 'linux',
          captureBackend,
          linuxSystemAudioAvailable: false,
        }),
      ).toEqual({ supported: false, reason: 'linux-not-supported' });
    }
  });

  it('is unsupported when screen capture itself is unavailable', () => {
    expect(getSystemAudioSupport({ platform: 'linux', captureBackend: 'unsupported' })).toEqual({
      supported: false,
      reason: 'platform-not-supported',
    });
    expect(getSystemAudioSupport({ platform: 'freebsd', captureBackend: 'ffmpeg-x11' })).toEqual({
      supported: false,
      reason: 'platform-not-supported',
    });
  });
});
