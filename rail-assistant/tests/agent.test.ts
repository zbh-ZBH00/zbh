import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {parseRequest} from '../src/request.js';import {TravelAgent,normalizeRoutes} from '../src/agent.js';import {McpGateway,type QueryGateway} from '../src/mcp.js';import {SqliteStore} from '../src/database.js';import {FileStore} from '../src/store.js';import {Engine} from '../src/engine.js';import {AutoPlanner} from '../src/planner.js';import {beijing,choose,type Candidate} from '../src/domain.js';import {FakeAdapter,MemoryStore,task,row} from './helpers.js';
const now=beijing('2026-09-25T12:00');
const ticket=(change:Record<string,unknown>={})=>({start_train_code:'G1',start_time:'18:00',arrive_time:'22:00',lishi:'04:00',from_station:'北京南',to_station:'上海虹桥',prices:[{seat_name:'二等座',price:500,num:'有'}],...change});
export class MockGateway implements QueryGateway {calls:string[]=[]; async call(n:string,_a:Record<string,unknown>,signal:AbortSignal){signal.throwIfAborted();this.calls.push(n);if(n==='get-station-code-by-names')return {'北京南':{station_code:'VNP'},'上海虹桥':{station_code:'AOH'}};return[ticket()];}async close(){}}
async function idle(a:TravelAgent){for(let i=0;i<100&&a.busy;i++)await new Promise(r=>setTimeout(r,5));assert.equal(a.busy,false);}
test('自然语言：日期、车站、人数、总预算、明确动作与后续修改',()=>{
 const d=parseRequest('明天从北京南到上海虹桥，二等座，2 人，总预算 1500 元，自动抢票',undefined,now);assert.deepEqual(d.issues,[]);assert.equal(d.from,'北京南');assert.equal(d.to,'上海虹桥');assert.equal(d.date,'2026-09-26');assert.equal(d.passengerCount,2);assert.equal(d.maxTotal,1500);assert.equal(d.mode,'submit');
 const next=parseRequest('改成后天，只提醒',d,now);assert.equal(next.date,'2026-09-27');assert.equal(next.mode,'monitor');assert.equal(next.from,d.from);assert.deepEqual(next.issues,[]);
});
test('自然语言：下周五晚上、周六到达、中转条件按出发周解释',()=>{const d=parseRequest('下周五晚上从杭州东到北京南，周六上午10点前到，二等座，预算700元，可以中转一次',undefined,now);assert.equal(d.date,'2026-10-02');assert.equal(d.arriveBy,'2026-10-03T10:00');assert.equal(d.departAfter,'18:00');assert.equal(d.from,'杭州东');assert.equal(d.transfers,true);assert.deepEqual(d.issues,[]);});
test('无法理解的要求、无效日期和多人日期不被静默丢弃',()=>{for(const s of ['2026-02-30从北京南到上海虹桥','明天或后天从北京南到上海虹桥','明天从北京南到上海虹桥，必须靠窗','明天从北京南到上海虹桥，带儿童'])assert.ok(parseRequest(s,undefined,now).issues.length,s);});
test('跨午夜到达、出发时段约束由执行器检查，未知时间不能通过',()=>{
 const t=task({departAfter:'18:00',departBefore:'23:59',arriveBy:task().date+'T23:00'});
 assert.equal(choose(t,[row(t,{departure:'18:30',duration:'05:00'})]),undefined);assert.equal(choose(t,[row(t,{departure:'16:00',duration:'01:00'})]),undefined);assert.equal(choose(t,[row(t)]),undefined);assert.equal(choose(t,[row(t,{departure:'18:00',duration:'04:00'})])?.kind,'ticket');
});
test('监控授权发现余票仅提醒，绝不进入准备或提交',async()=>{const a=new FakeAdapter(),e=new Engine(a,new MemoryStore());await e.start(task({mode:'monitor'}));await e.waitForIdle();assert.equal(e.state.phase,'paused');assert.equal(a.prepares,0);assert.equal(a.commits,0);assert.equal(e.state.intent,undefined);assert.match(e.state.message,/票价未知/);assert.equal(choose(task({mode:'monitor',maxTotal:100}),[row(task(),{price:200})]),undefined);assert.equal(e.state.grant?.action,'monitor');assert.ok(e.state.lastQueryAt);});
test('结构化票源结果：人数预算、未知票价、超时段、错误区间',()=>{const d=parseRequest('明天从北京南到上海虹桥，2人，预算1200元，晚上，只提醒',undefined,now);const result=normalizeRoutes([ticket(),ticket({prices:[{seat_name:'二等座',price:800,num:'有'}]}),ticket({start_time:'10:00'}),ticket({from_station:'北京'})],d,false);assert.equal(result.length,1);assert.equal(result[0]?.price,500);assert.throws(()=>normalizeRoutes('Error: unavailable',d,false));});
test('一次中转拒绝不同站、换乘余量不足；计算跨午夜总历时',()=>{
 const d=parseRequest('明天从北京南到上海虹桥，可以中转一次，只提醒',undefined,now);const first=ticket({to_station:'南京南',start_time:'21:00',lishi:'03:00'}),second=ticket({from_station:'南京南',start_time:'01:00',lishi:'01:00'});const good={same_station:true,middle_date:'2026-09-27',ticketList:[first,second]};assert.equal(normalizeRoutes([good],d,true)[0]?.duration,300);assert.equal(normalizeRoutes([{...good,same_station:false}],d,true).length,0);assert.equal(normalizeRoutes([{...good,ticketList:[first,{...second,start_time:'00:20'}]}],d,true).length,0);
});
test('MCP 工具网关拒绝未经允许的工具，无需启动进程',async()=>{const g=new McpGateway();await assert.rejects(g.call('orders.submit',{},new AbortController().signal),/白名单/);await g.close();});
test('查询结果经代码校验；模型外部数据不会获得交易权限',async()=>{
 const g=new MockGateway(),a=new TravelAgent(g),r=await a.parse(`${task().date}从北京南到上海虹桥，2人，预算1200元，只提醒`);await a.search(r.id);await idle(a);const found=a.get(r.id);assert.equal(found.phase,'ready');assert.equal(found.candidates.length,1);assert.deepEqual(g.calls,['get-station-code-by-names','get-tickets']);const proposed=a.appointment(r.id,found.candidates[0]!.id);assert.equal(proposed.request.mode,'monitor');assert.equal(proposed.trip.from,'北京南');await a.close();
});
test('查询超时是错误，不是空余票；取消可以中止工具',async()=>{const g=new MockGateway();g.call=async()=>{throw new Error('timeout');};const a=new TravelAgent(g),r=await a.parse(`${task().date}从北京南到上海虹桥`);await a.search(r.id);await idle(a);assert.equal(a.get(r.id).phase,'error');await a.close();});
test('方案转预约保留时间与提醒权限，拒绝更高预算和错误人数',async()=>{
 const adapter=new FakeAdapter(),p=new AutoPlanner(adapter,new Engine(adapter,new MemoryStore()));const d=parseRequest(`${task().date}从北京南到上海虹桥，2人，预算1000元，晚上，只提醒`);await p.start(task(),d);await p.waitForIdle();const body={passengers:['测试甲','测试乙'],maxTotal:1000,startAt:task().startAt};const t=p.makeTask(body);assert.equal(t.mode,'monitor');assert.equal(t.departAfter,'18:00');assert.throws(()=>p.makeTask({...body,passengers:['测试甲']}));assert.throws(()=>p.makeTask({...body,maxTotal:1001}));
});
test('SQLite 迁移旧记录、持久授权与未知提交，重启不重复下单',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'rail-db-'));let db:SqliteStore|undefined;try{const a=new FakeAdapter(),old=new Engine(a,new FileStore(dir));await old.start(task());await old.waitForIdle();delete old.state.taskId;new FileStore(dir).write(old.state);db=new SqliteStore(dir);assert.ok(db.read()?.intent);assert.equal(db.history().length,1);const saved=db.read()!;assert.deepEqual(saved.grant?.task,saved.task);const run={hello:'world'};db.saveRun('test',run);db.close();db=new SqliteStore(dir);assert.deepEqual(db.loadRun('test'),run);const e=new Engine(a,db);assert.equal(e.state.phase,'paused');await e.resume();await e.waitForIdle();assert.equal(a.commits,1);}finally{db?.close();await rm(dir,{recursive:true,force:true});}
});
