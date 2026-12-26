import { contextBridge, webUtils } from 'electron';
import { sourcesBridge } from './modules/sources/bridge';
import { recordingBridge } from './modules/recording/bridge';
import { appBridge } from './modules/app/bridge';
import { libraryBridge } from './modules/library/bridge';
import { presetsBridge } from './modules/presets/bridge';
import { settingsBridge } from './modules/settings/bridge';
import { exportBridge } from './modules/export/bridge';
import { updaterBridge } from './modules/updater/bridge';
import { ffmpegBridge } from './modules/ffmpeg/bridge';
import { captionsBridge } from './modules/captions/bridge';
import { enhanceBridge } from './modules/enhance/bridge';
import { teleprompterBridge } from './modules/teleprompter/bridge';
import { sceneOverlayBridge } from './modules/scene-overlay/bridge';
import { cameraPreviewBridge } from './modules/camera-preview/bridge';
import { areaSelectorBridge } from './modules/area-selector/bridge';
import { displayPickerBridge } from './modules/display-picker/bridge';
import { importBridge } from './modules/import/bridge';
import { agentBridge } from './modules/agent/bridge';
import { directorBridge } from './modules/director/bridge';
import { featuresBridge } from './modules/features/bridge';
import { shareBridge } from './modules/share/bridge';
import { whatsNewBridge } from './modules/whats-new/bridge';
import { screenshotBridge } from './modules/screenshot/bridge';
import { captureShortcutsBridge } from './modules/capture-shortcuts/bridge';
import { onboardingBridge } from './modules/onboarding/bridge';

contextBridge.exposeInMainWorld('forture', {
  ...sourcesBridge,
  ...recordingBridge,
  ...appBridge,
  ...libraryBridge,
  ...presetsBridge,
  ...settingsBridge,
  ...exportBridge,
  ...updaterBridge,
  ...ffmpegBridge,
  ...captionsBridge,
  ...enhanceBridge,
  ...teleprompterBridge,
  ...sceneOverlayBridge,
  ...cameraPreviewBridge,
  ...areaSelectorBridge,
  ...displayPickerBridge,
  ...importBridge,
  ...agentBridge,
  ...directorBridge,
  ...featuresBridge,
  ...shareBridge,
  ...whatsNewBridge,
  ...screenshotBridge,
  ...captureShortcutsBridge,
  ...onboardingBridge,
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
});
