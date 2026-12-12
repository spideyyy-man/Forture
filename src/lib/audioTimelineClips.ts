import type { AudioTimelineClip, MediaSegment } from '../types/timeline';

export type AudioSourceId = 'systemAudio' | 'microphone';

export function createAudioTimelineClips(
  segments: MediaSegment[],
  source: AudioSourceId,
): AudioTimelineClip[] {
  return segments
    .filter((segment) => segment.audioEnabled !== false)
    .map((segment) => {
      const speed = segment.speed ?? 1;
      return {
        id: `${source}-${segment.id}`,
        timelineStart: segment.timelineStart,
        timelineEnd: segment.timelineEnd,
        sourceStart: segment.sourceStart,
        sourceEnd: segment.sourceStart + (segment.timelineEnd - segment.timelineStart) * speed,
      };
    })
    .filter((clip) => clip.timelineEnd > clip.timelineStart && clip.sourceEnd > clip.sourceStart)
    .sort((a, b) => a.timelineStart - b.timelineStart);
}

export function moveAudioTimelineClip(
  clips: AudioTimelineClip[],
  id: string,
  timelineStart: number,
): AudioTimelineClip[] {
  const clip = clips.find((item) => item.id === id);
  if (!clip) {
    return clips;
  }
  const start = Math.max(0, timelineStart);
  const delta = start - clip.timelineStart;
  return clips
    .map((item) =>
      item.id === id
        ? { ...item, timelineStart: start, timelineEnd: Math.max(start, item.timelineEnd + delta) }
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
  return clips
    .map((clip) => {
      if (clip.id !== id) {
        return clip;
      }
      const duration = clip.timelineEnd - clip.timelineStart;
      if (duration <= 0) {
        return clip;
      }
      const rate = (clip.sourceEnd - clip.sourceStart) / duration;
      if (edge === 'start') {
        const start = Math.max(0, Math.min(timelineTime, clip.timelineEnd - 0.01));
        return {
          ...clip,
          timelineStart: start,
          sourceStart: clip.sourceStart + (start - clip.timelineStart) * rate,
        };
      }
      const end = Math.max(clip.timelineStart + 0.01, timelineTime);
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
