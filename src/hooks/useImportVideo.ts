import { useCallback, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../store';
import { useProjectPersistence } from '../components/ProjectPersistenceProvider';
import { trackEvent } from '../lib/analytics';
import { getAppendPlacement } from '../lib/recording/appendPlacement';
import { appendAudioTracks } from '../lib/recording/appendAudioTracks';

export const useImportVideo = () => {
  const [isImporting, setIsImporting] = useState(false);
  const { beginNewRecording } = useProjectPersistence();

  const {
    recordingResult,
    mediaSegments,
    loadRecordingSession,
    appendRecordingSession,
    incrementRecordingCount,
    setActiveWidget,
    setProcessingSegment,
  } = useStore(
    useShallow((s) => ({
      recordingResult: s.recordingResult,
      mediaSegments: s.mediaSegments,
      loadRecordingSession: s.loadRecordingSession,
      appendRecordingSession: s.appendRecordingSession,
      incrementRecordingCount: s.incrementRecordingCount,
      setActiveWidget: s.setActiveWidget,
      setProcessingSegment: s.setProcessingSegment,
    })),
  );

  const importAsNewProject = useCallback(async () => {
    if (isImporting) {
      return;
    }
    setIsImporting(true);
    try {
      const result = await window.framewright.importVideo();
      if (!result) {
        return;
      }
      loadRecordingSession(result);
      incrementRecordingCount();
      setActiveWidget('frame');
      beginNewRecording();
      trackEvent('video_imported', { source: 'new_project' });
    } catch {
      // dialog cancelled or probe failed — silent
    } finally {
      setIsImporting(false);
    }
  }, [
    isImporting,
    loadRecordingSession,
    incrementRecordingCount,
    setActiveWidget,
    beginNewRecording,
  ]);

  const insertImportedClip = useCallback(
    async (insertTime: number) => {
      if (isImporting || !recordingResult) {
        return;
      }
      setIsImporting(true);
      try {
        const imported = await window.framewright.importVideoForInsert();
        if (!imported) {
          return;
        }

        setProcessingSegment({
          timelineStart: insertTime,
          timelineEnd: insertTime + imported.duration,
        });

        const placement = await getAppendPlacement(
          recordingResult.filePath,
          useStore.getState().frame,
          undefined,
          window.framewright.probeExportSource,
        );
        const mergedPath = await window.framewright.concatRecordings(
          recordingResult.filePath,
          imported.filePath,
          placement,
        );

        // Probe the actual merged file duration so sourceStart is frame-accurate.
        // existingDuration is a sum of probed durations and drifts from the real
        // frame-aligned boundary after each -r 30 re-encode.
        const mergedProbe = await window.framewright
          .probeExportSource(mergedPath)
          .catch(() => null);
        const actualMergedDuration =
          mergedProbe?.duration ?? recordingResult.duration + imported.duration;
        const sourceStart = actualMergedDuration - imported.duration;

        const newSegment = {
          id: `video-segment-insert-${Date.now()}`,
          timelineStart: insertTime,
          timelineEnd: insertTime + imported.duration,
          sourceStart,
          sourceEnd: actualMergedDuration,
          videoEnabled: true as const,
          audioEnabled: true,
          cursorEnabled: false as const,
        };

        const mergedResult = {
          ...recordingResult,
          filePath: mergedPath,
          duration: actualMergedDuration,
          ...(await appendAudioTracks(
            recordingResult,
            imported,
            sourceStart,
            newSegment,
            window.framewright.concatAudioTracks,
          )),
        };

        appendRecordingSession(mergedResult, [...mediaSegments, newSegment]);
        trackEvent('video_imported', { source: 'insert_clip' });
      } catch (error) {
        // Cancelling returns null above, so this is a real failure; the project is unchanged.
        window.framewright.systemWarning(
          `Could not insert the video. Your recording is unchanged.\n${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        setIsImporting(false);
        setProcessingSegment(null);
      }
    },
    [isImporting, recordingResult, mediaSegments, appendRecordingSession, setProcessingSegment],
  );

  return { isImporting, importAsNewProject, insertImportedClip };
};
