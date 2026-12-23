import { describe, expect, it } from 'vitest';
import { hasSignal, isBatteryLow, isDiskLow, LOW_DISK_BYTES } from './recordingHealth';

describe('recording health', () => {
  it('warns only when there is a real problem', () => {
    expect(isDiskLow(LOW_DISK_BYTES - 1)).toBe(true);
    expect(isDiskLow(LOW_DISK_BYTES)).toBe(false);
    expect(isDiskLow(null)).toBe(false);
    expect(isBatteryLow({ level: 0.1, charging: false })).toBe(true);
    expect(isBatteryLow({ level: 0.1, charging: true })).toBe(false);
    expect(hasSignal(new Uint8Array([128, 129, 127]))).toBe(false);
    expect(hasSignal(new Uint8Array([128, 140]))).toBe(true);
  });
});
