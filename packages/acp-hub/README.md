# @cc-heart/acp-hub

Unified typed TypeScript adapter harness, built-in agent presets, cross-platform launch helpers, and HTTP+SSE gateway for coding agents over [ACP (Agent Client Protocol)](https://agentclientprotocol.com).

## Install

```bash
pnpm add @cc-heart/acp-hub
```

## Subpath Exports

- `@cc-heart/acp-hub` — Core contract (`AgentAdapter`, `AgentSession`, `SessionEvent`, `AdapterError`, capabilities), ACP stdio harness (`AcpAgentAdapter`, `AcpAgentConnection`, `AcpSession`, `batchEvents`, `EventQueue`), and preset factory functions.
- `@cc-heart/acp-hub/presets` — Built-in launch presets (`AGENT_PRESETS`, `getAgentPreset`, `createPresetAdapter`, `createClaudeAdapter`, `createCodexAdapter`, `createPiAdapter`, `createOhMyPiAdapter`, `createDeepSeekAdapter`, `createOpenCodeAdapter`, `createAntigravityAdapter`, `createCodeBuddyAdapter`, `createQoderAdapter`, `createGrokAdapter`, `createCommandCodeAdapter`).
- `@cc-heart/acp-hub/launch` — Launch & environment utilities (`resolveNpxLaunch`, `prepareLaunchSpec`, `isPackageRunner`, `isPnpmShimDir`).
- `@cc-heart/acp-hub/gateway` — HTTP + SSE gateway (`createGatewayServer`) with bounded replay log, `?lastSeq=` / `Last-Event-ID` convergence, and streaming delta batching.

## Quick Example

```ts
import { createCodexAdapter } from '@cc-heart/acp-hub';

const adapter = createCodexAdapter();
const capabilities = await adapter.connect();
const session = await adapter.createSession({ cwd: process.cwd() });

const turn = session.prompt('Explain this repository');
for await (const event of session.events) {
  if (event.type === 'message_delta') process.stdout.write(event.text);
  if (event.type === 'permission_request') {
    const allow = event.options.find((o) => o.kind === 'allow_once');
    if (allow) await session.respondPermission(event.requestId, allow.optionId);
    else await session.cancelPermission(event.requestId);
  }
}
await turn;
await adapter.dispose();
```

## License

MIT
