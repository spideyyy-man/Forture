import { CH } from '../../channels';
import { createInvokeBridge, createSendBridge, createSubscription } from '../../lib/ipc-renderer';
import type { PrivateTextTrack } from '../../../src/types/index';

export const enhanceBridge = {
  cleanVoice: createInvokeBridge<[string], string>(CH.enhance.CLEAN_VOICE),
  blurCamera: createInvokeBridge<[string], string>(CH.enhance.BLUR_CAMERA),
  findPrivateText: createInvokeBridge<[string], PrivateTextTrack[]>(CH.enhance.FIND_PRIVATE_TEXT),
  cancelEnhance: createSendBridge<[]>(CH.enhance.CANCEL),
  onEnhanceProgress: createSubscription<number>(CH.enhance.PROGRESS),
};
