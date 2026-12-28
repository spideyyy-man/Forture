import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Puts the file itself on the clipboard, which Electron's own clipboard cannot do. */
export async function copyFileToClipboard(filePath: string): Promise<void> {
  if (!(await fs.stat(filePath)).isFile()) {
    throw new Error('Nothing to copy: not a file');
  }
  if (process.platform === 'win32') {
    // Through the environment, so no character in the name can be read as PowerShell.
    await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -LiteralPath $env:FORTURE_COPY'],
      { env: { ...process.env, FORTURE_COPY: filePath }, windowsHide: true, timeout: 20_000 },
    );
    return;
  }
  if (process.platform === 'darwin') {
    await run('osascript', [
      '-e',
      'on run argv',
      '-e',
      'set the clipboard to (POSIX file (item 1 of argv))',
      '-e',
      'end run',
      filePath,
    ]);
    return;
  }
  throw new Error('Copying a video file is not supported on Linux yet');
}
