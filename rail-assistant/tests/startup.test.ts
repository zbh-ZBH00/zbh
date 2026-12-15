import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('Windows CMD 启动完整服务、再次启动复用已有界面、直接重复进程被阻止', { timeout: 30000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rail-launch-'));
  const env = { ...process.env, RAIL_ASSISTANT_DATA_DIR: dir };
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'start.cmd --no-open'], { cwd: resolve('.'), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.end();
  const closed = new Promise<void>(resolve => child.once('exit', () => resolve()));
  let replacement: ReturnType<typeof spawn> | undefined;
  let replacementClosed: Promise<void> | undefined;
  let output = '';
  const ready = new Promise<string>((resolve, reject) => {
    child.on('error', reject); child.stderr.on('data', data => { output += data; });
    child.stdout.on('data', data => { output += data; const url = output.match(/http:\/\/127\.0\.0\.1:\d+\/#\w+/)?.[0]; if (url) resolve(url); });
    child.once('exit', () => reject(new Error(output)));
  });
  try {
    const url = await ready; const page = await fetch(url); assert.equal(page.status, 200); assert.match(await page.text(), /启程/);
    const reopened = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'start.cmd --no-open'], { cwd: resolve('.'), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    reopened.stdin.end(); let reopenOutput = '';
    reopened.stdout.on('data', data => { reopenOutput += data; }); reopened.stderr.on('data', data => { reopenOutput += data; });
    const reopenCode = await new Promise<number | null>((resolve, reject) => { reopened.on('error', reject); reopened.on('exit', resolve); });
    assert.equal(reopenCode, 0, reopenOutput); assert.match(reopenOutput, /助手已在运行/); assert.ok(reopenOutput.includes(url));
    const duplicate = spawn(process.execPath, [resolve('dist/src/main.js'), '--no-open'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let error = ''; duplicate.stderr.on('data', data => { error += data; });
    const exitCode = await new Promise<number | null>((resolve, reject) => { duplicate.on('error', reject); duplicate.on('exit', resolve); });
    assert.notEqual(exitCode, 0); assert.match(error, /已有助手进程运行/);
    const instancePath = join(dir, 'instance.json');
    const info = JSON.parse(await readFile(instancePath, 'utf8'));
    info.desktop = 'different-desktop-for-test'; await writeFile(instancePath, JSON.stringify(info));
    replacement = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'start.cmd --no-open'], { cwd: resolve('.'), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    replacement.stdin!.end();
    replacementClosed = new Promise<void>(resolve => replacement!.once('exit', () => resolve()));
    let replacementOutput = '';
    const replacementUrl = await new Promise<string>((resolve, reject) => {
      replacement!.on('error', reject);
      replacement!.stdout!.on('data', data => { replacementOutput += data; const next = replacementOutput.match(/http:\/\/127\.0\.0\.1:\d+\/#\w+/)?.[0]; if (next) resolve(next); });
      replacement!.stderr!.on('data', data => { replacementOutput += data; });
      replacement!.once('exit', () => reject(new Error(replacementOutput)));
    });
    await closed; assert.notEqual(replacementUrl, url); assert.match(replacementOutput, /另一桌面的空闲助手/);
    const parsed = new URL(replacementUrl);
    const quit = await fetch(parsed.origin + '/api/app/quit', { method: 'POST', headers: { Origin: parsed.origin, 'Content-Type': 'application/json', 'X-Session-Token': parsed.hash.slice(1) }, body: JSON.stringify({ confirmed: true }) });
    assert.equal(quit.status, 200); await replacementClosed;
  } finally { child.kill(); replacement?.kill(); await closed; await replacementClosed; await rm(dir, { recursive: true, force: true }); }
});
