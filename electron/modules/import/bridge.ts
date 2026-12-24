import { CH } from '../../channels';
import { createInvokeBridge, createSubscription } from '../../lib/ipc-renderer';
import type { RecordingResult } from '../../../src/types/index';

export const importBridge = {
  importVideo: createInvokeBridge<[], RecordingResult | null>(CH.import.PICK),
  importVideoForInsert: createInvokeBridge<[], RecordingResult | null>(CH.import.PICK_FOR_INSERT),
  importFromYouTube: createInvokeBridge<[string], RecordingResult | null>(CH.import.YOUTUBE),
  onImportTriggeredFromTray: createSubscription<RecordingResult>(CH.import.TRIGGER),
};
