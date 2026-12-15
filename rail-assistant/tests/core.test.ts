import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Engine } from '../src/engine.js';
import { FileStore } from '../src/store.js';
import { beijing, choose, Intervention, redact, validateTask } from '../src/domain.js';
import { verifyTotal, verifyJourney } from '../src/browser.js';
import { FakeAdapter, MemoryStore, task, row } from './helpers.js';

test('选择精确区间、日期，车次优先于席别，多人必须全部满足', () => {
  const t = task();
  const result = choose(t, [row(t, { from: '北京', available: 'many' }), row(t, { available: 1 }), row(t, { train: 'G103', seat: '二等座' }), row(t, { seat: '一等座' })]);
  assert.equal(result?.kind, 'ticket'); assert.equal(result?.candidates[0]?.train, 'G101'); assert.equal(result?.candidates[0]?.seat, '一等座');
});
test('无票时汇总允许的候补；禁止候补时不会自动扩大范围', () => {
  const t = task(); const rows = [row(t, { available: 1 }), row(t, { train: 'G103', available: 'waitlist' }), row(t, { train: 'G999', available: 'waitlist' })];
  assert.equal(choose(t, rows)?.candidates.length, 1); assert.equal(choose(t, rows)?.kind, 'waitlist');
  assert.equal(choose({ ...t, waitlist: false }, rows), undefined);
});
test('输入校验拒绝不存在的日期、重复人员、无座、非法金额及过期任务', () => {
  assert.equal(beijing('2026-09-25T08:00'), Date.parse('2026-09-25T00:00:00Z'));
  assert.throws(() => beijing('2026-02-30T12:00'));
  for (const change of [{ passengers: ['甲', '甲'] }, { seats: ['无座'] }, { maxTotal: -1 }, { maxTotal: 3.14159 }, { endAt: '2020-01-01T12:00' }]) assert.throws(() => validateTask({ ...task(), ...change }));
  assert.equal(validateTask(task()).from, '北京南');
});
test('票价未知或超限时停止；车次与同城不同车站不可混淆', () => {
  const t = task({ maxTotal: 100 }); assert.throws(() => verifyTotal(undefined, t)); assert.throws(() => verifyTotal(100.01, t)); verifyTotal(100, t);
  verifyJourney(`${t.date} G101次 北京南站 → 上海虹桥站`, t, 'G101');
  verifyJourney(`${t.date} 北京南 上海虹桥 G101 已支付`, t, 'G101');
  assert.throws(() => verifyJourney(`${t.date} G101次 新北京南站 → 上海虹桥站`, t, 'G101'));
  assert.throws(() => verifyJourney(`${t.date} G101次 北京南站 → 上海虹桥站`, { ...t, from: '北京' }, 'G101'));
  assert.throws(() => verifyJourney(`${t.date} G1010次 北京南站 → 上海虹桥站`, t, 'G101'));
});
test('普通下单前先持久化意图，待付款后停止查询与提交', async () => {
  const adapter = new FakeAdapter(), store = new MemoryStore(), engine = new Engine(adapter, store);
  const original = adapter.commit.bind(adapter);
  adapter.commit = async () => { assert.ok(store.data?.intent); await original(); };
  await engine.start(task()); await engine.waitForIdle();
  assert.equal(engine.state.phase, 'payment'); assert.equal(adapter.commits, 1); assert.equal(adapter.inspections, 3); assert.equal(adapter.queries, 1);
});
test('候补分支被提交，待预付款状态不会误标成候补生效', async () => {
  const adapter = new FakeAdapter(); adapter.query = async t => [row(t, { available: 'waitlist' })];
  const store = new MemoryStore(), engine = new Engine(adapter, store);
  await engine.start(task()); await engine.waitForIdle();
  assert.equal(engine.state.intent?.kind, 'waitlist'); assert.equal(engine.state.phase, 'payment');
});
test('演练仅填写，不创建提交意图，不触发提交', async () => {
  const adapter = new FakeAdapter(), engine = new Engine(adapter, new MemoryStore());
  await engine.start(task({ dryRun: true })); await engine.waitForIdle();
  assert.equal(adapter.prepares, 1); assert.equal(adapter.commits, 0); assert.equal(engine.state.phase, 'paused'); assert.equal(engine.state.intent, undefined);
});
test('已有待支付、候补、已支付或不明订单阻止新查询', async () => {
  for (const kind of ['payment', 'waitlisted', 'complete', 'unknown'] as const) {
    const adapter = new FakeAdapter(); adapter.receipt = { kind, message: kind };
    const engine = new Engine(adapter, new MemoryStore()); await engine.start(task()); await engine.waitForIdle();
    assert.equal(adapter.queries, 0); assert.equal(adapter.commits, 0);
  }
});
test('准备期间发现验证码时暂停，无提交记录', async () => {
  const adapter = new FakeAdapter(); adapter.prepare = async () => { throw new Intervention('verification', '需要验证'); };
  const engine = new Engine(adapter, new MemoryStore()); await engine.start(task()); await engine.waitForIdle();
  assert.equal(engine.state.phase, 'verification'); assert.equal(adapter.commits, 0); assert.equal(engine.state.intent, undefined);
});
test('提交超时核对订单，未能确认时重启和继续都不重复下单', async () => {
  const adapter = new FakeAdapter(); adapter.commit = async () => { adapter.commits++; throw new Error('timeout'); };
  const store = new MemoryStore(); const engine = new Engine(adapter, store);
  await engine.start(task()); await engine.waitForIdle();
  assert.equal(engine.state.phase, 'paused'); assert.ok(engine.state.intent); assert.equal(adapter.inspections, 3);
  const restarted = new Engine(adapter, store); assert.equal(restarted.state.phase, 'paused');
  await restarted.resume(); await restarted.waitForIdle(); assert.equal(adapter.commits, 1);
  await restarted.stop(); await assert.rejects(restarted.start(task()));
  await assert.rejects(restarted.resolveNoOrder(false)); await restarted.resolveNoOrder(true); assert.equal(restarted.state.intent, undefined);
});
test('提交已接受但响应丢失，可通过核对进入待支付，仍只提交一次', async () => {
  const adapter = new FakeAdapter(); adapter.commit = async () => { adapter.commits++; adapter.receipt = { kind: 'payment', message: '待支付' }; throw new Error('response lost'); };
  const engine = new Engine(adapter, new MemoryStore()); await engine.start(task()); await engine.waitForIdle();
  assert.equal(engine.state.phase, 'payment'); assert.equal(adapter.commits, 1);
});
test('暂停能中止准备中的任务，停止后不会执行提交', async () => {
  const adapter = new FakeAdapter(); let release: () => void = () => {}, entered: () => void = () => {};
  const barrier = new Promise<void>(resolve => { entered = resolve; });
  adapter.prepare = async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); };
  const engine = new Engine(adapter, new MemoryStore()); await engine.start(task()); await barrier;
  const stopped = engine.stop(); release(); await stopped;
  assert.equal(engine.state.phase, 'stopped'); assert.equal(adapter.commits, 0); assert.equal(engine.state.intent, undefined);
});
test('填写期间到达截止时间不会提交', async () => {
  let now = Date.now(); const adapter = new FakeAdapter(); adapter.prepare = async () => { now += 7200000; };
  const engine = new Engine(adapter, new MemoryStore(), () => now); await engine.start(task()); await engine.waitForIdle();
  assert.equal(engine.state.phase, 'stopped'); assert.equal(adapter.commits, 0);
});
test('运行中的任务不能被另一任务覆盖', async () => {
  const adapter = new FakeAdapter(); let release: () => void = () => {};
  adapter.inspect = async () => { await new Promise<void>(resolve => { release = resolve; }); return { kind: 'clear', message: '' }; };
  const engine = new Engine(adapter, new MemoryStore()); await engine.start(task()); await assert.rejects(engine.start(task()));
  const stopped = engine.stop(); release(); await stopped;
});
test('状态落盘并恢复；敏感数字不进入运行消息', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rail-state-'));
  try {
    const store = new FileStore(dir), adapter = new FakeAdapter(), engine = new Engine(adapter, store);
    await engine.start(task()); await engine.waitForIdle(); const saved = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')); assert.ok(saved.intent);
    const restarted = new Engine(adapter, new FileStore(dir)); assert.equal(restarted.state.phase, 'paused'); assert.equal(adapter.commits, 1);
    assert.equal(redact('证件 110101199001011234 手机 13800138000'), '证件 [证件已隐藏] 手机 [手机已隐藏]');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
