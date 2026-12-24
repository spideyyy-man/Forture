import { useState } from 'react';
import { useImportVideo } from '../../../hooks/useImportVideo';
import { Button } from '../../../lib/ui';

/** Paste a link, get a project to clip. */
export const YouTubeImport = () => {
  const { importFromYouTube } = useImportVideo();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  return (
    <form
      className="mt-4 flex w-full max-w-md flex-col items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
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
          aria-label="YouTube link"
          placeholder="Or paste a YouTube link to clip it"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-sf-border bg-sf-panel px-2 text-sm text-sf-primary"
        />
        <Button size="md" type="submit" disabled={busy}>
          {busy ? 'Downloading…' : 'Clip it'}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-sf-red">
          {error}
        </p>
      )}
      <p className="text-xs text-sf-muted">Only download videos you have the right to use.</p>
    </form>
  );
};
