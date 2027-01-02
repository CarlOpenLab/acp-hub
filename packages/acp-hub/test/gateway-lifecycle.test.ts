import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createGatewayServer } from '../src/gateway/server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeAgentPath = path.join(here, '..', '..', '..', 'examples', 'fake-agent', 'agent.mjs');

function makeGateway() {
  return createGatewayServer({
    agents: {
      fake: {
        launch: { command: process.execPath, args: [fakeAgentPath] },
        permissionPolicy: 'allow-once',
      },
    },
    batching: { firstWindowMs: 10, windowMs: 50 },
  });
}

async function createSession(base: string): Promise<string> {
  const res = await fetch(`${base}/api/agents/fake/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cwd: process.cwd() }),
  });
  assert.equal(res.status, 200);
  return ((await res.json()) as { sessionId: string }).sessionId;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  buffer: { text: string },
  needle: string,
): Promise<void> {
  while (!buffer.text.includes(needle)) {
    const result = await withTimeout(reader.read(), 5000, `SSE stream did not deliver ${needle}`);
    if (result.done) break;
    buffer.text += decoder.decode(result.value, { stream: true });
  }
}

describe('gateway SSE lifecycle', () => {
  it('ends the SSE stream after the session is deleted', async () => {
    const gateway = makeGateway();
    try {
      const port = await gateway.listen(0);
      const base = `http://127.0.0.1:${port}`;
      const sessionId = await createSession(base);
      const res = await fetch(`${base}/api/sessions/${sessionId}/events`);
      assert.equal(res.status, 200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const buffer = { text: '' };
      await readUntil(reader, decoder, buffer, '"kind":"hello"');

      const removed = await fetch(`${base}/api/sessions/${sessionId}`, { method: 'DELETE' });
      assert.equal(removed.status, 200);
      await readUntil(reader, decoder, buffer, '"kind":"closed"');
      assert.ok(buffer.text.includes('"kind":"closed"'), 'closed frame delivered');

      // After the terminal frame the HTTP stream must end, not stay open forever.
      for (;;) {
        const result = await withTimeout(
          reader.read(),
          2000,
          'SSE stream stayed open after the session closed',
        );
        if (result.done) break;
        buffer.text += decoder.decode(result.value, { stream: true });
      }
    } finally {
      await gateway.close();
    }
  });

  it('close() resolves even while an SSE subscriber is still connected', async () => {
    const gateway = makeGateway();
    const port = await gateway.listen(0);
    const base = `http://127.0.0.1:${port}`;
    const sessionId = await createSession(base);
    const res = await fetch(`${base}/api/sessions/${sessionId}/events`);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const buffer = { text: '' };
    await readUntil(reader, decoder, buffer, '"kind":"hello"');

    const closed = await Promise.race([
      gateway.close().then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000).unref()),
    ]);
    if (!closed) {
      await reader.cancel().catch(() => {});
      await gateway.close();
    }
    assert.equal(closed, true, 'gateway.close() must settle with open SSE subscribers');
    await reader.cancel().catch(() => {});
  });
});
