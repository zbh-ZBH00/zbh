import type { Candidate, RailwayAdapter, Receipt, Snapshot, Task } from '../src/domain.js';
import type { StateStore } from '../src/store.js';
export function task(overrides: Partial<Task> = {}): Task {
  const now = Date.now(); const iso = (n: number) => new Date(n + 8 * 3600000).toISOString().slice(0, 16);
  return { from: '北京南', to: '上海虹桥', date: iso(now + 86400000).slice(0, 10), trains: ['G101', 'G103'], seats: ['二等座', '一等座'], passengers: ['测试甲', '测试乙'], maxTotal: 1500, startAt: iso(now - 60000), endAt: iso(now + 3600000), waitlistUntil: iso(now + 86400000).slice(0, 10) + 'T23:00', waitlist: true, dryRun: false, ...overrides };
}
export function row(t: Task, changes: Partial<Candidate> = {}): Candidate { return { train: t.trains[0]!, seat: t.seats[0]!, from: t.from, to: t.to, date: t.date, available: 'many', rowId: 'ticket_test_1_2', ...changes }; }
export class MemoryStore implements StateStore {
  data?: Snapshot;
  read() { return this.data && structuredClone(this.data); }
  write(state: Snapshot) { this.data = structuredClone(state); }
}
export class FakeAdapter implements RailwayAdapter {
  inspections = 0; queries = 0; prepares = 0; commits = 0;
  receipt: Receipt = { kind: 'clear', message: 'clear' };
  async open() {} async close() {} async clearSession() {} async passengers() { return ['测试甲', '测试乙']; }
  async inspect(): Promise<Receipt> { this.inspections++; return this.receipt; }
  async query(t: Task): Promise<Candidate[]> { this.queries++; return [row(t)]; }
  async prepare() { this.prepares++; }
  async commit() { this.commits++; this.receipt = { kind: 'payment', message: '待支付，未自动付款' }; }
}
