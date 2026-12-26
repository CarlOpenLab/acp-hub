import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { InitializeResponse, SessionNotification } from '@agentclientprotocol/sdk';
import {
  AdapterError,
  extractErrorCode,
  formatErrorMessage,
  mapAcpToolCall,
  mapAcpUsage,
  toAdapterError,
  toAgentCapabilities,
  translateNotification,
} from '../src/index.js';

describe('translateNotification & mapAcpToolCall', () => {
  it('extracts parentToolCallId from top-level and _meta variants', () => {
    const direct = mapAcpToolCall({
      toolCallId: 't1',
      title: 'run',
      parentToolCallId: '  p0  ',
    } as never);
    assert.equal(direct.parentToolCallId, 'p0');

    for (const key of ['parentToolCallId', 'parentToolUseId', 'parent_tool_use_id', 'parent_tool_call_id']) {
      const mapped = mapAcpToolCall({
        toolCallId: 't2',
        title: 'child',
        name: 'bash',
        _meta: { [key]: 'parent-1' },
      });
      assert.equal(mapped.parentToolCallId, 'parent-1', `expected ${key} to map`);
      assert.equal(mapped.name, 'bash');
    }
  });

  it('translates session_info_update from top-level title and legacy sessionInfo.title', () => {
    const standard = translateNotification({
      sessionId: 's1',
      update: {
        sessionUpdate: 'session_info_update',
        title: 'Direct Title',
        updatedAt: '2026-12-26T00:00:00Z',
      },
    } as SessionNotification);
    assert.equal(standard?.type, 'session_info');
    if (standard?.type === 'session_info') {
      assert.equal(standard.title, 'Direct Title');
      assert.equal(standard.updatedAt, '2026-12-26T00:00:00Z');
    }

    const legacy = translateNotification({
      sessionId: 's1',
      update: {
        sessionUpdate: 'session_info_update',
        sessionInfo: { title: 'Legacy Title' },
      },
    } as unknown as SessionNotification);
    assert.equal(legacy?.type, 'session_info');
    if (legacy?.type === 'session_info') {
      assert.equal(legacy.title, 'Legacy Title');
    }
  });

  it('translates config_option_update into config_update', () => {
    const event = translateNotification({
      sessionId: 's1',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            type: 'select',
            currentValue: 'gpt-5',
            options: [{ value: 'gpt-5', name: 'GPT-5' }],
          },
        ],
      },
    } as SessionNotification);
    assert.equal(event?.type, 'config_update');
    if (event?.type === 'config_update') {
      assert.equal(event.configOptions.length, 1);
      assert.equal(event.configOptions[0]?.id, 'model');
    }
  });

  it('translates resource_link chunks to markdown links with structured meta', () => {
    const event = translateNotification({
      sessionId: 's1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'resource_link',
          name: 'README.md',
          uri: 'file:///repo/README.md',
        },
      },
    } as SessionNotification);
    assert.equal(event?.type, 'message_delta');
    if (event?.type === 'message_delta') {
      assert.equal(event.text, '[README.md](file:///repo/README.md)');
      assert.ok(event.meta?.resourceLink);
    }
  });

  it('maps ACP Usage to UsageSummary', () => {
    const summary = mapAcpUsage({
      totalTokens: 100,
      inputTokens: 60,
      outputTokens: 40,
      thoughtTokens: 10,
      cachedReadTokens: 20,
      cachedWriteTokens: 5,
    });
    assert.deepEqual(summary, {
      totalTokens: 100,
      inputTokens: 60,
      outputTokens: 40,
      reasoningTokens: 10,
      cachedReadTokens: 20,
      cachedWriteTokens: 5,
    });
  });
});

describe('capabilities & error helpers', () => {
  it('detects v1 and v2 session capabilities', () => {
    const v1 = toAgentCapabilities({
      protocolVersion: 1,
      agentInfo: { name: 'codex', title: 'Codex', version: '1.2.3' },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        sessionCapabilities: { fork: {}, list: {}, delete: {}, close: {} },
      },
    } as unknown as InitializeResponse);
    assert.equal(v1.supportsLoad, true);
    assert.equal(v1.supportsFork, true);
    assert.equal(v1.supportsList, true);
    assert.equal(v1.supportsDelete, true);
    assert.equal(v1.supportsClose, true);
    assert.deepEqual(v1.promptCapabilities, { image: true, audio: false, embeddedContext: true });
    assert.deepEqual(v1.agentInfo, { name: 'codex', title: 'Codex', version: '1.2.3' });

    const v2 = toAgentCapabilities({
      protocolVersion: 2,
      capabilities: { session: { fork: {}, delete: {} } },
    } as unknown as InitializeResponse);
    assert.equal(v2.supportsFork, true);
    assert.equal(v2.supportsDelete, true);
    assert.equal(v2.supportsList, false);
  });

  it('extracts JSON-RPC -32603 details and stderr tail safely', () => {
    const rpcErr = { code: -32603, message: 'Internal error', data: { details: 'missing API key' } };
    assert.equal(extractErrorCode(rpcErr), 'internal_error');
    assert.equal(
      formatErrorMessage(rpcErr, { stderrTail: ['line 1', 'line 2', 'line 3'] }),
      'Internal error: missing API key (line 2 | line 3)'
    );
    const normalized = toAdapterError(rpcErr, { fallbackCode: 'initialize_failed' });
    assert.ok(normalized instanceof AdapterError);
    assert.equal(normalized.code, 'internal_error');
    assert.match(normalized.message, /missing API key/);
  });
});
