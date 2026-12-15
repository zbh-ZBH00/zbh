# Jev 与 LLM 配置

打开与 `start.cmd` 同目录的 **config.json**。没有这个文件时，复制 `config.example.json` 并改名为 `config.json`。修改保存后，退出原来的助手进程，再双击 `start.cmd`；只刷新网页不会加载新配置。Windows 记事本保存为 UTF-8，文件名不要变成 config.json.txt。JSON 不支持注释。

## 选择模式

| provider | 作用 | 读取的配置段 |
|---|---|---|
| `local` | 原有本地规则，无密钥、不调用模型 | 无 |
| `llm` | 通用大模型理解行程，使用 Chat Completions 兼容接口 | `llm` |
| `jev` | 独立 Jev 桥接接口，接收结构化 DecisionInput | `jev` |

只使用选中模式的地址和密钥；两个服务不会串联或互相回退。默认 `local`，没有预填真实服务地址或密钥。配置文件缺失时默认本地；文件存在但配置错误则停止启动并提示字段，避免选错服务。未选中的配置段可以保留空值，但不接受拼错的字段名。

## 配置通用 LLM

例如，将整个 config.json 改为以下内容，然后替换三个占位值：

```json
{
  "version": 1,
  "provider": "llm",
  "timeoutMs": 30000,
  "llm": {
    "protocol": "chat-completions",
    "endpoint": "https://你的服务域名/v1/chat/completions",
    "model": "你的模型名称",
    "apiKey": "你的API密钥",
    "jsonMode": true
  }
}
```

- `endpoint` 填**完整请求地址**，不是服务首页或只到 `/v1` 的 Base URL。路径依提供商文档填写，程序不会追加路径。远程使用 HTTPS；本机部署可用 `http://127.0.0.1:端口/v1/chat/completions`。URL 不允许包含账号、密码、查询参数或片段。
- `model` 填服务提供商给出的模型 ID，不是显示昵称。
- `apiKey` 由后台发送为 `Authorization: Bearer …`。免鉴权的本地服务可以留空。不要把 12306 登录密码放在这里。
- `jsonMode: true` 发送 `response_format: {"type":"json_object"}`。服务不支持这个参数时可改 `false`；仍要求模型只输出符合行程契约的 JSON，Markdown、截断、拒答及工具调用会报错。
- `timeoutMs` 默认 30000，范围 1000—120000 毫秒，涵盖连接、响应和读取。错误、限流及超时均不会自动重试或改用其他模式。

此适配器适用于实现上述协议的服务，并不代表已兼容每一家 LLM。仅提供 Responses、Anthropic Messages、原生 Gemini 等其他协议的地址不能直接填入；需要兼容网关或新增 `LlmClient` 实现。没有默认选择付费模型。

JSON mode 只保证 JSON 格式，不保证满足本项目行程结构；助手仍会严格校验输出并重新生成确认摘要。协议依据：[OpenAI 官方 Structured Outputs 文档](https://developers.openai.com/api/docs/guides/structured-outputs)。

## 密钥也可以从环境变量读取

用下面的字段替换 `apiKey`：

```json
"apiKeyEnv": "RAIL_LLM_API_KEY"
```

在 Windows 用户环境变量中设置 `RAIL_LLM_API_KEY`，重新打开启动窗口再运行。也可以在同一 PowerShell 窗口设置 `$env:RAIL_LLM_API_KEY = '密钥'` 后运行 `cmd /c start.cmd`。不要同时填写非空 apiKey 和 apiKeyEnv。指定环境变量但未设置时会在启动时报错，不会匿名调用。

`config.json` 已加入 .gitignore，发布 ZIP 只包含空的 config.example.json；分享源码时不要另行附上真实配置。页面只显示选中类型、模型名和配置提示，不返回密钥、环境变量内容或端点地址。服务错误原文不写入界面。

## 配置 Jev

Jev 与 LLM 使用不同接口，不使用 `model`、`messages` 或 `response_format`：

```json
{
  "version": 1,
  "provider": "jev",
  "timeoutMs": 30000,
  "jev": {
    "protocol": "decision-v1",
    "endpoint": "http://127.0.0.1:9000/decision",
    "apiKey": ""
  }
}
```

这里的 `/decision` 是**示例桥接服务地址，助手不会启动该服务**。`decision-v1` 是本项目定义的桥接约定，不是已经验证的 Jev 官方 API。接入方需要提供对应桥接服务，或实现 `JevClient` 映射实际 SDK。请求/返回示例见 `JEV_INTEGRATION.md`。Jev 也支持 apiKeyEnv，密钥与 LLM 完全独立。

## 生效与检查

1. 配置后退出旧助手、重新运行 start.cmd。首页输入框下方和“接入状态”显示实际选择的模式。
2. “已配置”只说明本地配置加载成功，不代表已连通。输入一条测试行程并点击“生成行程方案”，完成解析后核对日期、站点、人数和预算。
3. 只有点击生成时才调用模型/Jev。启动、定时查票、放票时执行、登录和付款不调用模型。
4. 输入文本及上一轮结构化行程会发送到你配置的服务。浏览器登录状态、已选乘车人、证件和订单不会自动加入模型输入；请避免在行程描述里写入这些信息。
5. 模型只生成需求提案。查票、授权确认和交易状态机由代码执行，模型输出 `submit` 也不会直接授权下单。

需要自定义路径时，设置 `RAIL_ASSISTANT_CONFIG` 为配置文件绝对路径；相对路径按项目目录解析，不按启动终端目录解析。设置了路径却找不到文件会报错。配置只在启动时读取。

实现文件：`src/decision-config.ts`（读取校验）、`src/providers/index.ts`（模式装配）、`src/providers/llm.ts`（LlmClient）、`src/providers/jev.ts`（JevClient）；共同领域契约保留在 `src/decision-provider.ts`。本次使用本机模拟 HTTP 服务验证，尚未用你的真实 LLM 密钥或真实 Jev 服务验收。
