import type { AudioTrackPart, RecordingResult } from '../../types';
import type { MediaSegment } from '../../types/timeline';
import { createAudioTimelineClips } from '../audioTimelineClips';
import { resolveTimelineAudioSources } from './audioSource';

/**
 * Carries the separate mic and system tracks over when a second video is joined to the
 * first. Returns the fields to apply to the merged result, or nothing when both only have
 * sound inside their video (the video join already covers that).
 */
export async function appendAudioTracks(
  first: RecordingResult,
  second: RecordingResult,
  /** Where `second` starts in the merged video, in seconds. */
  firstDuration: number,
  newSegment: MediaSegment,
  concat: (parts: AudioTrackPart[]) => Promise<string>,
): Promise<Partial<RecordingResult>> {
  const sessions = [first, second];
  if (!sessions.some((s) => s.microphonePath || s.systemAudioPath || s.audioPath)) {
    return {};
  }
  const durations = [firstDuration, second.duration];
  const paths = sessions.map((session) => {
    const sources = resolveTimelineAudioSources(session);
    return {
      system: sources.find((source) => source.id !== 'microphone')?.path,
      microphone: sources.find((source) => source.id === 'microphone')?.path,
    };
  });
  // The first mic's start offset is kept (not padded in), so edited clips stay valid.
  const offset = paths[0].microphone ? (first.microphoneStartOffsetSeconds ?? 0) : 0;
  const join = (track: 'system' | 'microphone') => {
    if (!paths.some((p) => p[track])) {
      return undefined;
    }
    return concat(
      sessions.map((session, i) => {
        const path = paths[i][track];
        const mic = track === 'microphone';
        return {
          path,
          durationSeconds: durations[i] - (mic && i === 0 ? offset : 0),
          delaySeconds: mic && i === 1 ? (session.microphoneStartOffsetSeconds ?? 0) : 0,
          fromVideo: path === session.filePath,
        };
      }),
    );
  };
  const [systemAudioPath, microphonePath] = await Promise.all([join('system'), join('microphone')]);

  const edited = first.audioTimelineClips;
  return {
    systemAudioPath,
    microphonePath,
    microphoneStartOffsetSeconds: microphonePath ? offset : undefined,
    audioPath: undefined,
    hasEmbeddedAudio: Boolean(systemAudioPath),
    ...(edited && {
      audioTimelineClips: {
        ...(edited.systemAudio && {
          systemAudio: [
            ...edited.systemAudio,
            ...createAudioTimelineClips([newSegment], 'systemAudio'),
          ],
        }),
        ...(edited.microphone && {
          microphone: [
            ...edited.microphone,
            ...createAudioTimelineClips([newSegment], 'microphone', offset),
          ],
        }),
      },
    }),
  };
}
