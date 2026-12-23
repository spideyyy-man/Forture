import type { AudioTrackPart } from '../../types';

export function buildExtractAudioArgs(videoPath: string, outPath: string): string[] {
  return ['-y', '-i', videoPath, '-map', '0:a:0', '-vn', '-c:a', 'flac', outPath];
}

export function buildMergeAudioArgs(
  videoPath: string,
  audioPath: string,
  outPath: string,
  sourceHasAudio: boolean,
  targetDurationMs?: number | null,
): string[] {
  const targetDurationSeconds =
    typeof targetDurationMs === 'number' && targetDurationMs > 0
      ? (targetDurationMs / 1000).toFixed(3)
      : null;

  if (sourceHasAudio) {
    const filterGraph = targetDurationSeconds
      ? `[0:a]aresample=async=1:first_pts=0[a0];[1:a]aresample=async=1:first_pts=0[a1];[a0][a1]amix=inputs=2:duration=longest:dropout_transition=0,apad=whole_dur=${targetDurationSeconds},atrim=duration=${targetDurationSeconds}[aout]`
      : '[0:a]aresample=async=1:first_pts=0[a0];[1:a]aresample=async=1:first_pts=0[a1];[a0][a1]amix=inputs=2:duration=longest:dropout_transition=0[aout]';

    return [
      '-y',
      '-i',
      videoPath,
      '-i',
      audioPath,
      '-filter_complex',
      filterGraph,
      '-map',
      '0:v',
      '-map',
      '[aout]',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      ...(targetDurationSeconds ? ['-t', targetDurationSeconds] : ['-shortest']),
      outPath,
    ];
  }

  return [
    '-y',
    '-i',
    videoPath,
    '-i',
    audioPath,
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-af',
    targetDurationSeconds
      ? `apad=whole_dur=${targetDurationSeconds},atrim=duration=${targetDurationSeconds}`
      : 'apad',
    ...(targetDurationSeconds ? ['-t', targetDurationSeconds] : ['-shortest']),
    outPath,
  ];
}

/**
 * Joins one track (mic or system) across recording sessions, each part padded or
 * trimmed to its session's length. The output codec follows the extension.
 */
export function buildConcatAudioTrackArgs(parts: AudioTrackPart[], outPath: string): string[] {
  const inputs: string[] = [];
  const format = 'aformat=sample_rates=48000:channel_layouts=stereo';
  const chains = parts.map((part, index) => {
    const length = `atrim=duration=${Math.max(part.durationSeconds, 0.001).toFixed(3)}`;
    if (!part.path) {
      return `anullsrc=r=48000:cl=stereo,${length},${format}[a${index}]`;
    }
    const input = inputs.length / 2;
    inputs.push('-i', part.path);
    const delayMs = Math.round((part.delaySeconds ?? 0) * 1000);
    const delay = delayMs > 0 ? `,adelay=${delayMs}:all=1` : '';
    return `[${input}:a:0]aresample=48000:async=1:first_pts=0,${format}${delay},apad,${length}[a${index}]`;
  });
  const labels = parts.map((_, index) => `[a${index}]`).join('');
  return [
    '-y',
    ...inputs,
    '-filter_complex',
    `${chains.join(';')};${labels}concat=n=${parts.length}:v=0:a=1[out]`,
    '-map',
    '[out]',
    '-c:a',
    outPath.endsWith('.webm') ? 'libopus' : 'flac',
    outPath,
  ];
}
