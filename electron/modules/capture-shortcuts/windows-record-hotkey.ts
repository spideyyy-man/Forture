import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import log from '../../lib/logger';
import { setWindowsRecordHotkey } from './service';

/** A helper that keeps dying (blocked by antivirus, say) is not restarted forever. */
const MAX_RESTARTS = 3;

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
  let stopped = false;
  let restarts = 0;
  let child: ChildProcess;
  const start = () => {
    child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    child.on('spawn', () => setWindowsRecordHotkey(true));
    child.on('error', (error) => log.warn('[capture-shortcuts] hotkey helper failed', { error }));
    child.on('exit', (code) => {
      setWindowsRecordHotkey(false);
      if (stopped) {
        return;
      }
      log.warn('[capture-shortcuts] hotkey helper exited', { code, restarts });
      if (restarts < MAX_RESTARTS) {
        restarts += 1;
        setTimeout(() => !stopped && start(), restarts * 1000);
      }
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('record')) {
        onRecord();
      }
    });
  };
  start();
  return () => {
    stopped = true;
    child.kill();
  };
}
