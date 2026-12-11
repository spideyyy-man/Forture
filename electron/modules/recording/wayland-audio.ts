import type { RecordingPauseSpan } from '../../../src/lib/recording/timing';

export interface ActiveAudioInterval {
  startSeconds: number;
  endSeconds: number;
}

export interface ActiveAudioWindow {
  intervals: ActiveAudioInterval[];
  leadingSilenceMs: number;
}

/**
 * Capture the default desktop-output monitor through FFmpeg's PulseAudio
 * input. PipeWire's pipewire-pulse compatibility server exposes the same
 * monitor sources on Wayland; the ScreenCast portal itself is video-only.
 *
 * FLAC keeps the temporary capture lossless while avoiding the large files
 * produced by uncompressed PCM. The final MP4 mux encodes AAC once.
 */
export function buildWaylandSystemAudioCaptureArgs(
  monitorSource: string,
  outPath: string,
): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'info',
    '-nostats',
    '-thread_queue_size',
    '512',
    '-f',
    'pulse',
    '-i',
    monitorSource,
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
    outPath,
  ];
}

/**
 * Convert wall-clock recording/pause spans into audio-file ranges that match
 * the active video timeline. The audio device starts before the video helper
 * when possible; a late audio start is represented as leading silence.
 */
export function buildActiveAudioWindow(options: {
  audioStartTime: number;
  videoStartTime: number;
  stopTime: number;
  pauseSpans: RecordingPauseSpan[];
}): ActiveAudioWindow {
  const { audioStartTime, videoStartTime, stopTime, pauseSpans } = options;
  if (
    ![audioStartTime, videoStartTime, stopTime].every(Number.isFinite) ||
    stopTime <= videoStartTime
  ) {
    return { intervals: [], leadingSilenceMs: 0 };
  }

  const leadingSilenceMs = Math.max(0, audioStartTime - videoStartTime);
  let cursor = videoStartTime;
  const intervals: ActiveAudioInterval[] = [];

  const pauses = [...pauseSpans].sort((a, b) => a.startTime - b.startTime);
  for (const pause of pauses) {
    const pauseStart = Math.min(stopTime, Math.max(cursor, pause.startTime));
    if (pauseStart > cursor) {
      const startSeconds = Math.max(0, (cursor - audioStartTime) / 1000);
      const endSeconds = Math.max(0, (pauseStart - audioStartTime) / 1000);
      if (endSeconds > startSeconds) {
        intervals.push({ startSeconds, endSeconds });
      }
    }

    const pauseEnd = Math.min(stopTime, Math.max(pauseStart, pause.endTime ?? stopTime));
    cursor = Math.max(cursor, pauseEnd);
    if (cursor >= stopTime) {
      break;
    }
  }

  if (cursor < stopTime) {
    const startSeconds = Math.max(0, (cursor - audioStartTime) / 1000);
    const endSeconds = Math.max(0, (stopTime - audioStartTime) / 1000);
    if (endSeconds > startSeconds) {
      intervals.push({ startSeconds, endSeconds });
    }
  }

  return { intervals, leadingSilenceMs };
}

/**
 * Trim paused wall-clock ranges out of a continuously captured audio file,
 * concatenate active ranges, and rebase timestamps to the video start.
 */
export function buildWaylandSystemAudioTrimArgs(
  inputPath: string,
  outPath: string,
  window: ActiveAudioWindow,
): string[] {
  const { intervals, leadingSilenceMs } = window;
  if (intervals.length === 0) {
    throw new Error('No active system-audio samples were captured.');
  }

  const seconds = (value: number) => Math.max(0, value).toFixed(6);
  const filters = intervals.map((interval, index) => {
    const label = intervals.length === 1 ? 'aout' : `a${index}`;
    return `[0:a]atrim=start=${seconds(interval.startSeconds)}:end=${seconds(interval.endSeconds)},asetpts=PTS-STARTPTS[${label}]`;
  });

  let outputLabel = intervals.length === 1 ? 'aout' : 'joined';
  if (intervals.length > 1) {
    const inputs = intervals.map((_, index) => `[a${index}]`).join('');
    filters.push(`${inputs}concat=n=${intervals.length}:v=0:a=1[joined]`);
  }
  if (leadingSilenceMs > 0) {
    filters.push(`[${outputLabel}]adelay=${Math.round(leadingSilenceMs)}:all=1[delayed]`);
    outputLabel = 'delayed';
  }

  return [
    '-hide_banner',
    '-y',
    '-i',
    inputPath,
    '-filter_complex',
    filters.join(';'),
    '-map',
    `[${outputLabel}]`,
    '-c:a',
    'flac',
    '-compression_level',
    '5',
    '-ar',
    '48000',
    '-ac',
    '2',
    outPath,
  ];
}
