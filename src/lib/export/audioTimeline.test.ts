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
    const gain = { value: 1 };
    return { gain, connect: () => undefined };
  }
  createBufferSource() {
    const source: {
      buffer: FakeBuffer | null;
      gain: number;
      connect: (node: { gain?: { value: number } }) => void;
      start: (when: number, offset?: number, duration?: number) => void;
    } = {
      buffer: null,
      gain: 1,
      connect: (node) => {
        source.gain = node.gain?.value ?? 1;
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
    const output = makeBuffer(0, this.sampleRate, this.length / this.sampleRate),
      channel = output.getChannelData(0);
    for (const item of scheduled) {
      const start = Math.max(0, Math.round(item.when * this.sampleRate)),
        sourceStart = Math.round(item.offset * item.buffer.sampleRate);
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
});
describe('renderTimelineAudio independent clip scheduling', () => {
  it('renders sources at timeline positions and leaves gaps silent', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('OfflineAudioContext', FakeOfflineAudioContext);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => ({
        ok: true,
        arrayBuffer: async () => new Uint8Array([url.includes('system') ? 1 : 2]).buffer,
      })),
    );
    const recording = {
      systemAudioPath: 'system.flac',
      microphonePath: 'microphone.webm',
      systemAudioVolume: 100,
      microphoneVolume: 100,
      audioTimelineClips: {
        systemAudio: [
          { id: 'system-clip', timelineStart: 1, timelineEnd: 2, sourceStart: 0.5, sourceEnd: 1.5 },
        ],
        microphone: [
          { id: 'mic-clip', timelineStart: 2.5, timelineEnd: 3.5, sourceStart: 1, sourceEnd: 2 },
        ],
      },
    } as unknown as RecordingResult;
    const wav = await renderTimelineAudio({
      recording,
      orderedSegments: [],
      duration: 4,
      includeAudio: true,
      cursor: { clickSound: 'none', clickSoundVolume: 0 },
      clickEvents: [],
    });
    expect(wav).toBeInstanceOf(ArrayBuffer);
    const view = new DataView(wav!);
    const sampleAt = (time: number) =>
      view.getInt16(44 + Math.round(time * 1000) * 2, true) / 32767;
    expect(sampleAt(0.5)).toBeCloseTo(0, 2);
    expect(sampleAt(1.25)).toBeCloseTo(0.25, 2);
    expect(sampleAt(2.25)).toBeCloseTo(0, 2);
    expect(sampleAt(2.75)).toBeCloseTo(0.125, 2);
    expect(sampleAt(3.75)).toBeCloseTo(0, 2);
  });
  it('does not decode or normalize a source hidden from export', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('OfflineAudioContext', FakeOfflineAudioContext);
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      arrayBuffer: async () => new Uint8Array([url.includes('system') ? 1 : 2]).buffer,
    }));
    vi.stubGlobal('fetch', fetchMock);
    const recording = {
      systemAudioPath: 'system.flac',
      microphonePath: 'microphone.webm',
      systemAudioVolume: 100,
      microphoneVolume: 100,
      audioTimelineClips: {
        systemAudio: [
          { id: 'system-clip', timelineStart: 1, timelineEnd: 2, sourceStart: 0, sourceEnd: 1 },
        ],
        microphone: [
          { id: 'mic-clip', timelineStart: 1, timelineEnd: 2, sourceStart: 0, sourceEnd: 1 },
        ],
      },
    } as unknown as RecordingResult;
    const wav = await renderTimelineAudio({
      recording,
      orderedSegments: [],
      duration: 3,
      includeAudio: true,
      cursor: { clickSound: 'none', clickSoundVolume: 0 },
      clickEvents: [],
      audioTrackVisibility: { microphone: false },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const view = new DataView(wav!);
    expect(view.getInt16(44 + 1500 * 2, true) / 32767).toBeCloseTo(0.5, 2);
  });
});
