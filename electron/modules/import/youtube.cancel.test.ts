// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const proc = vi.hoisted(() => ({ fail: (_: Error): void => undefined, started: 0 }));

vi.mock('electron', () => ({ app: { once: vi.fn(), removeListener: vi.fn() } }));
vi.mock('node:child_process', () => {
  const execFile = vi.fn();
  Object.assign(execFile, {
    [Symbol.for('nodejs.util.promisify.custom')]: () => {
      const run = new Promise<void>((_resolve, reject) => {
        proc.fail = reject;
      });
      proc.started += 1;
      return Object.assign(run, {
        child: { kill: () => proc.fail(new Error('killed')), stdout: { on: vi.fn() } },
      });
    },
  });
  return { execFile, default: { execFile } };
});
vi.mock('../ffmpeg/index', () => ({ getFFmpegPath: vi.fn() }));
vi.mock('./service', () => ({ importVideoFromPath: vi.fn() }));

import { cancelYouTubeImport, importFromYouTube } from './youtube';

describe('cancelYouTubeImport', () => {
  it('ends the download without an error and allows another', async () => {
    const first = importFromYouTube('https://youtu.be/abc');
    await vi.waitFor(() => expect(proc.started).toBe(1));
    cancelYouTubeImport();
    await expect(first).resolves.toBeNull();

    const second = importFromYouTube('https://youtu.be/abc');
    await vi.waitFor(() => expect(proc.started).toBe(2));
    cancelYouTubeImport();
    await expect(second).resolves.toBeNull();
  });
});
