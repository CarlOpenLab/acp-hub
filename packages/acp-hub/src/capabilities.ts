import type { AuthMethod, InitializeResponse } from '@agentclientprotocol/sdk';

export interface AgentPromptCapabilities {
  image: boolean;
  audio: boolean;
  embeddedContext: boolean;
}

export interface AgentInfoSummary {
  name: string;
  title?: string;
  version: string;
}

/** Result of the ACP `initialize` handshake, plus convenience getters. */
export interface AgentCapabilities {
  /**
   * Raw initialize response — full fidelity, including `_meta` extension
   * capabilities advertised by the agent.
   */
  raw: InitializeResponse;
  protocolVersion: number;
  authMethods: AuthMethod[];
  /** Agent accepts `session/load` (resume). */
  supportsLoad: boolean;
  /** Agent accepts `session/fork`. */
  supportsFork: boolean;
  /** Agent accepts `session/list`. */
  supportsList: boolean;
  /** Agent accepts `session/delete`. */
  supportsDelete: boolean;
  /** Agent accepts `session/close`. */
  supportsClose: boolean;
  /** Prompt content block modalities supported by the agent. */
  promptCapabilities: AgentPromptCapabilities;
  /** Normalized agent identity metadata, when advertised. */
  agentInfo?: AgentInfoSummary;
}

/** Normalize an ACP `InitializeResponse` into `AgentCapabilities`. */
export function toAgentCapabilities(init: InitializeResponse): AgentCapabilities {
  const raw = init as unknown as {
    agentCapabilities?: {
      loadSession?: boolean;
      promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
      sessionCapabilities?: {
        fork?: unknown;
        list?: unknown;
        delete?: unknown;
        close?: unknown;
      };
    };
    capabilities?: {
      session?: {
        fork?: unknown;
        list?: unknown;
        delete?: unknown;
        close?: unknown;
      };
    };
    agentInfo?: { name?: string; title?: string | null; version?: string } | null;
  };
  const v1Session = raw.agentCapabilities?.sessionCapabilities;
  const v2Session = raw.capabilities?.session;
  const prompt = raw.agentCapabilities?.promptCapabilities;
  const info = raw.agentInfo;

  return {
    raw: init,
    protocolVersion: init.protocolVersion,
    authMethods: init.authMethods ?? [],
    supportsLoad: raw.agentCapabilities?.loadSession === true,
    supportsFork: Boolean(v1Session?.fork || v2Session?.fork),
    supportsList: Boolean(v1Session?.list || v2Session?.list),
    supportsDelete: Boolean(v1Session?.delete || v2Session?.delete),
    supportsClose: Boolean(v1Session?.close || v2Session?.close),
    promptCapabilities: {
      image: prompt?.image === true,
      audio: prompt?.audio === true,
      embeddedContext: prompt?.embeddedContext === true,
    },
    ...(info && (info.name || info.title || info.version)
      ? {
          agentInfo: {
            name: info.name ?? info.title ?? '',
            ...(info.title ? { title: info.title } : {}),
            version: info.version ?? '',
          },
        }
      : {}),
  };
}

/** Read an extension capability advertised under `agentCapabilities._meta.<key>`. */
export function readExtensionCapability<T = unknown>(
  capabilities: AgentCapabilities,
  key: string
): T | undefined {
  const agentCaps = capabilities.raw.agentCapabilities as
    | (Record<string, unknown> & { _meta?: Record<string, unknown> })
    | undefined
    | null;
  return agentCaps?._meta?.[key] as T | undefined;
}
