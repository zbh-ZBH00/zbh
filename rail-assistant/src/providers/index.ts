import type { DecisionConfig } from '../decision-config.js';
import { LocalDecisionProvider, type DecisionProvider } from '../decision-provider.js';
import { JevDecisionProvider, JevHttpClient } from './jev.js';
import { LlmDecisionProvider, ChatCompletionsClient } from './llm.js';

export interface DecisionRuntime {
  provider: DecisionProvider;
  timeoutMs: number;
  /** Explicit allowlist of public information; never serialize configuration. */
  description: string;
}
export function createDecisionRuntime(config: DecisionConfig): DecisionRuntime {
  if (config.provider === 'jev') return { provider: new JevDecisionProvider(new JevHttpClient(config.jev)), timeoutMs: config.timeoutMs, description: 'Jev · decision-v1 桥接接口（已配置；连接结果以调用为准）' };
  if (config.provider === 'llm') return { provider: new LlmDecisionProvider(new ChatCompletionsClient(config.llm)), timeoutMs: config.timeoutMs, description: `通用 LLM · Chat Completions · ${config.llm.model}（已配置；连接结果以调用为准）` };
  return { provider: new LocalDecisionProvider(), timeoutMs: config.timeoutMs, description: '本地规则解析（无需模型密钥，非大模型对话）' };
}
