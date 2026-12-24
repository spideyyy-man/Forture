import { execFile, type ChildProcess } from 'node:child_process';
import { app } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { RecordingResult } from '../../../src/types/index';
import { getFFmpegPath } from '../ffmpeg/index';
import { importVideoFromPath } from './service';

const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);

/** Accepts only https YouTube links: the string is handed to an external downloader. */
export function parseYouTubeUrl(input: string): string {
  let url: URL | null = null;
  try {
    url = new URL(input.trim());
  } catch {
    // Reported below.
  }
  if (!url || url.protocol !== 'https:' || !HOSTS.has(url.hostname)) {
    throw new Error('Enter a YouTube link that starts with https://');
  }
  return url.href;
}

let current: AbortController | null = null;

export function cancelYouTubeImport(): void {
  current?.abort();
}

/** Folders left behind when the app was closed or crashed mid-download. */
async function removeStaleDownloads(): Promise<void> {
  const names = await fs.readdir(os.tmpdir()).catch((): string[] => []);
  await Promise.all(
    names
      .filter((name) => name.startsWith('forture-yt-'))
      .map((name) =>
        fs
          .rm(path.join(os.tmpdir(), name), { recursive: true, force: true })
          .catch((): void => undefined),
      ),
  );
}

/** yt-dlp runs as a launcher with a child process, so Windows needs the whole tree ended. */
function killTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => undefined);
  } else {
    child.kill();
  }
}

/**
 * Downloads with the user's own yt-dlp (not bundled) and imports the result.
 * Resolves to null when cancelled.
 */
export async function importFromYouTube(
  input: string,
  onProgress?: (percent: number) => void,
): Promise<RecordingResult | null> {
  const url = parseYouTubeUrl(input);
  if (current) {
    throw new Error('A download is already running');
  }
  const stop = new AbortController();
  current = stop;
  const abort = () => stop.abort();
  app.once('will-quit', abort);
  let dir = '';
  try {
    const ffmpeg = await getFFmpegPath();
    await removeStaleDownloads();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forture-yt-'));
    const run = promisify(execFile)(
      'yt-dlp',
      [
        '--ignore-config',
        '--no-playlist',
        '--newline',
        '-f',
        // H.264 first: the editor decodes it in hardware on the most machines
        'bv*[height<=1080][vcodec^=avc1]+ba[ext=m4a]/b[height<=1080][ext=mp4]/b[height<=1080]',
        '--merge-output-format',
        'mp4',
        ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
        '-o',
        path.join(dir, 'video.%(ext)s'),
        '--',
        url,
      ],
      {
        timeout: 30 * 60_000,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true,
      },
    );
    stop.signal.addEventListener('abort', () => killTree(run.child), { once: true });
    run.child.stdout?.on('data', (chunk: Buffer | string) => {
      const percent = String(chunk).match(/\[download\]\s+([\d.]+)%/);
      if (percent) {
        onProgress?.(Number(percent[1]));
      }
    });
    if (stop.signal.aborted) {
      killTree(run.child);
    }
    await run;
    const [name] = await fs.readdir(dir);
    if (!name) {
      throw new Error('yt-dlp did not produce a video');
    }
    const result = await importVideoFromPath(path.join(dir, name));
    return stop.signal.aborted ? null : result;
  } catch (error) {
    if (stop.signal.aborted) {
      return null;
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('yt-dlp is not installed. Run: winget install yt-dlp.yt-dlp, then restart.');
    }
    throw error;
  } finally {
    current = null;
    app.removeListener('will-quit', abort);
    if (dir) {
      // A file still held open is swept up before the next download.
      await fs.rm(dir, { recursive: true, force: true }).catch((): void => undefined);
    }
  }
}
