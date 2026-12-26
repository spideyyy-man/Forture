import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../../../store';
import { Button } from '../../../lib/ui';

const COLORS = ['#d44523', '#ffd60a', '#32d74b', '#0a84ff', '#ffffff'];
const DURATIONS = [
  { label: '3 s', seconds: 3 },
  { label: '10 s', seconds: 10 },
  { label: 'To end', seconds: Infinity },
];

/**
 * Pen over the preview. Drawing while paused adds the whole line at that moment;
 * drawing while playing records it so it replays in step with the video.
 */
export const ScribbleOverlayEditor = () => {
  const { t } = useTranslation('timeline');
  const { strokes, commitEdit } = useStore(
    useShallow((s) => ({ strokes: s.drawStrokes, commitEdit: s.commitEdit })),
  );
  const [active, setActive] = useState(false);
  const [color, setColor] = useState(COLORS[0]);
  const [seconds, setSeconds] = useState(3);
  const strokeId = useRef<string | null>(null);

  const pointAt = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: (e.clientX - box.left) / box.width,
      y: (e.clientY - box.top) / box.height,
      t: useStore.getState().currentTime,
    };
  };
  const finish = () => {
    if (strokeId.current) {
      useStore.getState().endHistoryGroup(strokeId.current);
      strokeId.current = null;
    }
  };

  return (
    <>
      {active && (
        <div
          className="absolute inset-0 z-20 cursor-crosshair touch-none"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            const point = pointAt(e);
            const id = `draw-${Date.now()}`;
            const total = Math.max(
              0,
              ...useStore.getState().mediaSegments.map((s) => s.timelineEnd),
            );
            strokeId.current = id;
            useStore.getState().beginHistoryGroup(id, 'Scribble');
            commitEdit('Scribble', (s) => ({
              drawStrokes: [
                ...s.drawStrokes,
                {
                  id,
                  color,
                  width: 8,
                  end: Math.min(point.t + seconds, total + 1),
                  points: [point],
                },
              ],
            }));
          }}
          onPointerMove={(e) => {
            const id = strokeId.current;
            if (!id) {
              return;
            }
            const point = pointAt(e);
            const last = useStore
              .getState()
              .drawStrokes.find((s) => s.id === id)
              ?.points.at(-1);
            // A still or barely moved pointer adds nothing but weight.
            if (last && Math.hypot(point.x - last.x, point.y - last.y) < 0.003) {
              return;
            }
            commitEdit('Scribble', (s) => ({
              drawStrokes: s.drawStrokes.map((stroke) =>
                stroke.id === id
                  ? {
                      ...stroke,
                      end: Math.max(stroke.end, point.t + 0.5),
                      points: [...stroke.points, point],
                    }
                  : stroke,
              ),
            }));
          }}
          onPointerUp={finish}
          onPointerCancel={finish}
        />
      )}
      <div className="absolute top-2 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-md bg-black/60 px-1.5 py-1">
        <Button size="sm" variant={active ? 'default' : 'ghost'} onClick={() => setActive(!active)}>
          {active ? t('done') : t('scribble')}
        </Button>
        {active && (
          <>
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={t('penColor', { color: c })}
                aria-pressed={c === color}
                onClick={() => setColor(c)}
                className="size-4 cursor-pointer rounded-full border-2"
                style={{ background: c, borderColor: c === color ? '#fff' : 'transparent' }}
              />
            ))}
            <select
              aria-label={t('scribbleDuration')}
              className="rounded bg-black/60 text-xs text-white"
              value={seconds}
              onChange={(e) => setSeconds(Number(e.target.value))}
            >
              {DURATIONS.map((d) => (
                <option key={d.label} value={d.seconds}>
                  {Number.isFinite(d.seconds) ? t('seconds', { count: d.seconds }) : t('toEnd')}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="ghost"
              disabled={strokes.length === 0}
              onClick={() =>
                commitEdit('Remove scribble', (s) => ({ drawStrokes: s.drawStrokes.slice(0, -1) }))
              }
            >
              {t('removeLast')}
            </Button>
          </>
        )}
      </div>
    </>
  );
};
