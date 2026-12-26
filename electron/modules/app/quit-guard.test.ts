// @vitest-environment node
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CH } from '../../channels';

const electron = vi.hoisted(() => ({
  dialog: { showMessageBox: vi.fn() },
  ipcMain: null as unknown as EventEmitter,
}));
vi.mock('electron', () => electron);
electron.ipcMain = new EventEmitter();

import { confirmQuit } from './quit-guard';

const windowThatSaves = (saved: boolean) =>
  ({
    isDestroyed: () => false,
    show: vi.fn(),
    webContents: {
      isCrashed: () => false,
      send: () => queueMicrotask(() => electron.ipcMain.emit(CH.app.FLUSHED, {}, saved)),
    },
  }) as never;

describe('confirmQuit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('quits quietly once the project is saved', async () => {
    const quit = confirmQuit({ window: windowThatSaves(true), recording: false, exporting: false });
    await expect(quit).resolves.toBe(true);
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('stays when a recording or unsaved work would be lost and the user cancels', async () => {
    electron.dialog.showMessageBox.mockResolvedValue({ response: 0 });
    await expect(confirmQuit({ window: null, recording: true, exporting: false })).resolves.toBe(
      false,
    );
    await expect(
      confirmQuit({ window: windowThatSaves(false), recording: false, exporting: false }),
    ).resolves.toBe(false);
  });
});
