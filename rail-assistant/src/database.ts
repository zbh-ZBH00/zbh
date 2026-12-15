import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { FileStore, type StateStore } from './store.js';
import type { Conversation } from './harness.js';
import type { Snapshot } from './domain.js';
export class SqliteStore implements StateStore {
 private db:DatabaseSync;
 constructor(dir:string){
  mkdirSync(dir,{recursive:true});this.db=new DatabaseSync(join(dir,'rail.sqlite'));
  this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS current_state (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL); CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, updated TEXT NOT NULL, payload TEXT NOT NULL); CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, updated TEXT NOT NULL, payload TEXT NOT NULL); CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY, updated TEXT NOT NULL, payload TEXT NOT NULL);');
  if(!this.read()){const old=new FileStore(dir).read();if(old){if(old.task&&!old.taskId)old.taskId=randomUUID();this.write(old);}}
 }
 read():Snapshot|undefined{const row=this.db.prepare('SELECT payload FROM current_state WHERE id=1').get() as {payload:string}|undefined;return row?JSON.parse(row.payload):undefined;}
 write(s:Snapshot){this.db.exec('BEGIN IMMEDIATE');try{const payload=JSON.stringify(s);this.db.prepare('INSERT INTO current_state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(payload);if(s.taskId)this.db.prepare('INSERT INTO tasks VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,payload=excluded.payload').run(s.taskId,s.updatedAt,payload);this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}}
 history():Snapshot[]{return (this.db.prepare('SELECT payload FROM tasks ORDER BY updated DESC LIMIT 30').all() as {payload:string}[]).map(r=>JSON.parse(r.payload));}
 saveRun(id:string,payload:unknown){this.db.prepare('INSERT INTO runs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,payload=excluded.payload').run(id,new Date().toISOString(),JSON.stringify(payload));}
 loadRun(id:string):unknown {const row=this.db.prepare('SELECT payload FROM runs WHERE id=?').get(id) as {payload:string}|undefined;return row?JSON.parse(row.payload):undefined;}
 saveConversation(id:string,value:Conversation){this.db.prepare('INSERT INTO conversations VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,payload=excluded.payload').run(id,value.updatedAt,JSON.stringify(value));}
 loadConversation(id:string):Conversation|undefined{const row=this.db.prepare('SELECT payload FROM conversations WHERE id=?').get(id) as {payload:string}|undefined;return row?JSON.parse(row.payload):undefined;}
 listConversations():{id:string;title:string;updatedAt:string}[]{return (this.db.prepare('SELECT payload FROM conversations ORDER BY updated DESC LIMIT 30').all() as {payload:string}[]).map(r=>{const s=JSON.parse(r.payload) as Conversation;return{id:s.id,title:s.title,updatedAt:s.updatedAt};});}
 close(){this.db.close();}
}
