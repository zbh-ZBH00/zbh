import { chromium, type BrowserContext, type Page, type Locator } from 'playwright';
import { mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { deriveSaleTime, saleSource } from './sale.js';
import { beijing, Intervention, type Candidate, type RailwayAdapter, type Receipt, type Seat, type Selection, type Task, type SaleTime } from './domain.js';

export const official = 'https://kyfw.12306.cn';
export const paths = {
  query: '/otn/leftTicket/init', passengers: '/otn/view/passengers.html',
  orders: '/otn/view/train_order.html', waitOrders: '/otn/view/lineUp_order.html'
};
const seatIds: Record<Seat, string> = { '商务座': 'SWZ_', '一等座': 'ZY_', '二等座': 'ZE_', '软卧': 'RW_', '硬卧': 'YW_', '软座': 'RZ_', '硬座': 'YZ_' };
const seatCodes: Record<Seat, string> = { '商务座': '9', '一等座': 'M', '二等座': 'O', '软卧': '4', '硬卧': '3', '软座': '2', '硬座': '1' };
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const dateText = (s: string) => s.replace(/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?/g, (_, y, m, d) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
export function yuan(text: string): number | undefined {
  const m = text.replace(/,/g, '').match(/(?:[¥￥]\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*元)/);
  const value = m ? Number(m[1] ?? m[2]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : undefined;
}
export function verifyTotal(total: number | undefined, task: Task) {
  if (total === undefined || !Number.isFinite(total) || total <= 0) throw new Intervention('price', '官网当前页面未显示可核实的订单总金额，已暂停。请在浏览器中核对并手动完成本次订单。');
  if (Math.round(total * 100) > Math.round(task.maxTotal * 100)) throw new Intervention('price', `订单金额 ¥${total.toFixed(2)} 超过设定上限 ¥${task.maxTotal.toFixed(2)}，未继续提交。`);
}
export function verifyJourney(text: string, task: Task, train: string) {
  const normalized = dateText(text);
  if (!normalized.includes(task.date) || !new RegExp(`(^|[^A-Z0-9])${escape(train)}(次|[^A-Z0-9]|$)`).test(normalized)) throw new Intervention('layout', '页面日期或车次与任务不一致，已暂停。');
  // A station must end at a separator or the explicit “站” suffix, not 北京南 vs 北京.
  const from = new RegExp(String.raw`(?:^|[^\p{Script=Han}A-Za-z])${escape(task.from)}(?:站|[\s（(→—-])`, 'u').exec(normalized);
  const to = new RegExp(String.raw`(?:^|[^\p{Script=Han}A-Za-z])${escape(task.to)}(?:站|[\s（()）]|$)`, 'u').exec(normalized);
  if (!from || !to || from.index >= to.index) throw new Intervention('layout', '无法准确确认出发站和到达站顺序，已暂停。');
}

export async function fillStation(page: Page, side: 'from' | 'to', value: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const field = page.locator(`#${side}StationText`);
  await page.locator('#query_ticket:not(.btn-disabled)').waitFor({ state: 'visible', timeout: 15000 });
  await field.click();
  await field.fill(value);
  // This legacy widget listens to keyup, not input; select its real suggestion to set the station code.
  await field.press('Space'); await field.press('Backspace');
  const suggestion = page.locator('#panel_cities').getByText(value, { exact: true }).filter({ visible: true });
  try { await suggestion.waitFor({ state: 'visible', timeout: 6000 }); }
  catch { throw new Intervention('layout', `官网未提供唯一的“${value}”车站选项，请手动核对车站后继续。`); }
  signal.throwIfAborted(); await suggestion.click(); await field.press('Tab');
  if ((await field.inputValue()).trim() !== value || !/^[A-Z]{3}$/.test(await page.locator(`#${side}Station`).inputValue())) throw new Intervention('layout', `官网未正确选中“${value}”，已暂停。`);
}

export async function readOffers(page: Page, task: Task): Promise<Candidate[]> {
  return page.locator('#queryLeftTable tr[id^="ticket_"]').evaluateAll((nodes, args) => {
    const results: Candidate[] = [];
    for (const row of nodes) {
      const number = row.querySelector('a.number');
      const train = number?.textContent?.trim() ?? '';
      const stations = Array.from(row.querySelectorAll('.cdz strong')).map(e => e.getAttribute('title')?.trim() || (e.textContent || '').replace(/^[始终过]/, '').trim());
      if (stations.length !== 2 || args.task.trains.length && !args.task.trains.includes(train)) continue;
      for (const seat of args.task.seats) {
        const cell = row.querySelector<HTMLElement>(`td[id^="${args.ids[seat]}"]`);
        if (!cell || !cell.getClientRects().length) continue;
        const text = cell.innerText.trim();
        let available: Candidate['available'] | undefined;
        if (/^有(?:\s|折|$)/.test(text)) available = 'many';
        else if (/^\d+(?:\s|折|$)/.test(text)) available = parseInt(text, 10);
        else if (text.startsWith('候补') && cell.getAttribute('ifalow_maxlength') !== '0') available = 'waitlist';
        const priceText = cell.getAttribute('aria-label') ?? '';
        const prices = Array.from(priceText.matchAll(/(?:[¥￥]\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*元)/g)).map(m => Number(m[1] ?? m[2])).filter(n => n > 0);
        const times = Array.from(row.querySelectorAll('.cds strong')).map(e => e.textContent?.trim() ?? '');
        const duration = row.querySelector('.ls strong')?.textContent?.trim();
        if (available !== undefined) results.push({ train, seat, from: stations[0]!, to: stations[1]!, date: args.task.date, available, rowId: row.id, departure: times[0], arrival: times[1], duration, price: prices.length ? Math.max(...prices) : undefined });
      }
    }
    return results;
  }, { task, ids: seatIds });
}

export class BrowserAdapter implements RailwayAdapter {
  private context?: BrowserContext;
  private main?: Page;
  private audit?: Page;
  private loginPage?: Page;
  private prepared?: { selection: Selection; task: Task; at: number };
  private readonly profile: string;
  constructor(dataDir: string, private options: { headless?: boolean; baseURL?: string } = {}) { this.profile = resolve(dataDir, 'edge-profile'); }
  private get base() { return this.options.baseURL ?? official; }
  private async showWindow(target = this.main) {
    if (!target || !this.context) return;
    if (!this.options.headless) {
      const session = await this.context.newCDPSession(target);
      try {
        const { windowId } = await session.send('Browser.getWindowForTarget');
        await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
        await session.send('Browser.setWindowBounds', { windowId, bounds: { left: 60, top: 60, width: 1280, height: 860 } });
      } finally { await session.detach(); }
    }
    await target.bringToFront();
    if (!this.options.headless && process.platform === 'win32') {
      const marker = 'RailLogin-' + randomUUID();
      const title = await target.title();
      const root = fileURLToPath(new URL(import.meta.url.includes('/dist/') ? '../..' : '..', import.meta.url));
      await target.evaluate(value => { document.title = value; }, marker);
      try {
        const { stdout } = await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolve(root, 'scripts/show-browser-window.ps1'), '-WindowMarker', marker], { windowsHide: true, timeout: 10000 });
        if (stdout.trim() === 'missing') throw new Intervention('layout', '未找到当前桌面可见的官网窗口。请退出助手，再从自己的 Windows 桌面双击 start.cmd。');
      } finally { await target.evaluate(({ marker, title }) => { if (document.title === marker) document.title = title; }, { marker, title }).catch(() => {}); }
    }
  }
  private async showLogin() {
    if (!this.context) return;
    if (!this.loginPage || this.loginPage.isClosed()) {
      this.loginPage = await this.context.newPage();
      await this.loginPage.goto(this.base + '/otn/resources/login.html', { waitUntil: 'domcontentloaded' });
    } else if (!this.loginPage.url().includes('/otn/')) {
      await this.loginPage.goto(this.base + '/otn/resources/login.html', { waitUntil: 'domcontentloaded' });
    }
    await this.showWindow(this.loginPage);
  }
  async open(login = false) {
    if (this.context && this.main && !this.main.isClosed()) { if (login) await this.showLogin(); else await this.showWindow(); return; }
    if (this.context) await this.context.close();
    await mkdir(this.profile, { recursive: true });
    this.context = await chromium.launchPersistentContext(this.profile, { channel: 'msedge', headless: this.options.headless ?? false, viewport: { width: 1360, height: 900 }, acceptDownloads: false, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    this.context.setDefaultTimeout(10000); this.context.setDefaultNavigationTimeout(25000);
    this.main = this.context.pages()[0] ?? await this.context.newPage();
    this.context.on('close', () => { this.context = undefined; this.main = undefined; this.audit = undefined; this.loginPage = undefined; this.prepared = undefined; });
    await this.main.goto(this.base + paths.query, { waitUntil: 'domcontentloaded' });
    if (login) await this.showLogin(); else await this.showWindow();
  }
  private async page(audit = false) {
    if (!this.context || !this.main || this.main.isClosed()) throw new Intervention('verification', '请先打开专用浏览器，并在 12306 官网完成登录。');
    if (!audit) return this.main;
    if (!this.audit || this.audit.isClosed()) this.audit = await this.context.newPage();
    return this.audit;
  }
  async close() { await this.context?.close(); }
  async waitForLogin(signal: AbortSignal) {
    if (!this.loginPage) throw new Intervention('verification', '请先打开官网登录。');
    const until = Date.now() + 15 * 60000;
    while (Date.now() < until) {
      signal.throwIfAborted();
      const page = this.loginPage;
      if (!page || page.isClosed()) throw new Intervention('verification', '登录窗口已关闭，点击“重新选票”即可继续。');
      if (page.url().startsWith(this.base + '/otn/') && !/login|passport/i.test(new URL(page.url()).pathname)) return;
      await new Promise<void>(resolve => { const timer = setTimeout(done, 1000); function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); } signal.addEventListener('abort', done, { once: true }); });
    }
    throw new Intervention('verification', '登录等待已结束，点击“重新选票”可再次登录。');
  }
  async discover(trip: { from: string; to: string; date: string }, signal: AbortSignal) {
    const task: Task = { ...trip, trains: [], seats: ['二等座', '一等座', '硬座', '硬卧', '软卧'], passengers: [], maxTotal: 1, startAt: trip.date + 'T00:00', endAt: trip.date + 'T23:59', waitlistUntil: trip.date + 'T23:59', waitlist: true, dryRun: true };
    return this.query(task, signal);
  }
  async saleTime(trip: { from: string; to: string; date: string }, signal: AbortSignal): Promise<SaleTime> {
    if (!this.context) throw new Intervention('verification', '请先登录。');
    const page = await this.context.newPage();
    const fallback = () => ({ checkedAt: new Date().toISOString(), source: saleSource, message: '未能自动读取官网起售时间，请补填开抢时间（北京时间）。' });
    try {
      signal.throwIfAborted();
      const base = this.options.baseURL ?? 'https://hzfw.12306.cn';
      await page.goto(base + '/zgzfw/resources/web/qssjcx.html', { waitUntil: 'domcontentloaded' });
      const station = page.locator('#fromStationText');
      await station.click(); await station.fill(trip.from); await station.press('Space'); await station.press('Backspace');
      const suggestion = page.locator('#panel_cities').getByText(trip.from, { exact: true });
      await suggestion.click();
      if ((await station.inputValue()).trim() !== trip.from) return fallback();
      signal.throwIfAborted(); await page.locator('#btn-search').click();
      const row = page.locator('#result-ticket-list tr').filter({ has: page.getByRole('cell', { name: trip.from, exact: true }) });
      await row.waitFor({ state: 'visible', timeout: 12000 });
      const time = (await row.locator('td').nth(2).innerText()).match(/^(\d{2}:\d{2})起售$/)?.[1];
      if (!time) return fallback();
      await page.goto(base + '/zgzfw/resources/h5/qssjcx-h5.html', { waitUntil: 'domcontentloaded' });
      await page.getByText(/互联网\/手机及电话订票.*售至/).waitFor({ state: 'visible', timeout: 12000 });
      signal.throwIfAborted();
      return deriveSaleTime(trip.date, time, await page.locator('body').innerText());
    } catch (e) { signal.throwIfAborted(); return fallback(); }
    finally { await page.close().catch(() => {}); }
  }
  async clearSession() { await this.close(); await rm(this.profile, { recursive: true, force: true }); }
  private async guard(page: Page, signal: AbortSignal) {
    signal.throwIfAborted();
    if (new URL(page.url()).origin !== this.base) throw new Intervention('layout', '当前页面不在预期的 12306 官网，已暂停。');
    const body = await page.locator('body').innerText();
    if (/操作频率过快|操作过于频繁|访问过于频繁/.test(body)) throw new Intervention('rate', '官网提示操作频繁，已暂停。请稍后手动继续。');
    if (/系统繁忙|查询失败|网络异常/.test(body)) throw new Intervention('unknown', '官网提示系统或查询异常，已暂停，不能将当前页面视为最新结果。');
    for (const selector of ['#J-login:visible', '#login:visible input[type="password"]', '#loginForm:visible']) {
      if (await page.locator(selector).count()) throw new Intervention('verification', '请在官网完成登录或验证，再回到助手点击继续。');
    }
    for (const widget of await page.locator('#slide_passcode:visible, .nc-container:visible').all()) {
      if (!/验证通过/.test(await widget.innerText())) throw new Intervention('verification', '官网要求滑块或验证码验证，请手动完成后继续。');
    }
    if (/\/passport\b|\/login\//.test(page.url()) || /请完成身份核验|人证一致性核验未通过|登录已失效|请重新登录/.test(body)) throw new Intervention('verification', '登录或身份核验需要人工处理，请在官网完成后继续。');
    signal.throwIfAborted();
  }
  private async required(locator: Locator, message: string) {
    if (await locator.count() !== 1 || !await locator.isVisible()) throw new Intervention('layout', message);
    return locator;
  }
  private async click(page: Page, locator: Locator, signal: AbortSignal) { await this.guard(page, signal); await (await this.required(locator, '当前页面控件缺失或不唯一，请在官网手动处理。')).click(); signal.throwIfAborted(); }
  private async goto(page: Page, path: string, signal: AbortSignal) { signal.throwIfAborted(); await page.goto(this.base + path, { waitUntil: 'domcontentloaded' }); await this.guard(page, signal); }
  async passengers(signal: AbortSignal) {
    const page = await this.page(true); await this.goto(page, paths.passengers, signal);
    try { await page.locator('#content_list .name-yichu').first().waitFor({ state: 'visible', timeout: 12000 }); } catch { await this.guard(page, signal); throw new Intervention('verification', '未读取到乘车人。请完成登录，并在官网“乘车人”中添加、核验普通成人乘车人后重试。'); }
    const names = await page.locator('#content_list .name-yichu').evaluateAll(nodes => nodes.filter(n => (n as HTMLElement).getClientRects().length).map(n => (n.getAttribute('title') || n.textContent || '').trim()));
    if (!names.length || new Set(names).size !== names.length) throw new Intervention('layout', '乘车人为空或存在同名乘车人，第一版需在官网人工处理。');
    return names;
  }
  private async loaded(page: Page, selector: string, signal: AbortSignal) {
    try { await page.locator(selector).waitFor({ state: 'visible', timeout: 12000 }); await page.waitForFunction(s => Boolean(document.querySelector<HTMLElement>(s)?.innerText.trim()), selector, { timeout: 12000 }); }
    catch { await this.guard(page, signal); throw new Intervention('unknown', '订单列表未完整加载，无法排除重复订单。请检查登录或刷新官网后继续。'); }
    await this.guard(page, signal);
    return page.locator(selector);
  }
  private async tab(page: Page, name: string, signal: AbortSignal) {
    const link = page.getByText(name, { exact: true }).filter({ visible: true });
    await this.click(page, link, signal);
  }
  private async previousDOM(page: Page, selector: string) {
    return page.locator(selector).evaluateHandle(el => ({ el, children: Array.from(el.childNodes) }));
  }
  private async changedDOM(page: Page, previous: Awaited<ReturnType<BrowserAdapter['previousDOM']>>) {
    try {
      await page.waitForFunction(prior => !prior.el.isConnected || prior.children.some(node => !node.isConnected) || prior.children.length === 0 && prior.el.childNodes.length > 0, previous, { timeout: 10000 });
    } catch { throw new Intervention('unknown', '官网结果列表没有刷新，已暂停，避免使用上一次查询结果。'); }
    finally { await previous.dispose(); }
  }
  private matches(text: string, task: Task) {
    const trains = task.autoSelect ? text.match(/\b[GDC]\d{1,5}\b/g) ?? [] : task.trains;
    return trains.some(train => { try { verifyJourney(text, task, train); return true; } catch { return false; } });
  }
  async inspect(task: Task, signal: AbortSignal): Promise<Receipt> {
    const page = await this.page(true);
    await this.goto(page, paths.orders, signal);
    await this.tab(page, '未完成订单', signal);
    const pending = await this.loaded(page, '#not_complete', signal);
    const pendingText = await pending.innerText();
    if (/排队|出票中/.test(pendingText) || await page.locator('#paiduizhong:visible').count()) return { kind: 'unknown', message: '官网订单仍在排队或出票，已暂停新订单提交。请稍后点击“核对 / 继续”。' };
    if (/支付|待付款/.test(pendingText) && !/您没有/.test(pendingText)) return { kind: 'payment', message: '检测到未支付普通订单，已停止购票操作。请在官网核对并支付。' };
    if (!/您没有.*(?:订单|车票)|暂无.*订单/.test(pendingText)) return { kind: 'unknown', message: '普通未完成订单页面未给出明确的空列表，需人工核对。' };
    await this.tab(page, '未出行订单', signal);
    await this.loaded(page, '#not_travel', signal);
    // Use travel-date search mode when present; set a wide booking-date window otherwise.
    const mode = page.locator('#chuxunType');
    if (await mode.isVisible()) {
      await this.click(page, mode, signal);
      await this.click(page, page.getByText('按乘车日期查询', { exact: true }).filter({ visible: true }), signal);
    }
    for (const selector of ['#noTripFromDate', '#noTripToDate']) {
      const field = page.locator(selector); if (await field.count()) await this.setDate(page, field, task.date, signal);
    }
    if (await page.locator('#searchNoTrip').count()) {
      const previous = await this.previousDOM(page, '#not_travel');
      const fresh = page.waitForResponse(r => {
        const data = new URLSearchParams(r.request().postData() ?? '');
        return r.url().split('?')[0]!.endsWith('/queryOrder/queryMyOrder') && data.get('queryStartDate') === task.date && data.get('queryEndDate') === task.date && data.get('queryType') === '2';
      }, { timeout: 15000 }).then(async r => !await r.finished() && r.ok(), () => false);
      await this.click(page, page.locator('#searchNoTrip'), signal);
      if (!await fresh) { await previous.dispose(); throw new Intervention('unknown', '未确认按乘车日期查询的最新订单结果，已暂停。'); }
      await this.changedDOM(page, previous);
    }
    const paid = await this.loaded(page, '#not_travel', signal);
    const paidItems = await paid.locator('.order-item').all();
    for (const item of paidItems) {
      const text = await item.innerText();
      if (!this.matches(text, task)) {
        if (dateText(text).includes(task.date) && task.passengers.some(n => text.includes(n))) return { kind: 'unknown', message: '发现同行人在同一天的已有车票，但无法排除行程重叠。请人工核对。' };
        continue;
      }
      if (task.passengers.every(n => text.includes(n)) && /已出票/.test(text)) return { kind: 'complete', message: '官网发现同一行程明确已出票的车票，已结束尝试。请在官网核对席别及乘车人。' };
      if (/已支付|交易成功/.test(text)) return { kind: 'unknown', message: '发现已支付或交易成功记录，但未读到明确出票状态。已停止新提交，请在官网核对车票。' };
      return { kind: 'unknown', message: '发现同日期、区间及车次的已有车票，已暂停以避免重复购票。请在官网核对乘车人和票务状态。' };
    }
    if (!paidItems.length && !/您没有|暂无.*订单/.test(await paid.innerText())) return { kind: 'unknown', message: '无法确认未出行订单列表，已暂停。' };
    if (await page.locator('#J-Trip a').filter({ hasText: /^下一页$|^2$/ }).filter({ visible: true }).count()) return { kind: 'unknown', message: '已有订单超过一页，请先人工核对全部订单。' };
    await this.goto(page, paths.waitOrders, signal);
    const waitingPay = await this.loaded(page, '#J-order-payment', signal);
    const wp = await waitingPay.innerText();
    if (/排队/.test(wp)) return { kind: 'unknown', message: '候补需求正在排队，已暂停新订单提交。请稍后核对。' };
    if (/去支付|立即支付|待支付|待付款/.test(wp) && !/您没有|暂无/.test(wp)) return { kind: 'payment', message: '检测到待支付候补订单。请在官网支付预付款，支付后候补才生效。' };
    if (!/您没有|暂无|无待支付|没有待支付/.test(wp)) return { kind: 'unknown', message: '无法确认候补待支付列表，已暂停。' };
    await this.tab(page, '待兑现订单', signal);
    const active = await this.loaded(page, '#J-order-check', signal);
    const items = await active.locator('.order-item').all();
    for (const item of items) {
      const text = await item.innerText();
      if (this.matches(text, task)) return { kind: 'waitlisted', message: '发现同一出行需求的有效候补，已停止新订单提交，由 12306 继续兑现。可点击“核对 / 继续”检查结果。' };
      // Some current templates display only the first alternative; an unrelated card is not proof of no overlap.
      return { kind: 'unknown', message: '存在其他有效候补，页面可能折叠备选车次。请人工核对全部需求，避免重复下单。' };
    }
    if (!/您没有|暂无|没有.*订单/.test(await active.innerText())) return { kind: 'unknown', message: '候补列表状态无法确认，已暂停。' };
    return { kind: 'clear', message: '未发现阻止本次购票的已有订单。' };
  }
  private async setDate(page: Page, field: Locator, value: string, signal: AbortSignal) {
    await this.guard(page, signal);
    if (await field.getAttribute('readonly') !== null) throw new Intervention('layout', '官网日期控件当前不可直接填写，请手动设置日期后重试。');
    await field.fill(value); await field.press('Tab');
  }
  private async station(page: Page, name: 'from' | 'to', value: string, signal: AbortSignal) {
    await this.guard(page, signal); await fillStation(page, name, value, signal);
  }
  async query(task: Task, signal: AbortSignal) {
    const page = await this.page(); this.prepared = undefined;
    if (!page.url().includes(paths.query)) await this.goto(page, paths.query, signal);
    await this.guard(page, signal);
    // Do not combine official auto-query/submit with our scheduler.
    for (const id of ['autoSubmit', 'auto_query', 'autoQuery', 'partSubmit']) {
      const el = page.locator(`input#${id}`); if (await el.count() && await el.isChecked()) { await this.guard(page, signal); await el.uncheck(); }
    }
    const queryButton = page.locator('#query_ticket');
    if ((await queryButton.innerText()).includes('停止')) { await this.click(page, queryButton, signal); }
    await this.station(page, 'from', task.from, signal); await this.station(page, 'to', task.to, signal);
    await this.setDate(page, page.locator('input#train_date'), task.date, signal);
    await this.guard(page, signal);
    if ((await page.locator('input#train_date').inputValue()).slice(0, 10) !== task.date) throw new Intervention('layout', '官网未接受所选乘车日期，请检查预售范围。');
    // Observe completion of the website's own query; never call its private API ourselves.
    // Attach rejection handling immediately, even if clicking itself throws.
    const previous = await this.previousDOM(page, '#queryLeftTable');
    const response = page.waitForResponse(r => /\/leftTicket\/query/.test(r.url()) && r.request().method() === 'GET', { timeout: 20000 }).then(async r => !await r.finished() && r.ok(), () => false);
    await this.click(page, queryButton, signal);
    if (!await response) { await previous.dispose(); await this.guard(page, signal); throw new Error('query did not finish'); }
    await this.changedDOM(page, previous); await this.guard(page, signal);
    if ((await queryButton.innerText()).includes('停止')) { await this.click(page, queryButton, signal); }
    if (!await page.locator('#queryLeftTable').count()) throw new Intervention('layout', '查询结果结构变化，已暂停。');
    return readOffers(page, task);
  }
  private async selectPassengers(page: Page, task: Task, kind: Selection['kind'], signal: AbortSignal) {
    const root = page.locator(kind === 'ticket' ? '#normal_passenger_id' : '#passenge_list');
    try { await root.waitFor({ state: 'visible', timeout: 12000 }); } catch { await this.guard(page, signal); throw new Intervention('layout', '乘车人选择区域不可用，需在官网手动处理。'); }
    const expand = page.locator('#order_toggle:visible'); if (kind === 'waitlist' && await expand.count() && /展开/.test(await expand.innerText())) await this.click(page, expand, signal);
    for (const box of await root.locator('input[type="checkbox"]:checked').all()) {
      await this.guard(page, signal);
      const parentLabel = box.locator('xpath=ancestor::label[1]');
      if (await parentLabel.count()) await parentLabel.click(); else await box.uncheck();
      if (await box.isChecked()) throw new Intervention('layout', '无法取消官网已有的乘车人选择，请手动处理。');
    }
    for (const name of task.passengers) {
      const labels = root.locator('label').filter({ hasText: new RegExp(`^\\s*${escape(name)}\\s*$`) });
      const title = root.locator('label').filter({ has: page.locator('input[type="checkbox"]') });
      let label: Locator | undefined;
      if (await labels.count() === 1) label = labels;
      else { for (const item of await title.all()) { if (await item.getAttribute('title') === name) { if (label) throw new Intervention('layout', '存在同名乘车人，需人工选择。'); label = item; } } }
      if (!label || !await label.isVisible()) throw new Intervention('layout', '所选普通成人乘车人未在当前页面唯一匹配，请在官网核对。');
      // Clicking the visible label also supports the site's iCheck-skinned checkboxes.
      await this.click(page, label, signal);
    }
    const checked = root.locator('input[type="checkbox"]:checked');
    if (await checked.count() !== task.passengers.length) throw new Intervention('layout', '已选乘车人数与任务不一致，已暂停。');
  }
  async prepare(task: Task, selection: Selection, signal: AbortSignal) {
    const page = await this.page(); await this.guard(page, signal);
    const current = await readOffers(page, task);
    for (const c of selection.candidates) if (!current.some(r => r.rowId === c.rowId && r.seat === c.seat && r.train === c.train && r.from === task.from && r.to === task.to && (selection.kind === 'waitlist' ? r.available === 'waitlist' : r.available === 'many' || typeof r.available === 'number' && r.available >= task.passengers.length))) throw new Intervention('layout', '当前余票已发生变化，请继续任务重新查询。');
    if (selection.kind === 'ticket') {
      const candidate = selection.candidates[0]!;
      const row = page.locator('#queryLeftTable tr').filter({ has: page.locator('a.number', { hasText: new RegExp(`^${escape(candidate.train)}$`) }) });
      await this.click(page, row.getByRole('link', { name: /^预订$/ }), signal);
      await this.selectPassengers(page, task, 'ticket', signal);
      const selectors = page.locator('select[id^="seatType_"]');
      if (await selectors.count() !== task.passengers.length) throw new Intervention('layout', '席别选择控件数量不一致，请在官网核对。');
      for (const select of await selectors.all()) { await this.guard(page, signal); await select.selectOption(seatCodes[candidate.seat]); }
      for (const type of await page.locator('select[id^="ticketType_"]').all()) { await this.guard(page, signal); await type.selectOption('1'); }
    } else {
      if (await page.locator('.cart-tlist li').count()) throw new Intervention('layout', '官网候补购物车中已有内容，请人工清空后再继续。');
      for (const c of selection.candidates) {
        const cell = page.locator(`#${c.rowId} td[id^="${seatIds[c.seat]}"]`);
        await this.click(page, cell, signal);
      }
      if (await page.locator('.cart-tlist li').count() !== selection.candidates.length) throw new Intervention('layout', '候补购物车数量与任务不一致，可能达到官网限制，已暂停。');
      await this.click(page, page.locator('#hbSubmit'), signal);
      await this.selectPassengers(page, task, 'waitlist', signal);
      const additional = page.locator('#contact_train');
      if (await additional.count() && await additional.isChecked()) { await this.guard(page, signal); await additional.uncheck(); }
      if (await page.locator('#is_open').count() && /已开启/.test(await page.locator('#is_open').innerText())) await this.click(page, page.locator('#is_open .switch'), signal);
      // The current site uses relative cutoffs. Select the latest option that is no later than the authorized time for every train.
      await this.setWaitlistDeadline(page, task, signal);
    }
    await this.review(page, task, selection, signal);
    this.prepared = { task, selection, at: Date.now() };
  }
  private async setWaitlistDeadline(page: Page, task: Task, signal: AbortSignal) {
    const cards = page.locator('#ticket_card_list .ticket-card');
    const departures: number[] = [];
    for (const card of await cards.all()) {
      const time = (await card.locator('.ticket-station-start .ticket-station-time').innerText()).match(/\d{2}:\d{2}/)?.[0];
      if (!time) throw new Intervention('layout', '无法识别候补列车的发车时间。');
      departures.push(beijing(task.date + 'T' + time));
    }
    if (!departures.length) throw new Intervention('layout', '未识别到候补列车信息。');
    await this.click(page, page.locator('#dafaultTime'), signal);
    const choices = await page.locator('#date_box li[timeitem]').all();
    let best: Locator | undefined, bestMinutes = Infinity;
    for (const choice of choices) {
      const minutes = Number(await choice.getAttribute('timeitem'));
      if (!Number.isFinite(minutes) || minutes < 20) continue;
      if (departures.every(t => t - minutes * 60000 <= beijing(task.waitlistUntil) && t - minutes * 60000 > Date.now()) && minutes < bestMinutes) { best = choice; bestMinutes = minutes; }
    }
    if (!best) throw new Intervention('layout', '官网没有满足候补截止时间的选项，请调整时间或人工处理。');
    await this.click(page, best, signal);
  }
  private async review(page: Page, task: Task, selection: Selection, signal: AbortSignal) {
    await this.guard(page, signal);
    if (Date.now() >= beijing(task.endAt)) throw new Intervention('unknown', '已经到达任务截止时间，不再提交。');
    if (selection.kind === 'ticket') {
      const summary = page.locator('#ticket_tit_id');
      await this.required(summary, '未识别到普通订单车次摘要，需人工核对。');
      verifyJourney(await summary.innerText(), task, selection.candidates[0]!.train);
      // Read every passenger input; never use substring matches for identity.
      const selectedNames = await page.locator('input[id^="passenger_name_"]').evaluateAll(inputs => inputs.map(i => (i as HTMLInputElement).value.trim()));
      if (selectedNames.length !== task.passengers.length || new Set(selectedNames).size !== selectedNames.length || selectedNames.some(n => !task.passengers.includes(n))) throw new Intervention('layout', '订单中的乘车人与任务不完全一致，已暂停。');
      const types = await page.locator('select[id^="ticketType_"]').evaluateAll(inputs => inputs.map(i => (i as HTMLSelectElement).value));
      const selectedSeats = await page.locator('select[id^="seatType_"]').evaluateAll(inputs => inputs.map(i => (i as HTMLSelectElement).value));
      if (types.length !== task.passengers.length || types.some(v => v !== '1') || selectedSeats.length !== task.passengers.length || selectedSeats.some(v => v !== seatCodes[selection.candidates[0]!.seat])) throw new Intervention('layout', '票种或席别与任务不一致，已暂停。');
      let total: number | undefined;
      const amount = page.locator('#total_price:visible, #ticket_price_id:visible');
      if (await amount.count() === 1) total = yuan(await amount.innerText());
      if (total === undefined) {
        // Only accept explicit prices on each selected option, not generic prices in surrounding text.
        const labels = await page.locator('select[id^="seatType_"]').evaluateAll(inputs => inputs.map(i => (i as HTMLSelectElement).selectedOptions[0]?.textContent ?? ''));
        const prices = labels.map(yuan);
        if (prices.length === task.passengers.length && prices.every(p => p !== undefined)) total = prices.reduce<number>((a, b) => a + b!, 0);
      }
      verifyTotal(total, task);
      const noSeat = page.locator('input#allowNoSeat, input#is_accept_no_seat');
      for (const box of await noSeat.all()) if (await box.isChecked()) throw new Intervention('layout', '页面允许无座，与任务条件不一致。');
    } else {
      const cards = page.locator('#ticket_card_list .ticket-card');
      if (await cards.count() !== selection.candidates.length) throw new Intervention('layout', '候补车次数量与任务不一致。');
      const actual: string[] = [];
      for (const card of await cards.all()) {
        const train = (await card.locator('.ticket-number').innerText()).trim();
        const from = await card.locator('.ticket-station-start .ticket-station-name').getAttribute('title');
        const to = await card.locator('.ticket-station-end .ticket-station-name').getAttribute('title');
        const date = dateText(await card.locator('.ticket-date').innerText()).trim();
        const seat = (await card.locator('.ticket-info-txt span').first().innerText()).trim();
        if (from !== task.from || to !== task.to || date !== task.date || !selection.candidates.some(c => c.train === train && c.seat === seat)) throw new Intervention('layout', '候补车次、区间、日期或席别与任务不一致。');
        actual.push(train + '/' + seat);
      }
      if (new Set(actual).size !== actual.length) throw new Intervention('layout', '候补备选项重复，已暂停。');
      if (await page.locator('#contact_train').isChecked() || !/已关闭/.test(await page.locator('#is_open').innerText()) || await page.locator('#planList .ticket-card').count()) throw new Intervention('layout', '候补包含新增列车、无座或其他备选方案，已暂停。');
      const selected = await page.locator('#on_chick_passenger .name-input').evaluateAll(inputs => inputs.map(i => (i as HTMLInputElement).value.trim()));
      if (selected.length !== task.passengers.length || new Set(selected).size !== selected.length || selected.some(n => !task.passengers.includes(n))) throw new Intervention('layout', '候补乘车人与任务不完全一致。');
      const fareTypes = await page.locator('#on_chick_passenger tr td:nth-child(2) .sel-inner').allInnerTexts();
      if (fareTypes.length !== task.passengers.length || fareTypes.some(t => t.trim() !== '成人票')) throw new Intervention('layout', '候补订单包含非普通成人票，需人工处理。');
      const minutes = Number(await page.locator('#dafaultTime').getAttribute('timeitem'));
      if (!Number.isFinite(minutes) || minutes < 20) throw new Intervention('layout', '候补截止时间无法确认。');
      for (const card of await cards.all()) {
        const time = (await card.locator('.ticket-station-start .ticket-station-time').innerText()).match(/\d{2}:\d{2}/)?.[0];
        if (!time || beijing(task.date + 'T' + time) - minutes * 60000 > beijing(task.waitlistUntil)) throw new Intervention('layout', '候补截止时间超出授权范围。');
      }
      const totalLine = page.locator('#order_detail .order-detail-list li:visible').filter({ hasText: /支付总金额|预付总金额|预付款金额/ });
      verifyTotal(await totalLine.count() === 1 ? yuan(await totalLine.innerText()) : undefined, task);
    }
  }
  async commit(task: Task, selection: Selection, signal: AbortSignal) {
    if (!this.prepared || JSON.stringify(this.prepared.task) !== JSON.stringify(task) || JSON.stringify(this.prepared.selection) !== JSON.stringify(selection) || Date.now() - this.prepared.at > 60000) throw new Intervention('unknown', '订单填写结果已过期，请核对官网订单后重新开始。');
    const page = await this.page(); await this.review(page, task, selection, signal);
    if (task.dryRun) throw new Intervention('unknown', '演练模式不能提交订单。');
    if (selection.kind === 'waitlist') {
      await this.click(page, page.locator('#toPayBtn'), signal);
    } else {
      await this.click(page, page.locator('#submitOrder_id'), signal);
      const final = page.locator('#qr_submit_id');
      try { await final.waitFor({ state: 'visible', timeout: 12000 }); } catch { await this.guard(page, signal); throw new Intervention('unknown', '未获得可确认的订单提交结果，请检查官网订单。'); }
      await this.guard(page, signal);
      await this.review(page, task, selection, signal);
      const modal = page.locator('#check_ticketInfo_id');
      await this.required(modal, '未识别到最终乘车人确认表，已暂停。');
      const text = await modal.innerText();
      if (task.passengers.some(n => !text.includes(n)) || /无座|儿童票|学生票|残军票/.test(text)) throw new Intervention('layout', '最终确认表中的乘车人、票种或席别发生变化，请人工处理。');
      if (Date.now() >= beijing(task.endAt)) throw new Intervention('unknown', '已到截止时间，没有继续确认订单。');
      await this.click(page, final, signal);
    }
    this.prepared = undefined;
    await page.waitForTimeout(1500); await this.guard(page, signal);
  }
}
