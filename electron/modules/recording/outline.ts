import { BrowserWindow } from 'electron';

type Bounds = { x: number; y: number; width: number; height: number };

const BORDER = 4;
const PAGE = `data:text/html,<style>body{margin:0;height:100vh;box-sizing:border-box;border:${BORDER}px solid %23ff3b30}</style>`;

let outline: BrowserWindow | null = null;

/** The frame sits just outside what is recorded, but never off the monitor. */
export function outlineBounds(target: Bounds, display: Bounds): Bounds {
  const x = Math.max(Math.round(target.x) - BORDER, display.x);
  const y = Math.max(Math.round(target.y) - BORDER, display.y);
  const right = Math.min(Math.round(target.x + target.width) + BORDER, display.x + display.width);
  const bottom = Math.min(
    Math.round(target.y + target.height) + BORDER,
    display.y + display.height,
  );
  return { x, y, width: Math.max(right - x, 1), height: Math.max(bottom - y, 1) };
}

/** Only the border itself is a window: a see-through one over the screen slows other apps down. */
export function outlineShape({ width, height }: Bounds): Bounds[] {
  return [
    { x: 0, y: 0, width, height: BORDER },
    { x: 0, y: height - BORDER, width, height: BORDER },
    { x: 0, y: 0, width: BORDER, height },
    { x: width - BORDER, y: 0, width: BORDER, height },
  ];
}

/** Draws a red frame around what is being recorded, left out of the recording itself. */
export function showRecordingOutline(bounds: Bounds): void {
  hideRecordingOutline();
  // shortcut: Windows only, the one platform where content protection keeps it out of the video;
  // macOS needs its capture helper to exclude a second window first.
  if (process.platform !== 'win32') {
    return;
  }
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    focusable: false,
    hasShadow: false,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  outline = win;
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  win.once('ready-to-show', () => {
    if (outline === win) {
      // Before it is shown, so that no frame of the video has it.
      win.setContentProtection(true);
      moveRecordingOutline(bounds);
      win.showInactive();
    }
  });
  void win.loadURL(PAGE).catch(() => undefined);
}

export function moveRecordingOutline(bounds: Bounds): void {
  outline?.setBounds(bounds);
  outline?.setShape(outlineShape(bounds));
}

/** Faded while paused, so a paused recording never looks live. */
export function dimRecordingOutline(paused: boolean): void {
  outline?.setOpacity(paused ? 0.35 : 1);
}

export function hideRecordingOutline(): void {
  outline?.destroy();
  outline = null;
}
