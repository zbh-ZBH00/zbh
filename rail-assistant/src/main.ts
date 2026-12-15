import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { BrowserAdapter } from './browser.js';
import { SqliteStore } from './database.js';
import { Engine } from './engine.js';
import { startServer } from './server.js';
import { loadDecisionConfig } from './decision-config.js';
import { createDecisionRuntime } from './providers/index.js';

// Works in both src/main.ts and dist/src/main.js.
const root = fileURLToPath(new URL(import.meta.url.includes('/dist/') ? '../..' : '..', import.meta.url));
// Validate configuration before acquiring the process lock or opening the browser.
const decision = createDecisionRuntime(await loadDecisionConfig(root));
const data = process.env.RAIL_ASSISTANT_DATA_DIR ? resolve(process.env.RAIL_ASSISTANT_DATA_DIR) : resolve(root, 'data');
await mkdir(data, { recursive: true });
const lockPath = resolve(data, 'app.lock');
async function acquireLock() {
  try { return await open(lockPath, 'wx'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const pid = Number(await readFile(lockPath, 'utf8'));
    let alive = true;
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('启动锁无效。确认没有助手运行后，删除 data/app.lock 再启动。');
    try { process.kill(pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') alive = false; }
    if (alive) throw new Error('已有助手进程运行，请使用已打开的窗口，或先关闭上一助手。');
    await unlink(lockPath); return open(lockPath, 'wx');
  }
}
const lock = await acquireLock(); await lock.writeFile(String(process.pid)); await lock.close();
const adapter = new BrowserAdapter(data);
const repository = new SqliteStore(data);
let engine: Engine;
let app: Awaited<ReturnType<typeof startServer>>;
let exiting = false;
try {
  engine = new Engine(adapter, repository);
  app = await startServer({ engine, adapter, repository, conversationRepository: repository, decisionProvider: decision.provider, decisionTimeoutMs: decision.timeoutMs, decisionDescription: decision.description, publicDir: resolve(root, 'public'), onQuit: shutdown });
  await writeFile(resolve(data, 'instance.json'), JSON.stringify({ pid: process.pid, port: Number(new URL(app.origin).port), token: app.token, desktop: process.env.RAIL_ASSISTANT_DESKTOP ?? '' }), { mode: 0o600 });
} catch (e) { await unlink(lockPath).catch(() => {}); throw e; }
console.log('12306 本地助手已启动。此窗口请保持打开；按 Ctrl+C 停止。');
console.log('控制界面：' + app.url);
if (!process.argv.includes('--no-open')) {
  // Use a fixed executable, an argument array, and no shell interpolation.
  const child = spawn('explorer.exe', [app.url], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => console.log('请复制上面的地址到浏览器打开。')); child.unref();
  await adapter.open().catch(() => console.log('官网浏览器暂未打开。请在控制界面点击“打开官网登录”。'));
}
async function shutdown() {
  if (exiting) return; exiting = true;
  if (engine.busy) await engine.pause();
  await app.close(); await adapter.close().catch(() => {}); repository.close(); await unlink(resolve(data, 'instance.json')).catch(() => {}); await unlink(lockPath).catch(() => {}); process.exit(0);
}
process.on('SIGINT', () => void shutdown()); process.on('SIGTERM', () => void shutdown());
