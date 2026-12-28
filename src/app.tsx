import { useEffect, useRef, useState, type RefObject } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { WidgetLibrary } from './components/WidgetLibrary/WidgetLibrary';
import { Canvas } from './components/Canvas/Canvas';
import { TopNav } from './components/TopNav';
import { Sidebar } from './components/Sidebar';
import {
  ProjectPersistenceProvider,
  useProjectPersistence,
} from './components/ProjectPersistenceProvider';
import { Toaster } from 'sonner';
import { useStore } from './store';
import { getToastStyle, getToasterStyle, TOASTER_TOAST_CLASSNAMES } from './lib/toast';
import { FFmpegSetupModal } from './components/FFmpegSetupModal';
import { WhatsNewOnLaunch } from './components/WhatsNew/WhatsNewOnLaunch';
import { playShutterSound } from './lib/screenshot/shutter-sound';
import { createPngUrl } from './lib/screenshot/png';
import { ScreenshotEditor } from './components/ScreenshotEditor';
import { trackEvent } from './lib/analytics';
import { getAppendPlacement } from './lib/recording/appendPlacement';
import { useCopyRecording } from './hooks/useCopyRecording';
import { appendAudioTracks } from './lib/recording/appendAudioTracks';
import i18n from './i18n';

type AppShellProps = {
  videoRef: RefObject<HTMLVideoElement | null>;
  previewCanvasRef: RefObject<HTMLCanvasElement | null>;
};

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  return 'Unknown error';
}

/** A system notification, as the editor may be hidden. Clicking it opens the editor. */
function notify(body: string): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return;
  }
  const notification = new Notification('Forture', { body });
  notification.onclick = () => {
    window.forture.showMain();
    notification.close();
  };
}

const AppShell = ({ videoRef, previewCanvasRef }: AppShellProps) => {
  const { beginNewRecording, flushPendingSave } = useProjectPersistence();
  const copyRecording = useCopyRecording();
  const {
    setIsProcessing,
    setSavedProjects,
    setActiveWidget,
    incrementRecordingCount,
    loadRecordingSession,
    focusMode,
    isAppendMode,
    appendStartTime,
    appendRecordingSession,
    setProcessingSegment,
    recordingResult,
    screenshotCapture,
    openScreenshotEditor,
    closeScreenshotEditor,
  } = useStore(
    useShallow((s) => ({
      setIsProcessing: s.setIsProcessing,
      setSavedProjects: s.setSavedProjects,
      setActiveWidget: s.setActiveWidget,
      incrementRecordingCount: s.incrementRecordingCount,
      loadRecordingSession: s.loadRecordingSession,
      focusMode: s.focusMode,
      isAppendMode: s.isAppendMode,
      appendStartTime: s.appendStartTime,
      appendRecordingSession: s.appendRecordingSession,
      setProcessingSegment: s.setProcessingSegment,
      recordingResult: s.recordingResult,
      screenshotCapture: s.screenshotCapture,
      openScreenshotEditor: s.openScreenshotEditor,
      closeScreenshotEditor: s.closeScreenshotEditor,
    })),
  );

  const [ffmpegMissing, setFfmpegMissing] = useState(false);
  const [ffmpegChecked, setFfmpegChecked] = useState(false);

  useEffect(() => {
    trackEvent('app_opened');
    window.forture.getSettings().then((settings) => {
      const { name, email } = settings.profile;
      if (name || email) {
        window.forture.identifyUser({ name: name || undefined, email: email || undefined });
      }
      if (settings.language && settings.language !== i18n.language) {
        void i18n.changeLanguage(settings.language);
      }
    });
  }, []);

  useEffect(() => {
    window.forture
      .checkFFmpegStatus()
      .then(({ available }) => {
        if (!available) {
          setFfmpegMissing(true);
          trackEvent('ffmpeg_missing_shown');
        }
      })
      // Lets What's new open only once FFmpeg setup can no longer pop over it.
      .finally(() => setFfmpegChecked(true));
  }, []);

  useEffect(() => {
    return window.forture.onRecordingProcessing(() => {
      window.forture.writeDiagnosticLog('app.recording-processing.received');
      const state = useStore.getState();
      if (!state.isAppendMode) {
        state.setRecordingResult(null);
      }
      setIsProcessing(true);
    });
  }, [setIsProcessing]);

  useEffect(() => {
    return window.forture.onRecordingLoad(async ({ result, after }) => {
      window.forture.writeDiagnosticLog('app.recording-load.received', {
        duration: result.duration,
      });
      try {
        if (isAppendMode && recordingResult) {
          const existingDuration = recordingResult.duration;
          const appendTimelineStartPreview = appendStartTime ?? existingDuration;
          setProcessingSegment({
            timelineStart: appendTimelineStartPreview,
            timelineEnd: appendTimelineStartPreview + result.duration,
          });
          const placement = await getAppendPlacement(
            recordingResult.filePath,
            useStore.getState().frame,
            result.areaCrop,
            window.forture.probeExportSource,
          );
          const [mergedPath, mergedCameraPath] = await Promise.all([
            window.forture.concatRecordings(recordingResult.filePath, result.filePath, placement),
            recordingResult.cameraPath && result.cameraPath
              ? window.forture.concatRecordings(recordingResult.cameraPath, result.cameraPath)
              : Promise.resolve(result.cameraPath ?? recordingResult.cameraPath ?? undefined),
          ]);

          // Probe the actual merged file to get a frame-accurate source boundary.
          // existingDuration is a running sum of probed durations; each -r 30
          // re-encode can round by up to one frame (33 ms), and the error
          // accumulates across multiple append sessions.
          const [mergedProbe, mergedCameraProbe] = await Promise.all([
            window.forture.probeExportSource(mergedPath).catch(() => null),
            mergedCameraPath && recordingResult.cameraPath && result.cameraPath
              ? window.forture.probeExportSource(mergedCameraPath).catch(() => null)
              : Promise.resolve(null),
          ]);
          // Joining takes a while: build on the project as it is now, not as it was.
          const now = useStore.getState();
          if (now.recordingResult?.filePath !== recordingResult.filePath) {
            throw new Error(
              `Another project was opened while the recording was being added. The new recording is here: ${result.filePath}`,
            );
          }
          const { mediaSegments, cameraClips, cameraMediaSegments, camera } = now;
          const actualMergedDuration = mergedProbe?.duration ?? existingDuration + result.duration;
          const newSegmentSourceStart = actualMergedDuration - result.duration;

          const appendTimelineStart = appendStartTime ?? existingDuration;
          const newSegment = {
            id: `video-segment-append-${Date.now()}`,
            timelineStart: appendTimelineStart,
            timelineEnd: appendTimelineStart + result.duration,
            sourceStart: newSegmentSourceStart,
            sourceEnd: actualMergedDuration,
            videoEnabled: true as const,
            audioEnabled: true,
          };
          const mergedResult = {
            ...recordingResult,
            filePath: mergedPath,
            cameraPath: mergedCameraPath,
            // The untouched files cover the first recording only.
            originalMicrophonePath: undefined,
            originalAudioPath: undefined,
            originalCameraPath: undefined,
            duration: actualMergedDuration,
            // The video join only carries embedded sound; separate tracks are joined here.
            ...(await appendAudioTracks(
              recordingResult,
              result,
              newSegmentSourceStart,
              newSegment,
              window.forture.concatAudioTracks,
            )),
            mouseData: [
              ...recordingResult.mouseData,
              ...result.mouseData.map((e) => ({
                ...e,
                // Normalize from session-2 epoch time to session-1 epoch time,
                // then shift by existingDuration so events land at the correct
                // source-time range in the concatenated video.
                timestamp:
                  e.timestamp -
                  result.startTime +
                  recordingResult.startTime +
                  existingDuration * 1000,
              })),
            ],
          };
          const appendedEnd = appendTimelineStart + result.duration;
          const cameraRangeAlreadyCovered = cameraClips.some(
            (c) => c.start <= appendTimelineStart && c.end >= appendedEnd,
          );
          const nextCameraClips =
            result.cameraPath && !cameraRangeAlreadyCovered
              ? [
                  ...cameraClips,
                  {
                    id: `camera-append-${Date.now()}`,
                    start: appendTimelineStart,
                    end: appendedEnd,
                    x: camera.x,
                    y: camera.y,
                    size: camera.size,
                  },
                ]
              : cameraClips;

          // Build camera-specific media segments so camera source time is
          // resolved against the camera file, not the main video file.
          // When only one session has camera, the files are NOT concatenated,
          // so source offsets differ from the main video segments.
          let nextCameraMediaSegments = cameraMediaSegments;
          if (recordingResult.cameraPath && result.cameraPath) {
            // Both sessions had camera — files are concatenated. New camera
            // segment continues from where the existing camera file ends.
            const existingCameraSourceEnd =
              cameraMediaSegments.length > 0
                ? Math.max(...cameraMediaSegments.map((s) => s.sourceEnd))
                : existingDuration;
            const actualCameraMergedDuration =
              mergedCameraProbe?.duration ?? existingCameraSourceEnd + result.duration;
            nextCameraMediaSegments = [
              ...cameraMediaSegments,
              {
                id: `camera-segment-append-${Date.now()}`,
                timelineStart: appendTimelineStart,
                timelineEnd: appendedEnd,
                sourceStart: actualCameraMergedDuration - result.duration,
                sourceEnd: actualCameraMergedDuration,
                videoEnabled: true as const,
                audioEnabled: true,
              },
            ];
          } else if (result.cameraPath && !recordingResult.cameraPath) {
            // Only the new session has camera — camera file starts at 0.
            nextCameraMediaSegments = [
              {
                id: `camera-segment-append-${Date.now()}`,
                timelineStart: appendTimelineStart,
                timelineEnd: appendedEnd,
                sourceStart: 0,
                sourceEnd: result.duration,
                videoEnabled: true as const,
                audioEnabled: true,
              },
            ];
          }
          // If only the first session had camera (result.cameraPath is null),
          // cameraMediaSegments stays unchanged.

          appendRecordingSession(
            mergedResult,
            [...mediaSegments, newSegment],
            nextCameraClips,
            nextCameraMediaSegments,
          );
          trackEvent('recording_appended', {
            duration_seconds: Math.round(result.duration),
            total_duration_seconds: Math.round(existingDuration + result.duration),
          });
          window.forture.writeDiagnosticLog('app.recording-load.appended');
        } else {
          setIsProcessing(false);
          loadRecordingSession(result);
          incrementRecordingCount();
          setActiveWidget('video');
          const saved = await beginNewRecording();
          window.forture.writeDiagnosticLog('app.recording-load.saved', { saved });
          if (!saved) {
            // Never lose it quietly: show the editor, where it is still open.
            window.forture.showMain();
          } else if (after.copy) {
            notify(i18n.t('toolbar:copying'));
            try {
              await copyRecording();
              notify(i18n.t('toolbar:copied'));
            } catch (error) {
              window.forture.writeDiagnosticLog('app.recording-copy.failed', {
                message: getErrorMessage(error),
              });
              notify(i18n.t('toolbar:copyFailed'));
            }
          } else if (!after.open) {
            notify(i18n.t('toolbar:saved'));
          }
          window.forture.writeDiagnosticLog('app.recording-load.applied');
        }
        setIsProcessing(false);
      } catch (error) {
        const message = getErrorMessage(error);
        window.forture.writeDiagnosticLog('app.recording-load.failed', { message });
        setProcessingSegment(null);
        setIsProcessing(false);
        useStore.setState({ isAppendMode: false, appendStartTime: null });
        window.forture.systemWarning(
          `Failed to load the recording. Please check the Forture log file.\n${message}`,
        );
      }
    });
  }, [
    appendRecordingSession,
    appendStartTime,
    beginNewRecording,
    copyRecording,
    incrementRecordingCount,
    isAppendMode,
    loadRecordingSession,
    recordingResult,
    setActiveWidget,
    setIsProcessing,
    setProcessingSegment,
  ]);

  useEffect(() => {
    return window.forture.onRecordingFailed((message) => {
      window.forture.writeDiagnosticLog('app.recording-failed.received', { message });
      setIsProcessing(false);
      window.forture.systemWarning(message);
    });
  }, [setIsProcessing]);

  useEffect(() => {
    return window.forture.onImportTriggeredFromTray((result) => {
      // Save what is open before the imported video replaces it.
      void flushPendingSave().then((saved) => {
        if (!saved) {
          window.forture.systemWarning(i18n.t('timeline:saveFirst'));
          return;
        }
        loadRecordingSession(result);
        incrementRecordingCount();
        setActiveWidget('video');
        void beginNewRecording();
        trackEvent('video_imported', { source: 'tray' });
      });
    });
  }, [
    flushPendingSave,
    loadRecordingSession,
    incrementRecordingCount,
    setActiveWidget,
    beginNewRecording,
  ]);

  useEffect(() => {
    return window.forture.onScreenshotCaptured(({ png, ...capture }) => {
      // Same shutter as the preview's camera button. Played here, not in the
      // toolbar, because the toolbar window is gone by the time a capture lands.
      playShutterSound();
      openScreenshotEditor({ ...capture, imageUrl: createPngUrl(png) });
      trackEvent('screenshot_editor_opened', { kind: capture.kind });
    });
  }, [openScreenshotEditor]);

  useEffect(() => {
    window.forture.getProjects().then(setSavedProjects);
  }, [setSavedProjects]);

  return (
    <>
      <main className="flex flex-col h-screen overflow-hidden bg-sf-bg font-sans text-sf-primary">
        <TopNav onOpenFFmpegSetup={() => setFfmpegMissing(true)} />
        <div className="relative flex w-full flex-1 min-h-0 overflow-hidden">
          <Sidebar closed={focusMode}>
            <WidgetLibrary />
          </Sidebar>
          <Canvas videoRef={videoRef} canvasRef={previewCanvasRef} />
        </div>
      </main>
      {screenshotCapture && (
        <ScreenshotEditor
          key={screenshotCapture.imageUrl}
          capture={screenshotCapture}
          onClose={closeScreenshotEditor}
        />
      )}
      <Toaster
        theme="dark"
        richColors={false}
        position="top-center"
        offset={{ top: 16 }}
        mobileOffset={{ top: 16 }}
        visibleToasts={1}
        style={getToasterStyle()}
        toastOptions={{
          duration: 2200,
          style: getToastStyle(),
          classNames: TOASTER_TOAST_CLASSNAMES,
        }}
      />
      <FFmpegSetupModal open={ffmpegMissing} onReady={() => setFfmpegMissing(false)} />
      <WhatsNewOnLaunch deferred={!ffmpegChecked || ffmpegMissing} />
    </>
  );
};

const App = () => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);

  return (
    <ProjectPersistenceProvider videoRef={videoRef}>
      <AppShell videoRef={videoRef} previewCanvasRef={previewCanvasRef} />
    </ProjectPersistenceProvider>
  );
};

export default App;
