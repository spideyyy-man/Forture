import { BrowserWindow, screen } from 'electron';
import log from '../../lib/logger';
import { pinWindowToAllWorkspaces } from '../../lib/workspace-pin';
import { focusOverlay } from '../../lib/focus-overlay';
import type {
  AreaSelectorStill,
  AreaSelectorStillRequest,
  SelectedArea,
} from '../../../src/types/index';

let selectorWindow: BrowserWindow | null = null;
let pendingResolve: ((area: SelectedArea | null) => void) | null = null;
/** The display the open selector covers, so a capture can crop that one and no other. */
let selectorDisplay: SelectedArea['display'] | null = null;
/** Wayland: the still the open selector shows, for its page to fetch. */
let selectorStill: AreaSelectorStill | null = null;

export function getAreaSelectorStill(): AreaSelectorStill | null {
  return selectorStill;
}

function isAlive(): boolean {
  return selectorWindow !== null && !selectorWindow.isDestroyed();
}

/**
 * Draws an area on a display: the one with that id (picked on its overlay when several are
 * attached), else the main display.
 */
export function openAreaSelector(
  preloadPath: string,
  loadURL: (win: BrowserWindow, hash: string) => void,
  purpose: 'record' | 'screenshot' = 'record',
  displayId: number | null = null,
): Promise<SelectedArea | null> {
  if (isAlive()) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    pendingResolve = resolve;

    const allDisplays = screen.getAllDisplays();
    const display =
      (displayId !== null ? allDisplays.find((candidate) => candidate.id === displayId) : null) ??
      screen.getPrimaryDisplay();

    log.info('[area-selector] display', {
      id: display.id,
      requestedId: displayId,
      bounds: display.bounds,
      workArea: display.workArea,
      scaleFactor: display.scaleFactor,
    });
    log.info(
      '[area-selector] allDisplays',
      allDisplays.map((d) => ({ id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor })),
    );

    const { x, y, width, height } = display.bounds;
    selectorDisplay = { id: display.id, x, y, width, height };
    selectorStill = null;

    const win = new BrowserWindow({
      x,
      y,
      width,
      height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      hasShadow: false,
      fullscreen: false,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        sandbox: false,
      },
    });

    pinWindowToAllWorkspaces(win);
    win.setAlwaysOnTop(true, 'screen-saver');
    // macOS repositions the window after setVisibleOnAllWorkspaces/setAlwaysOnTop.
    // Force it back to the exact display bounds.
    win.setBounds({ x, y, width, height });

    loadURL(win, purpose === 'screenshot' ? 'area-selector-screenshot' : 'area-selector');

    win.once('ready-to-show', () => {
      win.setBounds({ x, y, width, height });
      const actual = win.getBounds();
      const contentSize = win.getContentSize();
      log.info('[area-selector] window.getBounds() after ready', actual);
      log.info('[area-selector] window.getContentSize() after ready', contentSize);
    });

    win.webContents.once('did-finish-load', () => {
      win.setBounds({ x, y, width, height });
      const actual = win.getBounds();
      log.info('[area-selector] window.getBounds() after did-finish-load', actual);
      focusOverlay(win);
    });

    win.on('closed', () => {
      selectorWindow = null;
      if (pendingResolve) {
        pendingResolve(null);
        pendingResolve = null;
      }
    });

    selectorWindow = win;
    log.info('[area-selector] BrowserWindow created with bounds', { x, y, width, height });
  });
}

/**
 * Wayland: draw the area on a still of the screen the user picked in the share dialog, shown
 * full screen wherever the compositor puts the window. The area comes back in the still's own
 * pixels (the page maps it), so which monitor shows it does not matter.
 */
export function openAreaSelectorOnStill(
  preloadPath: string,
  loadURL: (win: BrowserWindow, hash: string) => void,
  still: AreaSelectorStillRequest,
  purpose: 'record' | 'screenshot' = 'screenshot',
): Promise<SelectedArea | null> {
  if (isAlive()) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    pendingResolve = resolve;
    selectorDisplay = null;
    selectorStill = {
      dataUrl: `data:image/png;base64,${Buffer.from(still.png).toString('base64')}`,
      width: still.width,
      height: still.height,
    };

    const win = new BrowserWindow({
      frame: false,
      backgroundColor: '#000000',
      fullscreen: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        sandbox: false,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    loadURL(win, purpose === 'record' ? 'area-selector-record-still' : 'area-selector-still');
    win.webContents.once('did-finish-load', () => focusOverlay(win));

    win.on('closed', () => {
      selectorWindow = null;
      selectorStill = null;
      if (pendingResolve) {
        pendingResolve(null);
        pendingResolve = null;
      }
    });

    selectorWindow = win;
    log.info('[area-selector] still selector opened', { width: still.width, height: still.height });
  });
}

export function confirmAreaSelection(area: {
  x: number;
  y: number;
  width: number;
  height: number;
}): void {
  log.info('[area-selector] confirmed', area);
  if (pendingResolve) {
    const { x, y, width, height } = area;
    pendingResolve(selectorDisplay ? { x, y, width, height, display: selectorDisplay } : area);
    pendingResolve = null;
  }
  if (isAlive()) {
    selectorWindow?.close();
  }
}

export function cancelAreaSelection(): void {
  log.info('[area-selector] cancelled');
  if (pendingResolve) {
    pendingResolve(null);
    pendingResolve = null;
  }
  if (isAlive()) {
    selectorWindow?.close();
  }
}

export function getAreaSelectorWindow(): BrowserWindow | null {
  return isAlive() ? selectorWindow : null;
}
