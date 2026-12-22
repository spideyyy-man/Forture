import { useEffect, useRef } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import { useStore } from 'src/store';

interface TimelineHotkeys {
  onTogglePlay: () => void;
  onSplitAtPlayhead: () => void;
  onTrimStart: () => void;
  onTrimEnd: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onDeleteSelected: () => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onAddZoom: () => void;
  onAddCinematicZoom: () => void;
  onAddText: () => void;
  onAddMask: () => void;
}

function blurFocusedButtonOrAction(): void {
  const activeElement = document.activeElement;
  if (!(activeElement instanceof HTMLElement)) {
    return;
  }

  const isButtonLike = Boolean(activeElement.closest('button, [role="button"], a[href]'));
  const isTimelineAction = Boolean(activeElement.closest('.timeline-editor-action'));
  if (isButtonLike || isTimelineAction) {
    activeElement.blur();
  }
}

// The Screenshot editor overlays the timeline; its keys (Delete, Cmd+Z, T…)
// must not also edit the video underneath. This goes through `ignoreEventWhen`,
// not `enabled`: react-hotkeys-hook stops the event outright when an `enabled`
// callback returns false, so the editor's own hotkeys would never see it.
const isScreenshotEditorOpen = () => useStore.getState().screenshotCapture !== null;

export function useTimelineGlobalHotkeys(callbacks: TimelineHotkeys): void {
  const callbacksRef = useRef<TimelineHotkeys>(callbacks);

  useEffect(() => {
    callbacksRef.current = callbacks;
  });

  // Read at focus time: browsers turn :focus-visible on for a mouse-focused
  // button as soon as a key is pressed, so at keydown it is too late.
  const keyboardFocusedRef = useRef<EventTarget | null>(null);

  useEffect(() => {
    const onFocusIn = ({ target }: FocusEvent) => {
      const isKeyboardButton =
        target instanceof Element &&
        target.matches('button, [role="button"], a[href]') &&
        target.matches(':focus-visible');
      keyboardFocusedRef.current = isKeyboardButton ? target : null;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  useHotkeys(
    'space',
    () => {
      blurFocusedButtonOrAction();
      callbacksRef.current.onTogglePlay();
    },
    {
      preventDefault: true,
      enableOnFormTags: false,
      // A button reached by keyboard keeps Space, so it can be pressed.
      ignoreEventWhen: () =>
        isScreenshotEditorOpen() || document.activeElement === keyboardFocusedRef.current,
    },
    [],
  );

  useHotkeys(
    'meta+a, ctrl+a',
    () => {
      blurFocusedButtonOrAction();
      callbacksRef.current.onSelectAll();
    },
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    'meta+b, ctrl+b',
    () => {
      blurFocusedButtonOrAction();
      callbacksRef.current.onSplitAtPlayhead();
    },
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    'q',
    () => callbacksRef.current.onTrimStart(),
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    'w',
    () => callbacksRef.current.onTrimEnd(),
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    'meta+shift+z, ctrl+shift+z, ctrl+y',
    () => {
      blurFocusedButtonOrAction();
      callbacksRef.current.onRedo();
    },
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    'meta+z, ctrl+z',
    () => {
      blurFocusedButtonOrAction();
      callbacksRef.current.onUndo();
    },
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    'escape',
    () => callbacksRef.current.onClearSelection(),
    { ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    'delete, backspace',
    () => {
      blurFocusedButtonOrAction();
      callbacksRef.current.onDeleteSelected();
    },
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    'z',
    () => callbacksRef.current.onAddZoom(),
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    'shift+z',
    () => callbacksRef.current.onAddCinematicZoom(),
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    't',
    () => callbacksRef.current.onAddText(),
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );

  useHotkeys(
    'm',
    () => callbacksRef.current.onAddMask(),
    { preventDefault: true, ignoreEventWhen: isScreenshotEditorOpen },
    [],
  );
}
