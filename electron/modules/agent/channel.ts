import { CH } from '../../channels';
import { handleChannel } from '../../lib/ipc-main';
import { analyzeTranscript, getAgentStatus, setAgentKey } from './service';
import type { AgentAnalysis, AgentProvider, TranscriptLine } from '../../../src/types/index';

export function registerAgentChannels(): void {
  handleChannel<[], Record<AgentProvider, boolean>>(CH.agent.STATUS, () => getAgentStatus());
  handleChannel<[AgentProvider, string], void>(CH.agent.SET_KEY, (provider, key) =>
    setAgentKey(provider, key),
  );
  handleChannel<[AgentProvider, TranscriptLine[]], AgentAnalysis>(
    CH.agent.ANALYZE,
    (provider, lines) => analyzeTranscript(provider, lines),
  );
}
