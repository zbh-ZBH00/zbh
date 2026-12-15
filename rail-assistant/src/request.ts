import { beijing, type Task } from './domain.js';
export interface RequestDraft {
  from?: string; to?: string; date?: string; maxTotal?: number; passengerCount?: number;
  departAfter?: string; departBefore?: string; arriveBy?: string;
  seat: string; mode: 'monitor'|'submit'; transfers: boolean; sameCity: boolean;
  issues: string[]; summary: string[]; parser: string;
}
export const localDate=(n:number)=>new Date(n+8*3600000).toISOString().slice(0,10);
const number=(s:string)=>/^\d+$/.test(s)?Number(s):({一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10}[s]??NaN);
function dayFor(token:string, now:number):string|undefined {
 const today=localDate(now),day=beijing(today+'T00:00');let m;
 if((m=token.match(/^(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?$/)))return `${m[1]}-${m[2]!.padStart(2,'0')}-${m[3]!.padStart(2,'0')}`;
 if((m=token.match(/^(\d{1,2})月(\d{1,2})日?$/))){let date=`${today.slice(0,4)}-${m[1]!.padStart(2,'0')}-${m[2]!.padStart(2,'0')}`;if(date<today)date=String(Number(today.slice(0,4))+1)+date.slice(4);return date;}
 const relative:Record<string,number>={'今天':0,'今日':0,'明天':1,'明早':1,'明晚':1,'后天':2,'大后天':3};if(token in relative)return localDate(day+relative[token]!*86400000);
 if((m=token.match(/^(下周|本周|这周|周|星期)([一二三四五六日天])$/))){const dow=new Date(day+8*3600000).getUTCDay()||7,want='一二三四五六日'.indexOf(m[2]==='天'?'日':m[2]!)+1;let delta=want-dow;if(m[1]==='下周')delta+=7;else if(!['本周','这周'].includes(m[1]!)&&delta<0)delta+=7;return localDate(day+delta*86400000);}
}
export function parseRequest(input:unknown, previous?:RequestDraft, now=Date.now()):RequestDraft {
 if(typeof input!=='string'||!input.trim()||input.length>600)throw new Error('请用 600 字以内描述行程');
 const out:RequestDraft={seat:'二等座',mode:'monitor',transfers:false,sameCity:false,...previous,issues:[],summary:[],parser:'local-rules'};
 let rest=input.trim();const remove=(s:string)=>{rest=rest.replace(s,' ');};
 // Arrival constraints are consumed first so their dates do not overwrite departure dates.
 const arrival=rest.match(/((?:\d{4}-\d{2}-\d{2}|\d{1,2}月\d{1,2}日?|下周[一二三四五六日天]|周[一二三四五六日天]|后天|明天|次日|第二天))?(上午|下午|晚上|中午)?(\d{1,2}|十|[一二三四五六七八九])(?:点|:|：)(\d{1,2}分?)?(?:之前|前)(?:到达|抵达|到)/);
 if(arrival)remove(arrival[0]);
 const dateTokens=rest.match(/\d{4}[-年/]\d{1,2}[-月/]\d{1,2}日?|\d{1,2}月\d{1,2}日?|大后天|后天|明天|明早|明晚|今天|今日|(?:下周|本周|这周|星期|周)[一二三四五六日天]/g)??[];
 if(dateTokens.length>1)out.issues.push('一次只支持一个出发日期，请明确要哪一天。');
 if(dateTokens[0]){out.date=dayFor(dateTokens[0],now);out.arriveBy=undefined;out.departAfter=undefined;out.departBefore=undefined;for(const d of dateTokens)remove(d);if(dateTokens[0]==='明晚'){out.departAfter='18:00';out.departBefore='23:59';}if(dateTokens[0]==='明早'){out.departAfter='06:00';out.departBefore='11:59';}}
 const route=rest.match(/从([\p{Script=Han}]{2,15}?)(?:到|去|→|->)([\p{Script=Han}]{2,15}?)(?=的|[\s，,。；;]|$)/u) ?? rest.match(/([\p{Script=Han}]{2,15}?)(?:到|去|→|->)([\p{Script=Han}]{2,15}?)(?=的|[\s，,。；;]|$)/u);
 if(route){out.from=route[1]!.replace(/^(?:请|帮我|我想|我要|查一下|查|抢|预约|从)+/,'').replace(/站$/,'');out.to=route[2]!.replace(/站$/,'');remove(route[0]);}
 const budget=rest.match(/(?:总预算|预算|总价|合计|不超过|最多花)\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|块)?(?:以内|以下)?/);if(budget){out.maxTotal=Number(budget[1]);remove(budget[0]);}
 const people=rest.match(/([1-5一二两三四五])\s*(?:个)?(?:成人|大人|人)/);if(people){out.passengerCount=number(people[1]!);remove(people[0]);}
 const seat=rest.match(/二等座|一等座|商务座|硬座|硬卧|软卧|无座/);if(seat){out.seat=seat[0];remove(seat[0]);}
 if(/(?:只|仅)(?:查票|查询|提醒|监控)|帮我盯|盯票/.test(rest))out.mode='monitor';
 else if(/自动(?:抢票|购票|下单)|帮我抢|预约抢票|到点(?:开抢|抢票)/.test(rest))out.mode='submit';
 if(/(?:接受|允许|可以)同城/.test(rest))out.sameCity=true;if(/不(?:接受|允许)同城|不换站/.test(rest))out.sameCity=false;
 if(/(?:可以|接受|允许)(?:一次|1次)?(?:中转|换乘)(?:一次|1次)?/.test(rest))out.transfers=true;if(/不(?:中转|换乘)|只要直达/.test(rest))out.transfers=false;
 const window=rest.match(/(\d{1,2})[:：](\d{2})\s*(?:到|至|[-—~～])\s*(\d{1,2})[:：](\d{2})/);if(window){out.departAfter=window[1]!.padStart(2,'0')+':'+window[2];out.departBefore=window[3]!.padStart(2,'0')+':'+window[4];remove(window[0]);}
 else {const period=rest.match(/早上|上午|下午|晚上|夜间/);if(period){const ranges:Record<string,string[]>={早上:['06:00','11:59'],上午:['06:00','11:59'],下午:['12:00','17:59'],晚上:['18:00','23:59'],夜间:['18:00','23:59']};[out.departAfter,out.departBefore]=ranges[period[0]]!;remove(period[0]);}}
 if(arrival&&out.date){let h=number(arrival[3]!);if(['下午','晚上','中午'].includes(arrival[2]??'')&&h<12)h+=12;const day=arrival[1]&&['次日','第二天'].includes(arrival[1])?localDate(beijing(out.date+'T00:00')+86400000):arrival[1]?dayFor(arrival[1],/^周/.test(arrival[1])?beijing(out.date+'T00:00'):now):out.date;out.arriveBy=day+'T'+String(h).padStart(2,'0')+':'+(arrival[4]?.replace('分','')??'00').padStart(2,'0');}
 rest=rest.replace(/(?:只|仅)(?:查票|查询|提醒|监控)|帮我盯着|帮我盯|盯票|自动(?:抢票|购票|下单)|预约抢票|到点(?:开抢|抢票)|(?:接受|允许|可以)同城(?:站)?|不(?:接受|允许)同城(?:站)?|不换站|(?:可以|接受|允许)(?:一次|1次)?(?:中转|换乘)(?:一次|1次)?|不(?:中转|换乘)|只要直达/g,' ');
 rest=rest.replace(/高铁|动车|直达|优先|尽量|出发|出行|没票|有票|帮我|请|我想|我要|订票|抢票|车票|查票|查询|看看|一下|预约|改成|改为|预算|成人票|普通|要|的|就|再|和|及|都|，|。|、|；|,|;|！|!|\s/g,'');
 if(rest)out.issues.push('以下表达尚未可靠识别，请改写或使用表单明确条件：'+rest.slice(0,80));
 if(!out.from||!out.to)out.issues.push('请补充出发地和目的地，例如“从北京南到上海虹桥”。');
 if(!out.date)out.issues.push('请补充出发日期。');
 else try{if(beijing(out.date+'T23:59')<=now)out.issues.push('出发日期已过期。');}catch{out.issues.push('日期不存在，请重新填写。');}
 if(out.from===out.to&&out.from)out.issues.push('出发地与目的地不能相同。');
 for(const v of [out.departAfter,out.departBefore])if(v&&!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v))out.issues.push('出发时间无效。');
 if(out.departAfter&&out.departBefore&&out.departAfter>out.departBefore)out.issues.push('跨午夜出发范围请拆成一个明确的出发日期。');
 if(out.arriveBy)try{if(beijing(out.arriveBy)<=beijing(out.date!+'T00:00'))out.issues.push('到达截止须晚于出发日开始。');}catch{out.issues.push('最晚到达时间无效。');}
 if(out.maxTotal!==undefined&&(!Number.isFinite(out.maxTotal)||out.maxTotal<=0||out.maxTotal>100000))out.issues.push('预算应为全部乘车人合计，且在 0 到 100000 元之间。');
 out.summary=summarizeRequest(out);
 return out;
}
export function summarizeRequest(out: Omit<RequestDraft, 'summary'|'parser'|'issues'>): string[] {
 return [`${out.date??'日期待补充'} · ${out.from??'出发地待补充'} → ${out.to??'目的地待补充'}`,`${out.seat} · ${out.passengerCount?out.passengerCount+' 人':'人数待确认'} · ${out.maxTotal?'总预算 ¥'+out.maxTotal:'预算待确认'}`,`出发 ${out.departAfter??'00:00'}—${out.departBefore??'23:59'}${out.arriveBy?' · 最晚到达 '+out.arriveBy.replace('T',' '):''}`,`${out.sameCity?'接受同城备选':'不自动扩大车站'} · ${out.transfers?'可查一次中转（只作方案，不自动分段购买）':'直达优先'} · ${out.mode==='monitor'?'仅监控提醒':'拟预约自动尝试，保存时另行授权'}`];
}
export function constraintsOf(d:RequestDraft):Pick<Task,'departAfter'|'departBefore'|'arriveBy'|'mode'>{return {mode:d.mode,...(d.departAfter?{departAfter:d.departAfter}:{}),...(d.departBefore?{departBefore:d.departBefore}:{}),...(d.arriveBy?{arriveBy:d.arriveBy}:{})};}
