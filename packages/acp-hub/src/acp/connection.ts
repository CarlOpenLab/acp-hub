import spawn from 'cross-spawn';
import type { ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';
import type {
  AdapterLogger,
  AdapterOptions,
  AgentLaunchSpec,
  AgentSessionSummary,
  CreateSessionOptions,
  ForkSessionOptions,
} from '../adapter.js';
import { toAgentCapabilities, type AgentCapabilities } from '../capabilities.js';
import { AdapterError, toAdapterError } from '../errors.js';
import type { ContentBlock } from '../events.js';
import { AcpSession } from './session.js';

const DEFAULT_CLIENT_INFO = { name: 'acp-hub', version: '0.1.0' } as const;
const DEFAULT_STDERR_TAIL_LIMIT = 16;

function toWebWritable(writable: Writable): WritableStream<Uint8Array> {
  // Swallow EPIPE: the agent process may exit while we still hold the pipe;
  // the connection itself will surface the closure.
  writable.on('error', () => {});
  return Writable.toWeb(writable) as unknown as WritableStream<Uint8Array>;
}

function toWebReadable(readable: Readable): ReadableStream<Uint8Array> {
  return Readable.toWeb(readable) as unknown as ReadableStream<Uint8Array>;
}

/**
 * Owns one agent subprocess and the ACP connection to it. Multiple sessions
 * multiplex over a single connection.
 */
export class AcpAgentConnection {
  readonly #spec: AgentLaunchSpec;
  readonly #options: AdapterOptions;
  readonly #log: AdapterLogger;
  readonly #stderrTailLimit: number;
  readonly #stderrTail: string[] = [];
  readonly #sessions = new Map<string, AcpSession>();
  readonly #clientHandler: acp.Client;
  #process?: ChildProcess;
  #connection?: acp.ClientSideConnection;
  #initResponse?: acp.InitializeResponse;
  #capabilities?: AgentCapabilities;
  #connectPromise?: Promise<AgentCapabilities>;
  #closed = false;

  constructor(spec: AgentLaunchSpec, options: AdapterOptions = {}) {
    this.#spec = spec;
    this.#options = options;
    this.#log = options.logger ?? (() => {});
    this.#stderrTailLimit = Math.max(0, options.stderrTailLimit ?? DEFAULT_STDERR_TAIL_LIMIT);

    this.#clientHandler = {
      sessionUpdate: async (params: acp.SessionNotification): Promise<void> => {
        const session = this.#sessions.get(params.sessionId);
        if (session) {
          session.handleNotification(params);
          return;
        }
        // Alias adoption for agents that push updates under an internal id
        // different from the id returned by session/new (e.g. CodeBuddy) or
        // session/load (e.g. oh-my-pi):
        // 1) If this connection hosts exactly one session that has received no
        //    updates yet, adoption is unambiguous.
        // 2) Otherwise, only adopt when there is a single adoptable (resumed)
        //    session that has received no updates yet.
        const uniqueSessions = new Set(this.#sessions.values());
        let adopted: AcpSession | undefined;
        if (uniqueSessions.size === 1) {
          const [only] = uniqueSessions;
          if (only && !only.receivedUpdate) adopted = only;
        } else {
          const candidates = [...uniqueSessions].filter(
            (item) => item.adoptable && !item.receivedUpdate
          );
          if (candidates.length === 1) adopted = candidates[0];
        }
        if (adopted) {
          adopted.adoptAlias(params.sessionId);
          this.#sessions.set(params.sessionId, adopted);
          this.#log(
            'info',
            `sessionUpdate for unknown session ${params.sessionId} — adopted as alias of ${adopted.id}`
          );
          adopted.handleNotification(params);
          return;
        }
        this.#log('debug', `sessionUpdate for unknown session ${params.sessionId} — dropped`);
      },
      requestPermission: async (
        params: acp.RequestPermissionRequest
      ): Promise<acp.RequestPermissionResponse> => {
        const session =
          this.#sessions.get(params.sessionId) ??
          [...this.#sessions.values()].find((item) => item.aliases.has(params.sessionId));
        if (!session) return { outcome: { outcome: 'cancelled' } };
        return session.handlePermissionRequest(params);
      },
    };
  }

  get isConnected(): boolean {
    return this.#connection !== undefined && this.#initResponse !== undefined && !this.#closed;
  }

  /** Normalized capabilities from `initialize`, once connected. */
  get capabilities(): AgentCapabilities | undefined {
    return this.#capabilities;
  }

  /** Escape hatch for extension methods (`_brand/...` JSON-RPC). */
  get rawConnection(): acp.ClientSideConnection | undefined {
    return this.#connection;
  }

  /** OS PID of the underlying agent subprocess when spawned. */
  get pid(): number | undefined {
    return this.#process?.pid;
  }

  /** Recent stderr lines emitted by the agent subprocess (bounded ring buffer). */
  get stderrTail(): readonly string[] {
    return this.#stderrTail;
  }

  async connect(): Promise<AgentCapabilities> {
    if (this.isConnected && this.#capabilities) return this.#capabilities;
    if (this.#closed) throw new AdapterError('disposed', 'Connection already disposed');
    if (this.#connectPromise) return this.#connectPromise;

    this.#connectPromise = this.#doConnect().finally(() => {
      this.#connectPromise = undefined;
    });
    return this.#connectPromise;
  }

  async #doConnect(): Promise<AgentCapabilities> {
    const child = spawn(this.#spec.command, this.#spec.args ?? [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...this.#spec.env },
      ...(this.#spec.cwd !== undefined ? { cwd: this.#spec.cwd } : {}),
      windowsHide: true,
    });
    this.#process = child;

    let rejectDeathDuringInit: ((error: unknown) => void) | undefined;
    const deathDuringInit = new Promise<never>((_, reject) => {
      rejectDeathDuringInit = reject;
    });
    deathDuringInit.catch(() => {});

    child.on('error', (err: NodeJS.ErrnoException) => {
      const code = err.code === 'ENOENT' ? 'agent_not_found' : 'initialize_failed';
      const error = new AdapterError(
        code,
        `Failed to launch agent process "${this.#spec.command}": ${err.message}`,
        { cause: err }
      );
      this.#log('error', error.message);
      if (!this.#initResponse) rejectDeathDuringInit?.(error);
      this.#handleDeath(error);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString().trimEnd();
      if (text.length === 0) return;
      if (this.#stderrTailLimit > 0) {
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          this.#stderrTail.push(trimmed);
          if (this.#stderrTail.length > this.#stderrTailLimit) {
            this.#stderrTail.shift();
          }
        }
      }
      this.#log('debug', `[${this.#spec.command} stderr] ${text}`);
    });

    child.on('exit', (code, signal) => {
      this.#log('info', `agent process exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`);
      const error = new AdapterError(
        'connection_closed',
        `Agent process exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`
      );
      if (!this.#initResponse) rejectDeathDuringInit?.(error);
      this.#handleDeath(error);
    });

    if (!child.stdin || !child.stdout) {
      this.#closed = true;
      throw new AdapterError('initialize_failed', 'Agent subprocess stdio pipes unavailable');
    }

    const stream = acp.ndJsonStream(toWebWritable(child.stdin), toWebReadable(child.stdout));
    const connection = new acp.ClientSideConnection(() => this.#clientHandler, stream);
    this.#connection = connection;

    const timeoutMs = this.#options.initializeTimeoutMs ?? 30_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new AdapterError(
              'initialize_timeout',
              `Agent did not complete initialize within ${timeoutMs}ms`,
              { detail: { command: this.#spec.command } }
            )
          ),
        timeoutMs
      );
    });
    timeoutPromise.catch(() => {});

    try {
      const init = await Promise.race([
        connection.initialize({
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            ...this.#options.clientCapabilities,
          },
          clientInfo: this.#options.clientInfo ?? { ...DEFAULT_CLIENT_INFO },
        }),
        deathDuringInit,
        timeoutPromise,
      ]);
      this.#initResponse = init;
      this.#capabilities = toAgentCapabilities(init);
      return this.#capabilities;
    } catch (error) {
      this.#closed = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* already dead */
      }
      const fallbackCode =
        (error instanceof Error && error.message === 'ACP connection closed') ||
        child.exitCode !== null ||
        child.signalCode !== null
          ? 'connection_closed'
          : 'initialize_failed';
      throw toAdapterError(error, {
        fallbackCode,
        ...(this.#stderrTail.length > 0 ? { stderrTail: this.#stderrTail } : {}),
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async createSession(options: CreateSessionOptions): Promise<AcpSession> {
    const connection = this.#connection;
    if (!connection || !this.#initResponse) {
      throw new AdapterError('connection_closed', 'connect() must complete before createSession()');
    }
    const mcpServers = options.mcpServers ?? [];
    const meta = options.meta;
    const newSessionMeta = meta as acp.NewSessionRequest['_meta'];
    const response: acp.NewSessionResponse | acp.LoadSessionResponse = options.resumeSessionId
      ? await connection.loadSession({
          cwd: options.cwd,
          mcpServers,
          sessionId: options.resumeSessionId,
          ...(options.additionalDirectories !== undefined
            ? { additionalDirectories: options.additionalDirectories }
            : {}),
          ...(meta ? { _meta: newSessionMeta } : {}),
        })
      : await connection.newSession({
          cwd: options.cwd,
          mcpServers,
          ...(options.additionalDirectories !== undefined
            ? { additionalDirectories: options.additionalDirectories }
            : {}),
          ...(meta ? { _meta: newSessionMeta } : {}),
        });
    const sessionId = options.resumeSessionId ?? (response as acp.NewSessionResponse).sessionId;
    const session = new AcpSession(sessionId, response, this, {
      adoptable: Boolean(options.resumeSessionId),
    });
    this.#sessions.set(session.id, session);
    return session;
  }

  /** ACP `session/fork` — create a new session carrying a copy of an existing session's history. */
  async forkSession(options: ForkSessionOptions): Promise<AcpSession> {
    const connection = this.#connection;
    if (!connection || !this.#initResponse) {
      throw new AdapterError('connection_closed', 'connect() must complete before forkSession()');
    }
    const meta = options.meta as acp.ForkSessionRequest['_meta'];
    const response = await connection.unstable_forkSession({
      sessionId: options.sessionId,
      cwd: options.cwd,
      ...(options.mcpServers !== undefined ? { mcpServers: options.mcpServers } : {}),
      ...(options.additionalDirectories !== undefined
        ? { additionalDirectories: options.additionalDirectories }
        : {}),
      ...(meta ? { _meta: meta } : {}),
    });
    const session = new AcpSession(response.sessionId, response, this, { adoptable: false });
    this.#sessions.set(session.id, session);
    return session;
  }

  /** ACP `session/close` — release agent-side resources for a session. */
  async closeSession(sessionId: string): Promise<void> {
    const connection = this.#connection;
    if (!connection) throw new AdapterError('connection_closed', 'Agent connection is not open');
    await connection.closeSession({ sessionId });
  }

  /** ACP `session/delete` — remove a persisted session from the agent's store. */
  async deleteSession(sessionId: string): Promise<void> {
    const connection = this.#connection;
    if (!connection) throw new AdapterError('connection_closed', 'Agent connection is not open');
    await connection.deleteSession({ sessionId });
  }

  async prompt(
    sessionId: string,
    blocks: ContentBlock[],
    meta?: Record<string, unknown>
  ): Promise<acp.PromptResponse> {
    const connection = this.#connection;
    if (!connection) throw new AdapterError('connection_closed', 'Agent connection is not open');
    const promptMeta = meta as acp.PromptRequest['_meta'];
    return connection.prompt({
      sessionId,
      prompt: blocks,
      ...(promptMeta ? { _meta: promptMeta } : {}),
    });
  }

  async cancel(sessionId: string): Promise<void> {
    await this.#connection?.cancel({ sessionId });
  }

  async setSessionMode(sessionId: string, modeId: string): Promise<void> {
    await this.#connection?.setSessionMode({ sessionId, modeId });
  }

  /** ACP `session/set_config_option` — e.g. switching the selected model. */
  async setSessionConfigOption(
    params: acp.SetSessionConfigOptionRequest
  ): Promise<acp.SetSessionConfigOptionResponse> {
    const connection = this.#connection;
    if (!connection) throw new AdapterError('connection_closed', 'Agent connection is not open');
    return connection.setSessionConfigOption(params);
  }

  async authenticate(methodId: string): Promise<void> {
    await this.#connection?.authenticate({ methodId });
  }

  /** Generic extension request (`_brand/...` JSON-RPC) escape hatch. */
  async requestExtension<Response = unknown, Params = unknown>(
    method: string,
    params?: Params
  ): Promise<Response> {
    const connection = this.#connection;
    if (!connection) throw new AdapterError('connection_closed', 'Agent connection is not open');
    return connection.request<Response, Params>(method, params);
  }

  /** ACP `session/list` — only when the agent advertises the capability. */
  async listSessions(options?: { cwd?: string }): Promise<AgentSessionSummary[]> {
    const connection = this.#connection;
    if (!connection) throw new AdapterError('connection_closed', 'Agent connection is not open');
    const response = await connection.listSessions({
      ...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
    });
    return ((response as unknown as { sessions?: unknown[] }).sessions ?? []).map((entry) => {
      const record = entry as unknown as Record<string, unknown>;
      return {
        sessionId: String(record.sessionId),
        ...(typeof record.cwd === 'string' ? { cwd: record.cwd } : {}),
        ...(typeof record.title === 'string' ? { title: record.title } : {}),
        ...(typeof record.updatedAt === 'string' ? { updatedAt: record.updatedAt } : {}),
      };
    });
  }

  onSessionDisposed(sessionId: string): void {
    this.#sessions.delete(sessionId);
  }

  async dispose(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const uniqueSessions = new Set(this.#sessions.values());
    for (const session of uniqueSessions) {
      await session.dispose();
    }
    const child = this.#process;
    this.#process = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let finishTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (killTimer !== undefined) clearTimeout(killTimer);
        if (finishTimer !== undefined) clearTimeout(finishTimer);
        resolve();
      };
      child.once('exit', finish);
      try {
        child.kill('SIGTERM');
      } catch {
        finish();
        return;
      }
      const graceMs = this.#options.killGraceMs ?? 5_000;
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already dead */
        }
      }, graceMs);
      killTimer.unref?.();
      finishTimer = setTimeout(finish, graceMs + 1_000);
      finishTimer.unref?.();
    });
  }

  #handleDeath(error: unknown): void {
    if (this.#closed) return;
    this.#closed = true;
    const uniqueSessions = new Set(this.#sessions.values());
    for (const session of uniqueSessions) {
      session.handleClosed(error);
    }
    this.#sessions.clear();
  }
}
