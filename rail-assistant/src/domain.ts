export const seats = ['商务座', '一等座', '二等座', '软卧', '硬卧', '软座', '硬座'] as const;
export type Seat = typeof seats[number];
export type Phase = 'idle' | 'waiting' | 'checking' | 'querying' | 'submitting' | 'paused' | 'verification' | 'payment' | 'waitlisted' | 'complete' | 'stopped' | 'error';
export interface Task {
  mode?: 'monitor' | 'submit';
  departAfter?: string; departBefore?: string; arriveBy?: string;
  autoSelect?: boolean;
  from: string; to: string; date: string; trains: string[]; seats: Seat[];
  passengers: string[]; maxTotal: number; startAt: string; endAt: string;
  waitlistUntil: string; waitlist: boolean; dryRun: boolean;
}
export interface Candidate { train: string; seat: Seat; from: string; to: string; date: string; available: number | 'many' | 'waitlist'; rowId: string; departure?: string; arrival?: string; duration?: string; price?: number }
export interface Selection { kind: 'ticket' | 'waitlist'; candidates: Candidate[] }
export interface Receipt { kind: 'clear' | 'payment' | 'waitlisted' | 'complete' | 'unknown'; message: string }
export interface Snapshot {
  taskId?: string; lastQueryAt?: string;
  grant?: { id: string; at: string; action: 'monitor' | 'submit'; task: Task };
  version: 1; phase: Phase; message: string; task?: Task;
  intent?: { id: string; kind: Selection['kind']; at: string };
  nextAt?: string; updatedAt: string; events: { at: string; message: string }[];
}
export class Intervention extends Error {
  constructor(public code: 'verification' | 'layout' | 'rate' | 'price' | 'unknown' | 'cancelled', message: string) { super(message); }
}
export function beijing(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) throw new Error('时间格式应为 YYYY-MM-DDTHH:mm（北京时间）');
  const time = Date.parse(value + '+08:00');
  if (!Number.isFinite(time) || new Date(time + 8 * 3600000).toISOString().slice(0, value.length) !== value) throw new Error('日期或时间不存在');
  return time;
}
export function validateTask(input: unknown, now = Date.now()): Task {
  if (!input || typeof input !== 'object') throw new Error('缺少任务配置');
  const x = input as Record<string, unknown>;
  const str = (key: string, max = 60) => { const v = x[key]; if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error('请正确填写 ' + key); return v.trim(); };
  const list = (key: string, max: number): string[] => { const v = x[key]; if (!Array.isArray(v) || v.length < 1 || v.length > max || v.some(i => typeof i !== 'string' || !i.trim() || i.length > 50)) throw new Error('请正确填写 ' + key); const a = v.map(i => i.trim()); if (new Set(a).size !== a.length) throw new Error(key + ' 不能重复'); return a; };
  const from = str('from', 25), to = str('to', 25), date = str('date', 10);
  if (!/^[\p{Script=Han}A-Za-z· ]+$/u.test(from + to) || from === to) throw new Error('请填写不同的具体出发站和到达站');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('乘车日期无效');
  const day = beijing(date + 'T00:00');
  if (day + 86400000 <= now) throw new Error('乘车日期已过期');
  if (x.autoSelect !== undefined && typeof x.autoSelect !== 'boolean') throw new Error('自动选票设置无效');
  const autoSelect = x.autoSelect === true;
  const trains = autoSelect && Array.isArray(x.trains) && x.trains.length === 0 ? [] : list('trains', 20).map(v => v.toUpperCase());
  if (trains.some(t => !/^[GDCZTKYS]?\d{1,5}$/.test(t)) || new Set(trains).size !== trains.length) throw new Error('车次格式不正确或重复');
  const requestedSeats = list('seats', 5);
  if (requestedSeats.some(s => !(seats as readonly string[]).includes(s))) throw new Error('第一版仅支持列出的有座席别');
  if (autoSelect && (trains.length || requestedSeats.length !== 1 || requestedSeats[0] !== '二等座')) throw new Error('自动预约仅选择直达高铁/动车二等座');
  const passengers = list('passengers', 5);
  const maxTotal = x.maxTotal;
  if (typeof maxTotal !== 'number' || !Number.isFinite(maxTotal) || maxTotal <= 0 || maxTotal > 100000 || Math.round(maxTotal * 100) / 100 !== maxTotal) throw new Error('请输入有效的订单总金额上限（最多两位小数）');
  const startAt = str('startAt'), endAt = str('endAt'), waitlistUntil = str('waitlistUntil');
  if (beijing(endAt) <= Math.max(beijing(startAt), now) || beijing(endAt) > day + 86400000) throw new Error('截止时间须晚于开始时间和当前时间，且不晚于乘车日结束');
  if (typeof x.waitlist !== 'boolean' || typeof x.dryRun !== 'boolean') throw new Error('请确认运行模式和候补设置');
  if (beijing(waitlistUntil) < beijing(endAt) || beijing(waitlistUntil) > day + 86400000) throw new Error('候补截止时间须不早于任务截止时间，且不晚于乘车日结束');
  if (x.mode !== undefined && !['monitor','submit'].includes(String(x.mode))) throw new Error('动作授权无效');
  for (const key of ['departAfter','departBefore']) if (x[key] !== undefined && (typeof x[key] !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x[key]))) throw new Error('出发时间范围无效');
  if (x.departAfter && x.departBefore && String(x.departAfter) > String(x.departBefore)) throw new Error('出发时间范围顺序错误');
  if (x.arriveBy !== undefined && (typeof x.arriveBy !== 'string' || beijing(x.arriveBy) <= day)) throw new Error('最晚到达时间无效');
  return { from, to, date, trains, seats: requestedSeats as Seat[], passengers, maxTotal, startAt, endAt, waitlistUntil, waitlist: x.waitlist, dryRun: x.dryRun, ...(autoSelect ? { autoSelect: true } : {}), ...(x.mode ? { mode: x.mode as Task['mode'] } : {}), ...(x.departAfter ? { departAfter: String(x.departAfter) } : {}), ...(x.departBefore ? { departBefore: String(x.departBefore) } : {}), ...(x.arriveBy ? { arriveBy: String(x.arriveBy) } : {}) };
}
export function withinTime(task: Pick<Task,'date'|'departAfter'|'departBefore'|'arriveBy'>, row: Candidate): boolean {
  if (!task.departAfter && !task.departBefore && !task.arriveBy) return true;
  if (!row.departure || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.departure)) return false;
  if (task.departAfter && row.departure < task.departAfter || task.departBefore && row.departure > task.departBefore) return false;
  if (task.arriveBy) {
    if (!row.duration || !/^\d{1,3}:[0-5]\d$/.test(row.duration)) return false;
    const [h,m] = row.duration.split(':').map(Number);
    if (beijing(task.date + 'T' + row.departure) + (h! * 60 + m!) * 60000 > beijing(task.arriveBy)) return false;
  }
  return true;
}
export function choose(task: Task, rows: Candidate[], now = Date.now()): Selection | undefined {
  const minutes = (s?: string) => /^\d{1,2}:\d{2}$/.test(s ?? '') ? Number(s!.split(':')[0]) * 60 + Number(s!.split(':')[1]) : Infinity;
  const ranked = rows.filter(r => r.from === task.from && r.to === task.to && r.date === task.date && (task.autoSelect ? /^[GDC]\d{1,5}$/.test(r.train) : task.trains.includes(r.train)) && task.seats.includes(r.seat))
    .filter(r => withinTime(task, r))
    .filter(r => r.price === undefined || Math.round(r.price * task.passengers.length * 100) <= Math.round(task.maxTotal * 100))
    .filter(r => !task.autoSelect || ((!r.departure || beijing(r.date + 'T' + r.departure) > now + 20 * 60000) && (r.price === undefined || Math.round(r.price * task.passengers.length * 100) <= Math.round(task.maxTotal * 100))))
    .sort((a, b) => task.autoSelect ? (minutes(a.duration) - minutes(b.duration) || minutes(a.departure) - minutes(b.departure) || a.train.localeCompare(b.train)) : task.trains.indexOf(a.train) - task.trains.indexOf(b.train) || task.seats.indexOf(a.seat) - task.seats.indexOf(b.seat));
  const direct = ranked.find(r => r.available === 'many' || (typeof r.available === 'number' && r.available >= task.passengers.length));
  if (direct) return { kind: 'ticket', candidates: [direct] };
  const waiting = ranked.filter(r => r.available === 'waitlist');
  if (task.waitlist && waiting.length) return { kind: 'waitlist', candidates: task.autoSelect ? waiting.slice(0, 1) : waiting };
}
export function redact(message: string): string { return message.replace(/\b\d{17}[\dXx]\b/g, '[证件已隐藏]').replace(/\b1[3-9]\d{9}\b/g, '[手机已隐藏]'); }
export interface RailwayAdapter {
  saleTime?(trip: { from: string; to: string; date: string }, signal: AbortSignal): Promise<SaleTime>;
  discover?(trip: { from: string; to: string; date: string }, signal: AbortSignal): Promise<Candidate[]>;
  waitForLogin?(signal: AbortSignal): Promise<void>;
  open(login?: boolean): Promise<void>;
  passengers(signal: AbortSignal): Promise<string[]>;
  inspect(task: Task, signal: AbortSignal): Promise<Receipt>;
  query(task: Task, signal: AbortSignal): Promise<Candidate[]>;
  prepare(task: Task, selection: Selection, signal: AbortSignal): Promise<void>;
  commit(task: Task, selection: Selection, signal: AbortSignal): Promise<void>;
  clearSession(): Promise<void>;
  close(): Promise<void>;
}
export interface SaleTime { startAt?: string; message: string; checkedAt: string; source: string }
