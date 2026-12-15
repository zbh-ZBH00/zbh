import {mkdir,writeFile} from 'node:fs/promises';
import {McpGateway} from '../src/mcp.js';
import {TravelAgent} from '../src/agent.js';
const g=new McpGateway(),a=new TravelAgent(g);const date=new Date(Date.now()+86400000+8*3600000).toISOString().slice(0,10);
try{const r=await a.parse(`${date}从北京南到上海虹桥，二等座，1人，总预算1500元，只提醒`);await a.search(r.id);const deadline=Date.now()+100000;while(a.busy&&Date.now()<deadline)await new Promise(r=>setTimeout(r,250));const result=a.get(r.id);await mkdir('test-results',{recursive:true});await writeFile('test-results/mcp-query-check.json',JSON.stringify(result,null,2));console.log(JSON.stringify({phase:result.phase,count:result.candidates.length,message:result.message,first:result.candidates[0],submitted:false},null,2));if(result.phase!=='ready')process.exitCode=1;}finally{await a.close();}
