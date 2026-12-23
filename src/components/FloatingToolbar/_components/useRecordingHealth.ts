import { useEffect, useEffectEvent, useRef, type RefObject } from 'react';
import {
  hasSignal,
  isBatteryLow,
  isDiskLow,
  SILENT_MIC_SECONDS,
  type HealthWarning,
} from '../../../lib/recording/recordingHealth';

type BatteryNavigator = Navigator & {
  getBattery?: () => Promise<{ level: number; charging: boolean }>;
};

/** Warns once per recording about low disk, low battery and a silent microphone. */
export function useRecordingHealth(
  recording: boolean,
  capturing: boolean,
  micStreamRef: RefObject<MediaStream | null>,
  onWarning: (warning: HealthWarning) => void,
) {
  const warned = useRef(new Set<HealthWarning>());
  const warn = useEffectEvent((warning: HealthWarning) => {
    if (!warned.current.has(warning)) {
      warned.current.add(warning);
      onWarning(warning);
    }
  });

  // Pausing keeps the same recording, so only a finished one resets the warnings.
  useEffect(() => {
    if (!capturing) {
      warned.current.clear();
    }
  }, [capturing]);

  useEffect(() => {
    if (!recording) {
      return;
    }
    const check = async () => {
      try {
        if (isDiskLow(await window.framewright.getFreeDiskBytes?.())) {
          warn('lowDisk');
        }
        const battery = await (navigator as BatteryNavigator).getBattery?.();
        if (battery && isBatteryLow(battery)) {
          warn('lowBattery');
        }
      } catch (err) {
        console.error('[recording] health check failed:', err);
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 30_000);
    return () => window.clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    const stream = micStreamRef.current;
    if (!recording || !stream?.getAudioTracks().length) {
      return;
    }
    let context: AudioContext;
    let analyser: AnalyserNode;
    try {
      context = new AudioContext();
      analyser = context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
    } catch (err) {
      console.error('[recording] mic check unavailable:', err);
      return;
    }
    const samples = new Uint8Array(analyser.fftSize);
    let silentMs = 0;
    const timer = window.setInterval(() => {
      analyser.getByteTimeDomainData?.(samples);
      if (hasSignal(samples) || !analyser.getByteTimeDomainData) {
        window.clearInterval(timer);
        return;
      }
      silentMs += 500;
      if (silentMs >= SILENT_MIC_SECONDS * 1000) {
        window.clearInterval(timer);
        warn('silentMic');
      }
    }, 500);
    return () => {
      window.clearInterval(timer);
      context.close().catch(() => undefined);
    };
  }, [recording, micStreamRef]);
}
