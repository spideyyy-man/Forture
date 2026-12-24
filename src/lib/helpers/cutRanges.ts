import type { AppStore, EditableStorePatch } from '../../store/types';
import { rippleMotionClips, repinMotionClips } from '../animation/motionClips';
import { applyRippleDelete, sortMediaSegments, splitMediaSegmentsAtTime } from './segments';
import type { AudioTimelineClip, MediaSegment } from '../../types/timeline';

export interface TimeRange {
  start: number;
  end: number;
}

/** Sorts ranges, merges overlaps and drops empty ones. */
export function mergeRanges(ranges: TimeRange[]): TimeRange[] {
  const out: TimeRange[] = [];
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    if (r.end - r.start < 0.1) {
      continue;
    }
    const last = out[out.length - 1];
    if (last && r.start <= last.end) {
      last.end = Math.max(last.end, r.end);
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

/** Everything between the ranges: cutting this is "keep only the selection". */
export function invertRanges(ranges: TimeRange[], total: number): TimeRange[] {
  const out: TimeRange[] = [];
  let at = 0;
  for (const r of mergeRanges(ranges)) {
    out.push({ start: at, end: r.start });
    at = r.end;
  }
  out.push({ start: at, end: total });
  return mergeRanges(out);
}

function splitAndDelete(segments: MediaSegment[], cuts: TimeRange[]) {
  let split = sortMediaSegments(segments);
  for (const cut of cuts) {
    split = splitMediaSegmentsAtTime(splitMediaSegmentsAtTime(split, cut.start), cut.end);
  }
  const ids = new Set(
    split
      .filter((s) => {
        const mid = (s.timelineStart + s.timelineEnd) / 2;
        return cuts.some((c) => mid > c.start && mid < c.end);
      })
      .map((s) => s.id),
  );
  return { split, ids };
}

/**
 * Removes the ranges from the timeline and closes the gaps, moving everything
 * pinned to timeline time with the footage. Music keeps its own timing.
 * Returns null when nothing would be left.
 */
export function cutRanges(state: AppStore, ranges: TimeRange[]): EditableStorePatch | null {
  const cuts = mergeRanges(ranges);
  const { split, ids } = splitAndDelete(state.mediaSegments, cuts);
  if (ids.size === 0 || ids.size === split.length) {
    return null;
  }
  const { segments, zoomClips, deletedRanges } = applyRippleDelete(split, state.zoomClips, ids);
  const removed = mergeRanges(deletedRanges);
  const shift = (t: number) =>
    t - removed.reduce((sum, r) => sum + Math.max(0, Math.min(t, r.end) - r.start), 0);
  const shiftClips = <T extends TimeRange>(clips: T[]): T[] =>
    clips
      .map((c) => ({ ...c, start: shift(c.start), end: shift(c.end) }))
      .filter((c) => c.end - c.start > 0.01);

  const camera = splitAndDelete(state.cameraMediaSegments, cuts);

  const patch: EditableStorePatch = {
    mediaSegments: segments,
    zoomClips,
    motionClips: rippleMotionClips(
      repinMotionClips(state.motionClips, state.mediaSegments, split),
      ids,
      deletedRanges,
    ),
    cameraMediaSegments: applyRippleDelete(camera.split, [], camera.ids).segments,
    textClips: shiftClips(state.textClips),
    maskClips: shiftClips(state.maskClips),
    cameraClips: shiftClips(state.cameraClips),
    drawStrokes: state.drawStrokes
      .map((s) => ({
        ...s,
        end: shift(s.end),
        points: s.points
          .filter((p) => !removed.some((r) => p.t > r.start && p.t < r.end))
          .map((p) => ({ ...p, t: shift(p.t) })),
      }))
      .filter((s) => s.points.length > 0 && s.end > s.points[0].t),
    selectedClip: null,
  };

  // Audio tracks the user has edited are stored separately and must be cut too.
  const tracks = state.recordingResult?.audioTimelineClips;
  if (state.recordingResult && tracks) {
    const cutTrack = (clips: AudioTimelineClip[] | undefined) =>
      clips?.flatMap((clip) => {
        const speed = (clip.sourceEnd - clip.sourceStart) / (clip.timelineEnd - clip.timelineStart);
        const keep = invertRanges(removed, Math.max(clip.timelineEnd, ...removed.map((r) => r.end)))
          .map((k) => ({
            start: Math.max(k.start, clip.timelineStart),
            end: Math.min(k.end, clip.timelineEnd),
          }))
          .filter((k) => k.end - k.start > 0.01);
        return keep.map((k, i) => ({
          ...clip,
          id: i === 0 ? clip.id : `${clip.id}-cut${i}`,
          timelineStart: shift(k.start),
          timelineEnd: shift(k.end),
          sourceStart: clip.sourceStart + (k.start - clip.timelineStart) * speed,
          sourceEnd: clip.sourceStart + (k.end - clip.timelineStart) * speed,
        }));
      });
    patch.recordingResult = {
      ...state.recordingResult,
      audioTimelineClips: {
        systemAudio: cutTrack(tracks.systemAudio),
        microphone: cutTrack(tracks.microphone),
      },
    };
  }
  return patch;
}
