import { validateDecision, type DecisionInput, type DecisionProposal } from './decision-provider.js';

export interface ConversationInput extends DecisionInput {
  conversation: { role: 'user' | 'assistant' | 'tool'; content: string }[];
  candidates: { index: number; description: string }[];
  task: { phase: string; hasTask: boolean };
}
export interface TurnDecision {
  version: 1;
  action: 'reply' | 'search' | 'prepare' | 'status' | 'login';
  reply: string;
  proposal?: DecisionProposal;
  candidateIndex?: number;
}
export function validateTurn(value: unknown, providerId: string, now: number): TurnDecision {
  const fail = (): never => { throw new Error('对话模型返回的操作或行程结构无效，请重试。'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !['version','action','reply','proposal','candidateIndex'].includes(k)) || v.version !== 1 || !['reply','search','prepare','status','login'].includes(String(v.action))) return fail();
  if (typeof v.reply !== 'string' || !v.reply.trim() || v.reply.length > 2000) return fail();
  if (v.candidateIndex !== undefined && (v.action !== 'prepare' || v.proposal !== undefined || !Number.isInteger(v.candidateIndex) || (v.candidateIndex as number) < 1 || (v.candidateIndex as number) > 12)) return fail();
  if (v.proposal !== undefined) {
    if (v.action === 'status' || v.action === 'login') return fail();
    validateDecision(v.proposal, providerId, now);
  }
  return structuredClone(v) as unknown as TurnDecision;
}
