import { useTranslation } from 'react-i18next';
import { useImportVideo } from '../../../hooks/useImportVideo';
import { IconCamera, IconPlus, IconUpload } from '../../../lib/icons';
import { Button } from '../../../lib/ui';
import { useStore } from '../../../store';
import { YouTubeImport } from './YouTubeImport';

/** Everything a new project can start from, on the empty stage. */
export const StartActions = () => {
  const { t } = useTranslation('widgets');
  const { isImporting, importAsNewProject } = useImportVideo();

  return (
    <>
      <div className="fw-rise-3 mt-3 flex flex-wrap justify-center gap-2">
        <Button
          size="md"
          onClick={() => {
            useStore.setState({ isAppendMode: false, appendStartTime: null });
            void window.forture
              .clearAppendMode()
              .catch(() => undefined)
              .then(() => {
                window.forture.showToolbar();
              });
          }}
        >
          <IconPlus /> {t('newRecording')}
        </Button>
        <Button
          size="md"
          variant="secondary"
          disabled={isImporting}
          onClick={() => void importAsNewProject()}
        >
          <IconUpload /> {t('importVideo')}
        </Button>
        <Button
          size="md"
          variant="secondary"
          onClick={() => void window.forture.takeScreenshot().catch(() => undefined)}
        >
          <IconCamera /> {t('takeScreenshot')}
        </Button>
      </div>
      <YouTubeImport />
    </>
  );
};
