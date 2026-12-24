import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../store';
import { useProjectPersistence } from '../components/ProjectPersistenceProvider';
import { trackEvent } from '../lib/analytics';
import { getAppendPlacement } from '../lib/recording/appendPlacement';
import { appendAudioTracks } from '../lib/recording/appendAudioTracks';

export const useImportVideo = () => {
  const [isImporting, setIsImporting] = useState(false);
  const { beginNewRecording, flushPendingSave } = useProjectPersistence();
  const { t } = useTranslation('timeline');
  // A download outlives renders: save with what is unsaved when it ends, not when it began.
  const latestFlush = useRef(flushPendingSave);
  useEffect(() => {
    latestFlush.current = flushPendingSave;
  }, [flushPendingSave]);

  const {
    recordingResult,
    loadRecordingSession,
    appendRecordingSession,
    incrementRecordingCount,
    setActiveWidget,
    setProcessingSegment,
  } = useStore(
    useShallow((s) => ({
      recordingResult: s.recordingResult,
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
      const result = await window.forture.importVideo();
      if (!result) {
        return;
      }
      if (!(await latestFlush.current())) {
        throw new Error(t('saveFirst'));
      }
      loadRecordingSession(result);
      incrementRecordingCount();
      setActiveWidget('frame');
      beginNewRecording();
      trackEvent('video_imported', { source: 'new_project' });
    } catch (error) {
      // Cancelling returns null above, so this is a real failure.
      window.forture.systemWarning(
        `Could not import the video.\n${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setIsImporting(false);
    }
  }, [
    t,
    isImporting,
    loadRecordingSession,
    incrementRecordingCount,
    setActiveWidget,
    beginNewRecording,
  ]);

  /** Throws with a message the form can show. */
  const importFromYouTube = useCallback(
    async (url: string) => {
      const result = await window.forture.importFromYouTube(url);
      // A download takes a while: save what is open before replacing it.
      if (!result) {
        return;
      }
      if (!(await latestFlush.current())) {
        throw new Error(t('saveFirst'));
      }
      loadRecordingSession(result);
      incrementRecordingCount();
      setActiveWidget('frame');
      beginNewRecording();
      trackEvent('video_imported', { source: 'youtube' });
    },
    [t, loadRecordingSession, incrementRecordingCount, setActiveWidget, beginNewRecording],
  );

  const insertImportedClip = useCallback(
    async (insertTime: number) => {
      if (isImporting || !recordingResult) {
        return;
      }
      setIsImporting(true);
      try {
        const imported = await window.forture.importVideoForInsert();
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
          window.forture.probeExportSource,
        );
        const mergedPath = await window.forture.concatRecordings(
          recordingResult.filePath,
          imported.filePath,
          placement,
        );

        // Probe the actual merged file duration so sourceStart is frame-accurate.
        // existingDuration is a sum of probed durations and drifts from the real
        // frame-aligned boundary after each -r 30 re-encode.
        const mergedProbe = await window.forture.probeExportSource(mergedPath).catch(() => null);
        const actualMergedDuration =
          mergedProbe?.duration ?? recordingResult.duration + imported.duration;
        const sourceStart = actualMergedDuration - imported.duration;

        // Joining takes a while: build on the timeline as it is now, not as it was.
        const now = useStore.getState();
        if (now.recordingResult?.filePath !== recordingResult.filePath) {
          throw new Error('Another project was opened while the video was being added.');
        }
        const segments = now.mediaSegments;
        // Too long for the gap: go to the end rather than on top of other clips.
        const end = insertTime + imported.duration;
        const start = segments.some((s) => end > s.timelineStart && insertTime < s.timelineEnd)
          ? Math.max(0, ...segments.map((s) => s.timelineEnd))
          : insertTime;

        const newSegment = {
          id: `video-segment-insert-${Date.now()}`,
          timelineStart: start,
          timelineEnd: start + imported.duration,
          sourceStart,
          sourceEnd: actualMergedDuration,
          videoEnabled: true as const,
          audioEnabled: true,
          cursorEnabled: false as const,
        };

        const mergedResult = {
          ...now.recordingResult,
          filePath: mergedPath,
          duration: actualMergedDuration,
          ...(await appendAudioTracks(
            now.recordingResult,
            imported,
            sourceStart,
            newSegment,
            window.forture.concatAudioTracks,
          )),
        };

        appendRecordingSession(mergedResult, [...useStore.getState().mediaSegments, newSegment]);
        trackEvent('video_imported', { source: 'insert_clip' });
      } catch (error) {
        // Cancelling returns null above, so this is a real failure; the project is unchanged.
        window.forture.systemWarning(
          `Could not insert the video. Your recording is unchanged.\n${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        setIsImporting(false);
        setProcessingSegment(null);
      }
    },
    [isImporting, recordingResult, appendRecordingSession, setProcessingSegment],
  );

  return { isImporting, importAsNewProject, importFromYouTube, insertImportedClip };
};
