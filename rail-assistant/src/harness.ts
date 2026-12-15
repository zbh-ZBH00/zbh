import { randomUUID } from 'node:crypto';
import { TravelAgent, type AgentRun } from './agent.js';
import { decisionRequest, requestDecision, type DecisionProvider } from './decision-provider.js';
import { validateTurn, type ConversationInput, type TurnDecision } from './harness-contract.js';
import type { AutoPlanner } from './planner.js';
import type { Engine } from './engine.js';

export interface ChatMessage { id:string; role:'user'|'assistant'|'tool'; content:string; at:string; turnId?:string; runId?:string }
export interface Conversation {
  version:1; id:string; title:string; messages:ChatMessage[]; runId?:string;
  phase:'idle'|'thinking'|'querying'|'preparing'|'cancelled'|'error'|'interrupted';
  updatedAt:string; planRunId?:string; planId?:string; checkpoint?:string;
}
export interface ConversationRepository {
  saveConversation(id:string,value:Conversation):void;
  loadConversation(id:string):Conversation|undefined;
  listConversations():{id:string;title:string;updatedAt:string}[];
}
interface Dependencies {agent:TravelAgent;provider:DecisionProvider;planner:AutoPlanner;engine:Engine;openLogin:()=>Promise<void>;repository?:ConversationRepository;timeoutMs?:number}
const identifier=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v);
const terminal=(phase:Conversation['phase'])=>!['thinking','querying','preparing'].includes(phase);
export class ConversationHarness {
  private sessions=new Map<string,Conversation>();
  private active?:{id:string;controller:AbortController;promise:Promise<void>};
  constructor(private deps:Dependencies){}
  get busy(){return !!this.active;}
  list(){return this.deps.repository?.listConversations()??[...this.sessions.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).map(({id,title,updatedAt})=>({id,title,updatedAt}));}
  create(){
    const s:Conversation={version:1,id:randomUUID(),title:'新行程',messages:[],phase:'idle',updatedAt:new Date().toISOString()};
    this.append(s,'assistant','告诉我出发地、目的地和日期，我会接着追问或查票。想提前抢票，可以说“预约抢票”。');this.save(s);return structuredClone(s);
  }
  private session(id:unknown){
    if(!identifier(id))throw new Error('对话标识无效');
    let s=this.sessions.get(id);
    if(!s){s=this.deps.repository?.loadConversation(id);if(s)this.sessions.set(id,s);}
    if(!s)throw new Error('对话不存在，请新建行程');
    if(!terminal(s.phase)&&this.active?.id!==id){s.phase='interrupted';s.planRunId=undefined;this.append(s,'assistant','上次对话操作已中断。行程和聊天记录已保留，请重新发送“查票”或“准备预约”；不会自动重放操作。');this.save(s);}
    return s;
  }
  get(id:unknown){return structuredClone(this.session(id));}
  private save(s:Conversation){s.updatedAt=new Date().toISOString();this.sessions.set(s.id,s);this.deps.repository?.saveConversation(s.id,s);if(this.sessions.size>100){const key=[...this.sessions.keys()].find(k=>k!==this.active?.id&&k!==s.id);if(key)this.sessions.delete(key);}}
  private append(s:Conversation,role:ChatMessage['role'],content:string,extra:Partial<ChatMessage>={}){s.messages.push({id:randomUUID(),role,content,at:new Date().toISOString(),...extra});}
  private stage(s:Conversation,phase:Conversation['phase'],message:string){s.phase=phase;s.checkpoint=message;this.append(s,'tool',message);this.save(s);}
  submit(id:unknown,text:unknown,turnId:unknown){
    const s=this.session(id);
    if(!identifier(turnId))throw new Error('消息标识无效');
    // A retry of the same message never repeats tools, including across restarts.
    const existing=s.messages.find(m=>m.turnId===turnId);
    if(existing){if(existing.content!==text)throw new Error('同一消息标识不能用于不同内容');return structuredClone(s);}
    if(this.busy||this.deps.agent.busy||this.deps.planner.busy)throw new Error('有操作正在进行，请先停止本轮或等待完成');
    if(typeof text!=='string'||!text.trim()||text.length>600)throw new Error('请用 600 字以内描述需求');
    if(s.messages.length>180)throw new Error('这段对话已较长，请新建行程；旧记录会保留');
    if(s.title==='新行程')s.title=text.slice(0,32);
    this.append(s,'user',text,{turnId});s.phase='thinking';s.checkpoint='理解需求';this.save(s);
    const controller=new AbortController();
    const promise=Promise.resolve().then(()=>this.run(s,text,controller.signal)).catch(()=>{
      s.phase=controller.signal.aborted?'cancelled':'error';
      this.append(s,'assistant',controller.signal.aborted?'本轮已停止。已保存的预约不受影响；如需停止抢票，请使用任务区的“停止任务”。':'本轮未完成，可能是服务不可用、超时或返回结构不符合约定。当前行程已保留，可重试或使用预约表单。');
      this.save(s);
    }).finally(()=>{this.active=undefined;});
    this.active={id:s.id,controller,promise};return structuredClone(s);
  }
  private async decide(input:ConversationInput,signal:AbortSignal):Promise<TurnDecision>{
    const p=this.deps.provider;
    const compact=input.text.trim().replace(/[。！!？?，,\s]/g,'');
    if(/^(你好|您好|嗨|帮助|怎么用|你能做什么)$/.test(compact))return {version:1,action:'reply',reply:'我可以记住这段对话的出行条件、查询车票、准备放票预约。比如“明天从北京南到上海虹桥”，之后可继续说“改成后天”“预算1000元”。登录、验证和付款由你完成。'};
    if(/^(查看任务|任务状态|进度|现在什么状态|预约成功了吗)$/.test(compact))return{version:1,action:'status',reply:'查看任务状态'};
    if(/^(登录|打开官网|打开官网登录|我登录一下)$/.test(compact))return{version:1,action:'login',reply:'打开官网'};
    if(/^(查票|查一下|查一下车票|重新查询|再查一次)$/.test(compact))return{version:1,action:'search',reply:'查询当前行程'};
    if(/^(准备预约|预约抢票|帮我预约|开始预约|预约|登录并准备预约)$/.test(compact))return{version:1,action:'prepare',reply:'准备当前行程预约'};
    const selected=compact.match(/^(?:预约|选择|选)(?:第)?(\d{1,2}|[一二三四五六七八九十])(?:个|个方案|方案|条)?$/);
    if(selected){const index=/^\d+$/.test(selected[1]!)?Number(selected[1]):'一二三四五六七八九十'.indexOf(selected[1]!)+1;return validateTurn({version:1,action:'prepare',reply:'准备选中方案',candidateIndex:index},p.id,Date.now());}
    if(/^(确认|同意|开始|开始抢票|停止任务|暂停任务|继续任务|取消订单|支付)$/.test(compact))return{version:1,action:'reply',reply:'请在当前预约确认卡核对条件并勾选授权后保存。已运行的任务请使用任务区控制；我不会把聊天中的“确认”直接当成下单授权。'};
    if(p.respond){
      const controller=new AbortController();const abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
      const timer=setTimeout(abort,this.deps.timeoutMs??30000);let onAbort:(()=>void)|undefined;
      try {
        const cancelled=new Promise<never>((_,reject)=>{onAbort=()=>reject(new Error('cancelled'));controller.signal.addEventListener('abort',onAbort,{once:true});if(controller.signal.aborted)onAbort();});
        const work=Promise.resolve().then(()=>{controller.signal.throwIfAborted();return p.respond!(structuredClone(input),{signal:controller.signal});});
        const value=await Promise.race([work,cancelled]);controller.signal.throwIfAborted();return validateTurn(value,p.id,Date.now());
      } finally {clearTimeout(timer);signal.removeEventListener('abort',abort);if(onAbort)controller.signal.removeEventListener('abort',onAbort);}
    }
    // Existing Jev decision-v1 stays byte-for-byte the same contract; history remains local.
    let text=input.text;
    if(p.id==='local-rules'&&input.previous){
      if(/^[\p{Script=Han}]{2,15}$/u.test(text)&&!/(明天|后天|今天|日期|预算|二等座)/.test(text)){
        if(!input.previous.from)text=`从${text}到${input.previous.to??''}`;
        else if(!input.previous.to)text=`从${input.previous.from}到${text}`;
      }
    }
    const draft=await requestDecision(p,{version:1,requestId:input.requestId,text,previous:input.previous,now:input.now,timeZone:input.timeZone},signal,this.deps.timeoutMs??30000);
    return{version:1,action:draft.issues.length?'reply':draft.mode==='submit'?'prepare':'search',reply:'行程已理解',proposal:{version:1,request:decisionRequest(draft),issues:draft.issues}};
  }
  private async run(s:Conversation,text:string,signal:AbortSignal){
    const {agent,engine,planner}=this.deps;
    const previous=s.runId?agent.get(s.runId):undefined;
    const input:ConversationInput={version:1,requestId:randomUUID(),text,previous:previous?decisionRequest(previous.request):undefined,now:new Date().toISOString(),timeZone:'Asia/Shanghai',conversation:s.messages.slice(-13,-1).map(m=>({role:m.role,content:m.content.slice(0,1000)})),candidates:previous?.candidates.map((c,i)=>({index:i+1,description:c.legs.map(l=>`${l.train} ${l.date} ${l.from}→${l.to} ${l.departure} ${l.seat}`).join(' / ')+`；参考每人票价 ${c.price??'未知'}；${c.available?'快照余票足够':'无足够现票'}`}))??[],task:{phase:engine.state.phase,hasTask:!!engine.state.task}};
    const decision=await this.decide(input,signal);signal.throwIfAborted();
    let run:AgentRun|undefined=previous;
    if(decision.proposal){
      if(s.planRunId){await planner.cancel();s.planRunId=undefined;}
      run=agent.acceptProposal(decision.proposal,this.deps.provider.id);s.runId=run.id;
      this.append(s,'assistant',run.request.summary.join('\n'),{runId:run.id});this.save(s);
    }
    if(decision.action==='status')this.append(s,'assistant',engine.state.task?`当前任务：${engine.state.task.date} ${engine.state.task.from} → ${engine.state.task.to}\n${engine.state.message}\n支付和出票请以官网核验为准。`:'还没有已保存的预约任务。查票或准备确认卡并不代表预约已启动。');
    else if(decision.action==='login'){
      this.stage(s,'preparing','正在打开专用官网窗口');await this.deps.openLogin();signal.throwIfAborted();this.append(s,'assistant','已请求显示专用 Edge。请在 12306 官网登录；窗口没出现时按 Alt+Tab 查找。完成后说“准备预约”。');
    }else if(run?.request.issues.length&&decision.proposal)this.append(s,'assistant',this.clarification(run));
    else if(decision.action==='reply')this.append(s,'assistant',decision.reply);
    else if(!run)this.append(s,'assistant','先告诉我出发地、目的地和乘车日期，再继续查票或预约。');
    else if(run.request.issues.length)this.append(s,'assistant',this.clarification(run));
    else if(decision.action==='search'){
      this.stage(s,'querying','查票工具：查询官网车次与余票快照');await agent.search(run.id);await agent.waitForSearch();signal.throwIfAborted();run=agent.get(run.id);
      for(const entry of run.trace)this.append(s,'tool',entry.role+'：'+entry.message);
      this.append(s,'assistant',run.phase==='ready'?`${run.message}\n${run.candidates.length?`找到 ${run.candidates.length} 个方案。可以说“预约第一个方案”，或继续修改条件。`:'如果尚未开售，可以说“准备预约”。'}`:run.message,{runId:run.id});
    }else if(decision.action==='prepare'){
      const candidate=decision.candidateIndex===undefined?undefined:run.candidates[decision.candidateIndex-1];
      if(decision.candidateIndex!==undefined&&!candidate){this.append(s,'assistant','该方案不在当前结果中，请先重新查票。');}
      else {
        const proposed=agent.appointment(run.id,candidate?.id);
        this.stage(s,'preparing','连接官网：登录后读取乘车人和起售时间');
        await planner.start(proposed.trip,proposed.request);s.planRunId=run.id;s.planId=planner.state.id;this.save(s);
        await planner.waitForIdle();signal.throwIfAborted();
        this.append(s,'assistant',planner.state.phase==='ready'?'预约条件已准备好。请在下方确认乘车人、预算和开抢时间，再勾选授权并保存。尚未创建预约任务。':planner.state.message);
      }
    }
    s.phase='idle';s.checkpoint='本轮完成';this.save(s);
  }
  private clarification(run:AgentRun){const r=run.request;if(!r.from||!r.to)return '还需要出发地和目的地，例如“从北京南到上海虹桥”。'+(r.date?'':'日期也可以下一句再告诉我。');if(!r.date)return '准备哪一天出发？可以直接说“明天”或具体日期。';return r.issues.join('\n');}
  async cancel(id?:unknown){if(this.active){if(id!==undefined&&id!==this.active.id)throw new Error('此对话没有运行中的操作');this.active.controller.abort();await this.deps.agent.cancel();await this.deps.planner.cancel();await this.active.promise;}}
  async waitForIdle(){await this.active?.promise;}
  async close(){await this.cancel();}
  async authorize(id:unknown,runId:unknown,body:Record<string,unknown>){
    if(this.busy)throw new Error('请等待本轮准备完成');const s=this.session(id);
    if(typeof runId!=='string'||s.runId!==runId||s.planRunId!==runId||this.deps.planner.state.phase!=='ready')throw new Error('确认卡已失效，请在当前对话重新准备预约');
    // Bind authorization to the exact prepared draft, not a card from another tab/session.
    if(!s.planId||s.planId!==this.deps.planner.state.id)throw new Error('预约条件发生变化，请重新准备');
    if(body.authorized!==true)throw new Error('请先核对确认卡并勾选授权');
    await this.deps.engine.start(this.deps.planner.makeTask(body));this.deps.planner.state.phase='saved';s.planRunId=undefined;
    this.append(s,'assistant','预约任务已保存。可在任务区查看运行状态；有待支付订单时请到官网付款。');this.save(s);return this.get(s.id);
  }
}
