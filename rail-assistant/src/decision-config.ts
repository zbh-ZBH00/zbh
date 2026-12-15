import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface ConnectionConfig { endpoint: string; apiKey?: string }
export interface LlmConfig extends ConnectionConfig {
  protocol: 'chat-completions'; model: string; jsonMode: boolean;
}
export interface JevConfig extends ConnectionConfig { protocol: 'decision-v1' }
export type DecisionConfig = { timeoutMs: number } & (
  { provider: 'local' } | { provider: 'llm'; llm: LlmConfig } | { provider: 'jev'; jev: JevConfig }
);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function fail(field: string): never { throw new Error(`决策配置无效：${field}。请参照 config.example.json 和 LLM_CONFIGURATION.md；配置内容不会写入日志。`); }
function keys(v: Record<string, unknown>, allowed: string[], field: string) {
  if (Object.keys(v).some(k => !allowed.includes(k))) fail(field + ' 含不支持的字段');
}
function connection(v: Record<string, unknown>, field: string, env: NodeJS.ProcessEnv): ConnectionConfig {
  if (typeof v.endpoint !== 'string' || !v.endpoint.trim() || v.endpoint.length > 2048) fail(field + '.endpoint');
  let url: URL;
  try { url = new URL(v.endpoint); } catch { return fail(field + '.endpoint'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.search || url.hash) fail(field + '.endpoint（使用 HTTPS；本机服务可用 HTTP；不接受 URL 内凭据或查询参数）');
  if (v.apiKey !== undefined && typeof v.apiKey !== 'string') fail(field + '.apiKey');
  if (v.apiKeyEnv !== undefined && (typeof v.apiKeyEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(v.apiKeyEnv))) fail(field + '.apiKeyEnv');
  if (v.apiKey && v.apiKeyEnv) fail(field + ' 的 apiKey 与 apiKeyEnv 只能设置一个');
  const apiKey = v.apiKeyEnv ? env[v.apiKeyEnv as string] : v.apiKey as string | undefined;
  if (v.apiKeyEnv && !apiKey?.trim()) fail(field + '.apiKeyEnv 指定的环境变量未设置');
  if (apiKey && (!/^[\x21-\x7e]+$/.test(apiKey) || apiKey.length > 4096)) fail(field + '.apiKey 格式');
  return { endpoint: url.href, ...(apiKey ? { apiKey } : {}) };
}
/** Only the selected section needs populated credentials/URL/model. Never echo values. */
export function parseDecisionConfig(value: unknown, env: NodeJS.ProcessEnv = process.env): DecisionConfig {
  if (!object(value)) fail('根对象');
  keys(value, ['version', 'provider', 'timeoutMs', 'llm', 'jev'], '根对象');
  if (value.version !== 1) fail('version（必须为 1）');
  if (!['local', 'llm', 'jev'].includes(String(value.provider))) fail('provider（local / llm / jev）');
  const timeoutMs = value.timeoutMs ?? 30000;
  if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) fail('timeoutMs（1000—120000）');
  for (const name of ['llm', 'jev'] as const) if (value[name] !== undefined) {
    if (!object(value[name])) fail(name);
    keys(value[name], name === 'llm' ? ['protocol', 'endpoint', 'model', 'apiKey', 'apiKeyEnv', 'jsonMode'] : ['protocol', 'endpoint', 'apiKey', 'apiKeyEnv'], name);
  }
  if (value.provider === 'local') return { provider: 'local', timeoutMs };
  if (value.provider === 'jev') {
    const v = value.jev;
    if (!object(v) || v.protocol !== 'decision-v1') fail('jev.protocol（decision-v1）');
    return { provider: 'jev', timeoutMs, jev: { protocol: 'decision-v1', ...connection(v, 'jev', env) } };
  }
  const v = value.llm;
  if (!object(v) || v.protocol !== 'chat-completions') fail('llm.protocol（chat-completions）');
  if (typeof v.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(v.model)) fail('llm.model');
  if (v.jsonMode !== undefined && typeof v.jsonMode !== 'boolean') fail('llm.jsonMode');
  return { provider: 'llm', timeoutMs, llm: { protocol: 'chat-completions', model: v.model, jsonMode: v.jsonMode ?? true, ...connection(v, 'llm', env) } };
}
export async function loadDecisionConfig(root: string, env: NodeJS.ProcessEnv = process.env): Promise<DecisionConfig> {
  const explicit = env.RAIL_ASSISTANT_CONFIG;
  let raw: string;
  try { raw = await readFile(resolve(root, explicit || 'config.json'), 'utf8'); }
  catch (e) {
    if (!explicit && (e as NodeJS.ErrnoException).code === 'ENOENT') return { provider: 'local', timeoutMs: 30000 };
    return fail('配置文件无法读取');
  }
  if (Buffer.byteLength(raw, 'utf8') > 65536) fail('文件过大');
  let value: unknown;
  try { value = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { return fail('JSON 格式（不支持注释或末尾多余逗号）'); }
  return parseDecisionConfig(value, env);
}
