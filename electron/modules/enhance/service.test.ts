import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, utilityProcess: {} }));
vi.mock('../export/service', () => ({ probeExportSource: vi.fn() }));
vi.mock('../ffmpeg/index', () => ({ getFFmpegPath: vi.fn() }));
vi.mock('../ffmpeg/runner', () => ({ runFFmpeg: vi.fn() }));

import { voiceGainDb } from './service';

describe('voiceGainDb', () => {
  const measured = (value: string) => `{ "input_i" : "${value}", "input_tp" : "-1.0" }`;

  it('brings quiet and loud voices to the same level', () => {
    expect(voiceGainDb(measured('-29.66'))).toBeCloseTo(13.66);
    expect(voiceGainDb(measured('-9.00'))).toBeCloseTo(-7);
  });

  it('limits the boost, and leaves silence alone', () => {
    expect(voiceGainDb(measured('-60.00'))).toBe(30);
    expect(voiceGainDb(measured('-inf'))).toBe(0);
    expect(voiceGainDb('no numbers')).toBe(0);
  });
});
