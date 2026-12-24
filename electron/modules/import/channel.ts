import { CH } from '../../channels';
import { handleChannel } from '../../lib/ipc-main';
import { pickAndImportVideo } from './service';
import { importFromYouTube } from './youtube';
import type { RecordingResult } from '../../../src/types/index';

export function registerImportChannels(): void {
  handleChannel<[], RecordingResult | null>(CH.import.PICK, () => pickAndImportVideo());
  handleChannel<[], RecordingResult | null>(CH.import.PICK_FOR_INSERT, () => pickAndImportVideo());
  handleChannel<[string], RecordingResult | null>(CH.import.YOUTUBE, (url) =>
    importFromYouTube(url),
  );
}
