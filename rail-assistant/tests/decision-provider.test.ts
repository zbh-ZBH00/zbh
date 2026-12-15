import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { TravelAgent, type RunRepository } from '../src/agent.js';
import { LocalDecisionProvider, requestDecision, validateDecision, type DecisionInput, type DecisionProposal, type DecisionProvider } from '../src/decision-provider.js';
import { beijing } from '../src/domain.js';
import { Engine } from '../src/engine.js';
import { startServer } from '../src/server.js';
import { FakeAdapter, MemoryStore, task } from './helpers.js';
import type { QueryGateway } from '../src/mcp.js';
const proposal = (): DecisionProposal => ({version:1, request:{from:'北京南',to:'上海虹桥',date:task().date,seat:'二等座',mode:'monitor',sameCity:false,transfers:false,maxTotal:1000,passengerCount:2},issues:[]});
const input = (): DecisionInput => ({version:1,requestId:'test',text:'帮我安排出行',now:new Date().toISOString(),timeZone:'Asia/Shanghai'});
const gateway:QueryGateway={async call(){throw new Error('should not query');},async close(){}};

test('默认本地 DecisionProvider 保留现有解析行为',async()=>{
 const a=new TravelAgent(gateway);try{const r=await a.parse(`${task().date}从北京南到上海虹桥，2人，预算1000元，只提醒`);assert.equal(r.request.parser,'local-rules');assert.equal(r.request.passengerCount,2);assert.equal(r.request.mode,'monitor');assert.deepEqual(r.request.issues,[]);}finally{await a.close();}
});
test('Jev 注入支持异步决策，输入仅包含行程上下文且不暴露内部引用',async()=>{
 let count=0;const calls:DecisionInput[]=[];
 const provider:DecisionProvider={id:'jev',async decide(i){calls.push(structuredClone(i));if(i.previous)i.previous.from='被适配器修改';count++;return {...proposal(),request:{...proposal().request,maxTotal:count===1?1000:900}};}};
 const a=new TravelAgent(gateway,undefined,provider);
 try{const first=await a.parse('第一条消息');const second=await a.parse('预算改为900',first.id);assert.equal(first.request.from,'北京南');assert.equal(second.request.maxTotal,900);assert.equal(second.request.parser,'jev');assert.equal(calls[1]?.previous?.maxTotal,1000);assert.equal(calls[1]?.timeZone,'Asia/Shanghai');assert.equal(calls[1]?.version,1);assert.equal(calls[1]?.requestId,second.id);assert.equal('summary' in calls[1]!.previous!,false);assert.equal('passengers' in calls[1]!.previous!,false);assert.match(second.request.summary.join(' '),/900/);}finally{await a.close();}
});
test('不信任提供方的授权、摘要或非法数值；缺失/无效日期仍要求补充',()=>{
 const now=Date.now();for(const v of [{...proposal(),authorized:true},{...proposal(),summary:['伪造摘要']},{...proposal(),request:{...proposal().request,authorized:true}},{...proposal(),request:{...proposal().request,maxTotal:Infinity}},{...proposal(),request:{...proposal().request,passengerCount:0}},{...proposal(),version:2}])assert.throws(()=>validateDecision(v,'jev',now));
 const badDate=validateDecision({...proposal(),request:{...proposal().request,date:'2026-02-30'}},'jev',now);assert.ok(badDate.issues.some(s=>s.includes('日期')));
 const missing=validateDecision({...proposal(),request:{seat:'二等座',mode:'monitor',sameCity:false,transfers:false}},'jev',now);assert.ok(missing.issues.length>=2);
});
test('超时会通知适配器取消，即使其忽略信号也不接受迟到响应',async()=>{
 let release!:(v:DecisionProposal)=>void;let signal:AbortSignal|undefined;
 const provider:DecisionProvider={id:'jev',decide(_i,c){signal=c.signal;return new Promise(r=>{release=r;});}};
 await assert.rejects(requestDecision(provider,input(),new AbortController().signal,15),/超时/);assert.equal(signal?.aborted,true);release(proposal());
});
test('取消决策不落盘，服务内部错误不透出，不静默改用本地解析',async()=>{
 let written=0,entered!:()=>void;const started=new Promise<void>(r=>{entered=r;});const repo:RunRepository={saveRun(){written++;},loadRun(){return undefined;}};
 const a=new TravelAgent(gateway,repo,{id:'jev',async decide(){entered();return new Promise(()=>{});}});
 const p=a.parse('明天从北京南到上海虹桥');const rejected=assert.rejects(p,/取消/);await started;await a.close();await rejected;assert.equal(written,0);assert.equal(a.busy,false);
 await assert.rejects(requestDecision({id:'jev',async decide(){throw new Error('secret-token-do-not-expose');}},input(),new AbortController().signal),e=>e instanceof Error&&!e.message.includes('secret-token')&&e.message.includes('服务未完成'));
});
test('HTTP 接口等待 Jev 返回，仅保存提案，不启动订单或查询',async()=>{
 const adapter=new FakeAdapter(),engine=new Engine(adapter,new MemoryStore());const provider:DecisionProvider={id:'jev',async decide(){return {...proposal(),request:{...proposal().request,mode:'submit'}};}};
 const app=await startServer({adapter,engine,decisionProvider:provider,gateway,publicDir:resolve('public')});
 try{const headers={'X-Session-Token':app.token,Origin:app.origin,'Content-Type':'application/json'};const r=await fetch(app.origin+'/api/agent/parse',{method:'POST',headers,body:JSON.stringify({text:'帮我安排'})});assert.equal(r.status,200);const run=await r.json() as {request:{parser:string};id:string};assert.equal(run.request.parser,'jev');assert.ok(run.id);assert.equal(engine.state.task,undefined);assert.equal(adapter.commits,0);assert.equal(adapter.queries,0);const cap=await fetch(app.origin+'/api/capabilities',{headers}).then(r=>r.json()) as {parser:string};assert.match(cap.parser,/jev/);const unauthorized=await fetch(app.origin+'/api/plan/save',{method:'POST',headers,body:JSON.stringify({authorized:false})});assert.equal(unauthorized.status,400);}finally{await app.close();}
});
