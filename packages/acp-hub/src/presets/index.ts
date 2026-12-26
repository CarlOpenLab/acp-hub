import { AcpAgentAdapter } from '../acp/adapter-impl.js';
import type { AdapterOptions, AgentLaunchSpec } from '../adapter.js';
import { AdapterError } from '../errors.js';

export interface PresetLaunchOptions {
  /** Override the default launch executable. */
  command?: string;
  /** Override the default launch arguments. */
  args?: string[];
  /** Extra environment variables merged over `process.env`. */
  env?: Record<string, string | undefined>;
  /** Working directory for the spawned agent subprocess. */
  cwd?: string;
  /** Adapter-level options (client info, timeouts, logger). */
  client?: AdapterOptions;
}

export type ClaudeLaunchOptions = PresetLaunchOptions;
export type CodexLaunchOptions = PresetLaunchOptions;
export type PiLaunchOptions = PresetLaunchOptions;
export type DeepSeekLaunchOptions = PresetLaunchOptions;

export type BuiltinAgentId =
  | 'claude-code'
  | 'codex'
  | 'antigravity'
  | 'opencode'
  | 'codebuddy'
  | 'qoder'
  | 'grok'
  | 'oh-my-pi'
  | 'pi'
  | 'dsh'
  | 'command-code';

export interface AgentPreset {
  readonly id: BuiltinAgentId;
  readonly name: string;
  readonly description: string;
  readonly command: string;
  readonly args: readonly string[];
  /** Executable whose presence on PATH indicates the agent is installed. */
  readonly probe: string;
  readonly loginCommand?: string;
  readonly homepage: string;
}

/** Official ACP adapter for Claude Code (`@agentclientprotocol/claude-agent-acp`). */
export const CLAUDE_CODE_ACP_DEFAULT = {
  command: 'npx',
  args: ['-y', '@agentclientprotocol/claude-agent-acp'],
} as const;

/** Official ACP adapter for OpenAI Codex (`@agentclientprotocol/codex-acp`). */
export const CODEX_ACP_DEFAULT = {
  command: 'npx',
  args: ['-y', '@agentclientprotocol/codex-acp'],
} as const;

/** Oh My Pi native ACP (`omp acp`). */
export const OH_MY_PI_ACP_DEFAULT = {
  command: 'omp',
  args: ['acp'],
} as const;

/** Pi Coding Agent via `pi-acp` bridge (`npx -y pi-acp`). */
export const PI_ACP_DEFAULT = {
  command: 'npx',
  args: ['-y', 'pi-acp'],
} as const;

/** DeepSeek Harness native ACP (`dsh --profile acp`). */
export const DEEPSEEK_ACP_DEFAULT = {
  command: 'dsh',
  args: ['--profile', 'acp'],
} as const;

export const AGENT_PRESETS: readonly AgentPreset[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    description: 'Anthropic Claude Code via official @agentclientprotocol/claude-agent-acp bridge',
    command: CLAUDE_CODE_ACP_DEFAULT.command,
    args: CLAUDE_CODE_ACP_DEFAULT.args,
    probe: 'claude',
    homepage: 'https://docs.anthropic.com/en/docs/claude-code',
  },
  {
    id: 'codex',
    name: 'Codex',
    description: 'OpenAI Codex CLI via official @agentclientprotocol/codex-acp bridge',
    command: CODEX_ACP_DEFAULT.command,
    args: CODEX_ACP_DEFAULT.args,
    probe: 'codex',
    homepage: 'https://github.com/openai/codex',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    description: 'Google Antigravity CLI native ACP (agy acp)',
    command: 'agy',
    args: ['acp'],
    probe: 'agy',
    homepage: 'https://antigravity.google/docs/cli/overview',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    description: 'OpenCode CLI native ACP (opencode acp)',
    command: 'opencode',
    args: ['acp'],
    probe: 'opencode',
    homepage: 'https://opencode.ai',
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy',
    description: 'Tencent CodeBuddy Code native ACP (codebuddy --acp)',
    command: 'codebuddy',
    args: ['--acp'],
    probe: 'codebuddy',
    homepage: 'https://cnb.cool/codebuddy/codebuddy-code',
  },
  {
    id: 'qoder',
    name: 'Qoder',
    description: 'Qoder CLI native ACP (qoder --acp)',
    command: 'qoder',
    args: ['--acp'],
    probe: 'qoder',
    homepage: 'https://qoder.com',
  },
  {
    id: 'grok',
    name: 'Grok Build',
    description: 'xAI Grok CLI native ACP (grok agent stdio)',
    command: 'grok',
    args: ['agent', 'stdio'],
    probe: 'grok',
    loginCommand: 'grok login',
    homepage: 'https://x.ai/cli',
  },
  {
    id: 'oh-my-pi',
    name: 'Oh My Pi',
    description: 'Oh My Pi native ACP (omp acp)',
    command: OH_MY_PI_ACP_DEFAULT.command,
    args: OH_MY_PI_ACP_DEFAULT.args,
    probe: 'omp',
    homepage: 'https://github.com/can1357/oh-my-pi',
  },
  {
    id: 'pi',
    name: 'Pi',
    description: 'Pi Coding Agent via pi-acp bridge (npx -y pi-acp)',
    command: PI_ACP_DEFAULT.command,
    args: PI_ACP_DEFAULT.args,
    probe: 'pi',
    homepage: 'https://github.com/earendil-works/pi',
  },
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    description: 'DeepSeek Harness native ACP (dsh --profile acp)',
    command: DEEPSEEK_ACP_DEFAULT.command,
    args: DEEPSEEK_ACP_DEFAULT.args,
    probe: 'dsh',
    homepage: 'https://github.com/deepseek-ai/deepseek-harness',
  },
  {
    id: 'command-code',
    name: 'Command Code',
    description: 'Command Code CLI native ACP (command-code acp)',
    command: 'command-code',
    args: ['acp'],
    probe: 'command-code',
    loginCommand: 'command-code login',
    homepage: 'https://commandcode.ai',
  },
] as const;

const ALIAS_MAP: Record<string, BuiltinAgentId> = {
  claude: 'claude-code',
  deepseek: 'dsh',
};

const PRESET_BY_ID = new Map<string, AgentPreset>(
  AGENT_PRESETS.map((preset) => [preset.id, preset])
);

/** Look up a built-in agent preset by id (also accepts short aliases `claude`, `deepseek`). */
export function getAgentPreset(id: string): AgentPreset | undefined {
  const canonical = ALIAS_MAP[id] ?? id;
  return PRESET_BY_ID.get(canonical);
}

/** Build an `AcpAgentAdapter` from a built-in preset id with optional overrides. */
export function createPresetAdapter(
  id: BuiltinAgentId | 'claude' | 'deepseek' | (string & {}),
  options: PresetLaunchOptions = {}
): AcpAgentAdapter {
  const preset = getAgentPreset(id);
  if (!preset) {
    throw new AdapterError(
      'unknown',
      `Unknown agent preset "${id}" (known: ${AGENT_PRESETS.map((p) => p.id).join(', ')})`
    );
  }
  const launch: AgentLaunchSpec = {
    command: options.command ?? preset.command,
    args: options.args ?? [...preset.args],
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
  };
  return new AcpAgentAdapter(preset.id, launch, options.client);
}

export function createClaudeAdapter(options: ClaudeLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('claude-code', options);
}

export function createCodexAdapter(options: CodexLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('codex', options);
}

export function createPiAdapter(options: PiLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('pi', options);
}

export function createOhMyPiAdapter(options: PiLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('oh-my-pi', options);
}

export function createDeepSeekAdapter(options: DeepSeekLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('dsh', options);
}

export function createOpenCodeAdapter(options: PresetLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('opencode', options);
}

export function createAntigravityAdapter(options: PresetLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('antigravity', options);
}

export function createCodeBuddyAdapter(options: PresetLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('codebuddy', options);
}

export function createQoderAdapter(options: PresetLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('qoder', options);
}

export function createGrokAdapter(options: PresetLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('grok', options);
}

export function createCommandCodeAdapter(options: PresetLaunchOptions = {}): AcpAgentAdapter {
  return createPresetAdapter('command-code', options);
}
