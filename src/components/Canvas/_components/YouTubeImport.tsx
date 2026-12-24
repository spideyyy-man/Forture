import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useImportVideo } from '../../../hooks/useImportVideo';
import { Button } from '../../../lib/ui';

/** Paste a link, get a project to clip. */
export const YouTubeImport = () => {
  const { t } = useTranslation('timeline');
  const { importFromYouTube } = useImportVideo();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [percent, setPercent] = useState<number | null>(null);

  useEffect(() => window.forture.onYouTubeProgress?.(setPercent), []);

  return (
    <form
      className="mt-4 flex w-full max-w-md flex-col items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setPercent(null);
        setError('');
        importFromYouTube(url)
          .catch((err: unknown) =>
            setError(err instanceof Error ? err.message.slice(-300) : String(err)),
          )
          .finally(() => setBusy(false));
      }}
    >
      <div className="flex w-full gap-2">
        <input
          type="url"
          required
          aria-label={t('youtubeLabel')}
          placeholder={t('youtubePlaceholder')}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-sf-border bg-sf-panel px-2 text-sm text-sf-primary"
        />
        <Button size="md" type="submit" disabled={busy}>
          {busy
            ? `${t('downloading')}${percent === null ? '' : ` ${Math.floor(percent)}%`}`
            : t('clipIt')}
        </Button>
        {busy && (
          <Button size="md" type="button" onClick={() => window.forture.cancelYouTubeImport()}>
            {t('cancelDownload')}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-sf-red">
          {error}
        </p>
      )}
      <p className="text-xs text-sf-muted">{t('youtubeRights')}</p>
    </form>
  );
};
