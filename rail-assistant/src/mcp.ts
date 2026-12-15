import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const allow=new Set(['get-station-code-by-names','get-stations-code-in-city','get-tickets','get-interline-tickets']);
export interface QueryGateway { call(name:string,args:Record<string,unknown>,signal:AbortSignal):Promise<unknown>; close():Promise<void>; }
export class McpGateway implements QueryGateway {
 private client?:Client;private connecting?:Promise<void>;private transport?:StdioClientTransport;
 status='尚未连接';
 private async connect(signal:AbortSignal){
  if(this.client)return;if(this.connecting)return this.connecting;
  this.connecting=(async()=>{
   this.status='连接中';const client=new Client({name:'rail-assistant-query',version:'0.2.0'},{capabilities:{}});
   const transport=new StdioClientTransport({command:process.execPath,args:[require.resolve('12306-mcp')],stderr:'pipe',maxBufferSize:4*1024*1024});
   transport.stderr?.on('data',()=>{});this.transport=transport;
   try{await client.connect(transport,{timeout:25000,signal});const list=await client.listTools({}, {timeout:10000,signal});if(![...allow].every(n=>list.tools.some(t=>t.name===n)))throw new Error('schema');this.client=client;this.status='已连接 · 查询只读';}
   catch{await transport.close().catch(()=>{});this.status='连接失败';throw new Error('查询 MCP 未能连接，请检查网络后重试；预约入口仍可使用。');}
  })().finally(()=>{this.connecting=undefined;});return this.connecting;
 }
 async call(name:string,args:Record<string,unknown>,signal:AbortSignal):Promise<unknown>{
  if(!allow.has(name))throw new Error('工具不在只读白名单中');signal.throwIfAborted();
  if(JSON.stringify(args).length>4096)throw new Error('查询参数过长');
  await this.connect(signal);signal.throwIfAborted();
  const result=await this.client!.callTool({name,arguments:args},undefined,{timeout:25000,signal});
  if(result.isError)throw new Error('票源返回查询错误，不能视为无票');
  const text=(result.content as {type:string;text?:string}[]).filter(c=>c.type==='text').map(c=>c.text??'').join('\n');
  if(text.length>2*1024*1024)throw new Error('查询结果过大');
  try{return JSON.parse(text);}catch{throw new Error('票源未返回可验证的数据，不能视为无票；请稍后重试或到官网查询。');}
 }
 async close(){await this.client?.close().catch(()=>{});await this.transport?.close().catch(()=>{});this.client=undefined;this.transport=undefined;this.status='尚未连接';}
}
