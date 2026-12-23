export const LOW_DISK_BYTES = 2 * 1024 ** 3;
export const LOW_BATTERY_LEVEL = 0.15;
/** Seconds without any signal before the microphone counts as silent. */
export const SILENT_MIC_SECONDS = 15;

export type HealthWarning = 'lowDisk' | 'lowBattery' | 'silentMic';

export const isDiskLow = (freeBytes: number | null | undefined) =>
  typeof freeBytes === 'number' && freeBytes < LOW_DISK_BYTES;

export const isBatteryLow = (battery: { level: number; charging: boolean }) =>
  !battery.charging && battery.level <= LOW_BATTERY_LEVEL;

/** Byte samples sit at 128 when silent; a dead or muted mic never leaves it. */
export const hasSignal = (samples: Uint8Array) => samples.some((v) => Math.abs(v - 128) > 1);
