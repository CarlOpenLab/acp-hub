/**
 * ACP → unified event translation. Pure functions, no state.
 */
import type {
  ContentBlock,
  RequestPermissionRequest,
  SessionConfigOption,
  SessionNotification,
  ToolCall as AcpToolCall,
  ToolCallUpdate,
  Usage as AcpUsage,
} from '@agentclientprotocol/sdk';
import type { PermissionOption, SessionEvent, ToolCall, UsageSummary } from '../events.js';

export function extractTextBlock(block: ContentBlock): string | null {
  return block.type === 'text' ? block.text : null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

export function mapAcpToolCall(toolCall: AcpToolCall | ToolCallUpdate): ToolCall {
  const status = ('status' in toolCall ? toolCall.status : undefined) ?? 'in_progress';
  const meta = '_meta' in toolCall ? asRecord(toolCall._meta) : undefined;
  const rawParent =
    ('parentToolCallId' in toolCall
      ? (toolCall as { parentToolCallId?: unknown }).parentToolCallId
      : undefined) ??
    meta?.parentToolCallId ??
    meta?.parentToolUseId ??
    meta?.parent_tool_use_id ??
    meta?.parent_tool_call_id;
  const parentToolCallId =
    typeof rawParent === 'string' && rawParent.trim().length > 0 ? rawParent.trim() : undefined;
  const name =
    'name' in toolCall && typeof toolCall.name === 'string' && toolCall.name.length > 0
      ? toolCall.name
      : undefined;

  return {
    toolCallId: toolCall.toolCallId,
    status,
    ...(toolCall.kind != null ? { kind: toolCall.kind } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(toolCall.title != null ? { title: toolCall.title } : {}),
    ...('rawInput' in toolCall && toolCall.rawInput != null
      ? { rawInput: toolCall.rawInput }
      : {}),
    ...('rawOutput' in toolCall && toolCall.rawOutput != null
      ? { rawOutput: toolCall.rawOutput }
      : {}),
    ...('content' in toolCall && toolCall.content != null ? { content: toolCall.content } : {}),
    ...('locations' in toolCall && toolCall.locations != null
      ? { locations: toolCall.locations }
      : {}),
    ...(parentToolCallId !== undefined ? { parentToolCallId } : {}),
  };
}

export function mapPermissionOptions(
  options: RequestPermissionRequest['options']
): PermissionOption[] {
  return options.map((option) => ({
    optionId: option.optionId,
    name: option.name,
    kind: option.kind,
    ...(option._meta != null ? { meta: option._meta as Record<string, unknown> } : {}),
  }));
}

export function mapAcpUsage(usage: AcpUsage): UsageSummary {
  return {
    totalTokens: usage.totalTokens,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.thoughtTokens != null ? { reasoningTokens: usage.thoughtTokens } : {}),
    ...(usage.cachedReadTokens != null ? { cachedReadTokens: usage.cachedReadTokens } : {}),
    ...(usage.cachedWriteTokens != null ? { cachedWriteTokens: usage.cachedWriteTokens } : {}),
    ...(usage._meta != null ? { meta: usage._meta as Record<string, unknown> } : {}),
  };
}

function translateContentChunk(
  type: 'message_delta' | 'thought_delta',
  update: SessionNotification['update'] & { content: ContentBlock; _meta?: Record<string, unknown> | null }
): SessionEvent {
  const text = extractTextBlock(update.content);
  const meta = asRecord(update._meta);
  if (text !== null) {
    return { type, text, ...(meta ? { meta } : {}) };
  }
  if (update.content.type === 'resource_link') {
    const label = update.content.name || update.content.uri;
    return {
      type,
      text: `[${label}](${update.content.uri})`,
      meta: { ...(meta ?? {}), resourceLink: update.content },
    };
  }
  return { type: 'raw', update };
}

/** Translate one ACP session update into zero or one unified event. */
export function translateNotification(notification: SessionNotification): SessionEvent | null {
  const update = notification.update;
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
      return translateContentChunk('message_delta', update);
    case 'agent_thought_chunk':
      return translateContentChunk('thought_delta', update);
    case 'tool_call':
      return { type: 'tool_call', toolCall: mapAcpToolCall(update) };
    case 'tool_call_update':
      return { type: 'tool_call_update', toolCall: mapAcpToolCall(update) };
    case 'plan':
      return { type: 'plan', entries: update.entries };
    case 'current_mode_update':
      return { type: 'mode_update', currentModeId: update.currentModeId };
    case 'user_message_chunk':
      // Echo of our own prompt, not an agent event, so it is dropped.
      return null;
    case 'available_commands_update': {
      const commands = (update.availableCommands ?? [])
        .filter((command) => typeof command?.name === 'string')
        .map((command) => ({
          name: command.name,
          ...(command.description != null ? { description: command.description } : {}),
        }));
      return { type: 'commands_update', commands };
    }
    case 'config_option_update': {
      const meta = asRecord(update._meta);
      return {
        type: 'config_update',
        configOptions: (update.configOptions ?? []) as SessionConfigOption[],
        ...(meta ? { meta } : {}),
      };
    }
    case 'session_info_update': {
      // Standard ACP puts `title` and `updatedAt` directly on the update;
      // also accept legacy nested `sessionInfo.title` for older servers.
      const legacy = update as unknown as { sessionInfo?: { title?: string | null } };
      const title = update.title !== undefined ? update.title : legacy.sessionInfo?.title;
      return {
        type: 'session_info',
        ...(title !== undefined ? { title } : {}),
        ...(update.updatedAt !== undefined ? { updatedAt: update.updatedAt } : {}),
        meta: update as unknown as Record<string, unknown>,
      };
    }
    case 'usage_update': {
      return {
        type: 'usage',
        usage: {
          ...(update.cost?.amount !== undefined
            ? { costUsd: update.cost.currency === 'USD' ? update.cost.amount : undefined }
            : {}),
          ...(update.used !== undefined && update.size !== undefined
            ? { contextWindow: { used: update.used, total: update.size } }
            : {}),
          meta: update as unknown as Record<string, unknown>,
        },
      };
    }
    default:
      return { type: 'raw', update };
  }
}
