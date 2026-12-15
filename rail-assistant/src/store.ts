import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { join } from 'node:path';
import type { Snapshot } from './domain.js';
export interface StateStore { read(): Snapshot | undefined; write(state: Snapshot): void }
export class FileStore implements StateStore {
  private file: string;
  constructor(dir: string) { mkdirSync(dir, { recursive: true }); this.file = join(dir, 'state.json'); }
  read(): Snapshot | undefined {
    if (!existsSync(this.file)) return;
    const s = JSON.parse(readFileSync(this.file, 'utf8')) as Snapshot;
    if (s.version !== 1 || !Array.isArray(s.events) || typeof s.phase !== 'string') throw new Error('任务记录损坏，请保留 data/state.json 并人工核对官网订单后修复');
    return s;
  }
  write(state: Snapshot): void {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    const fd = openSync(tmp, 'r+'); try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, this.file);
  }
}
