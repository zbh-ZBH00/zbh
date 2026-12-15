import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadDecisionConfig, parseDecisionConfig } from '../src/decision-config.js';
import { createDecisionRuntime } from '../src/providers/index.js';
import { requestDecision, type DecisionInput } from '../src/decision-provider.js';
import { TravelAgent } from '../src/agent.js';
import { startServer } from '../src/server.js';
import { Engine } from '../src/engine.js';
import { FakeAdapter, MemoryStore, task } from './helpers.js';

const input = (): DecisionInput => ({version:1,requestId:'test',text:'明天从北京南到上海虹桥，2人，预算1000元，只提醒',now:new Date().toISOString(),timeZone:'Asia/Shanghai'});
const proposal = () => ({version:1,request:{from:'北京南',to:'上海虹桥',date:task().date,seat:'二等座',mode:'monitor',sameCity:false,transfers:false,maxTotal:1000,passengerCount:2},issues:[]});
const llm = (endpoint: string, extra = {}) => ({version:1,provider:'llm',llm:{protocol:'chat-completions',endpoint,model:'test/model',apiKey:'test-llm-key',...extra}});
const jev = (endpoint: string) => ({version:1,provider:'jev',jev:{protocol:'decision-v1',endpoint,apiKey:'test-jev-key'}});
const completion = (content: unknown = proposal(), finish_reason = 'stop', message = {}) => ({choices:[{finish_reason,message:{content:JSON.stringify(content),...message}}]});
async function mock(handler: (body: Record<string, unknown>, authorization: string | undefined, url: string | undefined) => {status?: number; body?: unknown; location?: string}) {
  const calls: unknown[] = [];
  const server = createServer(async (req,res) => {
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);calls.push(body);
    const result=handler(body,req.headers.authorization,req.url);
    res.writeHead(result.status??200,{'Content-Type':'application/json',...(result.location?{Location:result.location}:{})});
    res.end(JSON.stringify(result.body??{}));
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const address=server.address();if(!address||typeof address==='string')throw new Error('no address');
  return {endpoint:`http://127.0.0.1:${address.port}`,calls,close:()=>new Promise<void>((r,j)=>{server.close(e=>e?j(e):r());server.closeAllConnections();})};
}
const decide = (config: unknown) => {
  const runtime=createDecisionRuntime(parseDecisionConfig(config));
  return requestDecision(runtime.provider,input(),new AbortController().signal,runtime.timeoutMs);
};

test('配置默认本地、支持 UTF-8 BOM 与指定文件；显式缺失或损坏不能静默回退',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rail-config-'));
  try {
    assert.equal((await loadDecisionConfig(dir,{})).provider,'local');
    await writeFile(join(dir,'chosen.json'),'\uFEFF'+JSON.stringify(jev('http://127.0.0.1:9999/decision')));
    assert.equal((await loadDecisionConfig(dir,{RAIL_ASSISTANT_CONFIG:'chosen.json'})).provider,'jev');
    await assert.rejects(loadDecisionConfig(dir,{RAIL_ASSISTANT_CONFIG:'missing.json'}),/无法读取/);
    await writeFile(join(dir,'config.json'),'{"apiKey":"secret-do-not-print",');
    await assert.rejects(loadDecisionConfig(dir,{}),e=>e instanceof Error&&e.message.includes('JSON')&&!e.message.includes('secret-do-not-print'));
    const example=JSON.parse(await readFile(resolve('config.example.json'),'utf8'));
    assert.equal(parseDecisionConfig(example,{}).provider,'local');
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('配置校验区分协议，拦截拼错字段/非法参数；环境密钥只读所选提供方',()=>{
  const valid=llm('https://example.invalid/v1/chat/completions');
  for(const bad of [{...valid,provider:'typo'},{...valid,version:2},{...valid,timeoutMs:0},{...valid,timeoutMs:120001},{...valid,secret:'secret-do-not-print'},llm('https://example.invalid',{protocol:'decision-v1'}),llm('https://example.invalid',{model:''}),llm('https://example.invalid',{jsonMode:'yes'}),llm('https://user:secret-do-not-print@example.invalid'),llm('https://example.invalid?apiKey=secret-do-not-print'),llm('http://example.invalid'),llm('file:///C:/key'),llm('https://example.invalid',{apiKey:'secret-do-not-print',apiKeyEnv:'TOKEN'})]) {
    assert.throws(()=>parseDecisionConfig(bad,{}),e=>e instanceof Error&&!e.message.includes('secret-do-not-print'));
  }
  const withEnv=llm('https://example.invalid',{apiKey:'',apiKeyEnv:'MY_LLM_KEY'});
  assert.throws(()=>parseDecisionConfig(withEnv,{}),/环境变量未设置/);
  const config=parseDecisionConfig({...withEnv,jev:{protocol:'decision-v1',endpoint:'',apiKeyEnv:'MISSING_JEV_KEY'}},{MY_LLM_KEY:'resolved-key'});
  assert.equal(config.provider,'llm');if(config.provider==='llm')assert.equal(config.llm.apiKey,'resolved-key');
});

test('通用 LLM 发送模型/对话/JSON 参数，仅使用自己的凭据，生成提案',async()=>{
  const server=await mock((body,auth,url)=>{
    assert.equal(auth,'Bearer test-llm-key');assert.equal(url,'/v1/chat/completions');assert.equal(body.model,'test/model');assert.equal(body.stream,false);assert.deepEqual(body.response_format,{type:'json_object'});
    const messages=body.messages as {role:string;content:string}[];assert.equal(messages[0]!.role,'system');assert.match(messages[0]!.content,/Asia\/Shanghai/);
    const sent=JSON.parse(messages[1]!.content);assert.equal(sent.text,input().text);assert.equal(sent.timeZone,'Asia/Shanghai');assert.equal(sent.previous.maxTotal,1200);
    assert.equal(JSON.stringify(body).includes('test-llm-key'),false);assert.equal('request' in body,false);
    return{body:completion()};
  });
  try {
    const runtime=createDecisionRuntime(parseDecisionConfig({...llm(server.endpoint+'/v1/chat/completions'),jev:{protocol:'decision-v1',endpoint:'',apiKey:'unused-jev-key'}}));
    const result=await requestDecision(runtime.provider,{...input(),previous:{...proposal().request,mode:'monitor',maxTotal:1200}},new AbortController().signal);
    assert.equal(result.parser,'llm-chat-completions');assert.equal(result.maxTotal,1000);assert.deepEqual(result.issues,[]);assert.equal(server.calls.length,1);
  }finally{await server.close();}
});

test('Jev 独立发送 DecisionInput，直接接收 DecisionProposal，无 model/messages',async()=>{
  const server=await mock((body,auth,url)=>{
    assert.equal(auth,'Bearer test-jev-key');assert.equal(url,'/decision');assert.equal(body.version,1);assert.equal(body.requestId,'test');assert.equal(body.text,input().text);assert.equal('messages' in body,false);assert.equal('model' in body,false);return{body:proposal()};
  });
  try{const r=await decide({...jev(server.endpoint+'/decision'),llm:{protocol:'chat-completions',endpoint:'',model:'',apiKeyEnv:'UNSET_KEY'}});assert.equal(r.parser,'jev');assert.equal(r.from,'北京南');}finally{await server.close();}
});

test('本机无密钥服务与关闭 JSON mode 可用，但输出仍须是合法提案',async()=>{
  const server=await mock((body,auth)=>{assert.equal(auth,undefined);assert.equal('response_format' in body,false);return{body:completion()};});
  try{const r=await decide(llm(server.endpoint,{apiKey:'',jsonMode:false}));assert.equal(r.mode,'monitor');}finally{await server.close();}
});

test('拒绝模型截断、拒答、工具调用、非 JSON 和越界授权；失败不回退',async()=>{
  const bad=[completion(proposal(),'length'),completion(proposal(),'stop',{refusal:'no'}),completion(proposal(),'stop',{tool_calls:[{name:'buy'}]}),completion({...proposal(),authorized:true}),completion(proposal(),'stop',{content:'```json\n{}\n```'}),proposal()];
  const server=await mock(()=>({body:bad.shift()}));
  try{for(let i=0;i<6;i++)await assert.rejects(decide(llm(server.endpoint)),/服务未完成|无效/);assert.equal(server.calls.length,6);}finally{await server.close();}
});

test('拒绝重定向、HTTP 错误和过大响应；不泄漏服务返回的密钥且不重试',async()=>{
  const server=await mock((_b,_a,url)=>url==='/redirect'?{status:307,location:'/target'}:url==='/large'?{body:{payload:'x'.repeat(1024*1024)}}:{status:401,body:{error:'secret-do-not-print'}});
  try{for(const path of ['/redirect','/error','/large'])await assert.rejects(decide(llm(server.endpoint+path)),e=>e instanceof Error&&!e.message.includes('secret-do-not-print'));assert.equal(server.calls.length,3);}finally{await server.close();}
});

test('配置超时贯穿 TravelAgent，取消挂起 HTTP；失败不保存提案',async()=>{
  let started!:()=>void;const entered=new Promise<void>(r=>{started=r;});
  const server=createServer((_req,_res)=>{started();});
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const address=server.address();if(!address||typeof address==='string')throw new Error('no address');
  const runtime=createDecisionRuntime(parseDecisionConfig({...llm(`http://127.0.0.1:${address.port}`),timeoutMs:1000}));
  let writes=0;
  const agent=new TravelAgent({async call(){throw new Error('unexpected');},async close(){}},{saveRun(){writes++;},loadRun(){}},runtime.provider,runtime.timeoutMs);
  try{const start=Date.now();const rejected=assert.rejects(agent.parse(input().text),/超时/);await entered;await rejected;assert.ok(Date.now()-start<5000);assert.equal(writes,0);assert.equal(agent.busy,false);}finally{await agent.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});

test('配置装配到本地 HTTP：状态只展示模式和模型，不能读取密钥文件或自动下单',async()=>{
  const remote=await mock(()=>({body:completion()}));
  const runtime=createDecisionRuntime(parseDecisionConfig(llm(remote.endpoint)));
  const adapter=new FakeAdapter(),engine=new Engine(adapter,new MemoryStore());
  const app=await startServer({adapter,engine,gateway:{async call(){throw new Error('unexpected');},async close(){}},decisionProvider:runtime.provider,decisionTimeoutMs:runtime.timeoutMs,decisionDescription:runtime.description,publicDir:resolve('public')});
  try {
    const headers={'X-Session-Token':app.token,Origin:app.origin,'Content-Type':'application/json'};
    const cap=await fetch(app.origin+'/api/capabilities',{headers}).then(r=>r.text());
    assert.match(cap,/通用 LLM/);assert.match(cap,/test\/model/);assert.match(cap,/config.json/);assert.equal(cap.includes('test-llm-key'),false);assert.equal(cap.includes(remote.endpoint),false);
    assert.equal((await fetch(app.origin+'/config.json',{headers})).status,404);
    const result=await fetch(app.origin+'/api/agent/parse',{method:'POST',headers,body:JSON.stringify({text:input().text})});assert.equal(result.status,200);
    assert.equal(engine.state.task,undefined);assert.equal(adapter.commits,0);assert.equal(adapter.queries,0);
  }finally{await app.close();await remote.close();}
});
