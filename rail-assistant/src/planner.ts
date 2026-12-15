import { beijing, validateTask, Intervention, type RailwayAdapter, type Task, type SaleTime } from './domain.js';
import type { Engine } from './engine.js';
import { randomUUID } from 'node:crypto';
import { constraintsOf, type RequestDraft } from './request.js';
export interface Trip { from: string; to: string; date: string }
export interface PlanState { id?: string; request?: RequestDraft; phase: 'idle' | 'opening' | 'login' | 'searching' | 'ready' | 'saved' | 'error' | 'cancelled'; message: string; trip?: Trip; passengers: string[]; sale?: SaleTime; createdAt?: number }
export function tripInput(input: unknown): Trip {
  const t = input as Record<string, unknown>;
  if (!t || typeof t !== 'object') throw new Error('请填写出发站、到达站和日期');
  for (const k of ['from', 'to']) if (typeof t[k] !== 'string' || !/^[\p{Script=Han}A-Za-z· ]{1,25}$/u.test(t[k].trim())) throw new Error('请输入有效的出发站和到达站');
  if (typeof t.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(t.date) || beijing(t.date + 'T23:59') <= Date.now()) throw new Error('请选择有效的出行日期');
  if ((t.from as string).trim() === (t.to as string).trim()) throw new Error('出发站和到达站不能相同');
  return { from: (t.from as string).trim(), to: (t.to as string).trim(), date: t.date };
}
export class AutoPlanner {
  state: PlanState = { phase: 'idle', message: '填好行程，我来安排放票后的选票。', passengers: [] };
  private controller?: AbortController;
  private running?: Promise<void>;
  constructor(private adapter: RailwayAdapter, private engine: Engine) {}
  get busy() { return Boolean(this.running); }
  async start(input: unknown, request?: RequestDraft) {
    if (this.busy || this.engine.busy || this.engine.state.intent || this.engine.state.task && !['stopped','complete','idle'].includes(this.engine.state.phase)) throw new Error('已有预约，请先停止或完成当前任务');
    const trip = tripInput(input);
    this.state = { id: randomUUID(), phase: 'opening', message: '正在连接 12306，已有登录状态时会直接继续。', trip, passengers: [], ...(request ? { request: structuredClone(request) } : {}) };
    this.controller = new AbortController(); const signal = this.controller.signal;
    this.running = this.run(trip, signal).catch(e => {
      if (!signal.aborted) this.state = { ...this.state, phase: 'error', message: e instanceof Intervention ? e.message : '官网暂时无法读取，请检查专用浏览器后重试。' };
    }).finally(() => { this.running = undefined; });
  }
  private async run(trip: Trip, signal: AbortSignal) {
    await this.adapter.open(); signal.throwIfAborted();
    try { this.state.passengers = await this.adapter.passengers(signal); }
    catch (e) {
      if (!(e instanceof Intervention) || e.code !== 'verification') throw e;
      this.state.phase = 'login'; this.state.message = '请在弹出的 12306 登录页扫码或登录。完成后助手会自动继续，无需点击读取乘车人。';
      await this.adapter.open(true); signal.throwIfAborted();
      if (!this.adapter.waitForLogin) throw new Intervention('verification', '请登录后重新连接。');
      await this.adapter.waitForLogin(signal); signal.throwIfAborted();
      this.state.passengers = await this.adapter.passengers(signal);
    }
    if (!this.state.passengers.length) throw new Intervention('verification', '未读到可用乘车人，请先在官网添加并核验普通成人乘车人。');
    signal.throwIfAborted(); this.state.phase = 'searching'; this.state.message = '正在自动读取官网起售时间和预售期，无需提前指定车次。';
    this.state.sale = this.adapter.saleTime ? await this.adapter.saleTime(trip, signal) : { message: '请填写官网显示的开抢时间。', source: '', checkedAt: new Date().toISOString() };
    signal.throwIfAborted(); this.state.createdAt = Date.now(); this.state.phase = 'ready';
    this.state.message = '确认乘车人和预算，保存后到点自动选票。';
  }
  async cancel() { this.controller?.abort(); await this.running; this.state.phase = 'cancelled'; this.state.message = '已取消预约准备，可以修改行程。'; }
  async waitForIdle() { await this.running; }
  makeTask(body: Record<string, unknown>): Task {
    if (this.busy || this.state.phase !== 'ready' || !this.state.createdAt || Date.now() - this.state.createdAt > 30 * 60000) throw new Error('预约信息已过期，请重新连接官网');
    const passengers = body.passengers;
    if (!Array.isArray(passengers) || !passengers.length || passengers.length > 5 || new Set(passengers).size !== passengers.length || passengers.some(p => typeof p !== 'string' || !this.state.passengers.includes(p))) throw new Error('请选择本次出行的乘车人');
    const request = this.state.request;
    if (request?.passengerCount && passengers.length !== request.passengerCount) throw new Error('所选乘车人数与行程要求不一致');
    if (request?.maxTotal && Number(body.maxTotal) > request.maxTotal) throw new Error('金额超过原行程预算，请返回重新确认需求');
    if (typeof body.startAt !== 'string') throw new Error('请补填开抢时间');
    const start = beijing(body.startAt), effectiveStart = Math.max(Date.now(), start);
    const duration = body.durationMinutes ?? 60;
    if (typeof duration !== 'number' || ![30,60,120].includes(duration)) throw new Error('请使用有效的尝试时长');
    const iso = (n: number) => new Date(n + 8*3600000).toISOString().slice(0,16);
    const endAt = iso(Math.min(effectiveStart + duration * 60000, beijing(this.state.trip!.date + 'T23:59')));
    return validateTask({ ...this.state.trip, ...(request ? constraintsOf(request) : {}), autoSelect: true, trains: [], seats: ['二等座'], passengers, maxTotal: body.maxTotal, startAt: body.startAt, endAt, waitlistUntil: this.state.trip!.date + 'T23:59', waitlist: body.waitlist === true, dryRun: body.dryRun === true });
  }
}
