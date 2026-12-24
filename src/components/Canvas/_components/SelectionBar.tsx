import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../../../store';
import { AssistantPanel } from './AssistantPanel';
import { Button } from '../../../lib/ui';
import { formatTime } from '../../../lib/utils';
import {
  cutRanges,
  invertRanges,
  mergeRanges,
  type TimeRange,
} from '../../../lib/helpers/cutRanges';
import { makeShortPatch, sampleSourceTimes, slideCrop } from '../../../lib/helpers/shortEdit';

const NO_RANGES: TimeRange[] = [];

// Its own component so playback ticks don't re-render the whole bar.
const Playhead = ({ total }: { total: number }) => {
  const time = useStore((s) => s.currentTime);
  return (
    <div
      className="pointer-events-none absolute inset-y-0 w-px bg-white/70"
      style={{ left: `${(Math.min(time, total) / total) * 100}%` }}
    />
  );
};

/** Drag over the bar to select parts of the video, then remove them or keep only them. */
export const SelectionBar = () => {
  const { t } = useTranslation('timeline');
  const [showAssistant, setShowAssistant] = useState(false);
  const { segments, recordingPath, commitEdit, requestSeekTo } = useStore(
    useShallow((s) => ({
      segments: s.mediaSegments,
      recordingPath: s.recordingResult?.filePath,
      commitEdit: s.commitEdit,
      requestSeekTo: s.requestSeekTo,
    })),
  );
  const hasCaptions = useStore((s) => s.captions.segments.length > 0);
  // A selection belongs to the timeline it was made on: any edit, undo or project switch drops it.
  const [selection, setSelection] = useState<{ on: typeof segments; ranges: TimeRange[] }>({
    on: segments,
    ranges: [],
  });
  const ranges = selection.on === segments ? selection.ranges : NO_RANGES;
  const setRanges = (next: TimeRange[] | ((prev: TimeRange[]) => TimeRange[])) =>
    setSelection((prev) => {
      const on = useStore.getState().mediaSegments;
      const current = prev.on === on ? prev.ranges : NO_RANGES;
      return { on, ranges: typeof next === 'function' ? next(current) : next };
    });
  const [assistantOpened, setAssistantOpened] = useState(false);
  const [drag, setDrag] = useState<TimeRange | null>(null);
  const [markStart, setMarkStart] = useState<number | null>(null);
  const [framing, setFraming] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const total = Math.max(0, ...segments.map((s) => s.timelineEnd));

  if (total <= 0) {
    return null;
  }

  const timeAt = (clientX: number) => {
    const box = trackRef.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * total;
  };
  const add = (a: number, b: number) =>
    setRanges((prev) => mergeRanges([...prev, { start: Math.min(a, b), end: Math.max(a, b) }]));
  const apply = (cuts: TimeRange[]) => {
    const patch = cutRanges(useStore.getState(), cuts);
    if (!patch) {
      return;
    }
    commitEdit('Cut selection', () => patch);
    setRanges([]);
    requestSeekTo(0);
  };
  const makeShort = async () => {
    const before = useStore.getState();
    const patch = makeShortPatch(before, ranges);
    if (!patch) {
      window.forture.systemWarning(t('shortFailed'));
      return;
    }
    const crop = patch.frame?.cropRect;
    if (patch.frame && crop && crop.width < 1 && before.recordingResult) {
      const { filePath, recordingArea } = before.recordingResult;
      setFraming(true);
      // Nobody found, or no model (offline): the centred crop stands.
      const center = await window.forture
        .findSubject(
          filePath,
          sampleSourceTimes(patch.mediaSegments ?? before.mediaSegments),
          recordingArea.width,
          recordingArea.height,
        )
        .catch((error: unknown): null => {
          console.warn('[make-short] speaker not found:', error);
          return null;
        });
      setFraming(false);
      const now = useStore.getState();
      if (
        now.mediaSegments !== before.mediaSegments ||
        now.captions !== before.captions ||
        now.zoomClips !== before.zoomClips ||
        now.frame !== before.frame
      ) {
        // Edited while looking: the patch was built on the old timeline.
        window.forture.systemWarning(t('aiStale'));
        return;
      }
      if (center !== null) {
        patch.frame = { ...patch.frame, cropRect: slideCrop(crop, center) };
      }
    }
    commitEdit('Make short', () => patch);
    setRanges([]);
    requestSeekTo(0);
  };
  const shown = drag
    ? [...ranges, { start: Math.min(drag.start, drag.end), end: Math.max(drag.start, drag.end) }]
    : ranges;
  const pct = (t: number) => `${(t / total) * 100}%`;
  const removesAll = ranges.length > 0 && invertRanges(ranges, total).length === 0;

  return (
    <div className="relative shrink-0">
      {assistantOpened && (
        <div hidden={!showAssistant} className="absolute inset-x-0 bottom-full z-40 shadow-lg">
          <AssistantPanel
            key={recordingPath}
            onPick={(picks) =>
              setRanges(
                mergeRanges(picks.map((p) => ({ start: p.start, end: Math.min(p.end, total) }))),
              )
            }
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-sf-border bg-sf-panel px-3 py-1.5">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            const now = useStore.getState().currentTime;
            if (markStart === null) {
              setMarkStart(now);
            } else {
              add(markStart, now);
              setMarkStart(null);
            }
          }}
        >
          {markStart === null ? t('markStart') : t('markEnd')}
        </Button>
        <div
          ref={trackRef}
          className="relative h-7 min-w-40 flex-1 cursor-crosshair touch-none rounded bg-white/5"
          title={t('selectHint')}
          data-testid="selection-track"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            const t = timeAt(e.clientX);
            setDrag({ start: t, end: t });
          }}
          onPointerMove={(e) => drag && setDrag({ start: drag.start, end: timeAt(e.clientX) })}
          onPointerUp={() => {
            if (drag && Math.abs(drag.end - drag.start) >= 0.2) {
              add(drag.start, drag.end);
            } else if (drag) {
              requestSeekTo(drag.start);
            }
            setDrag(null);
          }}
          onPointerCancel={() => setDrag(null)}
        >
          {shown.map((r, i) => (
            <div
              key={i}
              className="absolute inset-y-0 rounded border border-[var(--primary)] bg-[var(--primary)]/35"
              style={{ left: pct(r.start), width: pct(r.end - r.start) }}
            >
              {!drag && (
                <button
                  type="button"
                  className="absolute top-0 right-0 cursor-pointer px-1 text-xs text-white"
                  aria-label={t('unselect', { from: formatTime(r.start), to: formatTime(r.end) })}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => setRanges((prev) => prev.filter((_, j) => j !== i))}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <Playhead total={total} />
        </div>
        <Button
          size="sm"
          disabled={ranges.length === 0 || removesAll}
          onClick={() => apply(ranges)}
        >
          {t('removeSelected')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={ranges.length === 0}
          onClick={() => apply(invertRanges(ranges, total))}
        >
          {t('keepSelected')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!hasCaptions || framing}
          title={hasCaptions ? t('makeShortHint') : t('aiNeedCaptions')}
          onClick={() => void makeShort()}
        >
          {framing ? t('framing') : t('makeShort')}
        </Button>
        <Button
          variant={showAssistant ? 'default' : 'ghost'}
          size="sm"
          aria-expanded={showAssistant}
          onClick={() => {
            setAssistantOpened(true);
            setShowAssistant(!showAssistant);
          }}
        >
          {t('aiButton')}
        </Button>
      </div>
    </div>
  );
};
