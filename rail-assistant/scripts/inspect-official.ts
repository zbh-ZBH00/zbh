import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { paths, official, fillStation, readOffers } from '../src/browser.js';
import type { Task } from '../src/domain.js';

// Explicitly read-only smoke test: no login, passenger selection, booking, waitlist or order submission.
await mkdir('test-results', { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1360, height: 900 } });
const result: Record<string, unknown> = { checkedAt: new Date().toISOString(), finalSubmissionAttempted: false, loginVerified: false };
try {
  const response = await page.goto(official + paths.query, { waitUntil: 'load', timeout: 40000 });
  result.status = response?.status(); result.title = await page.title();
  const selectors = ['#fromStationText', '#toStationText', 'input#train_date', '#query_ticket', '#queryLeftTable', '#autoSubmit', '#hbSubmit'];
  result.controls = Object.fromEntries(await Promise.all(selectors.map(async s => [s, await page.locator(s).count()])));
  await fillStation(page, 'from', '北京南', new AbortController().signal);
  await fillStation(page, 'to', '上海虹桥', new AbortController().signal);
  result.stations = { fromText: await page.locator('#fromStationText').inputValue(), fromCode: await page.locator('#fromStation').inputValue(), toText: await page.locator('#toStationText').inputValue(), toCode: await page.locator('#toStation').inputValue() };
  const tomorrow = new Date(Date.now() + 86400000 + 8 * 3600000).toISOString().slice(0, 10);
  if (await page.locator('input#train_date').getAttribute('readonly') === null) await page.locator('input#train_date').fill(tomorrow);
  result.date = await page.locator('input#train_date').inputValue();
  const done = page.waitForResponse(r => /\/leftTicket\/query/.test(r.url()), { timeout: 20000 }).then(r => r.status(), () => null);
  await page.locator('#query_ticket').click(); result.queryStatus = await done;
  await page.waitForTimeout(1000); result.rowCount = await page.locator('#queryLeftTable tr[id^="ticket_"]').count();
  const trains = await page.locator('#queryLeftTable a.number').allInnerTexts();
  const queryTask: Task = { from: '北京南', to: '上海虹桥', date: tomorrow, trains: trains.map(t => t.trim()), seats: ['二等座', '一等座'], passengers: [], maxTotal: 1, startAt: tomorrow + 'T00:00', endAt: tomorrow + 'T01:00', waitlistUntil: tomorrow + 'T01:00', waitlist: false, dryRun: true };
  const offers = await readOffers(page, queryTask);
  result.offerCount = offers.length; result.sampleOffers = offers.slice(0, 3).map(({ train, seat, from, to, available }) => ({ train, seat, from, to, available }));
  result.queryVerified = Number(result.rowCount) > 0;
  if (!result.queryVerified) { result.blocker = '查询尚未返回车次列表，不能认定官网余票查询已经通过'; process.exitCode = 1; }
  await page.screenshot({ path: 'test-results/official-query.png', fullPage: true });
} catch (error) {
  result.error = error instanceof Error ? error.message.split('\n')[0] : 'unknown';
  process.exitCode = 1;
} finally { await writeFile('test-results/official-check.json', JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2)); await browser.close(); }
