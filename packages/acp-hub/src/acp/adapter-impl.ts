import type {
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk';
import type {
  AdapterOptions,
  AgentAdapter,
  AgentLaunchSpec,
  AgentSession,
  AgentSessionSummary,
  CreateSessionOptions,
  ForkSessionOptions,
} from '../adapter.js';
import type { AgentCapabilities } from '../capabilities.js';
import { AdapterError } from '../errors.js';
import { AcpAgentConnection } from './connection.js';

/**
 * Ready-made AgentAdapter backed by an ACP-speaking subprocess.
 */
export class AcpAgentAdapter implements AgentAdapter {
  #connection?: AcpAgentConnection;

  constructor(
    readonly agentId: string,
    private readonly launch: AgentLaunchSpec,
    private readonly options: AdapterOptions = {}
  ) {}

  /** Raw connection — escape hatch for brand extension methods. */
  get rawConnection(): AcpAgentConnection | undefined {
    return this.#connection;
  }

  /** OS PID of the underlying agent subprocess when spawned. */
  get pid(): number | undefined {
    return this.#connection?.pid;
  }

  /** Whether the underlying ACP connection is connected and open. */
  get isConnected(): boolean {
    return this.#connection?.isConnected === true;
  }

  /** Capabilities returned by `initialize`, once connected. */
  get capabilities(): AgentCapabilities | undefined {
    return this.#connection?.capabilities;
  }

  /** Recent stderr lines emitted by the agent subprocess. */
  get stderrTail(): readonly string[] {
    return this.#connection?.stderrTail ?? [];
  }

  async connect(): Promise<AgentCapabilities> {
    this.#connection ??= new AcpAgentConnection(this.launch, this.options);
    return this.#connection.connect();
  }

  async createSession(options: CreateSessionOptions): Promise<AgentSession> {
    this.#connection ??= new AcpAgentConnection(this.launch, this.options);
    const connection = this.#connection;
    if (!connection.isConnected) await connection.connect();
    return connection.createSession(options);
  }

  /** ACP `session/fork` — a new session carrying a copy of an existing session's history. */
  async forkSession(options: ForkSessionOptions): Promise<AgentSession> {
    this.#connection ??= new AcpAgentConnection(this.launch, this.options);
    const connection = this.#connection;
    if (!connection.isConnected) await connection.connect();
    return connection.forkSession(options);
  }

  /** ACP `session/close` through the live connection. */
  async closeSession(sessionId: string): Promise<void> {
    const connection = this.#connection;
    if (!connection) throw new AdapterError('connection_closed', 'Adapter is not connected');
    return connection.closeSession(sessionId);
  }

  /** ACP `session/delete` through the live connection. */
  async deleteSession(sessionId: string): Promise<void> {
    const connection = this.#connection;
    if (!connection) throw new AdapterError('connection_closed', 'Adapter is not connected');
    return connection.deleteSession(sessionId);
  }

  async authenticate(methodId: string): Promise<void> {
    this.#connection ??= new AcpAgentConnection(this.launch, this.options);
    await this.#connection.authenticate(methodId);
  }

  /** ACP `session/set_config_option` through the live connection. */
  async setSessionConfigOption(
    params: SetSessionConfigOptionRequest
  ): Promise<SetSessionConfigOptionResponse> {
    const connection = this.#connection;
    if (!connection) throw new AdapterError('connection_closed', 'Adapter is not connected');
    return connection.setSessionConfigOption(params);
  }

  async listSessions(options?: { cwd?: string }): Promise<AgentSessionSummary[]> {
    this.#connection ??= new AcpAgentConnection(this.launch, this.options);
    const connection = this.#connection;
    if (!connection.isConnected) await connection.connect();
    return connection.listSessions(options);
  }

  /** Generic extension request (`_brand/...` JSON-RPC) through the live connection. */
  requestExtension<Response = unknown, Params = unknown>(
    method: string,
    params?: Params
  ): Promise<Response> {
    const connection = this.#connection;
    if (!connection) {
      return Promise.reject(new AdapterError('connection_closed', 'Adapter is not connected'));
    }
    return connection.requestExtension<Response, Params>(method, params);
  }

  async dispose(): Promise<void> {
    await this.#connection?.dispose();
    this.#connection = undefined;
  }
}

export function createAcpAgentAdapter(
  agentId: string,
  launch: AgentLaunchSpec,
  options?: AdapterOptions
): AcpAgentAdapter {
  return new AcpAgentAdapter(agentId, launch, options);
}
