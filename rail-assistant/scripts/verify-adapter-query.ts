import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserAdapter } from '../src/browser.js';
import type { Task } from '../src/domain.js';
const dir = await mkdtemp(join(tmpdir(), 'rail-official-query-'));
const adapter = new BrowserAdapter(dir, { headless: true });
const tomorrow = new Date(Date.now() + 86400000 + 8 * 3600000).toISOString().slice(0, 10);
const task: Task = { from: '北京南', to: '上海虹桥', date: tomorrow, trains: ['G101', 'G103', 'G105', 'G531', 'G547'], seats: ['二等座', '一等座'], passengers: [], maxTotal: 1, startAt: tomorrow + 'T00:00', endAt: tomorrow + 'T01:00', waitlistUntil: tomorrow + 'T01:00', waitlist: false, dryRun: true };
const result: Record<string, unknown> = { checkedAt: new Date().toISOString(), loginVerified: false, finalSubmissionAttempted: false };
try { await adapter.open(); const offers = await adapter.query(task, new AbortController().signal); result.offers = offers; result.queryVerified = offers.length > 0; if (!offers.length) process.exitCode = 1; }
catch (e) { result.error = e instanceof Error ? e.message.split('\n')[0] : 'unknown'; process.exitCode = 1; }
finally { await adapter.close(); await rm(dir, { recursive: true, force: true }); await mkdir('test-results', { recursive: true }); await writeFile('test-results/adapter-query-check.json', JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2)); }
