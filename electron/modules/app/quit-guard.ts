import { dialog, ipcMain, type BrowserWindow } from 'electron';
import { CH } from '../../channels';

/**
 * Asks the editor to save. One that never answers counts as not saved. `forNewRecording` also
 * saves a recording that has no title yet, as the next one is about to replace it.
 */
export function flushProject(
  window: BrowserWindow,
  timeoutMs: number,
  forNewRecording = false,
): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (saved: boolean) => {
      clearTimeout(timer);
      ipcMain.removeListener(CH.app.FLUSHED, onReply);
      resolve(saved);
    };
    const onReply = (_event: unknown, saved: boolean) => done(saved);
    const timer = setTimeout(() => done(false), timeoutMs);
    ipcMain.on(CH.app.FLUSHED, onReply);
    window.webContents.send(CH.app.FLUSH_BEFORE_QUIT, forNewRecording);
  });
}

async function quitAnyway(message: string, detail: string): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message,
    detail,
    buttons: ['Cancel', 'Quit anyway'],
    defaultId: 0,
    cancelId: 0,
  });
  return response === 1;
}

/** False when the user chooses to stay, so no work is thrown away without a word. */
export async function confirmQuit({
  window,
  recording,
  exporting,
}: {
  window: BrowserWindow | null;
  recording: boolean;
  exporting: boolean;
}): Promise<boolean> {
  if (
    recording &&
    !(await quitAnyway(
      'A recording is in progress',
      'Quitting now ends it without adding it to your library. Stop the recording first to keep it.',
    ))
  ) {
    return false;
  }
  if (
    exporting &&
    !(await quitAnyway('An export is still running', 'Quitting now leaves no finished video.'))
  ) {
    return false;
  }
  if (!window || window.isDestroyed() || window.webContents.isCrashed()) {
    return true;
  }
  if (await flushProject(window, 10_000)) {
    return true;
  }
  window.show();
  return quitAnyway(
    'Your project is not saved',
    'Give it a title, or free some disk space, to keep your work.',
  );
}
