import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import 'src/i18n';
import { useStore } from 'src/store';
import { AssistantPanel } from './AssistantPanel';

describe('AssistantPanel', () => {
  it('saves the key, then selects the moments without cutting', async () => {
    const segments = [
      { id: 'a', timelineStart: 0, timelineEnd: 20, sourceStart: 10, sourceEnd: 30 },
    ];
    useStore.setState((s) => ({
      mediaSegments: segments,
      captions: {
        ...s.captions,
        segments: [{ id: 'c', start: 12, end: 15, text: 'hi', words: [] }],
      },
    }));
    const moments = [{ start: 2, end: 5, title: 'Hello' }];
    let connected = false;
    const forture = {
      getAgentStatus: vi.fn(async () => ({ claude: connected, gemini: false })),
      setAgentKey: vi.fn(async () => {
        connected = true;
      }),
      analyzeTranscript: vi.fn(async () => ({ title: 'T', caption: 'C', moments })),
    };
    Object.assign(window, { forture });
    const onPick = vi.fn();
    render(<AssistantPanel onPick={onPick} />);

    fireEvent.change(screen.getByLabelText('Paste your API key'), { target: { value: 'test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Find best moments' }));

    await waitFor(() => expect(onPick).toHaveBeenCalledWith(moments));
    // Recording time 12-15 sits at 2-5 on this timeline.
    expect(forture.analyzeTranscript).toHaveBeenCalledWith('claude', [
      { start: 2, end: 5, text: 'hi' },
    ]);
    expect(useStore.getState().mediaSegments).toBe(segments);
  });
});
