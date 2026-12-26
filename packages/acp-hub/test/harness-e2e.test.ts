import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AdapterError,
  createAcpAgentAdapter,
  type SessionEvent,
} from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeAgentPath = path.join(here, '..', '..', '..', 'examples', 'fake-agent', 'agent.mjs');

describe('AcpAgentAdapter E2E', () => {
  it('deduplicates concurrent connect(), exposes pid/capabilities, supports fork/close/delete, and maps new fields', async () => {
    const adapter = createAcpAgentAdapter(
      'fake-agent',
      { command: process.execPath, args: [fakeAgentPath] },
      { initializeTimeoutMs: 15_000 }
    );
    try {
      const [capsA, capsB] = await Promise.all([adapter.connect(), adapter.connect()]);
      assert.equal(capsA, capsB);
      assert.equal(adapter.isConnected, true);
      assert.equal(typeof adapter.pid, 'number');
      assert.ok((adapter.pid ?? 0) > 0);
      assert.equal(capsA.supportsLoad, true);
      assert.equal(capsA.supportsFork, true);
      assert.equal(capsA.supportsClose, true);
      assert.equal(capsA.supportsDelete, true);
      assert.equal(capsA.agentInfo?.name, 'fake-agent');
      assert.equal(capsA.promptCapabilities.image, true);

      const session = await adapter.createSession({ cwd: process.cwd() });
      const events: SessionEvent[] = [];
      const controller = new AbortController();
      const turn = session.prompt('hi', { signal: controller.signal });
      turn.then(() => {
        setTimeout(() => void session.dispose(), 80);
      });

      for await (const event of session.events) {
        events.push(event);
        if (event.type === 'permission_request') {
          await session.respondPermission(event.requestId, 'allow');
        }
      }

      const result = await turn;
      assert.equal(result.stopReason, 'end_turn');
      assert.equal(result.usage?.totalTokens, 30);

      const toolCall = events.find((e) => e.type === 'tool_call');
      assert.ok(toolCall && toolCall.type === 'tool_call');
      assert.equal(toolCall.toolCall.parentToolCallId, 'root-call');

      const info = events.find((e) => e.type === 'session_info');
      assert.ok(info && info.type === 'session_info');
      assert.equal(info.title, 'Fake Session Title');

      // Fork, then close & delete
      const forked = await adapter.forkSession({ sessionId: session.id, cwd: process.cwd() });
      assert.notEqual(forked.id, session.id);
      assert.ok(forked.id.startsWith(`fork-${session.id}-`));
      await forked.close?.();

      const another = await adapter.createSession({ cwd: process.cwd() });
      await another.delete?.();
    } finally {
      await adapter.dispose();
    }
  });

  it('surfaces agent_not_found when command does not exist', async () => {
    const adapter = createAcpAgentAdapter('missing', {
      command: 'definitely-nonexistent-acp-binary-xyz',
    });
    await assert.rejects(
      () => adapter.connect(),
      (err: unknown) => err instanceof AdapterError && err.code === 'agent_not_found'
    );
    await adapter.dispose();
  });

  it('captures stderr tail when process dies before initialize completes', async () => {
    const adapter = createAcpAgentAdapter('crashing', {
      command: process.execPath,
      args: ['-e', 'console.error("fatal boom"); process.exit(1);'],
    });
    await assert.rejects(
      () => adapter.connect(),
      (err: unknown) =>
        err instanceof AdapterError &&
        err.code === 'connection_closed' &&
        err.message.includes('fatal boom')
    );
    assert.ok(adapter.stderrTail.some((line) => line.includes('fatal boom')));
    await adapter.dispose();
  });
});
