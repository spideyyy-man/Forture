import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import log from '../../lib/logger';

/** Runs the helper that gives Forture Win+Shift+R while the app is open. */
export function startWindowsRecordHotkey(onRecord: () => void): () => void {
  if (process.platform !== 'win32') {
    return () => undefined;
  }
  const exe = app.isPackaged
    ? path.join(process.resourcesPath, 'FortureHotkey.exe')
    : path.join(app.getAppPath(), 'native', 'bin', 'win32-x64', 'FortureHotkey.exe');
  if (!fs.existsSync(exe)) {
    log.warn('[capture-shortcuts] hotkey helper missing', { exe });
    return () => undefined;
  }
  const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  child.on('error', (error) => log.warn('[capture-shortcuts] hotkey helper failed', { error }));
  child.stdout.on('data', (chunk: Buffer) => {
    if (chunk.toString().includes('record')) {
      onRecord();
    }
  });
  return () => {
    child.kill();
  };
}
