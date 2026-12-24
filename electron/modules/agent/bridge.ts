import { CH } from '../../channels';
import { createInvokeBridge } from '../../lib/ipc-renderer';
import type { AgentAnalysis, AgentProvider, TranscriptLine } from '../../../src/types/index';

export const agentBridge = {
  getAgentStatus: createInvokeBridge<[], Record<AgentProvider, boolean>>(CH.agent.STATUS),
  setAgentKey: createInvokeBridge<[AgentProvider, string], void>(CH.agent.SET_KEY),
  analyzeTranscript: createInvokeBridge<[AgentProvider, TranscriptLine[]], AgentAnalysis>(
    CH.agent.ANALYZE,
  ),
};
