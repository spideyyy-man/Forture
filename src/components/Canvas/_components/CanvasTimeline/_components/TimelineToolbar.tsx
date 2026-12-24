import {
  IconArrowBackUp,
  IconArrowForwardUp,
  IconPlayerPlayFilled,
  IconPlayerPauseFilled,
  IconPlayerStopFilled,
  IconScissors,
  IconTrash,
  IconTrimStart,
  IconTrimEnd,
  IconZoomIn,
  IconZoomOut,
} from 'src/lib/icons';
import type { MouseEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Tooltip, TooltipContent, TooltipTrigger } from '../../../../../lib/ui';
import { formatTime } from '../../../../../lib/utils';
import { useStore } from '../../../../../store';
import { findTrimmableSegment } from '../../../../../lib/helpers/segments';
import { TOOLBAR_H, SCALE_MIN, SCALE_MAX } from '../constants';

interface Props {
  playing: boolean;
  totalDur: number;
  scaleWidth: number;
  canUndo: boolean;
  canRedo: boolean;
  onTogglePlay: () => void;
  onStop: () => void;
  onSplit: () => void;
  onTrimStart: () => void;
  onTrimEnd: () => void;
  onDelete: () => void;
  canDelete: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
}

/**
 * The playhead time. It subscribes to the formatted text on its own, so during
 * playback only this label re-renders, and only when the shown text changes.
 */
const PlaybackTimeLabel = () => {
  const text = useStore((s) => formatTime(s.currentTime));
  return <span style={{ color: 'var(--color-primary)' }}>{text}</span>;
};

interface EditButtonProps {
  icon: ReactNode;
  label: string;
  tooltip: string;
  disabled: boolean;
  onClick: () => void;
}

const EditButton = ({ icon, label, tooltip, disabled, onClick }: EditButtonProps) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button
        variant="ghost"
        size="sm"
        className="gap-1.5 border border-sf-border-lt px-2.5 text-xs font-semibold text-sf-primary"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
        disabled={disabled}
      >
        {icon}
        {label}
      </Button>
    </TooltipTrigger>
    <TooltipContent side="bottom">{tooltip}</TooltipContent>
  </Tooltip>
);

export const TimelineToolbar = ({
  playing,
  totalDur,
  scaleWidth,
  canUndo,
  canRedo,
  onTogglePlay,
  onStop,
  onSplit,
  onTrimStart,
  onTrimEnd,
  onDelete,
  canDelete,
  onUndo,
  onRedo,
  onZoomIn,
  onZoomOut,
}: Props) => {
  const { t } = useTranslation('timeline');
  // Booleans, so playback only re-renders the toolbar when one of them flips.
  const canTrim = useStore((s) => !!findTrimmableSegment(s.mediaSegments, s.currentTime));
  // A selected overlay or audio clip is what Split cuts; otherwise the video.
  const canSplit = useStore((s) => {
    const clip = s.selectedClip;
    if (clip && clip.effectId !== 'video') {
      return s.currentTime > clip.start + 0.1 && s.currentTime < clip.end - 0.1;
    }
    return !!findTrimmableSegment(s.mediaSegments, s.currentTime);
  });
  const preventMouseFocus = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };

  return (
    <div
      className="flex shrink-0 items-center border-b border-sf-border bg-sf-panel px-3"
      style={{ height: TOOLBAR_H }}
    >
      <div className="mr-auto flex items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onMouseDown={preventMouseFocus}
              onClick={onUndo}
              aria-label={t('undo')}
              disabled={!canUndo}
            >
              <IconArrowBackUp size={14} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('undo')}</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onMouseDown={preventMouseFocus}
              onClick={onRedo}
              aria-label={t('redo')}
              disabled={!canRedo}
            >
              <IconArrowForwardUp size={14} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('redo')}</TooltipContent>
        </Tooltip>

        <EditButton
          icon={<IconScissors size={14} />}
          label={t('splitLabel')}
          tooltip={t('split')}
          disabled={!canSplit}
          onClick={onSplit}
        />
        <EditButton
          icon={<IconTrimStart size={14} />}
          label={t('trimStartLabel')}
          tooltip={t('trimStart')}
          disabled={!canTrim}
          onClick={onTrimStart}
        />
        <EditButton
          icon={<IconTrimEnd size={14} />}
          label={t('trimEndLabel')}
          tooltip={t('trimEnd')}
          disabled={!canTrim}
          onClick={onTrimEnd}
        />
        <EditButton
          icon={<IconTrash size={14} />}
          label={t('deleteLabel')}
          tooltip={t('delete')}
          disabled={!canDelete}
          onClick={onDelete}
        />
      </div>

      <div className="flex-1" />

      <div className="flex items-center gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onMouseDown={preventMouseFocus}
              onClick={onTogglePlay}
              aria-label={playing ? t('pause') : t('play')}
            >
              {playing ? <IconPlayerPauseFilled size={14} /> : <IconPlayerPlayFilled size={14} />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{playing ? t('pause') : t('play')}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onMouseDown={preventMouseFocus}
              onClick={onStop}
              aria-label={t('stop')}
            >
              <IconPlayerStopFilled size={14} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('stop')}</TooltipContent>
        </Tooltip>

        <span
          className="font-mono tabular-nums ml-2 text-sm text-sf-secondary"
          style={{ letterSpacing: '0.04em' }}
        >
          <PlaybackTimeLabel />
          {' / '}
          {formatTime(totalDur)}
        </span>
      </div>

      <div className="flex-1 flex items-center justify-end gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onMouseDown={preventMouseFocus}
              onClick={onZoomOut}
              aria-label={t('zoomOut')}
              active={scaleWidth <= SCALE_MIN}
            >
              <IconZoomOut size={14} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('zoomOut')}</TooltipContent>
        </Tooltip>
        <div className="text-sm font-mono tabular-nums w-8 text-center text-sf-secondary">
          {Math.round((scaleWidth / 80) * 100)}%
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onMouseDown={preventMouseFocus}
              onClick={onZoomIn}
              aria-label={t('zoomIn')}
              active={scaleWidth >= SCALE_MAX}
            >
              <IconZoomIn size={14} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('zoomIn')}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
};
