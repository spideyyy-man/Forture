import type { WebContents } from 'electron';
import { CH } from '../../channels';
import { handleChannelWithSender, listenChannel } from '../../lib/ipc-main';
import type { PrivateTextTrack } from '../../../src/types/index';
import { blurCamera, cancelEnhance, cleanVoice, findPrivateText } from './service';

/** Handles a job on one media file that reports its progress to the window that asked. */
function handleJob<Result>(
  channel: string,
  run: (filePath: string, onProgress: (progress: number) => void) => Promise<Result>,
): void {
  handleChannelWithSender<[string], Result>(channel, (sender: WebContents, filePath) =>
    run(filePath, (progress) => {
      if (!sender.isDestroyed()) {
        sender.send(CH.enhance.PROGRESS, progress);
      }
    }),
  );
}

export function registerEnhanceChannels(): void {
  handleJob<string>(CH.enhance.CLEAN_VOICE, cleanVoice);
  handleJob<string>(CH.enhance.BLUR_CAMERA, blurCamera);
  handleJob<PrivateTextTrack[]>(CH.enhance.FIND_PRIVATE_TEXT, findPrivateText);
  listenChannel(CH.enhance.CANCEL, cancelEnhance);
}
