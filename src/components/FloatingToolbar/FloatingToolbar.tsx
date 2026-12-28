import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useEffectEvent,
  useMemo,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence, useDragControls, useReducedMotion } from 'framer-motion';
import { ChevronDown } from 'lucide-react';
import {
  IconX,
  IconHome,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconDeviceDesktop,
  IconAppWindow,
  IconCheck,
  IconVideo,
  IconVideoOff,
  IconTrash,
  IconCopy,
  IconDeviceFloppy,
  IconZoom,
  IconMoreVertical,
  IconScript,
  IconCrop,
  IconScrollDown,
  IconCamera,
  IconMicrophone,
  IconMicrophoneOff,
} from 'src/lib/icons';
import { trackEvent } from 'src/lib/analytics';
import {
  WAYLAND_PICKED_SCREEN_ID,
  WAYLAND_PICKED_WINDOW_ID,
} from 'src/lib/recording/waylandPicker';
import { grabStreamStill } from 'src/lib/recording/streamStill';
import { cn } from 'src/lib/utils';
import { formatShortcut } from 'src/lib/captureShortcuts';
import { useRecordingHealth } from './_components/useRecordingHealth';
import { readableErrorMessage } from 'src/lib/ipcError';
import {
  Button,
  DropdownMenu,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../../lib/ui';
import type {
  AfterRecording,
  DesktopSource,
  DisplayPickerPurpose,
  CursorEvent,
  CaptureBackend,
  SystemAudioSupport,
  ToolbarLayout,
  ToolbarShapeRect,
  ScreenshotCaptureRequest,
  RegisteredCaptureShortcuts,
  RecordingCaptureSource,
  SelectedArea,
} from '../../types/index';
import { displaySurfaceOf } from '../../lib/recording/captureSource';
import { FloatingToolbarMic } from './_components/FloatingToolbarMic';
import { itemCls } from './_components/itemCls';
import { getSystemAudioNoticeKey } from '../../lib/recording/systemAudio';
import { FloatingToolbarMenuEmptyState } from './_components/FloatingToolbarMenuEmptyState';

type SourceTab = 'display' | 'window' | 'area';
type RecordState = 'idle' | 'countdown' | 'recording' | 'paused';

// Finishing the file takes longer the longer the recording is, and giving up loses it.
const VIDEO_STOP_TIMEOUT_MS = 10 * 60 * 1000;
const MIC_STOP_TIMEOUT_MS = 5000;
const CAMERA_STOP_TIMEOUT_MS = 7000;
const AUDIO_MERGE_TIMEOUT_MS = 5 * 60 * 1000;
const CAMERA_CAPTURE_BITRATE = 4_000_000;

// Linux: setIgnoreMouseEvents' `forward` option is unsupported, so a
// click-through window would never receive the mouse events the hover
// detection below relies on. Instead the window's input region (X11 shape) is
// restricted to the toolbar rects, which the renderer measures and reports —
// hovering the toolbar expands the shape to the full window (the same
// "interactive" state macOS/Windows use) and leaving shrinks it back.
const IS_LINUX = navigator.platform.startsWith('Linux');
const IS_MAC = navigator.platform.startsWith('Mac');
const SHAPE_MEASURE_INTERVAL_MS = 200;
// Keeps drop shadows and hover affordances inside the drawable region while
// the shape is shrunken. Tooltips and menus only appear in the hovered
// full-window state, so they need no extra padding.
const SHAPE_PAD = 24;
// 'window' layout (native Wayland): room around the pill for its shadow and the drag handle.
const WINDOW_PAD = 24;

// Prefer hardware-accelerated H.264 over software VP8/VP9 for camera recording.
// On Apple Silicon, H.264 is encoded by VideoToolbox; VP8 is pure CPU (libvpx).
const CAMERA_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1',
  'video/webm;codecs=h264',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
];

function chooseCameraRecorderOptions(): MediaRecorderOptions {
  const mimeType = CAMERA_MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m));
  return mimeType
    ? { mimeType, videoBitsPerSecond: CAMERA_CAPTURE_BITRATE }
    : { videoBitsPerSecond: CAMERA_CAPTURE_BITRATE };
}

interface RecorderChunkQueue {
  append(blob: Blob): boolean;
  finish(): Promise<string>;
  abort(): Promise<void>;
}

const MAX_PENDING_RECORDING_BYTES = 32 * 1024 * 1024;

/**
 * Serializes MediaRecorder chunks into a main-process file writer.
 * The pending-byte cap prevents a slow disk from recreating an unbounded
 * renderer-side queue.
 */
function createRecorderChunkQueue(
  sessionId: string,
  label: string,
  onPartial: () => void,
): RecorderChunkQueue {
  let writeQueue: Promise<void> = Promise.resolve();
  let pendingBytes = 0;
  let failure: Error | null = null;

  return {
    append(blob) {
      if (failure) {
        return false;
      }
      if (pendingBytes + blob.size > MAX_PENDING_RECORDING_BYTES) {
        failure = new Error(`${label} recording writer exceeded its 32 MB pending-data limit.`);
        return false;
      }

      pendingBytes += blob.size;
      const operation = writeQueue.then(async () => {
        if (failure) {
          return;
        }
        await window.forture.appendRecordingStream(sessionId, await blob.arrayBuffer());
      });
      writeQueue = operation
        .catch((error: unknown) => {
          failure ??= error instanceof Error ? error : new Error(String(error));
        })
        .finally(() => {
          pendingBytes -= blob.size;
        });
      return true;
    },
    async finish() {
      await writeQueue;
      if (!failure) {
        return window.forture.finishRecordingStream(sessionId);
      }
      // Keep whatever reached the disk; only give up when nothing did.
      let partial: string;
      try {
        partial = await window.forture.finishRecordingStream(sessionId);
      } catch {
        await window.forture.abortRecordingStream(sessionId);
        throw failure;
      }
      onPartial();
      return partial;
    },
    async abort() {
      failure ??= new Error(`${label} recording stream was aborted.`);
      await window.forture.abortRecordingStream(sessionId);
      await writeQueue;
    },
  };
}

const Divider = () => {
  return <div className="h-6 w-px bg-sf-border-lt" />;
};

/**
 * One spring drives every part of the Video ↔ Screenshot switch, so the pill,
 * the collapsing controls and the shutter move as one gesture. A spring rather
 * than a fixed curve keeps it smooth when the switch is flicked mid-animation;
 * a small bounce gives it life without a wobble.
 */
const MODE_SPRING = { type: 'spring', visualDuration: 0.3, bounce: 0.12 } as const;
/** Content fades lead the spring so nothing is seen squeezing. */
const MODE_FADE = { duration: 0.18, ease: [0.32, 0.72, 0, 1] } as const;
const INSTANT = { duration: 0 } as const;
/** Set once a recording has started: the keyboard hint has done its job. */
const HINT_DONE_KEY = 'sf:toolbar-hint-done';
const CLICK_ZOOM_KEY = 'sf:click-zoom';

function formatTime(secs: number): string {
  const m = String(Math.floor(secs / 60)).padStart(2, '0');
  const s = String(secs % 60).padStart(2, '0');
  return `${m}:${s}`;
}

/** An icon with its name always under it: nobody should have to hover to learn what it does. */
const ItemLabel = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
  <>
    <span className="relative z-10 flex h-[18px] items-center">{icon}</span>
    <span className="relative z-10 text-2xs leading-none font-medium">{children}</span>
  </>
);

function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function getErrorMessage(err: unknown): string {
  return readableErrorMessage(err, 'Could not finish the recording. Please try again.');
}

function logToolbarDiagnostic(scope: string, payload?: unknown): void {
  window.forture.writeDiagnosticLog(scope, payload);
}

function resolveSourceIdForTab(
  tab: SourceTab,
  selectedSource: DesktopSource | null,
  sources: DesktopSource[],
  /** The screen source of the monitor picked on its overlay, when several are attached. */
  chosenScreenId: string | null = null,
): string | null {
  if (tab === 'display') {
    return (
      chosenScreenId ??
      (selectedSource?.id?.startsWith('screen') ? selectedSource.id : null) ??
      sources.find((source) => source.id.startsWith('screen'))?.id ??
      'screen:0'
    );
  }

  if (tab === 'window') {
    return selectedSource?.id ?? null;
  }

  if (tab === 'area') {
    return sources.find((source) => source.id.startsWith('screen'))?.id ?? 'screen:0';
  }

  return null;
}

function pauseMediaRecorder(recorder: MediaRecorder | null, label: string): void {
  if (!recorder || recorder.state !== 'recording') {
    return;
  }

  try {
    recorder.pause();
  } catch (error) {
    console.warn(`[${label}] failed to pause recorder:`, error);
  }
}

function resumeMediaRecorder(recorder: MediaRecorder | null, label: string): void {
  if (!recorder || recorder.state !== 'paused') {
    return;
  }

  try {
    recorder.resume();
  } catch (error) {
    console.warn(`[${label}] failed to resume recorder:`, error);
  }
}

const IRRELEVANT_WINDOW_NAME_PATTERNS = [
  /^gesture overlay$/i,
  /^gesture blocking overlay$/i,
  /^app icon overlay$/i,
  /^window overlay$/i,
  /^app icon window$/i,
  /^window gesture icon$/i,
  /^window gesture overlay$/i,
  /^forturetoolbar$/i,
];
const IRRELEVANT_WINDOW_APP_NAME_PATTERNS = [/^forture$/i, /^forturecapture$/i];

function cleanSourceText(value: string | undefined | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function getWindowSourcePrimaryLabel(source: DesktopSource): string {
  return cleanSourceText(source.appName) ?? cleanSourceText(source.name) ?? 'Window';
}

function getWindowSourceTitle(source: DesktopSource): string | null {
  return cleanSourceText(source.windowTitle) ?? cleanSourceText(source.name);
}

function focusDesktopSourceWindow(source: DesktopSource | null): void {
  if (!source?.id.startsWith('window')) {
    return;
  }

  window.forture.focusWindow({
    appName: cleanSourceText(source.appName) ?? undefined,
    windowTitle: getWindowSourceTitle(source) ?? undefined,
    sourceId: source.id,
  });
}

function getWindowSourceSubtitle(
  source: DesktopSource,
  duplicatePrimaryLabelCounts: Map<string, number>,
): string | null {
  const primaryLabel = getWindowSourcePrimaryLabel(source);
  const windowTitle = getWindowSourceTitle(source);
  const duplicateCount = duplicatePrimaryLabelCounts.get(primaryLabel) ?? 0;

  if (!windowTitle || windowTitle === primaryLabel) {
    return null;
  }

  return duplicateCount > 1 ? windowTitle : null;
}

function isRelevantWindowSource(source: DesktopSource): boolean {
  if (!source.id.startsWith('window')) {
    return false;
  }

  const appName = cleanSourceText(source.appName);
  const rawName = cleanSourceText(source.name);
  const windowTitle = getWindowSourceTitle(source);

  if (appName && IRRELEVANT_WINDOW_APP_NAME_PATTERNS.some((pattern) => pattern.test(appName))) {
    return false;
  }

  return ![rawName, windowTitle].some((value) =>
    value ? IRRELEVANT_WINDOW_NAME_PATTERNS.some((pattern) => pattern.test(value)) : false,
  );
}

function getWindowSourceRelevance(source: DesktopSource): number {
  let score = 0;
  const primaryLabel = getWindowSourcePrimaryLabel(source);
  const windowTitle = getWindowSourceTitle(source);

  if (source.appIcon) {
    score += 4;
  }

  if (source.appName) {
    score += 3;
  }

  if (source.thumbnail) {
    score += 2;
  }

  if (primaryLabel.length > 0) {
    score += 1;
  }

  if (windowTitle && /^(window|untitled)$/i.test(windowTitle)) {
    score -= 1;
  }

  return score;
}

/** A global shortcut beside a tooltip label, styled like the editor's hotkey hints. */
const ShortcutHint = ({ accelerator }: { accelerator?: string }) =>
  accelerator ? (
    <span className="ml-1 text-sf-muted">{formatShortcut(accelerator, IS_MAC)}</span>
  ) : null;

export const FloatingToolbar = () => {
  const { t } = useTranslation('toolbar');
  const warnPartial = () => window.forture.systemWarning(t('recordingPartial'));
  const [tab, setTab] = useState<SourceTab>('display');
  // One source picker serves both: Video records it, Screenshot grabs a still.
  const [captureMode, setCaptureMode] = useState<'video' | 'photo'>('video');
  // Global shortcuts that registered, named in the tooltips so people find them.
  const [captureShortcuts, setCaptureShortcuts] = useState<RegisteredCaptureShortcuts>({});
  const reduceMotion = useReducedMotion();
  const modeSpring = reduceMotion ? INSTANT : MODE_SPRING;
  const modeFade = reduceMotion ? INSTANT : MODE_FADE;
  const [recordState, setRecordState] = useState<RecordState>('idle');
  // Before the countdown (append mode, permissions, area) and after Stop
  // (saving, handing the recording to the editor) the toolbar is still busy.
  // A count, so a second Record click can't end the first one's preparation.
  const [preparingRecordings, setPreparingRecordings] = useState(0);
  // Wayland: set from a Record or Area click until its countdown starts or it is cancelled
  // (share dialog, area drawing included), so a second click cannot open another dialog.
  const pickingShareRef = useRef(false);
  // Linux: whether recording uses the share dialog is asked on mount; until it answers, Record
  // and Area wait, or a click could skip the guard above. macOS and Windows never wait.
  const captureBackendKnownRef = useRef(!navigator.platform.startsWith('Linux'));
  const [isSavingRecording, setIsSavingRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [countdown, setCountdown] = useState(3);
  const [sources, setSources] = useState<DesktopSource[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [selectedSource, setSelectedSource] = useState<DesktopSource | null>(null);
  const [excludedWindowTitles, setExcludedWindowTitles] = useState<string[]>([]);
  // Several monitors (macOS, Windows, X11): Record and Screenshot ask which one, on an overlay
  // over each. Wayland asks in the system share dialog instead.
  /** The display picked for the recording about to start. */
  const recordDisplayIdRef = useRef<number | null>(null);
  const [micEnabled, setMicEnabled] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string | null>(null);
  const [micLoading, setMicLoading] = useState(false);
  const [systemAudioSupport, setSystemAudioSupport] = useState<SystemAudioSupport | null>(null);
  const systemAudioNoticeKey = getSystemAudioNoticeKey(systemAudioSupport);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null);
  const [cameraLoading, setCameraLoading] = useState(false);
  const [windowMenuOpen, setWindowMenuOpen] = useState(false);
  const [micMenuOpen, setMicMenuOpen] = useState(false);
  const [cameraMenuOpen, setCameraMenuOpen] = useState(false);
  const [discardConfirming, setDiscardConfirming] = useState(false);
  // Stop was pressed: the bar offers what to do with the recording. Pause alone does not.
  const [stopChoices, setStopChoices] = useState(false);
  const [clickZoom, setClickZoom] = useState(() => localStorage.getItem(CLICK_ZOOM_KEY) !== 'off');
  // "Start + open app": the editor opens when this recording stops.
  const openAfterRef = useRef(false);
  const [teleprompterOpen, setTeleprompterOpen] = useState(false);
  const [teleprompterLoading, setTeleprompterLoading] = useState(false);
  const teleprompterLoadingRef = useRef(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [isAppendMode, setIsAppendMode] = useState(false);
  const [sceneOverlayOpen, setSceneOverlayOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [selectedArea, setSelectedArea] = useState<SelectedArea | null>(null);
  const [showHint] = useState(() => localStorage.getItem(HINT_DONE_KEY) === null);

  // Again on focus: on Windows this page is loaded well before it is shown.
  useEffect(() => {
    const refresh = () => void window.forture.getAppendMode().then(setIsAppendMode);
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  useEffect(() => {
    window.forture
      .getCaptureShortcuts()
      .then(setCaptureShortcuts)
      .catch(() => undefined);
    return window.forture.onVideoModeRequested(() => handleRecordShortcut());
  }, []);

  // From the Record click until the recording reaches the editor, a shortcut
  // screenshot would close this toolbar mid-flow, so it waits.
  useEffect(() => {
    window.forture.setToolbarRecording(
      recordState !== 'idle' || preparingRecordings > 0 || isSavingRecording,
    );
  }, [recordState, preparingRecordings, isSavingRecording]);
  useEffect(() => () => window.forture.setToolbarRecording(false), []);

  useEffect(() => {
    const unsubReady = window.forture.onTeleprompterReady(() => {
      teleprompterLoadingRef.current = false;
      setTeleprompterOpen(true);
      setTeleprompterLoading(false);
      setMoreMenuOpen(false);
    });
    const unsubClosed = window.forture.onTeleprompterClosed(() => {
      teleprompterLoadingRef.current = false;
      setTeleprompterOpen(false);
      setTeleprompterLoading(false);
    });
    return () => {
      unsubReady();
      unsubClosed();
    };
  }, []);

  useEffect(() => {
    const unsubReady = window.forture.onSceneOverlayReady(() => setSceneOverlayOpen(true));
    const unsubClosed = window.forture.onSceneOverlayClosed(() => setSceneOverlayOpen(false));
    return () => {
      unsubReady();
      unsubClosed();
    };
  }, []);

  const startTimeRef = useRef(0);
  const microphoneStartedAtRef = useRef<number | null>(null);
  // What this recording captures, kept for its window bar (RecordingResult.captureSource).
  const captureSourceRef = useRef<RecordingCaptureSource | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioCaptureQueueRef = useRef<RecorderChunkQueue | null>(null);
  const analyserTimerRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recordStateRef = useRef<RecordState>('idle');
  // The recorded display went away while startRecording was still in flight.
  const sourceLostDuringStartRef = useRef(false);
  const lostReasonRef = useRef<string>();
  // Wayland: from the countdown's end until startRecording() settles, and whether the picked
  // share was ended from the system meanwhile (the start then stops right after, or fails quietly).
  const startingRecordingRef = useRef(false);
  const stopInProgressRef = useRef(false);
  const shareEndedDuringStartRef = useRef(false);
  const micLevelRef = useRef(0);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const cameraRecorderRef = useRef<MediaRecorder | null>(null);
  const cameraCaptureQueueRef = useRef<RecorderChunkQueue | null>(null);
  // Wayland (Linux): the toolbar records the screen itself from the PipeWire
  // portal stream — the main process can't grab the screen on Wayland.
  const captureBackendRef = useRef<CaptureBackend>('native');
  // Wayland's portal backend: windows are picked in the system share dialog, not listed here.
  const [portalCapture, setPortalCapture] = useState(false);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenRecorderRef = useRef<MediaRecorder | null>(null);
  const screenCaptureQueueRef = useRef<RecorderChunkQueue | null>(null);
  const [screenTrack, setScreenTrack] = useState<MediaStreamTrack | null>(null);
  // Wayland: the screen picked through the capture helper, which records it without the system
  // pointer (the editor draws the cursor). Chromium's share is the fallback, and is used for windows.
  const helperShareRef = useRef(false);
  const toolbarRootRef = useRef<HTMLDivElement | null>(null);
  const toolbarInteractiveRef = useRef<boolean | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragControls = useDragControls();
  // How this window is laid out (electron/modules/app/toolbar-layout.ts). macOS and Windows are
  // always the full-screen overlay; on Linux, native Wayland gets a window that is just the
  // toolbar, so ask the main process before drawing.
  const [layout, setLayout] = useState<ToolbarLayout | null>(() =>
    navigator.platform.startsWith('Linux') ? null : 'overlay',
  );
  useEffect(() => {
    if (layout !== null) {
      return;
    }
    let live = true;
    window.forture
      .getToolbarLayout()
      .then((next) => live && setLayout(next))
      .catch(() => live && setLayout('overlay'));
    return () => {
      live = false;
    };
  }, [layout]);
  const asWindow = layout === 'window';
  // As a window it only grows downward (Wayland keeps its top-left where the user put it), so its
  // menus and tooltips open below the pill and never flip up out of the window.
  const popSide = asWindow ? 'bottom' : 'top';
  const toolbarWrapperRef = useRef<HTMLDivElement | null>(null);

  const windowSources = useMemo(
    () =>
      sources.filter(isRelevantWindowSource).sort((a, b) => {
        const relevanceDelta = getWindowSourceRelevance(b) - getWindowSourceRelevance(a);
        if (relevanceDelta !== 0) {
          return relevanceDelta;
        }
        return getWindowSourcePrimaryLabel(a).localeCompare(getWindowSourcePrimaryLabel(b));
      }),
    [sources],
  );

  /**
   * Several monitors: covers each with an overlay to click the one to capture. Its id; null when
   * cancelled; undefined when there is nothing to pick (one monitor, or Wayland). The displays are
   * read now (cheap: nothing is captured), as a monitor may have been plugged in or out since the
   * toolbar opened.
   */
  const pickDisplayToCapture = async (
    purpose: DisplayPickerPurpose,
  ): Promise<number | null | undefined> => {
    if (captureBackendRef.current === 'wayland-portal') {
      return undefined;
    }
    const displays = await window.forture.getDisplays().catch(() => []);
    if (displays.length < 2) {
      return undefined;
    }
    try {
      return await window.forture.pickDisplay(purpose);
    } catch (err) {
      console.error('[display] the display picker failed:', err);
      return null;
    }
  };

  /**
   * The screen source that shows a picked display. Null when one was picked but no screen shows
   * it any more (unplugged during the countdown, or Screen Recording revoked): the capture then
   * stops rather than fall back to another monitor. Undefined when no display was picked, where
   * the usual source applies.
   */
  const resolveScreenSourceIdForDisplay = async (
    displayId: number | null | undefined,
  ): Promise<string | null | undefined> => {
    if (displayId === null || displayId === undefined) {
      return undefined;
    }
    const sourceId = await window.forture.getScreenSourceForDisplay(displayId).catch(() => null);
    logToolbarDiagnostic('toolbar.display.resolved', { displayId, sourceId });
    return sourceId;
  };

  useEffect(() => {
    const availableTitles = new Set(
      windowSources.map((source) => source.windowTitle ?? source.name),
    );
    setExcludedWindowTitles((current) => current.filter((title) => availableTitles.has(title)));
  }, [windowSources]);

  const duplicateWindowAppCounts = useMemo(
    () =>
      windowSources.reduce((counts, source) => {
        const label = getWindowSourcePrimaryLabel(source);
        counts.set(label, (counts.get(label) ?? 0) + 1);
        return counts;
      }, new Map<string, number>()),
    [windowSources],
  );

  /** Stop pauses and offers what to do next. On Linux the toolbar is hidden by then: it just stops. */
  const requestStop = () => {
    if (stopChoices || IS_LINUX) {
      void handleStop();
      return;
    }
    if (recordState === 'recording') {
      handlePause();
    }
    setStopChoices(true);
  };

  /** The record shortcut, pressed with the toolbar already open: start, then stop, then save. */
  const handleRecordShortcut = useEffectEvent(() => {
    if (recordState === 'recording' || recordState === 'paused') {
      requestStop();
      return;
    }
    if (recordState !== 'idle' || preparingRecordings > 0 || isSavingRecording) {
      return;
    }
    setCaptureMode('video');
    openAfterRef.current = false;
    if (tab === 'window' && !selectedSource && !portalCapture) {
      window.forture.systemWarning(t('chooseWindow'));
      return;
    }
    void handleRecordClick();
  });

  const handleEscape = useEffectEvent((event: KeyboardEvent) => {
    // An open menu or tooltip closes itself first and marks the key as used.
    if (event.key !== 'Escape' || event.defaultPrevented || overlayActive) {
      return;
    }
    if (discardConfirming) {
      setDiscardConfirming(false);
    } else if (recordState === 'countdown') {
      cancelCountdown();
    } else if (recordState === 'idle' && preparingRecordings === 0 && !isSavingRecording) {
      window.forture.minimizeToDock();
    }
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleEscape(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  /** Left and Right walk the controls, as in any toolbar. */
  const handleArrowKeys = (event: ReactKeyboardEvent) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0 || overlayActive) {
      return;
    }
    const buttons = [
      ...(toolbarRootRef.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []),
    ];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at !== -1) {
      event.preventDefault();
      buttons.at((at + step) % buttons.length)?.focus();
    }
  };

  const handleStartEvent = useEffectEvent(() => {
    void handleStart();
  });

  const handleStopEvent = useEffectEvent(() => {
    void handleStop();
  });

  useEffect(() => {
    if (!selectedSource) {
      return;
    }

    const nextSelectedSource =
      windowSources.find((source) => source.id === selectedSource.id) ?? null;

    if (!nextSelectedSource) {
      setSelectedSource(null);
      return;
    }

    if (
      nextSelectedSource.name !== selectedSource.name ||
      nextSelectedSource.thumbnail !== selectedSource.thumbnail ||
      nextSelectedSource.appIcon !== selectedSource.appIcon ||
      nextSelectedSource.appName !== selectedSource.appName ||
      nextSelectedSource.windowTitle !== selectedSource.windowTitle
    ) {
      setSelectedSource(nextSelectedSource);
    }
  }, [selectedSource, windowSources]);

  useEffect(() => {
    recordStateRef.current = recordState;
  }, [recordState]);

  useEffect(() => {
    window.forture
      .getCaptureBackend()
      .then((backend) => {
        captureBackendRef.current = backend;
        setPortalCapture(backend === 'wayland-portal');
      })
      .catch((err) => {
        console.error('[recording] could not resolve capture backend:', err);
      })
      .finally(() => {
        captureBackendKnownRef.current = true;
      });
    window.forture
      .getSystemAudioSupport()
      .then(setSystemAudioSupport)
      .catch((err) => {
        console.error('[recording] could not resolve system audio support:', err);
      });
  }, []);

  useEffect(() => {
    if (recordState === 'idle' && micEnabled) {
      setMicLevel(micLevelRef.current);
    }
  }, [micEnabled, recordState]);

  const stopAnalyserLoop = useCallback(() => {
    if (analyserTimerRef.current !== null) {
      window.clearInterval(analyserTimerRef.current);
      analyserTimerRef.current = null;
    }
    audioCtxRef.current?.close().catch(() => {
      /* swallow close errors */
    });
    audioCtxRef.current = null;
    micLevelRef.current = 0;
    setMicLevel(0);
  }, []);

  const startAnalyserLoop = useCallback(
    (stream: MediaStream) => {
      stopAnalyserLoop();

      const audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.85;
      source.connect(analyser);

      audioCtxRef.current = audioCtx;
      const data = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        // The meter is only on the bar before recording.
        if (recordStateRef.current !== 'idle') {
          return;
        }
        analyser.getByteFrequencyData(data);
        const avg = data.reduce((a, b) => a + b, 0) / data.length;
        const nextLevel = Math.min(1, avg / 80);
        micLevelRef.current = nextLevel;
        setMicLevel((prev) => (Math.abs(prev - nextLevel) < 0.02 ? prev : nextLevel));
      };

      analyserTimerRef.current = window.setInterval(tick, 50);
    },
    [stopAnalyserLoop],
  );

  const stopMicStream = useCallback(() => {
    micStreamRef.current?.getTracks().forEach((track) => track.stop());
    micStreamRef.current = null;
    stopAnalyserLoop();
  }, [stopAnalyserLoop]);

  const refreshMicDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const audioInputs = devices.filter((device) => device.kind === 'audioinput');
      setMicDevices(audioInputs);

      if (audioInputs.length === 0) {
        setSelectedMicId(null);
        return;
      }

      setSelectedMicId((current) => {
        if (!current) {
          return audioInputs[0].deviceId;
        }
        return audioInputs.some((device) => device.deviceId === current)
          ? current
          : audioInputs[0].deviceId;
      });
    } catch (err) {
      console.error('[mic] enumerateDevices failed:', err);
      setMicDevices([]);
      setSelectedMicId(null);
    }
  }, []);

  const refreshCameraDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((device) => device.kind === 'videoinput');
      setCameraDevices(videoInputs);

      if (videoInputs.length === 0) {
        setSelectedCameraId(null);
        return;
      }

      setSelectedCameraId((current) => {
        if (!current) {
          return videoInputs[0].deviceId;
        }
        return videoInputs.some((device) => device.deviceId === current)
          ? current
          : videoInputs[0].deviceId;
      });
    } catch (err) {
      console.error('[camera] enumerateDevices failed:', err);
      setCameraDevices([]);
      setSelectedCameraId(null);
    }
  }, []);

  const ensureRecordingStartPermissions = useCallback(async (): Promise<boolean> => {
    try {
      await window.forture.prepareRecordingStartPermissions();
      logToolbarDiagnostic('toolbar.recording.permissions-granted');
      return true;
    } catch (err) {
      logToolbarDiagnostic('toolbar.recording.permissions-failed', {
        message: getErrorMessage(err),
      });
      window.forture.systemWarning(getErrorMessage(err));
      return false;
    }
  }, []);

  // Screenshots need screen access only: no cursor tracking, so no Accessibility.
  const ensureScreenshotPermissions = useCallback(async (): Promise<boolean> => {
    try {
      await window.forture.prepareScreenshotPermissions();
      return true;
    } catch (err) {
      logToolbarDiagnostic('toolbar.screenshot.permissions-failed', {
        message: getErrorMessage(err),
      });
      window.forture.systemWarning(getErrorMessage(err));
      return false;
    }
  }, []);

  const ensureRendererMediaAccess = useCallback(
    async (permission: 'microphone' | 'camera'): Promise<boolean> => {
      const statuses = await window.forture.getStartupPermissionStatuses().catch(() => null);
      const currentStatus = statuses?.[permission];

      if (currentStatus === 'granted') {
        return true;
      }

      if (currentStatus === 'not-determined' || currentStatus === 'unknown') {
        const nextStatus = await window.forture
          .requestMediaAccess(permission)
          .catch(() => 'unknown');
        return nextStatus === 'granted';
      }

      return false;
    },
    [],
  );

  const startMicStream = useCallback(
    async (deviceId: string | null, fallbackToDefault = true): Promise<boolean> => {
      try {
        const hasPermission = await ensureRendererMediaAccess('microphone');
        if (!hasPermission) {
          setMicEnabled(false);
          return false;
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          },
          video: false,
        });

        stopMicStream();
        micStreamRef.current = stream;
        setMicEnabled(true);

        const activeTrack = stream.getAudioTracks()[0];
        const activeDeviceId = activeTrack?.getSettings().deviceId ?? deviceId;
        if (activeDeviceId) {
          setSelectedMicId(activeDeviceId);
        }

        startAnalyserLoop(stream);
        void refreshMicDevices();
        return true;
      } catch (err) {
        if (deviceId && fallbackToDefault) {
          return startMicStream(null, false);
        }

        console.error('[mic] getUserMedia denied:', err);
        stopMicStream();
        setMicEnabled(false);
        const e = err as DOMException;
        const message =
          e?.name === 'NotFoundError' || e?.name === 'DevicesNotFoundError'
            ? t('micNotFound')
            : t('micDenied');
        window.forture.systemWarning(message);
        return false;
      }
    },
    [ensureRendererMediaAccess, refreshMicDevices, startAnalyserLoop, stopMicStream, t],
  );

  const stopCameraPreview = useCallback(() => {
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    window.forture.closeCameraPreview();
  }, []);

  const startCameraPreview = useCallback(
    async (deviceId: string | null, fallbackToDefault = true): Promise<boolean> => {
      try {
        const hasPermission = await ensureRendererMediaAccess('camera');
        if (!hasPermission) {
          setCameraEnabled(false);
          return false;
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30, max: 30 },
            ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          },
          audio: false,
        });

        stopCameraPreview();
        cameraStreamRef.current = stream;
        setCameraEnabled(true);

        const activeTrack = stream.getVideoTracks()[0];
        const activeDeviceId = activeTrack?.getSettings().deviceId ?? deviceId;
        if (activeDeviceId) {
          setSelectedCameraId(activeDeviceId);
        }

        window.forture.openCameraPreview(activeDeviceId ?? null);

        void refreshCameraDevices();
        return true;
      } catch (err) {
        if (deviceId && fallbackToDefault) {
          return startCameraPreview(null, false);
        }

        console.error('[camera] getUserMedia denied:', err);
        setCameraEnabled(false);
        const e = err as DOMException;
        const message =
          e?.name === 'NotFoundError' || e?.name === 'DevicesNotFoundError'
            ? t('cameraNotFound')
            : t('cameraDenied');
        window.forture.systemWarning(message);
        return false;
      }
    },
    [ensureRendererMediaAccess, refreshCameraDevices, stopCameraPreview, t],
  );

  useEffect(() => {
    void refreshMicDevices();
    void refreshCameraDevices();

    const onDeviceChange = () => {
      void refreshMicDevices();
      void refreshCameraDevices();
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
    };
  }, [refreshCameraDevices, refreshMicDevices]);

  useEffect(() => {
    if (recordState === 'recording') {
      timerRef.current = setInterval(() => {
        setElapsed(Math.floor((Date.now() - startTimeRef.current) / 1000));
      }, 1000);
    } else {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    }
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, [recordState]);

  useEffect(() => {
    if (recordState !== 'countdown') {
      return;
    }
    if (countdown <= 0) {
      handleStartEvent();
      return;
    }
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown, recordState]);

  // Linux: main process sends this when F9 is pressed or tray stop is clicked.
  useEffect(() => {
    return window.forture.onStopRequested(() => {
      // Nothing to stop yet, or already stopping.
      if (recordStateRef.current === 'recording' || recordStateRef.current === 'paused') {
        handleStopEvent();
      }
    });
  }, []);

  // The recorded display was unplugged (or switched off) mid-recording: stop
  // and keep what was captured, and say why instead of failing silently.
  useEffect(() => {
    return window.forture.onRecordingSourceLost((info) => {
      if (recordStateRef.current === 'countdown') {
        // The capture is still starting: stop once it has (see handleStart).
        sourceLostDuringStartRef.current = true;
        lostReasonRef.current = info?.reason;
        return;
      }
      if (recordStateRef.current !== 'recording' && recordStateRef.current !== 'paused') {
        return;
      }
      // Several displays can go at once: stop only for the first event.
      recordStateRef.current = 'idle';
      window.forture.systemWarning(
        t(
          info?.reason === 'capture-stopped'
            ? 'recordingCaptureStopped'
            : 'recordingDisplayRemoved',
        ),
      );
      handleStopEvent();
    });
  }, [t]);

  // Wayland: the user can end the capture from the OS screen-share indicator —
  // treat that like pressing stop.
  const handlePickedShareEnded = useEffectEvent(() => {
    if (startingRecordingRef.current) {
      // The capture is starting: stop once it has (see handleStart).
      shareEndedDuringStartRef.current = true;
      return;
    }
    if (recordStateRef.current === 'countdown' && !screenRecorderRef.current) {
      // Ended before recording began: there is nothing to keep.
      stopWaylandStream();
      setRecordState('idle');
      setCountdown(3);
      return;
    }
    if (recordStateRef.current === 'recording' || recordStateRef.current === 'paused') {
      handleStopEvent();
    }
  });

  const handleCaptureDeviceLost = useEffectEvent(
    (message: 'micDisconnected' | 'cameraDisconnected') => {
      window.forture.systemWarning(t(message));
    },
  );

  // `ended` fires when a device is unplugged or revoked, not when the app stops its own track.
  const capturing = recordState === 'recording' || recordState === 'paused';
  useEffect(() => {
    if (!capturing) {
      return;
    }
    const mic = micStreamRef.current?.getAudioTracks()[0];
    const camera = cameraStreamRef.current?.getVideoTracks()[0];
    const onMicEnded = () => handleCaptureDeviceLost('micDisconnected');
    const onCameraEnded = () => handleCaptureDeviceLost('cameraDisconnected');
    mic?.addEventListener('ended', onMicEnded);
    camera?.addEventListener('ended', onCameraEnded);
    return () => {
      mic?.removeEventListener('ended', onMicEnded);
      camera?.removeEventListener('ended', onCameraEnded);
    };
  }, [capturing]);

  useRecordingHealth(recordState === 'recording', capturing, micStreamRef, (warning) =>
    window.forture.systemWarning(t(warning)),
  );

  useEffect(() => {
    if (!screenTrack) {
      return;
    }
    const onEnded = () => handlePickedShareEnded();
    screenTrack.addEventListener('ended', onEnded);
    return () => {
      screenTrack.removeEventListener('ended', onEnded);
    };
  }, [screenTrack]);

  useEffect(
    () =>
      window.forture.onShareEnded?.(() => {
        if (!helperShareRef.current) {
          return;
        }
        helperShareRef.current = false;
        handlePickedShareEnded();
      }),
    [],
  );

  // Cleanup mic stream and audio context on unmount
  useEffect(() => {
    return () => {
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch (err) {
          console.error('[audio] recorder stop on unmount failed:', err);
        }
      }
      mediaRecorderRef.current = null;
      stopMicStream();

      const cameraRecorder = cameraRecorderRef.current;
      if (cameraRecorder && cameraRecorder.state !== 'inactive') {
        try {
          cameraRecorder.stop();
        } catch (err) {
          console.error('[camera] recorder stop on unmount failed:', err);
        }
      }
      cameraRecorderRef.current = null;
      stopCameraPreview();

      const screenRecorder = screenRecorderRef.current;
      if (screenRecorder && screenRecorder.state !== 'inactive') {
        try {
          screenRecorder.stop();
        } catch (err) {
          console.error('[screen] recorder stop on unmount failed:', err);
        }
      }
      screenRecorderRef.current = null;
      screenStreamRef.current?.getTracks().forEach((track) => track.stop());
      screenStreamRef.current = null;
      if (helperShareRef.current) {
        helperShareRef.current = false;
        void window.forture.endShare().catch(() => undefined);
      }
    };
  }, [stopCameraPreview, stopMicStream]);

  async function handleStart() {
    // Wayland: a window is picked in the share dialog, so there is no window: source id; the
    // portal stream itself is the capture.
    const pickWindowInDialog = captureBackendRef.current === 'wayland-portal' && tab === 'window';
    const pickedDisplayId =
      tab === 'display' && !pickWindowInDialog ? recordDisplayIdRef.current : null;
    const chosenScreenId = await resolveScreenSourceIdForDisplay(pickedDisplayId);
    if (chosenScreenId === null) {
      logToolbarDiagnostic('toolbar.display.unavailable', { displayId: pickedDisplayId });
      setRecordState('idle');
      setCountdown(3);
      window.forture.systemWarning(t('displayUnavailable'));
      return;
    }
    const sourceId = pickWindowInDialog
      ? resolveSourceIdForTab('display', null, sources)
      : resolveSourceIdForTab(tab, selectedSource, sources, chosenScreenId ?? null);
    if (!sourceId) {
      discardWaylandPortalCapture();
      setRecordState('idle');
      setCountdown(3);
      window.forture.systemWarning(tab === 'window' ? t('chooseWindow') : t('noDisplaySource'));
      return;
    }

    const startedAt = Date.now();
    logToolbarDiagnostic('toolbar.recording.start-clicked', {
      sourceId,
      tab,
      micEnabled,
      cameraEnabled,
    });

    sourceLostDuringStartRef.current = false;
    shareEndedDuringStartRef.current = false;
    startingRecordingRef.current = true;
    try {
      if (tab === 'window') {
        focusDesktopSourceWindow(selectedSource);
      }

      const cropArea = tab === 'area' ? selectedArea : null;
      captureSourceRef.current = {
        kind: tab,
        ...(tab === 'window' && selectedSource?.appName && { appName: selectedSource.appName }),
        ...(tab === 'window' &&
          selectedSource?.windowTitle && { windowTitle: selectedSource.windowTitle }),
      };
      if (captureBackendRef.current === 'wayland-portal') {
        // Picked in the share dialog before the countdown (pickWaylandShare).
        if (!screenStreamRef.current && !helperShareRef.current) {
          await openWaylandPortalStream(pickWindowInDialog ? 'window' : 'screen');
        }
        try {
          if (helperShareRef.current) {
            // The main process records the picked screen through the capture helper.
            captureSourceRef.current = { kind: tab, displaySurface: 'monitor' };
            await window.forture.startRecording(sourceId, cropArea, {
              excludeWindowTitles: excludedWindowTitles,
            });
          } else {
            const rendererCaptureStartTime = await startWaylandRecorder();
            await window.forture.startRecording(sourceId, cropArea, {
              rendererCapture: true,
              rendererCaptureStartTime,
            });
          }
        } catch (err) {
          discardWaylandPortalCapture();
          throw err;
        }
      } else {
        await window.forture.startRecording(sourceId, cropArea, {
          excludeWindowTitles: excludedWindowTitles,
        });
      }
    } catch (err) {
      startingRecordingRef.current = false;
      console.error('[recording] start failed:', err);
      logToolbarDiagnostic('toolbar.recording.start-failed', {
        sourceId,
        message: getErrorMessage(err),
      });
      setRecordState('idle');
      setCountdown(3);
      // Ending the share while it started is the user's choice, not an error.
      if (!shareEndedDuringStartRef.current) {
        window.forture.systemWarning(getErrorMessage(err));
      }
      shareEndedDuringStartRef.current = false;
      return;
    }
    startingRecordingRef.current = false;

    const startupLatencyMs = Date.now() - startedAt;
    logToolbarDiagnostic('toolbar.recording.start-resolved', {
      sourceId,
      startupLatencyMs,
    });
    trackEvent('recording_started', {
      source_type: tab,
      has_mic: micEnabled,
      has_camera: cameraEnabled,
      startup_latency_ms: startupLatencyMs,
    });

    startTimeRef.current = Date.now();
    microphoneStartedAtRef.current = null;
    setElapsed(0);
    setRecordState('recording');
    localStorage.setItem('sf:recording-start', Date.now().toString());
    localStorage.setItem(HINT_DONE_KEY, '1');
    // On Linux: hides the toolbar window so it doesn't appear in the recording.
    // Main process replaces it with a system tray icon + F9 shortcut to stop.
    window.forture.hideToolbar();

    // Mic level visualisation is unused during recording — stop the RAF/FFT loop.
    stopAnalyserLoop();

    // Start mic recording only after its disk-backed stream is ready.
    if (micEnabled && micStreamRef.current) {
      let queue: RecorderChunkQueue | null = null;
      try {
        const sessionId = await window.forture.beginRecordingStream('microphone');
        queue = createRecorderChunkQueue(sessionId, 'Microphone', warnPartial);
        audioCaptureQueueRef.current = queue;
        const recorder = new MediaRecorder(micStreamRef.current);
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0 && !queue?.append(e.data)) {
            recorder.ondataavailable = null;
            try {
              recorder.stop();
            } catch {
              /* already stopped */
            }
            audioCaptureQueueRef.current = null;
            void queue
              ?.abort()
              .catch((error) => console.error('[audio] stream abort failed:', error));
            window.forture.systemWarning(t('captureFailed', { ns: 'screenshot' }));
          }
        };
        mediaRecorderRef.current = recorder;
        microphoneStartedAtRef.current = Date.now();
        recorder.start(1000);
      } catch (error) {
        audioCaptureQueueRef.current = null;
        microphoneStartedAtRef.current = null;
        await queue?.abort().catch(() => undefined);
        console.error('[audio] could not start disk-backed recording:', error);
        window.forture.systemWarning(getErrorMessage(error));
      }
    }

    if (cameraEnabled && cameraStreamRef.current) {
      let queue: RecorderChunkQueue | null = null;
      try {
        const sessionId = await window.forture.beginRecordingStream('camera');
        queue = createRecorderChunkQueue(sessionId, 'Camera', warnPartial);
        cameraCaptureQueueRef.current = queue;
        const recorder = new MediaRecorder(cameraStreamRef.current, chooseCameraRecorderOptions());
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0 && !queue?.append(e.data)) {
            recorder.ondataavailable = null;
            try {
              recorder.stop();
            } catch {
              /* already stopped */
            }
            cameraCaptureQueueRef.current = null;
            void queue
              ?.abort()
              .catch((error) => console.error('[camera] stream abort failed:', error));
            window.forture.systemWarning(t('cameraCaptureFailed'));
          }
        };
        cameraRecorderRef.current = recorder;
        recorder.start(1000);
      } catch (error) {
        cameraCaptureQueueRef.current = null;
        await queue?.abort().catch(() => undefined);
        console.error('[camera] could not start disk-backed recording:', error);
        window.forture.systemWarning(t('cameraCaptureFailed'));
      }
    }

    if (sourceLostDuringStartRef.current) {
      sourceLostDuringStartRef.current = false;
      shareEndedDuringStartRef.current = false;
      recordStateRef.current = 'idle';
      window.forture.systemWarning(
        t(
          lostReasonRef.current === 'capture-stopped'
            ? 'recordingCaptureStopped'
            : 'recordingDisplayRemoved',
        ),
      );
      void handleStop();
    } else if (shareEndedDuringStartRef.current) {
      // The share was ended from the system while the capture started: keep what was captured.
      shareEndedDuringStartRef.current = false;
      recordStateRef.current = 'idle';
      void handleStop();
    }
  }

  async function takePhoto(request: ScreenshotCaptureRequest) {
    try {
      const outcome = await window.forture.captureScreenshot(request);
      // Wayland: the share dialog was closed without a pick. Nothing to warn about.
      if (outcome === 'cancelled') {
        return;
      }
      trackEvent('screenshot_taken', { kind: request.kind });
    } catch (err) {
      window.forture.writeDiagnosticLog('toolbar.screenshot.failed', {
        kind: request.kind,
        message: getErrorMessage(err),
      });
      trackEvent('screenshot_failed', { source: request.kind });
      window.forture.systemWarning(t('captureFailed', { ns: 'screenshot' }));
    }
  }

  async function handleShutterClick() {
    if (!(await ensureScreenshotPermissions())) {
      return;
    }
    // Wayland: the screen or window is picked in the system share dialog.
    if (captureBackendRef.current === 'wayland-portal') {
      await takePhoto(
        tab === 'window'
          ? { kind: 'window', sourceId: WAYLAND_PICKED_WINDOW_ID }
          : { kind: 'display', sourceId: WAYLAND_PICKED_SCREEN_ID },
      );
      return;
    }
    if (tab === 'window' && selectedSource) {
      await takePhoto({ kind: 'window', sourceId: selectedSource.id });
      return;
    }
    const displayId = await pickDisplayToCapture('screenshot');
    if (displayId === null) {
      return;
    }
    const chosenScreenId = await resolveScreenSourceIdForDisplay(displayId);
    if (chosenScreenId === null) {
      logToolbarDiagnostic('toolbar.display.unavailable', { displayId });
      window.forture.systemWarning(t('displayUnavailable'));
      return;
    }
    await takePhoto({
      kind: 'display',
      sourceId:
        resolveSourceIdForTab('display', selectedSource, sources, chosenScreenId ?? null) ??
        'screen:0',
    });
  }

  async function handleAreaPhotoClick(scrolling = false) {
    // Wayland: the main process asks for the screen in the share dialog first, then the area is
    // drawn on a still of it (as the screenshot shortcut does there).
    if (captureBackendRef.current === 'wayland-portal') {
      void window.forture.takeScreenshot();
      return;
    }
    setTab('area');
    if (!(await ensureScreenshotPermissions())) {
      return;
    }
    const displayId = await pickDisplayToCapture('area');
    if (displayId === null) {
      setTab('display');
      return;
    }
    const area = await window.forture.openAreaSelector('screenshot', displayId ?? null);
    if (!area) {
      setTab('display');
      return;
    }
    await takePhoto({
      kind: 'area',
      sourceId: resolveSourceIdForTab('display', selectedSource, sources) ?? 'screen:0',
      area,
      ...(scrolling && { scrolling }),
    });
  }

  async function handleAreaRecordClick() {
    if (
      recordState !== 'idle' ||
      pickingShareRef.current ||
      !captureBackendKnownRef.current ||
      waylandStopPending()
    ) {
      return;
    }

    const onPortal = captureBackendRef.current === 'wayland-portal';
    pickingShareRef.current = onPortal;
    setTab('area');
    setPreparingRecordings((n) => n + 1);
    try {
      try {
        setIsAppendMode(await window.forture.getAppendMode());
      } catch {
        setIsAppendMode(false);
      }

      const hasRecordingPermissions = await ensureRecordingStartPermissions();
      if (!hasRecordingPermissions) {
        return;
      }

      let area: SelectedArea | null;
      if (captureBackendRef.current === 'wayland-portal') {
        area = await pickWaylandArea();
      } else {
        const displayId = await pickDisplayToCapture('area');
        area =
          displayId === null
            ? null
            : await window.forture.openAreaSelector('record', displayId ?? null);
      }
      if (!area) {
        setTab('display');
        return;
      }

      setSelectedArea(area);
      setCountdown(3);
      setRecordState('countdown');
    } finally {
      // Batched with the countdown above, so busy never dips in between.
      setPreparingRecordings((n) => n - 1);
      if (onPortal) {
        pickingShareRef.current = false;
      }
    }
  }

  /**
   * Wayland: the last recording is still being saved. Its stop lets the picked share go when it
   * finishes, which must not be a share picked for the next recording meanwhile.
   */
  function waylandStopPending(): boolean {
    return captureBackendRef.current === 'wayland-portal' && isSavingRecording;
  }

  /** Stops the countdown. Once it reaches 0 the capture is starting and can only be stopped. */
  function cancelCountdown() {
    if (countdown <= 0) {
      return;
    }
    discardWaylandPortalCapture();
    recordStateRef.current = 'idle';
    setRecordState('idle');
    setCountdown(3);
    if (tab === 'area') {
      handleTabChange('display');
    }
  }

  async function handleRecordClick() {
    if (pickingShareRef.current || !captureBackendKnownRef.current || waylandStopPending()) {
      return;
    }
    const onPortal = captureBackendRef.current === 'wayland-portal';
    pickingShareRef.current = onPortal;
    setPreparingRecordings((n) => n + 1);
    try {
      try {
        setIsAppendMode(await window.forture.getAppendMode());
      } catch {
        setIsAppendMode(false);
      }

      const hasRecordingPermissions = await ensureRecordingStartPermissions();
      if (!hasRecordingPermissions) {
        return;
      }
      if (
        captureBackendRef.current === 'wayland-portal' &&
        !(await pickWaylandShare(tab === 'window' ? 'window' : 'screen'))
      ) {
        return;
      }
      let pickedDisplayId: number | null = null;
      if (tab === 'display') {
        const displayId = await pickDisplayToCapture('record');
        if (displayId === null) {
          return;
        }
        pickedDisplayId = displayId ?? null;
      }

      // Another Record press finished preparing first and its countdown is running: that one
      // records, with its own display. A late finish must not restart it or replace its pick.
      if (recordStateRef.current !== 'idle') {
        logToolbarDiagnostic('toolbar.recording.stale-preparation-dropped', {
          recordState: recordStateRef.current,
        });
        return;
      }
      recordDisplayIdRef.current = pickedDisplayId;
      // Now, not when the effect syncing it runs after the render: a preparation finishing in the
      // same tick must already see this countdown.
      recordStateRef.current = 'countdown';
      setCountdown(3);
      setRecordState('countdown');
    } finally {
      setPreparingRecordings((n) => n - 1);
      if (onPortal) {
        pickingShareRef.current = false;
      }
    }
  }

  function handlePause() {
    setStopChoices(false);
    if (recordState === 'recording') {
      window.forture.pauseRecording();
      pauseMediaRecorder(mediaRecorderRef.current, 'audio');
      pauseMediaRecorder(cameraRecorderRef.current, 'camera');
      pauseMediaRecorder(screenRecorderRef.current, 'screen');
      setRecordState('paused');
      trackEvent('recording_paused', { elapsed_seconds: elapsed });
    } else {
      window.forture.resumeRecording();
      resumeMediaRecorder(mediaRecorderRef.current, 'audio');
      resumeMediaRecorder(cameraRecorderRef.current, 'camera');
      resumeMediaRecorder(screenRecorderRef.current, 'screen');
      startTimeRef.current = Date.now() - elapsed * 1000;
      setRecordState('recording');
      trackEvent('recording_resumed', { elapsed_seconds: elapsed });
    }
  }

  async function handleDiscard() {
    setDiscardConfirming(false);
    setStopChoices(false);
    setRecordState('idle');

    // Stop mic recorder without saving and remove its partial file.
    const micRecorder = mediaRecorderRef.current;
    if (micRecorder && micRecorder.state !== 'inactive') {
      micRecorder.ondataavailable = null;
      try {
        micRecorder.stop();
      } catch {
        /* swallow */
      }
    }
    mediaRecorderRef.current = null;
    const audioQueue = audioCaptureQueueRef.current;
    audioCaptureQueueRef.current = null;
    await audioQueue?.abort().catch((error) => console.error('[audio] discard failed:', error));

    // Stop camera recorder without saving and remove its partial file.
    const camRecorder = cameraRecorderRef.current;
    if (camRecorder && camRecorder.state !== 'inactive') {
      camRecorder.ondataavailable = null;
      try {
        camRecorder.stop();
      } catch {
        /* swallow */
      }
    }
    cameraRecorderRef.current = null;
    const cameraQueue = cameraCaptureQueueRef.current;
    cameraCaptureQueueRef.current = null;
    await cameraQueue?.abort().catch((error) => console.error('[camera] discard failed:', error));
    stopCameraPreview();

    discardWaylandPortalCapture();

    try {
      await window.forture.discardRecording();
    } catch (err) {
      console.error('[recording] discard failed:', err);
    }

    await window.forture.clearAppendMode().catch(() => undefined);
    setIsAppendMode(false);

    if (micEnabled && micStreamRef.current) {
      startAnalyserLoop(micStreamRef.current);
    }

    logToolbarDiagnostic('toolbar.recording.discarded', { elapsed });
    trackEvent('recording_discarded', { elapsed_seconds: elapsed });
  }

  async function handleStop({ copy = false, open = false } = {}) {
    if (stopInProgressRef.current) {
      return;
    }
    stopInProgressRef.current = true;
    // "Record more" was started from the editor, so it goes back there.
    const after: AfterRecording = { copy, open: open || openAfterRef.current || isAppendMode };
    openAfterRef.current = false;

    // What this recording captured, taken now: a next recording may start
    // (and set its own) before this one has finished saving.
    const captureSource = captureSourceRef.current;
    captureSourceRef.current = null;
    logToolbarDiagnostic('toolbar.recording.stop-clicked', {
      elapsed,
      micEnabled,
      cameraEnabled,
    });
    setDiscardConfirming(false);
    setStopChoices(false);
    setRecordState('idle');
    setIsSavingRecording(true);

    if (teleprompterOpen) {
      window.forture.closeTeleprompter();
    }

    window.forture.closeSceneOverlay();
    window.forture.recordingProcessing(after.open);
    window.forture.closeCameraPreview();
    logToolbarDiagnostic('toolbar.recording.processing-emitted');

    try {
      // Stop MediaRecorder and FFmpeg concurrently to minimise drift.
      // Mic finalization should never block the video from loading forever.
      const [micResult, cameraResult, videoResult] = await Promise.allSettled([
        withTimeout(stopMicRecording(), 'Microphone finalization', MIC_STOP_TIMEOUT_MS),
        withTimeout(stopCameraRecording(), 'Camera finalization', CAMERA_STOP_TIMEOUT_MS),
        withTimeout(stopVideoRecording(), 'Video finalization', VIDEO_STOP_TIMEOUT_MS),
      ]);

      if (videoResult.status === 'rejected') {
        throw videoResult.reason;
      }

      const {
        mouseData,
        recordingArea,
        captureBoundsTimeline,
        filePath,
        hasEmbeddedAudio: sourceHasEmbeddedAudio,
        startTime,
        durationMs,
        areaCrop,
      } = videoResult.value;
      // Use the probed media duration as the authoritative timeline length.
      // durationMs = effectiveDurationMs from stopRecording(), which uses ffprobe on the
      // actual file. Falling back to elapsed (wall time) would make the timeline longer than
      // the video when the OS terminates the capture stream early, causing the playhead to
      // jump to the end as soon as video.ended fires.
      const duration = durationMs > 0 ? durationMs / 1000 : elapsed;
      const audioPath = micResult.status === 'fulfilled' ? micResult.value : null;
      const microphoneStartOffsetSeconds =
        audioPath && microphoneStartedAtRef.current !== null
          ? Math.max(0, (microphoneStartedAtRef.current - startTime) / 1000)
          : undefined;
      const cameraPath = cameraResult.status === 'fulfilled' ? cameraResult.value : null;

      if (micResult.status === 'rejected') {
        console.error('[audio] mic stop failed:', micResult.reason);
        logToolbarDiagnostic('toolbar.recording.mic-stop-failed', {
          message: getErrorMessage(micResult.reason),
        });
        window.forture.systemWarning(t('micCaptureFailed'));
      }
      if (cameraResult.status === 'rejected') {
        console.error('[camera] camera stop failed:', cameraResult.reason);
        logToolbarDiagnostic('toolbar.recording.camera-stop-failed', {
          message: getErrorMessage(cameraResult.reason),
        });
        window.forture.systemWarning(t('cameraCaptureFailed'));
      }

      const finalPath = filePath;
      let systemAudioPath: string | null = null;
      if (sourceHasEmbeddedAudio) {
        try {
          systemAudioPath = await withTimeout(
            window.forture.extractAudioTrack(filePath),
            'System audio extraction',
            AUDIO_MERGE_TIMEOUT_MS,
          );
        } catch (err) {
          console.error('[audio] system audio extraction failed:', err);
          logToolbarDiagnostic('toolbar.recording.system-audio-extraction-failed', {
            message: getErrorMessage(err),
          });
        }
      }

      logToolbarDiagnostic('toolbar.recording.finished-emitted', {
        filePath: finalPath,
        duration,
        audioPath,
        systemAudioPath,
        microphoneStartOffsetSeconds,
        hasEmbeddedAudio: sourceHasEmbeddedAudio,
        cameraPath,
      });
      trackEvent('recording_completed', {
        duration_seconds: Math.round(duration),
        has_mic: Boolean(audioPath),
        has_camera: Boolean(cameraPath),
        is_append: isAppendMode,
      });
      window.forture.recordingFinished(
        {
          filePath: finalPath,
          mouseData: mouseData as CursorEvent[],
          duration,
          startTime,
          recordingArea,
          captureBoundsTimeline,
          areaCrop,
          hasEmbeddedAudio: sourceHasEmbeddedAudio,
          microphonePath: audioPath ?? undefined,
          microphoneStartOffsetSeconds,
          systemAudioPath: systemAudioPath ?? undefined,
          cameraPath: cameraPath ?? undefined,
          ...(captureSource && { captureSource }),
          ...(!clickZoom && { clickZoom: false }),
        },
        after,
      );
    } catch (err) {
      console.error('[recording] stop pipeline failed:', err);
      const message = getErrorMessage(err);
      logToolbarDiagnostic('toolbar.recording.stop-failed', { message });
      trackEvent('recording_failed', {
        error: message,
        elapsed_seconds: elapsed,
        has_mic: micEnabled,
        has_camera: cameraEnabled,
        is_append: isAppendMode,
      });
      window.forture.recordingFailed(message);
    } finally {
      stopInProgressRef.current = false;
      setIsSavingRecording(false);
      await window.forture.clearAppendMode().catch(() => undefined);
      setIsAppendMode(false);
      if (micEnabled && micStreamRef.current) {
        startAnalyserLoop(micStreamRef.current);
      }
    }
  }

  function handleTabChange(t: SourceTab) {
    setTab(t);
    if (t !== 'window') {
      setSelectedSource(null);
    }
    if (t !== 'area') {
      setSelectedArea(null);
    }
  }

  async function handleMicToggle() {
    if (recordState !== 'idle' || micLoading) {
      return;
    }

    if (micEnabled) {
      stopMicStream();
      setMicEnabled(false);
      return;
    }

    setMicLoading(true);
    try {
      const didStart = await startMicStream(selectedMicId);
      if (didStart) {
        setMicEnabled(true);
      }
    } finally {
      setMicLoading(false);
    }
  }

  async function handleMicDeviceSelect(deviceId: string) {
    if (recordState !== 'idle' || micLoading) {
      return;
    }

    setSelectedMicId(deviceId);
    if (!micEnabled) {
      return;
    }

    setMicLoading(true);
    try {
      await startMicStream(deviceId);
    } finally {
      setMicLoading(false);
    }
  }

  async function handleCameraToggle() {
    if (recordState !== 'idle' || cameraLoading) {
      return;
    }

    if (cameraEnabled) {
      stopCameraPreview();
      setCameraEnabled(false);
      return;
    }

    setCameraLoading(true);
    try {
      const didStart = await startCameraPreview(selectedCameraId);
      if (didStart) {
        setCameraEnabled(true);
      }
    } finally {
      setCameraLoading(false);
    }
  }

  async function handleCameraDeviceSelect(deviceId: string) {
    if (recordState !== 'idle' || cameraLoading) {
      return;
    }

    setSelectedCameraId(deviceId);
    if (!cameraEnabled) {
      return;
    }

    setCameraLoading(true);
    try {
      await startCameraPreview(deviceId);
    } finally {
      setCameraLoading(false);
    }
  }

  // ── Wayland portal capture (Linux) ─────────────────────────────────────────
  // On Wayland the main process cannot grab the screen; the toolbar records
  // the PipeWire portal stream with MediaRecorder and hands the webm to the
  // main process at stop time for transcoding.

  function stopWaylandStream(): void {
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current = null;
    setScreenTrack(null);
    if (helperShareRef.current) {
      helperShareRef.current = false;
      void window.forture.endShare().catch(() => undefined);
    }
  }

  /**
   * Wayland: opens the OS share dialog on its screens or (from the Window tab) its windows, so the
   * user picks what to record before the countdown. Resolves false when nothing was picked.
   */
  async function pickWaylandShare(kind: 'screen' | 'window'): Promise<boolean> {
    try {
      await openWaylandPortalStream(kind);
      return true;
    } catch (err) {
      stopWaylandStream();
      // Closing the dialog without a pick is a choice, not an error.
      if (!(err instanceof DOMException && err.name === 'NotAllowedError')) {
        console.error('[recording] share dialog failed:', err);
        window.forture.systemWarning(getErrorMessage(err));
      }
      logToolbarDiagnostic('toolbar.recording.share-not-picked', {
        kind,
        message: getErrorMessage(err),
      });
      return false;
    }
  }

  /**
   * Wayland: the screen is picked in the share dialog first, then the area is drawn on a still
   * of it (a selector over the live screen could land on any monitor). Null when either is
   * cancelled; the picked screen is let go then.
   */
  async function pickWaylandArea(): Promise<SelectedArea | null> {
    if (!(await pickWaylandShare('screen'))) {
      return null;
    }
    try {
      const stream = screenStreamRef.current;
      if (helperShareRef.current) {
        const still = await window.forture.screenStill();
        const area = await window.forture.selectAreaOnStill(still);
        // The share may have been ended from the system indicator while the area was drawn.
        if (area && helperShareRef.current) {
          return area;
        }
      } else if (stream) {
        const area = await window.forture.selectAreaOnStill(await grabStreamStill(stream));
        // The share may have been ended from the system indicator while the area was drawn.
        const stillShared =
          screenStreamRef.current === stream &&
          stream.getVideoTracks().some((track) => track.readyState === 'live');
        if (area && stillShared) {
          return area;
        }
      }
    } catch (err) {
      console.error('[recording] drawing the area on the picked screen failed:', err);
      // Ended from the system indicator: the user stopped it, nothing to warn about.
      const shared =
        helperShareRef.current ||
        screenStreamRef.current?.getVideoTracks().some((track) => track.readyState === 'live');
      if (shared) {
        window.forture.systemWarning(getErrorMessage(err));
      }
    }
    stopWaylandStream();
    return null;
  }

  async function openWaylandPortalStream(kind: 'screen' | 'window'): Promise<void> {
    if (kind === 'screen') {
      // The capture helper shares the screen without the system pointer, so the editor's drawn
      // cursor is the only one; Chromium's share below always paints the pointer in.
      const pick = await window.forture.pickScreen();
      if (pick === 'picked') {
        helperShareRef.current = true;
        return;
      }
      if (pick === 'cancelled') {
        throw new DOMException('The share dialog was closed.', 'NotAllowedError');
      }
    }
    // Stored before the share request below reads it.
    await window.forture.setShareKind(kind);
    const stream = await navigator.mediaDevices.getDisplayMedia({
      audio: false,
      video: { frameRate: { ideal: 60, max: 60 } },
    });
    screenStreamRef.current = stream;
    // Tracked via state so the track-ended effect below can react when the
    // user ends the capture from the OS screen-share indicator.
    const [videoTrack] = stream.getVideoTracks();
    setScreenTrack(videoTrack ?? null);
  }

  /** Records the stream picked in the share dialog, once the countdown is over. */
  async function startWaylandRecorder(): Promise<number> {
    const stream = screenStreamRef.current;
    if (!stream) {
      throw new Error('Nothing was picked to record.');
    }
    const sessionId = await window.forture.beginRecordingStream('screen');
    const queue = createRecorderChunkQueue(sessionId, 'Screen', warnPartial);
    screenCaptureQueueRef.current = queue;
    const [videoTrack] = stream.getVideoTracks();
    // The portal, not the toolbar, decides what's shared: a tab, a window or a screen.
    const displaySurface = displaySurfaceOf(videoTrack);
    if (displaySurface) {
      captureSourceRef.current = {
        kind: displaySurface === 'monitor' ? 'display' : 'window',
        displaySurface,
      };
    }

    const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8'].find((candidate) =>
      MediaRecorder.isTypeSupported(candidate),
    );
    const settings = videoTrack?.getSettings();
    const pixels =
      (settings?.width ?? window.screen.width * window.devicePixelRatio) *
      (settings?.height ?? window.screen.height * window.devicePixelRatio);
    const videoBitsPerSecond = Math.min(40_000_000, Math.max(8_000_000, Math.round(pixels * 4)));

    const recorder = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond,
    });
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0 && !queue.append(e.data)) {
        recorder.ondataavailable = null;
        window.forture.systemWarning(t('captureFailed', { ns: 'screenshot' }));
        void queue.abort().finally(() => handleStop());
      }
    };
    screenRecorderRef.current = recorder;
    recorder.start(1000);
    return Date.now();
  }

  async function stopWaylandPortalCapture(): Promise<{
    webmPath: string;
    width?: number;
    height?: number;
  } | null> {
    const recorder = screenRecorderRef.current;
    if (!recorder || recorder.state === 'inactive') {
      const queue = screenCaptureQueueRef.current;
      screenCaptureQueueRef.current = null;
      await queue?.abort().catch(() => undefined);
      stopWaylandStream();
      return null;
    }

    const [videoTrack] = screenStreamRef.current?.getVideoTracks() ?? [];
    const settings = videoTrack?.getSettings();

    return new Promise((resolve, reject) => {
      recorder.addEventListener(
        'stop',
        async () => {
          const queue = screenCaptureQueueRef.current;
          screenCaptureQueueRef.current = null;
          screenRecorderRef.current = null;
          stopWaylandStream();

          try {
            if (!queue) {
              throw new Error('Screen capture writer was not initialized.');
            }
            const webmPath = await queue.finish();
            resolve({ webmPath, width: settings?.width, height: settings?.height });
          } catch (err) {
            reject(err);
          }
        },
        { once: true },
      );

      recorder.requestData();
      recorder.stop();
    });
  }

  function discardWaylandPortalCapture(): void {
    const recorder = screenRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      try {
        recorder.stop();
      } catch {
        /* swallow */
      }
    }
    screenRecorderRef.current = null;
    const queue = screenCaptureQueueRef.current;
    screenCaptureQueueRef.current = null;
    void queue?.abort().catch((error) => console.error('[screen] discard failed:', error));
    stopWaylandStream();
  }

  async function stopVideoRecording(): Promise<
    Awaited<ReturnType<typeof window.forture.stopRecording>>
  > {
    if (captureBackendRef.current === 'wayland-portal') {
      if (!screenRecorderRef.current) {
        // Recorded through the capture helper: the share is let go only once the main process
        // has finished the file.
        try {
          return await window.forture.stopRecording();
        } finally {
          stopWaylandStream();
        }
      }
      const rendererCapture = await stopWaylandPortalCapture();
      return window.forture.stopRecording(rendererCapture ?? undefined);
    }
    return window.forture.stopRecording();
  }

  async function stopMicRecording(): Promise<string | null> {
    const recorder = mediaRecorderRef.current;
    const queue = audioCaptureQueueRef.current;
    if (!recorder || recorder.state === 'inactive') {
      audioCaptureQueueRef.current = null;
      // A recorder stops by itself when its device goes away: keep what it captured.
      return recorder && queue ? queue.finish().catch(() => null) : null;
    }

    return new Promise<string | null>((resolve) => {
      recorder.addEventListener(
        'stop',
        async () => {
          mediaRecorderRef.current = null;
          audioCaptureQueueRef.current = null;

          try {
            if (!queue) {
              throw new Error('Microphone capture writer was not initialized.');
            }
            resolve(await queue.finish());
          } catch (err) {
            console.error('[audio] recording stream finalization failed:', err);
            resolve(null);
          }
        },
        { once: true },
      );

      recorder.requestData();
      recorder.stop();
    });
  }

  async function stopCameraRecording(): Promise<string | null> {
    const recorder = cameraRecorderRef.current;
    const queue = cameraCaptureQueueRef.current;
    if (!recorder || recorder.state === 'inactive') {
      cameraCaptureQueueRef.current = null;
      return recorder && queue ? queue.finish().catch(() => null) : null;
    }

    return new Promise<string | null>((resolve) => {
      recorder.addEventListener(
        'stop',
        async () => {
          cameraRecorderRef.current = null;
          cameraCaptureQueueRef.current = null;

          try {
            if (!queue) {
              throw new Error('Camera capture writer was not initialized.');
            }
            resolve(await queue.finish());
          } catch (err) {
            console.error('[camera] recording stream finalization failed:', err);
            resolve(null);
          }
        },
        { once: true },
      );

      recorder.requestData();
      recorder.stop();
    });
  }

  const pillVisible = tab === 'window' && !!selectedSource;
  const activeWindowSource = pillVisible ? selectedSource : null;
  const cameraLocked = recordState !== 'idle';
  const selectedMic =
    micDevices.find((device) => device.deviceId === selectedMicId) ?? micDevices[0] ?? null;
  const selectedCamera =
    cameraDevices.find((device) => device.deviceId === selectedCameraId) ??
    cameraDevices[0] ??
    null;
  const overlayActive =
    isDragging || windowMenuOpen || micMenuOpen || cameraMenuOpen || moreMenuOpen;
  const isPaused = recordState === 'paused';
  const recordDisabled =
    (tab === 'window' && !selectedSource && !portalCapture) || (tab === 'area' && !selectedArea);

  // The menus go with the idle controls and cannot say they closed, which would leave the whole
  // screen catching clicks.
  useEffect(() => {
    if (recordState !== 'idle') {
      setWindowMenuOpen(false);
      setMicMenuOpen(false);
      setCameraMenuOpen(false);
      setMoreMenuOpen(false);
    }
  }, [recordState]);

  // The bar grows and shrinks to its new content in one move instead of jumping. Small steps are
  // the content's own animation (a chip unfolding), which it just follows.
  useEffect(() => {
    const pill = toolbarRootRef.current;
    const content = pill?.firstElementChild;
    if (!pill || !content || reduceMotion) {
      return;
    }
    let width = content.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const next = content.getBoundingClientRect().width;
      if (Math.abs(next - width) > 60) {
        pill.animate([{ width: `${width}px` }, { width: `${next}px` }], {
          duration: 260,
          easing: 'cubic-bezier(0.1, 0.9, 0.2, 1)',
        });
      }
      width = next;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [layout, reduceMotion]);

  const setToolbarMouseInteractivity = useCallback((interactive: boolean) => {
    if (toolbarInteractiveRef.current === interactive) {
      return;
    }

    toolbarInteractiveRef.current = interactive;
    window.forture.setToolbarMouseInteractivity(interactive);
  }, []);

  useEffect(() => {
    if (overlayActive) {
      setToolbarMouseInteractivity(true);
      return;
    }

    const handleMouseMove = (event: MouseEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY);
      const interactive = Boolean(target?.closest('[data-toolbar-interactive="true"]'));
      setToolbarMouseInteractivity(interactive);
    };

    const handleWindowBlur = () => {
      setToolbarMouseInteractivity(false);
    };

    setToolbarMouseInteractivity(false);
    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [windowMenuOpen, micMenuOpen, cameraMenuOpen, overlayActive, setToolbarMouseInteractivity]);

  // Windows: only the bar itself is a window while recording, so other apps keep their full speed.
  // The dimming around a chosen area needs the whole screen.
  const shapedWindow = IS_LINUX || (capturing && !IS_MAC && !selectedArea);
  const wasShapedRef = useRef(false);
  useEffect(() => {
    if (layout !== 'overlay') {
      return;
    }
    if (!shapedWindow) {
      if (wasShapedRef.current) {
        wasShapedRef.current = false;
        window.forture.setToolbarShape([]);
      }
      return;
    }
    wasShapedRef.current = true;

    let lastSent = '';

    const measure = () => {
      const rects: ToolbarShapeRect[] = [];

      if (IS_LINUX && recordState !== 'idle') {
        // Countdown draws the full-screen area dim overlay, and shape clips
        // drawing as well as input. During actual recording the window is
        // hidden anyway (tray mode), so the full shape is inert.
        rects.push({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
      } else {
        document.querySelectorAll('[data-toolbar-interactive="true"]').forEach((el) => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) {
            return;
          }
          rects.push({
            x: Math.max(0, Math.round(rect.left) - SHAPE_PAD),
            y: Math.max(0, Math.round(rect.top) - SHAPE_PAD),
            width: Math.round(rect.width) + SHAPE_PAD * 2,
            height: Math.round(rect.height) + SHAPE_PAD * 2,
          });
        });
      }

      const key = JSON.stringify(rects);
      if (key === lastSent) {
        return;
      }
      lastSent = key;
      window.forture.setToolbarShape(rects);
    };

    // Poll: framer-motion transforms and layout animations move the toolbar
    // without firing events we could subscribe to. The main process defers
    // applying new rects while the window is in its hovered full-window
    // state, so this never mutates the shape mid-gesture.
    measure();
    const intervalId = window.setInterval(measure, SHAPE_MEASURE_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [layout, recordState, shapedWindow]);

  // 'window' layout: keep the window just big enough for the pill and whatever menu or tooltip
  // is open below it. Measured every frame (cheap: a few rects) so a menu never shows clipped.
  useEffect(() => {
    if (!asWindow) {
      return;
    }
    let frame = 0;
    let lastSent = '';
    const measure = () => {
      let right = 0;
      let bottom = 0;
      const parts = [
        toolbarWrapperRef.current,
        ...document.querySelectorAll('[data-radix-popper-content-wrapper]'),
      ];
      for (const part of parts) {
        const rect = part?.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) {
          continue;
        }
        right = Math.max(right, rect.right);
        bottom = Math.max(bottom, rect.bottom);
      }
      if (right > 0 && bottom > 0) {
        const size = {
          width: Math.ceil(right + WINDOW_PAD),
          height: Math.ceil(bottom + WINDOW_PAD),
        };
        const key = `${size.width}x${size.height}`;
        if (key !== lastSent) {
          lastSent = key;
          window.forture.setToolbarSize(size);
        }
      }
      frame = requestAnimationFrame(measure);
    };
    frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  }, [asWindow]);

  if (layout === null) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      className={
        asWindow
          ? 'relative flex h-full w-full items-start justify-start bg-transparent'
          : 'relative flex h-full w-full items-end justify-center pb-10 bg-transparent'
      }
      style={asWindow ? { padding: WINDOW_PAD, paddingTop: 0 } : undefined}
    >
      {/* Area recording indicator — dims outside the selected region during countdown/recording/paused */}
      <AnimatePresence>
        {!asWindow &&
          (recordState === 'countdown' ||
            recordState === 'recording' ||
            recordState === 'paused') &&
          selectedArea &&
          // Drawn on a still (Wayland): in the still's pixels, not this window's.
          !selectedArea.frame && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25, ease: 'easeOut' }}
              className="fixed pointer-events-none"
              style={{
                // The area is measured from its own monitor, this window may sit on another.
                left: selectedArea.x + (selectedArea.display?.x ?? window.screenX) - window.screenX,
                top: selectedArea.y + (selectedArea.display?.y ?? window.screenY) - window.screenY,
                width: selectedArea.width,
                height: selectedArea.height,
                boxShadow: '0 0 0 9999px rgba(0,0,0,0.35)',
                borderRadius: 2,
                zIndex: 0,
              }}
            />
          )}
      </AnimatePresence>

      <motion.div
        ref={toolbarWrapperRef}
        // As a window, the drag handle moves the window itself (below), not the pill inside it.
        drag={!asWindow}
        dragControls={dragControls}
        dragListener={false}
        dragMomentum={false}
        dragElastic={0}
        dragConstraints={containerRef}
        whileDrag={{ cursor: 'grabbing' }}
        onDragStart={() => setIsDragging(true)}
        onDragEnd={() => setIsDragging(false)}
        data-toolbar-interactive="true"
        className="group relative"
        style={{ paddingTop: 24 }}
      >
        <div
          onPointerDown={(e) => {
            if (asWindow) {
              return;
            }
            e.preventDefault();
            dragControls.start(e);
          }}
          data-toolbar-interactive="true"
          data-toolbar-drag-handle=""
          className={cn(
            'absolute top-0 left-1/2 -translate-x-1/2 flex cursor-grab flex-col items-center gap-1 px-4 py-1 transition-opacity group-hover:opacity-100',
            // As a window the handle is a drag region, moving the window itself; it gets no
            // hover events, so it stays faintly visible.
            asWindow ? 'app-drag opacity-60' : 'opacity-0',
          )}
        >
          <div className="flex gap-1">
            <div className="h-1 w-1 rounded-full bg-[#6b6b6b]" />
            <div className="h-1 w-1 rounded-full bg-[#6b6b6b]" />
            <div className="h-1 w-1 rounded-full bg-[#6b6b6b]" />
          </div>
          <div className="flex gap-1">
            <div className="h-1 w-1 rounded-full bg-[#6b6b6b]" />
            <div className="h-1 w-1 rounded-full bg-[#6b6b6b]" />
            <div className="h-1 w-1 rounded-full bg-[#6b6b6b]" />
          </div>
        </div>
        {showHint && !asWindow && recordState === 'idle' && captureMode === 'video' && (
          <p className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#0f121b]/95 px-3 py-1.5 text-xs text-sf-secondary">
            {t('keyboardHint')}
          </p>
        )}
        <div
          ref={toolbarRootRef}
          role="toolbar"
          aria-label={t('toolbarLabel')}
          onKeyDown={handleArrowKeys}
          className={cn(
            'toolbar-enter relative h-[58px] overflow-hidden rounded-[18px] border border-sf-border-lt bg-[#0f121b]/95 shadow-2xl',
            recordState === 'recording' && 'border-sf-red',
          )}
        >
          <div className="flex h-full w-max items-center px-2">
            <AnimatePresence mode="wait">
              {recordState === 'countdown' ? (
                <motion.div
                  key="countdown"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="flex items-center gap-2 px-2"
                >
                  <span role="status" className="text-md text-sf-secondary">
                    {countdown > 0 ? t('startingIn') : t('startingNow')}
                  </span>
                  {countdown > 0 && (
                    <>
                      <AnimatePresence mode="popLayout" initial={false}>
                        <motion.span
                          key={countdown}
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -10 }}
                          transition={{ duration: 0.2, ease: 'easeOut' }}
                          className="min-w-[2ch] text-center font-mono text-2xl font-bold tabular-nums text-sf-primary"
                        >
                          {countdown}
                        </motion.span>
                      </AnimatePresence>
                      {/* Not focused: a held Enter that started the countdown would cancel it. */}
                      <Button
                        variant="secondary"
                        onClick={cancelCountdown}
                        className="h-10 rounded-[14px] px-4 text-sm"
                      >
                        {t('cancel')}
                      </Button>
                    </>
                  )}
                </motion.div>
              ) : recordState === 'idle' ? (
                <motion.div
                  key="idle"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="flex items-center gap-0"
                >
                  <Button
                    variant="ghost"
                    onClick={() => window.forture.minimizeToDock()}
                    aria-label={t('minimizeToDock')}
                    className={itemCls()}
                  >
                    <ItemLabel icon={<IconX size={16} />}>{t('minimizeToDock')}</ItemLabel>
                  </Button>

                  {/* Source tabs */}
                  <div
                    role="group"
                    aria-label={t('sourceGroup')}
                    className="flex items-center gap-0.5 rounded-[14px] bg-sf-bg p-1"
                  >
                    <Button
                      variant="ghost"
                      aria-label={t('display')}
                      aria-pressed={tab === 'display'}
                      onClick={() => handleTabChange('display')}
                      className={itemCls(tab === 'display')}
                    >
                      <ItemLabel icon={<IconDeviceDesktop size={18} />}>{t('display')}</ItemLabel>
                    </Button>

                    {portalCapture ? (
                      // Wayland: no list to show (apps cannot see other apps' windows there);
                      // the window is picked in the share dialog when recording starts.
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            aria-label={t('window')}
                            aria-pressed={tab === 'window'}
                            onClick={() => setTab('window')}
                            className={itemCls(tab === 'window')}
                          >
                            <ItemLabel icon={<IconAppWindow size={18} />}>{t('window')}</ItemLabel>
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent
                          side={popSide}
                          avoidCollisions={!asWindow}
                          className="max-w-[180px] text-center"
                        >
                          {t('windowPickOnRecord')}
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <DropdownMenu
                        onOpenChange={(open) => {
                          setWindowMenuOpen(open);
                          if (open) {
                            setSources([]);
                            setSourcesLoading(true);
                            withTimeout(window.forture.getSources(), 'Window list', 10_000)
                              .then(setSources)
                              .catch((error) => console.error('[sources] list failed:', error))
                              .finally(() => setSourcesLoading(false));
                          } else {
                            setSourcesLoading(false);
                          }
                        }}
                      >
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                aria-label={t('window')}
                                onClick={() => setTab('window')}
                                className={itemCls(tab === 'window')}
                              >
                                <ItemLabel icon={<IconAppWindow size={18} />}>
                                  {t('window')}
                                </ItemLabel>
                              </Button>
                            </DropdownMenuTrigger>
                          </TooltipTrigger>
                          <TooltipContent side={popSide} avoidCollisions={!asWindow}>
                            {tab === 'window' && selectedSource
                              ? getWindowSourcePrimaryLabel(selectedSource)
                              : t('window')}
                          </TooltipContent>
                        </Tooltip>

                        <DropdownMenuContent
                          side={popSide}
                          avoidCollisions={!asWindow}
                          sideOffset={10}
                          align="center"
                          className="min-w-[240px] max-h-56"
                        >
                          {sourcesLoading ? (
                            <div className="flex items-center justify-center py-8">
                              <Spinner className="size-4 text-sf-border fill-sf-primary" />
                            </div>
                          ) : windowSources.length === 0 ? (
                            <FloatingToolbarMenuEmptyState
                              icon={<IconAppWindow size={16} />}
                              title={t('noWindows_title')}
                              description={t('noWindows_desc')}
                            />
                          ) : (
                            windowSources.map((src) => (
                              <DropdownMenuItem
                                key={src.id}
                                textValue={[
                                  getWindowSourcePrimaryLabel(src),
                                  getWindowSourceSubtitle(src, duplicateWindowAppCounts),
                                ]
                                  .filter(Boolean)
                                  .join(' ')}
                                onSelect={() => {
                                  setSelectedSource(src);
                                  setTab('window');
                                  focusDesktopSourceWindow(src);
                                }}
                                className={
                                  selectedSource?.id === src.id ? 'bg-[#151a27] font-medium' : ''
                                }
                              >
                                {src.appIcon && (
                                  <img
                                    src={src.appIcon}
                                    alt=""
                                    className="h-4 w-4 shrink-0 rounded-sm"
                                  />
                                )}
                                <div className="flex min-w-0 flex-1 flex-col">
                                  <span className="truncate">
                                    {getWindowSourcePrimaryLabel(src)}
                                  </span>
                                  {getWindowSourceSubtitle(src, duplicateWindowAppCounts) && (
                                    <span className="truncate text-xs text-sf-secondary">
                                      {getWindowSourceSubtitle(src, duplicateWindowAppCounts)}
                                    </span>
                                  )}
                                </div>
                                {selectedSource?.id === src.id && (
                                  <IconCheck size={12} className="shrink-0 text-primary" />
                                )}
                              </DropdownMenuItem>
                            ))
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          aria-label={t('area')}
                          aria-pressed={tab === 'area'}
                          onClick={() =>
                            void (captureMode === 'photo'
                              ? handleAreaPhotoClick()
                              : handleAreaRecordClick())
                          }
                          className={itemCls(tab === 'area')}
                        >
                          <ItemLabel icon={<IconCrop size={18} />}>{t('area')}</ItemLabel>
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side={popSide} avoidCollisions={!asWindow}>
                        {t('area')}
                        {captureMode === 'photo' && (
                          <ShortcutHint accelerator={captureShortcuts.screenshot} />
                        )}
                      </TooltipContent>
                    </Tooltip>

                    {/* The wheel is turned by a Windows helper. */}
                    {captureMode === 'photo' && navigator.platform.startsWith('Win') && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            onClick={() => void handleAreaPhotoClick(true)}
                            aria-label={t('scrollingShot')}
                            className={itemCls(false)}
                          >
                            <ItemLabel icon={<IconScrollDown size={18} />}>
                              {t('scrollingShot')}
                            </ItemLabel>
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side={popSide} avoidCollisions={!asWindow}>
                          {t('scrollingShotHint')}
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </div>

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        aria-label={t('captureModeScreenshot')}
                        aria-pressed={captureMode === 'photo'}
                        onClick={() => setCaptureMode(captureMode === 'photo' ? 'video' : 'photo')}
                        className={cn(itemCls(captureMode === 'photo'), 'ml-1')}
                      >
                        <ItemLabel icon={<IconCamera size={18} />}>
                          {t('captureModeScreenshot')}
                        </ItemLabel>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side={popSide} avoidCollisions={!asWindow}>
                      {t('captureModeScreenshot')}
                      <ShortcutHint accelerator={captureShortcuts.screenshot} />
                    </TooltipContent>
                  </Tooltip>

                  <motion.div
                    className="overflow-hidden"
                    initial={false}
                    animate={{ width: pillVisible ? 'auto' : 0, marginLeft: pillVisible ? 8 : 0 }}
                    transition={modeSpring}
                  >
                    <AnimatePresence mode="wait">
                      {activeWindowSource && (
                        <motion.div
                          key={activeWindowSource.id}
                          initial={{ opacity: 0, scale: 0.9 }}
                          animate={{
                            opacity: 1,
                            scale: 1,
                            transition: { duration: 0.2, delay: reduceMotion ? 0 : 0.08 },
                          }}
                          exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.18 } }}
                          className="flex items-center gap-2 whitespace-nowrap rounded-full bg-[#25252c] px-3 py-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
                        >
                          {activeWindowSource.appIcon && (
                            <img
                              src={activeWindowSource.appIcon}
                              alt=""
                              className="h-4 w-4 shrink-0 rounded-sm"
                            />
                          )}
                          <span className="max-w-[180px] truncate text-sm font-medium text-sf-primary">
                            {getWindowSourcePrimaryLabel(activeWindowSource)}
                          </span>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.div>

                  {/* Video-only controls fold away for screenshots: the
                      width springs shut while the controls fade and blur out
                      ahead of it, so the toolbar reads as one piece reshaping
                      rather than buttons popping. */}
                  <AnimatePresence initial={false}>
                    {captureMode === 'video' && (
                      <motion.div
                        key="video-controls"
                        className="flex items-center"
                        initial={{ width: 0, overflow: 'hidden' }}
                        animate={{
                          width: 'auto',
                          transition: modeSpring,
                          transitionEnd: { overflow: 'visible' },
                        }}
                        exit={{ width: 0, overflow: 'hidden', transition: modeSpring }}
                      >
                        <motion.div
                          className="flex w-max items-center"
                          initial={{ opacity: 0, scale: 0.92, filter: 'blur(4px)' }}
                          animate={{
                            opacity: 1,
                            scale: 1,
                            filter: 'blur(0px)',
                            transition: { ...modeFade, delay: reduceMotion ? 0 : 0.08 },
                          }}
                          exit={{
                            opacity: 0,
                            scale: 0.92,
                            filter: 'blur(4px)',
                            transition: modeFade,
                          }}
                        >
                          <div className="mx-2">
                            <Divider />
                          </div>

                          {/* Mic */}
                          <FloatingToolbarMic
                            recordState={recordState}
                            micEnabled={micEnabled}
                            micLoading={micLoading}
                            micLevel={micLevel}
                            micDevices={micDevices}
                            selectedMicId={selectedMic?.deviceId ?? null}
                            systemAudioNotice={
                              systemAudioNoticeKey ? t(systemAudioNoticeKey) : null
                            }
                            onMenuOpenChange={setMicMenuOpen}
                            popSide={popSide}
                            avoidCollisions={!asWindow}
                            onToggle={handleMicToggle}
                            onSelectMicDevice={(deviceId) => {
                              void handleMicDeviceSelect(deviceId);
                            }}
                            onOpenMicMenu={() => {
                              void refreshMicDevices();
                            }}
                          />

                          <div className="mx-2">
                            <Divider />
                          </div>

                          {/* Camera */}
                          <div className="flex items-center gap-0.5 rounded-[14px] bg-sf-bg p-1">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  onClick={() => {
                                    void handleCameraToggle();
                                  }}
                                  disabled={cameraLocked || cameraLoading}
                                  aria-label={t('camera')}
                                  aria-pressed={cameraEnabled}
                                  className={itemCls(cameraEnabled)}
                                >
                                  <ItemLabel
                                    icon={
                                      cameraLoading ? (
                                        <Spinner className="size-4 text-sf-border fill-sf-primary" />
                                      ) : cameraEnabled ? (
                                        <IconVideo size={18} />
                                      ) : (
                                        <IconVideoOff size={18} />
                                      )
                                    }
                                  >
                                    {cameraEnabled ? t('cameraOn') : t('cameraOff')}
                                  </ItemLabel>
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent side={popSide} avoidCollisions={!asWindow}>
                                {cameraLocked
                                  ? t('cameraLocked')
                                  : cameraLoading
                                    ? t('loadingCamera')
                                    : cameraEnabled
                                      ? t('cameraTurnOff')
                                      : t('cameraTurnOn')}
                              </TooltipContent>
                            </Tooltip>

                            <DropdownMenu
                              onOpenChange={(open) => {
                                setCameraMenuOpen(open);
                                if (open) {
                                  void refreshCameraDevices();
                                }
                              }}
                            >
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon-sm"
                                      disabled={
                                        cameraLocked || cameraLoading || cameraDevices.length === 0
                                      }
                                      aria-label={t('cameraSource')}
                                      className="h-[46px] w-6 rounded-[10px] text-sf-primary/80"
                                    >
                                      <ChevronDown className="size-3.5" strokeWidth={2.25} />
                                    </Button>
                                  </DropdownMenuTrigger>
                                </TooltipTrigger>
                                <TooltipContent side={popSide} avoidCollisions={!asWindow}>
                                  {selectedCamera?.label
                                    ? t('cameraSourceLabel', { label: selectedCamera.label })
                                    : t('cameraSource')}
                                </TooltipContent>
                              </Tooltip>

                              <DropdownMenuContent
                                side={popSide}
                                avoidCollisions={!asWindow}
                                sideOffset={10}
                                align="center"
                                className="min-w-[220px] max-h-56"
                              >
                                {cameraDevices.length === 0 ? (
                                  <FloatingToolbarMenuEmptyState
                                    icon={<IconVideoOff size={16} />}
                                    title={t('noCameras_title')}
                                    description={t('noCameras_desc')}
                                  />
                                ) : (
                                  <DropdownMenuRadioGroup
                                    value={selectedCamera?.deviceId}
                                    onValueChange={(value) => {
                                      void handleCameraDeviceSelect(value);
                                    }}
                                  >
                                    {cameraDevices.map((device, idx) => (
                                      <DropdownMenuRadioItem
                                        key={device.deviceId}
                                        value={device.deviceId}
                                      >
                                        {device.label || `Camera ${idx + 1}`}
                                      </DropdownMenuRadioItem>
                                    ))}
                                  </DropdownMenuRadioGroup>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>

                          <div className="mx-1"></div>

                          {/* More options */}
                          <DropdownMenu
                            open={moreMenuOpen}
                            onOpenChange={(open) => {
                              if (!open && teleprompterLoadingRef.current) {
                                return;
                              }
                              setMoreMenuOpen(open);
                            }}
                          >
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    aria-label={t('moreOptions')}
                                    className={itemCls(moreMenuOpen)}
                                  >
                                    <ItemLabel icon={<IconMoreVertical size={18} />}>
                                      {t('more')}
                                    </ItemLabel>
                                  </Button>
                                </DropdownMenuTrigger>
                              </TooltipTrigger>
                              <TooltipContent side={popSide} avoidCollisions={!asWindow}>
                                {t('moreOptions')}
                              </TooltipContent>
                            </Tooltip>
                            <DropdownMenuContent
                              side={popSide}
                              avoidCollisions={!asWindow}
                              sideOffset={10}
                              align="center"
                              className="min-w-[180px]"
                            >
                              <DropdownMenuItem
                                className="gap-2.5"
                                onSelect={(event) => {
                                  event.preventDefault();
                                  localStorage.setItem(CLICK_ZOOM_KEY, clickZoom ? 'off' : 'on');
                                  setClickZoom(!clickZoom);
                                }}
                              >
                                <IconZoom size={15} className="shrink-0 text-sf-secondary" />
                                <span className="flex-1">{t('clickZoom')}</span>
                                {clickZoom && (
                                  <IconCheck size={12} className="shrink-0 text-primary" />
                                )}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                className="gap-2.5"
                                onSelect={() => {
                                  if (sceneOverlayOpen) {
                                    localStorage.setItem(
                                      'sf:open-scene-modal',
                                      Date.now().toString(),
                                    );
                                  }
                                  window.forture.showMain();
                                }}
                              >
                                <IconHome size={15} className="shrink-0 text-sf-secondary" />
                                <span className="flex-1">{t('openApp')}</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                className="gap-2.5"
                                onSelect={() => {
                                  const opening = !teleprompterOpen;
                                  window.forture.toggleTeleprompter();
                                  setTeleprompterOpen(opening);
                                  if (opening) {
                                    teleprompterLoadingRef.current = true;
                                    setTeleprompterLoading(true);
                                  }
                                }}
                              >
                                <IconScript size={15} className="shrink-0 text-sf-secondary" />
                                <span className="flex-1">{t('teleprompter')}</span>
                                {teleprompterOpen &&
                                  (teleprompterLoading ? (
                                    <Spinner className="size-3 shrink-0 fill-sf-secondary text-sf-border" />
                                  ) : (
                                    <IconCheck size={12} className="shrink-0 text-primary" />
                                  ))}
                              </DropdownMenuItem>
                              {windowSources.length > 0 &&
                                !navigator.platform.startsWith('Linux') && (
                                  <>
                                    <div className="my-1 h-px bg-sf-border" />
                                    <div className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-sf-secondary">
                                      Capture privacy: exclude windows
                                    </div>
                                    {windowSources.map((source) => {
                                      const title = source.windowTitle ?? source.name;
                                      const checked = excludedWindowTitles.includes(title);
                                      return (
                                        <DropdownMenuItem
                                          key={source.id}
                                          className="gap-2.5"
                                          onSelect={(event) => {
                                            event.preventDefault();
                                            setExcludedWindowTitles((current) =>
                                              checked
                                                ? current.filter((value) => value !== title)
                                                : [...current, title],
                                            );
                                          }}
                                        >
                                          <span className="flex-1 truncate">{title}</span>
                                          {checked && (
                                            <IconCheck
                                              size={12}
                                              className="shrink-0 text-primary"
                                            />
                                          )}
                                        </DropdownMenuItem>
                                      );
                                    })}
                                    <div className="px-2 pb-1.5 pt-1 text-[10px] leading-tight text-sf-secondary">
                                      Hidden before saving on Windows and macOS display recordings.
                                    </div>
                                  </>
                                )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </motion.div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <div className="mx-2"></div>

                  {captureMode === 'video' && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        openAfterRef.current = true;
                        void handleRecordClick();
                      }}
                      disabled={recordDisabled}
                      className="mr-1 h-[42px] rounded-[12px] px-3 text-sm"
                    >
                      {t('startOpen')}
                    </Button>
                  )}

                  {/* Record */}
                  <Button
                    variant="ghost"
                    // Enter starts at once: the shortcut leaves the keyboard here.
                    autoFocus
                    onClick={() => {
                      openAfterRef.current = false;
                      void (captureMode === 'photo' ? handleShutterClick() : handleRecordClick());
                    }}
                    aria-label={captureMode === 'photo' ? t('takeScreenshot') : t('record')}
                    disabled={recordDisabled}
                    className="relative h-[42px] rounded-[12px] px-4 text-md font-semibold text-[#0f121b] hover:bg-transparent hover:text-[#0f121b]"
                  >
                    {/* The fill morphs red ↔ white on the same spring as the switch. */}
                    <motion.span
                      aria-hidden
                      className="absolute inset-0 rounded-[12px]"
                      initial={false}
                      animate={{ backgroundColor: captureMode === 'photo' ? '#f5f5f7' : '#ff6a55' }}
                      transition={modeSpring}
                    />
                    <span className="relative z-10 flex items-center gap-2">
                      {captureMode === 'photo' ? (
                        <IconCamera size={18} />
                      ) : (
                        <span aria-hidden className="size-3 rounded-full bg-[#0f121b]" />
                      )}
                      {captureMode === 'photo' ? t('takeScreenshot') : t('record')}
                    </span>
                  </Button>
                </motion.div>
              ) : (
                <motion.div
                  key="recording"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="flex items-center"
                >
                  <div className="relative ml-2 flex h-7 w-7 items-center justify-center">
                    {/* Not animated: a pulse redraws the screen, and the video, 60 times a second. */}
                    {!isPaused && (
                      <div
                        className={`absolute h-5 w-5 rounded-full opacity-25 ${
                          isAppendMode ? 'bg-primary' : 'bg-sf-red'
                        }`}
                      />
                    )}
                    <div
                      className={`h-3 w-3 rounded-full transition-colors ${
                        isPaused ? 'bg-sf-primary/55' : isAppendMode ? 'bg-primary' : 'bg-sf-red'
                      }`}
                    />
                  </div>

                  <div className="mx-3 flex min-w-[76px] flex-col items-start">
                    <span
                      className={`font-mono text-lg leading-tight font-semibold tabular-nums transition-colors ${
                        isPaused ? 'text-sf-secondary' : 'text-sf-primary'
                      }`}
                    >
                      {formatTime(elapsed)}
                    </span>
                    <span className="flex items-center gap-1 text-2xs leading-none text-sf-secondary">
                      {micEnabled ? <IconMicrophone size={11} /> : <IconMicrophoneOff size={11} />}
                      <span role="status">{isPaused ? t('paused') : t('recordingNow')}</span>
                    </span>
                  </div>

                  <Divider />

                  <AnimatePresence mode="wait">
                    {discardConfirming ? (
                      <motion.div
                        key="discard-confirm"
                        initial={{ opacity: 0, width: 0 }}
                        animate={{ opacity: 1, width: 'auto' }}
                        exit={{ opacity: 0, width: 0 }}
                        transition={{ duration: 0.18 }}
                        className="mx-3 flex items-center gap-1.5 overflow-hidden"
                      >
                        <span className="whitespace-nowrap text-xs text-sf-secondary">
                          {t('discardConfirm')}
                        </span>
                        <Button
                          variant="ghost"
                          onClick={() => {
                            void handleDiscard();
                          }}
                          aria-label={t('ariaConfirmDiscard')}
                          className="h-10 rounded-[10px] bg-sf-red/15 px-3 text-sm text-sf-red hover:bg-sf-red/25 hover:text-sf-red"
                        >
                          {t('discard')}
                        </Button>
                        <Button
                          variant="ghost"
                          autoFocus
                          onClick={() => setDiscardConfirming(false)}
                          aria-label={t('ariaCancelDiscard')}
                          className="h-10 rounded-[10px] px-3 text-sm"
                        >
                          {t('cancel')}
                        </Button>
                      </motion.div>
                    ) : stopChoices ? (
                      <motion.div
                        key="stop-options"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="ml-2 flex items-center gap-0.5"
                      >
                        {(
                          [
                            ['resume', IconPlayerPlayFilled, handlePause],
                            ['stopSave', IconDeviceFloppy, () => void handleStop()],
                            ['stopCopy', IconCopy, () => void handleStop({ copy: true })],
                            ['stopOpen', IconHome, () => void handleStop({ open: true })],
                            ['discard', IconTrash, () => setDiscardConfirming(true)],
                          ] as const
                        ).map(([key, Icon, onClick]) => (
                          <Button
                            key={key}
                            variant="ghost"
                            onClick={onClick}
                            className={cn(
                              itemCls(),
                              key === 'stopSave' &&
                                'bg-sf-red text-[#0f121b] hover:bg-sf-red/90 hover:text-[#0f121b]',
                            )}
                          >
                            <ItemLabel icon={<Icon size={18} />}>{t(key)}</ItemLabel>
                          </Button>
                        ))}
                      </motion.div>
                    ) : (
                      <motion.div key="stop" className="ml-2 flex items-center gap-1.5">
                        <Button variant="ghost" onClick={handlePause} className={itemCls(isPaused)}>
                          <ItemLabel
                            icon={
                              isPaused ? (
                                <IconPlayerPlayFilled size={18} />
                              ) : (
                                <IconPlayerPauseFilled size={18} />
                              )
                            }
                          >
                            {t(isPaused ? 'resume' : 'pause')}
                          </ItemLabel>
                        </Button>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              onClick={requestStop}
                              aria-label={t('stopRecording')}
                              className="h-[42px] rounded-[12px] bg-sf-red px-4 text-md font-semibold text-[#0f121b] hover:bg-sf-red/90 hover:text-[#0f121b]"
                            >
                              <span aria-hidden className="size-3 rounded-[3px] bg-[#0f121b]" />
                              {t('stop')}
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent side={popSide} avoidCollisions={!asWindow}>
                            {t('stopRecording')}
                            <ShortcutHint accelerator={captureShortcuts.record} />
                          </TooltipContent>
                        </Tooltip>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
