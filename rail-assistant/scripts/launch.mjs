import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const dataDir = process.env.RAIL_ASSISTANT_DATA_DIR ? resolve(process.env.RAIL_ASSISTANT_DATA_DIR) : resolve(root, 'data');
const noOpen = process.argv.includes('--no-open');
const desktopProbe = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolve(root, 'scripts/desktop-name.ps1')], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
const desktopName = desktopProbe.status === 0 ? desktopProbe.stdout.trim() : '';
process.env.RAIL_ASSISTANT_DESKTOP = desktopName;
async function reopen() {
  let info;
  try { info = JSON.parse(await readFile(resolve(dataDir, 'instance.json'), 'utf8')); } catch { return false; }
  if (!Number.isSafeInteger(info.pid) || !Number.isSafeInteger(info.port) || info.port < 1 || info.port > 65535 || !/^[a-f0-9]{64}$/.test(info.token)) return false;
  const origin = `http://127.0.0.1:${info.port}`;
  let state;
  try {
    process.kill(info.pid, 0);
    const response = await fetch(origin + '/api/state', { headers: { 'X-Session-Token': info.token }, signal: AbortSignal.timeout(2000) });
    if (!response.ok) return false;
    state = await response.json(); if (state.version !== 1) return false;
  } catch { return false; }
  if (!desktopName || !info.desktop || desktopName !== info.desktop) {
    if (state.busy || state.intent || state.task && !['idle', 'complete', 'stopped'].includes(state.phase)) throw new Error('旧助手运行在另一个桌面且保有任务。请先在旧控制页面停止任务、核对订单并退出，再从当前桌面启动。');
    console.log('正在退出另一桌面的空闲助手，以便在当前桌面显示登录窗口……');
    const quit = await fetch(origin + '/api/app/quit', { method: 'POST', headers: { 'X-Session-Token': info.token, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true }), signal: AbortSignal.timeout(5000) });
    if (!quit.ok) throw new Error('旧助手无法自动退出。请在旧控制页面点击“退出助手”，再重新启动。');
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      try { process.kill(info.pid, 0); } catch (e) { if (e.code === 'ESRCH') return false; }
    }
    throw new Error('旧助手仍在退出，请稍候再双击启动。');
  }
  const url = `${origin}/#${info.token}`;
  console.log('助手已在运行，正在打开已有控制界面。');
  console.log('控制界面：' + url);
  if (!noOpen) {
    await new Promise((ok, fail) => {
      const child = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', fail); child.once('spawn', () => { child.unref(); ok(); });
    });
  }
  return true;
}
async function run(command, args) {
  const child = spawn(command, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok); });
  if (code !== 0) throw new Error(`启动步骤失败，退出码：${code ?? '进程中断'}`);
}
try {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('需要 Node.js 24 或更新版本。');
  if (!await reopen()) {
    if (!['playwright/package.json','12306-mcp/build/index.js','@modelcontextprotocol/sdk/package.json'].every(file => existsSync(resolve(root, 'node_modules', file)))) {
      console.log('首次启动，正在安装固定版本依赖……');
      await run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd ci --no-audit --no-fund']);
    }
    console.log('正在检查并编译助手……');
    await run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd run build']);
    await run(process.execPath, ['dist/src/main.js', ...(noOpen ? ['--no-open'] : [])]);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : '启动未完成。');
  process.exitCode = 1;
}
