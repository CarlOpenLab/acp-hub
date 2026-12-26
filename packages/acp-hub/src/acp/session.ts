import { randomUUID } from 'node:crypto';
import type {
  ContentBlock,
  ForkSessionResponse,
  LoadSessionResponse,
  NewSessionResponse,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk';
import type { AgentSession, PromptOptions, SessionConfigOptionInput } from '../adapter.js';
import { AdapterError } from '../errors.js';
import type { PromptInput, SessionEvent, TurnResult } from '../events.js';
import type { AcpAgentConnection } from './connection.js';
import { EventQueue } from './queue.js';
import {
  mapAcpToolCall,
  mapAcpUsage,
  mapPermissionOptions,
  translateNotification,
} from './translate.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function abortError(): Error {
  return new AdapterError('prompt_failed', 'Prompt aborted', {
    cause: new DOMException('The operation was aborted', 'AbortError'),
  });
}

export class AcpSession implements AgentSession {
  readonly id: string;
  /**
   * Extra session ids observed from agent notifications when the agent
   * addresses `session/update` under a reassigned/internal id.
   */
  readonly aliases = new Set<string>();
  /** Whether this session was opened via `session/load` (eligible for resume adoption). */
  readonly adoptable: boolean;
  /** Whether this session has received any `session/update` notification yet. */
  receivedUpdate = false;
  /** Fired when the connection adopts a new alias for this session. */
  onAlias?: (alias: string) => void;
  readonly raw: NewSessionResponse | LoadSessionResponse | ForkSessionResponse;
  readonly events: AsyncIterable<SessionEvent>;

  readonly #connection: AcpAgentConnection;
  readonly #queue = new EventQueue<SessionEvent>();
  readonly #permissionWaiters = new Map<string, Deferred<RequestPermissionResponse>>();
  #activePrompt = false;
  #closed = false;
  #rejectClosed!: (error: unknown) => void;
  readonly #closedPromise: Promise<never>;

  constructor(
    id: string,
    raw: NewSessionResponse | LoadSessionResponse | ForkSessionResponse,
    connection: AcpAgentConnection,
    options: { adoptable?: boolean } = {}
  ) {
    this.id = id;
    this.adoptable = options.adoptable === true;
    this.raw = raw;
    this.#connection = connection;
    this.events = this.#queue;
    let rejectClosed!: (error: unknown) => void;
    this.#closedPromise = new Promise<never>((_, reject) => {
      rejectClosed = reject;
    });
    // Unhandled-rejection guard: #closedPromise is only raced while a prompt
    // is in flight, but it may be rejected by dispose() at any time.
    this.#closedPromise.catch(() => {});
    this.#rejectClosed = rejectClosed;
  }

  emit(event: SessionEvent): void {
    this.#queue.push(event);
  }

  handleNotification(notification: SessionNotification): void {
    if (notification.sessionId !== this.id && !this.aliases.has(notification.sessionId)) return;
    this.receivedUpdate = true;
    const event = translateNotification(notification);
    if (event) this.emit(event);
  }

  /** Adopt an agent-emitted session id as an alias for routing notifications. */
  adoptAlias(alias: string): void {
    if (alias === this.id || this.aliases.has(alias)) return;
    this.aliases.add(alias);
    this.onAlias?.(alias);
  }

  async handlePermissionRequest(
    params: RequestPermissionRequest
  ): Promise<RequestPermissionResponse> {
    const requestId = randomUUID();
    const deferred = createDeferred<RequestPermissionResponse>();
    this.#permissionWaiters.set(requestId, deferred);
    try {
      this.emit({
        type: 'permission_request',
        requestId,
        toolCall: mapAcpToolCall(params.toolCall),
        options: mapPermissionOptions(params.options),
        ...(params._meta != null ? { meta: params._meta as Record<string, unknown> } : {}),
      });
      return await deferred.promise;
    } finally {
      this.#permissionWaiters.delete(requestId);
    }
  }

  async prompt(input: PromptInput, options: PromptOptions = {}): Promise<TurnResult> {
    if (this.#closed) throw new AdapterError('disposed', 'Session is closed');
    if (this.#activePrompt) {
      throw new AdapterError(
        'prompt_active',
        'A prompt is already in flight on this session. Call interrupt() first, then send the follow-up prompt.'
      );
    }
    const blocks: ContentBlock[] =
      typeof input === 'string' ? [{ type: 'text', text: input }] : input;
    this.#activePrompt = true;
    const abortSignal = options.signal;
    let onAbort: (() => void) | undefined;
    try {
      if (abortSignal?.aborted) throw abortError();
      const promptPromise = this.#connection.prompt(this.id, blocks, options.meta);
      let raced: Promise<PromptResponse>;
      if (abortSignal) {
        const abortPromise = new Promise<never>((_, reject) => {
          onAbort = () => {
            void this.#connection.cancel(this.id).catch(() => {});
            reject(abortError());
          };
          abortSignal.addEventListener('abort', onAbort, { once: true });
        });
        abortPromise.catch(() => {});
        raced = Promise.race([promptPromise, this.#closedPromise, abortPromise]);
      } else {
        raced = Promise.race([promptPromise, this.#closedPromise]);
      }
      const response: PromptResponse = await raced;
      return {
        stopReason: response.stopReason,
        ...(response.usage != null ? { usage: mapAcpUsage(response.usage) } : {}),
        ...(response._meta != null ? { meta: response._meta as Record<string, unknown> } : {}),
      };
    } finally {
      if (abortSignal && onAbort) {
        abortSignal.removeEventListener('abort', onAbort);
      }
      this.#activePrompt = false;
    }
  }

  async interrupt(): Promise<void> {
    await this.#connection.cancel(this.id);
  }

  async respondPermission(requestId: string, optionId: string): Promise<void> {
    const waiter = this.#permissionWaiters.get(requestId);
    if (!waiter) {
      throw new AdapterError('permission_unknown', `Unknown permission requestId: ${requestId}`);
    }
    waiter.resolve({ outcome: { outcome: 'selected', optionId } });
  }

  async cancelPermission(requestId: string): Promise<void> {
    const waiter = this.#permissionWaiters.get(requestId);
    if (!waiter) {
      throw new AdapterError('permission_unknown', `Unknown permission requestId: ${requestId}`);
    }
    waiter.resolve({ outcome: { outcome: 'cancelled' } });
  }

  async setMode(modeId: string): Promise<void> {
    await this.#connection.setSessionMode(this.id, modeId);
  }

  async setConfigOption(
    params: SessionConfigOptionInput
  ): Promise<SetSessionConfigOptionResponse> {
    const full = {
      ...params,
      sessionId: params.sessionId ?? this.id,
    } as SetSessionConfigOptionRequest;
    return this.#connection.setSessionConfigOption(full);
  }

  /** Ask the agent to close this session (`session/close`), then dispose locally. */
  async close(): Promise<void> {
    try {
      await this.#connection.closeSession(this.id);
    } finally {
      await this.dispose();
    }
  }

  /** Ask the agent to delete this session (`session/delete`), then dispose locally. */
  async delete(): Promise<void> {
    try {
      await this.#connection.deleteSession(this.id);
    } finally {
      await this.dispose();
    }
  }

  async dispose(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    for (const waiter of this.#permissionWaiters.values()) {
      waiter.resolve({ outcome: { outcome: 'cancelled' } });
    }
    this.#permissionWaiters.clear();
    this.#rejectClosed(new AdapterError('disposed', 'Session disposed'));
    this.#queue.close();
    this.#connection.onSessionDisposed(this.id);
    for (const alias of this.aliases) this.#connection.onSessionDisposed(alias);
  }

  /** Abnormal termination (agent process died). Fail, don't close. */
  handleClosed(error: unknown): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const waiter of this.#permissionWaiters.values()) {
      waiter.reject(error);
    }
    this.#permissionWaiters.clear();
    this.#rejectClosed(error);
    this.#queue.fail(error);
  }
}
