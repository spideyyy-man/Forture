import type { RecordingResult } from '../../types/index';

type RecordingAudioSource = Pick<
  RecordingResult,
  | 'audioPath'
  | 'microphonePath'
  | 'systemAudioPath'
  | 'filePath'
  | 'hasEmbeddedAudio'
  | 'isImported'
>;

export function getTimelineAudioSourceGain(
  sourceId: TimelineAudioSource['id'],
  recording: Pick<RecordingResult, 'systemAudioVolume' | 'microphoneVolume'>,
  sourceCount: number,
): number {
  const configuredVolume =
    sourceId === 'system'
      ? (recording.systemAudioVolume ?? 100)
      : sourceId === 'microphone'
        ? (recording.microphoneVolume ?? 100)
        : 100;
  const normalizedVolume = Math.max(0, Math.min(100, configuredVolume)) / 100;
  return normalizedVolume / Math.max(1, sourceCount);
}

export interface TimelineAudioSource {
  id: 'system' | 'microphone' | 'legacy';
  path: string;
}

/**
 * Resolves the single source used by older timeline callers.
 * New multi-source recordings are handled by resolveTimelineAudioSources.
 */
export function resolveTimelineAudioPath(recording: RecordingAudioSource): string | null {
  if (recording.systemAudioPath) {
    return recording.systemAudioPath;
  }
  if (recording.microphonePath) {
    return recording.microphonePath;
  }
  if (recording.audioPath) {
    return recording.audioPath;
  }

  return recording.hasEmbeddedAudio ? recording.filePath : null;
}

/** Returns source media independently when available, with legacy fallbacks. */
export function resolveTimelineAudioSources(
  recording: RecordingAudioSource,
): TimelineAudioSource[] {
  const sources: TimelineAudioSource[] = [];

  if (recording.systemAudioPath) {
    sources.push({ id: 'system', path: recording.systemAudioPath });
  } else if (!recording.audioPath && recording.hasEmbeddedAudio && !recording.isImported) {
    // If extraction failed, decode the embedded desktop audio directly from the recording.
    sources.push({ id: 'system', path: recording.filePath });
  }
  if (recording.microphonePath) {
    sources.push({ id: 'microphone', path: recording.microphonePath });
  }

  if (sources.length > 0) {
    return sources;
  }

  const legacyPath =
    recording.audioPath ?? (recording.hasEmbeddedAudio ? recording.filePath : null);
  return legacyPath ? [{ id: 'legacy', path: legacyPath }] : [];
}

export function resolveAudioDecodeCandidates(recording: RecordingAudioSource): string[] {
  const timelineAudioPath = resolveTimelineAudioPath(recording);
  return Array.from(
    new Set(
      [timelineAudioPath, recording.filePath].filter((path): path is string => Boolean(path)),
    ),
  );
}
