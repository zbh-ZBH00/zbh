import { randomUUID } from 'node:crypto';
import { beijing, withinTime, type Candidate, type Seat } from './domain.js';
import type { RequestDraft } from './request.js';
import { LocalDecisionProvider, decisionRequest, requestDecision, validateDecision, type DecisionProvider } from './decision-provider.js';
import type { QueryGateway } from './mcp.js';
export interface Itinerary { id:string; legs:Candidate[]; price?:number; available:boolean; duration:number; fetchedAt:string; source:string; notes:string[] }
export interface AgentRun { id:string; request:RequestDraft; phase:'draft'|'searching'|'ready'|'error'|'cancelled'; message:string; candidates:Itinerary[]; trace:{role:string;at:string;message:string}[]; fromOptions:string[];toOptions:string[]; updatedAt:string }
export interface RunRepository {saveRun(id:string,payload:unknown):void;loadRun(id:string):unknown;}
const record=(v:unknown):Record<string,unknown>|undefined=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:undefined;
const minute=(s:unknown)=>typeof s==='string'&&/^\d{1,3}:[0-5]\d$/.test(s)?Number(s.split(':')[0])*60+Number(s.split(':')[1]):NaN;
const station=(s:unknown)=>typeof s==='string'&&/^[\p{Script=Han}A-Za-z· ]{1,25}$/u.test(s)?s:undefined;
function leg(value:unknown,date:string,seat:string):Candidate|undefined{
 const r=record(value);if(!r||typeof r.start_train_code!=='string'||!/^([GDCZTKYS])?\d{1,5}$/.test(r.start_train_code)||!station(r.from_station)||!station(r.to_station)||!Number.isFinite(minute(r.lishi))||typeof r.start_time!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(r.start_time))return;
 const prices=Array.isArray(r.prices)?r.prices.map(record).filter(p=>p?.seat_name===seat):[];if(!prices.length)return;
 // Use the maximum published fare for this seat when the source contains a range.
 const amounts=prices.map(p=>p!.price).filter((p):p is number=>typeof p==='number'&&Number.isFinite(p)&&p>0);
 const avail=prices.map(p=>p!.num).map(n=>n==='有'?99:typeof n==='string'&&/^\d+$/.test(n)?Number(n):typeof n==='number'?n:0);
 return {train:r.start_train_code,seat:seat as Seat,from:String(r.from_station),to:String(r.to_station),date,departure:r.start_time,arrival:typeof r.arrive_time==='string'?r.arrive_time:undefined,duration:String(r.lishi),price:amounts.length===prices.length?Math.max(...amounts):undefined,available:Math.min(...avail),rowId:''};
}
export function normalizeRoutes(raw:unknown,d:RequestDraft,transfer:boolean,fetchedAt=new Date().toISOString()):Itinerary[]{
 if(!Array.isArray(raw))throw new Error('查询结果格式变化，不能视为没有车票');const result:Itinerary[]=[];
 for(const value of raw){const r=record(value);if(!r || (!transfer && (!Array.isArray(r.prices) || !station(r.from_station) || !station(r.to_station) || !Number.isFinite(minute(r.lishi)))) || (transfer && !Array.isArray(r.ticketList))) throw new Error('票源结构变化，无法确认方案');let legs:Candidate[]=[];
  if(transfer){if(!Array.isArray(r.ticketList)||r.ticketList.length!==2||r.same_station!==true)continue;const first=leg(r.ticketList[0],d.date!,d.seat);if(!first)continue;
   // Require a dated second departure from the provider; never infer a transfer day from clock time alone.
   const day=typeof r.middle_date==='string'?r.middle_date.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3'):'';
   try{beijing(day+'T00:00');}catch{continue;}const second=leg(r.ticketList[1],day,d.seat);if(!second||first.to!==second.from)continue;
   const firstEnd=beijing(first.date+'T'+first.departure)+minute(first.duration)*60000,gap=(beijing(second.date+'T'+second.departure)-firstEnd)/60000;if(gap<45||gap>360)continue;legs=[first,second];
  }else{const one=leg(r,d.date!,d.seat);if(!one)continue;legs=[one];}
  const first=legs[0]!,last=legs.at(-1)!;if(!d.sameCity&&(first.from!==d.from||last.to!==d.to))continue;
  const duration=(beijing(last.date+'T'+last.departure)+minute(last.duration)*60000-beijing(first.date+'T'+first.departure))/60000;
  if(!withinTime({...d,date:d.date!},{...first,duration:`${Math.floor(duration/60)}:${String(duration%60).padStart(2,'0')}`}))continue;
  const price=legs.every(l=>l.price!==undefined)?Math.round(legs.reduce((s,l)=>s+l.price!,0)*100)/100:undefined;
  if(d.maxTotal!==undefined&&d.passengerCount&&price!==undefined&&price*d.passengerCount>d.maxTotal)continue;
  const available=legs.every(l=>typeof l.available==='number'&&l.available>=(d.passengerCount??1));
  result.push({id:randomUUID(),legs,price,available,duration,fetchedAt,source:'12306-mcp@0.3.10',notes:[...(price===undefined?['票价未知，需官网核对']:[]),...(!d.passengerCount?['余票按 1 人展示，同行人数待确认']:[]),...(legs.length>1?['同站换乘至少 45 分钟；分段票不保证同时买到，仅供人工购票参考']:[])]});
 }
 return result.sort((a,b)=>Number(b.available)-Number(a.available)||a.legs.length-b.legs.length||a.duration-b.duration).slice(0,12);
}
export class TravelAgent {
 private runs=new Map<string,AgentRun>(); private active?:{id:string;controller:AbortController;promise:Promise<void>};
 private deciding?: { controller: AbortController; promise: Promise<AgentRun> };
 constructor(private gateway:QueryGateway,private repo?:RunRepository,private decisionProvider:DecisionProvider=new LocalDecisionProvider(),private decisionTimeoutMs=15000){}
 get providerId(){return this.decisionProvider.id;}
 get busy(){return !!this.active || !!this.deciding;}
 acceptProposal(value:unknown,providerId:string):AgentRun {
  if(this.busy)throw new Error('已有行程操作正在进行');
  const request=validateDecision(value,providerId,Date.now());
  const run:AgentRun={id:randomUUID(),request,phase:'draft',message:'行程已更新，请核对条件。',candidates:[],trace:[],fromOptions:[],toOptions:[],updatedAt:new Date().toISOString()};this.save(run);return run;
 }
 async waitForSearch(){await this.active?.promise;}
 async parse(text:unknown,parent?:string):Promise<AgentRun>{
  if(this.busy)throw new Error('已有行程操作正在进行');
  if(typeof text!=='string'||!text.trim()||text.length>600)throw new Error('请用 600 字以内描述行程');
  const previous=parent?decisionRequest(this.get(parent).request):undefined;
  const controller=new AbortController(),id=randomUUID();
  const promise=(async()=>{
   const request=await requestDecision(this.decisionProvider,{version:1,requestId:id,text,previous,now:new Date().toISOString(),timeZone:'Asia/Shanghai'},controller.signal,this.decisionTimeoutMs);
   controller.signal.throwIfAborted();
   const run:AgentRun={id,request,phase:'draft',message:request.issues.length?'请补充或修改以下条件':'已理解行程，请核对后查询或准备预约。',candidates:[],trace:[],fromOptions:[],toOptions:[],updatedAt:new Date().toISOString()};this.save(run);return run;
  })();
  this.deciding={controller,promise};try{return await promise;}finally{this.deciding=undefined;}
 }
 get(id:string):AgentRun{if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw new Error('行程标识无效');const r=this.runs.get(id)??this.repo?.loadRun(id) as AgentRun|undefined;if(!r)throw new Error('行程不存在，请重新描述');if(r.phase==='searching'&&this.active?.id!==id){r.phase='cancelled';r.message='上次查询已中断，请重新查询。';}return r;}
 private save(r:AgentRun){r.updatedAt=new Date().toISOString();this.runs.set(r.id,r);if(this.runs.size>50)this.runs.delete(this.runs.keys().next().value!);this.repo?.saveRun(r.id,r);}
 private log(r:AgentRun,role:string,message:string){r.trace.push({role,at:new Date().toISOString(),message});this.save(r);}
 async search(id:string){if(this.busy)throw new Error('已有查询正在进行');const r=this.get(id);if(r.request.issues.length)throw new Error('请先补全行程条件');r.phase='searching';r.message='正在通过只读查询工具查找方案';r.candidates=[];r.trace=[];const controller=new AbortController();
  const promise=this.query(r,controller.signal).catch(()=>{r.phase=controller.signal.aborted?'cancelled':'error';r.message=controller.signal.aborted?'已取消查询':'票源查询未完成，不能视为无票。可重试，或直接准备预约。';this.save(r);}).finally(()=>{this.active=undefined;});this.active={id,controller,promise};this.save(r);
 }
 private async query(r:AgentRun,signal:AbortSignal){let calls=0;const start=Date.now();const call=async(name:string,args:Record<string,unknown>)=>{if(++calls>8||Date.now()-start>120000)throw new Error('查询预算已用尽');signal.throwIfAborted();this.log(r,'查询工具',name);return this.gateway.call(name,args,signal);};const d=r.request;
  const names=record(await call('get-station-code-by-names',{stationNames:d.from+'|'+d.to}));const from=record(names?.[d.from!]),to=record(names?.[d.to!]);
  if(!from?.station_code||!to?.station_code)throw new Error('车站无法识别');
  r.fromOptions=[d.from!];r.toOptions=[d.to!];
  if(d.sameCity){for(const [key,name]of [['fromOptions',d.from],['toOptions',d.to]] as const){try{const stations=await call('get-stations-code-in-city',{city:name});if(Array.isArray(stations))r[key]=stations.map(record).map(s=>station(s?.station_name)).filter((s):s is string=>!!s);}catch{signal.throwIfAborted();}}}
  // Bound station combinations and disclose partial coverage instead of implying an exhaustive search.
  const pairs:{from:string;to:string}[]=[];for(const f of r.fromOptions)for(const t of r.toOptions)if(f!==t)pairs.push({from:f,to:t});
  const maxPairs=d.transfers?2:3;if(pairs.length>maxPairs)this.log(r,'范围说明',`同城站较多，本次只查前 ${maxPairs} 个组合；未覆盖全部车站。`);
  for(const p of pairs.slice(0,maxPairs)){const args={date:d.date,fromStation:p.from,toStation:p.to,format:'json',trainFilterFlags:'GD',sortFlag:'duration',limitedNum:40};const raw=await call('get-tickets',args);const strict={...d,from:p.from,to:p.to,sameCity:false};r.candidates.push(...normalizeRoutes(raw,strict,false));}
  if(d.transfers){const raw=await call('get-interline-tickets',{date:d.date,fromStation:d.from,toStation:d.to,format:'json',trainFilterFlags:'GD',showWZ:false,limitedNum:10});r.candidates.push(...normalizeRoutes(raw,{...d,sameCity:false},true));}
  signal.throwIfAborted();this.log(r,'约束校验','按日期、站点、席别、人数、预算和完整到达时间过滤；中转只展示同站且留足换乘时间的方案。');
  r.candidates.sort((a,b)=>Number(b.available)-Number(a.available)||a.legs.length-b.legs.length||a.duration-b.duration);r.candidates=r.candidates.slice(0,12);r.phase='ready';r.message=r.candidates.length?'这是查询快照，提交前会重新核验。':'本次查询范围内没有符合条件的方案；不是全网无票，也可能尚未开售。';this.save(r);
 }
 appointment(id:string,candidateId?:string):{trip:{from:string;to:string;date:string};request:RequestDraft}{const r=this.get(id),d=structuredClone(r.request);if(r.phase==='searching'||d.issues.length)throw new Error('请先完成条件确认');if(d.seat!=='二等座')throw new Error('自动预约当前仅支持二等座，可在官网购买其他席别');
  if(candidateId){if(Date.now()-Date.parse(r.updatedAt)>10*60000)throw new Error('方案已过期，请重新查询');const c=r.candidates.find(c=>c.id===candidateId);if(!c||c.legs.length!==1)throw new Error('中转方案仅供官网人工购票，不自动分段下单');d.from=c.legs[0]!.from;d.to=c.legs[0]!.to;}
  else if(d.sameCity||d.transfers)throw new Error('请先从查询结果选择一个直达区间，或明确“不换站、只要直达”后预约');
  d.sameCity=false;d.transfers=false;return{trip:{from:d.from!,to:d.to!,date:d.date!},request:d};
 }
 async cancel(){if(this.deciding){this.deciding.controller.abort();await this.deciding.promise.catch(()=>{});}if(this.active){this.active.controller.abort();await this.active.promise;}}
 async close(){await this.cancel();await this.gateway.close();}
}
