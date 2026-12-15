import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserAdapter } from '../src/browser.js';
const dir=await mkdtemp(join(tmpdir(),'rail-sale-check-'));
const adapter=new BrowserAdapter(dir,{headless:true});
const trip={from:'北京南',to:'上海虹桥',date:new Date(Date.now()+15*86400000+8*3600000).toISOString().slice(0,10)};
try { await adapter.open(); const result=await adapter.saleTime(trip,new AbortController().signal);console.log(JSON.stringify(result,null,2)); await mkdir('test-results',{recursive:true});await writeFile('test-results/official-sale-check.json',JSON.stringify({trip,result,loginVerified:false,finalSubmissionAttempted:false},null,2));if(!result.startAt)process.exitCode=1; }
finally {await adapter.close();await rm(dir,{recursive:true,force:true});}
