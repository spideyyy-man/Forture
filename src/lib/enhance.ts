import { toast } from 'sonner';
import { create } from 'zustand';
import { useStore } from '../store';
import { ENHANCE_CANCELLED } from '../types';
import type { FrameSettings, PrivateTextTrack, RecordingResult } from '../types';
import type { MaskClip, MediaSegment } from '../types/timeline';
import { getFrameGeometry } from './effects/frame/analyze';
import { sourceRangesToTimeline } from './helpers/segments';
import i18n from '../i18n';

export type EnhanceKind = 'voice' | 'camera' | 'private';

/** The running job. Outside the panels, so switching panels does not lose it. */
export const useEnhanceJob = create<{ kind: EnhanceKind | null; progress: number }>(() => ({
  kind: null,
  progress: 0,
}));

/** Runs a job and hands over its result, unless the recording changed meanwhile. */
async function runJob<T>(
  kind: EnhanceKind,
  work: () => Promise<T>,
  input: (recording: RecordingResult) => string | undefined,
  apply: (result: T) => void,
): Promise<void> {
  const recording = useStore.getState().recordingResult;
  if (!recording || useEnhanceJob.getState().kind) {
    return;
  }
  useEnhanceJob.setState({ kind, progress: 0 });
  const stopListening = window.forture.onEnhanceProgress((progress) =>
    useEnhanceJob.setState({ progress }),
  );
  try {
    const result = await work();
    const now = useStore.getState().recordingResult;
    if (now?.filePath !== recording.filePath || input(now) !== input(recording)) {
      toast.error(i18n.t('enhanceChanged', { ns: 'common' }));
      return;
    }
    apply(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes(ENHANCE_CANCELLED)) {
      console.error('[enhance]', error);
      toast.error(i18n.t('enhanceFailed', { ns: 'common' }));
    }
  } finally {
    stopListening();
    useEnhanceJob.setState({ kind: null, progress: 0 });
  }
}

const patchRecording = (label: string, patch: Partial<RecordingResult>) =>
  useStore
    .getState()
    .commitEdit(label, (state) =>
      state.recordingResult ? { recordingResult: { ...state.recordingResult, ...patch } } : {},
    );

/** The recording's voice: its microphone, or the sound of an older or imported video. */
export function findVoice(
  recording: RecordingResult,
): { field: 'microphonePath' | 'audioPath'; path: string } | null {
  if (recording.microphonePath) {
    return { field: 'microphonePath', path: recording.microphonePath };
  }
  if (recording.audioPath) {
    return { field: 'audioPath', path: recording.audioPath };
  }
  return recording.isImported && recording.hasEmbeddedAudio
    ? { field: 'audioPath', path: recording.filePath }
    : null;
}

export const isVoiceCleaned = (recording: RecordingResult) =>
  recording.originalMicrophonePath !== undefined || recording.originalAudioPath !== undefined;

export async function setVoiceCleaned(on: boolean): Promise<void> {
  const recording = useStore.getState().recordingResult;
  if (!recording) {
    return;
  }
  if (!on) {
    patchRecording('Undo voice clean-up', {
      ...(recording.originalMicrophonePath !== undefined && {
        microphonePath: recording.originalMicrophonePath,
      }),
      ...(recording.originalAudioPath !== undefined && {
        audioPath: recording.originalAudioPath ?? undefined,
      }),
      originalMicrophonePath: undefined,
      originalAudioPath: undefined,
    });
    return;
  }
  const voice = findVoice(recording);
  if (!voice) {
    return;
  }
  await runJob(
    'voice',
    () => window.forture.cleanVoice(voice.path),
    (r) => r[voice.field],
    (cleaned) =>
      patchRecording(
        'Clean up voice',
        voice.field === 'microphonePath'
          ? { microphonePath: cleaned, originalMicrophonePath: voice.path }
          : { audioPath: cleaned, originalAudioPath: recording.audioPath ?? null },
      ),
  );
}

export async function setCameraBlurred(on: boolean): Promise<void> {
  const recording = useStore.getState().recordingResult;
  if (!recording?.cameraPath) {
    return;
  }
  const { cameraPath, originalCameraPath } = recording;
  if (!on) {
    patchRecording('Show camera background', {
      cameraPath: originalCameraPath ?? cameraPath,
      originalCameraPath: undefined,
    });
    return;
  }
  await runJob(
    'camera',
    () => window.forture.blurCamera(cameraPath),
    (r) => r.cameraPath,
    (blurred) =>
      patchRecording('Blur camera background', {
        cameraPath: blurred,
        originalCameraPath: cameraPath,
      }),
  );
}

/** Masks over private details: from places in the recording to the edited, framed video. */
export function privateTextMasks(
  tracks: PrivateTextTrack[],
  segments: MediaSegment[],
  frame: FrameSettings,
  sourceWidth: number,
  sourceHeight: number,
): MaskClip[] {
  const { canvasWidth, canvasHeight, mediaRect, cropRectPixels } = getFrameGeometry(
    frame,
    sourceWidth,
    sourceHeight,
  );
  const across = (x: number) =>
    (mediaRect.x +
      ((x * sourceWidth - cropRectPixels.x) / cropRectPixels.width) * mediaRect.width) /
    canvasWidth;
  const down = (y: number) =>
    (mediaRect.y +
      ((y * sourceHeight - cropRectPixels.y) / cropRectPixels.height) * mediaRect.height) /
    canvasHeight;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));

  return tracks.flatMap((track, i) => {
    const x = clamp(across(track.x));
    const y = clamp(down(track.y));
    const width = clamp(across(track.x + track.width)) - x;
    const height = clamp(down(track.y + track.height)) - y;
    // Cropped out of the picture.
    if (width <= 0 || height <= 0) {
      return [];
    }
    return sourceRangesToTimeline(segments, [track]).map(({ start, end }, part) => ({
      id: `mask-private-${Date.now()}-${i}-${part}`,
      start,
      end,
      x,
      y,
      width,
      height,
      // Solid: blurred text can sometimes be read back.
      type: 'solid' as const,
      blurAmount: 20,
      color: '#000000',
    }));
  });
}

export async function hidePrivateText(): Promise<void> {
  const recording = useStore.getState().recordingResult;
  if (!recording) {
    return;
  }
  await runJob(
    'private',
    async () => {
      const [tracks, source] = await Promise.all([
        window.forture.findPrivateText(recording.filePath),
        window.forture.probeExportSource(recording.filePath),
      ]);
      return { tracks, source };
    },
    (r) => r.filePath,
    ({ tracks, source }) => {
      const state = useStore.getState();
      const masks = privateTextMasks(
        tracks,
        state.mediaSegments,
        state.frame,
        source.width ?? recording.recordingArea.width,
        source.height ?? recording.recordingArea.height,
      );
      if (masks.length === 0) {
        toast.info(i18n.t('noPrivate', { ns: 'mask' }));
        return;
      }
      state.commitEdit('Hide private details', (s) => ({ maskClips: [...s.maskClips, ...masks] }));
      toast.success(i18n.t('foundPrivate', { ns: 'mask', n: masks.length }));
    },
  );
}
