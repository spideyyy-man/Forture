import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock('../i18n', () => ({ default: { t: (key: string) => key } }));

import { toast } from 'sonner';
import { useStore } from '../store';
import type { RecordingResult } from '../types';
import type { MediaSegment } from '../types/timeline';
import {
  isVoiceCleaned,
  privateTextMasks,
  setCameraBlurred,
  setVoiceCleaned,
  useEnhanceJob,
} from './enhance';

const recording = (patch: Partial<RecordingResult> = {}): RecordingResult => ({
  filePath: '/screen.webm',
  mouseData: [],
  duration: 10,
  startTime: 0,
  recordingArea: { x: 0, y: 0, width: 1000, height: 500 },
  ...patch,
});
const current = () => useStore.getState().recordingResult!;

const bridge = {
  onEnhanceProgress: vi.fn(() => () => undefined),
  cleanVoice: vi.fn(async () => '/clean.ogg'),
  blurCamera: vi.fn(async () => '/blurred.m4v'),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('window', { forture: bridge });
});

describe('cleaning up the voice', () => {
  it('swaps the microphone for its cleaned copy, and back', async () => {
    useStore.getState().loadRecordingSession(recording({ microphonePath: '/mic.webm' }));
    await setVoiceCleaned(true);
    expect(bridge.cleanVoice).toHaveBeenCalledWith('/mic.webm');
    expect(current().microphonePath).toBe('/clean.ogg');
    expect(isVoiceCleaned(current())).toBe(true);

    await setVoiceCleaned(false);
    expect(current().microphonePath).toBe('/mic.webm');
    expect(isVoiceCleaned(current())).toBe(false);
  });

  it('goes back to the sound inside an imported video', async () => {
    useStore
      .getState()
      .loadRecordingSession(recording({ isImported: true, hasEmbeddedAudio: true }));
    await setVoiceCleaned(true);
    expect(bridge.cleanVoice).toHaveBeenCalledWith('/screen.webm');
    expect(current().audioPath).toBe('/clean.ogg');
    await setVoiceCleaned(false);
    expect(current().audioPath).toBeUndefined();
  });

  it('leaves another recording alone when it was opened meanwhile', async () => {
    useStore.getState().loadRecordingSession(recording({ microphonePath: '/mic.webm' }));
    bridge.cleanVoice.mockImplementationOnce(async () => {
      useStore
        .getState()
        .loadRecordingSession(recording({ filePath: '/other.webm', microphonePath: '/b.webm' }));
      return '/clean.ogg';
    });
    await setVoiceCleaned(true);
    expect(current().microphonePath).toBe('/b.webm');
    expect(toast.error).toHaveBeenCalledWith('enhanceChanged');
  });
});

describe('blurring the camera background', () => {
  it('keeps the camera as it was when the job fails or is cancelled', async () => {
    useStore.getState().loadRecordingSession(recording({ cameraPath: '/camera.webm' }));
    bridge.blurCamera.mockRejectedValueOnce(new Error('no model'));
    await setCameraBlurred(true);
    expect(toast.error).toHaveBeenCalledTimes(1);
    bridge.blurCamera.mockRejectedValueOnce(new Error('Error: enhance-cancelled'));
    await setCameraBlurred(true);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(current().cameraPath).toBe('/camera.webm');
    expect(useEnhanceJob.getState().kind).toBeNull();

    await setCameraBlurred(true);
    expect(current()).toMatchObject({
      cameraPath: '/blurred.m4v',
      originalCameraPath: '/camera.webm',
    });
  });
});

describe('privateTextMasks', () => {
  const track = { start: 4, end: 6, x: 0.5, y: 0.5, width: 0.1, height: 0.1 };
  const segments: MediaSegment[] = [
    { id: 'a', timelineStart: 0, timelineEnd: 5, sourceStart: 0, sourceEnd: 5, videoEnabled: true },
    // Seconds 5 to 8 were cut out.
    {
      id: 'b',
      timelineStart: 5,
      timelineEnd: 7,
      sourceStart: 8,
      sourceEnd: 10,
      videoEnabled: true,
    },
  ] as MediaSegment[];
  const frameWith = (patch: object) => {
    useStore.getState().loadRecordingSession(recording());
    const { frame } = useStore.getState();
    return {
      ...frame,
      aspectRatioId: 'original' as const,
      windowBar: undefined,
      background: { ...frame.background, padding: 0 },
      ...patch,
    } as typeof frame;
  };

  it('follows cuts and lands on the same spot of an unframed recording', () => {
    const [mask, ...rest] = privateTextMasks([track], segments, frameWith({}), 1000, 500);
    expect(rest).toEqual([]);
    expect(mask).toMatchObject({ start: 4, end: 5, type: 'solid' });
    expect(mask.x).toBeCloseTo(0.5, 2);
    expect(mask.width).toBeCloseTo(0.1, 2);
  });

  it('follows a crop, and drops what the crop leaves out', () => {
    const right = frameWith({ cropRect: { x: 0.5, y: 0, width: 0.5, height: 1 } });
    const [mask] = privateTextMasks([track], segments, right, 1000, 500);
    expect(mask.x).toBeCloseTo(0, 2);
    expect(mask.width).toBeCloseTo(0.2, 2);
    const left = frameWith({ cropRect: { x: 0, y: 0, width: 0.4, height: 1 } });
    expect(privateTextMasks([track], segments, left, 1000, 500)).toEqual([]);
  });
});
