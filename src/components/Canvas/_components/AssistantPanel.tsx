import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../../store';
import { Button } from '../../../lib/ui';
import { formatTime } from '../../../lib/utils';
import { sourceRangesToTimeline } from '../../../lib/helpers/segments';
import type { TimeRange } from '../../../lib/helpers/cutRanges';
import type { AgentAnalysis, AgentProvider } from '../../../types';

/** Asks Claude or Gemini for the best moments; the picks are only selected, never cut. */
export const AssistantPanel = ({ onPick }: { onPick: (ranges: TimeRange[]) => void }) => {
  const { t } = useTranslation('timeline');
  const captions = useStore((s) => s.captions.segments);
  const [provider, setProvider] = useState<AgentProvider>('claude');
  const [connected, setConnected] = useState({ claude: false, gemini: false });
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<AgentAnalysis | null>(null);
  const refresh = () => window.forture.getAgentStatus().then(setConnected);

  useEffect(() => {
    void refresh();
  }, []);

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message.slice(-300) : String(err));
    } finally {
      setBusy(false);
    }
  };

  const analyze = () =>
    run(async () => {
      const { mediaSegments } = useStore.getState();
      // Captions are timed to the recording; the model is shown what is on the timeline now.
      const lines = captions
        .flatMap((c) =>
          sourceRangesToTimeline(mediaSegments, [c]).map((r) => ({ ...r, text: c.text })),
        )
        .sort((a, b) => a.start - b.start);
      const analysis = await window.forture.analyzeTranscript(provider, lines);
      if (useStore.getState().mediaSegments !== mediaSegments) {
        throw new Error(t('aiStale'));
      }
      setResult(analysis);
      onPick(analysis.moments);
    });

  return (
    <div className="flex max-h-40 shrink-0 flex-col gap-1.5 overflow-y-auto border-t border-sf-border bg-sf-panel px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={t('aiProvider')}
          className="h-7 rounded-md border border-sf-border bg-sf-panel px-1 text-xs text-sf-primary"
          value={provider}
          onChange={(e) => setProvider(e.target.value as AgentProvider)}
        >
          <option value="claude">Claude</option>
          <option value="gemini">Gemini</option>
        </select>
        {connected[provider] ? (
          <>
            <Button
              size="sm"
              disabled={busy || captions.length === 0}
              onClick={() => void analyze()}
            >
              {busy ? t('aiWorking') : t('aiFind')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void run(async () => {
                  await window.forture.setAgentKey(provider, '');
                  await refresh();
                })
              }
            >
              {t('aiRemoveKey')}
            </Button>
          </>
        ) : (
          <form
            className="flex min-w-0 flex-1 gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await window.forture.setAgentKey(provider, key);
                setKey('');
                await refresh();
              });
            }}
          >
            <input
              type="password"
              required
              autoComplete="off"
              aria-label={t('aiKey')}
              placeholder={t('aiKey')}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-sf-border bg-sf-bg px-2 text-xs text-sf-primary"
            />
            <Button size="sm" type="submit" disabled={busy}>
              {t('aiConnect')}
            </Button>
          </form>
        )}
      </div>
      <p className="text-xs text-sf-muted">
        {captions.length === 0 ? t('aiNeedCaptions') : t('aiPrivacy')}
      </p>
      {error && (
        <p role="alert" className="text-xs text-sf-red">
          {error}
        </p>
      )}
      {result && (
        <div className="select-text text-xs text-sf-primary">
          <p className="font-medium">{result.title}</p>
          <p className="whitespace-pre-wrap">{result.caption}</p>
          {result.moments.map((m) => (
            <p key={m.start} className="text-sf-secondary">
              {formatTime(m.start)} – {formatTime(m.end)} · {m.title}
            </p>
          ))}
        </div>
      )}
    </div>
  );
};
