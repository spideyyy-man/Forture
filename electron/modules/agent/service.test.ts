// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  safeStorage: { isEncryptionAvailable: () => false },
}));

import { analyzeTranscript, getAgentStatus, parseAnalysis, setAgentKey } from './service';

describe('agent service', () => {
  it('drops malformed moments from model output', () => {
    const result = parseAnalysis(
      '```json\n{"title":"T","caption":"C","moments":[{"start":1,"end":9,"title":"a"},' +
        '{"start":9,"end":2},{"start":"x","end":5}]}\n```',
    );
    expect(result.moments).toEqual([{ start: 1, end: 9, title: 'a' }]);
  });

  it('keeps the key in this process and sends it only as a header', async () => {
    await setAgentKey('claude', ' test-key ');
    expect(await getAgentStatus()).toEqual({ claude: true, gemini: false });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ type: 'text', text: '{"moments":[]}' }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await analyzeTranscript('claude', [{ start: 0, end: 1, text: 'hi' }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).not.toContain('test-key');
    expect(init.headers['x-api-key']).toBe('test-key');
    expect(init.body).not.toContain('test-key');
  });
});
