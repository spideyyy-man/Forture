import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderTimelineAudio } from './audioTimeline';
import type { RecordingResult } from '../../types/index';

type FakeBuffer = {
  numberOfChannels: number;
  length: number;
  sampleRate: number;
  duration: number;
  getChannelData: (channel: number) => Float32Array;
};

function makeBuffer(amplitude: number, sampleRate = 1000, duration = 4): FakeBuffer {
  const data = new Float32Array(Math.ceil(sampleRate * duration)).fill(amplitude);
  return {
    numberOfChannels: 1,
    length: data.length,
    sampleRate,
    duration,
    getChannelData: () => data,
  };
}

const gainAutomation: Array<{ type: 'set' | 'ramp'; value: number; time: number }> = [];

const scheduled: Array<{
  buffer: FakeBuffer;
  when: number;
  offset: number;
  duration: number;
  gain: number;
}> = [];

class FakeAudioContext {
  async decodeAudioData(data: ArrayBuffer): Promise<FakeBuffer> {
    return makeBuffer((new Uint8Array(data)[0] ?? 1) === 1 ? 0.5 : 0.25);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

class FakeOfflineAudioContext {
  readonly destination = {};

  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {}

  createGain() {
    const gain = {
      value: 1,
      setValueAtTime: (value: number, time: number) => {
        gainAutomation.push({ type: 'set', value, time });
      },
      linearRampToValueAtTime: (value: number, time: number) => {
        gainAutomation.push({ type: 'ramp', value, time });
      },
    };
    return {
      gain,
      next: null as { gain?: { value: number }; next?: unknown } | null,
      connect(next: { gain?: { value: number }; next?: unknown }) {
        this.next = next;
      },
    };
  }

  createBiquadFilter() {
    return {
      type: 'lowpass',
      frequency: { value: 350 },
      gain: { value: 0 },
      Q: { value: 1 },
      next: null as unknown,
      connect(next: unknown) {
        this.next = next;
      },
    };
  }

  createDynamicsCompressor() {
    return {
      threshold: { value: -24 },
      ratio: { value: 1 },
      attack: { value: 0.003 },
      release: { value: 0.25 },
      next: null as unknown,
      connect(next: unknown) {
        this.next = next;
      },
    };
  }

  createBuffer(_channels: number, length: number, sampleRate: number): FakeBuffer {
    const data = new Float32Array(length);
    return {
      numberOfChannels: 1,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: () => data,
    };
  }

  createBufferSource() {
    const source: {
      buffer: FakeBuffer | null;
      gain: number;
      connect: (node: { gain?: { value: number }; next?: unknown }) => void;
      start: (when: number, offset?: number, duration?: number) => void;
    } = {
      buffer: null,
      gain: 1,
      connect: (node) => {
        let current: { gain?: { value: number }; next?: unknown } | undefined = node;
        while (current) {
          if (current.gain && typeof current.gain.value === 'number') {
            source.gain = current.gain.value;
          }
          current = current.next as typeof current;
        }
      },
      start: (when, offset = 0, duration = Number.POSITIVE_INFINITY) => {
        if (source.buffer) {
          scheduled.push({ buffer: source.buffer, when, offset, duration, gain: source.gain });
        }
      },
    };
    return source;
  }

  async startRendering(): Promise<FakeBuffer> {
    const output = makeBuffer(0, this.sampleRate, this.length / this.sampleRate);
    const channel = output.getChannelData(0);

    for (const item of scheduled) {
      const start = Math.max(0, Math.round(item.when * this.sampleRate));
      const sourceStart = Math.round(item.offset * item.buffer.sampleRate);
      const count = Math.min(
        Math.round(item.duration * this.sampleRate),
        channel.length - start,
        item.buffer.length - sourceStart,
      );

      for (let i = 0; i < count; i++) {
        channel[start + i] += item.buffer.getChannelData(0)[sourceStart + i] * item.gain;
      }
    }

    return output;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  scheduled.length = 0;
  gainAutomation.length = 0;
});

function installAudioFakes() {
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('OfflineAudioContext', FakeOfflineAudioContext);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({
      ok: true,
      arrayBuffer: async () => new Uint8Array([url.includes('system') ? 1 : 2]).buffer,
    })),
  );
}

function makeRecording(clips: {
  systemAudio?: Array<{
    id: string;
    timelineStart: number;
    timelineEnd: number;
    sourceStart: number;
    sourceEnd: number;
    fadeInDuration?: number;
    fadeOutDuration?: number;
  }>;
  microphone?: Array<{
    id: string;
    timelineStart: number;
    timelineEnd: number;
    sourceStart: number;
    sourceEnd: number;
    fadeInDuration?: number;
    fadeOutDuration?: number;
  }>;
}): RecordingResult {
  return {
    systemAudioPath: 'system.flac',
    microphonePath: 'microphone.webm',
    systemAudioVolume: 100,
    microphoneVolume: 100,
    audioTimelineClips: {
      systemAudio: clips.systemAudio ?? [],
      microphone: clips.microphone ?? [],
    },
  } as unknown as RecordingResult;
}

async function render(
  recording: RecordingResult,
  duration: number,
  audioTrackVisibility?: {
    system?: boolean;
    microphone?: boolean;
  },
) {
  return renderTimelineAudio({
    recording,
    orderedSegments: [],
    duration,
    includeAudio: true,
    cursor: { clickSound: 'none', clickSoundVolume: 0 },
    clickEvents: [],
    audioTrackVisibility,
  });
}

function readWavSample(wav: ArrayBuffer, time: number, sampleRate = 1000): number {
  const view = new DataView(wav);
  return view.getInt16(44 + Math.round(time * sampleRate) * 2, true) / 32767;
}

describe('renderTimelineAudio independent clip scheduling', () => {
  it('renders sources at timeline positions and leaves gaps silent', async () => {
    installAudioFakes();
    const recording = makeRecording({
      systemAudio: [
        { id: 'system-clip', timelineStart: 1, timelineEnd: 2, sourceStart: 0.5, sourceEnd: 1.5 },
      ],
      microphone: [
        { id: 'mic-clip', timelineStart: 2.5, timelineEnd: 3.5, sourceStart: 1, sourceEnd: 2 },
      ],
    });

    const wav = await render(recording, 4);
    expect(wav).toBeInstanceOf(ArrayBuffer);
    if (!wav) {
      throw new Error('Expected rendered audio WAV');
    }

    expect(readWavSample(wav, 0.5)).toBeCloseTo(0, 2);
    expect(readWavSample(wav, 1.25)).toBeCloseTo(0.25, 2);
    expect(readWavSample(wav, 2.25)).toBeCloseTo(0, 2);
    expect(readWavSample(wav, 2.75)).toBeCloseTo(0.125, 2);
    expect(readWavSample(wav, 3.75)).toBeCloseTo(0, 2);
  });

  it('does not decode or normalize a source hidden from export', async () => {
    installAudioFakes();
    const fetchMock = vi.mocked(fetch);
    const recording = makeRecording({
      systemAudio: [
        { id: 'system-clip', timelineStart: 1, timelineEnd: 2, sourceStart: 0, sourceEnd: 1 },
      ],
      microphone: [
        { id: 'mic-clip', timelineStart: 1, timelineEnd: 2, sourceStart: 0, sourceEnd: 1 },
      ],
    });

    const wav = await render(recording, 3, { microphone: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    if (!wav) {
      throw new Error('Expected rendered audio WAV');
    }
    expect(readWavSample(wav, 1.5)).toBeCloseTo(0.5, 2);
  });

  it('keeps source identity when two independent tracks reference the same file', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('OfflineAudioContext', FakeOfflineAudioContext);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => new Uint8Array([1]).buffer,
    }));
    vi.stubGlobal('fetch', fetchMock);
    const recording = {
      systemAudioPath: 'shared-audio.wav',
      microphonePath: 'shared-audio.wav',
      systemAudioVolume: 100,
      microphoneVolume: 100,
      audioTimelineClips: {
        systemAudio: [
          { id: 'system-clip', timelineStart: 0.5, timelineEnd: 1, sourceStart: 0, sourceEnd: 0.5 },
        ],
        microphone: [
          {
            id: 'microphone-clip',
            timelineStart: 1.5,
            timelineEnd: 2,
            sourceStart: 0,
            sourceEnd: 0.5,
          },
        ],
      },
    } as unknown as RecordingResult;

    const wav = await render(recording, 3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    if (!wav) {
      throw new Error('Expected rendered audio WAV');
    }
    expect(readWavSample(wav, 0.75)).toBeCloseTo(0.25, 2);
    expect(readWavSample(wav, 1.75)).toBeCloseTo(0.25, 2);
    expect(readWavSample(wav, 2.25)).toBeCloseTo(0, 2);
  });

  it('time-stretches a faster clip to its timeline duration and keeps its start aligned', async () => {
    installAudioFakes();
    const recording = makeRecording({
      systemAudio: [
        { id: 'fast-clip', timelineStart: 1, timelineEnd: 2, sourceStart: 0.5, sourceEnd: 2.5 },
      ],
    });

    const wav = await render(recording, 3);
    expect(wav).toBeInstanceOf(ArrayBuffer);
    if (!wav) {
      throw new Error('Expected rendered audio WAV');
    }

    expect(readWavSample(wav, 0.5)).toBeCloseTo(0, 2);
    expect(readWavSample(wav, 1.25)).toBeCloseTo(0.5, 1);
    expect(readWavSample(wav, 1.75)).toBeCloseTo(0.5, 1);
    expect(readWavSample(wav, 2.25)).toBeCloseTo(0, 2);
  });
  it('schedules music fade-in and fade-out in the exported mix', async () => {
    installAudioFakes();
    const wav = await renderTimelineAudio({
      recording: {} as RecordingResult,
      orderedSegments: [],
      duration: 10,
      includeAudio: true,
      cursor: { clickSound: 'none', clickSoundVolume: 0 },
      clickEvents: [],
      musicClips: [
        {
          id: 'music-fade',
          name: 'Music',
          filePath: '/music.wav',
          startTime: 0,
          duration: 10,
          timelineStart: 2,
          timelineEnd: 8,
          fitToVideo: false,
          volume: 0.6,
          fadeInDuration: 0.5,
          fadeOutDuration: 1,
        },
      ],
    });

    expect(wav).toBeInstanceOf(ArrayBuffer);
    expect(gainAutomation).toEqual([
      { type: 'set', value: 0, time: 2 },
      { type: 'ramp', value: 0.6, time: 2.5 },
      { type: 'set', value: 0.6, time: 7 },
      { type: 'ramp', value: 0, time: 8 },
    ]);
  });

  it('schedules independent microphone and system-audio clip fades in export', async () => {
    installAudioFakes();
    const recording = makeRecording({
      systemAudio: [
        {
          id: 'system-faded',
          timelineStart: 1,
          timelineEnd: 3,
          sourceStart: 0,
          sourceEnd: 2,
          fadeInDuration: 0.5,
          fadeOutDuration: 1,
        },
      ],
      microphone: [
        {
          id: 'mic-faded',
          timelineStart: 4,
          timelineEnd: 6,
          sourceStart: 0,
          sourceEnd: 2,
          fadeInDuration: 1,
          fadeOutDuration: 0.5,
        },
      ],
    });

    const wav = await render(recording, 7);
    expect(wav).toBeInstanceOf(ArrayBuffer);
    expect(gainAutomation).toEqual([
      { type: 'set', value: 0, time: 1 },
      { type: 'ramp', value: 1, time: 1.5 },
      { type: 'set', value: 1, time: 2 },
      { type: 'ramp', value: 0, time: 3 },
      { type: 'set', value: 0, time: 4 },
      { type: 'ramp', value: 1, time: 5 },
      { type: 'set', value: 1, time: 5.5 },
      { type: 'ramp', value: 0, time: 6 },
    ]);
  });

});
