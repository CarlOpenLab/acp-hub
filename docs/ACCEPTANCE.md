# acp-hub 验收指南

本文档说明如何验收 `@cc-heart/acp-hub` 的全部交付物。执行 `pnpm verify` 即可一次性完成全部核心验收（无需安装任何真实 agent）。

## 0. 验收范围

| 交付物 | 说明 |
| --- | --- |
| `packages/acp-hub` | 统一发布的单一 npm 包 `@cc-heart/acp-hub`，通过 subpath exports 提供 `.`（核心契约 + ACP 传输层 + 预设）、`/presets`、`/launch`、`/gateway` |
| `packages/conformance` | 一致性测试套件（场景运行器 + 10 个场景 + CLI） |
| `examples/quickstart` | 下游单包用法示例 + 端到端冒烟 |
| `examples/fake-agent` | 假 ACP agent（模拟流式/工具/权限/fork/close/delete/session_info） |

## 1. 环境准备

要求：Node.js ≥ 20、pnpm ≥ 10。

## 2. 一键验收

```bash
pnpm install
pnpm verify
```

`pnpm verify` 会依次运行以下全部检查：

| # | 项 | 命令 | 通过标准 |
| --- | --- | --- | --- |
| 1 | 构建 | `pnpm build` | 全部 workspace 包 `Done`，无类型错误 |
| 2 | 类型检查 | `pnpm typecheck` | 无输出（全过） |
| 3 | 单元测试与 E2E | `pnpm test` | 全部用例 PASS（翻译、错误/stderr、能力、队列/批处理、预设/launch、并发连接、fork/close/delete） |
| 4 | Harness E2E 冒烟 | `pnpm smoke` | 输出 `SMOKE OK` |
| 5 | Conformance 自检 | `pnpm selftest` | `10 passed, 0 failed` |
| 6 | HTTP+SSE 网关冒烟 | `pnpm gateway:smoke` | 输出 `GATEWAY SMOKE OK` |
| 7 | 多端收敛 / 断线重放 | `pnpm gateway:replay` | 输出 `REPLAY SMOKE OK`（含 `?lastSeq=` 与 `Last-Event-ID`） |

## 3. 发布产物检查（可选）

```bash
pnpm release:dry
```

预期仅打包发布 1 个包 `@cc-heart/acp-hub`，且仅包含 `dist/`、`README.md`、`LICENSE` 与 `package.json`。

## 4. 真实 agent 验收（可选）

前提：本机已安装并登录对应 CLI（Codex / Claude Code / OpenCode / Antigravity 等）。

```bash
pnpm --filter @cc-heart/acp-hub-example-quickstart codex "用一句话介绍你自己"
pnpm --filter @cc-heart/acp-hub-example-quickstart claude "用一句话介绍你自己"
```
