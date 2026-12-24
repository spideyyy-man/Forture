import type { AppStore, EditableStorePatch } from '../../store/types';
import { cutMediaSegments, rippleTimeline, sortMediaSegments, type TimeRange } from './segments';

export type { TimeRange };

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

/** Removes the ranges and closes the gaps. Returns null when nothing would change or remain. */
export function cutRanges(state: AppStore, ranges: TimeRange[]): EditableStorePatch | null {
  const cuts = mergeRanges(ranges);
  const remaining = cutMediaSegments(sortMediaSegments(state.mediaSegments), cuts);
  if (cuts.length === 0 || remaining.length === 0) {
    return null;
  }
  return { ...rippleTimeline(state, cuts), mediaSegments: remaining, selectedClip: null };
}
