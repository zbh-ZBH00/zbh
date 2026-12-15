import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { request } from 'node:http';
import { startServer } from '../src/server.js';
import { Engine } from '../src/engine.js';
import { FakeAdapter, MemoryStore, task } from './helpers.js';

test('本地 API：拒绝无令牌、跨站、伪造 Host、错误内容类型及未授权下单', async () => {
  const adapter = new FakeAdapter(), engine = new Engine(adapter, new MemoryStore());
  const app = await startServer({ engine, adapter, publicDir: resolve('public') });
  try {
    assert.equal((await fetch(app.origin + '/api/state')).status, 403);
    const headers = { 'X-Session-Token': app.token, 'Content-Type': 'application/json', Origin: app.origin };
    const state = await fetch(app.origin + '/api/state', { headers }); assert.equal(state.status, 200);
    assert.equal((await fetch(app.origin + '/api/state', { headers: { ...headers, Origin: 'https://evil.example' } })).status, 403);
    const forgedHost = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(app.origin + '/api/state', { headers: { ...headers, Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.end();
    });
    assert.equal(forgedHost, 403);
    assert.equal((await fetch(app.origin + '/api/task/start', { method: 'POST', headers, body: JSON.stringify({ task: task(), authorized: false }) })).status, 400);
    assert.equal((await fetch(app.origin + '/api/task/start', { method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' }, body: '{}' })).status, 400);
    assert.equal((await fetch(app.origin + '/api/task/start', { method: 'POST', headers: { 'X-Session-Token': app.token, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    const start = await fetch(app.origin + '/api/task/start', { method: 'POST', headers, body: JSON.stringify({ task: task({ dryRun: true }), authorized: true }) });
    assert.equal(start.status, 200); await engine.waitForIdle(); assert.equal(adapter.commits, 0);
    const html = await fetch(app.origin); assert.match(html.headers.get('content-security-policy')!, /frame-ancestors 'none'/); assert.match(await html.text(), /启程/);
    assert.equal((await fetch(app.origin + '/data/state.json')).status, 404);
  } finally { await engine.stop(); await app.close(); }
});
