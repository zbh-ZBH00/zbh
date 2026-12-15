# v0.2 验证记录

日期：2026-09-25 至 2026-09-26，北京时间。Windows / Node.js 24.12.0 / Edge / Playwright 1.58.2。

## 自动化

完整运行 `npm.cmd test`：45 项通过、0 失败、0 跳过，约 68 秒，含 TypeScript 编译。

覆盖行程解析、相对日期、跨午夜约束、多人预算、未知条件拦截、查询结果结构、直达/同站中转过滤、MCP 白名单与取消、仅监控绝不进入准备或提交、方案转预约保留约束、SQLite 迁移与重启、未知提交防重复、界面衔接、订单与支付状态、原有购票模拟、CMD 启动/重复进程与桌面迁移。

最终小修正另测：旧版无任务 ID 的历史迁移、监控价格未知提示和已知超预算过滤；见执行记录。源码未进行真实订单提交。

页面已用 Edge 验证桌面及 390px 窄屏无横向溢出、无脚本异常，截图见 test-results/agent-home.png、agent-results.png、agent-mobile.png。确认页、旧高级页面回归仍通过。

## 实际只读查询

2026-09-25 23:56，通过锁定的 12306-mcp 0.3.10 stdio 进程读取北京南、上海虹桥站码及 2026-09-26 直达车票，得到 12 个通过过滤的方案。样例：G25，17:00 出发，21:18 到达，二等座参考价 661 元，历时 4:18。结果在 test-results/mcp-query-check.json。只代表当次快照。

官网起售时间与浏览器公开查询此前已只读验证，记录分别在 official-sale-check.json、adapter-query-check.json。没有登录用户账号，没有创建、取消或支付铁路订单。

中转算法用结构化模拟数据验证；真实中转结果的生产稳定性尚未验收。同城查询仅覆盖有限组合，界面有范围说明。

## 依赖与启动

`npm.cmd audit --json`：0 已知漏洞。`npm.cmd ls --all --depth=2`：退出码 0，无无效依赖；平台不适用的可选包正常缺省。

MCP SDK 固定 1.30.1，12306-mcp 固定 0.3.10；覆盖旧传递 SDK 与 esbuild，锁文件更新。CMD 真实启动测试已验证 v0.2 主程序与 SQLite 可以启动、退出、复用实例。Node SQLite 仍输出 experimental 提示，当前本机测试通过。

## 未实现与未验收

默认没有配置真实大模型服务。现已支持 Jev 与通用 LLM 独立适配和配置文件；LangGraph、多智能体子任务、PostgreSQL、云 Worker 或手机推送尚未实现。当前为可替换的需求解析 + 有界只读 MCP 查询 + 本地后台执行。完整 Plan.md 架构尚未全部落地。

真实登录会话的普通订单/候补最终提交未验收。公开候补模板缺少可靠提交前金额时仍需人工接管。支付成功不会被自动当作出票成功；缺少明确出票证据时保持待核验。

## DecisionProvider 增量验证（2026-09-26）

TypeScript 编译通过；本次运行 decision-provider、agent、agent-browser、server 四个测试文件，共 21 项通过、0 失败。新增 6 项接口测试覆盖默认本地解析、Jev 异步注入、上下文隔离、结构/数值/日期校验、15 秒默认超时机制（测试使用短超时）、取消后不落盘、异常信息隐藏、HTTP await 以及仅生成提案不启动交易。相关浏览器行程至预约流程回归通过。

本次未调用真实 Jev、没有真实订单操作，未改动购票适配和调度行为。完整套件上次结果仍为 45 项；新增接口测试后的全套计数为 51，本轮只重跑受影响的 21 项。

## Jev / LLM 分离与文件配置（2026-09-26）

`npm.cmd test` 完整回归：**60 项通过，0 失败、0 跳过**，含 TypeScript 编译，耗时约 69 秒。执行记录：test-results/llm-regression.txt。Edge 页面与 Windows CMD 启动回归通过。

新增 9 项测试位于 tests/decision-config.test.ts，覆盖：

- 配置缺失默认本地、UTF-8 BOM、指定路径、损坏配置禁止回退、密钥及错误脱敏。
- Jev decision-v1 与 LLM Chat Completions 的请求/返回协议分离，互不使用对方的配置或凭据。
- 模型名、JSON mode、无密钥本机服务、环境变量密钥。
- 拒答、截断、工具调用、非 JSON、越界授权、重定向、HTTP 错误、过大响应的拒绝。
- 配置的超时生效、取消网络请求、失败不落盘、不重试、不自动回退。
- 配置装配到 HTTP 服务，页面能力信息不含密钥/端点，config.json 不可经网页读取，解析不触发查询或下单。

真实 LLM 密钥和真实 Jev 服务未提供，因此只验收了本机模拟 HTTP 服务。Jev decision-v1 是本项目桥接约定，尚未验证任何 Jev 原生 API。没有真实铁路订单操作。发布 ZIP 排除 config.json、data 和 node_modules，包含空的 config.example.json。
