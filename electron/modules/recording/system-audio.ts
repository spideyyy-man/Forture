import type { CaptureBackend, SystemAudioSupport } from '../../../src/types/index';

/**
 * Whether the selected capture path can record desktop audio:
 * - macOS 13+: ScreenCaptureKit captures system audio.
 * - macOS 12 and earlier: the AVFoundation fallback captures video only.
 * - Windows: the native helper records the default output through WASAPI loopback.
 * - Linux X11: FFmpeg captures the default PulseAudio/PipeWire sink monitor.
 * - Linux Wayland: the portal supplies video; FFmpeg captures the default
 *   PulseAudio/PipeWire sink monitor separately and aligns it to the video.
 *
 * The standard ScreenCast portal currently exposes video streams only. The
 * Wayland audio path therefore uses the session's PulseAudio compatibility
 * service (normally pipewire-pulse), not a portal-provided audio stream.
 */
export function getSystemAudioSupport(options: {
  platform: NodeJS.Platform;
  captureBackend: CaptureBackend;
  linuxSystemAudioAvailable?: boolean;
}): SystemAudioSupport {
  const { platform, captureBackend, linuxSystemAudioAvailable = false } = options;

  if (captureBackend === 'unsupported') {
    return { supported: false, reason: 'platform-not-supported' };
  }
  if (platform === 'darwin') {
    return captureBackend === 'native'
      ? { supported: true }
      : { supported: false, reason: 'macos-too-old' };
  }
  if (platform === 'win32') {
    return captureBackend === 'native'
      ? { supported: true }
      : { supported: false, reason: 'platform-not-supported' };
  }
  if (platform === 'linux') {
    const hasLinuxAudioPath =
      captureBackend === 'ffmpeg-x11' || captureBackend === 'wayland-portal';
    return hasLinuxAudioPath && linuxSystemAudioAvailable
      ? { supported: true }
      : { supported: false, reason: 'linux-not-supported' };
  }
  return { supported: false, reason: 'platform-not-supported' };
}
