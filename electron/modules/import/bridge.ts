import { CH } from '../../channels';
import { createInvokeBridge, createSendBridge, createSubscription } from '../../lib/ipc-renderer';
import type { RecordingResult } from '../../../src/types/index';

export const importBridge = {
  importVideo: createInvokeBridge<[], RecordingResult | null>(CH.import.PICK),
  importVideoForInsert: createInvokeBridge<[], RecordingResult | null>(CH.import.PICK_FOR_INSERT),
  importFromYouTube: createInvokeBridge<[string], RecordingResult | null>(CH.import.YOUTUBE),
  cancelYouTubeImport: createSendBridge<[]>(CH.import.YOUTUBE_CANCEL),
  onYouTubeProgress: createSubscription<number>(CH.import.YOUTUBE_PROGRESS),
  onImportTriggeredFromTray: createSubscription<RecordingResult>(CH.import.TRIGGER),
};
