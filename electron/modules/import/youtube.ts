import { execFile } from 'node:child_process';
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

let downloading = false;

/** Folders left behind when the app was closed or crashed mid-download. */
async function removeStaleDownloads(): Promise<void> {
  const names = await fs.readdir(os.tmpdir()).catch((): string[] => []);
  await Promise.all(
    names
      .filter((name) => name.startsWith('forture-yt-'))
      .map((name) =>
        fs.rm(path.join(os.tmpdir(), name), { recursive: true, force: true }).catch((): void => undefined),
      ),
  );
}

/**
 * Downloads with the user's own yt-dlp (not bundled) and imports the result.
 * shortcut: no progress or cancel, add them if long videos are common.
 */
export async function importFromYouTube(input: string): Promise<RecordingResult | null> {
  const url = parseYouTubeUrl(input);
  if (downloading) {
    throw new Error('A download is already running');
  }
  downloading = true;
  const quit = new AbortController();
  const abort = () => quit.abort();
  app.once('will-quit', abort);
  let dir = '';
  try {
    const ffmpeg = await getFFmpegPath();
    await removeStaleDownloads();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forture-yt-'));
    await promisify(execFile)(
      'yt-dlp',
      [
        '--ignore-config',
        '--no-playlist',
        '--no-progress',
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
        signal: quit.signal,
      },
    );
    const [name] = await fs.readdir(dir);
    if (!name) {
      throw new Error('yt-dlp did not produce a video');
    }
    return await importVideoFromPath(path.join(dir, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('yt-dlp is not installed. Run: winget install yt-dlp.yt-dlp, then restart.');
    }
    throw error;
  } finally {
    downloading = false;
    app.removeListener('will-quit', abort);
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
}
