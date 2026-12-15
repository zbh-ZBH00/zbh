import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Engine } from './engine.js';
import { AutoPlanner } from './planner.js';
import { TravelAgent, type RunRepository } from './agent.js';
import { McpGateway, type QueryGateway } from './mcp.js';
import type { Snapshot } from './domain.js';
import { LocalDecisionProvider, type DecisionProvider } from './decision-provider.js';
import { ConversationHarness, type ConversationRepository } from './harness.js';
import { Intervention, seats, validateTask, type RailwayAdapter } from './domain.js';

export interface ServerOptions { engine: Engine; adapter: RailwayAdapter; publicDir: string; port?: number; onQuit?: () => Promise<void>; repository?: RunRepository & { history(): Snapshot[] }; gateway?: QueryGateway; decisionProvider?: DecisionProvider; decisionTimeoutMs?: number; decisionDescription?: string; conversationRepository?: ConversationRepository }
export async function startServer(options: ServerOptions) {
  const { engine, adapter } = options;
  const planner = new AutoPlanner(adapter, engine);
  const decisionProvider = options.decisionProvider ?? new LocalDecisionProvider();
  const agent = new TravelAgent(options.gateway ?? new McpGateway(), options.repository, decisionProvider, options.decisionTimeoutMs);
  const harness = new ConversationHarness({agent, provider:decisionProvider, planner, engine, repository:options.conversationRepository, timeoutMs:options.decisionTimeoutMs, openLogin:async()=>{if(engine.busy)throw new Error("任务运行中，请先暂停");await adapter.open(true);}});
  const token = randomBytes(32).toString('hex');
  let origin = '', host = '', commandBusy = false;
  const publicFiles: Record<string, [string, string]> = { '/': ['harness.html', 'text/html; charset=utf-8'], '/planning': ['agent.html', 'text/html; charset=utf-8'], '/harness.js': ['harness.js', 'text/javascript; charset=utf-8'], '/booking': ['index.html', 'text/html; charset=utf-8'], '/agent.js': ['agent.js', 'text/javascript; charset=utf-8'], '/advanced': ['advanced.html', 'text/html; charset=utf-8'], '/simple.js': ['simple.js', 'text/javascript; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
  const headers = (res: ServerResponse) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  };
  const json = (res: ServerResponse, code: number, value: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
  const authenticated = (req: IncomingMessage) => {
    const given = req.headers['x-session-token'];
    if (typeof given !== 'string' || given.length !== token.length) return false;
    return timingSafeEqual(Buffer.from(given), Buffer.from(token));
  };
  const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new Error('仅接受 JSON 请求');
    let size = 0; const chunks: Buffer[] = [];
    for await (const chunk of req) { size += chunk.length; if (size > 65536) throw new Error('请求过大'); chunks.push(Buffer.from(chunk)); }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('无效请求');
    return body;
  };
  const server = createServer(async (req, res) => {
    headers(res);
    try {
      if (req.headers.host !== host) { json(res, 403, { error: '拒绝非本机访问' }); return; }
      const url = new URL(req.url ?? '/', origin);
      if (req.method === 'GET' && publicFiles[url.pathname]) {
        const [file, type] = publicFiles[url.pathname]!; const data = await readFile(resolve(options.publicDir, file));
        res.writeHead(200, { 'Content-Type': type }); res.end(data); return;
      }
      if (!url.pathname.startsWith('/api/')) { json(res, 404, { error: '未找到' }); return; }
      if (!authenticated(req) || req.headers.origin && req.headers.origin !== origin) { json(res, 403, { error: '会话无效，请使用启动脚本重新打开控制界面' }); return; }
      if (req.method === 'GET' && url.pathname === '/api/state') { json(res, 200, { ...engine.state, busy: engine.busy, seats, plan: planner.state, planning: planner.busy }); return; }
      if (req.method === 'GET' && url.pathname === '/api/agent/run') { json(res, 200, agent.get(url.searchParams.get('id') ?? '')); return; }
      if (req.method === 'GET' && url.pathname === '/api/chat/sessions') { json(res, 200, {sessions:harness.list()}); return; }
      if (req.method === 'GET' && url.pathname === '/api/chat/session') { const conversation=harness.get(url.searchParams.get('id')); json(res,200,{conversation,run:conversation.runId?agent.get(conversation.runId):undefined});return; }
      if (req.method === 'GET' && url.pathname === '/api/tasks') { json(res, 200, { tasks: options.repository?.history() ?? (engine.state.task ? [engine.state] : []) }); return; }
      if (req.method === 'GET' && url.pathname === '/api/capabilities') { json(res, 200, { parser: options.decisionDescription ?? (agent.providerId === 'local-rules' ? '本地规则解析（无需模型密钥，非大模型对话）' : 'DecisionProvider: ' + agent.providerId), harness: '持续对话 · 检查点恢复 · 受限工具 · 人工授权；本地/Jev decision-v1 使用规则调度', configuration: '项目目录 config.json；修改后退出助手并重新双击 start.cmd', query: '12306-mcp 0.3.10 · 只读', transfer: '同站一次中转，仅作方案', transaction: '浏览器适配，真实下单未验收', payment: '用户在官网付款；支付、出票分别核验', storage: options.repository ? 'SQLite 本机持久化；单个执行任务' : '测试会话', model: agent.providerId === 'local-rules' ? '尚未配置模型服务或多智能体运行时' : '已选择 ' + agent.providerId + '；行程确认与交易校验仍由核心执行，未实现多智能体运行时' }); return; }
      if (req.method !== 'POST') { json(res, 405, { error: '不支持此请求方式' }); return; }
      if (req.headers.origin !== origin) { json(res, 403, { error: '请求来源无效' }); return; }
      const body = await readBody(req);
      if (url.pathname === '/api/chat/cancel') { await harness.cancel(body.id); json(res,200,{ok:true});return; }
      if (harness.busy && !['/api/task/pause','/api/task/stop'].includes(url.pathname)) { json(res,409,{error:'对话操作正在进行，请先停止本轮或等待完成'});return; }
      if (commandBusy) { json(res, 409, { error: '上一操作仍在处理中，请稍候' }); return; }
      commandBusy = true;
      try {
        if (planner.busy && !['/api/plan/cancel','/api/app/quit'].includes(url.pathname)) throw new Error('正在准备预约，请稍候或先取消');
        switch (url.pathname) {
          case '/api/chat/new': json(res,200,harness.create());return;
          case '/api/chat/send': json(res,202,harness.submit(body.id,body.text,body.turnId));return;
          case '/api/chat/authorize': json(res,200,await harness.authorize(body.id,body.runId,body));return;
          case '/api/agent/parse': json(res, 200, await agent.parse(body.text, typeof body.parent === 'string' ? body.parent : undefined)); return;
          case '/api/agent/search': await agent.search(String(body.id)); break;
          case '/api/agent/cancel': await agent.cancel(); break;
          case '/api/agent/appointment': {
            const proposed = agent.appointment(String(body.id), typeof body.candidateId === 'string' ? body.candidateId : undefined);
            await planner.start(proposed.trip, proposed.request); break;
          }
          case '/api/plan/start': await planner.start(body.trip); break;
          case '/api/plan/cancel': await planner.cancel(); break;
          case '/api/plan/save':
            if (body.authorized !== true) throw new Error('请确认授权按此行程自动选票并尝试提交');
            await engine.start(planner.makeTask(body)); planner.state.phase = 'saved'; break;
          case '/api/app/quit':
            if (body.confirmed !== true || !options.onQuit) throw new Error('请确认退出助手');
            await planner.cancel();
            await harness.close(); await agent.close();
            json(res, 200, { ok: true }); setTimeout(() => { void options.onQuit!(); }, 50).unref(); return;
          case '/api/task/preview': json(res, 200, { task: validateTask(body.task) }); return;
          case '/api/task/start':
            if (body.authorized !== true) throw new Error('请先确认任务摘要并授权执行');
            await engine.start(body.task); break;
          case '/api/task/pause': await engine.pause(); break;
          case '/api/task/stop': await engine.stop(); break;
          case '/api/task/resume': await engine.resume(); break;
          case '/api/task/resolve': await engine.resolveNoOrder(body.confirmed === true); break;
          case '/api/browser/open': if (engine.busy) throw new Error('任务运行中，请先暂停'); await adapter.open(body.login !== false); break;
          case '/api/browser/passengers':
            if (engine.busy) throw new Error('请先暂停任务再读取乘车人');
            json(res, 200, { passengers: await adapter.passengers(new AbortController().signal) }); return;
          case '/api/browser/clear':
            if (engine.busy || engine.state.intent) throw new Error('请先停止任务并核对未确定的订单，再清除登录状态');
            if (body.confirmed !== true) throw new Error('请确认清除本地浏览器登录状态');
            await adapter.clearSession(); break;
          default: json(res, 404, { error: '未找到操作' }); return;
        }
        json(res, 200, { ok: true });
      } finally { commandBusy = false; }
    } catch (e) {
      // Playwright errors can contain DOM snippets, input values and browser launch details. Never return them to logs or clients.
      const message = e instanceof Intervention ? e.message : e instanceof Error && !/Timeout|locator\.|page\.|browserType\.|Call log:/.test(e.message) ? e.message : '浏览器操作未完成，请检查官网页面、登录状态或网络。';
      json(res, 400, { error: message });
    }
  });
  server.requestTimeout = 30000; server.headersTimeout = 10000;
  await new Promise<void>((resolvePromise, reject) => { server.once('error', reject); server.listen(options.port ?? 0, '127.0.0.1', () => { server.off('error', reject); resolvePromise(); }); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('启动本地服务失败');
  host = `127.0.0.1:${address.port}`; origin = `http://${host}`;
  return { server, origin, token, url: `${origin}/#${token}`, close: async () => { await harness.close(); await planner.cancel(); await agent.close(); await new Promise<void>(resolvePromise => { server.close(() => resolvePromise()); server.closeIdleConnections(); }); } };
}
