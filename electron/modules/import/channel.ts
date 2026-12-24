import { CH } from '../../channels';
import { handleChannel, handleChannelWithSender, listenChannel } from '../../lib/ipc-main';
import { pickAndImportVideo } from './service';
import { cancelYouTubeImport, importFromYouTube } from './youtube';
import type { RecordingResult } from '../../../src/types/index';

export function registerImportChannels(): void {
  handleChannel<[], RecordingResult | null>(CH.import.PICK, () => pickAndImportVideo());
  handleChannel<[], RecordingResult | null>(CH.import.PICK_FOR_INSERT, () => pickAndImportVideo());
  handleChannelWithSender<[string], RecordingResult | null>(CH.import.YOUTUBE, (sender, url) =>
    importFromYouTube(url, (percent) => {
      if (!sender.isDestroyed()) {
        sender.send(CH.import.YOUTUBE_PROGRESS, percent);
      }
    }),
  );
  listenChannel<[]>(CH.import.YOUTUBE_CANCEL, cancelYouTubeImport);
}
