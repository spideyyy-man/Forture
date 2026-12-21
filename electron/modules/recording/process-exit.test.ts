// @vitest-environment node

import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitForSuccessfulExit } from './process-exit';

function fakeProcess() {
  const emitter = new EventEmitter() as EventEmitter & { kill: ReturnType<typeof vi.fn> };
  emitter.kill = vi.fn();
  return emitter;
}

describe('waitForSuccessfulExit', () => {
  afterEach(() => vi.useRealTimers());

  it('resolves after a successful close', async () => {
    const proc = fakeProcess();
    const result = waitForSuccessfulExit(proc as never, 2_000, 'recovery');
    proc.emit('close', 0, null);
    await expect(result).resolves.toBeUndefined();
    expect(proc.kill).not.toHaveBeenCalled();
  });

  it('rejects when the process exits unsuccessfully', async () => {
    const proc = fakeProcess();
    const result = waitForSuccessfulExit(proc as never, 2_000, 'recovery');
    proc.emit('close', 1, null);
    await expect(result).rejects.toThrow('recovery exited with code 1');
  });

  it('clears its timeout when process creation fails', async () => {
    vi.useFakeTimers();
    const proc = fakeProcess();
    const result = waitForSuccessfulExit(proc as never, 2_000, 'recovery');
    proc.emit('error', new Error('spawn failed'));
    await expect(result).rejects.toThrow('spawn failed');
    await vi.advanceTimersByTimeAsync(2_001);
    expect(proc.kill).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('kills and rejects a process that exceeds the recovery deadline', async () => {
    vi.useFakeTimers();
    const proc = fakeProcess();
    const result = waitForSuccessfulExit(proc as never, 2_000, 'recovery');
    const assertion = expect(result).rejects.toThrow('recovery timed out after 2000ms');
    await vi.advanceTimersByTimeAsync(2_000);
    await assertion;
    expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
  });
});
