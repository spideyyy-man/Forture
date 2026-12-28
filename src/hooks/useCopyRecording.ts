import { useCallback } from 'react';
import { useStore } from '../store';
import { buildExportSettings, DEFAULT_EXPORT_SETTINGS } from '../lib/export/exportSettingsStorage';
import { zoomEffect } from '../lib/effects/zoom';
import { useVideoExport } from './useVideoExport';

/** Exports the open recording as an MP4 and puts that file on the clipboard. */
export const useCopyRecording = () => {
  const { runExport } = useVideoExport();
  return useCallback(async () => {
    const { recordingName, captions, recordingResult } = useStore.getState();
    if (recordingResult) {
      // The preview adds the automatic zooms a moment after loading; the copy must not miss them.
      zoomEffect.onLoad?.(zoomEffect.analyze(recordingResult));
    }
    const suggested = await window.forture.suggestExportPath(recordingName, 'mp4');
    const outputPath = await runExport(
      suggested,
      buildExportSettings(DEFAULT_EXPORT_SETTINGS, captions),
    );
    await window.forture.copyVideoFile(outputPath);
  }, [runExport]);
};
