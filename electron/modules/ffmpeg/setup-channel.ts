import { BrowserWindow, ipcMain } from 'electron';
import { CH } from '../../channels';
import { handleChannel } from '../../lib/ipc-main';
import { isFFmpegAvailable } from './index';

export function registerFFmpegSetupChannels(): void {
  handleChannel<[], { available: boolean }>(CH.ffmpeg.SETUP_STATUS, async () => {
    const available = await isFFmpegAvailable();
    return { available };
  });

  // There is no in-app downloader; answer at once so the setup dialog never hangs.
  ipcMain.removeAllListeners(CH.ffmpeg.INSTALL);
  ipcMain.on(CH.ffmpeg.INSTALL, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.webContents.send(CH.ffmpeg.INSTALL_DONE, {
      success: false,
      error: 'Automatic install is not available. Install FFmpeg, then restart Framewright.',
    });
  });
}
