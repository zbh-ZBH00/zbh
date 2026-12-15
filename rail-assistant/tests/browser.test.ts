import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { BrowserAdapter } from '../src/browser.js';
import { choose, Intervention } from '../src/domain.js';
import { Engine } from '../src/engine.js';
import { startServer } from '../src/server.js';
import { FakeAdapter, MemoryStore, task } from './helpers.js';
import { fixture } from './fixture.js';

test('Edge 模拟官网：现票完整流程、订单去重、人工付款后的状态核对', { timeout: 90000 }, async () => {
  const t = task({ seats: ['二等座'] }), f = await fixture(t), dir = await mkdtemp(join(tmpdir(), 'rail-browser-'));
  const adapter = new BrowserAdapter(dir, { headless: true, baseURL: f.origin });
  try {
    await adapter.open(); assert.deepEqual(await adapter.passengers(new AbortController().signal), t.passengers);
    const engine = new Engine(adapter, new MemoryStore()); await engine.start(t); await engine.waitForIdle();
    assert.equal(engine.state.phase, 'payment', engine.state.message); assert.equal(f.state.submitted, 1);
    await engine.resume(); await engine.waitForIdle(); assert.equal(f.state.submitted, 1);
    f.state.status = 'complete'; await engine.resume(); await engine.waitForIdle(); assert.equal(engine.state.phase, 'complete', engine.state.message);
  } finally { await adapter.close(); await f.close(); await rm(dir, { recursive: true, force: true }); }
});
test('Edge 模拟官网：候补完整流程及待支付到待兑现的区分', { timeout: 90000 }, async () => {
  const t = task({ seats: ['二等座'] }), f = await fixture(t), dir = await mkdtemp(join(tmpdir(), 'rail-hb-'));
  f.state.mode = 'waitlist'; const adapter = new BrowserAdapter(dir, { headless: true, baseURL: f.origin });
  try {
    await adapter.open(); const engine = new Engine(adapter, new MemoryStore()); await engine.start(t); await engine.waitForIdle();
    assert.equal(engine.state.phase, 'payment', engine.state.message); assert.equal(f.state.submitted, 1);
    f.state.status = 'waitlisted'; await engine.resume(); await engine.waitForIdle(); assert.equal(engine.state.phase, 'waitlisted', engine.state.message); assert.equal(f.state.submitted, 1);
  } finally { await adapter.close(); await f.close(); await rm(dir, { recursive: true, force: true }); }
});
test('Edge 模拟官网：金额超限、金额未展示、区间错误、验证码均不提交', { timeout: 90000 }, async () => {
  const t = task({ seats: ['二等座'] }), f = await fixture(t), dir = await mkdtemp(join(tmpdir(), 'rail-guards-'));
  const adapter = new BrowserAdapter(dir, { headless: true, baseURL: f.origin });
  try {
    await adapter.open(); const signal = new AbortController().signal;
    for (const kind of ['over', 'missing', 'route', 'verification', 'hbmissing']) {
      f.state.price = kind === 'over' ? 2000 : 200; f.state.hidePrice = kind === 'missing' || kind === 'hbmissing'; f.state.wrongRoute = kind === 'route'; f.state.mode = kind === 'hbmissing' ? 'waitlist' : 'ticket';
      if (kind === 'verification') { f.state.verification = true; await assert.rejects(adapter.inspect(t, signal), Intervention); f.state.verification = false; continue; }
      const candidates = await adapter.query(t, signal); const selection = choose(t, candidates); assert.ok(selection);
      await assert.rejects(adapter.prepare(t, selection, signal), Intervention); assert.equal(f.state.submitted, 0);
    }
  } finally { await adapter.close(); await f.close(); await rm(dir, { recursive: true, force: true }); }
});
test('中文界面：任务预览、明确授权、演练开始、暂停状态及窄屏布局', { timeout: 90000 }, async () => {
  const adapter = new FakeAdapter(), engine = new Engine(adapter, new MemoryStore());
  const app = await startServer({ engine, adapter, publicDir: resolve('public') });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1100 } }); const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(app.origin + '/advanced#' + app.token); await page.getByRole('button', { name: '读取乘车人' }).click();
    await page.locator('[name="from"]').fill('北京南'); await page.locator('[name="to"]').fill('上海虹桥'); await page.locator('[name="trains"]').fill('G101, G103'); await page.locator('[name="maxTotal"]').fill('1500');
    await page.getByLabel('测试甲', { exact: true }).check(); await page.getByLabel('测试乙', { exact: true }).check();
    await page.locator('#preview').click(); await page.locator('#review').waitFor({ state: 'visible' }); assert.equal(await page.locator('#start').isDisabled(), true);
    await page.locator('#authorize').check(); await page.locator('#start').click();
    await page.waitForFunction(() => document.querySelector('#phase')?.textContent === '已暂停'); assert.equal(adapter.commits, 0);
    await mkdir('test-results', { recursive: true }); await page.screenshot({ path: 'test-results/desktop.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: 'test-results/mobile.png', fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); assert.deepEqual(errors, []);
  } finally { await browser.close(); await engine.stop(); await app.close(); }
});
