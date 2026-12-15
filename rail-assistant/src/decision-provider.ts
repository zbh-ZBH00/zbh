import { beijing, seats } from './domain.js';
import { parseRequest, summarizeRequest, type RequestDraft } from './request.js';
import type { ConversationInput } from './harness-contract.js';

/** Common decision boundary, version 1. Jev and LLM adapters are independent. Proposals never grant execution authority. */
export type DecisionRequest = Omit<RequestDraft, 'parser' | 'summary' | 'issues'>;
export interface DecisionInput {
  version: 1;
  requestId: string;
  text: string;
  previous?: DecisionRequest;
  now: string;
  timeZone: 'Asia/Shanghai';
}
export interface DecisionProposal {
  version: 1;
  /** A complete replacement, not a patch. Omit unknown optional conditions. */
  request: DecisionRequest;
  issues: string[];
}
export interface DecisionContext { signal: AbortSignal }
export interface DecisionProvider {
  readonly id: string;
  decide(input: DecisionInput, context: DecisionContext): Promise<DecisionProposal>;
  /** Optional conversational planning; absent providers keep their existing decision-v1 contract. */
  respond?(input: ConversationInput, context: DecisionContext): Promise<unknown>;
}
export function decisionRequest(draft: RequestDraft): DecisionRequest {
  const { parser: _parser, summary: _summary, issues: _issues, ...request } = draft;
  return structuredClone(request);
}
export class LocalDecisionProvider implements DecisionProvider {
  readonly id = 'local-rules';
  async decide(input: DecisionInput, { signal }: DecisionContext): Promise<DecisionProposal> {
    signal.throwIfAborted();
    const previous = input.previous ? { ...input.previous, issues: [], summary: [], parser: this.id } : undefined;
    const draft = parseRequest(input.text, previous, Date.parse(input.now));
    return { version: 1, request: decisionRequest(draft), issues: draft.issues };
  }
}
const fields = new Set(['from','to','date','maxTotal','passengerCount','departAfter','departBefore','arriveBy','seat','mode','transfers','sameCity']);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Treat provider output as untrusted data; regenerate the review text in core code. */
export function validateDecision(value: unknown, providerId: string, now: number): RequestDraft {
  const fail = () => { throw new Error('DecisionProvider 返回了无效的行程结构，请重新描述或使用预约表单'); };
  if (!object(value) || value.version !== 1 || Object.keys(value).some(k => !['version','request','issues'].includes(k)) || !object(value.request)) return fail();
  const r = value.request;
  if (Object.keys(r).some(k => !fields.has(k))) return fail();
  if (!Array.isArray(value.issues) || value.issues.length > 20 || value.issues.some(i => typeof i !== 'string' || !i.trim() || i.length > 300)) return fail();
  if (!['monitor','submit'].includes(String(r.mode)) || typeof r.transfers !== 'boolean' || typeof r.sameCity !== 'boolean' || typeof r.seat !== 'string' || ![...seats,'无座'].includes(r.seat as typeof seats[number])) return fail();
  for (const key of ['from','to']) if (r[key] !== undefined && (typeof r[key] !== 'string' || !/^[\p{Script=Han}A-Za-z· ]{1,25}$/u.test(r[key] as string))) return fail();
  for (const key of ['date','departAfter','departBefore','arriveBy']) if (r[key] !== undefined && (typeof r[key] !== 'string' || (r[key] as string).length > 19)) return fail();
  if (r.passengerCount !== undefined && (typeof r.passengerCount !== 'number' || !Number.isInteger(r.passengerCount) || r.passengerCount < 1 || r.passengerCount > 5)) return fail();
  if (r.maxTotal !== undefined && (typeof r.maxTotal !== 'number' || !Number.isFinite(r.maxTotal) || r.maxTotal <= 0 || r.maxTotal > 100000 || Math.round(r.maxTotal * 100) / 100 !== r.maxTotal)) return fail();
  const request = structuredClone(r) as unknown as DecisionRequest;
  const issues = [...value.issues] as string[];
  if (!request.from || !request.to) issues.push('请补充出发地和目的地。');
  if (request.from && request.from === request.to) issues.push('出发地与目的地不能相同。');
  if (!request.date) issues.push('请补充出发日期。');
  else try { if (beijing(request.date + 'T23:59') <= now) issues.push('出发日期已过期。'); } catch { issues.push('日期不存在，请重新填写。'); }
  for (const v of [request.departAfter, request.departBefore]) if (v && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)) issues.push('出发时间无效。');
  if (request.departAfter && request.departBefore && request.departAfter > request.departBefore) issues.push('出发时间范围顺序错误。');
  if (request.arriveBy) try { if (!request.date || beijing(request.arriveBy) <= beijing(request.date + 'T00:00')) issues.push('到达截止须晚于出发日开始。'); } catch { issues.push('最晚到达时间无效。'); }
  return { ...request, parser: providerId, issues: [...new Set(issues)], summary: summarizeRequest(request) };
}
/** One bounded call; no silent fallback or automatic retry that could change intent. */
export async function requestDecision(provider: DecisionProvider, input: DecisionInput, signal: AbortSignal, timeoutMs = 15000): Promise<RequestDraft> {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(provider.id)) throw new Error('DecisionProvider 标识无效');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error('DecisionProvider 超时设置无效');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new Error('行程决策已取消或超时，请重试；没有创建预约'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
      if (controller.signal.aborted) onAbort();
    });
    timer = setTimeout(cancel, timeoutMs);
    const work = Promise.resolve().then(() => { controller.signal.throwIfAborted(); return provider.decide(structuredClone(input), { signal: controller.signal }); });
    let proposal: unknown;
    try { proposal = await Promise.race([work, aborted]); }
    catch { throw new Error(controller.signal.aborted ? '行程决策已取消或超时，请重试；没有创建预约' : '行程决策服务未完成，请重试或使用预约表单'); }
    controller.signal.throwIfAborted();
    return validateDecision(proposal, provider.id, Date.parse(input.now));
  } finally {
    clearTimeout(timer); signal.removeEventListener('abort', cancel);
    if (onAbort) controller.signal.removeEventListener('abort', onAbort);
  }
}
