import test from 'node:test';
import assert from 'node:assert/strict';
import { choose, beijing, Intervention, validateTask, type SaleTime, type Task } from '../src/domain.js';
import { AutoPlanner, tripInput } from '../src/planner.js';
import { deriveSaleTime } from '../src/sale.js';
import { Engine } from '../src/engine.js';
import { FakeAdapter, MemoryStore, task, row } from './helpers.js';
const autoTask = (change: Partial<Task> = {}) => task({autoSelect:true,trains:[],seats:['二等座'],...change});
class PlannerAdapter extends FakeAdapter {
  loginCalls=0;
  async waitForLogin(){this.loginCalls++;}
  async saleTime():Promise<SaleTime>{return {startAt:task().startAt,checkedAt:new Date().toISOString(),source:'fixture',message:'官网起售时间'};}
}
test('自动预约：不填车次；只选原区间高铁动车二等座、同行余票充足、金额合规',()=>{
 const t=autoTask({maxTotal:500});validateTask(t);
 const rows=[row(t,{train:'G1',price:300,duration:'01:00'}),row(t,{train:'D2',price:200,available:1}),row(t,{train:'G3',price:180,from:'北京'}),row(t,{train:'K4',price:50}),row(t,{train:'G5',seat:'一等座',price:180}),row(t,{train:'G6',price:240,duration:'03:00'}),row(t,{train:'D7',price:220,duration:'02:00'})];
 assert.equal(choose(t,rows)?.candidates[0]?.train,'D7');
 assert.throws(()=>validateTask({...t,seats:['一等座']}));assert.throws(()=>validateTask({...t,trains:['G1']}));
});
test('自动候补仅取一个可用备选，任何合规现票优先于候补',()=>{
 const t=autoTask();const waiting=[row(t,{train:'G8',available:'waitlist'}),row(t,{train:'G9',available:'waitlist'})];
 assert.equal(choose(t,waiting)?.candidates.length,1);assert.equal(choose(t,[...waiting,row(t,{train:'D10'})])?.kind,'ticket');assert.equal(choose({...t,waitlist:false},waiting),undefined);
});
test('起售日期由当天官网预售期推算；过期页面、未知格式不猜测，跨年正确',()=>{
 const n=beijing('2026-09-25T12:00');const body='今天是2026年09月25日 周五，互联网/手机及电话订票:售至10月09日。';
 assert.equal(deriveSaleTime('2026-10-10','12:45',body,n).startAt,'2026-09-26T12:45');
 assert.equal(deriveSaleTime('2026-10-10','12:45',body,n+86400000).startAt,undefined);
 assert.equal(deriveSaleTime('2026-10-10','待定',body,n).startAt,undefined);
 assert.equal(deriveSaleTime('2027-01-05','08:00','今天是2026年12月20日 互联网/手机及电话订票:售至01月03日。',beijing('2026-12-20T12:00')).startAt,'2026-12-22T08:00');
});
test('登录后自动读取乘车人和起售时间；不要求乘车日已在预售期',async()=>{
 const a=new PlannerAdapter();let reads=0; a.passengers=async()=>{if(!reads++)throw new Intervention('verification','login');return ['甲','乙'];};
 const e=new Engine(a,new MemoryStore()),p=new AutoPlanner(a,e); const t=task();
 await p.start({...t,date:new Date(Date.now()+40*86400000+8*3600000).toISOString().slice(0,10)});await p.waitForIdle();
 assert.equal(p.state.phase,'ready');assert.equal(a.loginCalls,1);assert.equal(a.queries,0);assert.deepEqual(p.state.passengers,['甲','乙']);
 assert.throws(()=>p.makeTask({passengers:['外人'],startAt:t.startAt,maxTotal:1000}));
 const saved=p.makeTask({passengers:['甲'],startAt:t.startAt,maxTotal:1000,waitlist:true});assert.equal(saved.autoSelect,true);assert.deepEqual(saved.trains,[]);assert.equal(saved.dryRun,false);
 assert.throws(()=>tripInput({...t,date:'2026-02-30'}));
});
test('预约到点才查票；自动选中的车次完成一次提交；重启不自动执行',async()=>{
 let now=Date.now(); const startAt=new Date(now+60000+8*3600000).toISOString().slice(0,16);
 const a=new FakeAdapter();a.query=async t=>{a.queries++;return [row(t,{train:'G123'})];};const store=new MemoryStore(),e=new Engine(a,store,()=>now);
 await e.start(autoTask({startAt}));
 for(let i=0;i<30&&e.state.phase!=='waiting';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(e.state.phase,'waiting');assert.equal(a.queries,0);
 const restored=new Engine(a,store,()=>now);assert.equal(restored.state.phase,'paused');assert.equal(a.commits,0);
 now=beijing(startAt);await e.waitForIdle();assert.equal(e.state.phase,'payment');assert.equal(a.commits,1);assert.equal(a.queries,1);
});
test('自动选票的未知提交结果仍保留意图；恢复不重复下单',async()=>{
 const a=new FakeAdapter();a.query=async t=>[row(t,{train:'G123'})];a.commit=async()=>{a.commits++;throw new Error('timeout');};const store=new MemoryStore(),e=new Engine(a,store);
 await e.start(autoTask());await e.waitForIdle();assert.ok(e.state.intent);const next=new Engine(a,store);await next.resume();await next.waitForIdle();assert.equal(a.commits,1);
});
