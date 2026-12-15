# Jev · DecisionProvider 接入约定

接口文件：`src/decision-provider.ts`。入口是 `DecisionProvider.decide(input, context)`，异步返回 `DecisionProposal`。契约版本固定为 1。

当前范围是把用户话语转为完整的行程提案，包括日期、区间、时间约束、人数、预算、席别、同城/中转偏好及动作意图。车票查询、候选过滤、排序、调度、授权和交易仍由现有核心执行。JevClient 与通用 LlmClient 已分离。Jev HTTP 适配器采用本项目 decision-v1 桥接协议，不假定这就是 Jev 原生 API；实际原生 API 需要接入方映射。默认 local 时没有外部模型连接。

## 接入点

`src/main.ts` 现在读取 config.json，通过 createDecisionRuntime 选择 local / jev / llm，无需改源码。设置 provider 为 jev，并填入 jev.protocol=decision-v1、jev.endpoint 及可选 apiKey / apiKeyEnv。填写说明见 LLM_CONFIGURATION.md。

`src/providers/jev.ts` 定义专门的 `JevClient.propose(input, context): Promise<unknown>`。默认 `JevHttpClient` 向配置的完整 URL POST 原始 DecisionInput，使用 JSON 和可选 Bearer 认证，HTTP 2xx 返回下文的 DecisionProposal 对象，不添加外层 result 包装。它不发送 LLM messages/model，也不解析 Chat Completions 响应。

如果实际 Jev SDK 或鉴权方式不同，实现 JevClient，然后 `new JevDecisionProvider(client)`。通用模型的扩展则实现独立 `LlmClient.completeJson(prompt, context)`，无须改 Jev。也可继续直接向服务注入：

```ts
await startServer({
  engine,
  adapter,
  repository,
  publicDir,
  decisionProvider: jevProvider,
});
```

单独调用领域服务时：

```ts
const agent = new TravelAgent(queryGateway, repository, jevProvider);
const run = await agent.parse('明天从北京南到上海虹桥，预算1000元，只提醒');
```

`TravelAgent.parse` 现在返回 Promise，调用方必须 await。默认省略 provider 时使用 `LocalDecisionProvider`，不需要模型密钥，现有 HTTP 路径和成功响应结构保留。

## 适配器示例

下面的 `transport` 由 Jev 实现方提供，不代表 Jev 已存在某个 SDK 接口。凭据和网络配置保留在适配器内部，不通过网页 API 传递。

```ts
import type {
  DecisionInput, DecisionProposal, DecisionProvider,
} from './decision-provider.js';

type JevTransport = (
  input: DecisionInput,
  options: { signal: AbortSignal },
) => Promise<DecisionProposal>;

export function createJevProvider(transport: JevTransport): DecisionProvider {
  return {
    id: 'jev',
    decide(input, { signal }) {
      return transport(input, { signal });
    },
  };
}
```

适配器应把实际 Jev 返回值映射到本项目契约，而不是直接强制类型断言。核心会再次做运行时校验。

## 输入

- `version: 1`：协议版本。
- `requestId`：本次行程提案 ID，可用于关联适配器调用记录。
- `text`：本次用户语句，最多 600 字。
- `previous`：可选，上一次完整结构化行程；不包含生成摘要、错误列表、已选乘车人姓名、订单或浏览器登录状态。
- `now`：调用时 UTC ISO 时间。
- `timeZone: 'Asia/Shanghai'`：解释相对日期和铁路时刻的时区。
- `context.signal`：取消或超时信号。适配器必须传给网络调用并主动停止后续操作。

输入是深拷贝，适配器修改 previous 不会修改已有行程。用户原始语句仍可能含个人信息；配置远端 Jev 后，原始输入及行程上下文会发往该服务。

## 返回

```ts
{
  version: 1,
  request: {
    from: '北京南',
    to: '上海虹桥',
    date: '2026-10-01',
    seat: '二等座',
    passengerCount: 2,
    maxTotal: 1500,
    departAfter: '18:00',
    departBefore: '23:59',
    arriveBy: '2026-10-02T10:00',
    mode: 'monitor',
    sameCity: false,
    transfers: false,
  },
  issues: [],
}
```

必须返回完整新行程，不是增量 patch。`seat`、`mode`、`sameCity`、`transfers` 必填；未知日期、站点、人数、预算或时限应省略并通过 issues 请求补充。金额为全部乘车人总预算，人数范围 1—5。

`issues` 最多 20 条，每条最多 300 字；任何问题未解决时阻止查询及转预约。缺失条件、无效日期、时间范围等也由核心追加检查。摘要由核心重新生成，提供方不能传入 `summary`、`authorized`、订单操作或其他未知字段。

`mode: 'submit'` 只表达用户拟自动购票的意图，不是授权。保存预约仍要求明确确认，并执行金额、人数、时间等校验。提供方没有注入查询网关、浏览器、订单执行器或数据库对象；这是一项应用接口约束，不是对同进程第三方代码的安全沙箱。

## 超时与错误

配置文件默认最多等待 30 秒，timeoutMs 可设为 1000—120000；直接注入而未指定超时仍为 15 秒。取消/超时触发 signal，核心不接受迟到结果。Provider 错误返回通用提示，避免异常内容中的凭据进入浏览器；不会自动重试或静默切回本地解析。失败不保存新提案，不创建预约。

`TravelAgent.cancel()` / `close()` 可以取消正在进行的解析。当前 HTTP 操作按单命令串行；解析期间其他写命令会返回忙，前端等待本次解析或配置的超时时间。没有另增远端 Jev 的任务队列或取消协议。

## 验证

`tests/decision-provider.test.ts` 用 Jev 假实现验证注入、上下文隔离、非法输出、超时、取消、内部错误隐藏、HTTP 异步响应及无自动下单。`tests/decision-config.test.ts` 另用本机 HTTP 服务验证 Jev/LLM 协议和凭据分离、配置加载、响应校验与超时。没有调用真实 Jev 服务。
