import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { WaveFile } from 'wavefile';
import type { CaptionSegment, CaptionWord } from '../../../src/types/index';
import { readPeople, subjectCenter, type PersonBox } from './subject';

const execFileAsync = promisify(execFile);

interface SubjectInput {
  videoPath: string;
  times: number[];
  width: number;
  height: number;
  modelCacheDir: string;
  ffmpegPath: string;
}

interface WorkerInput {
  videoPath: string;
  modelId: string;
  language: string;
  modelCacheDir: string;
  ffmpegPath: string;
}

type ProgressInfo = {
  status: string;
  file?: string;
  loaded?: number;
  total?: number;
};

async function extractAudioToWav(
  ffmpegPath: string,
  videoPath: string,
  outputPath: string,
): Promise<void> {
  await execFileAsync(ffmpegPath, [
    '-y',
    '-i',
    videoPath,
    '-vn',
    '-acodec',
    'pcm_s16le',
    '-ar',
    '16000',
    '-ac',
    '1',
    outputPath,
  ]);
}

function wavToFloat32(buffer: Buffer): Float32Array {
  const wav = new WaveFile(buffer);
  wav.toBitDepth('32f');
  const samples = wav.getSamples(false, Float32Array) as Float32Array | Float32Array[];
  if (Array.isArray(samples)) {
    if (samples.length > 1) {
      const SCALING_FACTOR = Math.sqrt(2);
      const mono = new Float32Array(samples[0].length);
      for (let i = 0; i < mono.length; i++) {
        mono[i] = (SCALING_FACTOR * (samples[0][i] + samples[1][i])) / 2;
      }
      return mono;
    }
    return samples[0];
  }
  return samples;
}

function groupWordsIntoSegments(
  words: Array<{ text: string; timestamp: [number, number | null] }>,
): CaptionSegment[] {
  const segments: CaptionSegment[] = [];
  let currentWords: CaptionWord[] = [];
  let segmentStart = 0;

  for (let i = 0; i < words.length; i++) {
    const chunk = words[i];
    const wordText = chunk.text.trim();
    if (!wordText) {
      continue;
    }

    const start = chunk.timestamp[0];
    const end = chunk.timestamp[1] ?? start + 0.5;

    if (currentWords.length === 0) {
      segmentStart = start;
    }

    currentWords.push({ word: wordText, start, end });

    const nextChunk = words[i + 1];
    const gapToNext = nextChunk ? nextChunk.timestamp[0] - end : 0;
    const segmentDuration = end - segmentStart;
    const isEndOfSentence = /[.!?]$/.test(wordText);
    const tooLong = segmentDuration > 7 || currentWords.length >= 12;
    const isLast = i === words.length - 1;

    if (isEndOfSentence || gapToNext > 1.0 || tooLong || isLast) {
      segments.push({
        id: `seg-${Date.now()}-${segments.length}`,
        start: segmentStart,
        end,
        text: currentWords.map((w) => w.word).join(' '),
        words: [...currentWords],
      });
      currentWords = [];
    }
  }

  return segments;
}

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/** FFmpeg scales the frames, because image loading in transformers needs sharp (stubbed here). */
async function findSubject(input: SubjectInput): Promise<number | null> {
  const w = 512;
  const h = Math.max(16, Math.round((w * input.height) / input.width / 16) * 16);
  const { AutoModelForObjectDetection, Tensor, env } = await import('@huggingface/transformers');
  env.cacheDir = input.modelCacheDir;
  const model = await AutoModelForObjectDetection.from_pretrained('Xenova/yolos-tiny', {
    dtype: 'q8',
  });

  const frames: PersonBox[][] = [];
  for (const time of input.times) {
    const { stdout: rgb } = await execFileAsync(
      input.ffmpegPath,
      // prettier-ignore
      ['-v', 'error', '-ss', String(time), '-i', input.videoPath, '-frames:v', '1',
       '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 },
    );
    if (rgb.length !== w * h * 3) {
      continue;
    }
    const pixels = new Float32Array(rgb.length);
    for (let i = 0; i < w * h; i++) {
      for (let c = 0; c < 3; c++) {
        pixels[c * w * h + i] = (rgb[i * 3 + c]! / 255 - MEAN[c]!) / STD[c]!;
      }
    }
    const output = (await model({
      pixel_values: new Tensor('float32', pixels, [1, 3, h, w]),
    })) as Record<'logits' | 'pred_boxes', { data: Float32Array; dims: number[] }>;
    frames.push(readPeople(output.logits.data, output.pred_boxes.data, output.logits.dims.at(-1)!));
  }
  return subjectCenter(frames);
}

function send(msg: Record<string, unknown>): void {
  process.parentPort.postMessage(msg);
}

process.parentPort.on('message', async (event: Electron.MessageEvent) => {
  const input = event.data as WorkerInput | SubjectInput;
  if ('times' in input) {
    try {
      send({ type: 'subject', center: await findSubject(input) });
    } catch (err) {
      send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
    process.exit(0);
  }
  const { videoPath, modelId, language, modelCacheDir, ffmpegPath } = input;

  const tmpWav = path.join(os.tmpdir(), `sf-captions-${Date.now()}.wav`);

  try {
    await extractAudioToWav(ffmpegPath, videoPath, tmpWav);

    // Dynamic import so this is not hoisted to the top of the CJS output —
    // onnxruntime-node (inside transformers) is loaded only when a job arrives.
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = modelCacheDir;

    const fileProgress = new Map<string, { loaded: number; total: number }>();

    const transcriber = await pipeline('automatic-speech-recognition', modelId, {
      dtype: 'q8',
      progress_callback: (info: ProgressInfo) => {
        const { status, file, loaded, total } = info;
        if (status === 'initiate' && file) {
          fileProgress.set(file, { loaded: 0, total: 0 });
        } else if (status === 'progress' && file && loaded != null && total != null) {
          fileProgress.set(file, { loaded, total });
          let totalLoaded = 0;
          let totalSize = 0;
          for (const entry of fileProgress.values()) {
            totalLoaded += entry.loaded;
            totalSize += entry.total;
          }
          if (totalSize > 0) {
            send({ type: 'progress', stage: 'model-load', progress: totalLoaded / totalSize });
          }
        }
      },
    });

    const audioData = wavToFloat32(await fs.readFile(tmpWav));

    send({ type: 'progress', stage: 'transcribing', progress: 0 });

    const result = await (
      transcriber as (
        input: Float32Array,
        options: Record<string, unknown>,
      ) => Promise<{
        chunks?: Array<{ text: string; timestamp: [number, number | null] }>;
      }>
    )(audioData, {
      return_timestamps: 'word',
      language,
      chunk_length_s: 30,
      stride_length_s: 5,
      task: 'transcribe',
    });

    const segments = groupWordsIntoSegments(result.chunks ?? []);
    send({ type: 'result', segments });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    send({ type: 'error', message });
  } finally {
    void fs.unlink(tmpWav);
    process.exit(0);
  }
});
