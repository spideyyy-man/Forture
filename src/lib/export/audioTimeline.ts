import { createFramewrightFileUrl } from '../framewright-url';
import type { RecordingResult, ProjectCursorSettings } from '../../types/index';
import type { MediaSegment } from '../../types/timeline';
import type { CursorData } from '../effects/cursor';
import type { MusicClip } from '../timeline';
import {
  buildClickSoundHits,
  loadCursorClickSound,
  scheduleCursorClickSound,
} from '../effects/cursor/audio';
import { isMediaTrackEnabled } from '../helpers/segments';
import { getTimelineAudioSourceGain, resolveTimelineAudioSources } from '../recording/audioSource';
import {
  createAudioTimelineClips,
  getAudioTimelineClipPlayback,
  getAudioTimelineClipVolumeGain,
  getAudioTimelineClipProcessingSettings,
} from '../audioTimelineClips';

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Export rendering cancelled');
  }
}

/**
 * WSOLA (Waveform Similarity Overlap-Add) time-scale modification.
 * Produces exactly `outputLength` samples at the given speed while preserving
 * pitch — matching HTMLMediaElement.playbackRate pitch-correction.
 *
 * Unlike plain OLA, WSOLA searches a small neighbourhood around the nominal
 * input position to find the best-phase-matching frame before adding it to
 * the output. This eliminates the "phasey/robotic" artefact that plain OLA
 * produces for voiced speech and music, because consecutive output frames
 * always overlap in a region of high waveform similarity.
 */
function timeStretchChannel(
  input: Float32Array,
  speed: number,
  outputLength: number,
): Float32Array {
  const WINDOW = 1024;
  const HOP_OUT = WINDOW >> 1; // 512 — 50 % overlap
  const HOP_IN = Math.max(1, Math.round(HOP_OUT * speed));
  // Search radius: up to half of HOP_IN, capped at 256 (~5ms at 48 kHz) for performance.
  // 256 samples covers one period of ~188 Hz (male speech fundamental), giving the
  // correlation search a realistic chance of finding a phase-aligned frame.
  const SEARCH = Math.min(Math.round(HOP_IN >> 1), 256);

  const output = new Float32Array(outputLength);
  const weight = new Float32Array(outputLength);

  const hann = Float32Array.from(
    { length: WINDOW },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW),
  );

  let inOff = 0;
  let outOff = 0;
  let prevOff = -1; // actual input offset used for the previous frame

  while (outOff < outputLength) {
    // WSOLA: find the input position within [inOff-SEARCH, inOff+SEARCH] whose
    // head (first HOP_OUT samples) best correlates with the tail of the
    // previous frame (its last HOP_OUT samples). Skip the search for the very
    // first frame — there is no previous frame to correlate with.
    let bestOff = Math.max(0, inOff);
    if (prevOff >= 0 && SEARCH > 0) {
      let bestCorr = -Infinity;
      const lo = Math.max(0, inOff - SEARCH);
      const hi = inOff + SEARCH;
      for (let d = lo; d <= hi; d++) {
        let corr = 0;
        for (let k = 0; k < HOP_OUT; k++) {
          const p = prevOff + HOP_OUT + k < input.length ? input[prevOff + HOP_OUT + k] : 0;
          const n = d + k < input.length ? input[d + k] : 0;
          corr += p * n;
        }
        if (corr > bestCorr) {
          bestCorr = corr;
          bestOff = d;
        }
      }
    }

    for (let i = 0; i < WINDOW; i++) {
      const o = outOff + i;
      if (o >= outputLength) {
        break;
      }
      const w = hann[i];
      const s = bestOff + i < input.length ? input[bestOff + i] : 0;
      output[o] += s * w;
      weight[o] += w;
    }

    prevOff = bestOff;
    inOff += HOP_IN; // advance nominal position by the speed-scaled hop
    outOff += HOP_OUT;
  }

  for (let i = 0; i < outputLength; i++) {
    if (weight[i] > 1e-8) {
      output[i] /= weight[i];
    }
  }
  return output;
}

function encodeWav(audioBuffer: AudioBuffer, signal?: AbortSignal): ArrayBuffer {
  const channelCount = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const length = audioBuffer.length;
  const bytesPerSample = 2;
  const blockAlign = channelCount * bytesPerSample;
  const buffer = new ArrayBuffer(44 + length * blockAlign);
  const view = new DataView(buffer);

  const writeString = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + length * blockAlign, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, length * blockAlign, true);

  let offset = 44;
  const channelData = Array.from({ length: channelCount }, (_, index) =>
    audioBuffer.getChannelData(index),
  );

  for (let sampleIndex = 0; sampleIndex < length; sampleIndex += 1) {
    if (sampleIndex % sampleRate === 0) {
      assertNotAborted(signal);
    }

    for (let channelIndex = 0; channelIndex < channelCount; channelIndex += 1) {
      const sample = Math.max(-1, Math.min(1, channelData[channelIndex][sampleIndex] ?? 0));
      const intSample = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(offset, intSample, true);
      offset += 2;
    }
  }

  return buffer;
}

export interface RenderTimelineAudioOptions {
  recording: RecordingResult;
  orderedSegments: MediaSegment[];
  duration: number;
  includeAudio: boolean;
  cursor: Pick<ProjectCursorSettings, 'clickSound' | 'clickSoundVolume'>;
  clickEvents: CursorData['clickEvents'];
  /** Mouse-down/up events; mouse-ups add a release sound to each click. */
  pressEvents?: CursorData['pressEvents'];
  musicClips?: MusicClip[];
  audioTrackVisibility?: Partial<Record<'system' | 'microphone' | 'legacy', boolean>>;
  signal?: AbortSignal;
}

export async function renderTimelineAudio(
  options: RenderTimelineAudioOptions,
): Promise<ArrayBuffer | undefined> {
  const {
    recording,
    orderedSegments,
    duration,
    includeAudio,
    cursor,
    clickEvents,
    pressEvents,
    musicClips,
    audioTrackVisibility,
    signal,
  } = options;

  if (!includeAudio) {
    return undefined;
  }

  assertNotAborted(signal);

  const activeAudioSegments = orderedSegments.filter((segment) =>
    isMediaTrackEnabled(segment, 'audio'),
  );
  const hasCursorClickAudio =
    cursor.clickSound !== 'none' && cursor.clickSoundVolume > 0 && clickEvents.length > 0;
  const hasBackgroundMusic = Boolean(musicClips?.some((c) => c.filePath));
  const allAudioSources = resolveTimelineAudioSources(recording);
  const getSourceClips = (source: (typeof allAudioSources)[number]) => {
    if (source.id === 'legacy') {
      return createAudioTimelineClips(activeAudioSegments, 'systemAudio');
    }
    const key = source.id === 'system' ? 'systemAudio' : 'microphone';
    return (
      recording.audioTimelineClips?.[key] ??
      createAudioTimelineClips(
        activeAudioSegments,
        key,
        key === 'microphone' ? (recording.microphoneStartOffsetSeconds ?? 0) : 0,
      )
    );
  };
  const audioSources = allAudioSources.filter(
    (source) => audioTrackVisibility?.[source.id] !== false && getSourceClips(source).length > 0,
  );
  const hasTimelineAudio = audioSources.length > 0;

  if (
    (!hasTimelineAudio || audioSources.length === 0) &&
    !hasCursorClickAudio &&
    !hasBackgroundMusic
  ) {
    return undefined;
  }

  const decodedSources: Array<{ buffer: AudioBuffer; source: (typeof audioSources)[number] }> = [];
  if (hasTimelineAudio) {
    for (const audioSource of audioSources) {
      assertNotAborted(signal);
      try {
        const response = await fetch(createFramewrightFileUrl(audioSource.path), { signal });
        if (!response.ok) {
          continue;
        }

        assertNotAborted(signal);
        const sourceBuffer = await response.arrayBuffer();
        const decodeContext = new AudioContext();
        try {
          assertNotAborted(signal);
          const decoded = await decodeContext.decodeAudioData(sourceBuffer.slice(0));
          assertNotAborted(signal);
          if (decoded) {
            decodedSources.push({
              buffer: decoded,
              source: audioSource,
            });
          }
        } finally {
          await decodeContext.close().catch(() => undefined);
        }
      } catch {
        assertNotAborted(signal);
        // Ignore undecodable inputs and keep looking for another viable audio source.
      }
    }
  }

  if (decodedSources.length === 0 && !hasCursorClickAudio && !hasBackgroundMusic) {
    return undefined;
  }

  const outputChannels = decodedSources.length
    ? Math.max(1, ...decodedSources.map((decoded) => Math.min(decoded.buffer.numberOfChannels, 2)))
    : 2;
  const sampleRate = decodedSources[0]?.buffer.sampleRate ?? 48_000;
  const frameCount = Math.max(1, Math.ceil(duration * sampleRate));
  const offline = new OfflineAudioContext(outputChannels, frameCount, sampleRate);

  const audibleSourceCount =
    decodedSources.filter(({ source }) => {
      const volume =
        source.id === 'system'
          ? (recording.systemAudioVolume ?? 100)
          : source.id === 'microphone'
            ? (recording.microphoneVolume ?? 100)
            : 100;
      return volume > 0;
    }).length || 1;

  for (let sourceIndex = 0; sourceIndex < decodedSources.length; sourceIndex++) {
    const { buffer: decoded, source } = decodedSources[sourceIndex];
    const sourceGain = offline.createGain();
    sourceGain.gain.value = getTimelineAudioSourceGain(source.id, recording, audibleSourceCount);
    sourceGain.connect(offline.destination);

    const clips = getSourceClips(source);
    for (const clip of clips) {
      const playback = getAudioTimelineClipPlayback(clip, clip.timelineStart);
      const timelineDuration = Math.max(0, clip.timelineEnd - clip.timelineStart);
      const sourceDuration = Math.max(0, clip.sourceEnd - clip.sourceStart);
      const sourceStart = Math.max(0, playback?.sourceTime ?? clip.sourceStart);
      if (
        !playback ||
        timelineDuration <= 0 ||
        sourceDuration <= 0 ||
        sourceStart >= decoded.duration
      ) {
        continue;
      }
      const speed = playback.playbackRate;
      const playableSourceDuration = Math.min(sourceDuration, decoded.duration - sourceStart);
      const playableTimelineDuration = Math.min(timelineDuration, playableSourceDuration / speed);
      if (playableTimelineDuration <= 0 || playableSourceDuration <= 0) {
        continue;
      }
      const processing = getAudioTimelineClipProcessingSettings(clip);
      const lowShelf = offline.createBiquadFilter();
      lowShelf.type = 'lowshelf';
      lowShelf.frequency.value = 250;
      lowShelf.gain.value = processing.eq.bass;
      const mid = offline.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1000;
      mid.Q.value = 0.8;
      mid.gain.value = processing.eq.mid;
      const highShelf = offline.createBiquadFilter();
      highShelf.type = 'highshelf';
      highShelf.frequency.value = 4000;
      highShelf.gain.value = processing.eq.treble;
      const compressor = offline.createDynamicsCompressor();
      compressor.threshold.value = processing.compressor.threshold;
      compressor.ratio.value = processing.compressor.ratio;
      compressor.attack.value = processing.compressor.attack;
      compressor.release.value = processing.compressor.release;
      const clipGain = offline.createGain();
      lowShelf.connect(mid);
      mid.connect(highShelf);
      highShelf.connect(compressor);
      compressor.connect(clipGain);
      const fadeIn = Math.min(Math.max(0, clip.fadeInDuration ?? 0), playableTimelineDuration / 2);
      const fadeOut = Math.min(
        Math.max(0, clip.fadeOutDuration ?? 0),
        playableTimelineDuration / 2,
      );
      const clipStart = Math.max(0, clip.timelineStart);
      const clipEnd = clipStart + playableTimelineDuration;
      const clipVolume = getAudioTimelineClipVolumeGain(clip);
      clipGain.gain.setValueAtTime(fadeIn > 0 ? 0 : clipVolume, clipStart);
      if (fadeIn > 0) {
        clipGain.gain.linearRampToValueAtTime(clipVolume, clipStart + fadeIn);
      }
      if (fadeOut > 0) {
        clipGain.gain.setValueAtTime(clipVolume, Math.max(clipStart, clipEnd - fadeOut));
        clipGain.gain.linearRampToValueAtTime(0, clipEnd);
      }
      clipGain.connect(sourceGain);
      if (Math.abs(speed - 1) < 0.001) {
        const sourceNode = offline.createBufferSource();
        sourceNode.buffer = decoded;
        sourceNode.connect(lowShelf);
        sourceNode.start(clipStart, sourceStart, playableSourceDuration);
      } else {
        const srcStart = Math.round(sourceStart * decoded.sampleRate);
        const srcLen = Math.min(
          Math.round(playableSourceDuration * decoded.sampleRate),
          decoded.length - srcStart,
        );
        if (srcLen <= 0) {
          continue;
        }
        const outLen = Math.max(1, Math.round(playableTimelineDuration * sampleRate));
        const numCh = Math.min(decoded.numberOfChannels, outputChannels);
        const stretchedBuf = offline.createBuffer(numCh, outLen, sampleRate);
        for (let ch = 0; ch < numCh; ch++) {
          const slice = decoded.getChannelData(ch).subarray(srcStart, srcStart + srcLen);
          stretchedBuf.getChannelData(ch).set(timeStretchChannel(slice, speed, outLen));
        }
        const sourceNode = offline.createBufferSource();
        sourceNode.buffer = stretchedBuf;
        sourceNode.connect(lowShelf);
        sourceNode.start(clipStart);
      }
    }
  }

  if (hasCursorClickAudio) {
    // Recorded click sounds must be decoded before they can be scheduled.
    await loadCursorClickSound(offline, cursor.clickSound);
    assertNotAborted(signal);
    for (const hit of buildClickSoundHits(clickEvents, pressEvents)) {
      if (hit.t < 0 || hit.t > duration) {
        continue;
      }

      scheduleCursorClickSound(
        offline,
        cursor.clickSound,
        cursor.clickSoundVolume,
        Math.max(0, hit.t),
        offline.destination,
        { release: hit.release, index: hit.index },
      );
    }
  }

  if (musicClips?.length) {
    for (const musicClip of musicClips) {
      if (!musicClip.filePath) {
        continue;
      }
      try {
        const musicUrl = createFramewrightFileUrl(musicClip.filePath);
        const musicResponse = await fetch(musicUrl, { signal });
        if (!musicResponse.ok) {
          continue;
        }
        assertNotAborted(signal);
        const musicBuffer = await musicResponse.arrayBuffer();
        const decodeContext = new AudioContext();
        let decodedMusic: AudioBuffer | null = null;
        try {
          assertNotAborted(signal);
          decodedMusic = await decodeContext.decodeAudioData(musicBuffer.slice(0));
        } finally {
          await decodeContext.close().catch(() => undefined);
        }
        if (!decodedMusic) {
          continue;
        }
        assertNotAborted(signal);
        const musicGain = offline.createGain();
        const baseVolume = Math.max(0, Math.min(1, musicClip.volume));
        musicGain.connect(offline.destination);

        const clipStart = musicClip.timelineStart;
        const clipEnd = musicClip.fitToVideo ? duration : Math.min(duration, musicClip.timelineEnd);
        const clipDuration = Math.max(0, clipEnd - clipStart);
        const fadeIn = Math.min(Math.max(0, musicClip.fadeInDuration ?? 0), clipDuration / 2);
        const fadeOut = Math.min(Math.max(0, musicClip.fadeOutDuration ?? 0), clipDuration / 2);
        musicGain.gain.setValueAtTime(fadeIn > 0 ? 0 : baseVolume, clipStart);
        if (fadeIn > 0) {
          musicGain.gain.linearRampToValueAtTime(baseVolume, clipStart + fadeIn);
        }
        if (fadeOut > 0) {
          musicGain.gain.setValueAtTime(baseVolume, Math.max(clipStart, clipEnd - fadeOut));
          musicGain.gain.linearRampToValueAtTime(0, clipEnd);
        }

        const audioOffset = Math.max(0, musicClip.startTime);
        const audioDuration = decodedMusic.duration - audioOffset;

        // Always loop: schedule repeated segments if the clip is longer than the audio
        let timelinePos = clipStart;
        while (timelinePos < clipEnd && audioDuration > 0) {
          const source = offline.createBufferSource();
          source.buffer = decodedMusic;
          const segLen = Math.min(audioDuration, clipEnd - timelinePos);
          source.connect(musicGain);
          source.start(timelinePos, audioOffset, segLen);
          timelinePos += segLen;
        }
      } catch {
        assertNotAborted(signal);
      }
    }
  }

  assertNotAborted(signal);
  const rendered = await offline.startRendering();
  assertNotAborted(signal);
  return encodeWav(rendered, signal);
}
