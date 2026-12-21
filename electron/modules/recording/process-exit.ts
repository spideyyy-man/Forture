import type { ChildProcess } from 'node:child_process';

type ExitableProcess = Pick<ChildProcess, 'once' | 'kill'>;

/** Waits for a child process to exit successfully, with a bounded kill fallback. */
export function waitForSuccessfulExit(
  proc: ExitableProcess,
  timeoutMs: number,
  operation: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };

    const timeout = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // The process may have exited between the timeout and kill request.
      }
      finish(new Error(`${operation} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.once('close', (code, signal) => {
      if (code === 0) {
        finish();
      } else {
        finish(new Error(`${operation} exited with code ${code} (signal ${signal ?? 'none'})`));
      }
    });
    proc.once('error', (error) => finish(error));
  });
}
