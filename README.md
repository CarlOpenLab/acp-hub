# @cc-heart/acp-hub

把主流 coding agent（Claude Code、Codex、Antigravity、OpenCode、CodeBuddy、Qoder、Grok、Oh My Pi、Pi、DeepSeek Harness、Command Code…）统一转译成**一套类型化的 TS 接口**，**单包安装、引入即用**。

以社区标准 [ACP（Agent Client Protocol）](https://agentclientprotocol.com) 为协议底座：主包通过 subpath exports 提供核心契约/传输层、内置 Agent 预设、跨平台启动工具与 HTTP+SSE 网关，不再需要为每个 Agent 安装零碎的 adapter 包。

```
下游代码（你的桌面端 / 网关 / CLI / UI）
   │  只安装一个包：@cc-heart/acp-hub
   ▼
@cc-heart/acp-hub（. / presets / launch / gateway）
   │  spawn 子进程，ACP JSON-RPC over stdio
   ▼
ACP 适配的 agent（claude-agent-acp / codex-acp / agy acp / opencode acp / omp acp / …）
```

## 导出入口（Subpath Exports）

| 导入路径 | 作用 |
| --- | --- |
| `@cc-heart/acp-hub` | 统一契约（`AgentAdapter`/`AgentSession`/`SessionEvent`/错误与能力归一化）+ ACP 子进程传输层（spawn、握手、事件翻译、`session/fork`、`session/close`、`session/delete`、权限桥接、批处理、进程 PID/stderr 诊断）+ 内置预设工厂 |
| `@cc-heart/acp-hub/presets` | 全量内置 Agent 启动预设目录（`AGENT_PRESETS`、`getAgentPreset`、`createPresetAdapter` 以及 `createClaudeAdapter` / `createCodexAdapter` / `createPiAdapter` / `createOhMyPiAdapter` / `createDeepSeekAdapter` 等） |
| `@cc-heart/acp-hub/launch` | 跨平台启动治理：`resolveNpxLaunch`（绕过 pnpm shim `npx`）、`prepareLaunchSpec`（包管理器 `cwd` 保护与 `INIT_CWD`/`CLAUDECODE` 清理）、`isPackageRunner` |
| `@cc-heart/acp-hub/gateway` | HTTP+SSE 网关（10ms/100ms 批窗口推送、有界重放日志、`?lastSeq=N` 与 `Last-Event-ID` 断线重放、多端收敛） |

## 仓库结构

| 目录 | 作用 |
| --- | --- |
| `packages/acp-hub` | 唯一发布的 npm 包 `@cc-heart/acp-hub` |
| `packages/conformance` | 一致性测试套件（private，10 个场景 + CLI） |
| `examples/quickstart` | 下游用法示例 + 端到端冒烟测试 |
| `examples/fake-agent` | 假 ACP agent（验证用，无需安装任何真实 agent） |
| `docs/ACCEPTANCE.md` | 验收指南 |

## 快速开始

```bash
pnpm install
pnpm verify          # 一键跑完：build + typecheck + 单测 + smoke + selftest + gateway 冒烟/重放
```

接真实 agent：

```bash
pnpm --filter @cc-heart/acp-hub-example-quickstart codex   "用一句话介绍你自己"
pnpm --filter @cc-heart/acp-hub-example-quickstart claude  "用一句话介绍你自己"
```

## 下游用法

```ts
import { createCodexAdapter } from '@cc-heart/acp-hub';
// 或按需只引入预设：import { createPresetAdapter, AGENT_PRESETS } from '@cc-heart/acp-hub/presets';

const adapter = createCodexAdapter();
const capabilities = await adapter.connect();          // ACP 握手 + 能力（supportsLoad / supportsFork / …）
const session = await adapter.createSession({ cwd: process.cwd() });

const turn = session.prompt('帮我写个爬虫');

for await (const event of session.events) {           // 类型化事件流
  switch (event.type) {
    case 'message_delta':  process.stdout.write(event.text); break;
    case 'tool_call':      console.log(event.toolCall.title, event.toolCall.parentToolCallId); break;
    case 'config_update':  console.log(event.configOptions); break;
    case 'permission_request':
      await session.respondPermission(event.requestId, 'allow_once 对应的 optionId');
      break;
    // thought_delta / tool_call_update / plan / usage / session_info / mode_update / commands_update / raw …
  }
}

const { stopReason, usage } = await turn;              // end_turn | max_tokens | refusal | cancelled …
await adapter.dispose();                               // SIGTERM → SIGKILL 清场
```

所有核心类型（`SessionEvent`、`ToolCall`、`UsageSummary`、`AgentCapabilities`、`SessionConfigOption`、`ContentBlock`、`McpServer`…）都从 `@cc-heart/acp-hub` 再导出，下游不需要直接依赖 `@agentclientprotocol/sdk`。

## 统一事件模型

| 统一事件 | ACP 来源 | 说明 |
| --- | --- | --- |
| `message_delta` | `agent_message_chunk` | 流式正文（含 `resource_link` Markdown 链接转换 + `meta.resourceLink`） |
| `thought_delta` | `agent_thought_chunk` | 流式思考 |
| `tool_call` / `tool_call_update` | 同名 | 统一 `ToolCall` 快照（含 `name`、`parentToolCallId`、`status`、`kind`、`rawInput`/`rawOutput`/`content`/`locations`） |
| `plan` | `plan` | 全量计划快照 |
| `usage` | `usage_update` | 上下文占用与费用（缺失 cost = 未知，不是免费） |
| `session_info` | `session_info_update` | 会话标题与 `updatedAt`（兼容标准顶层字段与旧版 `sessionInfo`） |
| `mode_update` | `current_mode_update` | 会话模式（如 plan mode） |
| `config_update` | `config_option_update` | 会话配置选项实时更新（模型列表、思考等级等） |
| `commands_update` | `available_commands_update` | 可用斜杠命令列表 |
| `permission_request` | `requestPermission` 反向请求 | 桥接为带 `requestId` 的事件，`respondPermission`/`cancelPermission` 应答 |
| `raw` | 其余全部 | 未翻译的 ACP update 原样透传——下游永远不被翻译层卡住 |

## 内置 Agent 预设（`@cc-heart/acp-hub/presets`）

| Preset ID | 名称 | 默认启动命令 |
| --- | --- | --- |
| `claude-code` (`claude`) | Claude Code | `npx -y @agentclientprotocol/claude-agent-acp` |
| `codex` | Codex | `npx -y @agentclientprotocol/codex-acp` |
| `antigravity` | Antigravity | `agy acp` |
| `opencode` | OpenCode | `opencode acp` |
| `codebuddy` | CodeBuddy | `codebuddy --acp` |
| `qoder` | Qoder | `qoder --acp` |
| `grok` | Grok Build | `grok agent stdio` |
| `oh-my-pi` | Oh My Pi | `omp acp` |
| `pi` | Pi | `npx -y pi-acp` |
| `dsh` (`deepseek`) | DeepSeek Harness | `dsh --profile acp` |
| `command-code` | Command Code | `command-code acp` |

## 设计来源

本项目只依赖公开的 [ACP 规范](https://agentclientprotocol.com) 本身：不内联、不改写任何第三方 ACP 实现的代码，也不使用其私有命名空间。需要借助第三方 ACP 服务器时（如 Codex、Claude Code），只按标准 ACP 的进程边界把它当作子进程启动。
