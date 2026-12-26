import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { app, utilityProcess } from 'electron';
import log from '../../lib/logger';
import { probeExportSource } from '../export/service';
import { getFFmpegPath } from '../ffmpeg/index';
import { runFFmpeg } from '../ffmpeg/runner';
import { buildH264EncodeArgs } from '../recording/capture-args';
import { ENHANCE_CANCELLED } from '../../../src/types/index';
import type { PrivateTextTrack } from '../../../src/types/index';
import { findPrivateBoxes, trackPrivateBoxes } from './private-text';
import { openWindowsOcr } from './windows-ocr';

const execFileAsync = promisify(execFile);

type Report = (progress: number) => void;

let current: AbortController | null = null;

export function cancelEnhance(): void {
  current?.abort();
}

/** One job at a time: each of them keeps the processor busy. */
async function runJob<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (current) {
    throw new Error('Something else is still being processed. Try again when it is done.');
  }
  const job = new AbortController();
  current = job;
  try {
    return await work(job.signal);
  } catch (error) {
    if (job.signal.aborted) {
      throw new Error(ENHANCE_CANCELLED);
    }
    log.error('[enhance] failed', { error });
    throw error;
  } finally {
    current = null;
  }
}

async function ffmpeg(args: string[], signal: AbortSignal, onProgress?: Report): Promise<void> {
  signal.throwIfAborted();
  const job = runFFmpeg(args, '', (p) => p.percent && onProgress?.(Math.min(1, p.percent)));
  signal.addEventListener('abort', job.cancel, { once: true });
  try {
    await job.promise;
  } finally {
    signal.removeEventListener('abort', job.cancel);
  }
}

const tempFile = (name: string) => path.join(app.getPath('temp'), `forture-${name}`);

const discard = (file: string) =>
  fs.rm(file, { recursive: true, force: true, maxRetries: 5 }).catch((): void => undefined);

const DENOISE = 'aresample=48000:async=1:first_pts=0,highpass=f=80,afftdn=nr=24:nf=-32:tn=1';
const VOICE_LUFS = -16;

/** The steady boost that brings a voice measured at `loudness` LUFS to a normal level. */
export function voiceGainDb(ffmpegOutput: string): number {
  const loudness = Number(ffmpegOutput.match(/"input_i"\s*:\s*"([-\d.]+)"/)?.[1]);
  // "-inf" for silence: nothing to boost.
  return Number.isFinite(loudness) ? Math.max(-12, Math.min(30, VOICE_LUFS - loudness)) : 0;
}

/**
 * Takes noise and rumble out of a voice and evens out its level. The voice is measured first and
 * boosted by one fixed amount: adjusting on the go turns up the noise between sentences.
 * No original is an .ogg, so the library keeps both copies side by side.
 */
export function cleanVoice(inputPath: string, onProgress: Report): Promise<string> {
  return runJob(async (signal) => {
    const outPath = tempFile(`voice-${randomUUID()}.ogg`);
    try {
      const { stderr } = await execFileAsync(
        await getFFmpegPath(),
        // prettier-ignore
        ['-hide_banner', '-nostats', '-i', inputPath, '-vn',
         '-af', `${DENOISE},loudnorm=print_format=json`, '-f', 'null', '-'],
        { signal, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      );
      onProgress(0.5);
      const gate = 'agate=threshold=0.02:ratio=3:range=0.1:attack=8:release=250:detection=rms';
      await ffmpeg(
        // prettier-ignore
        ['-y', '-i', inputPath, '-vn',
         '-af', `${DENOISE},volume=${voiceGainDb(stderr).toFixed(1)}dB,${gate},alimiter=limit=0.84:level=0`,
         '-c:a', 'libopus', '-b:a', '128k', outPath],
        signal,
        (p) => onProgress(0.5 + p / 2),
      );
      return outPath;
    } catch (error) {
      await discard(outPath);
      throw error;
    }
  });
}

/** Images read at once, so a long recording never fills the disk with them. */
const OCR_BATCH = 30;
const OCR_MAX_IMAGES = 900;

/** Where private details (emails, card numbers, keys, …) show up in a video. Windows only. */
export function findPrivateText(
  videoPath: string,
  onProgress: Report,
): Promise<PrivateTextTrack[]> {
  return runJob(async (signal) => {
    if (process.platform !== 'win32') {
      throw new Error('Finding private details works on Windows only for now.');
    }
    const { duration } = await probeExportSource(videoPath);
    if (!duration) {
      throw new Error('Could not read the length of the recording.');
    }
    // shortcut: one image a second, text shown for less can be missed; sample denser if it matters
    const step = Math.max(1, duration / OCR_MAX_IMAGES);
    const dir = await fs.mkdtemp(tempFile('private-'));
    const ocr = openWindowsOcr();
    signal.addEventListener('abort', ocr.close, { once: true });
    const samples: Parameters<typeof trackPrivateBoxes>[0] = [];
    try {
      for (let start = 0; start < duration; start += OCR_BATCH * step) {
        await ffmpeg(
          // prettier-ignore
          ['-y', '-ss', String(start), '-t', String(OCR_BATCH * step), '-i', videoPath, '-an',
           '-vf', `fps=1/${step}`, '-q:v', '3', path.join(dir, '%04d.jpg')],
          signal,
        );
        const images = (await fs.readdir(dir)).sort();
        for (const [i, name] of images.entries()) {
          const file = path.join(dir, name);
          const { width, height, lines } = await ocr.read(file);
          const time = start + i * step;
          samples.push({ time, boxes: findPrivateBoxes(lines, width, height) });
          await fs.rm(file, { force: true });
          onProgress(Math.min(1, time / duration));
        }
      }
      return trackPrivateBoxes(samples, step);
    } finally {
      ocr.close();
      await discard(dir);
    }
  });
}

/**
 * Blurs what is behind the person in a camera video. Runs on this computer; the first use
 * downloads a 0.5 MB model. No original is an .m4v, so the library keeps both copies.
 */
export function blurCamera(cameraPath: string, onProgress: Report): Promise<string> {
  return runJob(async (signal) => {
    const { duration, width, height } = await probeExportSource(cameraPath);
    if (!duration || !width || !height) {
      throw new Error('Could not read the camera video.');
    }
    const outPath = tempFile(`camera-${randomUUID()}.m4v`);
    const ffmpegPath = await getFFmpegPath();
    signal.throwIfAborted();
    const worker = utilityProcess.fork(path.join(__dirname, 'transcribe-worker.js'), [], {
      stdio: 'inherit',
      env: { ...process.env, OMP_NUM_THREADS: '1' },
    });
    const stop = () => worker.kill();
    signal.addEventListener('abort', stop, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        worker.on('message', (data: { type: string; frames?: number; message?: string }) => {
          if (data.type === 'blur-progress') {
            onProgress(Math.min(1, (data.frames ?? 0) / (duration * 30)));
          } else if (data.type === 'blurred') {
            resolve();
          } else if (data.type === 'error') {
            reject(new Error(data.message ?? 'The background could not be blurred'));
          }
        });
        worker.on('exit', () => reject(new Error('Blurring the background stopped early')));
        worker.postMessage({
          cameraPath,
          outPath,
          width: width - (width % 2),
          height: height - (height % 2),
          encodeArgs: buildH264EncodeArgs('8000k'),
          modelCacheDir: path.join(app.getPath('userData'), 'whisper-models'),
          ffmpegPath,
        });
      });
      return outPath;
    } catch (error) {
      await discard(outPath);
      throw error;
    } finally {
      signal.removeEventListener('abort', stop);
      worker.kill();
    }
  });
}
