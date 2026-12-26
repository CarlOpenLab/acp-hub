import type {
  ClientCapabilities,
  ForkSessionResponse,
  LoadSessionResponse,
  McpServer,
  NewSessionResponse,
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk';
import type { AgentCapabilities } from './capabilities.js';
import type {
  ElicitationResponse,
  PromptInput,
  SessionEvent,
  TurnResult,
} from './events.js';

/** How to launch an agent subprocess speaking ACP over stdio. */
export interface AgentLaunchSpec {
  command: string;
  args?: string[];
  /** Merged over `process.env` inside the spawned process. */
  env?: Record<string, string | undefined>;
  cwd?: string;
}

export type AdapterLogLevel = 'debug' | 'info' | 'warn' | 'error';
export type AdapterLogger = (level: AdapterLogLevel, message: string, extra?: unknown) => void;

export interface AdapterOptions {
  clientInfo?: { name: string; version: string };
  /** Merged over the default client capabilities at `initialize`. */
  clientCapabilities?: ClientCapabilities;
  /** Default 30s. */
  initializeTimeoutMs?: number;
  /** SIGTERM → SIGKILL grace when disposing. Default 5s. */
  killGraceMs?: number;
  /** Max stderr lines kept in memory for failure diagnostics. Default 16. */
  stderrTailLimit?: number;
  logger?: AdapterLogger;
}

export interface CreateSessionOptions {
  cwd: string;
  mcpServers?: McpServer[];
  /** Additional workspace roots (when advertised by the agent). */
  additionalDirectories?: string[];
  /** Resume an existing conversation (ACP `session/load`). */
  resumeSessionId?: string;
  /** Sent as `_meta` on `session/new` / `session/load` — brand extension hooks live here. */
  meta?: Record<string, unknown>;
}

/** Fork an existing ACP session (`session/fork`, only when the agent advertises it). */
export interface ForkSessionOptions {
  /** The ACP session to fork. */
  sessionId: string;
  cwd: string;
  mcpServers?: McpServer[];
  additionalDirectories?: string[];
  /** Sent as `_meta` on `session/fork` — brand extension hooks live here. */
  meta?: Record<string, unknown>;
}

export interface PromptOptions {
  signal?: AbortSignal;
  /** Sent as `_meta` on `session/prompt` — e.g. goal control or brand metadata. */
  meta?: Record<string, unknown>;
}

/** Parameters accepted by `AgentSession.setConfigOption` (`sessionId` optional). */
export type SessionConfigOptionInput =
  | SetSessionConfigOptionRequest
  | (Omit<Extract<SetSessionConfigOptionRequest, { type: 'boolean' }>, 'sessionId'> & {
      sessionId?: string;
    })
  | (Omit<Exclude<SetSessionConfigOptionRequest, { type: 'boolean' }>, 'sessionId'> & {
      sessionId?: string;
    });

/**
 * One conversation with one agent. Events stream through `events` while
 * `prompt()` resolves when the turn ends (ACP semantics: one active prompt
 * per session; send the next prompt after the previous turn ends).
 */
export interface AgentSession {
  readonly id: string;
  /**
   * Extra session ids the agent actually streams updates under. Some agents
   * (observed: oh-my-pi, CodeBuddy) address `session/update` with an id other
   * than the one returned by `session/new` or `session/load`; the connection
   * adopts that id as an alias so nothing is dropped.
   */
  readonly aliases?: ReadonlySet<string>;
  /** Fired when the connection adopts a new alias for this session. */
  onAlias?: (alias: string) => void;
  /** Raw ACP session response (modes, models, config options, `_meta`). */
  readonly raw: NewSessionResponse | LoadSessionResponse | ForkSessionResponse;
  readonly events: AsyncIterable<SessionEvent>;
  prompt(input: PromptInput, options?: PromptOptions): Promise<TurnResult>;
  /** Interrupt the active turn (ACP `session/cancel`). */
  interrupt(): Promise<void>;
  /** Answer a `permission_request` event. */
  respondPermission(requestId: string, optionId: string): Promise<void>;
  cancelPermission(requestId: string): Promise<void>;
  respondElicitation?(requestId: string, response: ElicitationResponse): Promise<void>;
  /** Switch session mode (e.g. plan mode) when the agent advertises modes. */
  setMode?(modeId: string): Promise<void>;
  /**
   * Update a session config option (ACP `session/set_config_option`), e.g.
   * the selected model. `sessionId` defaults to this session's id if omitted.
   */
  setConfigOption?(
    params: SessionConfigOptionInput
  ): Promise<SetSessionConfigOptionResponse>;
  /** Ask the agent to close this session (`session/close`) and dispose local resources. */
  close?(): Promise<void>;
  /** Ask the agent to delete this session (`session/delete`) and dispose local resources. */
  delete?(): Promise<void>;
  /** Close this session locally and end its event stream. The underlying connection stays usable. */
  dispose(): Promise<void>;
}

/** Loose summary of an agent-side session, from ACP `session/list`. */
export interface AgentSessionSummary {
  sessionId: string;
  cwd?: string;
  title?: string;
  updatedAt?: string;
}

/**
 * The unified adapter surface every agent uses. Downstream code depends on
 * this interface only; the launch spec decides how the agent is started.
 */
export interface AgentAdapter {
  readonly agentId: string;
  /** OS PID of the underlying agent subprocess when spawned. */
  readonly pid?: number;
  /** Whether the underlying ACP connection has completed `initialize` and is still open. */
  readonly isConnected?: boolean;
  /** Recent stderr lines emitted by the agent subprocess (bounded ring buffer). */
  readonly stderrTail?: readonly string[];
  /** Spawn the agent process and run the ACP handshake. Idempotent. */
  connect(): Promise<AgentCapabilities>;
  createSession(options: CreateSessionOptions): Promise<AgentSession>;
  /** Fork an existing session when the agent advertises `session/fork`. */
  forkSession?(options: ForkSessionOptions): Promise<AgentSession>;
  /** Close a session on the agent (`session/close`). */
  closeSession?(sessionId: string): Promise<void>;
  /** Delete a session on the agent (`session/delete`). */
  deleteSession?(sessionId: string): Promise<void>;
  authenticate?(methodId: string): Promise<void>;
  /** List sessions known to the agent (only when it advertises `listSessions`). */
  listSessions?(options?: { cwd?: string }): Promise<AgentSessionSummary[]>;
  dispose(): Promise<void>;
}
