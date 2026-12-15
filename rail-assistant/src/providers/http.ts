import type { ConnectionConfig } from '../decision-config.js';

/** Shared HTTP mechanics only; Jev and LLM have separate payload contracts. */
export async function postJson(connection: ConnectionConfig, payload: unknown, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(connection.endpoint, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {}) },
    body: JSON.stringify(payload),
  });
  if (!response.ok) { await response.body?.cancel(); throw new Error('决策接口请求失败'); }
  if (!response.body) throw new Error('决策接口没有返回内容');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 1024 * 1024) throw new Error('决策接口响应过大');
      chunks.push(value);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new Error('决策接口没有返回有效 JSON'); }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
