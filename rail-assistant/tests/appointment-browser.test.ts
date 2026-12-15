import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { startServer } from '../src/server.js';
import { Engine } from '../src/engine.js';
import { BrowserAdapter } from '../src/browser.js';
import { FakeAdapter, MemoryStore, task, row } from './helpers.js';
import { fixture } from './fixture.js';
import type { SaleTime, Task } from '../src/domain.js';
class ReadyAdapter extends FakeAdapter {
 async saleTime():Promise<SaleTime>{return {startAt:task().startAt,message:'官网起售时间测试',source:'fixture',checkedAt:new Date().toISOString()};}
 async query(t:Task){this.queries++;return [row(t,{train:'G101'})];}
}
test('预约首页：三项行程、自动读人读时间、保存后自动选票、不输入车次', {timeout:60000},async()=>{
 const adapter=new ReadyAdapter(),engine=new Engine(adapter,new MemoryStore());const app=await startServer({adapter,engine,publicDir:resolve('public')});const browser=await chromium.launch({channel:'msedge',headless:true});
 try{const page=await browser.newPage({viewport:{width:1360,height:1000}});const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(app.origin + "/booking#" + app.token);
 await page.locator('[name="from"]').fill('北京南');await page.locator('[name="to"]').fill('上海虹桥');await page.locator('#connect').click();await page.locator('#confirmCard').waitFor({state:'visible'});
 assert.equal(await page.locator('[name="trains"]').count(),0);assert.equal(await page.locator('#passengers input:checked').count(),0);assert.ok(await page.locator('[name="startAt"]').inputValue());assert.equal(adapter.queries,0);
 await page.getByLabel('测试甲',{exact:true}).check();await page.locator('[name="maxTotal"]').fill('1000');await page.locator('#authorize').check();await mkdir('test-results',{recursive:true});await page.screenshot({path:'test-results/appointment-confirm.png',fullPage:true});
 await page.locator('#save').click();await page.waitForFunction(()=>document.querySelector('#phase')?.textContent==='请支付');assert.equal(adapter.commits,1);assert.equal(engine.state.task?.autoSelect,true);assert.deepEqual(engine.state.task?.trains,[]);
 await page.screenshot({path:'test-results/appointment-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});await page.screenshot({path:'test-results/appointment-mobile.png',fullPage:true});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);
 }finally{await browser.close();await engine.stop();await app.close();}
});
test('预约首页：起售读取失败时补填；未授权或伪造乘车人不能保存', {timeout:60000},async()=>{
 const adapter=new FakeAdapter(),engine=new Engine(adapter,new MemoryStore());const app=await startServer({adapter,engine,publicDir:resolve('public')});const browser=await chromium.launch({channel:'msedge',headless:true});
 try{const page=await browser.newPage();await page.goto(app.origin + "/booking#" + app.token);await page.locator('[name="from"]').fill('北京南');await page.locator('[name="to"]').fill('上海虹桥');await page.locator('#connect').click();await page.locator('#confirmCard').waitFor({state:'visible'});assert.equal(await page.locator('[name="startAt"]').inputValue(),'');
 const headers={'X-Session-Token':app.token,'Content-Type':'application/json',Origin:app.origin};const body={authorized:false,passengers:['测试甲'],startAt:task().startAt,maxTotal:500};
 assert.equal((await fetch(app.origin+'/api/plan/save',{method:'POST',headers,body:JSON.stringify(body)})).status,400);assert.equal((await fetch(app.origin+'/api/plan/save',{method:'POST',headers,body:JSON.stringify({...body,authorized:true,passengers:['伪造']})})).status,400);assert.equal(adapter.commits,0);
 }finally{await browser.close();await engine.stop();await app.close();}
});
test('Edge 模拟官网：无需指定车次自动选票、提交、识别已有已支付订单', {timeout:60000},async()=>{
 const t=task({autoSelect:true,trains:[],seats:['二等座']}),f=await fixture(t),dir=await mkdtemp(join(tmpdir(),'rail-auto-browser-'));const adapter=new BrowserAdapter(dir,{headless:true,baseURL:f.origin});
 try{await adapter.open();const e=new Engine(adapter,new MemoryStore());await e.start(t);await e.waitForIdle();assert.equal(e.state.phase,'payment',e.state.message);assert.equal(f.state.submitted,1);f.state.status='complete';await e.resume();await e.waitForIdle();assert.equal(e.state.phase,'complete',e.state.message);assert.equal(f.state.submitted,1);}
 finally{await adapter.close();await f.close();await rm(dir,{recursive:true,force:true});}
});
