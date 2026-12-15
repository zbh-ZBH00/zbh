import { randomUUID } from 'node:crypto';
import { beijing, choose, Intervention, redact, validateTask, type RailwayAdapter, type Snapshot, type Phase, type Receipt } from './domain.js';
import type { StateStore } from './store.js';

export class Engine {
  state: Snapshot;
  private controller?: AbortController;
  private running?: Promise<void>;
  private lastTick = 0;
  private failures = 0;
  constructor(private adapter: RailwayAdapter, private store: StateStore, private now = () => Date.now()) {
    this.state = store.read() ?? { version: 1, phase: 'idle', message: '先打开官网登录，再读取乘车人。', updatedAt: this.iso(), events: [] };
    if (this.state.task && !['complete', 'stopped'].includes(this.state.phase)) this.update('paused', '程序已恢复。请核对官网订单后点击继续；不会自动恢复下单。');
  }
  private iso() { return new Date(this.now()).toISOString(); }
  private update(phase: Phase, message: string, nextAt?: number) {
    this.state.phase = phase; this.state.message = redact(message); this.state.updatedAt = this.iso();
    this.state.nextAt = nextAt ? new Date(nextAt).toISOString() : undefined;
    this.state.events = [...this.state.events, { at: this.iso(), message: this.state.message }].slice(-100);
    this.store.write(this.state);
  }
  get busy() { return Boolean(this.running); }
  async start(input: unknown) {
    if (this.running || this.state.intent || this.state.task && !['idle', 'stopped', 'complete'].includes(this.state.phase)) throw new Error('已有任务，请先停止并核对订单');
    this.state.task = validateTask(input, this.now()); this.failures = 0;
    this.state.taskId = randomUUID(); this.state.lastQueryAt = undefined;
    this.state.grant = { id: randomUUID(), at: this.iso(), action: this.state.task.mode ?? 'submit', task: structuredClone(this.state.task) };
    this.update('checking', this.state.task.dryRun ? '演练模式：检查订单并填写页面，不提交订单。' : '已授权按当前条件执行；正在检查已有订单。');
    this.launch();
  }
  async pause() { this.controller?.abort(); this.update('paused', this.state.intent ? '已暂停。可能已发送提交请求，继续前将核对订单。' : '已暂停，浏览器保留供人工操作。'); await this.running; }
  async stop() { this.controller?.abort(); this.update('stopped', this.state.intent ? '已停止自动操作；已有订单不会取消，提交记录保留以便核对。' : '已停止自动操作；已有订单或候补不会被取消。'); await this.running; }
  async resume() {
    if (!this.state.task || this.running) throw new Error('没有可继续的任务，或上一操作仍在结束');
    if (this.state.phase === 'complete') throw new Error('任务已完成，请新建任务');
    this.failures = 0; this.update('checking', '正在核对订单与当前时间。'); this.launch();
  }
  private launch() {
    this.controller = new AbortController(); const signal = this.controller.signal;
    this.running = this.run(signal).catch(e => {
      if (!signal.aborted) this.update('error', e instanceof Intervention ? e.message : '执行异常，已停止。请检查官网页面和网络后继续。');
    }).finally(() => { this.running = undefined; });
  }
  async waitForIdle() { await this.running; }
  private receipt(r: Receipt): boolean {
    if (r.kind === 'clear') return false;
    const phase: Phase = r.kind === 'unknown' ? 'paused' : r.kind;
    if (r.kind === 'complete') this.state.intent = undefined;
    this.update(phase, r.message); return true;
  }
  private async run(signal: AbortSignal) {
    const task = this.state.task!;
    try {
      const existing = await this.adapter.inspect(task, signal); signal.throwIfAborted();
      if (this.receipt(existing)) return;
      if (this.state.intent) { this.update('paused', '上次提交结果未确认。请人工核对官网普通订单与候补订单，再使用“已核对无订单”。'); return; }
      this.lastTick = this.now();
      while (!signal.aborted) {
        const now = this.now();
        if (now - this.lastTick > 90000 || now < this.lastTick - 5000) { this.update('paused', '检测到休眠或系统时间变化。请检查订单并点击继续。'); return; }
        this.lastTick = now;
        if (now >= beijing(task.endAt)) { this.update('stopped', '已到任务截止时间，停止尝试下单。'); return; }
        if (now < beijing(task.startAt)) {
          if (this.state.phase !== 'waiting') this.update('waiting', '等待设定的开始时间（北京时间）。', beijing(task.startAt));
          await this.delay(Math.min(1000, beijing(task.startAt) - now), signal); continue;
        }
        try {
          this.update('querying', task.autoSelect ? '已到起抢时间，正在自动选择直达高铁/动车二等座。' : '正在查询指定车次与席别。');
          const rows = await this.adapter.query(task, signal); signal.throwIfAborted();
          this.state.lastQueryAt = this.iso();
          const selection = choose(task, rows, this.now());
          if (selection) {
            if (task.mode === 'monitor') { this.update('paused', `发现${selection.kind === 'ticket' ? '现票' : '候补'}线索：${selection.candidates.map(c => c.train + ' ' + c.seat).join('、')}。${selection.candidates.some(c => c.price === undefined) ? '票价未知，预算尚未核实。' : ''}本次仅提醒，没有提交订单；请在官网核对并购票。`); return; }
            const recheck = await this.adapter.inspect(task, signal); signal.throwIfAborted();
            if (this.receipt(recheck)) return;
            // Inspect uses a separate page, leaving the current query/checkout untouched.
            await this.adapter.prepare(task, selection, signal); signal.throwIfAborted();
            if (this.now() >= beijing(task.endAt)) { this.update('stopped', '填写期间已到截止时间，没有提交订单。'); return; }
            if (task.dryRun) { this.update('paused', '演练完成：已填写页面，未点击提交。检查后请停止任务，关闭演练并重新开始。'); return; }
            // Durable write BEFORE any request that may create an order.
            this.state.intent = { id: randomUUID(), kind: selection.kind, at: this.iso() };
            this.update('submitting', selection.kind === 'ticket' ? '正在核对并提交车票订单。' : '正在核对并提交候补订单。');
            try {
              await this.adapter.commit(task, selection, signal); signal.throwIfAborted();
              const result = await this.adapter.inspect(task, signal); signal.throwIfAborted();
              if (!this.receipt(result)) this.update('paused', '已尝试提交，但官网尚未显示明确结果。请人工检查订单，不会自动重试。');
            } catch (e) {
              if (signal.aborted) return;
              try { if (this.receipt(await this.adapter.inspect(task, signal))) return; } catch { /* Keep the durable intent. */ }
              this.update(e instanceof Intervention && e.code === 'verification' ? 'verification' : 'paused', e instanceof Intervention ? e.message + '；提交记录已保留，继续前需核对订单。' : '提交结果不明，已暂停。请核对普通订单和候补订单。');
            }
            return;
          }
          this.failures = 0;
          this.update('querying', '暂时没有满足全部同行人的现票或可提交候补，30 秒后重查。', this.now() + 30000);
          await this.delay(30000, signal);
        } catch (e) {
          if (signal.aborted) return;
          if (e instanceof Intervention) { this.update(e.code === 'verification' ? 'verification' : 'paused', e.message); return; }
          const wait = Math.min(30000 * 2 ** this.failures++, 300000);
          if (this.failures >= 5) { this.update('error', '连续网络或页面错误，已停止重试。请检查浏览器后继续。'); return; }
          this.update('querying', `网络或页面暂时不可用，${wait / 1000} 秒后重试。`, this.now() + wait);
          await this.delay(wait, signal);
        }
      }
    } catch (e) {
      if (!signal.aborted) this.update(e instanceof Intervention && e.code === 'verification' ? 'verification' : 'paused', e instanceof Intervention ? e.message : '无法确认官网订单状态，请检查登录和网络后继续。');
    }
  }
  private async delay(ms: number, signal: AbortSignal) {
    const until = this.now() + ms;
    while (this.now() < until) {
      signal.throwIfAborted();
      await new Promise<void>(resolve => { const timer = setTimeout(done, Math.min(1000, until - this.now())); function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); } signal.addEventListener('abort', done, { once: true }); });
      signal.throwIfAborted();
      if (this.now() - this.lastTick > 90000 || this.now() < this.lastTick - 5000) throw new Intervention('unknown', '检测到休眠或时间变化，已暂停。请核对订单后继续。');
      this.lastTick = this.now();
    }
  }
  async resolveNoOrder(confirmed: boolean) {
    if (!confirmed || this.running || !this.state.task || !this.state.intent) throw new Error('请先停止任务并明确确认官网没有相关订单');
    const r = await this.adapter.inspect(this.state.task, new AbortController().signal);
    if (r.kind !== 'clear') { this.receipt(r); throw new Error('官网状态仍不允许清除提交记录'); }
    this.state.intent = undefined; this.update('stopped', '已人工确认且官网检查无订单，提交记录已解除。可以重新开始。');
  }
}
