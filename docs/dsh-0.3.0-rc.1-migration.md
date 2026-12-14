# 适配 dsh 0.3.0-rc.1

起点：插件在 dsh 0.2.x 上开发（`devDependencies` 钉 `0.2.1-rc.5`）。
目标：`C:\Code\deepseek-harness` 的 **0.3.0-rc.1**（根 `package.json` 版本 `0.3.0-rc.1`，HEAD `bb6cdc3826`）。

本机安装的 dsh 仍是 0.2.x，因此适配只依据 0.3.0-rc.1 **源码**核对，没有对着旧安装猜。

## 核对方式

1. 读 0.3.0-rc.1 源码中插件真正接触的四个包：`packages/core/system-prompt/src`（`index.ts`、`admission.ts`）、`packages/llm/llm/src`（`index.ts`、`types.ts`）、`vendor/cordis/src`（`reflect.ts`、`events.ts`、`fiber.ts`）、`packages/llm/llm-deepseek/src`（`purpose` 透传）；
2. 按版本读 `docs/upgrade-guide` 中与接口面相关的条目：`v0.2.2-alpha.2/llm-request-purpose-declarations`、`v0.2.2-rc.1/runtime-context-reminders`、`v0.2.2-rc.5/system-prompt-integrations`、`v0.2.1-rc.4/reasoning-body-props`、`v0.2.3-alpha.1/node-24-22-3`；
3. 把 `devDependencies` 升到 `0.3.0-rc.1`（cordis `4.2.0` / schemastery `3.20.0`）后跑 `pnpm typecheck` —— **0 处类型错误**，说明插件用到的接口面在 0.3 全部保留；
4. 因为类型通过不等于运行时通过，另写 `scripts/probe-0.3.mjs`：用 0.3.0-rc.1 同版本的 cordis 4.2.0 搭最小宿主，以记录型假服务替换 `ctx.systemPrompt` / `ctx.llm`，真实走 `ctx.plugin()` 加载与 `llm/stream` waterfall。

## 真断点（不改会坏）

无。0.2.x 的写法在 0.3.0-rc.1 上不会崩：`systemPrompt` 服务方法、`llm/stream` 事件形态、`StreamChunk` 全部变体、`ReplayEnvelope`、`TokenUsage`、`resolveModelInfo` 都保持兼容。

## 依赖与最低运行时

| 项 | 旧 | 新 | 依据 |
|---|---|---|---|
| `@deepseek-ai/dsh-llm` | `0.2.1-rc.5` | `0.3.0-rc.1` | 类型来源 |
| `@deepseek-ai/dsh-system-prompt` | `0.2.1-rc.5` | `0.3.0-rc.1` | 类型来源 |
| `@deepseek-ai/cordis` | `^4.0.5` | `4.2.0` | 0.3.0-rc.1 仓库内 vendored 版本 |
| `@deepseek-ai/schemastery` | `^3.18.5` | `3.20.0` | 同上（`dependencies`） |
| `engines.node` | 未声明 | `^24.22.3 \|\| >=26.13.1` | `v0.2.3-alpha.1/node-24-22-3` |

## 契约合规改动（不崩，但不改会失去 0.3 语义）

| 面 | 0.3.0-rc.1 的事实 | 改动 |
|---|---|---|
| 辅助请求用途 | `GenerateOptions.purpose` 由生产方扩展的 `LlmRequestPurposeMap` 派生；共享包不再内置固定联合。adapter 把它作为 model-hidden transport metadata 透传（`llm-deepseek/src/adapter.ts:134`），deepseek 对 `compaction` 特判加 header（`:162`） | 在插件类型入口 `declare module '@deepseek-ai/dsh-llm/types'` 声明 `'dsh-chinese-thinking:translate': true`；翻译请求带 `purpose`，审计上不再伪装成普通对话请求 |
| 段落生命周期通知 | `PromptSection` 新增 `retirement`（退役通知，`trim` 后必须非空）与 `replacement`（文本替换通知）；不提供时框架用通用英文模板（`admission.ts:134-141`） | 段落补 `retirement` / `replacement`：非遵从强化被说明为「规则被替换」；插件禁用/卸载后明确撤回「思考语言规则」 |
| 运行时上下文可保留 | `PromptContext.required` 为 `true` 时，`includeRuntimeContext: false` 的抑制不生效（`index.ts:123-124`、`664-684`） | 新增 `contextRequired` 配置（默认 `false`，保持原有「尊重 persona 抑制」语义） |

## 复核过、无需改动的面

- **服务与生命周期**：`ctx.systemPrompt.section()/context()/getSectionOrder()` 均在；`section()` 的 `order` 仍校验有限数、文本仍 `trim` 后入账；`PromptSection.text` 仍支持 `string | ((context) => string)`（插件用函数承载强化状态）。
- **cordis 4.2.0**：`ctx.get(name)` 无 inject 要求且未提供时返回 `undefined`（`reflect.ts:280`）；`ctx.effect(fn)` 仍在；`ctx.on(event, fn, { global: true })` 仍在，`llm/stream` 官方中间件（`session-title`、`session-checkpoint-policy`）同样用它。
- **流协议**：`StreamChunk` 的 `block-start` / `reasoning-delta` / `block-end` / `text-delta` / `usage` / `finish` 与 0.2 完全一致；`ReasoningBlock` 仍只有 `type` + `text`，插件在翻译后重建 `block-end` 合法；`finish.reason.kind` 仍是 `stop|tool-calls|max-tokens|aborted|error`，`failure.code` 仍可读。
- **翻译递归防护**：`LlmRuntime.stream()` 把**同一个** options 对象交给 `llm/stream` waterfall（`llm/src/index.ts:1165-1179`），插件的 `WeakSet` 身份比较因此仍成立；探针在「假 llm.stream 内部再进 waterfall」的官方路径上验证了不递归。
- **请求不可变**：loop 构造的 options 深冻结，注释明确「listeners read it, never rewrite it」；插件只读 `provider` / `model` / `signal`，不改写。
- **模型目录**：`resolveModelInfo(provider, model, signal?)` 与 `reasoning.efforts[].id` 形状未变，`off` 档仍在。
- **`replayState` 签名剥离**：`ReplayEnvelope` 的 `response` / `blocks` 语义未变，翻译后剥离签名字段仍走适配器官方降级路径。

## 行为差异（记录，不改代码）

- **系统提示词变成增量章节**：0.3 起段落文本变化会追加一条 system 更新消息（含替换通知），不再整体重写。插件的「非遵从强化」会让段落文本变化一次，于是每个活跃会话各多一条 system 消息 —— 一次性成本，换来强化规则立即生效。
- **退役通知**：插件被禁用/卸载后，已进入会话的段落会收到一条退役通知，因此必须提供明确措辞，不能让默认模板继续暗示一条已被撤回的规则。
- **快照包装**：runtime-context 快照自 v0.2.2-rc.1 起包在 `<system-reminder>` 内并区分首份/后续引导语；插件只贡献 `PromptContext.text`，不解析快照，无需改动。

## 验证

```sh
pnpm install        # 拉 0.3.0-rc.1 类型依赖
pnpm typecheck      # 0 错误
pnpm build          # tsc 出 d.ts + vite 出 lib/index.min.js
pnpm verify         # node scripts/probe-0.3.mjs：9 项探针全绿
```

`pnpm verify` 覆盖 9 项：

1. 默认配置下段落注册顺序（`DEPLOYMENT_PERSONA_SUFFIX + 50`）；
2. 段落 `retirement` / `replacement` 为合法非空字面量；
3. 快照提醒已注册且默认不带 `required`；
4. `translate: false` 时不开启翻译；
5. 只读监测不修改思考流、零模型调用；
6. `contextRequired: true` 时快照提醒带 `required: true`；
7. 翻译请求带 `purpose: 'dsh-chinese-thinking:translate'`、`temperature: 0`、`reasoningEffort: 'off'`；
8. 翻译请求经过宿主 waterfall 不递归；
9. 思考流被替换为译文且 `block-end` 与累计译文一致。

**未做的验证**：真机冒烟。本机 dsh 仍是 0.2.x，需要先升级 dsh 才能验证段落更新/退役通知在真实会话里的落盘表现。
