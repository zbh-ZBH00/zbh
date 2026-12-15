import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BrowserContext } from 'playwright';
import { BrowserAdapter } from '../src/browser.js';
import { fixture } from './fixture.js';
import { task } from './helpers.js';

test('再次打开官网会恢复最小化窗口，并保留当前登录页面', { timeout: 30000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rail-window-'));
  const site = await fixture(task());
  const adapter = new BrowserAdapter(dir, { headless: false, baseURL: site.origin });
  try {
    await adapter.open();
    const context = (adapter as unknown as { context: BrowserContext }).context;
    const page = context.pages()[0]!;
    await page.goto(site.origin + '/otn/view/passengers.html');
    const session = await context.newCDPSession(page);
    const { windowId } = await session.send('Browser.getWindowForTarget');
    await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
    await adapter.open();
    assert.equal((await session.send('Browser.getWindowBounds', { windowId })).bounds.windowState, 'normal');
    assert.ok(page.url().endsWith('/otn/view/passengers.html'));
    await adapter.open(true);
    const login = context.pages().find(p => p.url().endsWith('/otn/resources/login.html'));
    assert.ok(login, '打开官网按钮直接显示登录页');
    assert.equal(login.context(), page.context(), '登录页和购票页共享同一专用会话');
    const count = context.pages().length;
    await adapter.open(true);
    assert.equal(context.pages().length, count, '重复点击复用登录标签，不打开更多窗口');
    assert.ok(page.url().endsWith('/otn/view/passengers.html'), '登录操作保留原页面');
    await session.detach();
  } finally { await adapter.close(); await site.close(); await rm(dir, { recursive: true, force: true }); }
});
