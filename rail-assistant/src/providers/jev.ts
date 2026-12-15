import { decisionRequest, validateDecision, type DecisionContext, type DecisionInput, type DecisionProvider } from '../decision-provider.js';
import type { JevConfig } from '../decision-config.js';
import { postJson } from './http.js';

/** Jev receives a structured decision request, never Chat Completions messages. */
export interface JevClient { propose(input: DecisionInput, context: DecisionContext): Promise<unknown> }
/** Project-owned bridge protocol; this is NOT a claim about Jev's native API. */
export class JevHttpClient implements JevClient {
  constructor(private readonly config: JevConfig) {}
  propose(input: DecisionInput, { signal }: DecisionContext) { return postJson(this.config, input, signal); }
}
export class JevDecisionProvider implements DecisionProvider {
  readonly id = 'jev';
  constructor(private readonly client: JevClient) {}
  async decide(input: DecisionInput, context: DecisionContext) {
    const draft = validateDecision(await this.client.propose(input, context), this.id, Date.parse(input.now));
    return { version: 1 as const, request: decisionRequest(draft), issues: draft.issues };
  }
}
