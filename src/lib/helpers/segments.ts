import type { TimelineAction } from '@xzdarcy/timeline-engine';
import type {
  DrawStroke,
  CameraClip,
  MaskClip,
  ZoomClip,
  MediaSegment,
  ClipTransition,
} from '../../types/timeline';
import { NO_CLIP_TRANSITION } from '../../types/timeline';
import { getMotionGroup, layoutMotionClips, rippleMotionClips } from '../animation/motionClips';
import type { MotionClip } from '../animation/motionClips';
import type { RecordingResult, TextClip } from '../../types';
import type { MusicClip } from '../timeline';

export const MIN_MEDIA_SEGMENT_DURATION = 0.1;
export const MIN_ZOOM_CLIP_DURATION = 0.05;
export type MediaTrack = 'video' | 'audio';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function createInitialMediaSegments(duration: number): MediaSegment[] {
  if (duration <= 0) {
    return [];
  }

  return [
    {
      id: 'video-segment-0',
      timelineStart: 0,
      timelineEnd: duration,
      sourceStart: 0,
      sourceEnd: duration,
      videoEnabled: true,
      audioEnabled: true,
    },
  ];
}

export function isMediaTrackEnabled(segment: MediaSegment, track: MediaTrack): boolean {
  if (track === 'video') {
    return segment.videoEnabled !== false;
  }

  return segment.audioEnabled !== false;
}

export function setMediaTrackEnabled(
  segment: MediaSegment,
  track: MediaTrack,
  enabled: boolean,
): MediaSegment {
  if (track === 'video') {
    return { ...segment, videoEnabled: enabled };
  }

  return { ...segment, audioEnabled: enabled };
}

export function getEffectiveTransition(segment: MediaSegment): ClipTransition {
  const t = segment.transitionIn ?? NO_CLIP_TRANSITION;
  if ((t.type as string) === 'fade-black') {
    return { ...t, type: 'fade' };
  }
  return t;
}

export function getEffectiveTransitionOut(segment: MediaSegment): ClipTransition {
  const t = segment.transitionOut ?? { type: 'none', duration: 0.35 };
  if ((t.type as string) === 'fade-black') {
    return { ...t, type: 'fade' };
  }
  return t;
}

/**
 * Returns the initial playback time for a session, offset past any intro on
 * the first clip so the preview doesn't open on a faded-out or tilted frame.
 */
export function getInitialPlaybackTime(
  segments: MediaSegment[],
  motionClips: readonly MotionClip[] = [],
): number {
  const first = sortMediaSegments(segments)[0];
  if (!first) {
    return 0;
  }
  const intro = layoutMotionClips(motionClips, segments).find(
    (c) => getMotionGroup(c) === 'start' && Math.abs(c.start - first.timelineStart) < 0.001,
  );
  return intro ? intro.end + 0.1 : first.timelineStart;
}

export function sortMediaSegments(segments: MediaSegment[]): MediaSegment[] {
  return [...segments].sort((a, b) => a.timelineStart - b.timelineStart);
}

/**
 * The id of the segment under the playhead, [timelineStart, timelineEnd): the
 * first match in timeline order, as a lookup over sortMediaSegments() finds it.
 * Segments can be stored out of order (moveMediaSegment) and overlap; the earliest
 * start wins, ties keep array order. Neither sorts nor allocates: it runs in a store
 * selector on every playback frame.
 */
export function findSegmentIdAtPlayhead(
  segments: readonly MediaSegment[],
  time: number,
): string | null {
  let found: MediaSegment | null = null;
  for (const seg of segments) {
    if (
      time >= seg.timelineStart &&
      time < seg.timelineEnd &&
      (found === null || seg.timelineStart < found.timelineStart)
    ) {
      found = seg;
    }
  }
  return found?.id ?? null;
}

export function findSegmentAtTime(segments: MediaSegment[], time: number): MediaSegment | null {
  if (segments.length === 0) {
    return null;
  }

  const ordered = sortMediaSegments(segments);
  for (let i = 0; i < ordered.length; i += 1) {
    const seg = ordered[i];
    const isLast = i === ordered.length - 1;
    if (
      time >= seg.timelineStart &&
      (time < seg.timelineEnd || (isLast && time <= seg.timelineEnd))
    ) {
      return seg;
    }
  }
  return null;
}

export function findSegmentAtSourceTime(
  segments: MediaSegment[],
  sourceTime: number,
): MediaSegment | null {
  for (const seg of segments) {
    if (seg.videoEnabled === false) {
      continue;
    }
    if (sourceTime >= seg.sourceStart && sourceTime <= seg.sourceEnd + 0.0001) {
      return seg;
    }
  }
  return null;
}

export function mapTimelineTimeToSource(
  segments: MediaSegment[],
  timelineTime: number,
): number | null {
  const seg = findSegmentAtTime(segments, timelineTime);
  if (!seg) {
    return null;
  }
  return seg.sourceStart + (timelineTime - seg.timelineStart) * (seg.speed ?? 1);
}

export function mapSourceTimeToTimelineTime(
  segments: MediaSegment[],
  sourceTime: number,
): number | null {
  const ordered = sortMediaSegments(segments);
  for (const seg of ordered) {
    if (seg.videoEnabled === false) {
      continue;
    }
    const atEnd = Math.abs(sourceTime - seg.sourceEnd) <= 0.0001;
    if (sourceTime < seg.sourceStart || (sourceTime > seg.sourceEnd && !atEnd)) {
      continue;
    }
    return seg.timelineStart + (sourceTime - seg.sourceStart) / (seg.speed ?? 1);
  }
  return null;
}

export function splitMediaSegmentsAtTime(
  segments: MediaSegment[],
  time: number,
  minDuration = MIN_MEDIA_SEGMENT_DURATION,
): MediaSegment[] {
  const ordered = sortMediaSegments(segments);
  let splitIdx = -1;

  for (let i = 0; i < ordered.length; i += 1) {
    const seg = ordered[i];
    if (time > seg.timelineStart + minDuration && time < seg.timelineEnd - minDuration) {
      splitIdx = i;
      break;
    }
  }

  if (splitIdx === -1) {
    return ordered;
  }

  const seg = ordered[splitIdx];
  const sourceSplit = seg.sourceStart + (time - seg.timelineStart) * (seg.speed ?? 1);
  const splitKey = Math.round(time * 1000);

  const left: MediaSegment = {
    id: `${seg.id}-a-${splitKey}`,
    timelineStart: seg.timelineStart,
    timelineEnd: time,
    sourceStart: seg.sourceStart,
    sourceEnd: sourceSplit,
    videoEnabled: seg.videoEnabled,
    audioEnabled: seg.audioEnabled,
    transitionIn: seg.transitionIn,
    transitionOut: { type: 'fade', duration: 0.35 },
    speed: seg.speed,
  };

  const right: MediaSegment = {
    id: `${seg.id}-b-${splitKey}`,
    timelineStart: time,
    timelineEnd: seg.timelineEnd,
    sourceStart: sourceSplit,
    sourceEnd: seg.sourceEnd,
    videoEnabled: seg.videoEnabled,
    audioEnabled: seg.audioEnabled,
    transitionIn: { type: 'fade', duration: 0.35 },
    transitionOut: seg.transitionOut,
    speed: seg.speed,
  };

  return [...ordered.slice(0, splitIdx), left, right, ...ordered.slice(splitIdx + 1)];
}

export function splitZoomClipsAtTime(
  clips: ZoomClip[],
  time: number,
  minDuration = MIN_ZOOM_CLIP_DURATION,
): ZoomClip[] {
  const splitKey = Math.round(time * 1000);
  const result: ZoomClip[] = [];

  for (const clip of clips) {
    const overlaps = time > clip.start + minDuration && time < clip.end - minDuration;
    if (!overlaps) {
      result.push(clip);
      continue;
    }

    result.push({
      ...clip,
      id: `${clip.id}-a-${splitKey}`,
      end: time,
    });
    result.push({
      ...clip,
      id: `${clip.id}-b-${splitKey}`,
      start: time,
    });
  }

  return result;
}

export function splitTextClipsAtTime(
  clips: TextClip[],
  time: number,
  minDuration = MIN_ZOOM_CLIP_DURATION,
): TextClip[] {
  const splitKey = Math.round(time * 1000);
  const result: TextClip[] = [];

  for (const clip of clips) {
    const overlaps = time > clip.start + minDuration && time < clip.end - minDuration;
    if (!overlaps) {
      result.push(clip);
      continue;
    }

    result.push({
      ...clip,
      id: `${clip.id}-a-${splitKey}`,
      end: time,
    });
    result.push({
      ...clip,
      id: `${clip.id}-b-${splitKey}`,
      start: time,
    });
  }

  return result;
}

export function splitMusicClipsAtTime(
  clips: MusicClip[],
  time: number,
  minDuration = MIN_ZOOM_CLIP_DURATION,
): MusicClip[] {
  const splitKey = Math.round(time * 1000);
  const result: MusicClip[] = [];

  for (const clip of clips) {
    const overlaps =
      time > clip.timelineStart + minDuration && time < clip.timelineEnd - minDuration;
    if (!overlaps) {
      result.push(clip);
      continue;
    }

    const startTimeB = getMusicSourceTime(clip, time - clip.timelineStart);

    result.push({
      ...clip,
      id: `${clip.id}-a-${splitKey}`,
      timelineEnd: time,
      // Only the last piece may still run to the end of the video, or both would play at once.
      fitToVideo: false,
    });
    result.push({
      ...clip,
      id: `${clip.id}-b-${splitKey}`,
      timelineStart: time,
      startTime: startTimeB,
    });
  }

  return result;
}

export function trimMediaSegmentEdge(
  segments: MediaSegment[],
  segmentId: string,
  edge: 'start' | 'end',
  nextTimelineValue: number,
  sourceDuration: number,
  minDuration = MIN_MEDIA_SEGMENT_DURATION,
): MediaSegment[] {
  const ordered = sortMediaSegments(segments);
  const idx = ordered.findIndex((s) => s.id === segmentId);
  if (idx === -1) {
    return ordered;
  }

  const seg = ordered[idx];
  const prevEnd = idx > 0 ? ordered[idx - 1].timelineEnd : Number.NEGATIVE_INFINITY;
  const nextStart =
    idx < ordered.length - 1 ? ordered[idx + 1].timelineStart : Number.POSITIVE_INFINITY;

  let updated = seg;
  const speed = seg.speed ?? 1;

  if (edge === 'start') {
    const minFromSource = seg.timelineStart - seg.sourceStart / speed;
    const minStart = Math.max(prevEnd, minFromSource);
    const maxStart = seg.timelineEnd - minDuration;
    const timelineStart = clamp(nextTimelineValue, minStart, maxStart);
    const delta = timelineStart - seg.timelineStart;

    updated = {
      ...seg,
      timelineStart,
      sourceStart: seg.sourceStart + delta * speed,
    };
  } else {
    const maxFromSource = seg.timelineEnd + (sourceDuration - seg.sourceEnd) / speed;
    const minEnd = seg.timelineStart + minDuration;
    const maxEnd = Math.min(nextStart, maxFromSource);
    const timelineEnd = clamp(nextTimelineValue, minEnd, maxEnd);
    const delta = timelineEnd - seg.timelineEnd;

    updated = {
      ...seg,
      timelineEnd,
      sourceEnd: seg.sourceEnd + delta * speed,
    };
  }

  return [...ordered.slice(0, idx), updated, ...ordered.slice(idx + 1)];
}

export function moveMediaSegment(
  segments: MediaSegment[],
  segmentId: string,
  nextStart: number,
): MediaSegment[] {
  const ordered = sortMediaSegments(segments);
  const idx = ordered.findIndex((s) => s.id === segmentId);
  if (idx === -1) {
    return ordered;
  }

  const seg = ordered[idx];
  const segDuration = seg.timelineEnd - seg.timelineStart;
  const timelineStart = Math.max(0, nextStart);

  if (Math.abs(timelineStart - seg.timelineStart) < Number.EPSILON) {
    return ordered;
  }

  const updated: MediaSegment = {
    ...seg,
    timelineStart,
    timelineEnd: timelineStart + segDuration,
  };

  return [...ordered.slice(0, idx), updated, ...ordered.slice(idx + 1)];
}

type TimeRange = { start: number; end: number };

/** Where a time lands once the deleted ranges have closed up. */
function closeGaps(time: number, ranges: readonly TimeRange[]): number {
  return time - ranges.reduce((acc, r) => acc + Math.max(0, Math.min(time, r.end) - r.start), 0);
}

function rippleZoomClips(zoomClips: ZoomClip[], deletedRanges: TimeRange[]): ZoomClip[] {
  const getShiftForTime = (time: number): number => time - closeGaps(time, deletedRanges);

  // Trim clips against each deleted range instead of removing them entirely.
  // A clip spanning the boundary of a deleted segment survives as a shorter
  // clip (preserving the easeOut/easeIn at the segment edges).
  const result: ZoomClip[] = [];
  for (const c of zoomClips) {
    let parts: ZoomClip[] = [c];
    for (const r of deletedRanges) {
      const trimmed: ZoomClip[] = [];
      for (const part of parts) {
        if (part.end <= r.start || part.start >= r.end) {
          trimmed.push(part);
        } else {
          if (part.start < r.start) {
            trimmed.push({ ...part, end: r.start });
          }
          if (part.end > r.end) {
            trimmed.push({ ...part, start: r.end });
          }
        }
      }
      parts = trimmed;
    }
    const needsNewId = parts.length !== 1 || parts[0].start !== c.start || parts[0].end !== c.end;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part.end - part.start < MIN_ZOOM_CLIP_DURATION) {
        continue;
      }
      const shift = getShiftForTime(part.start);
      const shifted: ZoomClip =
        shift > 0 ? { ...part, start: part.start - shift, end: part.end - shift } : part;
      result.push({ ...shifted, id: needsNewId ? `${c.id}-t${i}` : c.id });
    }
  }

  return result;
}

/**
 * Ripple-deletes a set of segments: removes them and shifts all subsequent segments
 * left to close the gaps. Zoom clips that overlap a deleted range are removed;
 * clips that start after a deleted range are shifted left by the deleted duration.
 *
 * Returns the updated segments, zoom clips, and the deleted timeline ranges so the
 * caller can adjust other time-based state (e.g. currentTime).
 */
export function applyRippleDelete(
  segments: MediaSegment[],
  zoomClips: ZoomClip[],
  deletedIds: Set<string>,
): {
  segments: MediaSegment[];
  zoomClips: ZoomClip[];
  deletedRanges: Array<{ start: number; end: number }>;
} {
  const ordered = sortMediaSegments(segments);

  const deletedRanges = ordered
    .filter((s) => deletedIds.has(s.id))
    .map((s) => ({ start: s.timelineStart, end: s.timelineEnd }));

  if (deletedRanges.length === 0) {
    return { segments, zoomClips, deletedRanges: [] };
  }

  const getShiftForTime = (time: number): number =>
    deletedRanges.reduce((acc, r) => (r.end <= time ? acc + (r.end - r.start) : acc), 0);

  const remaining = ordered
    .filter((s) => !deletedIds.has(s.id))
    .map((seg) => {
      const shift = getShiftForTime(seg.timelineStart);
      return shift > 0
        ? { ...seg, timelineStart: seg.timelineStart - shift, timelineEnd: seg.timelineEnd - shift }
        : seg;
    });

  return {
    segments: remaining,
    zoomClips: rippleZoomClips(zoomClips, deletedRanges),
    deletedRanges,
  };
}

export function mediaSegmentsToActions(segments: MediaSegment[]): TimelineAction[] {
  return sortMediaSegments(segments).map((seg) => ({
    id: seg.id,
    start: seg.timelineStart,
    end: seg.timelineEnd,
    effectId: 'video',
    flexible: true,
    movable: true,
  }));
}

export const MIN_CAMERA_CLIP_DURATION = 0.1;

export function splitMaskClipsAtTime(clips: MaskClip[], time: number): MaskClip[] {
  const splitKey = Math.round(time * 1000);
  const result: MaskClip[] = [];
  for (const clip of clips) {
    const overlaps = time > clip.start + 0.05 && time < clip.end - 0.05;
    if (!overlaps) {
      result.push(clip);
      continue;
    }
    result.push(
      { ...clip, id: `${clip.id}-a-${splitKey}`, end: time },
      { ...clip, id: `${clip.id}-b-${splitKey}`, start: time },
    );
  }
  return result;
}

export function splitCameraClipsAtTime(
  clips: CameraClip[],
  time: number,
  minDuration = MIN_CAMERA_CLIP_DURATION,
): CameraClip[] {
  const splitKey = Math.round(time * 1000);
  const result: CameraClip[] = [];

  for (const clip of clips) {
    const overlaps = time > clip.start + minDuration && time < clip.end - minDuration;
    if (!overlaps) {
      result.push(clip);
      continue;
    }
    result.push(
      { ...clip, id: `${clip.id}-a-${splitKey}`, end: time },
      { ...clip, id: `${clip.id}-b-${splitKey}`, start: time },
    );
  }

  return result;
}

export function findCameraClipAtTime(clips: CameraClip[], time: number): CameraClip | null {
  for (const clip of clips) {
    if (time >= clip.start && time < clip.end) {
      return clip;
    }
  }
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  const last = sorted[sorted.length - 1];
  if (last && Math.abs(time - last.end) < 0.001) {
    return last;
  }
  return null;
}

/** The parts of [start, end) that survive the deleted ranges (sorted), in old time. */
function cutSpan(start: number, end: number, ranges: readonly TimeRange[]): [number, number][] {
  const parts: [number, number][] = [];
  let from = start;
  for (const r of ranges) {
    if (r.end <= from || r.start >= end) {
      continue;
    }
    if (r.start > from) {
      parts.push([from, r.start]);
    }
    from = r.end;
  }
  if (from < end) {
    parts.push([from, end]);
  }
  return parts;
}

/** The segment a trim at `time` would shorten, leaving at least the minimum on both sides. */
export function findTrimmableSegment(
  segments: readonly MediaSegment[],
  time: number,
): MediaSegment | undefined {
  return segments.find(
    (s) =>
      time - s.timelineStart >= MIN_MEDIA_SEGMENT_DURATION &&
      s.timelineEnd - time >= MIN_MEDIA_SEGMENT_DURATION,
  );
}

/** Cuts the clip under the playhead from one side and closes the gap. Source media is untouched. */
export function trimSegmentAtTime(
  segments: MediaSegment[],
  time: number,
  edge: 'start' | 'end',
): { segments: MediaSegment[]; range: TimeRange } | null {
  const target = findTrimmableSegment(segments, time);
  if (!target) {
    return null;
  }
  const range =
    edge === 'start'
      ? { start: target.timelineStart, end: time }
      : { start: time, end: target.timelineEnd };
  const sourceSplit = target.sourceStart + (time - target.timelineStart) * (target.speed ?? 1);

  return {
    range,
    segments: sortMediaSegments(segments).map((seg) => {
      let next = seg;
      if (seg.id === target.id) {
        next =
          edge === 'start'
            ? { ...seg, timelineStart: time, sourceStart: sourceSplit }
            : { ...seg, timelineEnd: time, sourceEnd: sourceSplit };
      }
      return {
        ...next,
        timelineStart: closeGaps(next.timelineStart, [range]),
        timelineEnd: closeGaps(next.timelineEnd, [range]),
      };
    }),
  };
}

export interface RippleState {
  mediaSegments: MediaSegment[];
  cameraMediaSegments: MediaSegment[];
  zoomClips: ZoomClip[];
  textClips: TextClip[];
  cameraClips: CameraClip[];
  maskClips: MaskClip[];
  motionClips: MotionClip[];
  musicClips: MusicClip[];
  drawStrokes: DrawStroke[];
  recordingResult: RecordingResult | null;
}

/**
 * Cuts or shifts everything that sits beside the video so it stays in sync after
 * `ranges` (sorted) leave the timeline. `state` is from before the cut; the
 * caller supplies the new mediaSegments.
 */
export function rippleTimeline(
  state: RippleState,
  ranges: TimeRange[],
  deletedIds: ReadonlySet<string> = new Set(),
) {
  const videoEnd = Math.max(0, ...state.mediaSegments.map((s) => s.timelineEnd));
  const close = (t: number) => closeGaps(t, ranges);
  const shrink = <T extends TimeRange>(clips: T[]): T[] =>
    clips
      .map((c) => ({ ...c, start: close(c.start), end: close(c.end) }))
      .filter((c) => c.end - c.start >= MIN_ZOOM_CLIP_DURATION);
  // Splits a clip around the ranges; fades stay on the outer edges only.
  const cut = <
    T extends {
      id: string;
      timelineStart: number;
      timelineEnd: number;
      fadeInDuration?: number;
      fadeOutDuration?: number;
    },
  >(
    clip: T,
    end: number,
    patch: (from: number, to: number) => Partial<T>,
  ): T[] =>
    cutSpan(clip.timelineStart, end, ranges)
      .filter(([from, to]) => to - from >= MIN_ZOOM_CLIP_DURATION)
      .map(([from, to], i, parts) => ({
        ...clip,
        id: i === 0 ? clip.id : `${clip.id}-cut-${crypto.randomUUID()}`,
        timelineStart: close(from),
        timelineEnd: close(to),
        ...(i > 0 && { fadeInDuration: 0 }),
        ...(i < parts.length - 1 && { fadeOutDuration: 0 }),
        ...patch(from, to),
      }));

  const audio = state.recordingResult?.audioTimelineClips;

  return {
    zoomClips: rippleZoomClips(state.zoomClips, ranges),
    textClips: shrink(state.textClips),
    cameraClips: shrink(state.cameraClips),
    maskClips: shrink(state.maskClips),
    motionClips: rippleMotionClips(state.motionClips, deletedIds, ranges),
    // shortcut: a cut piece loops from its own startTime, not the original's; only
    // audible on music shorter than the video. Needs a loop-start field to fix.
    musicClips: state.musicClips.flatMap((clip) => {
      const end = clip.fitToVideo ? videoEnd : clip.timelineEnd;
      if (ranges.every((r) => r.start >= end)) {
        return [clip];
      }
      return cut(clip, end, (from, to) => ({
        startTime: getMusicSourceTime(clip, from - clip.timelineStart),
        fitToVideo: clip.fitToVideo && close(to) >= close(videoEnd) - 0.0001,
      }));
    }),
    drawStrokes: state.drawStrokes
      .map((stroke) => ({
        ...stroke,
        end: close(stroke.end),
        // Points drawn inside a cut land on it, so a scribble that outlives the cut stays.
        points: stroke.points.map((p) => ({ ...p, t: close(p.t) })),
      }))
      .filter((stroke) => stroke.points.length > 0 && stroke.end > stroke.points[0].t),
    cameraMediaSegments: cutMediaSegments(state.cameraMediaSegments, ranges),
    // Recorded audio that was never edited is derived from mediaSegments, so only
    // materialised clips need cutting.
    ...(audio &&
      state.recordingResult && {
        recordingResult: {
          ...state.recordingResult,
          audioTimelineClips: Object.fromEntries(
            Object.entries(audio).map(([source, clips]) => [
              source,
              clips.flatMap((clip) => {
                const rate =
                  (clip.sourceEnd - clip.sourceStart) / (clip.timelineEnd - clip.timelineStart);
                const at = (t: number) => clip.sourceStart + (t - clip.timelineStart) * rate;
                return cut(clip, clip.timelineEnd, (from, to) => ({
                  sourceStart: at(from),
                  sourceEnd: at(to),
                }));
              }),
            ]),
          ) as typeof audio,
        },
      }),
  };
}

/** Position in the audio file `offset` seconds into a clip; loops from startTime, as export does. */
export function getMusicSourceTime(
  clip: MusicClip,
  offset: number,
  fileDuration = clip.duration,
): number {
  const start = Math.max(0, clip.startTime);
  const loop = fileDuration - start;
  return start + (loop > 0 ? offset % loop : offset);
}

/** Removes `ranges` (sorted, not overlapping) from a media lane and closes the gaps. */
export function cutMediaSegments(
  segments: MediaSegment[],
  ranges: readonly TimeRange[],
): MediaSegment[] {
  return segments.flatMap((seg) =>
    cutSpan(seg.timelineStart, seg.timelineEnd, ranges).map(([from, to], i) => {
      const speed = seg.speed ?? 1;
      const sourceStart = seg.sourceStart + (from - seg.timelineStart) * speed;
      return {
        ...seg,
        id: i === 0 ? seg.id : `${seg.id}-cut-${crypto.randomUUID()}`,
        timelineStart: closeGaps(from, ranges),
        timelineEnd: closeGaps(to, ranges),
        sourceStart,
        sourceEnd: sourceStart + (to - from) * speed,
      };
    }),
  );
}

/** Where stretches of the source recording sit on the timeline now, ready to cut. */
export function sourceRangesToTimeline(
  segments: readonly MediaSegment[],
  sourceRanges: readonly TimeRange[],
): TimeRange[] {
  const found: TimeRange[] = [];
  for (const seg of segments) {
    const speed = seg.speed ?? 1;
    for (const r of sourceRanges) {
      const from = Math.max(r.start, seg.sourceStart);
      const to = Math.min(r.end, seg.sourceEnd);
      if (to <= from) {
        continue;
      }
      const start = seg.timelineStart + (from - seg.sourceStart) / speed;
      const end = seg.timelineStart + (to - seg.sourceStart) / speed;
      // Swallow slivers too short to be a clip of their own.
      found.push({
        start: start - seg.timelineStart < MIN_MEDIA_SEGMENT_DURATION ? seg.timelineStart : start,
        end: seg.timelineEnd - end < MIN_MEDIA_SEGMENT_DURATION ? seg.timelineEnd : end,
      });
    }
  }
  const merged: TimeRange[] = [];
  for (const r of found.sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < MIN_MEDIA_SEGMENT_DURATION) {
      last.end = Math.max(last.end, r.end);
    } else {
      merged.push(r);
    }
  }
  return merged;
}

/** Stretches with no speech, keeping a short breath around the words. */
export function findPauseRanges(
  speech: readonly TimeRange[],
  duration: number,
  minPause = 1,
  padding = 0.2,
): TimeRange[] {
  if (speech.length === 0) {
    return [];
  }
  const pauses: TimeRange[] = [];
  let quietFrom = 0;
  for (const word of [...speech, { start: duration, end: duration }]) {
    if (word.start - quietFrom >= minPause) {
      pauses.push({
        start: quietFrom === 0 ? 0 : quietFrom + padding,
        end: word.start === duration ? duration : word.start - padding,
      });
    }
    quietFrom = Math.max(quietFrom, word.end);
  }
  return pauses;
}
