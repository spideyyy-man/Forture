import type { AudioTimelineClip, MediaSegment } from '../types/timeline';

export type AudioSourceId = 'systemAudio' | 'microphone';

export function createAudioTimelineClips(
  segments: MediaSegment[],
  source: AudioSourceId,
  microphoneStartOffsetSeconds = 0,
): AudioTimelineClip[] {
  const sourceOffset =
    source === 'microphone' && Number.isFinite(microphoneStartOffsetSeconds)
      ? microphoneStartOffsetSeconds
      : 0;
  return segments
    .filter((segment) => segment.audioEnabled !== false)
    .map((segment) => {
      const speed = segment.speed ?? 1;
      // Map the video source clock onto the microphone file clock instead of
      // assuming both MediaRecorders began at the same instant.
      const timelineStart = Math.max(
        segment.timelineStart,
        segment.timelineStart + Math.max(0, sourceOffset - segment.sourceStart) / speed,
      );
      const sourceStart =
        segment.sourceStart + (timelineStart - segment.timelineStart) * speed - sourceOffset;
      return {
        id: source + '-' + segment.id,
        timelineStart,
        timelineEnd: segment.timelineEnd,
        sourceStart,
        sourceEnd: sourceStart + (segment.timelineEnd - timelineStart) * speed,
      };
    })
    .filter((clip) => clip.timelineEnd > clip.timelineStart && clip.sourceEnd > clip.sourceStart)
    .sort((a, b) => a.timelineStart - b.timelineStart);
}


/** Returns a finite, clamped per-clip linear gain (legacy clips default to unity). */
export function getAudioTimelineClipVolumeGain(clip: AudioTimelineClip): number {
  const volume = clip.volume ?? 100;
  return Number.isFinite(volume) ? Math.max(0, Math.min(100, volume)) / 100 : 1;
}
/** Returns the linear fade envelope for an independently edited recording clip. */
export interface AudioTimelineClipProcessingSettings {
  eq: { bass: number; mid: number; treble: number };
  compressor: { threshold: number; ratio: number; attack: number; release: number };
}

/** Normalize persisted clip processing settings to safe Web Audio parameter ranges. */
export function getAudioTimelineClipProcessingSettings(
  clip: AudioTimelineClip,
): AudioTimelineClipProcessingSettings {
  const eq = clip.processing?.eq;
  const compressor = clip.processing?.compressor;
  const clamp = (value: number | undefined, min: number, max: number, fallback: number) =>
    Number.isFinite(value) ? Math.max(min, Math.min(max, value as number)) : fallback;
  return {
    eq: {
      bass: clamp(eq?.bass, -12, 12, 0),
      mid: clamp(eq?.mid, -12, 12, 0),
      treble: clamp(eq?.treble, -12, 12, 0),
    },
    compressor: {
      threshold: clamp(compressor?.threshold, -60, 0, -24),
      ratio: clamp(compressor?.ratio, 1, 20, 1),
      attack: clamp(compressor?.attack, 0.001, 1, 0.003),
      release: clamp(compressor?.release, 0.01, 1, 0.25),
    },
  };
}

export function getAudioTimelineClipFadeGain(
  clip: AudioTimelineClip,
  timelineTime: number,
): number {
  const duration = Math.max(0, clip.timelineEnd - clip.timelineStart);
  if (
    duration <= 0 ||
    timelineTime < clip.timelineStart ||
    timelineTime > clip.timelineEnd
  ) {
    return 0;
  }
  const fadeIn = Math.min(Math.max(0, clip.fadeInDuration ?? 0), duration / 2);
  const fadeOut = Math.min(Math.max(0, clip.fadeOutDuration ?? 0), duration / 2);
  const fadeInGain = fadeIn > 0 ? Math.min(1, (timelineTime - clip.timelineStart) / fadeIn) : 1;
  const fadeOutGain = fadeOut > 0 ? Math.min(1, (clip.timelineEnd - timelineTime) / fadeOut) : 1;
  return Math.max(0, Math.min(1, fadeInGain, fadeOutGain));
}

export function moveAudioTimelineClip(
  clips: AudioTimelineClip[],
  id: string,
  timelineStart: number,
): AudioTimelineClip[] {
  const sorted = [...clips].sort((a, b) => a.timelineStart - b.timelineStart);
  const index = sorted.findIndex((item) => item.id === id);
  if (index < 0) {
    return clips;
  }
  const clip = sorted[index];
  const duration = clip.timelineEnd - clip.timelineStart;
  const previous = sorted[index - 1];
  const next = sorted[index + 1];
  const minStart = previous?.timelineEnd ?? 0;
  const maxStart = next ? next.timelineStart - duration : Number.POSITIVE_INFINITY;
  if (maxStart < minStart) {
    return clips;
  }
  const start = Math.max(minStart, Math.min(timelineStart, maxStart));
  const delta = start - clip.timelineStart;
  return sorted
    .map((item) =>
      item.id === id
        ? { ...item, timelineStart: start, timelineEnd: item.timelineEnd + delta }
        : item,
    )
    .sort((a, b) => a.timelineStart - b.timelineStart);
}

export function trimAudioTimelineClip(
  clips: AudioTimelineClip[],
  id: string,
  edge: 'start' | 'end',
  timelineTime: number,
): AudioTimelineClip[] {
  const sorted = [...clips].sort((a, b) => a.timelineStart - b.timelineStart);
  const index = sorted.findIndex((clip) => clip.id === id);
  if (index < 0) {
    return clips;
  }
  const clip = sorted[index];
  const duration = clip.timelineEnd - clip.timelineStart;
  if (duration <= 0) {
    return clips;
  }
  const rate = (clip.sourceEnd - clip.sourceStart) / duration;
  const previous = sorted[index - 1];
  const next = sorted[index + 1];
  return sorted
    .map((item) => {
      if (item.id !== id) {
        return item;
      }
      if (edge === 'start') {
        const minStart = previous?.timelineEnd ?? 0;
        const maxStart = clip.timelineEnd - 0.01;
        if (maxStart < minStart) {
          return clip;
        }
        const start = Math.max(minStart, Math.min(timelineTime, maxStart));
        return {
          ...clip,
          timelineStart: start,
          sourceStart: clip.sourceStart + (start - clip.timelineStart) * rate,
        };
      }
      const minEnd = clip.timelineStart + 0.01;
      const maxEnd = next?.timelineStart ?? Number.POSITIVE_INFINITY;
      if (maxEnd < minEnd) {
        return clip;
      }
      const end = Math.min(maxEnd, Math.max(minEnd, timelineTime));
      return {
        ...clip,
        timelineEnd: end,
        sourceEnd: clip.sourceStart + (end - clip.timelineStart) * rate,
      };
    })
    .sort((a, b) => a.timelineStart - b.timelineStart);
}

export function splitAudioTimelineClipsAtTime(
  clips: AudioTimelineClip[],
  time: number,
): AudioTimelineClip[] {
  const result: AudioTimelineClip[] = [];
  for (const clip of clips) {
    if (time <= clip.timelineStart || time >= clip.timelineEnd) {
      result.push(clip);
      continue;
    }
    const ratio = (time - clip.timelineStart) / (clip.timelineEnd - clip.timelineStart);
    const sourceSplit = clip.sourceStart + (clip.sourceEnd - clip.sourceStart) * ratio;
    result.push(
      { ...clip, timelineEnd: time, sourceEnd: sourceSplit },
      {
        ...clip,
        id: `${clip.id}-split-${Math.round(time * 1000)}`,
        timelineStart: time,
        sourceStart: sourceSplit,
      },
    );
  }
  return result.sort((a, b) => a.timelineStart - b.timelineStart);
}

export function findAudioTimelineClipAtTime(
  clips: AudioTimelineClip[],
  time: number,
): AudioTimelineClip | undefined {
  return clips.find((clip) => time >= clip.timelineStart && time < clip.timelineEnd);
}

export interface AudioTimelineClipPlayback {
  sourceTime: number;
  playbackRate: number;
}

/** Resolves the source position and playback rate shared by preview and export. */
export function getAudioTimelineClipPlayback(
  clip: AudioTimelineClip,
  timelineTime: number,
): AudioTimelineClipPlayback | undefined {
  const timelineDuration = clip.timelineEnd - clip.timelineStart;
  const sourceDuration = clip.sourceEnd - clip.sourceStart;
  if (
    timelineDuration <= 0 ||
    sourceDuration <= 0 ||
    timelineTime < clip.timelineStart ||
    timelineTime >= clip.timelineEnd
  ) {
    return undefined;
  }

  const playbackRate = sourceDuration / timelineDuration;
  return {
    sourceTime: clip.sourceStart + (timelineTime - clip.timelineStart) * playbackRate,
    playbackRate,
  };
}
